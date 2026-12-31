import { Logger } from '@nestjs/common';
import { readPdf } from './pdf';
import type { Rendered } from './print';

/** The one check of a printed resume: every item in Carlito, and the text that was asked for, in order (backlog 246). */

/** `line`: the failing line's index in `Rendered.lines`, `where` its record; neither for `order`. */
export type Check = { ok: true; pages: number } | { ok: false; pages: number; why: 'char' | 'font' | 'order'; char?: string; where?: string; line?: number };

const log = new Logger('resumes');

/** Both sides: ligatures and other compatibility forms spelled out, bullets out, a word broken after its hyphen rejoined, one space between words. */
const normal = (s: string) => s.normalize('NFKC').replace(/[•●]/g, ' ').replace(/-\s+/g, '-').replace(/\s+/g, ' ').trim();

export async function checkPdf(pdf: Buffer, r: Pick<Rendered, 'text' | 'lines' | 'header'>): Promise<Check> {
  const read = await readPdf(pdf);
  const pages = read.length;
  const fail = (why: 'char' | 'font' | 'order', char?: string, at?: number): Check => {
    // The line that holds offset `at` of the document text.
    const line = at === undefined ? -1 : r.lines.findIndex((_, i) => normal(r.lines.slice(0, i + 1).map((l) => l.text).join(' ')).length > at);
    log.warn({ event: 'resume-print', stage: 'check', reason: why, pages, char });
    return { ok: false, pages, why, ...(char && { char }), ...(line >= 0 && { line, where: r.lines[line].where }) };
  };
  const header = normal(r.header);
  const texts: string[] = [];
  /** A page as read, less the running header at the top of a page 2+. */
  const body = (n: number, text: string) => {
    const read = normal(text);
    return n > 1 && read.startsWith(header) ? read.slice(header.length) : read;
  };
  let foreign = false;
  /** The first character seen in another font: an item of only spaces names none. */
  let char: string | undefined;
  /** Where the document text has got to before it. Its place, as pdfjs can read it back as another character. */
  let charAt: number | undefined;
  for (const [i, items] of read.entries()) {
    const n = i + 1;
    let text = '';
    for (const item of items) {
      if (!item.font.includes('Carlito')) {
        foreign = true;
        if (char === undefined && item.str.trim()) {
          char = [...item.str.trim()][0];
          charAt = normal([...texts, body(n, text)].join(' ')).length;
        }
      }
      text += item.str + (item.hasEOL ? '\n' : '');
    }
    texts.push(body(n, text));
  }
  if (foreign) return fail('font', char, charAt);
  const got = normal(texts.join(' '));
  const want = normal(r.text);
  if (got === want) return { ok: true, pages };
  let k = 0;
  while (got[k] === want[k]) k++;
  // A glyph Chrome had no font for reads as a space or U+0000.
  if ((got[k] !== ' ' && got[k] !== '\0') || !/\S/.test(want[k] ?? '')) return fail('order');
  return fail('char', String.fromCodePoint(want.codePointAt(k) as number), k);
}
