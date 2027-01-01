import { emptyCareer, isOut, kindOf, lineOf, openAsk, prompts, type Block, type Career, type Job, type Line, type ResumeAskCall, type ResumeDoc, type WordingChange, type WordingDraft } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { sourceText } from '../career/text';
import { applied } from './draft-run';
import { asCall, askedFor, askInput, askSaid } from './job-ask';
import { arrange } from './job-document';
import { fromJobReply, isLocked, jobPromptInput } from './job-proposal';
import type { JobTerm } from './job-terms';
import { buildContext } from './wording-check';
import { applyPut, missingOf } from './wording-draft';
import { printedLines } from './wording-lines';

const rec = (id: string, text: string, more: Partial<Line> = {}): Line => ({ id, source: 'resume', status: 'in', src: text, text, ...more });
const job = (id: string, employer: string, lines: Line[]): Job => ({ id, source: 'resume', status: 'in', onResume: 'yes', picks: {}, skills: [], lines, heads: { resume: { title: 'Developer', employer, place: 'Testville', dates: '2019 - 2021' } } });
const career: Career = {
  ...emptyCareer(),
  summary: [rec('s1', 'Builds back ends in Python'), rec('s2', 'Likes small teams')],
  lists: [rec('tools', 'Tools: Git, Make')],
  jobs: [
    job('j1', 'Northwind Labs', [rec('a', 'Built a billing service'), rec('b', 'Helped move the pager'), rec('c', 'Wrote the deploy scripts'), rec('d', 'Cut alerts by 40%'), rec('f', 'Set up the queues', { off: true })]),
    job('j2', 'Globex', [rec('g', 'Fixed the import'), rec('h', 'Answered support mail'), rec('p', 'Watched the imports', { off: true })]),
  ],
};
const block = (l: Line): Block => ({ kind: 'bullet', text: l.text, runs: [], ids: [l.id] });
const docOf = (c: Career): ResumeDoc => ({
  v: 1,
  sections: [
    { title: 'SUMMARY', blocks: c.summary.map(block) },
    { title: 'SKILLS', blocks: c.lists.map(block) },
    { title: 'EXPERIENCE', blocks: c.jobs.flatMap((j) => [{ kind: 'job' as const, id: j.id, head: { title: 'Developer', employer: j.id, place: '', dates: '' }, lines: [] }, ...j.lines.filter((l) => !l.off).map(block)]) },
  ],
});
const ctx = buildContext(docOf(career), career, [], ['Nomad', 'Consul', 'Vault', 'Packer', 'Nix', 'Kafka']);
const source = sourceText('', 'resume', { fullName: 'Alex Doe', email: 'alex@example.com', phone: '555-010-0199' });
const noTerms = { worded: [], held: [], missing: [] };
const base = jobPromptInput({ post: 'A post', match: null, career, ctx, terms: noTerms, source, city: 'Testville, ON' });
const EMPTY: ResumeAskCall = { rewords: [], adds: [], moves: [], outs: [], backs: [], no: 'none' };
const NEW: WordingDraft = { terms: [], changes: [], missing: [], jobs: 1, removed: 0 };
let n = 0;
const newId = () => `n${++n}`;
const change = (lineId: string, text: string, more: Partial<WordingChange> = {}): WordingChange => {
  const old = ctx.lines.get(lineId)!.text;
  return { id: `c-${lineId}`, lineId, job: null, kind: 'reworded', terms: [], plus: [], old, ai: text, text, reason: 'why', checked: null, status: 'new', ...more };
};
const draftOf = (...changes: WordingChange[]): WordingDraft => ({ ...NEW, changes });
const ask = (draft: WordingDraft, reply: Partial<ResumeAskCall>, context = ctx, terms: Parameters<typeof fromJobReply>[0]['terms'] = noTerms) => {
  const before = JSON.stringify(draft);
  const out = fromJobReply({ reply: asCall({ ...EMPTY, ...reply }), terms, ctx: context, offers: [], sent: base.sent, newId, over: { draft, reason: askedFor('do it'), backs: reply.backs ?? [] } });
  expect(JSON.stringify(draft)).toBe(before);
  return { ...out, ...askSaid({ no: reply.no ?? 'none' }, out) };
};
type Press = { text?: string; status?: 'new' | 'old'; ok?: boolean; typed?: true };
/** One press in the window: the whole state is sent, with one change set. */
const press = (draft: WordingDraft, lineId: string, p: Press) => applyPut(draft, {
  updatedAt: 1, missing: [],
  changes: draft.changes.map((c) => ({ id: c.id, text: c.text, status: c.status, ok: !!c.ask?.ok, checked: c.checked, ...((c.lineId ?? c.id) === lineId && p) })),
}, ctx, newId, {});
const typeOn = (draft: WordingDraft, lineId: string, text: string) => applyPut(draft, {
  updatedAt: 1, missing: [],
  changes: [...draft.changes.map((c) => ({ id: c.id, text: c.text, status: c.status, ok: !!c.ask?.ok, checked: c.checked })), { lineId, text, status: 'new' as const, ok: false, checked: null, typed: true as const }],
}, ctx, newId, {});
const on = (draft: WordingDraft, lineId: string) => draft.changes.find((c) => c.lineId === lineId)!;
const printedOf = (draft: WordingDraft) => {
  const made = applied(career, draft);
  const { doc } = arrange(docOf(made.career), draft.changes, made.ids, made.career);
  return { doc, record: made.career, ids: made.ids, lines: printedLines(doc, made.career).map((l) => l.text) };
};
const inJob = (draft: WordingDraft) => printedOf(draft).lines.filter((t) => ['Built', 'Helped', 'Wrote', 'Cut'].some((w) => t.startsWith(w)));

describe('a request on a job’s draft (backlog 250)', () => {
  it('rewords a line no change has, and says why on its card', () => {
    const { draft, said, show } = ask(NEW, { rewords: [{ lineId: 'c', text: 'Wrote the scripts of the deploy' }] });
    expect(draft.changes).toEqual([expect.objectContaining({ lineId: 'c', kind: 'reworded', text: 'Wrote the scripts of the deploy', reason: 'You asked: "do it"', status: 'new', checked: null })]);
    expect([said, show]).toEqual(['Changed 1 line.', draft.changes[0].id]);
  });
  it('cuts a long request on the card', () => expect(askedFor(`x ${'y'.repeat(200)}`)).toHaveLength(`You asked: ""`.length + 100));

  describe('compares with the general resume, whatever the draft says (A2)', () => {
    it.each([
      ['a limiting word', 'b', 'Moved the pager', 'Your record does not say that. If it is true, edit the line yourself.'],
      ['a raised number', 'd', 'Cut alerts by 50%', 'A number is not changed here. Edit the line yourself.'],
      ['a new number', 'c', 'Wrote the deploy scripts for 12 teams', 'A number is not changed here. Edit the line yourself.'],
      ['an employer', 'c', 'Wrote the deploy scripts at Globex', 'Titles, dates and employers are changed in My career.'],
      ['a date', 'c', 'Wrote the deploy scripts 2019 - 2021', 'A number is not changed here. Edit the line yourself.'],
    ])('%s', (_, lineId, text, why) => {
      const first = ask(NEW, { rewords: [{ lineId, text: lineId === 'b' ? 'Helped to move the pager' : `${ctx.lines.get(lineId)!.text}.` }] }).draft;
      for (const draft of [NEW, first]) {
        const out = ask(draft, { rewords: [{ lineId, text }] });
        expect(out.draft.changes).toEqual(draft.changes);
        expect(out.said).toBe(why);
      }
    });
    it('a skill no record line names is asked about, again after "It’s right" on other words', () => {
      const one = ask(NEW, { rewords: [{ lineId: 'c', text: 'Wrote the deploy scripts in Rust' }] });
      expect(openAsk(one.draft.changes[0])).toEqual(['Rust']);
      expect(one.said).toBe('Changed 1 line. It has a question for you.');
      const right = press(one.draft, 'c', { ok: true });
      expect(openAsk(right.changes[0])).toBeNull();
      const two = ask(right, { rewords: [{ lineId: 'c', text: 'Wrote deploy scripts in Rust' }] });
      expect(openAsk(two.draft.changes[0])).toEqual(['Rust']);
      expect(two.draft.changes[0].id).toBe(one.draft.changes[0].id);
    });
  });

  describe('keeps the person’s words (A1)', () => {
    const typed = typeOn(NEW, 'c', 'Wrote all deploy scripts');
    it.each([
      ['typed on a line', typed, 'c'],
      ['typed, and confirmed by a Yes that brought the AI’s words to them', draftOf({ ...change('c', 'Wrote 12 deploy scripts'), yours: true }), 'c'],
      ['a line they cleared', typeOn(NEW, 'c', ''), 'c'],
      ['a line the AI left out, put back and cleared', press(press(draftOf(change('c', '', { kind: 'out' })), 'c', { status: 'old' }), 'c', { text: '', status: 'new', typed: true }), 'c'],
      ['a skill they said they used', { ...draftOf(change('tools', 'Tools: Git, Make, Kafka', { terms: ['Kafka'] })), missing: [missingOf({ term: 'Kafka', key: 'kafka', spellings: ['Kafka'], jobs: 1 }, 'tools', { used: true, job: 'j1', note: '' })] }, 'tools'],
      ['their note', { ...draftOf({ ...change('c', 'x'), id: 'note', lineId: null, job: 'j1', kind: 'added', old: '', ai: '', text: 'Ran Kafka', terms: ['Kafka'] }) }, 'note'],
    ] as [string, WordingDraft, string][])('%s', (_, draft, id) => {
      for (const reply of [{ rewords: [{ lineId: id, text: 'Scripts for the deploy' }] }, { moves: [{ lineId: id, after: null }] }, { outs: [id] }, { backs: [id] }] as Partial<ResumeAskCall>[]) {
        const out = ask(draft, reply);
        expect(out.draft.changes).toEqual(draft.changes);
        if (id !== 'note' || reply.rewords || reply.backs) expect([out.said, out.show]).toEqual(['That line has your words. Undo them first.', draft.changes[0].id]);
      }
    });
    it('and says so beside what it did change', () =>
      expect(ask(typed, { rewords: [{ lineId: 'c', text: 'Scripts' }, { lineId: 'g', text: 'Fixed import' }] }).said).toBe('Changed 1 line. 1 line with your words stays.'));
    it('at the old words and back again, what a Yes confirmed is theirs still', () => {
      const yes = { ...draftOf({ ...change('c', 'Wrote 12 deploy scripts'), yours: true }) };
      const back = press(press(yes, 'c', { status: 'old' }), 'c', { status: 'new' });
      expect(isLocked(back, on(back, 'c'))).toBe(true);
    });
    it('is free again once they are undone, and a request’s words are not theirs', () => {
      const back = press(typed, 'c', { status: 'old' });
      const one = ask(back, { rewords: [{ lineId: 'c', text: 'Wrote deploy scripts' }] }).draft;
      expect(lineOf(on(one, 'c'))).toBe('Wrote deploy scripts');
      expect(isLocked(one, on(one, 'c'))).toBe(false);
      const over = press(typeOn(one, 'd', 'Cut alerts'), 'c', { text: 'Wrote it', status: 'new', typed: true });
      expect(isLocked(over, on(over, 'c'))).toBe(true);
      const ai = press(over, 'c', { text: 'Wrote deploy scripts' });
      expect([isLocked(ai, on(ai, 'c')), on(ai, 'c').yours]).toEqual([false, undefined]);
    });
  });

  describe('loses no question (A3)', () => {
    const led = ask(NEW, { rewords: [{ lineId: 'c', text: 'Led the deploy scripts' }] }).draft;
    it('a move keeps the words and their question', () => {
      const { draft } = ask(led, { moves: [{ lineId: 'c', after: 'a' }] });
      expect([on(draft, 'c').kind, lineOf(on(draft, 'c')), openAsk(on(draft, 'c'))]).toEqual(['moved', 'Led the deploy scripts', ['Led']]);
    });
    it('words taken back stay back when the line is moved', () => {
      const { draft } = ask(press(led, 'c', { status: 'old' }), { moves: [{ lineId: 'c', after: 'a' }] });
      expect([lineOf(on(draft, 'c')), openAsk(on(draft, 'c'))]).toEqual(['Wrote the deploy scripts', null]);
    });
    it.each([['taken back by a request', { backs: ['c'] }], ['reworded to the old words', { rewords: [{ lineId: 'c', text: 'Wrote the deploy scripts' }] }]] as const)('%s: "Use the new version" asks again', (_, reply) => {
      const back = ask(led, reply as never);
      expect([on(back.draft, 'c').status, openAsk(on(back.draft, 'c')), back.said]).toEqual(['old', null, 'Changed 1 line.']);
      const again = press(back.draft, 'c', { status: 'new' });
      expect(openAsk(on(again, 'c'))).toEqual(['Led']);
    });
    it('"Put the old line back" never returns to words from before the request', () => {
      const held = { ...led, changes: led.changes.map((c) => ({ ...c, before: { text: 'Owned everything', status: 'new' as const } })) };
      expect(on(ask(held, { rewords: [{ lineId: 'c', text: 'Wrote deploy scripts' }] }).draft, 'c').before).toBeUndefined();
    });
  });

  describe('moves', () => {
    it('puts a line first when asked, and a second move shifts no other', () => {
      const one = ask(NEW, { moves: [{ lineId: 'c', after: null }] }).draft;
      expect(inJob(one)).toEqual(['Wrote the deploy scripts', 'Built a billing service', 'Helped move the pager', 'Cut alerts by 40%']);
      const two = ask(one, { moves: [{ lineId: 'd', after: 'c' }] }).draft;
      const three = ask(two, { moves: [{ lineId: 'c', after: 'b' }] }).draft;
      expect(inJob(three)).toEqual(['Cut alerts by 40%', 'Built a billing service', 'Helped move the pager', 'Wrote the deploy scripts']);
    });
    it('one move taken back leaves the others where they are', () => {
      const one = ask(NEW, { moves: [{ lineId: 'c', after: null }] }).draft;
      const two = ask(one, { moves: [{ lineId: 'b', after: null }] }).draft;
      expect(inJob(two).map((t) => t.split(' ')[0])).toEqual(['Helped', 'Wrote', 'Built', 'Cut']);
      for (const back of [press(two, 'b', { status: 'old' }), ask(two, { backs: ['b'] }).draft]) expect(inJob(back).map((t) => t.split(' ')[0])).toEqual(['Wrote', 'Built', 'Helped', 'Cut']);
    });
    it('any run of moves prints as worked out', () => {
      let seed = 7;
      const rand = (k: number) => (seed = (seed * 48271) % 2147483647) % k;
      for (let round = 0; round < 200; round++) {
        let draft = NEW;
        let want = ['a', 'b', 'c', 'd'];
        for (let i = 0; i < 4; i++) {
          const id = want[rand(4)];
          const rest = want.filter((x) => x !== id);
          const k = rand(4);
          const next = [...rest.slice(0, k), id, ...rest.slice(k)];
          draft = ask(draft, { moves: [{ lineId: id, after: next[k - 1] ?? null }] }).draft;
          want = next;
        }
        expect(inJob(draft)).toEqual(want.map((id) => ctx.lines.get(id)!.text));
      }
    });
    it('a moved line keeps its place when reworded, also back to its old words', () => {
      const moved = draftOf(change('c', 'Wrote the deploy scripts', { kind: 'moved', after: 'a' }));
      const one = ask(moved, { rewords: [{ lineId: 'c', text: 'Wrote deploy scripts' }] }).draft;
      const two = ask(one, { rewords: [{ lineId: 'c', text: 'Wrote the deploy scripts' }] }).draft;
      expect([one, two].map((d) => inJob(d)[1])).toEqual(['Wrote deploy scripts', 'Wrote the deploy scripts']);
      expect(inJob(ask(two, { backs: ['c'] }).draft)[2]).toBe('Wrote the deploy scripts');
    });
    it('a left-out line does not come back by a move', () => {
      const draft = draftOf(change('c', '', { kind: 'out' }));
      expect(ask(draft, { moves: [{ lineId: 'c', after: null }] }).landed).toEqual([]);
    });
  });

  it('leaves lines out, but not one with a number, nor a job’s second last, counting what is out already', () => {
    const one = ask(NEW, { outs: ['c'] });
    expect([isOut(on(one.draft, 'c')), kindOf(on(one.draft, 'c'))]).toEqual([true, 'Left out']);
    expect(ask(one.draft, { outs: ['d'] }).said).toBe('A number is not changed here. Edit the line yourself.');
    const two = ask(one.draft, { outs: ['b'] }).draft;
    expect(ask(two, { outs: ['a'] }).said).toBe('A job keeps at least 2 lines.');
    expect(ask(two, { backs: ['b'] }).draft.changes.filter(isOut)).toHaveLength(1);
  });

  it('adds a line from a fact that is not on the resume, rewords it under the same facts, and takes it out', () => {
    const one = ask(NEW, { adds: [{ under: 'j1', after: null, facts: ['f'], text: 'Set up queues' }] });
    const { id } = one.draft.changes[0];
    expect(one.draft.changes[0]).toMatchObject({ lineId: null, job: 'j1', kind: 'added', text: 'Set up queues' });
    // The same fact says nothing twice under its job.
    expect(ask(one.draft, { adds: [{ under: 'j1', after: null, facts: ['f'], text: 'Set the queues up' }] }).said).toBe('It reads like that already.');
    expect(ask(one.draft, { rewords: [{ lineId: id, text: 'Set up 9 queues' }] }).said).toBe('A number is not changed here. Edit the line yourself.');
    const two = ask(one.draft, { rewords: [{ lineId: id, text: 'Set up the queues of it' }] }).draft;
    expect(two.changes).toEqual([expect.objectContaining({ id, text: 'Set up the queues of it', facts: one.draft.changes[0].facts })]);
    const gone = ask(two, { backs: [id] }).draft;
    expect(gone.changes[0].status).toBe('old');
    expect(ask(gone, { rewords: [{ lineId: id, text: 'Queues' }] }).landed).toEqual([]);
  });

  it.each([['gone', null], ['corrected', 'Set up 2 queues']])('a fact %s since the request was sent makes nothing', (_, text) => {
    const record = structuredClone(career);
    const fact = record.jobs[0].lines.find((l) => l.id === 'f')!;
    Object.assign(fact, text ? { text } : { status: 'removed' });
    const since = buildContext(docOf(record), record, [], []);
    for (const under of ['summary', 'j1']) expect(ask(NEW, { adds: [{ under, after: null, facts: ['f'], text: 'Set up queues' }] }, since).landed).toEqual([]);
  });

  it('says where a line cannot go, and that a skills list stays', () => {
    expect(ask(NEW, { moves: [{ lineId: 'c', after: 'g' }] }).said).toBe('A line moves only within its own list of lines.');
    expect(ask(NEW, { outs: ['tools'] }).said).toBe('A skills list is not left out here. Edit the line and clear it yourself.');
  });

  it('prints no line twice', () => {
    const one = ask(NEW, { rewords: [{ lineId: 'c', text: 'Wrote deploy scripts' }] }).draft;
    expect(ask(one, { rewords: [{ lineId: 'a', text: 'Wrote deploy scripts' }] }).said).toBe('It reads like that already.');
  });

  describe('an added line asked for again (backlog 296)', () => {
    const added = (under: string, facts: string[], text: string) => ({ adds: [{ under, after: null, facts, text }] });
    /** A note taken out in the window: its words stand, and the line prints nothing. */
    const note = (id: string, text: string, facts: string[] = ['f'], under = 'j1'): WordingChange => ({
      id, lineId: null, job: under, kind: 'added', old: '', ai: text, text, terms: [], plus: [], reason: 'why', checked: null, status: 'old',
      facts: facts.map((f) => ({ id: f, text: ctx.record.get(f)! })),
    });
    const cards = (draft: WordingDraft) => draft.changes.map((c) => [c.id, c.status, c.text]);

    it('the same words bring the taken-out card back, and make no second one', () => {
      const one = ask(NEW, added('summary', ['a'], 'Built a billing service too.'));
      const id = one.draft.changes[0].id;
      const two = ask(press(one.draft, id, { status: 'old' }), added('summary', ['a'], 'Built a billing service too.'));
      expect(cards(two.draft)).toEqual([[id, 'new', 'Built a billing service too.']]);
      expect(two.landed).toEqual([id]);
    });

    it('other words of a fact taken out under the job come back on that card', () => {
      const one = ask(NEW, added('j1', ['f'], 'Set up the queues'));
      const id = one.draft.changes[0].id;
      const two = ask(press(one.draft, id, { status: 'old' }), added('j1', ['f'], 'Set the queues up'));
      expect(cards(two.draft)).toEqual([[id, 'new', 'Set the queues up']]);
      expect(two.draft.changes[0].facts).toEqual(one.draft.changes[0].facts);
    });

    it('words of the person are kept, and a new card is made', () => {
      const one = ask(NEW, added('j1', ['f'], 'Set up the queues'));
      const id = one.draft.changes[0].id;
      const mine = press(one.draft, id, { text: 'Watched the queues myself', status: 'old' });
      const two = ask(mine, added('j1', ['f'], 'Set the queues up'));
      expect(cards(two.draft)).toEqual([[id, 'old', 'Watched the queues myself'], [two.draft.changes[1].id, 'new', 'Set the queues up']]);
      expect(mine.changes[0].text).toBe('Watched the queues myself');
    });

    it('the summary takes no fact to match on: other words make a new card', () => {
      const one = ask(NEW, added('summary', ['a'], 'Built a billing service too.'));
      const id = one.draft.changes[0].id;
      const two = ask(press(one.draft, id, { status: 'old' }), added('summary', ['a'], 'Builds back ends and billing'));
      expect(cards(two.draft)).toEqual([[id, 'old', 'Built a billing service too.'], [two.draft.changes[1].id, 'new', 'Builds back ends and billing']]);
    });

    it('a note for a term the person used keeps the term when it comes back', () => {
      const one = draftOf({ ...note('n1', 'Set up the queues'), terms: ['queues', 'Kafka'] });
      const two = ask(one, added('j1', ['f'], 'Set up the queues'));
      expect(two.draft.changes.map((c) => [c.id, c.status, c.terms])).toEqual([['n1', 'new', ['queues']]]);
    });

    it('another job with the same words makes a new card', () => {
      const one = ask(NEW, added('j1', ['f'], 'Set up the queues'));
      const id = one.draft.changes[0].id;
      const two = ask(press(one.draft, id, { status: 'old' }), added('j2', ['p'], 'Set up the queues'));
      expect(cards(two.draft)).toEqual([[id, 'old', 'Set up the queues'], [two.draft.changes[1].id, 'new', 'Set up the queues']]);
    });

    it('of two taken-out cards, the one with the same words, else the first', () => {
      const two = draftOf(note('n1', 'Set up the queues'), note('n2', 'Set the queues up'));
      expect(cards(ask(two, added('j1', ['f'], 'Set the queues up')).draft)).toEqual([['n1', 'old', 'Set up the queues'], ['n2', 'new', 'Set the queues up']]);
      expect(cards(ask(two, added('j1', ['f'], 'Watched the queues')).draft)).toEqual([['n1', 'new', 'Watched the queues'], ['n2', 'old', 'Set the queues up']]);
    });

    it('prints the line once through take out, ask again and put back, twice over', () => {
      const stands = (draft: WordingDraft) => printedOf(draft).lines.filter((t) => ['Set up the queues', 'Set the queues up'].includes(t));
      // Every card left at its old words, which is what "Use the new version" does to it.
      const putBack = (draft: WordingDraft) => draft.changes.filter((c) => c.status === 'old').reduce((d, c) => press(d, c.id, { status: 'new' }), draft);
      const stood = (draft: WordingDraft) => ({ cards: draft.changes.map((c) => [c.id, c.status, c.text]), prints: stands(draft) });
      const one = ask(NEW, added('j1', ['f'], 'Set up the queues'));
      const id = one.draft.changes[0].id;
      expect(stands(one.draft)).toEqual(['Set up the queues']);
      // Taken out, asked for again in the same words, put back: that one card, and the line once.
      const gone = press(one.draft, id, { status: 'old' });
      expect(stands(gone)).toEqual([]);
      let draft = putBack(ask(gone, added('j1', ['f'], 'Set up the queues')).draft);
      expect(stood(draft)).toEqual({ cards: [[id, 'new', 'Set up the queues']], prints: ['Set up the queues'] });
      // Taken out again, asked for again in other words, put back: still that one card, and the line once.
      draft = putBack(ask(press(draft, id, { status: 'old' }), added('j1', ['f'], 'Set the queues up')).draft);
      expect(stood(draft)).toEqual({ cards: [[id, 'new', 'Set the queues up']], prints: ['Set the queues up'] });
    });
  });

  it('counts a list’s new entries from what the draft has', () => {
    const full = draftOf(change('tools', 'Tools: Git, Make, Nomad, Consul, Vault'));
    expect(lineOf(ask(full, { rewords: [{ lineId: 'tools', text: 'Tools: Git, Make, Nomad, Consul, Vault, Packer' }] }).draft.changes[0])).toContain('Packer');
    expect(ask(NEW, { rewords: [{ lineId: 'tools', text: 'Tools: Git, Make, Nomad, Consul, Vault, Packer' }] }).said).toBe('A skills list takes at most 3 new entries at a time.');
  });

  it('keeps the rest of the draft', () => {
    const draft: WordingDraft = { ...draftOf(change('g', 'Fixed import')), terms: [{ term: 'X', key: 'x', spellings: ['X'], jobs: 1, group: 'missing' }], wrote: true, stays: true, removed: 2 };
    const { changes, ...rest } = ask(draft, { rewords: [{ lineId: 'c', text: 'Wrote deploy scripts' }] }).draft;
    expect(rest).toEqual({ terms: draft.terms, missing: [], jobs: 1, wrote: true, stays: true, removed: 2 });
    expect(changes[0]).toEqual(draft.changes[0]);
  });

  it.each([['unclear', 'No line fits that. Name the line or job you mean.'], ['already', 'It reads like that already.'], ['claim', 'Your record does not say that. If it is true, edit the line yourself.'], ['other', 'Only the words, order and choice of lines can be changed here.']] as const)('says why nothing was done: %s', (no, said) =>
    expect(ask(NEW, { no })).toMatchObject({ said, show: null, landed: [] }));
  it('counts the lines that ask something, and says when a wish was for too many', () => {
    expect(ask(NEW, { rewords: [{ lineId: 'c', text: 'Led the deploy scripts' }, { lineId: 'g', text: 'Fixed import' }] }).said).toBe('Changed 2 lines. 1 of them has a question for you.');
    const many = { ...career, jobs: [job('j9', 'Globex', Array.from({ length: 14 }, (_, i) => rec(`m${i}`, `Wrote the ${'abcdefghijklmn'[i]} tool there`)))] };
    const wide = buildContext(docOf(many), many, [], []);
    const { sent } = jobPromptInput({ post: '', match: null, career: many, ctx: wide, terms: noTerms, source, city: null });
    const out = fromJobReply({ reply: asCall({ ...EMPTY, rewords: many.jobs[0].lines.map((l) => ({ lineId: l.id, text: l.text.replace(' there', '') })) }), terms: noTerms, ctx: wide, offers: [], sent, newId, over: { draft: NEW, reason: '', backs: [] } });
    expect(askSaid({ no: 'none' }, out).said).toBe('Changed 12 lines. At most 12 lines change at a time.');
  });
  it('says what it did and what it did not', () =>
    expect(ask(NEW, { no: 'figure', rewords: [{ lineId: 'c', text: 'Wrote deploy scripts' }] }).said).toBe('Changed 1 line. A number is not changed here. Edit the line yourself.'));
  it('a term the post asks for, offered on its list, needs no question', () => {
    const term: JobTerm = { term: 'Terraform', key: 'terraform', spellings: ['Terraform'], or: [], need: 'required', hints: [] };
    const held = buildContext(docOf(career), { ...career, lists: [...career.lists, rec('x', 'Terraform', { off: true })] }, [], []);
    const text = 'Tools: Git, Make, Terraform';
    expect(openAsk(ask(NEW, { rewords: [{ lineId: 'tools', text }] }, held, { ...noTerms, worded: [term] }).draft.changes[0])).toBeNull();
    expect(openAsk(ask(NEW, { rewords: [{ lineId: 'tools', text }] }, held).draft.changes[0])).toEqual(['Terraform']);
  });
});

describe('askInput (backlog 250)', () => {
  const inputOf = (draft: WordingDraft, request = 'Shorten it') => askInput({ request, base, draft, made: printedOf(draft), source, city: 'Testville, ON' });
  it('gives the lines as the draft prints them: moved, reworded, added and left out', () => {
    const draft = draftOf(change('c', 'Wrote the deploy scripts', { kind: 'moved', after: null }), change('b', ''), change('d', 'Cut alerts by 40%!'), { ...change('a', 'x'), id: 'new', lineId: null, job: 'j1', kind: 'added', old: '', ai: 'Set up queues', text: 'Set up queues', facts: [{ id: 'f', text: 'Set up the queues' }] }, { ...change('a', 'x'), id: 'out', lineId: null, job: 'j1', kind: 'added', old: '', ai: 'Gone', text: 'Gone', status: 'old' });
    const { lines } = inputOf(draft);
    expect(lines.filter((l) => l.job === 'j1').map((l) => [l.id, l.now])).toEqual([['c', undefined], ['a', undefined], ['d', 'Cut alerts by 40%!'], ['new', undefined], ['b', ''], ['f', undefined]]);
    expect(lines.find((l) => l.id === 'new')).toEqual({ id: 'new', kind: 'job', job: 'j1', added: true, facts: ['f'], text: 'Set up queues' });
  });
  it('holds no name, email, phone or city, typed ones too (A7)', () => {
    const draft = draftOf(change('c', 'Wrote scripts, ask alex@example.com'), change('g', 'Fixed the Testville import'), { ...change('a', 'x'), id: 'new', lineId: null, job: 'summary', kind: 'added', old: '', ai: '', text: 'Call Alex' });
    const text = prompts.resumeAsk(inputOf(draft, 'Add my email alex@example.com and 555-010-0199'));
    expect(text).not.toMatch(/alex@example|555-010|Testville|Alex/);
    expect(text).toContain('Helped move the pager');
  });
});
