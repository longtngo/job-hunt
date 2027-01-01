import type { Block, ResumeDoc, TextBlock } from '@jh/shared';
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

// Where a page ends depends on the fill above it, so each arm is printed at the fills that stranded it.
it.each<[string, number[], TextBlock['kind']]>([
  ['a heading and a job head under their first bullet', [36, 37], 'bullet'],
  ['a job head and a label over theirs', [34], 'label'],
])('a page does not end with %s', async (_, fills, first) => {
  const words = 'keeps the billing service running and writes the notes for the next person who has to read them';
  const job = (n: number): ResumeDoc['sections'][number]['blocks'][number] => ({ kind: 'job', id: `j${n}`, head: { title: 'T', employer: 'E', place: '', dates: '' }, lines: [`Developer ${n}`, `Employer ${n} • 2020`] });
  const two = bullet(`${words} ${words}`);
  const points = (n: number) => Array.from({ length: n }, (_, i) => bullet(`Point ${i}`));
  for (const fill of fills) {
    const doc: ResumeDoc = {
      v: 1,
      sections: first === 'label'
        ? [{ title: 'EXPERIENCE', blocks: [job(1), ...points(fill), job(2), { kind: 'label', text: 'Highlights:', runs: [], ids: [] }, two, bullet('Short'), job(3), bullet('Last')] }]
        : [{ title: 'SKILLS', blocks: points(fill) }, { title: 'EXPERIENCE', blocks: [job(2), two, two, two] }],
    };
    const pages = await pagesOf(await printPdf(render(doc, contact).html));
    expect(pages.length, `fill ${fill}`).toBeGreaterThan(1);
    for (const page of pages.slice(0, -1)) expect(page.trim(), `fill ${fill}`).not.toMatch(/(Employer \d • 2020|Developer \d|Highlights:|EXPERIENCE)$/);
  }
}, 60_000);

// Backlog 298: three certifications push the resume onto one more page, and the fill above them was measured (16 points).
it('a list of certifications pushes the resume onto one more page, and none of them splits', async () => {
  const words = 'keeps the billing service running and writes the notes for the next person who has to read them';
  const points = (n: number) => Array.from({ length: n }, (_, i) => bullet(`Point ${i} ${words} ${words}`));
  const cert = (n: number): Block => ({ kind: 'certification', id: `x${n}`, head: { title: `Certification ${n}`, employer: `Issuer ${n}`, place: '', dates: `20${10 + n}` }, lines: [`Certification ${n}, Issuer ${n}`] });
  const doc = (n: number): ResumeDoc => ({
    v: 1,
    sections: [
      { title: 'EXPERIENCE', blocks: points(16) },
      { title: 'EDUCATION', blocks: [{ kind: 'education', id: 'e1', head: { title: 'BSc Computing', employer: 'State University', place: '', dates: '2012 - 2016' }, lines: ['BSc Computing', 'State University'] }] },
      // With none, the document has no certifications section at all, as today.
      ...(n ? [{ title: 'CERTIFICATIONS', blocks: Array.from({ length: n }, (_, i) => cert(i + 1)) }] : []),
    ],
  });
  expect(await pagesOf(await printPdf(render(doc(0), contact).html))).toHaveLength(1);
  const pages = await pagesOf(await printPdf(render(doc(3), contact).html));
  expect(pages).toHaveLength(2);
  // The heading never stands alone at the end of a page, and a certification keeps its year beside its name.
  for (const page of pages.slice(0, -1)) expect(page.trim()).not.toMatch(/CERTIFICATIONS$/);
  const certs = pages.flatMap((p) => p.split('\n')).filter((l) => /Certification \d, Issuer \d/.test(l));
  expect(certs).toHaveLength(3);
  for (const line of certs) expect(line).toMatch(/^\d{4} Certification \d, Issuer \d$/);
}, 60_000);
