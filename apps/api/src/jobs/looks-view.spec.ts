import { ConflictException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Look } from '@jh/shared';
import { duplicateAnswers, jobs, runs, statusEvents } from '../db/schema';
import { writeDupAnswer } from './duplicates';
import { LinkedinLane } from '../reader/linkedin-lane';
import { MatchProgress, PipelineService, type Handler } from '../pipeline/pipeline.service';
import { JobsService } from './jobs.service';
import { defaultClassify, makeFixture, seedRun, type Fixture } from './test-helpers';

let f: Fixture;
beforeEach(async () => { f = await makeFixture(); });
afterEach(() => f.cleanup());

// titles and companies a careless join, split or shell would mangle
const NASTY = '-Staff [Eng] * $HOME | a\nb';
let n = 0;
function mk(title = NASTY, technologies: string[] = [], read: string | null = 'read'): number {
  const id = f.svc.create([`https://c${++n}.com/j/1`], false).created[0].id;
  seedRun(f, { jobId: id, kind: 'read', state: 'done', ...(read === null ? { outputRaw: '{not json' } : { output: { companyName: '$Acme | [Co] *', positionTitle: title, location: null, workMode: null, salary: null, technologies, description: 'd', benefits: [], companyClaims: [] } }) });
  return id;
}
const look = (id: number, o: Partial<Look> = {}): Look => ({ id, exact: true, via: 'title', verdict: 'same', reason: `r${id}`, confidence: 82, ...o });
const matchRun = (jobId: number, output: object, state = 'done') => {
  seedRun(f, { jobId, kind: 'match', state, ...(state === 'done' && { output }) });
  return f.handle.db.select().from(runs).where(eq(runs.jobId, jobId)).all().at(-1)!.id;
};
const flag = (id: number, of: number | null, o: Partial<typeof jobs.$inferInsert> = {}) => f.handle.db.update(jobs).set({ duplicateOf: of, ...o }).where(eq(jobs.id, id)).run();
/** A job flagged `of`, whose done match listed `looks`. */
function copyJob(looks: Look[], of: number, o: { title?: string; technologies?: string[]; top?: object } = {}) {
  const id = mk(o.title, o.technologies);
  const run = matchRun(id, { copyOf: of, checked: looks.map((l) => l.id), failed: false, looks, ...o.top });
  flag(id, of);
  return { id, run };
}
/** The list's summary of a job, also of a copy the list holds folded (backlog 289). */
const row = (id: number) => f.svc.summariesOf([id])[0];
const seen = (id: number) => row(id).looks?.map((l) => [l.job.id, l.dismissed]);

describe('the list and detail carry the looks', () => {
  it('P14: only card jobs carry looks, in look order; an unreadable or missing original is dropped from its own row only', () => {
    const [a, b, c, d] = [mk(), mk(), mk(), mk()];
    const broken = mk(NASTY, [], null);
    const me = copyJob([look(c), look(a), look(broken), look(9999), look(b), look(d)], c);
    flag(me.id, c, { notDuplicates: [a] });
    const other = copyJob([look(broken), look(a)], a);
    const plain = mk();
    matchRun(plain, { copyOf: null, checked: [a], failed: false, looks: [look(a, { verdict: 'different', exact: false, via: 'ai' })] });
    const want = [[c, false], [a, true], [b, false], [d, false]];
    expect(seen(me.id)).toEqual(want);
    expect(f.svc.detail(me.id).looks?.map((l) => [l.job.id, l.dismissed])).toEqual(want);
    expect(row(me.id).looks![0]).toMatchObject({ exact: true, via: 'title', verdict: 'same', reason: `r${c}`, confidence: 82, job: { title: NASTY, company: '$Acme | [Co] *' } });
    expect(seen(other.id)).toEqual([[a, false]]);
    for (const id of [a, plain]) expect(Object.keys(row(id)).filter((k) => k.startsWith('look'))).toEqual([]);
    expect(row(me.id).lookCapped).toBeUndefined();
    expect(row(me.id).lookProgress).toBeUndefined();
  });

  it('a capped match says so', () => {
    const a = mk();
    expect(row(copyJob([look(a)], a, { top: { capped: true } }).id).lookCapped).toBe(true);
  });

  it("the old summary fields come from the flag's own look", () => {
    const same = mk('Staff Eng');
    const diff = mk('Staff Eng');
    const unsure = mk('Staff Eng');
    const post = mk('Staff Eng');
    const failed = mk('Staff Eng');
    const renamed = mk('Principal Eng');
    const looks = [look(same), look(diff, { verdict: 'different', confidence: 70, foundAt: '2020-01-01T00:00:00.000Z' }), look(unsure, { verdict: 'unsure', confidence: 40 }),
      look(post, { via: 'post', exact: false, confidence: 99, foundAt: '2026-12-20T00:00:00.000Z' }), look(failed, { verdict: null, confidence: undefined, reason: undefined }),
      look(renamed, { exact: false, via: 'ai' })];
    // the run's top level is about another look and says it failed: none of it may reach the row
    const me = copyJob(looks, same, { title: 'Staff Eng', top: { copyOf: same, confidence: 1, reason: 'top', failed: true, knownPost: { foundAt: '2020-01-01' } } });
    const at = (of: number) => {
      flag(me.id, of);
      const { matchVerdict, matchConfidence, matchReason, matchedBy, knownPostAt, matchFailed } = row(me.id);
      return { matchVerdict, matchConfidence, matchReason, matchedBy, knownPostAt, matchFailed };
    };
    const none = { matchVerdict: undefined, matchConfidence: undefined, matchReason: undefined, matchedBy: 'title', knownPostAt: undefined, matchFailed: false };
    expect(at(same)).toEqual({ ...none, matchConfidence: 82, matchReason: `r${same}` });
    expect(at(diff)).toEqual({ ...none, matchVerdict: 'different', matchConfidence: 70, matchReason: `r${diff}` });
    expect(at(unsure)).toEqual({ ...none, matchVerdict: 'unsure', matchConfidence: 40, matchReason: `r${unsure}` });
    expect(at(post)).toEqual({ ...none, matchConfidence: 99, matchedBy: 'post', knownPostAt: '2026-12-20T00:00:00.000Z' });
    expect(at(failed)).toEqual({ ...none, matchFailed: true });
    looks[3].verdict = null; // a post look is never a failed check
    matchRun(me.id, { copyOf: null, checked: [], failed: true, looks });
    expect(at(post).matchFailed).toBe(false);
    expect(at(renamed)).toEqual({ ...none, matchConfidence: 82, matchReason: `r${renamed}`, matchedBy: 'ai' });
    looks[5].verdict = 'different';
    matchRun(me.id, { copyOf: null, checked: [], failed: false, looks });
    expect(at(renamed)).toMatchObject({ matchedBy: 'title', matchVerdict: 'different' });
  });

  it("I8: 976's legacy row renders one look with its own verdict, and a legacy failed row stays failed", () => {
    const orig = mk('Staff Eng');
    const me = mk('Staff Eng');
    matchRun(me, { copyOf: null, checked: [orig], failed: false, verdict: 'different', confidence: 72, reason: 'x' });
    flag(me, orig);
    expect(row(me).looks).toMatchObject([{ job: { id: orig }, exact: true, via: 'title', verdict: 'different', reason: 'x', confidence: 72, dismissed: false }]);
    expect(row(me)).toMatchObject({ matchVerdict: 'different', matchConfidence: 72, matchReason: 'x', matchedBy: 'title', matchFailed: false });
    matchRun(me, { copyOf: null, checked: [], failed: true });
    expect(row(me)).toMatchObject({ matchFailed: true, looks: [{ job: { id: orig }, verdict: null }] });
  });

  it('skills: 6 of 8 match, counted by skillKey over both posts', () => {
    const theirs = ['nodejs', 'golang', 'C#', 'react', 'SQL', 'aws', 'Cobol'];
    const orig = mk('A', theirs);
    const bare = mk('B', [], null);
    const me = copyJob([look(orig), look(bare)], orig, { technologies: ['Node.js', 'Go', 'c#', 'React', 'React.js', 'sql', 'AWS', 'Kafka', 'Rust'] });
    expect(row(me.id).looks!.map((l) => l.skills)).toEqual([{ shared: 6, total: 8 }]);
  });

  it('a running match lists progress looks and lookProgress {done, of}; a queued one lists what is known, with no count', () => {
    const [a, b, c] = [mk(), mk(), mk()];
    const me = mk();
    const inProgress = [look(a, { exact: false, via: 'ai' }), look(b, { verdict: null }), look(c, { verdict: null })];
    const run = matchRun(me, {}, 'running');
    expect(row(me).looks).toEqual([]); // no flag yet: the running match alone makes it a card
    expect(row(me).lookProgress).toBeUndefined();
    f.enq.progress = (id) => (id === run ? inProgress : undefined);
    expect(seen(me)).toEqual([[a, false], [b, false], [c, false]]);
    expect(row(me).lookProgress).toEqual({ done: 1, of: 3 });
    const unflagged = mk();
    matchRun(unflagged, {}, 'queued');
    expect(row(unflagged).looks).toEqual([]);
    const queued = copyJob([look(a)], a);
    matchRun(queued.id, {}, 'queued');
    expect(seen(queued.id)).toEqual([[a, false]]);
    expect(row(queued.id).lookProgress).toBeUndefined();
  });

  it('lookProgress reaches the list from a match hanging inside the real PipelineService', async () => {
    const [a, b, me] = [mk(), mk(), mk()];
    const progress = new MatchProgress();
    const hang: Handler = (run, { signal }) => {
      progress.set(run.id, signal, [look(a), look(b, { verdict: null })]);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    };
    const idle: Handler = () => new Promise(() => undefined);
    const pipe = new PipelineService(f.handle, { read: idle, match: hang, screen: idle, research: idle, score: idle, round: idle, posts: idle }, defaultClassify, new LinkedinLane(() => 0), progress);
    try {
      const svc = new JobsService(f.handle, pipe, () => f.clock.t);
      pipe.start();
      pipe.enqueue(me, 'match');
      await expect.poll(() => svc.list().jobs.find((j) => j.id === me)!.lookProgress).toEqual({ done: 1, of: 2 });
    } finally {
      pipe.stop();
    }
  });

  it("a moved copy, also with no flag, carries its move run's looks; after Different the row shows the next look's own answer, not the move's", () => {
    const [first, second] = [mk('Staff Eng'), mk('Staff Eng')];
    const looks = [look(first, { confidence: 90 }), look(second, { verdict: 'different', confidence: 58, reason: 'no' })];
    const me = copyJob(looks, first, { title: 'Staff Eng', top: { confidence: 90, reason: `r${first}` } });
    f.svc.setStatus(me.id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: me.run });
    f.svc.notDuplicate(me.id, [first]);
    expect(row(me.id)).toMatchObject({ duplicateOf: { id: second }, matchVerdict: 'different', matchConfidence: 58, matchReason: 'no', matchedBy: 'title' });
    expect(seen(me.id)).toEqual([[first, true], [second, false]]);
    // a later check, saying other things about both: the summary and the card stay on the move's run, which the answers act on
    matchRun(me.id, { copyOf: second, checked: [first, second], failed: false, confidence: 95, looks: [look(first), look(second, { confidence: 95, reason: 'fresh' })] });
    expect(row(me.id)).toMatchObject({ matchVerdict: 'different', matchConfidence: 58, matchReason: 'no', looks: [{ confidence: 90 }, { verdict: 'different', confidence: 58 }] });
    flag(me.id, null);
    expect(f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, me.id)).all().at(-1)?.toStatus).toBe('done');
    expect(seen(me.id)).toEqual([[first, true], [second, false]]);
  });

  it('a moved copy says which look was answered Same; a waiting copy never does', () => {
    const [first, second] = [mk('Staff Eng'), mk('Staff Eng')];
    const me = copyJob([look(first), look(second)], first, { title: 'Staff Eng', top: { confidence: 82 } });
    const said = () => row(me.id).looks?.map((l) => l.same ?? false);
    writeDupAnswer(f.handle.db, me.id, me.run, true, new Date(), first);
    expect(said()).toEqual([false, false]); // not moved
    f.handle.db.delete(duplicateAnswers).run();
    f.svc.setStatus(me.id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: me.run });
    // the newest answer about each look counts: an older Same under a newer Different is not Same
    for (const [other, same] of [[first, true], [first, false], [second, true]] as const) writeDupAnswer(f.handle.db, me.id, me.run, same, new Date(), other);
    expect(said()).toEqual([false, true]);
    f.handle.db.delete(duplicateAnswers).run();
    const eventId = f.svc.list().folded![0].eventId;
    f.svc.okRejected([{ jobId: me.id, eventId, same: true, other: second }]);
    expect(said()).toEqual([false, true]);
    expect(f.svc.detail(me.id).looks?.map((l) => l.same ?? false)).toEqual([false, true]);
    f.svc.undoOk([{ jobId: me.id, eventId }]);
    expect(said()).toEqual([false, false]);
  });

  it.each([['Keep all out (a plain OK)', false], ['Same', true]] as const)('%s on a one-look moved copy: the look reads Same, and refuses a Different, only after a real Same', (_n, same) => {
    const first = mk('Staff Eng');
    const me = copyJob([look(first)], first, { title: 'Staff Eng', top: { confidence: 82 } });
    f.svc.setStatus(me.id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: me.run });
    const eventId = f.svc.list().folded![0].eventId;
    f.svc.okRejected([{ jobId: me.id, eventId, ...(same && { same: true as const }) }]);
    const at = f.handle.db.select().from(duplicateAnswers).all()[0].at.getTime();
    for (const j of [row(me.id), f.svc.detail(me.id)]) {
      expect(j.looks?.map((l) => [l.same, l.undoUntil])).toEqual([same ? [true, new Date(at + 10 * 60_000).toISOString()] : [undefined, undefined]]);
    }
    const different = () => f.svc.notDuplicate(me.id, [first]);
    if (same) expect(different).toThrow(ConflictException);
    else expect(different).not.toThrow();
  });

  it('Same on an open other-title look with no verdict is a 409 that changes nothing, on a waiting and a moved copy', () => {
    const [first, failed] = [mk('Staff Eng'), mk('Other')];
    const me = copyJob([look(first), look(failed, { exact: false, via: 'ai', verdict: null })], first, { title: 'Staff Eng', top: { confidence: 82 } });
    const state = () => [f.handle.db.select().from(jobs).where(eq(jobs.id, me.id)).get(), f.handle.db.select().from(duplicateAnswers).all()];
    f.handle.db.update(jobs).set({ status: 'initialized' }).where(eq(jobs.id, me.id)).run();
    let before = state();
    expect(() => f.svc.sameCopy(me.id, failed)).toThrow(ConflictException);
    expect(state()).toEqual(before);
    f.svc.setStatus(me.id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: me.run });
    const eventId = f.svc.list().folded![0].eventId;
    before = state();
    expect(() => f.svc.okRejected([{ jobId: me.id, eventId, same: true, other: failed }])).toThrow(ConflictException);
    expect(state()).toEqual(before);
  });
});

describe('canSame: the view offers a Same exactly where the server takes it', () => {
  const take = (id: number) => row(id).looks!.map((l) => [l.job.id, l.canSame ?? false]);
  /** A copy of `first` with a second same-title look; `moved`: the AI moved it to Done. */
  function two(moved: boolean) {
    const [first, second] = [mk('Staff Eng'), mk('Staff Eng')];
    const me = copyJob([look(first), look(second)], first, { title: 'Staff Eng', top: { confidence: 82 } });
    if (moved) f.svc.setStatus(me.id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: me.run });
    else f.handle.db.update(jobs).set({ status: 'initialized' }).where(eq(jobs.id, me.id)).run();
    const eventId = moved ? f.svc.list().folded![0].eventId : 0;
    const same = () => (moved ? f.svc.okRejected([{ jobId: me.id, eventId, same: true, other: second }]) : f.svc.sameCopy(me.id, second));
    return { first, second, me, eventId, same };
  }
  /** The view's answer for `second`, then the server's: they agree, both ways. */
  const agree = (w: ReturnType<typeof two>, offered: boolean, status?: number) => {
    expect(take(w.me.id).find(([id]) => id === w.second)?.[1]).toBe(offered);
    if (offered) expect(w.same).not.toThrow();
    else expect(w.same).toThrow(expect.objectContaining({ status }));
  };

  it.each([['waiting', false], ['moved', true]] as const)('a %s copy: every asked look is offered and taken', (_n, moved) => {
    const w = two(moved);
    expect(take(w.me.id)).toEqual([[w.first, true], [w.second, true]]);
    agree(w, true);
  });

  it('a moved copy after a plain OK is no longer listed: no look is offered, and the server refuses ("no longer in Filtered")', () => {
    const w = two(true);
    f.svc.okRejected([{ jobId: w.me.id, eventId: w.eventId }]);
    expect(take(w.me.id)).toEqual([[w.first, false], [w.second, false]]);
    expect(w.same).toThrow('That job is no longer in Filtered.');
    agree(w, false, 409);
  });

  it.each([['waiting', false], ['moved', true]] as const)('a %s copy: a look closed since, or flagged against this copy, is neither offered nor taken', (_n, moved) => {
    const closed = two(moved);
    f.svc.setStatus(closed.second, 'done', 'system', { outcome: 'Abandoned', closed: { code: 'gone' } });
    agree(closed, false, 409);
    const flagging = two(moved);
    flag(flagging.second, flagging.me.id);
    agree(flagging, false, 409);
  });

  it.each([['waiting', false], ['moved', true]] as const)('a %s copy whose flag\'s job closed since: that look is still offered beside the others', (_n, moved) => {
    const w = two(moved);
    f.svc.setStatus(w.first, 'done', 'system', { outcome: 'Abandoned', closed: { code: 'gone' } });
    expect(take(w.me.id)).toEqual([[w.first, true], [w.second, true]]);
  });

  it.each([['waiting', false], ['moved', true]] as const)('a %s copy: an other-title look with no verdict is neither offered nor taken', (_n, moved) => {
    const w = two(moved);
    const failed = mk('Other');
    matchRun(w.me.id, { copyOf: w.first, checked: [w.first, failed], failed: false, looks: [look(w.first), look(failed, { exact: false, via: 'ai', verdict: null })] });
    if (moved) return expect(take(w.me.id)).toEqual([[w.first, true], [w.second, true]]); // a moved copy reads its move's run: unchanged
    expect(take(w.me.id)).toEqual([[w.first, true], [failed, false]]);
    expect(() => f.svc.sameCopy(w.me.id, failed)).toThrow(expect.objectContaining({ status: 409 }));
  });

  it('an archived copy is offered nothing, and the server refuses', () => {
    const w = two(false);
    f.handle.db.update(jobs).set({ archivedAt: new Date() }).where(eq(jobs.id, w.me.id)).run();
    agree(w, false, 400);
  });

  it.each([['waiting', false], ['moved', true]] as const)('a %s copy: a Different carries until when its Undo is taken', (_n, moved) => {
    const w = two(moved);
    f.svc.notDuplicate(w.me.id, [w.second]);
    const at = f.handle.db.select().from(duplicateAnswers).all().at(-1)!.at.getTime();
    expect(row(w.me.id).looks!.map((l) => [l.job.id, l.dismissed, l.undoUntil])).toEqual([[w.first, false, undefined], [w.second, true, new Date(at + 10 * 60_000).toISOString()]]);
  });
});

describe('canDifferent: the view offers a Different exactly where the server takes it', () => {
  type World = { me: number; ev: number | null; ids: number[] };
  const move = (me: { id: number; run: number }) => {
    f.svc.setStatus(me.id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: me.run });
    return f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, me.id)).all().at(-1)!.id;
  };
  /** A copy of a with a second same-title look b (and, with `failed`/`held`, an other-title look c the check failed on, `held`: the flag). */
  function base(moved: boolean, o: { failed?: boolean; held?: boolean; unsure?: boolean } = {}): World {
    const [a, b] = [mk('Staff Eng'), mk('Staff Eng')];
    const ls = [look(a), look(b, o.unsure ? { verdict: 'unsure', confidence: 40 } : {})];
    if (o.failed || o.held) ls.push(look(mk('Other'), { exact: false, via: 'ai', verdict: null, confidence: undefined }));
    const me = copyJob(ls, o.held ? ls[2].id : a, { title: 'Staff Eng', top: { confidence: 82 } });
    const ev = moved ? move(me) : (f.handle.db.update(jobs).set({ status: 'initialized' }).where(eq(jobs.id, me.id)).run(), null);
    return { me: me.id, ev, ids: ls.map((l) => l.id) };
  }
  const sameOn = (w: World, id: number) => (w.ev === null ? f.svc.sameCopy(w.me, id) : f.svc.okRejected([{ jobId: w.me, eventId: w.ev, same: true, other: id }]));
  const diffOn = (w: World, id: number) => (w.ev === null ? f.svc.notDuplicate(w.me, [id]) : f.svc.dupAnswer(w.me, false, w.ev, [id]));
  /** A re-read, then a match that drops b and judges a third look the same. */
  const freshMatch = (w: World) => {
    seedRun(f, { jobId: w.me, kind: 'read', state: 'done', output: { companyName: '$Acme | [Co] *', positionTitle: 'Staff Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd2', benefits: [], companyClaims: [] } });
    const c = mk('Staff Eng');
    matchRun(w.me, { copyOf: w.ids[0], checked: [w.ids[0], c], failed: false, looks: [look(w.ids[0]), look(c)], confidence: 82 });
    w.ids.push(c);
  };
  const ok = (w: World) => f.svc.okRejected([{ jobId: w.me, eventId: w.ev! }]);
  const then = (o: Parameters<typeof base>[1], fn: (w: World) => unknown) => (moved: boolean) => { const w = base(moved, o); fn(w); return w; };
  const states: [string, (moved: boolean) => World][] = [
    ['plain', (m) => base(m)],
    ['an unsure exact look', (m) => base(m, { unsure: true })],
    ['a failed other-title look', (m) => base(m, { failed: true })],
    ['a held flag on a failed other-title look', (m) => base(m, { held: true })],
    ['Different on a', then({}, (w) => diffOn(w, w.ids[0]))],
    ['Same on b', then({}, (w) => sameOn(w, w.ids[1]))],
    ['b closed since', then({}, (w) => f.svc.setStatus(w.ids[1], 'done', 'system', { outcome: 'Abandoned', closed: { code: 'gone' } }))],
    ['b flagged against this copy', then({}, (w) => flag(w.ids[1], w.me))],
    ['archived', then({}, (w) => f.handle.db.update(jobs).set({ archivedAt: new Date() }).where(eq(jobs.id, w.me)).run())],
    ['a fresh match after a re-read', then({}, freshMatch)],
  ];
  const movedOnly: [string, () => World][] = [
    ['plain OK (Keep all out)', () => then({}, ok)(true)],
    ['plain OK, a failed other-title look', () => then({ failed: true }, ok)(true)],
    ['a fresh match, then plain OK', () => then({}, (w) => { freshMatch(w); ok(w); })(true)],
  ];
  const cases = [...states.flatMap(([name, build]) => [false, true].map((m) => [`${m ? 'moved' : 'waiting'}, ${name}`, () => build(m)] as const)), ...movedOnly.map(([name, build]) => [`moved, ${name}`, build] as const)];
  const status = (fn: () => unknown) => { try { fn(); return 200; } catch (e) { return (e as { status?: number }).status ?? -1; } };

  it.each(cases)('%s: every look the view lists (list and detail) is offered iff the server takes it', (_n, build) => {
    const looks = build().ids.length;
    const got: [number, boolean, number][] = [];
    for (let i = 0; i < looks; i++) {
      const w = build(); // a fresh world per answer: one Different changes the next
      const id = w.ids[i];
      const l = row(w.me).looks?.find((x) => x.job.id === id);
      if (!l) continue; // not on the card
      const offered = !!l.canDifferent;
      expect(f.svc.detail(w.me).looks?.find((l) => l.job.id === id)?.canDifferent ?? false).toBe(offered);
      got.push([i, offered, status(() => diffOn(w, id))]);
    }
    expect(got.length).toBeGreaterThan(0);
    expect(got.map(([i, offered, st]) => [i, offered, st === 200])).toEqual(got.map(([i, offered]) => [i, offered, offered]));
  });

  it.each([['waiting', false], ['moved', true]] as const)('a %s copy: a look closed since, or flagged against this copy, is not offered (and is a 409); the others are', (_n, moved) => {
    const offer = (w: World) => row(w.me).looks!.map((l) => [l.job.id, l.canDifferent ?? false]);
    const closed = base(moved);
    f.svc.setStatus(closed.ids[1], 'done', 'system', { outcome: 'Abandoned', closed: { code: 'gone' } });
    expect(offer(closed)).toEqual([[closed.ids[0], true], [closed.ids[1], false]]);
    expect(() => diffOn(closed, closed.ids[1])).toThrow(expect.objectContaining({ status: 409 }));
    const flagging = base(moved);
    flag(flagging.ids[1], flagging.me);
    expect(offer(flagging)).toEqual([[flagging.ids[0], true], [flagging.ids[1], false]]);
    expect(() => diffOn(flagging, flagging.ids[1])).toThrow(expect.objectContaining({ status: 409 }));
  });

  it.each([['waiting', false], ['moved', true]] as const)('a %s copy whose flag\'s job closed since: that look is still offered, and taken', (_n, moved) => {
    const w = base(moved);
    f.svc.setStatus(w.ids[0], 'done', 'system', { outcome: 'Abandoned', closed: { code: 'gone' } });
    expect(row(w.me).looks!.map((l) => [l.job.id, l.canDifferent ?? false])).toEqual([[w.ids[0], true], [w.ids[1], true]]);
    expect(() => diffOn(w, w.ids[0])).not.toThrow();
  });

  it('a Different on a waiting copy, then a match that moves it: no Undo is offered, as the server takes none on the move run', () => {
    const [a, b, c] = [mk('Staff Eng'), mk('Staff Eng'), mk('Staff Eng')];
    const me = copyJob([look(a), look(b), look(c)], a, { title: 'Staff Eng', top: { confidence: 82 } });
    f.handle.db.update(jobs).set({ status: 'initialized' }).where(eq(jobs.id, me.id)).run();
    f.svc.notDuplicate(me.id, [c]);
    expect(row(me.id).looks!.find((l) => l.job.id === c)?.undoUntil).toBeDefined();
    const ev = move({ id: me.id, run: matchRun(me.id, { copyOf: a, checked: [a, b, c], failed: false, looks: [look(a), look(b), look(c)], confidence: 90 }) });
    for (const j of [row(me.id), f.svc.detail(me.id)]) expect(j.looks!.filter((l) => l.job.id === c).map((l) => [l.dismissed, l.undoUntil])).toEqual([[true, undefined]]);
    expect(() => f.svc.undoDupAnswer(me.id, ev, [c])).toThrow(expect.objectContaining({ status: 409 }));
  });
});

describe('a check that failed on a job with no flag', () => {
  const unchecked = (id: number) => look(id, { exact: false, via: 'ai', verdict: null, confidence: undefined, reason: undefined });
  const different = (id: number) => look(id, { exact: false, via: 'ai', verdict: 'different' });
  const carried = (looks: Look[], o: Partial<typeof jobs.$inferInsert> = {}) => {
    const id = mk();
    matchRun(id, { copyOf: null, checked: looks.filter((l) => l.verdict !== null).map((l) => l.id), failed: true, looks });
    flag(id, null, { status: 'ingested', ...o });
    return id;
  };

  it('every call failed, or some and the rest said different: matchFailed, with the looks, on the list and the detail', () => {
    const [a, b] = [mk(), mk()];
    for (const looks of [[unchecked(a), unchecked(b)], [different(a), unchecked(b)]]) {
      const me = carried(looks);
      for (const s of [row(me), f.svc.detail(me)]) {
        expect([s.status, s.duplicateOf, s.stopped, s.matchFailed]).toEqual(['ingested', null, false, true]);
        expect(s.looks?.map((l) => [l.job.id, l.verdict])).toEqual(looks.map((l) => [l.id, l.verdict]));
      }
    }
  });

  it('every look judged different, the failed look answered, or a post look alone: nothing failed and no card', () => {
    const [a, b] = [mk(), mk()];
    for (const me of [carried([different(a), different(b)]), carried([different(a), unchecked(b)], { notDuplicates: [b] }), carried([look(a, { via: 'post', exact: false, verdict: null })])]) {
      expect(row(me).matchFailed).toBe(false);
      expect(Object.keys(row(me)).filter((k) => k.startsWith('look'))).toEqual([]);
    }
  });
});
