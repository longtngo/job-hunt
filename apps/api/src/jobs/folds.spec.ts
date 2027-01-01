import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { applyRuns, chatMessages, duplicateAnswers, jobPosts, jobs, ratingEvents, resumeDrafts, resumes, rounds, runs, searches, searchHits, searchRuns, statusEvents } from '../db/schema';
import { foldsOf, rootOf } from './duplicates';
import { foldKit, type JobSet, type Kit } from './folds.kit';
import { world } from './returned-copy.kit';
import { makeFixture, seedRun, type Fixture } from './test-helpers';

let f: Fixture;
let db: Kit['db'], at: Kit['at'], job: Kit['job'], event: Kit['event'], patch: Kit['patch'], matchRun: Kit['matchRun'], answer: Kit['answer'], moved: Kit['moved'], passed: Kit['passed'], renamed: Kit['renamed'];
beforeEach(async () => {
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  f = await makeFixture();
  ({ db, at, job, event, patch, matchRun, answer, moved, passed, renamed } = foldKit(f));
});
afterEach(() => { f.cleanup(); vi.restoreAllMocks(); });

const table = () => Object.fromEntries([...foldsOf(f.handle)].map(([id, x]) => [id, { root: x.root, of: x.of, by: x.by, said: x.said, confidence: x.confidence }]));

describe('foldsOf', () => {
  it('folds sure copies into the job at the end of the chain and leaves the rest', () => {
    const r = job(), other = job(), gone = job({ status: 'done', outcome: 'Abandoned', archivedAt: at(1) });
    const unanswered = moved(r), twin = moved(r), okd = moved(r), same = moved(r);
    answer(okd, null, r);
    answer(same, true, r);
    const dup = passed(r, 'duplicate'), duplicated = passed(r, ' Duplicated '), sameJob = passed(r, 'same job'), old = passed(r, null, { undoJson: null });
    const c1 = moved(r), c2 = moved(c1), c3 = moved(c2);
    const ofArchived = moved(gone);
    // a cycle of 2 and one of 3: the lowest id stays a job
    const x = moved(r), y = moved(x);
    patch(x, { duplicateOf: y });
    renamed(x, y);
    const p = moved(r), q = moved(p), s = moved(q);
    patch(p, { duplicateOf: s });
    renamed(p, s);
    const tail = moved(q);
    // the app re-pointed it (194): the run's job was not dismissed
    const repointed = moved(r, { copyOf: other });
    answer(repointed, null, other); // an OK is no Different
    // a Different about another look takes nothing from the run's own job
    answer(twin, false, other);
    // the run's job was dismissed, then Same about the flag it has now
    const saidOther = moved(r, { copyOf: other, job: { notDuplicates: [other] } });
    answer(saidOther, true, r);
    // left as jobs
    const leftOver = moved(r, { copyOf: other, job: { notDuplicates: [other] } });
    const unreadable = moved(r, { output: '{"oops":1}' });
    // neither an answer of an earlier move nor one about another job says it
    db().insert(duplicateAnswers).values({ jobId: leftOver, runId: matchRun(leftOver, { copyOf: r, checked: [r], failed: false }), same: true, at: at(8), otherId: r }).run();
    answer(leftOver, true, gone);
    const denied = moved(r, { copyOf: other, job: { notDuplicates: [other] } });
    answer(denied, false, r);
    passed(r, 'pay too low');
    passed(r, null);

    const app = (root: number, of = root, o: object = {}) => ({ root, of, by: 'app', said: false, confidence: 90, ...o });
    const person = { root: r, of: r, by: 'person', said: true, confidence: undefined };
    expect(table()).toEqual({
      [unanswered]: app(r), [twin]: app(r), [okd]: app(r), [same]: app(r, r, { said: true }),
      [dup]: person, [duplicated]: person, [sameJob]: person, [old]: person,
      [c1]: app(r), [c2]: app(r, c1), [c3]: app(r, c2),
      [ofArchived]: app(gone),
      [y]: app(x),
      [q]: app(p), [s]: app(p, q), [tail]: app(p, q),
      [repointed]: app(r, r, { confidence: undefined }),
      [saidOther]: app(r, r, { said: true, confidence: undefined }),
    });
    expect([rootOf(f.handle, c3), rootOf(f.handle, r), rootOf(f.handle, leftOver)]).toEqual([r, r, leftOver]);
    // I1: shown + folded = all, and each folded one's root is shown (I7: so no cycle hides both)
    const list = f.svc.list();
    const shown = new Set(list.jobs.map((j) => j.id));
    const folded = list.folded!.map((l) => l.jobId);
    expect([...shown, ...folded].sort((a, b) => a - b)).toEqual(db().select({ id: jobs.id }).from(jobs).all().map((j) => j.id).sort((a, b) => a - b));
    expect(list.folded!.filter((l) => !shown.has(l.into.id))).toEqual([]);
    // what did not fold stays as today, the cycles' roots among them
    expect(list.duplicates!.map((d) => d.jobId)).toEqual([leftOver, p, x]);
  });

  // one copy per way of being the user's own job, or not surely a copy: each alone keeps it a job
  const kept: [string, (id: number, of: number) => unknown][] = [
    ['notes', (id) => patch(id, { notes: 'call them' })],
    ['a chat message', (id) => db().insert(chatMessages).values({ jobId: id, role: 'user', text: 'x', createdAt: at(1) }).run()],
    ['a round', (id) => db().insert(rounds).values({ jobId: id, n: 1, kind: 'phone' }).run()],
    ['a resume not approved yet', (id) => db().insert(resumeDrafts).values({ jobId: id, updatedAt: at(1) }).run()],
    ['an approved resume', (id) => db().insert(resumes).values({ jobId: id, approvedJson: '{}', approvedText: '', approvedPdf: Buffer.from('x'), approvedHash: 'h', approvedAt: at(1), updatedAt: at(1) }).run()],
    ['a rating', (id) => db().insert(ratingEvents).values({ jobId: id, kind: 'score', by: 'user', criterion: 'pay', value: 3, at: at(1) }).run()],
    ['a rating note', (id) => db().insert(ratingEvents).values({ jobId: id, kind: 'note', by: 'user', criterion: 'pay', note: 'low', at: at(1) }).run()],
    ['typed by hand', (id) => patch(id, { byHand: true })],
    ['Apply anyway', (id) => patch(id, { applyAgainAt: at(1) })],
    ['an open apply run', (id) => db().insert(applyRuns).values({ jobId: id, state: 'queued', createdAt: at(1) }).run()],
    ['a sent application', (id) => db().insert(applyRuns).values({ jobId: id, state: 'submitted', createdAt: at(1) }).run()],
    ['once applied', (id) => db().insert(statusEvents).values({ id: -id, jobId: id, toStatus: 'applied', at: at(0) }).run()], // older than the move
    ['archived', (id) => patch(id, { archivedAt: at(1) })],
    ['not finished', (id) => patch(id, { status: 'ingested' })],
  ];
  it.each(kept)('keeps a job with %s', (_name, spoil) => {
    const r = job(), copy = moved(r), plain = moved(r);
    spoil(copy, r);
    expect([...foldsOf(f.handle).keys()]).toEqual([plain]);
  });

  it('does not fold a copy into an end of its chain it was said to differ from, and ends the chain there for those behind', () => {
    const r = job(), mid = moved(r), apart = moved(mid, { job: { notDuplicates: [r] } }), behind = moved(apart);
    answer(apart, true, mid);
    // one deeper that was told from the end too: its chain now stops short of it, so it folds
    const further = moved(apart, { job: { notDuplicates: [r] } });
    // the other side of the pair: the job at the end says it
    const other = job(), m = moved(other), said = moved(m), plain = moved(mid);
    patch(other, { notDuplicates: [said] });
    expect(Object.fromEntries([...foldsOf(f.handle)].map(([id, x]) => [id, x.root]))).toEqual({ [mid]: r, [behind]: apart, [further]: apart, [m]: other, [plain]: r });
  });

  it('does not fold a copy of a folded one it was said to differ from, by either side', () => {
    const r = job(), mid = moved(r), mine = moved(mid, { copyOf: 999, job: { notDuplicates: [mid] } }), theirs = moved(mid);
    patch(mid, { notDuplicateOf: theirs });
    expect([mine, theirs].filter((id) => foldsOf(f.handle).has(id))).toEqual([]);
  });

  it.each(['pass', 'comment'] as const)('keeps folding a copy with a %s row of the user\'s', (kind) => {
    const r = job(), copy = moved(r);
    db().insert(ratingEvents).values({ jobId: copy, kind, by: 'user', note: 'same job', at: at(1) }).run();
    expect([...foldsOf(f.handle).keys()]).toEqual([copy]);
  });

  it('keeps folding a copy whose note is blank', () => {
    const r = job(), copy = moved(r, { job: { notes: ' \n' } });
    expect([...foldsOf(f.handle).keys()]).toEqual([copy]);
  });

  // the user-finished arm takes the user's own "duplicate" only
  it.each([
    ['a closed post', { closedJson: '{}' }],
    ['a low score', { dismissScore: 2 }],
    ['a later move', { fromStatus: 'ingested' }],
    ['another outcome than now', { outcome: 'Rejected' }],
    ['a finish as Rejected', { outcome: 'Rejected' }, { outcome: 'Rejected' }],
  ] as [string, Partial<typeof statusEvents.$inferInsert>, JobSet?][])('does not read a user finish from %s', (_name, ev, set) => {
    passed(job(), 'duplicate', ev, set);
    expect(table()).toEqual({});
  });
});

describe('the cache', () => {
  it('sees the next write, and keeps nothing built inside a transaction', () => {
    const r = job(), copy = moved(r);
    expect(foldsOf(f.handle).has(copy)).toBe(true);
    patch(copy, { notes: 'mine' });
    expect(foldsOf(f.handle).has(copy)).toBe(false);
    const { sqlite } = f.handle;
    sqlite.exec('begin');
    patch(copy, { notes: null });
    expect(foldsOf(f.handle).has(copy)).toBe(true);
    sqlite.exec('rollback'); // moves neither data_version nor total_changes
    expect(foldsOf(f.handle).has(copy)).toBe(false);
  });
});

describe('the reads', () => {
  const hit = (set: Partial<typeof searchHits.$inferInsert>) => {
    const s = db().insert(searches).values({ name: 's', queries: '[]', sites: '[]', createdAt: at(0), updatedAt: at(0) }).returning({ id: searches.id }).get();
    const run = db().insert(searchRuns).values({ searchId: s.id, state: 'done', trigger: 'manual', startedAt: at(0) }).returning({ id: searchRuns.id }).get();
    db().insert(searchHits).values({ runId: run.id, url: 'u', urlKey: 'u', title: 't', snippet: 's', verdict: 'added', ...set }).run();
  };

  it('the list holds folded copies apart, newest first, each with what a row and a message need', () => {
    const r = job({ title: 'Platform Engineer' });
    const old = passed(r, 'duplicate'), app = moved(r), okd = moved(r), searched = moved(r), anyway = moved(r), bare = passed(r, 'same job', {}, { read: false });
    answer(okd, null, r);
    hit({ jobId: searched });
    hit({ verdict: 'dropped', addedAnywayJobId: anyway });
    const list = f.svc.list();
    expect(list.jobs.map((j) => j.id)).toEqual([r]);
    expect(list.folded!.map((l) => [l.jobId, l.by, l.waiting, l.mine])).toEqual([
      [bare, 'person', false, false], [anyway, 'app', true, true], [searched, 'app', true, false], [okd, 'app', false, true], [app, 'app', true, true], [old, 'person', false, false],
    ]);
    // `ended` as the job's summary had it: the user's own finishes only
    expect(list.folded!.map((l) => l.ended)).toEqual(['passed', undefined, undefined, undefined, undefined, 'passed']);
    const url = db().select().from(jobs).where(eq(jobs.id, app)).get()!.url;
    expect(list.folded![4]).toMatchObject({ confidence: 90, at: at(app).toISOString(), title: 'Staff Engineer', company: 'Acme', url, into: { id: r, title: 'Platform Engineer' } });
    expect(list.folded![4].eventId).toEqual(expect.any(Number));
    expect(list.folded![0]).toMatchObject({ title: null, company: null });
    expect(list.duplicates).toBeUndefined();
  });

  it('a copy\'s page names the job it is in, also one with no read post', () => {
    const r = job({ read: false }), mid = moved(r), copy = moved(mid);
    const into = f.svc.detail(copy).foldedInto!;
    expect(into).toMatchObject({ by: 'app', waiting: true, confidence: 90, at: at(copy).toISOString(), job: { id: r, title: db().select().from(jobs).where(eq(jobs.id, r)).get()!.url, company: null } });
    answer(copy, true, mid);
    expect(f.svc.detail(copy).foldedInto!.waiting).toBe(false);
    expect(f.svc.detail(r)).not.toHaveProperty('foldedInto');
  });

  it('a job lists its folded copies with its other posts, and no list of its company\'s jobs holds them', () => {
    const r = job(), sibling = job({ title: 'Designer' }), copy = moved(r, { job: { title: 'Staff Engineer II' } }), twin = passed(copy, 'duplicate'), left = moved(r, { copyOf: sibling, job: { notDuplicates: [sibling] } });
    const url = (id: number) => db().select().from(jobs).where(eq(jobs.id, id)).get()!.url;
    expect(f.svc.detail(sibling).companyJobs!.map((j) => j.id)).toEqual([left, r]);
    // nothing was searched: the folded rows still show
    const row = (id: number, title: string | null, confidence?: number) => ({ urlKey: url(id), url: url(id), site: 'boards.example.com', title, employer: false, folded: { jobId: id, at: at(id).toISOString(), ...(confidence && { confidence }) } });
    expect(f.svc.detail(r).otherPosts).toEqual({ state: 'not-searched', items: [row(copy, 'Staff Engineer II', 90), row(twin, null)] });
    seedRun(f, { jobId: r, kind: 'posts', state: 'done', output: {} });
    expect(f.svc.detail(r).otherPosts!.state).toBe('not-searched'); // a run with no model searched nothing
    const posts = [{ url: url(copy), urlKey: url(copy) }, { url: 'https://other.example.com/1', urlKey: 'other' }];
    db().insert(jobPosts).values(posts.map((p) => ({ ...p, jobId: r, site: 'Zed', title: null, employer: false, confidence: 99, createdAt: at(0) }))).run();
    db().update(runs).set({ model: 'm' }).where(eq(runs.kind, 'posts')).run();
    const shown = f.svc.detail(r).otherPosts!;
    expect([shown.state, shown.items.map((i) => [i.urlKey, i.folded?.jobId])]).toEqual(['done', [[url(copy), copy], [url(twin), twin], ['other', undefined]]]);
  });

  it('the company page runs nothing on a folded copy, and still shows its research', () => {
    const r = job(), copy = moved(r);
    patch(r, { archivedAt: at(1) });
    seedRun(f, { jobId: copy, kind: 'research', state: 'done', output: { client: { name: 'Acme', how: 'post' }, companyKey: 'acme', facts: [{ label: 'Size', value: '10', sources: [] }] } });
    const info = f.svc.company('acme');
    expect(info.research?.name).toBe('Acme');
    expect(info.researchJobId).toBeNull();
    const g = job({ company: 'Globex' });
    moved(g, { job: { company: 'Globex' } });
    patch(g, { archivedAt: at(1) });
    expect(f.svc.company('globex').researchJobId).toBeNull();
  });

  it('writes nothing (I8)', () => {
    const r = job(), copy = moved(r);
    passed(r, 'duplicate');
    const changes = () => f.handle.sqlite.prepare('select total_changes() as n').get();
    const before = changes();
    foldsOf(f.handle);
    f.svc.list();
    f.svc.detail(r);
    f.svc.detail(copy);
    expect(changes()).toEqual(before);
  });
});

describe('the returned copy (I6)', () => {
  it('a re-pointed copy the user then says is different does not fold into the next look, which the AI called different', async () => {
    const w = await world();
    try {
      const a = await w.add();
      for (const me of [2, 3, 4, 5]) w.verdicts.set(`${me}:${me === 2 ? a : 2}`, { verdict: 'different', confidence: 95 }); // the second is a job of the same title
      const c = await w.add();
      w.svc.notDuplicate(c, [a]);
      await w.idle();
      const [b, d, e] = [await w.add(), await w.add(), await w.add()];
      w.closedPage(a);
      await w.round();
      await w.round(1.1);
      expect([w.st(b), w.st(d), w.st(e)]).toEqual([`initialized>${c}`, `done>${b}`, `done>${b}`]); // B is back, and asks about C
      w.svc.dupAnswer(d, false, w.move(d).id, [b]);
      expect(w.st(d)).toBe(`done>${c}`);
      expect([...foldsOf(w.h)].map(([id, x]) => `${id}>${x.root}`)).toEqual([`${e}>${b}`]);
    } finally {
      await w.end();
    }
  });

  it('folds with the others into the copy that returns, and all into the original once it is back', async () => {
    const w = await world();
    try {
      const [a, b, c, d] = [await w.add(), await w.add(), await w.add(), await w.add()];
      w.svc.okRejected([{ jobId: d, eventId: w.move(d).id }]);
      const state = () => [...foldsOf(w.h)].map(([id, x]) => `${id}>${x.root}`).sort();
      expect(state()).toEqual([`${b}>${a}`, `${c}>${a}`, `${d}>${a}`]);
      w.closedPage(a);
      await w.round();
      await w.round(1.1);
      expect(w.st(b)).toBe('ingested>-');
      expect(state()).toEqual([`${c}>${b}`, `${d}>${b}`]);
      w.openPage(a);
      w.svc.moveBack(a, w.last(a).id);
      expect(state()).toEqual([`${b}>${a}`, `${c}>${a}`, `${d}>${a}`]);
    } finally {
      await w.end();
    }
  });
});
