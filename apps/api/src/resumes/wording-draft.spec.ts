import { emptyCareer, lineOf, WORDING_MAX_TEXT, type Answer, type Career, type Job, type Line, type ResumeWordingCall, type WordingChange, type WordingDraft, type WordingMissing, type WordingPut } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { buildDocument } from './document';
import { buildContext } from './wording-check';
import { applyPut, dismissed247, dismissedOf, draftRecord, fromProposal, rebase } from './wording-draft';
import type { FoundTerm } from './wording-find';

const rec = (id: string, src: string): Line => ({ id, source: 'resume', status: 'in', src, text: src });
const head = (title: string, employer: string, dates: string) => ({ title, employer, place: '', dates });
const job = (id: string, lines: Line[], more: Partial<Job> = {}): Job => ({
  id, source: 'resume', status: 'in', onResume: 'yes', heads: {}, picks: {}, skills: [], lines, ...more,
});
const career: Career = {
  ...emptyCareer(),
  next: 50,
  summary: [rec('sum', 'Builds back ends in Python')],
  lists: [rec('tool', 'Tooling: Docker, Git'), rec('db', 'Databases: Postgres')],
  jobs: [
    job('j1', [rec('api', 'Built REST services on Postgres'), rec('unit', 'Ran 250+ unit tests on every merge')], { heads: { resume: head('Developer', 'Northwind Labs', '2019 - 2021') } }),
    job('j2', [], { onResume: 'gone' }),
  ],
};
const upload = [
  'Sam Rivera', 'sam@example.com', 'SUMMARY', 'Builds back ends in Python', 'SKILLS', 'Tooling: Docker, Git', 'Databases: Postgres',
  'EXPERIENCE', 'Developer', 'Northwind Labs • 2019 - 2021', '• Built REST services on Postgres', '• Ran 250+ unit tests on every merge',
].join('\n');
const docOf = (c: Career) => {
  const out = buildDocument({ text: upload, career: c, emphasis: null, person: { fullName: 'Sam Rivera', email: 'sam@example.com' }, city: null });
  if (!('doc' in out)) throw new Error(JSON.stringify(out.refused));
  return out.doc;
};
const ctxOf = (c: Career) => buildContext(docOf(c), c, [], []);
const ctx = ctxOf(career);

const term = (name: string, group: FoundTerm['group'], jobIds: number[]): FoundTerm => ({
  term: name, key: name.toLowerCase(), spellings: [name], jobs: jobIds.length, group, jobIds, hints: [],
});
const found = {
  worded: [term('PostgreSQL', 'worded', [1, 2, 3]), term('automated testing', 'worded', [2, 3, 4])],
  missing: [term('Agile', 'missing', [3, 4, 5]), term('Scrum', 'missing', [1, 2, 3])],
  kept: [term('Kanban', 'missing', [7, 8, 9])],
};
const ids = () => {
  let n = 0;
  return () => `w${++n}`;
};
const rewrite = (lineId: string, text: string, ...terms: string[]) => ({ lineId, text, terms, reason: 'Your resume says Postgres.' });
const PG = rewrite('api', 'Built REST services on PostgreSQL', 'PostgreSQL');
/** The prompt's groups: which terms each line was offered. */
const offer = (lines: Record<string, string[]>) => Object.entries(lines).map(([lineId, names]) => ({ lineId, terms: names.map((n) => ({ term: n, jobs: 3 })) }));
const OFFERED = offer({ api: ['PostgreSQL'], tool: ['automated testing'], unit: ['PostgreSQL'] });
const propose = (changes: ResumeWordingCall['changes'], homes: ResumeWordingCall['homes'] = [{ term: 'agile', lineId: 'tool' }, { term: 'Scrum', lineId: 'tool' }]) =>
  fromProposal(found, OFFERED, { changes, homes }, ctx, ids());
const base = propose([PG]);

type Over = { changes?: Record<string, Partial<WordingPut['changes'][number]>>; answers?: Record<string, Answer> };
/** The client's whole state with some of it changed. */
const put = (d: WordingDraft, over: Over = {}, newId = ids()) =>
  applyPut(d, {
    updatedAt: 0,
    changes: d.changes.map((c) => ({ id: c.id, text: c.text, checked: c.checked, status: c.status, ok: !!c.ask?.ok, ...over.changes?.[c.id] })),
    missing: d.missing.map((m) => ({ term: m.term, answer: over.answers && m.term in over.answers ? over.answers[m.term] : m.answer })),
  }, ctx, () => `p${newId()}`);
const used = (note = '', jobId = 'j1'): Answer => ({ used: true, job: jobId, note });
const plus = (d: WordingDraft, name = 'Agile', note = '') => put(d, { answers: { [name]: used(note) } });
const undo = (d: WordingDraft, name = 'Agile') => put(d, { answers: { [name]: null } });
const on = (d: WordingDraft, lineId: string | null = 'tool') => d.changes.find((c) => c.lineId === lineId) as WordingChange;
const answerOf = (d: WordingDraft, name: string) => d.missing.find((m) => m.term === name)?.answer;
const set = (d: WordingDraft, c: WordingChange, over: Partial<WordingPut['changes'][number]>) => put(d, { changes: { [c.id]: over } });

describe('fromProposal', () => {
  it('keeps a change with the record words, its term, the reason and the counts', () => {
    expect(base.changes).toEqual([{
      id: 'w1', lineId: 'api', job: null, kind: 'reworded', terms: ['PostgreSQL'], plus: [], old: 'Built REST services on Postgres',
      ai: 'Built REST services on PostgreSQL', text: 'Built REST services on PostgreSQL',
      reason: '3 jobs ask for PostgreSQL. Your resume says Postgres.', checked: null, status: 'new',
    }]);
    expect(base.jobs).toBe(5);
    expect(base.missing.at(-1)).toEqual({ term: 'Kanban', key: 'kanban', spellings: ['Kanban'], jobs: 3, home: null, answer: { used: false } });
  });
  it('a worded skill no kept change names joins the box, most asked first, with its home', () => {
    const many = { ...found, worded: [term('PostgreSQL', 'worded', [1, 2, 3]), term('automated testing', 'worded', [2, 3, 4, 5])] };
    const d = fromProposal(many, OFFERED, { changes: [PG], homes: [{ term: 'automated testing', lineId: 'tool' }, { term: 'PostgreSQL', lineId: 'db' }] }, ctx, ids());
    expect(d.missing.map((m) => [m.term, m.home])).toEqual([['automated testing', 'tool'], ['Agile', null], ['Scrum', null], ['Kanban', null]]);
    expect(d.terms.map((t) => t.group)).toEqual(['worded', 'worded', 'missing', 'missing']);
    expect(on(plus(d, 'automated testing')).plus).toEqual(['automated testing']);
    expect(dismissedOf(put(d, { answers: { 'automated testing': { used: false } } }))).toEqual(['automated testing', 'kanban']);
  });
  it('a skill the AI worked in without listing it is not in the box', () => {
    const d = propose([rewrite('api', 'Built REST services on PostgreSQL with automated testing', 'PostgreSQL')]);
    expect(d.missing.map((m) => m.term)).toEqual(['Agile', 'Scrum', 'Kanban']);
  });
  it('a skill the resume lacks is not in the box while a card names it', () => {
    const d = propose([rewrite('api', 'Built REST services on PostgreSQL in Agile', 'PostgreSQL')]);
    expect(d.changes).toHaveLength(1);
    expect(d.missing.map((m) => m.term)).toEqual(['automated testing', 'Scrum', 'Kanban']);
  });
  it('a dropped change leaves its skill in the box', () =>
    expect(propose([rewrite('api', 'Built 9 REST services on PostgreSQL', 'PostgreSQL')]).missing.map((m) => m.term)).toEqual(['Agile', 'automated testing', 'PostgreSQL', 'Scrum', 'Kanban']));
  it('the box holds 12, the least asked are cut, and the ones kept off come on top', () => {
    const n = (group: FoundTerm['group'], from: number, count: number) => Array.from({ length: count }, (_, i) => term(`S${from + i}`, group, Array.from({ length: 40 - from - i }, (_x, j) => j)));
    const d = fromProposal({ worded: n('worded', 10, 8), missing: n('missing', 20, 8), kept: found.kept }, [], { changes: [], homes: [] }, ctx, ids());
    expect(d.missing.map((m) => m.term)).toEqual(['S10', 'S11', 'S12', 'S13', 'S14', 'S15', 'S16', 'S17', 'S20', 'S21', 'S22', 'S23', 'Kanban']);
  });
  it("trims the AI's text and cuts a long reason", () => {
    const c = propose([{ ...PG, text: `${PG.text}\n`, reason: 'x'.repeat(200) }]).changes[0];
    expect([c.text, c.reason]).toEqual([PG.text, `3 jobs ask for PostgreSQL. ${'x'.repeat(120)}`]);
  });
  it('I12: two changes on one line: the second is dropped', () =>
    expect(propose([PG, rewrite('api', 'Built REST services with automated testing on Postgres', 'automated testing')]).changes.map((c) => c.terms)).toEqual([['PostgreSQL']]));
  it('I2: a term on a line it was not offered for is no change there', () =>
    expect(propose([rewrite('db', 'Databases: PostgreSQL', 'PostgreSQL'), PG]).changes.map((c) => c.lineId)).toEqual(['api']));
  it('a listed term the new text does not say is not counted, and stays open for another change', () => {
    const both = offer({ api: ['PostgreSQL', 'automated testing'] });
    const listed = fromProposal(found, both, { changes: [{ ...PG, terms: ['automated testing', 'PostgreSQL'] }], homes: [] }, ctx, ids());
    expect(listed.changes.map((c) => c.terms)).toEqual([['PostgreSQL']]);
  });
  it('an unknown reply term is dropped', () =>
    expect(propose([rewrite('api', PG.text, 'Terraform', 'PostgreSQL')]).changes[0].terms).toEqual(['PostgreSQL']));
  it('a reply that leaves the line as it is is no change', () =>
    expect(propose([rewrite('db', 'Databases: Postgres', 'PostgreSQL')]).changes).toEqual([]));
  it('a text too long to be sent back is dropped', () =>
    expect(propose([rewrite('api', `${PG.text} ${'and more '.repeat(230)}`, 'PostgreSQL')]).changes).toEqual([]));
  it('an AI change that says a new word is kept with an ask', () =>
    expect(propose([rewrite('api', `${PG.text} with Terraform`, 'PostgreSQL')]).changes[0].ask).toEqual({ words: ['Terraform'], ok: false }));
  // 'React Web Native' is merged into 'React Web': only the name sent passes unasked.
  it('a merged name in AI text is asked about, and a later save keeps the ask', () => {
    const web = { ...term('React Web', 'worded', [1, 2, 3]), spellings: ['React Web', 'React Web Native'] };
    const d = fromProposal({ worded: [web], missing: [], kept: [] }, offer({ api: ['React Web'] }), { changes: [rewrite('api', 'Built React Web Native services on Postgres', 'React Web')], homes: [] }, ctx, ids());
    expect(d.changes[0].ask).toEqual({ words: ['Native'], ok: false });
    expect(put(d).changes[0].ask).toEqual({ words: ['Native'], ok: false });
    // An edit elsewhere on the line does not make the name theirs.
    expect(set(d, d.changes[0], { text: `${d.changes[0].text} daily` }).changes[0].ask).toEqual({ words: ['Native'], ok: false });
    // Typed whole over words that had the short name, it is theirs.
    const short = fromProposal({ worded: [web], missing: [], kept: [] }, offer({ api: ['React Web'] }), { changes: [rewrite('api', 'Built React Web services on Postgres', 'React Web')], homes: [] }, ctx, ids());
    expect(set(short, short.changes[0], { text: 'Built React Web Native services on Postgres' }).changes[0].ask).toBeUndefined();
  });
  it('a merged name not written whole allows none of its words', () => {
    const auto = { ...term('test automation', 'worded', [1, 2, 3]), spellings: ['test automation', 'Cypress test automation'] };
    const plain = { ...ctx, lines: new Map(ctx.lines).set('tool', { ...ctx.lines.get('tool')!, text: 'Ran unit tests on every merge' }) };
    const d = fromProposal({ worded: [auto], missing: [], kept: [] }, offer({ tool: ['test automation'] }), { changes: [rewrite('tool', 'Ran test automation with Cypress on every merge', 'test automation')], homes: [] }, plain, ids());
    const edited = applyPut(d, {
      updatedAt: 0, missing: [],
      changes: d.changes.map((c) => ({ id: c.id, text: `${c.text} daily`, checked: null, status: c.status, ok: false })),
    }, plain, ids());
    expect([d.changes[0].ask, edited.changes[0].ask]).toEqual([{ words: ['Cypress'], ok: false }, { words: ['Cypress'], ok: false }]);
  });
  it("an AI question about a figure is still open after a save that changes nothing", () => {
    const d = propose([rewrite('unit', 'Ran 250+ PostgreSQL unit tests on every merge', 'PostgreSQL')]);
    expect(on(d, 'unit').ask).toEqual({ words: ['250+'], ok: false });
    expect(put(d).changes[0].ask).toEqual({ words: ['250+'], ok: false });
  });
  it("untouched AI text is asked on a save what Find asked, and one It's right closes it", () => {
    const old = 'Passed 12 audits against ISO/IEC 27001';
    const iso = { ...term('ISO 27001', 'worded', [1, 2, 3]), spellings: ['ISO 27001', 'ISO/IEC 27001'] };
    const audited = { ...ctx, lines: new Map(ctx.lines).set('tool', { ...ctx.lines.get('tool')!, text: old }) };
    const save = (d: WordingDraft, ok: boolean) => applyPut(d, {
      updatedAt: 0, missing: [],
      changes: d.changes.map((c) => ({ id: c.id, text: c.text, checked: c.checked, status: c.status, ok })),
    }, audited, ids());
    const d = fromProposal({ worded: [iso], missing: [], kept: [] }, offer({ tool: ['ISO 27001'] }), { changes: [rewrite('tool', 'Passed 12 ISO 27001 audits', 'ISO 27001')], homes: [] }, audited, ids());
    const open = { words: ['12', '27001'], ok: false };
    expect([d.changes[0].ask, save(d, false).changes[0].ask]).toEqual([open, open]);
    const right = save(d, true);
    expect([right.changes[0].ask, save(right, true).changes[0].ask]).toEqual([{ ...open, ok: true }, { ...open, ok: true }]);
  });
  it('a home that is not a list line is null', () =>
    expect(propose([], [{ term: 'Agile', lineId: 'unit' }]).missing[0].home).toBeNull());
});

describe('applyPut: + and x', () => {
  it('+ folds into the home line change; a note becomes its own change under the job', () => {
    const d = plus(plus(base), 'Scrum', 'Ran Scrum ceremonies');
    expect(on(d)).toMatchObject({ kind: 'added', old: 'Tooling: Docker, Git', text: 'Tooling: Docker, Git', terms: ['Agile', 'Scrum'], plus: ['Agile', 'Scrum'] });
    expect(on(d)).not.toHaveProperty('ask');
    expect(on(d, null)).toMatchObject({ job: 'j1', kind: 'added', old: '', ai: '', text: 'Ran Scrum ceremonies', terms: ['Scrum'], plus: [] });
    expect(on(d, null)).not.toHaveProperty('ask');
  });
  it('+ with no home needs a note (400)', () => {
    const d = propose([], []);
    expect(() => plus(d)).toThrow(expect.objectContaining({ status: 400, message: 'Write what you did with it.' }));
    expect(plus(d, 'Agile', 'Worked in Agile teams').changes.map((c) => c.lineId)).toEqual([null]);
  });
  it('+ on a job that does not print is refused', () =>
    expect(() => put(base, { answers: { Agile: used('x', 'j2') } })).toThrow(expect.objectContaining({ status: 400 })));
  it('a + on a term kept off earlier, once its x is undone, is not asked about', () => {
    const d = plus(undo(propose([], [{ term: 'Kanban', lineId: 'tool' }]), 'Kanban'), 'Kanban');
    expect(on(d).plus).toEqual(['Kanban']);
    expect(on(d)).not.toHaveProperty('ask');
  });
  it('x and its Undo, and which terms are kept off', () => {
    const d = put(base, { answers: { Agile: { used: false } } });
    expect(dismissedOf(d)).toEqual(['agile', 'kanban']);
    expect(dismissedOf(undo(d))).toEqual(['kanban']);
    expect(dismissedOf(plus(base))).toEqual(['kanban']);
  });
  it('an answer cannot turn into another one (400)', () =>
    expect(() => put(plus(base), { answers: { Agile: { used: false } } })).toThrow(expect.objectContaining({ status: 400 })));
  it('a change or a term the draft does not hold is 409', () => {
    const none = { updatedAt: 0, changes: [], missing: [] };
    const gone = { id: 'nope', text: '', checked: null, status: 'new' as const, ok: false };
    for (const bad of [{ ...none, changes: [gone] }, { ...none, missing: [{ term: 'nope', answer: null }] }])
      expect(() => applyPut(base, bad, ctx, ids())).toThrow(expect.objectContaining({ status: 409, message: 'It changed. Look again.' }));
  });
  it('Undo of + takes the term out and its note, and leaves the other terms', () => {
    const d = undo(plus(plus(base, 'Agile', 'Worked in Agile teams'), 'Scrum'));
    expect(d.changes.map((c) => [c.lineId, c.terms])).toEqual([['api', ['PostgreSQL']], ['tool', ['Scrum']]]);
    expect(answerOf(d, 'Agile')).toBeNull();
  });
  it('Undo of the last + removes a change left at its old words', () => {
    expect(undo(plus(base)).changes.map((c) => c.lineId)).toEqual(['api']);
    const kept = plus(base);
    expect(undo(set(kept, on(kept), { status: 'old' })).changes.map((c) => c.lineId)).toEqual(['api']);
  });
});

it('a + takes its term off the shared list, also where a job\'s window put it there', () => {
  const next = put(base, { answers: { Agile: { used: true, job: 'j1', note: '' } } });
  expect(dismissed247(['agile', 'scrum'], base, next)).toEqual(['scrum']);
});

describe('card semantics', () => {
  /** An AI rewrite of the tooling line, with Agile added on it. */
  const mixed = plus(propose([rewrite('tool', 'Tooling: Docker, Git, automated testing', 'automated testing')]));

  it('Use the old words drops the line to its old words; the + answer is kept as such', () => {
    const d = set(mixed, on(mixed), { status: 'old' });
    expect(lineOf(on(d))).toBe('Tooling: Docker, Git');
    expect(answerOf(d, 'Agile')).toEqual(used());
    expect(draftRecord(career, d).career).toBe(career);
  });
  it('+ on a change kept at its old words sets it new and returns its earlier taken-out terms to unanswered', () => {
    const d = plus(set(mixed, on(mixed), { status: 'old' }), 'Scrum');
    expect(on(d)).toMatchObject({ status: 'new', plus: ['Scrum'], terms: ['automated testing', 'Scrum'] });
    expect(answerOf(d, 'Agile')).toBeNull();
    expect(lineOf(on(d))).toBe('Tooling: Docker, Git, automated testing, Scrum');
    // Freed by a + on a term listed before it: the client still sends the freed one as answered.
    const other = plus(set(d, on(d), { status: 'old' }), 'Agile');
    expect([answerOf(other, 'Scrum'), on(other).plus]).toEqual([null, ['Agile']]);
  });
  it('a taken-out term whose note still prints stays answered', () => {
    const noted = plus(base, 'Agile', 'Worked in Agile teams');
    expect(answerOf(plus(set(noted, on(noted), { status: 'old' }), 'Scrum'), 'Agile')).toEqual(used('Worked in Agile teams'));
  });
  it('Edit keeps the typed text, clears plus, and the + answers stay', () => {
    const typed = 'Tooling: Docker, Git, automated testing, Agile';
    const d = set(mixed, on(mixed), { text: typed });
    expect(on(d)).toMatchObject({ text: typed, plus: [], status: 'new' });
    expect(answerOf(d, 'Agile')).toEqual(used());
  });
  it('the editor’s text is compared with the printed line: a + term deleted there goes, and nothing retyped is no edit', () => {
    const line = lineOf(on(mixed));
    expect(set(mixed, on(mixed), { text: line, typed: true })).toEqual(mixed);
    const cut = set(mixed, on(mixed), { text: on(mixed).text, typed: true });
    expect([on(cut).plus, lineOf(on(cut))]).toEqual([[], on(mixed).text]);
    // Their words typed back to the AI's are still the whole line.
    const theirs = set(mixed, on(mixed), { text: 'Tooling: Make' });
    expect(on(set(theirs, on(theirs), { text: on(theirs).ai, typed: true })).plus).toEqual([]);
  });
  it('the editor’s text on a card at its old words is always what prints, those words too', () => {
    const old = set(mixed, on(mixed), { status: 'old' });
    const d = set(old, on(old), { text: on(old).old, status: 'new', typed: true });
    expect([on(d).status, lineOf(on(d))]).toEqual(['new', on(old).old]);
  });
  it('words typed on a card at its old words print', () => {
    const d = set(mixed, on(mixed), { status: 'old' });
    expect(lineOf(on(set(d, on(d), { text: 'Tooling: Docker' })))).toBe('Tooling: Docker');
    // But not when the same save puts the old words back.
    expect(on(set(mixed, on(mixed), { text: 'Tooling: Docker', status: 'old' })).status).toBe('old');
  });
  it('a + whose line would be too long to be saved back is refused, and one that just fits is not', () => {
    const d = (length: number) => set(mixed, on(mixed), { text: 'x'.repeat(length) });
    const fits = WORDING_MAX_TEXT - ', Scrum'.length;
    expect(lineOf(on(plus(d(fits), 'Scrum')))).toHaveLength(WORDING_MAX_TEXT);
    expect(() => plus(d(fits + 1), 'Scrum')).toThrow('That line is too long to take Scrum.');
  });
  it('Use the new version is refused when your + terms make its line too long', () => {
    const long = 'Tooling: Docker, Git, automated testing '.padEnd(WORDING_MAX_TEXT, 'x');
    const d = propose([rewrite('tool', long, 'automated testing')]);
    const short = plus(set(d, on(d), { text: 'Tooling: Docker' }));
    expect(() => set(short, on(short), { text: long })).toThrow('That line is too long to take Agile.');
  });
  it('the old words are always allowed, however long the line is', () => {
    const long = { ...base, changes: [{ ...base.changes[0], old: 'x'.repeat(WORDING_MAX_TEXT + 1) }] };
    expect(set(long, on(long, 'api'), { status: 'old' }).changes[0].status).toBe('old');
  });
  it('an empty typed text is refused (400)', () =>
    expect(() => set(base, on(base, 'api'), { text: '' })).toThrow(expect.objectContaining({ status: 400 })));
  it('Undo of a + whose line has your words refuses with the v4 words', () => {
    const d = set(mixed, on(mixed), { text: 'Tooling: Docker, Git, agile boards' });
    expect(() => undo(d)).toThrow(expect.objectContaining({ status: 409, message: 'That line has your words. Take Agile out there.' }));
  });
  it('and goes through once you took the term out there', () => {
    const d = undo(set(mixed, on(mixed), { text: 'Tooling: Docker, Git boards' }));
    expect(on(d)).toMatchObject({ text: 'Tooling: Docker, Git boards', terms: ['automated testing'] });
    expect(answerOf(d, 'Agile')).toBeNull();
  });

  it('Use the new version puts your + terms back on the line, and no other term', () => {
    const both = plus(propose([rewrite('tool', 'Tooling: Docker, Git, automated testing', 'automated testing', 'PostgreSQL')]));
    const back = set(set(both, on(both), { text: 'Tooling: Docker' }), on(both), { text: on(both).ai });
    expect(lineOf(on(back))).toBe('Tooling: Docker, Git, automated testing, Agile');
  });
  it('the line typed back under two + terms keeps the other one when one is undone', () => {
    const two = plus(plus(base), 'Scrum');
    const back = set(set(two, on(two), { text: 'Tooling: Docker' }), on(two), { text: on(two).old });
    expect(lineOf(on(undo(back)))).toBe('Tooling: Docker, Git, Scrum');
  });
  it("Undo keeps a card whose AI rewording is still to be had", () => {
    const back = set(mixed, on(mixed), { text: on(mixed).old });
    expect(on(undo(back))).toMatchObject({ ai: 'Tooling: Docker, Git, automated testing' });
  });
  it('a + of a word your line already says adds it once, and its Undo asks you to take it out', () => {
    const scrum = plus(base, 'Scrum');
    const d = plus(set(scrum, on(scrum), { text: 'Tooling: Docker, Git, agile' }));
    expect([lineOf(on(d)), on(d).terms]).toEqual(['Tooling: Docker, Git, agile', ['Scrum', 'Agile']]);
    expect(() => undo(d)).toThrow(expect.objectContaining({ status: 409 }));
  });
  it('a term sent twice in one save is added once', () => {
    const twice = { updatedAt: 0, changes: [], missing: [{ term: 'Agile', answer: used() }, { term: 'Agile', answer: used() }] };
    expect(on(applyPut(base, twice, ctx, ids())).plus).toEqual(['Agile']);
  });
  it("after Use the new version the AI's own words do not hold back an Undo", () => {
    const d = plus(propose([rewrite('tool', 'Tooling: Docker, Git, automated testing, Agile', 'automated testing')]));
    const back = set(set(d, on(d), { text: 'Tooling: Docker' }), on(d), { text: on(d).ai });
    expect(lineOf(on(back))).toBe(on(d).ai);
    expect(on(undo(back)).terms).toEqual(['automated testing']);
  });
  it('a line typed back to its old words is no edit', () =>
    expect(draftRecord(career, set(base, on(base, 'api'), { text: on(base, 'api').old })).career).toBe(career));

  const said = `${PG.text} with Terraform`;
  const asking = propose([rewrite('api', said, 'PostgreSQL')]);
  const right = (d: WordingDraft) => set(d, on(d, 'api'), { ok: true });
  it("It's right answers an AI ask and it stays answered", () =>
    expect(put(right(asking)).changes[0].ask).toEqual({ words: ['Terraform'], ok: true }));
  it("It's right does not cover words typed after it", () => {
    const d = right(asking);
    // The same word, in other words around it.
    expect(set(d, on(d, 'api'), { text: `${said} daily` }).changes[0].ask).toEqual({ words: ['Terraform'], ok: false });
  });
  it("It's right given to other words does not cover the words asked now", () => {
    const stale = { ...asking, changes: [{ ...asking.changes[0], ask: { words: ['Other'], ok: true } }] };
    expect(right(stale).changes[0].ask).toEqual({ words: ['Terraform'], ok: false });
  });
  it('typed text that says a new figure is kept and asked about', () => {
    const d = set(base, on(base, 'api'), { text: 'Built 40 services' });
    expect(on(d, 'api')).toMatchObject({ text: 'Built 40 services', ask: { words: ['40'], ok: false } });
    expect(set(d, on(d, 'api'), { text: PG.text }).changes[0]).not.toHaveProperty('ask');
  });
  it('checked is cleared when line(c) changed', () => {
    const d = set(mixed, on(mixed), { checked: lineOf(on(mixed)) });
    expect(on(d).checked).toBe('Tooling: Docker, Git, automated testing, Agile');
    expect(on(plus(d, 'Scrum')).checked).toBeNull();
  });
  it('an open ask holds no check mark', () =>
    expect(set(asking, on(asking, 'api'), { checked: said }).changes[0].checked).toBeNull());
});

describe('rebase, edits and the record', () => {
  const edited = (id: string, text: string): Career => ({ ...career, lists: career.lists.map((l) => (l.id === id ? { ...l, text } : l)) });

  it('rebase drops a change whose line changed and frees its + answers', () => {
    const d = plus(base);
    expect(rebase(d, ctx)).toEqual({ draft: d, removed: 0 });
    const before = structuredClone(d);
    const out = rebase(d, ctxOf(edited('tool', 'Tooling: Docker')));
    expect(out.removed).toBe(1);
    expect(out.draft.changes.map((c) => c.lineId)).toEqual(['api']);
    expect(answerOf(out.draft, 'Agile')).toBeNull();
    expect(answerOf(out.draft, 'Kanban')).toEqual({ used: false });
    expect(d).toEqual(before);
  });
  it('rebase takes away a home that no longer prints', () => {
    const gone = { ...career, lists: career.lists.map((l) => (l.id === 'tool' ? { ...l, status: 'removed' as const } : l)) };
    expect(rebase(base, ctxOf(gone)).draft.missing.map((m) => m.home)).toEqual([null, null, null, null]);
    expect(rebase(base, ctxOf(edited('tool', 'Tooling: Docker'))).draft.missing[0].home).toBe('tool');
  });
  it('rebase puts a skill whose rewrite went in the box, by its jobs, on its list line', () => {
    const wide = { ...found, worded: [term('PostgreSQL', 'worded', [1, 2, 3, 4])], missing: [term('Agile', 'missing', [1, 2, 3, 4, 5]), term('Scrum', 'missing', [1, 2, 3])] };
    const d = fromProposal(wide, offer({ db: ['PostgreSQL'] }), { changes: [rewrite('db', 'Databases: PostgreSQL', 'PostgreSQL')], homes: [] }, ctx, ids());
    expect(d.missing.map((m) => m.term)).toEqual(['Agile', 'Scrum', 'Kanban']);
    const out = rebase(d, ctxOf(edited('db', 'Databases: Postgres, Redis'))).draft;
    expect(out.missing.map((m) => m.term)).toEqual(['Agile', 'PostgreSQL', 'Scrum', 'Kanban']);
    expect(out.missing[1]).toEqual({ term: 'PostgreSQL', key: 'postgresql', spellings: ['PostgreSQL'], jobs: 4, home: 'db', answer: null });
    expect(on(plus(out, 'PostgreSQL'), 'db').plus).toEqual(['PostgreSQL']);
    expect(rebase(out, ctxOf(edited('db', 'Databases: Postgres, Redis')))).toEqual({ draft: out, removed: 0 });
  });
  it('rebase: a skill the new line names stays out of the box, and one off a job line has no home', () => {
    const d = propose([rewrite('db', 'Databases: PostgreSQL', 'PostgreSQL')]);
    const at = (text: string) => {
      const c = fromProposal(found, offer({ api: ['PostgreSQL'] }), { changes: [PG], homes: [] }, ctx, ids());
      return rebase(c, { ...ctx, lines: new Map(ctx.lines).set('api', { ...ctx.lines.get('api')!, text }) }).draft.missing.filter((m) => m.term === 'PostgreSQL');
    };
    expect(d.changes).toEqual([]);
    expect(at('Built services on PostgreSQL')).toEqual([]);
    expect(at('Built services on Postgres')).toMatchObject([{ home: null, answer: null }]);
  });
  it('rebase: a skill the AI worked in without listing it joins the box too, before the ones kept off', () => {
    const wide = { ...found, worded: [term('PostgreSQL', 'worded', [1, 2]), term('automated testing', 'worded', [2, 3])] };
    const d = fromProposal(wide, OFFERED, { changes: [rewrite('api', 'Built REST services on PostgreSQL with automated testing', 'PostgreSQL')], homes: [] }, ctx, ids());
    const out = rebase(d, { ...ctx, lines: new Map(ctx.lines).set('api', { ...ctx.lines.get('api')!, text: 'Built services on Postgres' }) }).draft;
    expect(out.missing.map((m) => m.term)).toEqual(['Agile', 'Scrum', 'PostgreSQL', 'automated testing', 'Kanban']);
  });
  it('rebase: a skill whose rewrite went is in the box once, also when edited out, and not while another card names it', () => {
    const at = (d: WordingDraft) => rebase(d, { ...ctx, lines: new Map(ctx.lines).set('api', { ...ctx.lines.get('api')!, text: 'Built services on Postgres' }) }).draft.missing.map((m) => m.term);
    const d = propose([PG]);
    expect(at({ ...d, changes: d.changes.map((c) => ({ ...c, text: 'Built REST services' })) })).toEqual(['Agile', 'automated testing', 'Scrum', 'PostgreSQL', 'Kanban']);
    // A draft stored before this rule: its card names a skill of the box.
    expect(at({ ...d, changes: d.changes.map((c) => ({ ...c, ai: `${c.ai} in Agile` })) })).toEqual(['Agile', 'automated testing', 'Scrum', 'PostgreSQL', 'Kanban']);
    expect(at({ ...d, changes: [...d.changes, { ...d.changes[0], id: 'w9', lineId: 'db', old: 'Databases: Postgres', ai: 'Databases: PostgreSQL', text: 'Databases: PostgreSQL' }] })).toEqual(['Agile', 'automated testing', 'Scrum', 'Kanban']);
  });
  it('rebase: a missing skill the AI worked in joins the box, on the list line when two cards named it', () => {
    const d = propose([rewrite('api', 'Built REST services on PostgreSQL in Agile', 'PostgreSQL')]);
    const two = { ...d, changes: [...d.changes, { ...d.changes[0], id: 'w9', lineId: 'tool', old: 'Tooling: Docker, Git', ai: 'Tooling: Docker, Git, Agile' }] };
    const lines = new Map(ctx.lines);
    for (const id of ['api', 'tool']) lines.set(id, { ...lines.get(id)!, text: 'Changed by hand' });
    expect(rebase(two, { ...ctx, lines }).draft.missing.filter((m) => m.term === 'Agile')).toMatchObject([{ home: 'tool', answer: null }]);
  });
  it('rebase keeps the answer of a term its note still prints', () => {
    const out = rebase(plus(base, 'Agile', 'Worked in Agile teams'), ctxOf(edited('tool', 'Tooling: Docker')));
    expect(out.draft.changes.map((c) => c.lineId)).toEqual(['api', null]);
    expect(answerOf(out.draft, 'Agile')).toEqual(used('Worked in Agile teams'));
  });
  it('rebase drops a note whose job no longer prints', () => {
    const gone = { ...ctx, jobLines: new Map() };
    const out = rebase(plus(propose([], []), 'Agile', 'Worked in Agile teams'), gone);
    expect([out.removed, out.draft.changes, answerOf(out.draft, 'Agile')]).toEqual([1, [], null]);
  });
  it('draftRecord: a note gets the next record id and prints under its job', () => {
    const d = plus(base, 'Agile', 'Worked in Agile teams');
    const note = on(d, null);
    const out = draftRecord(career, d);
    expect(out.ids).toEqual({ w1: 'api', [on(d).id]: 'tool', [note.id]: 'c50' });
    const blocks = docOf(out.career).sections.flatMap((s) => s.blocks);
    const texts = blocks.map((b) => ('text' in b ? b.text : ''));
    expect(blocks.findIndex((b) => 'ids' in b && b.ids[0] === out.ids[note.id])).toBe(texts.indexOf('Ran 250+ unit tests on every merge') + 1);
    expect(texts).toContain('Tooling: Docker, Git, Agile');
    expect(texts).toContain(PG.text);
    expect(career.lists[0].text).toBe('Tooling: Docker, Git');
  });
  it('a note kept at old words adds no line', () => {
    const d = plus(propose([], []), 'Agile', 'Worked in Agile teams');
    expect(draftRecord(career, set(d, on(d, null), { status: 'old' })).career).toBe(career);
  });
});

describe('fromProposal: one change per line', () => {
  it('I12: a second rewrite of a line in one reply is dropped', () =>
    expect(propose([PG, rewrite('api', 'Built PostgreSQL REST services', 'PostgreSQL')]).changes.map((c) => c.text)).toEqual([PG.text]));
});

/** Backlog 248: what a job's draft adds to the change model. */
describe('job draft changes', () => {
  const offLine: Line = { ...rec('off', 'Led the on-call rota'), source: 'you', off: true };
  const withOff: Career = { ...career, jobs: [{ ...career.jobs[0], lines: [...career.jobs[0].lines, offLine] }, career.jobs[1]] };
  const make = (over: Partial<WordingChange>): WordingChange => ({
    id: 'c', lineId: null, job: null, kind: 'reworded', terms: [], plus: [], old: '', ai: '', text: '', reason: '', checked: null, status: 'new', ...over,
  });
  const draftOf = (...changes: WordingChange[]): WordingDraft => ({ terms: [], changes, missing: [], jobs: 0, removed: 0 });
  const words = 'Built REST services on Postgres';
  const moved = make({ id: 'm', lineId: 'api', kind: 'moved', after: 'unit', old: words, ai: words, text: words });
  const sumAdd = make({ id: 's', job: 'summary', kind: 'added', ai: 'Ships weekly', text: 'Ships weekly', facts: [{ id: 'off', text: offLine.text }] });
  const edited = (id: string, text: string, c = withOff): Career => ({
    ...c, summary: c.summary.map((l) => (l.id === id ? { ...l, text } : l)), jobs: c.jobs.map((j) => ({ ...j, lines: j.lines.map((l) => (l.id === id ? { ...l, text } : l)) })),
  });
  const after = (c: Career, ...changes: WordingChange[]) => rebase(draftOf(...changes), ctxOf(c));

  it('draftRecord writes no line for a left-out change and takes an added summary line', () => {
    const { career: c, ids } = draftRecord(withOff, draftOf(make({ id: 'o', lineId: 'api', kind: 'out', old: words }), sumAdd));
    expect(c.jobs).toEqual(withOff.jobs);
    expect(c.summary.map((l) => l.text)).toEqual(['Builds back ends in Python', 'Ships weekly']);
    expect(ids).toEqual({ o: 'api', s: 'c50' });
  });

  it('an added summary line stays while the summary prints', () => {
    expect(after(withOff, sumAdd).removed).toBe(0);
    expect(after({ ...withOff, summary: withOff.summary.map((l) => ({ ...l, status: 'removed' as const })) }, sumAdd).removed).toBe(1);
  });

  it('an added line goes when one of its record lines has other words or is gone', () => {
    expect(after(edited('off', 'Ran the on-call rota'), sumAdd).removed).toBe(1);
    expect(after(career, sumAdd).removed).toBe(1);
    // Taken out of the record in My career: still stored there, and no fact any more.
    const removed: Career = { ...withOff, jobs: [{ ...withOff.jobs[0], lines: [...career.jobs[0].lines, { ...offLine, status: 'removed' }] }, withOff.jobs[1]] };
    expect(after(removed, sumAdd).removed).toBe(1);
  });

  it('a move takes the line new words; a reword of a changed line still goes', () => {
    const got = after(edited('api', 'Built gRPC services'), { ...moved, checked: words });
    expect(got.draft.changes).toEqual([{ ...moved, old: 'Built gRPC services', ai: 'Built gRPC services', text: 'Built gRPC services' }]);
    expect(after(edited('api', 'Built gRPC services'), make({ lineId: 'api', old: words, ai: 'x', text: 'x' })).removed).toBe(1);
  });

  it('a move takes no + term its line now says by itself', () => {
    const plussed = { ...moved, terms: ['gRPC', 'Agile'], plus: ['gRPC', 'Agile'] };
    const [got] = after(edited('api', 'Built REST services on Postgres, gRPC'), plussed).draft.changes;
    expect(got).toMatchObject({ terms: ['gRPC', 'Agile'], plus: ['Agile'] });
    expect(lineOf(got)).toBe('Built REST services on Postgres, gRPC, Agile');
  });

  it('a moved line that was typed on goes when the record line changes, and stays when it does not', () => {
    const typed = { ...moved, text: 'Built the REST services' };
    expect(after(withOff, typed).removed).toBe(0);
    expect(after(edited('api', 'Built gRPC services'), typed).removed).toBe(1);
  });

  it('a move goes when its line no longer prints or its anchor left the group', () => {
    const removed = (id: string): Career => ({ ...withOff, jobs: withOff.jobs.map((j) => ({ ...j, lines: j.lines.map((l) => (l.id === id ? { ...l, status: 'removed' as const } : l)) })) });
    expect(after(removed('api'), moved).removed).toBe(1);
    expect(after(removed('api'), { ...moved, after: null }).removed).toBe(1);
    expect(after(removed('unit'), moved).removed).toBe(1);
    expect(after(removed('unit'), { ...moved, after: null }).removed).toBe(0);
  });

  const owed = (wrote?: WordingMissing['wrote']): WordingDraft => ({
    ...draftOf(make({ lineId: 'api', old: words, ai: 'x', text: 'x', terms: ['Agile'] })),
    missing: [{ term: 'Agile', key: 'agile', spellings: ['Agile'], jobs: 2, home: 'tool', answer: used(), ...(wrote && { wrote }) }],
  });

  it('the answer of a term the + wrote to the record is not reset when its change is dropped', () => {
    const c = edited('api', 'Built gRPC services');
    expect(rebase(owed({ fact: 'off' }), ctxOf(c)).draft.missing[0].answer).toEqual(used());
    expect(rebase(owed(), ctxOf(c)).draft.missing[0].answer).toBeNull();
  });
});
