import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { learnedPrefs, profile, ratingEvents, statusEvents } from '../db/schema';
import { makeFixture, rejectedBy, scoreOut, seedRule, seedRun, type Fixture } from '../jobs/test-helpers';
import { isSignal } from '@jh/shared';
import { dismissals, moveBacksByLineage } from './state';

const C = 'Post requires C#/.NET as the primary language';
let f: Fixture;
beforeEach(async () => { f = await makeFixture(); f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run(); });
afterEach(() => f.cleanup());

const mk = (n: number) => f.svc.create([`https://a.com/j/${n}`], false).created[0].id;
const ev = (eventId: number) => f.handle.db.select().from(statusEvents).where(eq(statusEvents.id, eventId)).get()!;
const rule = (eventId: number) => dismissals(f.handle, [ev(eventId)])[0].rule;
/** Reject job `n` under `rid`, then move it back with the Not right button. */
const rejectAndBack = (n: number, rid: number) => {
  const id = mk(n);
  const d = rejectedBy(f, id, [{ id: rid, text: C }]);
  f.clock.t += 1000;
  f.svc.moveBack(id, d);
  return id;
};
const lineages = () => Object.fromEntries([...moveBacksByLineage(f.handle)].map(([k, v]) => [k, v.length]));

describe('dismissals: the rule that rejected a job', () => {
  it('learned only names the rule; plus a user chip, or two learned hits, names none', () => {
    const r = seedRule(f, { text: C });
    const a = mk(1), b = mk(2), c = mk(3);
    expect(rule(rejectedBy(f, a, [{ id: r, text: C }]))).toBe(r);
    expect(rule(rejectedBy(f, b, [{ id: r, text: C }], ['no full onsite']))).toBeNull();
    expect(rule(rejectedBy(f, c, [{ id: r, text: C }, { id: r + 1, text: 'Post requires Ruby' }]))).toBeNull();
    const d = mk(4); // seeded inline: rejectedBy asserts one chip per learned hit, which this case breaks
    // two learned hits that share one chip text: one dealbreaker, still two rules
    seedRun(f, { jobId: d, kind: 'score', state: 'done', output: { ...scoreOut(2), dealbreakersHit: [C], learnedHits: [{ id: r, text: C }, { id: r + 1, text: C }] } });
    f.scoreDone(d, 2);
    expect(rule(f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, d)).all().at(-1)!.id)).toBeNull();
  });

  it('one learned hit and one hit chip of a different text name none: the chip is the rejecter', () => {
    const r = seedRule(f, { text: C });
    const a = mk(1);
    seedRun(f, { jobId: a, kind: 'score', state: 'done', output: { ...scoreOut(2), dealbreakersHit: ['no full onsite'], learnedHits: [{ id: r, text: C }] } }); // seeded inline: rejectedBy asserts one chip per learned hit
    f.scoreDone(a, 2);
    expect(rule(f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, a)).all().at(-1)!.id)).toBeNull();
  });

  it('a stored dealbreakersHit that lists the rule first and a chip second names none', () => {
    const r = seedRule(f, { text: C });
    const a = mk(1);
    seedRun(f, { jobId: a, kind: 'score', state: 'done', output: { ...scoreOut(2), dealbreakersHit: [C, 'no full onsite'], learnedHits: [{ id: r, text: C }] } });
    f.scoreDone(a, 2);
    expect(rule(f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, a)).all().at(-1)!.id)).toBeNull();
  });

  it('a chip-or-rule text that differs from the learned hit only in case, edge or inner spacing still names the rule', () => {
    const r = seedRule(f, { text: C });
    const a = mk(1);
    seedRun(f, { jobId: a, kind: 'score', state: 'done', output: { ...scoreOut(2), dealbreakersHit: [`  ${C.replace(' requires ', '   requires\t').toUpperCase()} `], learnedHits: [{ id: r, text: C }] } });
    f.scoreDone(a, 2);
    expect(rule(f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, a)).all().at(-1)!.id)).toBe(r);
  });

  it('an overall rated at dismissal names none; one written after the move back still names the rule', () => {
    const r = seedRule(f, { text: C });
    const a = mk(1), b = mk(2);
    const da = rejectedBy(f, a, [{ id: r, text: C }]);
    expect(rule(da)).toBe(r);
    f.handle.db.insert(ratingEvents).values({ jobId: a, kind: 'score', by: 'user', criterion: 'overall', value: 1, at: ev(da).at }).run(); // rated as it was dismissed
    expect(rule(da)).toBeNull();
    const c = mk(3); // overall rated at t-2, then cleared at t-1 (cleared row inserted first: the newest by time must win, not by id)
    const dc = rejectedBy(f, c, [{ id: r, text: C }]);
    const rate = (value: number | null, back: number) => f.handle.db.insert(ratingEvents).values({ jobId: c, kind: 'score', by: 'user', criterion: 'overall', value, at: new Date(ev(dc).at.getTime() - back) }).run();
    rate(null, 1);
    rate(6, 2);
    expect(rule(dc)).toBe(r);
    const d = rejectedBy(f, b, [{ id: r, text: C }]);
    f.clock.t += 1000;
    f.svc.moveBack(b, d); // Change scores cannot lift a job a rule caps at 2
    f.handle.db.insert(ratingEvents).values({ jobId: b, kind: 'score', by: 'user', criterion: 'overall', value: 8, at: new Date(f.clock.t) }).run(); // after the dismissal
    expect(f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, b)).all().some((x) => x.criterion === 'overall' && x.value === 8)).toBe(true);
    expect(rule(d)).toBe(r);
  });

  it('an overall score row not written by the user does not hide the rule', () => {
    const r = seedRule(f, { text: C });
    const a = mk(1);
    const d = rejectedBy(f, a, [{ id: r, text: C }]);
    f.handle.db.insert(ratingEvents).values({ jobId: a, kind: 'score', by: 'agent', criterion: 'overall', value: 1, at: ev(d).at }).run();
    expect(rule(d)).toBe(r);
  });

  it('a newer score run whose output is unreadable is skipped: the older readable one names the rule', () => {
    const r = seedRule(f, { text: C });
    const a = mk(1);
    const d = rejectedBy(f, a, [{ id: r, text: C }]);
    seedRun(f, { jobId: a, kind: 'score', state: 'done', outputRaw: '{"score":"high"}' }); // finished with the dismissal, newer id, no numeric score
    seedRun(f, { jobId: a, kind: 'score', state: 'done', outputRaw: 'not json' });
    expect(rule(d)).toBe(r);
  });

  it('a rescore of the Done job after the dismissal is ignored', () => {
    const r = seedRule(f, { text: C });
    const a = mk(1);
    const d = rejectedBy(f, a, [{ id: r, text: C }]);
    f.clock.t += 60_000;
    seedRun(f, { jobId: a, kind: 'score', state: 'done', output: { ...scoreOut(2), dealbreakersHit: ['x'], learnedHits: [{ id: 9, text: 'x' }] } });
    expect(rule(d)).toBe(r);
  });
});

describe('bringing back jobs of a rule the person turned off', () => {
  it('counts for nothing, also after the rule is switched on again; a move-back while it was on still counts', () => {
    const r = seedRule(f, { text: C, lineageId: 7 });
    f.handle.db.update(profile).set({ learnRuleMin: 2 }).run();
    rejectAndBack(1, r); // the rule was on: the person disagreed
    const two = [2, 3].map((n) => {
      const id = mk(n);
      return { id, d: rejectedBy(f, id, [{ id: r, text: C }]) };
    });
    f.handle.db.update(learnedPrefs).set({ userOn: false }).where(eq(learnedPrefs.id, r)).run();
    for (const j of two) {
      f.clock.t += 1000;
      f.svc.moveBack(j.id, j.d);
    }
    f.handle.db.update(learnedPrefs).set({ userOn: true }).where(eq(learnedPrefs.id, r)).run();
    expect(lineages()).toEqual({ 7: 1 });
  });

  it('a restated row carries the switch: the old row named the rejection, the active one of its lineage is off', () => {
    const old = seedRule(f, { text: C, lineageId: 7, state: 'replaced' });
    seedRule(f, { text: C, lineageId: 7, userOn: false });
    rejectAndBack(1, old);
    expect(lineages()).toEqual({});
  });
});

describe('which move-backs teach', () => {
  const kinds = (id: number) => f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).all().map((r) => r.kind);
  const reject = (n: number, rid: number) => {
    const id = mk(n);
    const d = rejectedBy(f, id, [{ id: rid, text: C }]);
    f.clock.t += 1000;
    return { id, d };
  };
  const switchOff = (rid: number) => f.handle.db.update(learnedPrefs).set({ userOn: false }).where(eq(learnedPrefs.id, rid)).run();
  const signals = () => f.handle.db.select().from(ratingEvents).all().filter((r) => isSignal(r.kind)).length;

  it('housekeeping (Bring them back, an Undo) writes no signal and counts against no rule, whatever the rule\'s state; its own Undo still works', () => {
    const r = seedRule(f, { text: C, lineageId: 7, block: 'newer' }); // the app turned it off
    const a = reject(1, r);
    f.svc.moveBack(a.id, a.d, undefined, true);
    const on = seedRule(f, { text: 'No agencies.', lineageId: 8 });
    const id = mk(2);
    const d = rejectedBy(f, id, [{ id: on, text: 'No agencies.' }]);
    f.svc.moveBack(id, d, undefined, true);
    expect([signals(), lineages()]).toEqual([0, {}]);
    f.svc.undoMoveBack(a.id);
    expect(f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, a.id)).all().at(-1)!.toStatus).toBe('done');
    expect(kinds(a.id)).not.toContain('returned');
  });

  it.each([['switched off by the person', { userOn: false }], ['turned off by the app', { block: 'conflict' as const }]])('by hand (status move), rule %s: no lesson and nothing against it', (_n, off) => {
    const r = seedRule(f, { text: C, lineageId: 7, ...off });
    const a = reject(1, r);
    f.svc.setStatus(a.id, 'ingested', 'user');
    expect([signals(), lineages()]).toEqual([0, {}]);
  });

  it('by hand with the rule on stays a lesson; switching the rule off and on keeps what was not counted out', () => {
    const r = seedRule(f, { text: C, lineageId: 7 });
    const a = reject(1, r);
    const b = reject(2, r);
    f.svc.setStatus(a.id, 'ingested', 'user');
    switchOff(r);
    f.svc.moveBack(b.id, b.d);
    f.handle.db.update(learnedPrefs).set({ userOn: true }).where(eq(learnedPrefs.id, r)).run();
    expect([signals(), lineages()]).toEqual([1, { 7: 1 }]);
  });
});

describe('moveBacksByLineage', () => {
  /** The statements one call prepares. */
  const statements = () => {
    const spy = vi.spyOn(f.handle.sqlite, 'prepare');
    moveBacksByLineage(f.handle);
    const qs = spy.mock.calls.map(([q]) => String(q));
    spy.mockRestore();
    return { all: qs.length };
  };

  it('reads the dismissal events in one statement, and the same total number of statements, however many move-backs there are', () => {
    const r = seedRule(f, { text: C });
    rejectAndBack(1, r);
    const few = statements();
    for (let n = 2; n <= 6; n++) rejectAndBack(n, r);
    expect(lineages()).toEqual({ [r]: 6 });
    expect(statements()).toEqual(few);
  });

  it('a move-back reads the Done just before it, not an older dismissal of the same job', () => {
    const r = seedRule(f, { text: C });
    const a = mk(1);
    const d1 = rejectedBy(f, a, [{ id: r, text: C }]);
    f.clock.t += 1000;
    f.svc.moveBack(a, d1);
    expect(lineages()).toEqual({ [r]: 1 });
    const t = f.clock.t;
    f.handle.db.insert(statusEvents).values({ jobId: a, fromStatus: 'ingested', toStatus: 'done', outcome: 'Abandoned', at: new Date(t + 1) }).run(); // the user's own Done: no dismissal
    const back = f.handle.db.insert(statusEvents).values({ jobId: a, fromStatus: 'done', toStatus: 'ingested', at: new Date(t + 2) }).returning({ id: statusEvents.id }).get();
    f.handle.db.insert(ratingEvents).values({ jobId: a, kind: 'moved_back', by: 'user', statusEventId: back.id, at: new Date(t + 2) }).run();
    expect(lineages()).toEqual({ [r]: 1 });
  });

  it('only a moved_back row counts, and only after a Done: a pass row, or a dismissal score on a non-Done event, counts for none', () => {
    const r = seedRule(f, { text: C });
    const a = mk(1), b = mk(2);
    const da = rejectedBy(f, a, [{ id: r, text: C }]);
    const t = f.clock.t;
    const back = f.handle.db.insert(statusEvents).values({ jobId: a, fromStatus: 'done', toStatus: 'ingested', at: new Date(t + 1) }).returning({ id: statusEvents.id }).get();
    f.handle.db.insert(ratingEvents).values({ jobId: a, kind: 'pass', by: 'user', statusEventId: back.id, at: new Date(t + 1) }).run(); // not a move-back
    expect(da).toBeLessThan(back.id);
    rejectedBy(f, b, [{ id: r, text: C }]);
    const odd = f.handle.db.insert(statusEvents).values({ jobId: b, fromStatus: 'done', toStatus: 'ingested', dismissScore: 2, at: new Date(t + 2) }).returning({ id: statusEvents.id }).get(); // a score on an event that is no Done
    const back2 = f.handle.db.insert(statusEvents).values({ jobId: b, fromStatus: 'ingested', toStatus: 'applied', at: new Date(t + 3) }).returning({ id: statusEvents.id }).get();
    f.handle.db.insert(ratingEvents).values({ jobId: b, kind: 'moved_back', by: 'user', statusEventId: back2.id, at: new Date(t + 3) }).run();
    expect(odd.id).toBeLessThan(back2.id);
    expect(lineages()).toEqual({});
  });

  it('moveBack and a plain setStatus Done -> To decide of a listed job each add one to the lineage', () => {
    const r = seedRule(f, { text: C });
    const a = mk(1), b = mk(2), c = mk(3);
    const d = rejectedBy(f, a, [{ id: r, text: C }]);
    rejectedBy(f, b, [{ id: r, text: C }]);
    rejectedBy(f, c, [{ id: r, text: C }]); // rejected, never moved back
    f.clock.t += 1000;
    f.svc.moveBack(a, d);
    f.svc.setStatus(b, 'ingested', 'user');
    expect(lineages()).toEqual({ [r]: 2 });
  });

  it('undoMoveBack takes its count back', () => {
    const r = seedRule(f, { text: C });
    const a = mk(1);
    const d = rejectedBy(f, a, [{ id: r, text: C }]);
    f.clock.t += 1000;
    f.svc.moveBack(a, d);
    expect(lineages()).toEqual({ [r]: 1 });
    f.svc.undoMoveBack(a);
    expect(lineages()).toEqual({});
  });

  it('two rules count apart; a restated row (same lineage, new id) carries; A -> B -> C counts both; a rewrite (own lineage) is 0', () => {
    const cs = seedRule(f, { text: C }), java = seedRule(f, { text: 'Post requires Java' });
    rejectAndBack(1, cs);
    expect(lineages()).toEqual({ [cs]: 1 }); // two rules count apart: java stays 0
    const b = seedRule(f, { text: C, lineageId: cs }); // restated: new id, A's lineage
    const c = seedRule(f, { text: C, lineageId: cs }); // A -> B -> C
    rejectAndBack(2, b);
    rejectAndBack(3, c);
    const rewrite = seedRule(f, { text: 'Post requires C# or .NET' }); // own lineage
    expect(lineages()).toEqual({ [cs]: 3 });
    expect(lineages()[rewrite]).toBeUndefined();
    expect(lineages()[java]).toBeUndefined();
  });

  it('a deleted row keeps its count; a relearned row with its own lineage starts at 0', () => {
    const r = seedRule(f, { text: C });
    rejectAndBack(1, r);
    f.handle.db.update(learnedPrefs).set({ state: 'deleted' }).where(eq(learnedPrefs.id, r)).run();
    const relearned = seedRule(f, { text: C });
    expect(lineages()).toEqual({ [r]: 1 });
    expect(lineages()[relearned]).toBeUndefined();
  });

  it('a move-back after a Done that was no dismissal counts for none', () => {
    const r = seedRule(f, { text: C });
    const a = mk(1);
    rejectedBy(f, a, [{ id: r, text: C }]);
    const done = f.handle.db.insert(statusEvents).values({ jobId: a, fromStatus: 'ingested', toStatus: 'done', outcome: 'Abandoned', at: new Date(f.clock.t + 1) }).returning({ id: statusEvents.id }).get();
    const back = f.handle.db.insert(statusEvents).values({ jobId: a, fromStatus: 'done', toStatus: 'ingested', at: new Date(f.clock.t + 2) }).returning({ id: statusEvents.id }).get();
    f.handle.db.insert(ratingEvents).values({ jobId: a, kind: 'moved_back', by: 'user', statusEventId: back.id, at: new Date(f.clock.t + 2) }).run();
    expect(done.id).toBeLessThan(back.id);
    expect(lineages()).toEqual({});
  });

  it('a move-back whose dismissal rule row is missing counts for none', () => {
    const a = mk(1);
    const d = rejectedBy(f, a, [{ id: 999, text: C }]);
    f.clock.t += 1000;
    f.svc.moveBack(a, d);
    expect(lineages()).toEqual({});
  });
});
