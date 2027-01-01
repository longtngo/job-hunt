import type { Block, ResumeDoc } from '@jh/shared';
import mammoth from 'mammoth';
import { expect, it } from 'vitest';
import { render } from './print';
import { toWord, wordName } from './word';

const head = { title: 'Engineer', employer: 'Initech', place: '', dates: '' };
const text = (kind: 'bullet' | 'plain' | 'label' | 'pair', s: string, more: object = {}): Block => ({ kind, text: s, runs: [], ids: ['x'], ...more });
const doc: ResumeDoc = { v: 1, sections: [
  { title: 'SUMMARY', blocks: [text('plain', 'I build <web> services & tools.')] },
  { title: 'EXPERIENCE', blocks: [
    { kind: 'job', id: 'j1', head, lines: ['Engineer', 'Initech • Feb 2021 - May 2024'] },
    text('label', 'Highlights:'),
    text('bullet', 'Cut the cut time by half.', { runs: [{ s: 'cut', b: true }, { s: 'half', i: true }] }),
    text('bullet', 'Non\u2011breaking and soft\u00ADhyphen.\u0000\u000B'),
    text('plain', 'Key tools: Go', { ids: [], runs: [{ s: 'Key tools:', b: true }] }),
  ] },
  { title: 'SKILLS', blocks: [text('pair', 'Databases: Postgres, Redis'), text('pair', 'Languages and every other long label there is: Go')] },
  { title: 'EDUCATION', blocks: [{ kind: 'education', id: 'e1', head: { ...head, dates: '2011' }, lines: ['BSc', 'City College'] }, { kind: 'education', id: 'e2', head: { ...head, dates: '2009' }, lines: ['Diploma'] }] },
] };
const contact = { fullName: 'Alex Doe', city: 'Springfield', phone: '555-0100', email: 'alex@example.com' };
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

it('the Word file reads as the PDF does: the same words in the same order, and the same ones marked', async () => {
  const page = render(doc, contact);
  const buffer = await toWord(doc, page.contact);
  const { value } = await mammoth.extractRawText({ buffer });
  // eslint-disable-next-line no-control-regex
  expect(flat(value)).toBe(flat(page.text.replace(/[\x00\x0B]/g, '')));
  const html = (await mammoth.convertToHtml({ buffer })).value;
  expect(html).toContain('Cut the <strong>cut</strong> time by <em>half</em>.');
  expect(html).toContain('<strong>Databases:</strong>');
  expect(html).toContain('<a href="mailto:alex@example.com">');
  expect(html.match(/<li>/g)).toHaveLength(2);
});

it.each([['no name', { fullName: null }], ['only a phone', { city: null, email: null }], ['nothing', { fullName: null, city: null, phone: null, email: null }]])('a header with %s still reads the same', async (_n, without) => {
  const page = render(doc, { ...contact, ...without });
  // eslint-disable-next-line no-control-regex
  expect(flat((await mammoth.extractRawText({ buffer: await toWord(doc, page.contact) })).value)).toBe(flat(page.text.replace(/[\x00\x0B]/g, '')));
});

it('is named as the PDF is', () => expect(wordName('AD-Acme-7.pdf')).toBe('AD-Acme-7.docx'));
