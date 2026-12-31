import type { ResumeDoc, TextBlock } from '@jh/shared';
import { extractText, getDocumentProxy } from 'unpdf';
import { startFixtureServer } from '../test/fixture-server';
import { printPdf, render } from './print';

const contact = { fullName: 'Alex Doe', city: 'Springfield', phone: '555-0100', email: 'alex@example.com' };
const docOf = (...blocks: TextBlock[]): ResumeDoc => ({ v: 1, sections: [{ title: 'EXPERIENCE', blocks }] });
const bullet = (text: string, runs: TextBlock['runs'] = []): TextBlock => ({ kind: 'bullet', text, runs, ids: ['c1'] });
const pagesOf = async (pdf: Buffer) => (await extractText(new Uint8Array(pdf))).text;

it('runs no script and makes no request; a line of markup prints as text (I11)', async () => {
  const server = await startFixtureServer({ '/a': { html: 'x' } });
  try {
    // Unescaped and without the CSP meta: only the browser's own settings stand between this and the server.
    const raw = `<p id="p">quiet</p><script>document.getElementById('p').textContent = 'ran'; fetch('${server.url('/js')}')</script><img src="${server.url('/img')}">`;
    const [text] = await pagesOf(await printPdf(raw));
    expect(text).toContain('quiet');
    expect(text).not.toContain('ran');
    const line = `<script>document.title='ran'</script><img src=${server.url('/a')}>`;
    const printed = (await pagesOf(await printPdf(render(docOf(bullet(line)), contact).html))).join(' ');
    expect(printed).toContain('<script>document.title=');
    expect(server.hits).toEqual([]);
  } finally {
    await server.close();
  }
}, 60_000);

it('the PDF embeds only Carlito, in its three faces', async () => {
  const { html } = render(docOf(bullet('Regular, bold and italic words', [{ s: 'bold', b: true }, { s: 'italic', i: true }])), contact);
  const doc = await getDocumentProxy(new Uint8Array(await printPdf(html)), { fontExtraProperties: true });
  const page = await doc.getPage(1);
  const { items } = await page.getTextContent();
  await page.getOperatorList();
  const names = new Set(items.flatMap((i) => ('fontName' in i ? [(page.commonObjs.get(i.fontName) as { name: string }).name.replace(/^[A-Z]+\+/, '')] : [])));
  expect([...names].sort()).toEqual(['Carlito-Bold', 'Carlito-Italic', 'Carlito-Regular']);
}, 60_000);

it('a page 2+ has the running header, page 1 has not', async () => {
  const r = render(docOf(...Array.from({ length: 80 }, (_, n) => bullet(`Point number ${n}`))), contact);
  const pages = await pagesOf(await printPdf(r.html));
  expect(pages.length).toBeGreaterThan(1);
  // On page 1 the contact line is the only place the email stands.
  expect(pages[0].split('alex@example.com')).toHaveLength(2);
  for (const page of pages.slice(1)) expect(page.replace(/\s+/g, ' ').startsWith(r.header)).toBe(true);
}, 60_000);
