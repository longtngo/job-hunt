import type { Block, ResumeDoc, Run, TextBlock } from '@jh/shared';
import { Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { launchOptions } from '../reader/browser-launch';

/** The general resume's print template and the Chrome print of it (backlog 246). */

export type Contact = { fullName: string | null; city: string | null; phone: string | null; email: string | null };
/** `text` is what the PDF must read as; `lines` are its pieces in order; `header` is the running header of pages 2+. */
export type Rendered = { html: string; text: string; lines: { text: string; where: string }[]; header: string; hash: string; contact: { name: string; city: string; reach: string } };

// Bundle: webpack copies `src/assets` next to main.js. Source tree (tests): apps/api/src/assets.
export function fontsFolder(): string {
  const found = [join(__dirname, 'assets/fonts'), join(__dirname, '../assets/fonts')].find((d) => existsSync(join(d, 'Carlito-Regular.ttf')));
  if (!found) throw new Error('Fonts folder not found');
  return found;
}

let faceCss: string | undefined;
const faces = () => (faceCss ??= ([['Regular', 400, 'normal'], ['Bold', 700, 'normal'], ['Italic', 400, 'italic']] as const)
  .map(([file, weight, style]) => `@font-face{font-family:R;src:url(data:font/ttf;base64,${readFileSync(join(fontsFolder(), `Carlito-${file}.ttf`)).toString('base64')});font-weight:${weight};font-style:${style}}`)
  .join(''));

// The look measured against the user's Word resume: base, then the tuned overrides.
const BASE = `
@page{size:Letter;margin:67.5pt 48.7pt 56.7pt}
*{box-sizing:border-box;print-color-adjust:exact}body{font:10.5pt/1.22 R;margin:0;padding:0 8pt;font-variant-ligatures:none;color:#000}p{margin:0}
h1{font-size:38pt;font-weight:400;margin:1.5pt 0 9pt;line-height:1.22}h2{font-size:18pt;font-weight:400;line-height:1.22;margin:12pt 0 6pt -6pt;padding-left:4pt;border-left:2pt solid #ff8000;break-after:avoid}
.contact{display:flex;justify-content:space-between}
.li{padding-left:36pt;text-indent:-18pt}.li::before{content:'•';display:inline-block;width:18pt;text-indent:0}
.job{break-inside:avoid;break-after:avoid;margin-top:12pt}.title{font-weight:700;font-size:12pt}
table{border-collapse:collapse}td,th{padding:0;vertical-align:top;font-weight:400;text-align:left}.pair th{font-weight:700;text-align:right;white-space:nowrap;padding-right:6pt}
.edu .yr{width:60pt}p,.li{orphans:2;widows:2}`;
const TUNED = `
@page{margin-top:73.5pt}h1{margin:2pt 0 0}h2{margin:13pt 0 6pt -6pt}
.li::before{content:'●';font-size:8.5pt;vertical-align:.5pt}
.contact a{color:#000080;text-decoration:underline}
.job p,.label:has(+.li){break-after:avoid}
.meta,.label{padding-left:18pt}.label{margin:8pt 0 3.5pt}.job{margin-top:21pt}.title{margin-bottom:2.8pt}.meta{margin-bottom:1.4pt}
.pair{margin-top:4pt}.pair th{width:97.5pt;padding:0 6pt 8.9pt 0}.pair td{padding-bottom:8.9pt}
.edu td.yr{width:66pt;padding-left:3pt}.edu div{line-height:15.8pt}.edu{margin-top:4pt}`;

/** Carlito has neither hyphen, so both print as U+002D. Soft hyphens and zero-width characters print as nothing, so they are dropped. */
export const sub = (s: string) => s.replace(/[\u2010\u2011]/g, '-').replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '');
const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ENTITIES[c]);
/** For `content:'…'`: the quote and the backslash end a CSS string, `<` could end the style element. */
const cssString = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/</g, '\\3C ');
/** A contact value on one line: a newline would break the CSS string. */
const oneLine = (s: string | null) => sub(s ?? '').replace(/\s+/g, ' ').trim();

/** An address that means the same as a `mailto:` link: no character a URL reads as anything else. */
export const MAIL = /^[A-Za-z0-9._+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const mail = (email: string) => (MAIL.test(email) ? `<a href="mailto:${esc(email)}">${esc(email)}</a>` : esc(email));

/** Escaped text with `<b>`/`<i>` around each run's first occurrence after the one before. */
function rich(text: string, runs: Run[]) {
  const t = sub(text);
  let html = '';
  let done = 0;
  for (const run of runs) {
    const s = sub(run.s);
    const from = t.indexOf(s, done);
    if (from < 0) continue;
    let marked = esc(s);
    if (run.i) marked = `<i>${marked}</i>`;
    if (run.b) marked = `<b>${marked}</b>`;
    html += esc(t.slice(done, from)) + marked;
    done = from + s.length;
  }
  return html + esc(t.slice(done));
}

/** The builder makes a pair only of "Label: rest"; anything else prints as a plain line. */
export const isPair = (b: Block | undefined) => b?.kind === 'pair' && b.text.includes(': ');

/** A pair's two cells; each takes the runs on its own. */
export const cells = (text: string) => {
  const cut = text.indexOf(': ');
  return [text.slice(0, cut + 1), text.slice(cut + 2)];
};

const row = ({ text, runs }: TextBlock) => {
  const [label, value] = cells(text);
  return `<tr><th>${rich(label, runs)}</th><td>${rich(value, runs)}</td></tr>`;
};

function markup(b: Block): string {
  switch (b.kind) {
    case 'job':
      return `<div class="job"><p class="title">${rich(b.lines[0], [])}</p><p class="meta">${rich(b.lines[1], [])}</p></div>`;
    case 'education':
      return `<table class="edu"><tr><td class="yr">${rich(b.head.dates, [])}</td><td>${b.lines.map((l, n) => `<div>${n ? rich(l, []) : `<b>${rich(l, [])}</b>`}</div>`).join('')}</td></tr></table>`;
    // A certification is Education's look with one line: the year beside it, the name bold and the issuer after it.
    case 'certification':
      return `<table class="edu"><tr><td class="yr">${rich(b.head.dates, [])}</td><td>${b.lines.map((l) => `<div>${rich(l, [{ s: b.head.title, b: true }])}</div>`).join('')}</td></tr></table>`;
    case 'bullet':
      return `<p class="li">${rich(b.text, b.runs)}</p>`;
    case 'label':
      return `<p class="label">${rich(b.text, b.runs)}</p>`;
    case 'plain':
      // Only the job's skills line is a plain block of no record line.
      return `<p${b.ids.length ? '' : ' class="label"'}>${rich(b.text, b.runs)}</p>`;
    case 'pair':
      return isPair(b) ? row(b) : `<p>${rich(b.text, b.runs)}</p>`;
  }
}

/** The printed strings of a block, in print order. A certification gives its year only when it has one, so no empty
 * string reaches the check that the PDF holds every string (backlog 298). */
const printed = (b: Block) => (!('head' in b) ? [b.text] : b.kind === 'job' ? b.lines : b.kind === 'certification' ? (b.head.dates ? [b.head.dates, ...b.lines] : b.lines) : [b.head.dates, ...b.lines]);
const recordIds = (b: Block) => ('id' in b ? b.id : b.ids.join(',') || 'heading');

export function render(doc: ResumeDoc, contact: Contact): Rendered {
  const name = oneLine(contact.fullName);
  const city = oneLine(contact.city);
  const phone = oneLine(contact.phone);
  const email = oneLine(contact.email);
  const reach = [phone, email].filter(Boolean).join(' • ');
  const lines = [name, city, reach].filter(Boolean).map((text) => ({ text, where: 'contact' }));
  const reachHtml = [esc(phone), mail(email)].filter(Boolean).join(' • ');
  const spans = [esc(city), reachHtml].filter(Boolean).map((s) => `<span>${s}</span>`).join('');
  let body = (name ? `<h1>${esc(name)}</h1>` : '') + (spans ? `<div class="contact">${spans}</div>` : '');
  for (const { title, blocks } of doc.sections) {
    lines.push({ text: sub(title), where: 'heading' });
    body += `<h2>${rich(title, [])}</h2>`;
    blocks.forEach((b, n) => {
      lines.push(...printed(b).map((text) => ({ text: sub(text), where: recordIds(b) })));
      // Neighbouring pairs share one table.
      if (isPair(b) && !isPair(blocks[n - 1])) body += '<table class="pair">';
      body += markup(b);
      if (isPair(b) && !isPair(blocks[n + 1])) body += '</table>';
    });
  }
  const header = name ? [name, reach].filter(Boolean).join(' ') : '';
  const margins = name
    ? `@page{@top-left{content:'${cssString(name)}';font:10.5pt R;vertical-align:bottom;padding:0 0 3pt 8pt}@top-right{content:'${cssString(reach)}';font:10.5pt R;vertical-align:bottom;padding:0 8pt 3pt 0}}@page:first{@top-left{content:none}@top-right{content:none}}`
    : '';
  const html = `<!doctype html><html lang=en><head><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:"><title>Resume</title><style>${faces()}${BASE}${margins}${TUNED}</style></head><body>${body}</body></html>`;
  return { html, text: lines.map((l) => l.text).join(' '), lines, header, contact: { name, city, reach }, hash: createHash('sha256').update(html).digest('hex') };
}

type PrintStage = 'launch' | 'content' | 'pdf';
export class PrintFailed extends Error {
  constructor(readonly stage: PrintStage) {
    super(`The resume print failed at ${stage}`);
  }
}

const log = new Logger('resumes');

/** A whole print measures 330-450 ms. */
const PRINT_MS = 30_000;

/** The page runs no script and gets nothing from the network; the `data:` fonts never pass the route. */
export async function printPdf(html: string, bound = PRINT_MS): Promise<Buffer> {
  const started = Date.now();
  let stage: PrintStage = 'launch';
  let browser: Browser | undefined;
  // One deadline for the whole print: `page.pdf` takes no timeout of its own.
  const deadline = AbortSignal.timeout(bound);
  const late = new Promise<never>((_, reject) => deadline.addEventListener('abort', () => reject(deadline.reason)));
  late.catch(() => undefined);
  const print = async (chrome: Browser) => {
    const page = await (await chrome.newContext({ javaScriptEnabled: false })).newPage();
    await page.route('**/*', (route) => route.abort());
    await page.setContent(html, { waitUntil: 'load' });
    stage = 'pdf';
    return page.pdf({ preferCSSPageSize: true, tagged: true });
  };
  try {
    browser = await chromium.launch({ ...launchOptions(), headless: true, timeout: bound });
    // Chrome started, so what fails from here on did not fail to start it. A launch that outran the bound stays the launch's.
    if (!deadline.aborted) stage = 'content';
    return await Promise.race([print(browser), late]);
  } catch (e) {
    // The name only: a message can quote the page.
    log.warn({ event: 'resume-print', stage, error: e instanceof Error ? e.name : typeof e, ms: Date.now() - started });
    throw new PrintFailed(stage);
  } finally {
    // A hung close must not hold the one print: it gets what is left of the deadline, then is left behind. With none left, the print
    // has already been reported.
    const over = deadline.aborted;
    await Promise.race([browser?.close(), late]).catch((e: unknown) => {
      if (!over) log.warn({ event: 'resume-print', stage: 'close', error: e instanceof Error ? e.name : typeof e });
    });
  }
}
