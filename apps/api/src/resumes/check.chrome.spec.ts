import type { ResumeDoc, TextBlock } from '@jh/shared';
import { Logger } from '@nestjs/common';
import { checkPdf } from './check';
import { printPdf, render, type Contact, type Rendered } from './print';

const contact: Contact = { fullName: 'Alex Doe', city: 'Springfield', phone: '555-0100', email: 'alex@example.com' };
const block = (text: string, id: string, kind: TextBlock['kind'] = 'bullet'): TextBlock => ({ kind, text, runs: [], ids: [id] });
const docOf = (...blocks: TextBlock[]): ResumeDoc => ({ v: 1, sections: [{ title: 'EXPERIENCE', blocks }] });
const doc = docOf(
  block('Cut costs by half', 'c1'),
  block('Uses LangChain-based tools', 'c2'),
  // Long enough to wrap after a hyphen.
  block('front-end '.repeat(40), 'c3'),
  block('Languages: Go and TypeScript', 'c4', 'pair'),
);
const good = render(doc, contact);
/** The render's page with one thing changed; a `find` that hits nothing fails here. */
const spliced = (find: string | RegExp, put: string) => {
  const html = good.html.replace(find, put);
  expect(html).not.toBe(good.html);
  return html;
};
/** Prints `html` (the render's own unless changed) and checks it against what the render says it holds. */
const checked = async (r: Rendered, html = r.html) => checkPdf(await printPdf(html), r);

it('passes on what render printed', async () => {
  expect(await checked(good)).toEqual({ ok: true, pages: 1 });
}, 60_000);

it('a character no font has (U+E123) names the character and its line, and logs no line text (I4)', async () => {
  const warn = vi.spyOn(Logger.prototype, 'warn');
  const bad = render(docOf(block('Cut costs by half', 'c1'), block('Uses LangChain\uE123based tools', 'c2'), block('Ships', 'c3')), contact);
  // Lines 0-2 are the contact, 3 the heading.
  expect(await checked(bad)).toEqual({ ok: false, pages: 1, why: 'char', char: '\uE123', where: 'c2', line: 5 });
  expect(warn.mock.lastCall?.[0]).toEqual({ event: 'resume-print', stage: 'check', reason: 'char', pages: 1, char: '\uE123' });
  warn.mockRestore();
}, 60_000);

it('a raw U+2011 (render bypassed) comes out in another font and is named', async () => {
  const got = await checked(good, spliced('LangChain-based', 'LangChain\u2011based<b></b>'));
  expect(got).toMatchObject({ ok: false, why: 'font', line: 5, where: 'c2' });
  // pdfjs may read the fallback glyph back as U+2010.
  expect(['\u2010', '\u2011']).toContain(!got.ok && got.char);
}, 60_000);

it('a line set in another font names its first character and that line, not an earlier one holding the character', async () => {
  const got = await checked(good, spliced('</style>', '.li+.li+.li{font-family:monospace}.li::before{font-family:R}</style>'));
  // Line 4, "half", holds an "f" too.
  expect(got).toEqual({ ok: false, pages: 1, why: 'font', char: 'f', where: 'c3', line: 6 });
  // Here the first item in the other font is a space.
  expect(await checked(good, spliced('</style>', '.li+.li{font-family:monospace}</style>'))).toMatchObject({ why: 'font', char: '●' });
}, 60_000);

it('a letter the PDF reads as a space is named', async () => {
  expect(await checked(good, spliced('costs by', 'co ts by'))).toEqual({ ok: false, pages: 1, why: 'char', char: 's', where: 'c1', line: 4 });
}, 60_000);

it('positioned bullets fail the order check', async () => {
  const css = '.li{position:relative}.li::before{position:absolute;left:18pt;top:-2pt;font-size:16pt;line-height:1}';
  expect(await checked(good, spliced('</style>', `${css}</style>`))).toMatchObject({ ok: false, why: 'order' });
}, 60_000);

it('a swapped pair cell fails the order check', async () => {
  const swapped = spliced(/(<tr>)(<th>[^<]*<\/th>)(<td>[^<]*<\/td>)/, '$1$3$2 ');
  expect(await checked(good, swapped)).toMatchObject({ ok: false, why: 'order' });
}, 60_000);

it('text printed after the last line fails the order check', async () => {
  expect(await checked(good, spliced('</body>', '<p>extra words</p></body>'))).toEqual({ ok: false, pages: 1, why: 'order' });
}, 60_000);

it('only the running header at the top of a page 2+ is taken out, not the same words in a line (Review Focus 4)', async () => {
  const long = render(docOf(...Array.from({ length: 70 }, (_, n) => block(`Alex Doe 555-0100 • alex@example.com point ${n}`, `c${n}`))), contact);
  expect(await checked(long)).toEqual({ ok: true, pages: 2 });
}, 60_000);

it('page 1 keeps a first line that reads like the running header (no city)', async () => {
  expect(await checked(render(doc, { ...contact, city: null }))).toEqual({ ok: true, pages: 1 });
}, 60_000);

it.each([
  ['a soft hyphen', 'Cut co\u00ADsts by half'],
  ['zero-width characters', 'Cut\u200B co\u200Cs\u200Dts\u2060 by\uFEFF half'],
  ['a ligature', 'Cut \uFB01ve costs'],
])('passes a line holding %s', async (_, text) => {
  expect(await checked(render(docOf(block(text, 'c1')), contact))).toEqual({ ok: true, pages: 1 });
}, 60_000);

it('an emoji still fails as another font, on its line', async () => {
  const r = render(docOf(block('Cut costs', 'c1'), block('Ships \u{1F680} daily', 'c2')), contact);
  expect(await checked(r)).toMatchObject({ ok: false, why: 'font', line: 5, char: '\u{1F680}' });
}, 60_000);
