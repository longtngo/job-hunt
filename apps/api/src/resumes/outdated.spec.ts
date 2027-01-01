import type { ResumeDoc, WordingChange } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { jobResumeName } from './current';
import { outdatedOf, type Sheet } from './outdated';

const head = { title: 'Engineer', employer: 'Acme', place: '', dates: 'Feb 2021 - May 2024' };
const bullet = (id: string, text: string) => ({ kind: 'bullet' as const, text, runs: [], ids: [id] });
const doc = (...lines: [string, string][]): ResumeDoc => ({ v: 1, sections: [{ title: 'EXPERIENCE', blocks: [{ kind: 'job', id: 'j1', head, lines: ['Engineer', 'Acme'] }, ...lines.map(([id, text]) => bullet(id, text))] }] });
const added = { id: 'x', lineId: null, job: 'j1' } as WordingChange;
const sheet = (d: ResumeDoc, more: Partial<Sheet> = {}): Sheet => ({ doc: d, contact: { name: 'Alex Doe', city: 'Springfield', reach: 'alex@example.com' }, ids: { x: 'c4' }, draft: { terms: [], changes: [added], missing: [], jobs: 1, removed: 0 }, ...more });
const LINES: [string, string][] = [['b1', 'Ran 5 servers.'], ['c4', 'Kept the queues.']];
const approved = sheet(doc(...LINES));
const today = (d: ResumeDoc, more: Partial<Sheet> & { dropped?: number } = {}) => outdatedOf(approved, { ...sheet(d, more), dropped: more.dropped ?? 0, record: new Map() });
const withHead = (next: Partial<typeof head>) => {
  const d = structuredClone(doc(...LINES));
  Object.assign((d.sections[0].blocks[0] as { head: typeof head }).head, next);
  return d;
};
const serious = (what: string) => ({ serious: true, what });
const wording = { serious: false, what: 'some wording changed' };

describe('outdatedOf (design 6.2)', () => {
  it('the same words are not out of date, though an added line took another id', () => {
    expect(today(doc(...LINES))).toBeNull();
    expect(today(doc(['b1', 'Ran 5 servers.'], ['c9', 'Kept the queues.']), { ids: { x: 'c9' } })).toBeNull();
  });

  it.each([
    ['an end date', withHead({ dates: 'Feb 2021 - Jun 2024' }), 'your Acme end date changed'],
    ['a start date', withHead({ dates: 'Mar 2021 - May 2024' }), 'your Acme start date changed'],
    ['a title', withHead({ title: 'Lead' }), 'your Acme title changed'],
    ['a job added', { v: 1 as const, sections: [...doc(...LINES).sections, { title: 'X', blocks: [{ kind: 'job' as const, id: 'j2', head: { ...head, employer: 'Globex' }, lines: [] }] }] }, 'your Globex job was added'],
    ['a job gone', { v: 1 as const, sections: [{ title: 'EXPERIENCE', blocks: LINES.map(([id, text]) => bullet(id, text)) }] }, 'your Acme job is gone'],
    ['a figure', doc(['b1', 'Ran 6 servers.'], ['c4', 'Kept the queues.']), 'a number changed'],
    ['a line gone', doc(['c4', 'Kept the queues.']), 'a line on it is no longer in your record'],
  ])('%s is serious', (_, d, what) => expect(today(d)).toEqual(serious(what)));

  it('another detail printed under a head is serious', () => {
    const detail = structuredClone(doc(...LINES));
    (detail.sections[0].blocks[0] as { lines: string[] }).lines.push('Grade 3.6');
    expect(today(detail)).toEqual(serious('your Acme job changed'));
  });

  it('other contact details are serious', () => {
    expect(today(doc(...LINES), { contact: { ...approved.contact, city: 'Shelbyville' } })).toEqual(serious('your contact details changed'));
  });

  it.each([
    ['a new line', doc(...LINES, ['b9', 'Wrote 3 scripts.']), 0],
    ['other words with the same figures', doc(['b1', 'Looked after 5 servers.'], ['c4', 'Kept the queues.']), 0],
    ['a change the record no longer takes', doc(...LINES), 1],
  ])('%s is only wording', (_, d, dropped) => expect(today(d, { dropped })).toEqual(wording));

  it.each([
    ['is gone', [['f1', 'Kept 3 queues.']], serious('a line on it is no longer in your record')],
    ['has another figure', [['f1', 'Kept 3 queues.'], ['f2', 'Held 9 hosts.']], serious('a number changed')],
    ['has other words', [['f1', 'Kept 3 queues.'], ['f2', 'Looked after 8 hosts.']], wording],
  ])('an added line that was dropped, one of whose facts %s', (_, record, what) => {
    const facts = [{ id: 'f1', text: 'Kept 3 queues.' }, { id: 'f2', text: 'Held 8 hosts.' }];
    const copy = sheet(doc(...LINES), { draft: { ...approved.draft, changes: [{ ...added, facts }] } });
    expect(outdatedOf(copy, { ...sheet(doc(LINES[0])), dropped: 1, record: new Map(record as [string, string][]) })).toEqual(what);
  });

  it('cannot be told while no document can be built', () => expect(outdatedOf(approved, null)).toBeUndefined());
});

// Backlog 298: a certification is named by its name, because its issuer may be empty.
const CERT = { kind: 'certification' as const, id: 'x1', head: { title: 'AWS Certified Solutions Architect', employer: 'Amazon Web Services', place: '', dates: '2023' }, lines: ['AWS Certified Solutions Architect, Amazon Web Services'] };
const withCert = (...certs: (typeof CERT)[]): ResumeDoc => ({ v: 1, sections: [...doc(...LINES).sections, { title: 'CERTIFICATIONS', blocks: certs }] });
const against = (was: ResumeDoc, now: ResumeDoc) => outdatedOf(sheet(was), { ...sheet(now), dropped: 0, record: new Map() });

describe('outdatedOf and a certification (backlog 298)', () => {
  it('one added after the approval is serious', () => {
    expect(today(withCert(CERT))).toEqual(serious('your AWS Certified Solutions Architect certification was added'));
  });

  it('one gone from the record is serious', () => {
    expect(against(withCert(CERT), doc(...LINES))).toEqual(serious('your AWS Certified Solutions Architect certification is gone'));
  });

  it('one changed is serious, and its name stands where the employer would have been', () => {
    const bare = { ...CERT, head: { ...CERT.head, employer: '' }, lines: ['AWS Certified Solutions Architect'] };
    expect(against(withCert(bare), withCert({ ...bare, head: { ...bare.head, dates: '2024' } }))).toEqual(serious('your AWS Certified Solutions Architect certification changed'));
    // The issuer moving is the same change, not an employer name.
    expect(against(withCert(CERT), withCert({ ...CERT, head: { ...CERT.head, employer: 'CompTIA' }, lines: ['AWS Certified Solutions Architect, CompTIA'] }))).toEqual(serious('your AWS Certified Solutions Architect certification changed'));
  });

  it('a resume approved before this change, with none on record, is not out of date', () => {
    expect(today(doc(...LINES))).toBeNull();
    expect(against(doc(...LINES), doc(...LINES))).toBeNull();
  });

  it('jobs and education read as they did', () => {
    expect(today({ v: 1, sections: [...doc(...LINES).sections, { title: 'EDUCATION', blocks: [{ kind: 'education' as const, id: 'e1', head: { title: 'BSc', employer: 'State University', place: '', dates: '2016' }, lines: ['BSc', 'State University'] }] }] }))
      .toEqual(serious('your State University education was added'));
  });
});

describe('jobResumeName', () => {
  it.each([
    ['Lý Nguyễn', 'Quietloom', 'LN-Quietloom-2044.pdf'],
    ['Alex Doe', 'Đặng & Søn $(rm)|*[x] -\n"y"', 'AD-DangSonrmx-2044.pdf'],
    ['Œdipe Æsir', 'Weiß œuvre', 'OA-Weissoeuvr-2044.pdf'],
    ['', 'A very long company name', 'Averylongc-2044.pdf'],
    [null, '—', '2044.pdf'],
    ['Lý Nguyễn', 'Client not named', 'LN-2044.pdf'],
  ])('%j at %j', (name, company, file) => expect(jobResumeName(name, company, 2044)).toBe(file));
});
