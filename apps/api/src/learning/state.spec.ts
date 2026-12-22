import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { effectiveScore } from '@jh/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, type DbHandle } from '../db/db';
import { jobs, learnedPrefs, learnRuns, profile, ratingEvents, runs, statusEvents } from '../db/schema';
import { makeFixture, rejectedBy, seedRule, type Fixture, historyOverall } from '../jobs/test-helpers';
import { backing, commentCursor, commentJobs, lessonCount, newestDoneRun, newestRun, ratingRows, researchOutput, scoreOutput, ruleStates, scorePrefs, useLearned, activeRules, noteScoreInputs, scoreInputsChanged } from './state';

let home: string;
let handle: DbHandle;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-ls-'));
  handle = await openDb(home);
});
afterEach(() => {
  handle.close();
  rmSync(home, { recursive: true, force: true });
});

const db = () => handle.db;
const addJob = (n: number) =>
  db().insert(jobs).values({ url: `https://a.com/j/${n}`, urlKey: `a.com/j/${n}`, status: 'saved', statusChangedAt: new Date(), createdAt: new Date() }).returning().get();
const rate = (jobId: number, value: number | null, kind = 'score') =>
  db().insert(ratingEvents).values({ jobId, kind, by: 'user', criterion: kind === 'score' ? 'overall' : null, value, at: new Date(1000) }).run();
const addPref = (text: string, state = 'active') =>
  db().insert(learnedPrefs).values({ text, origin: 'user', state, createdAt: new Date(), updatedAt: new Date() }).returning().get();
const addLearnRun = (state: string) =>
  db().insert(learnRuns).values({ state, fresh: false, rated: 5, weight: 5, maxEventId: 0, jobIds: [], sentIds: [], startedAt: new Date() }).returning().get();

/** n rated jobs plus the job to score; returns the latter's id. */
function setup(rated: number): number {
  for (let i = 0; i < rated; i++) rate(addJob(i).id, 7);
  return addJob(99).id;
}

describe('scorePrefs', () => {
  it('with 5 rated jobs, the switch on and active preferences: those, in id order, and the newest done learn run', () => {
    const id = setup(5);
    const a = addPref('a');
    addPref('gone', 'deleted');
    addPref('old', 'replaced');
    const b = addPref('b');
    addLearnRun('done');
    const done = addLearnRun('done');
    addLearnRun('failed');
    expect(scorePrefs(handle, id)).toEqual({ prefs: [{ id: a.id, text: 'a' }, { id: b.id, text: 'b' }], rules: [], runId: done.id });
  });

  it('runId is null with no done learn run', () => {
    const id = setup(5);
    addPref('a');
    addLearnRun('running');
    expect(scorePrefs(handle, id)?.runId).toBeNull();
  });

  it('I3: 4 rated jobs is none; a cleared rating and signal-only jobs do not count', () => {
    const id = setup(4);
    addPref('a');
    expect(scorePrefs(handle, id)).toBeNull();
    const cleared = addJob(50).id;
    rate(cleared, 6);
    rate(cleared, null);
    rate(addJob(51).id, null, 'applied');
    expect(scorePrefs(handle, id)).toBeNull();
    rate(addJob(52).id, 3);
    expect(scorePrefs(handle, id)).not.toBeNull();
  });

  it('I12: the switch off is none', () => {
    const id = setup(5);
    addPref('a');
    db().update(profile).set({ useLearned: false }).where(eq(profile.id, 1)).run();
    expect(scorePrefs(handle, id)).toBeNull();
  });

  it("I12: the job's no_adjust is none, for that job only; a missing job is none", () => {
    const id = setup(5);
    addPref('a');
    const other = addJob(98).id;
    db().update(jobs).set({ noAdjust: true }).where(eq(jobs.id, id)).run();
    expect(scorePrefs(handle, id)).toBeNull();
    expect(scorePrefs(handle, other)).not.toBeNull();
    expect(scorePrefs(handle, 12345)).toBeNull();
  });

  it('no active preference is none', () => {
    const id = setup(5);
    addPref('gone', 'deleted');
    expect(scorePrefs(handle, id)).toBeNull();
  });
});

describe('reads', () => {
  it('useLearned: the stored switch either way; with profile row 1 missing, false (nothing learned adjusts a score)', () => {
    expect(useLearned(handle)).toBe(true);
    db().update(profile).set({ useLearned: false }).where(eq(profile.id, 1)).run();
    expect(useLearned(handle)).toBe(false);
    db().delete(profile).where(eq(profile.id, 1)).run();
    expect(useLearned(handle)).toBe(false);
  });
  it('ratingRows: every kind in id order, times in ms, one job when given', () => {
    const [a, b] = [addJob(1).id, addJob(2).id];
    rate(b, 4);
    rate(a, null, 'pass');
    rate(a, 6);
    expect(ratingRows(handle).map((r) => [r.jobId, r.kind, r.value, r.at])).toEqual([[b, 'score', 4, 1000], [a, 'pass', null, 1000], [a, 'score', 6, 1000]]);
    expect(ratingRows(handle, a).map((r) => r.kind)).toEqual(['pass', 'score']);
  });

  it('newestRun is the newest of any state; newestDoneRun the newest done', () => {
    expect(newestRun(handle)).toBeUndefined();
    const done = addLearnRun('done');
    const failed = addLearnRun('failed');
    expect(newestRun(handle)?.id).toBe(failed.id);
    expect(newestDoneRun(handle)?.id).toBe(done.id);
  });
});

describe('researchOutput insight fields (lenient read, I8)', () => {
  const read = (o: unknown) => researchOutput({ outputJson: JSON.stringify(o) });
  it('junk in each insight field reads as null or is cut, and never throws', () => {
    const r = read({ client: { name: 'A', how: 'post' }, facts: [], summaries: [], pay: [{ figure: '$1', low: '9' }, { low: 1 }], payTitle: 7 });
    expect(r).toMatchObject({ summaries: null, payTitle: null });
    expect(r?.pay).toHaveLength(1);
    expect(r?.pay?.[0]).toMatchObject({ figure: '$1', low: null });
    const t = read({ client: { name: 'A', how: 'post' }, facts: [], paySummary: 5, payError: 5 });
    expect(t?.paySummary).toBeNull();
    expect(t?.payError).toBeNull();
  });
  it('a stored non-array pay reads null (not run), an empty array stays []', () => {
    const base = { client: { name: 'A', how: 'post' }, facts: [] };
    for (const pay of ['x', {}, 7]) expect(read({ ...base, pay })?.pay).toBeNull();
    expect(read({ ...base, pay: [] })?.pay).toEqual([]);
  });
  it('a pre-insights record has none of the keys', () => {
    const r = read({ client: { name: 'A', how: 'post' }, facts: [] });
    expect(r).toEqual({ client: { name: 'A', how: 'post' }, facts: [] });
  });
});

describe('scoreOutput breakdown read (I1, I3)', () => {
  const five = { skills: 5, level: 6, location: 7, pay: 4, culture: 3 };
  const read = (breakdown: unknown, id = 'a') =>
    scoreOutput({ outputJson: JSON.stringify({ score: 6, rationale: id, strengths: [], gaps: [], dealbreakersHit: [], breakdown }) });
  it('a stored 5-key row keeps its five numbers, no bonus_equity key, no warning', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const b = read(five, 'five')?.breakdown;
      expect(b).toEqual(five);
      expect(b).not.toHaveProperty('bonus_equity');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
  it('bonus_equity null stays null; a number stays', () => {
    expect(read({ ...five, bonus_equity: null }, 'null')?.breakdown).toEqual({ ...five, bonus_equity: null });
    expect(read({ ...five, bonus_equity: 6 }, 'six')?.breakdown).toEqual({ ...five, bonus_equity: 6 });
  });
  it('a wrong-type bonus_equity reads as absent and the recompute stays finite', () => {
    const o = read({ ...five, bonus_equity: 'x' }, 'x');
    expect(o?.breakdown).toEqual(five);
    expect(o?.breakdown).not.toHaveProperty('bonus_equity');
    expect(Number.isFinite(effectiveScore(o, { bonus_equity: 9 }).score)).toBe(true);
  });
});

describe('scoreOutput bonusEquityFrom read', () => {
  const read = (extra: Record<string, unknown>) =>
    scoreOutput({ outputJson: JSON.stringify({ score: 6, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], ...extra }) });
  it('a wrong-type value reads as null', () => {
    expect(read({ bonusEquityFrom: 42 })?.bonusEquityFrom).toBeNull();
    expect(read({ bonusEquityFrom: { a: 1 } })?.bonusEquityFrom).toBeNull();
  });
  it('a string and an explicit null are kept; absent stays absent', () => {
    expect(read({ bonusEquityFrom: 'RSUs' })?.bonusEquityFrom).toBe('RSUs');
    expect(read({ bonusEquityFrom: null })?.bonusEquityFrom).toBeNull();
    expect(read({})).not.toHaveProperty('bonusEquityFrom');
  });
});

describe('commentJobs', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await makeFixture();
  });
  afterEach(() => f.cleanup());
  const mk = (n: number) => f.svc.create([`https://c.com/j/${n}`], false).created[0].id;
  const cj = () => commentJobs(f.handle);
  const outcomeOf = (id: number, outcome: string) => f.handle.db.update(jobs).set({ outcome: outcome as 'Abandoned' }).where(eq(jobs.id, id)).run();
  const events = (id: number) => f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all();

  it('an Inbox pass with a note and an Applied job moved to Done with a note are comment jobs, newest first', () => {
    const a = mk(1), b = mk(2);
    f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned', note: '  too junior \n' });
    f.svc.setStatus(b, 'applied', 'user');
    f.svc.setStatus(b, 'done', 'user', { outcome: 'Abandoned', note: 'ghosted' });
    expect(cj().map((c) => [c.jobId, c.note])).toEqual([[b, 'ghosted'], [a, 'too junior']]);
    expect(cj()[0].eventId).toBeGreaterThan(cj()[1].eventId);
  });

  it('I19: a legacy pass with no undo_json (pass row only) and an undo_json-only move both count', () => {
    const a = mk(1), b = mk(2);
    const ev = f.handle.db.insert(statusEvents).values({ jobId: a, fromStatus: 'ingested', toStatus: 'done', outcome: 'Abandoned', note: 'too junior', undoJson: null, at: new Date() }).returning().get();
    f.handle.db.insert(ratingEvents).values({ jobId: a, kind: 'pass', by: 'user', statusEventId: ev.id, at: new Date() }).run();
    outcomeOf(a, 'Abandoned');
    f.svc.setStatus(b, 'applied', 'user');
    f.svc.setStatus(b, 'done', 'user', { outcome: 'Abandoned', note: 'ghosted' });
    f.handle.db.delete(ratingEvents).where(eq(ratingEvents.jobId, b)).run(); // b has its undo_json only
    expect(cj().map((c) => c.jobId).sort()).toEqual([a, b].sort());
  });

  it('I8: an auto-dismiss note, a moved copy, a system move with a note, a blank note and a job moved out of Done are not', () => {
    const [auto, copyOf, sys, blank, moved] = [1, 2, 3, 4, 5].map(mk);
    f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    f.scoreDone(auto, 3);
    expect(events(auto).at(-1)!.dismissScore).toBe(3);
    const run = f.handle.db.insert(runs).values({ jobId: copyOf, kind: 'match', state: 'done', createdAt: new Date() }).returning().get();
    f.svc.setStatus(copyOf, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id });
    f.svc.setStatus(sys, 'done', 'system', { outcome: 'Abandoned', note: 'a system note' });
    f.svc.setStatus(blank, 'done', 'user', { outcome: 'Abandoned', note: ' \n\t ' });
    f.svc.setStatus(moved, 'done', 'user', { outcome: 'Abandoned', note: 'meh' });
    expect(cj().map((c) => c.jobId)).toEqual([moved]);
    f.svc.setStatus(moved, 'ingested', 'user');
    expect(cj()).toEqual([]);
  });

  it('each exclusion holds on its own: dismiss score, dup run, a pass row of another author or kind', () => {
    const [d, u, by, kind, ok] = [1, 2, 3, 4, 5].map(mk);
    const run = f.handle.db.insert(runs).values({ jobId: u, kind: 'match', state: 'done', createdAt: new Date() }).returning().get();
    const ev = (jobId: number, o: Partial<typeof statusEvents.$inferInsert> = {}) =>
      f.handle.db.insert(statusEvents).values({ jobId, fromStatus: 'ingested', toStatus: 'done', outcome: 'Abandoned', note: 'n', undoJson: o.undoJson === undefined ? null : o.undoJson, at: new Date(), ...o }).returning().get();
    const pass = (jobId: number, e: { id: number }, o: { kind?: string; by?: string } = {}) =>
      f.handle.db.insert(ratingEvents).values({ jobId, kind: o.kind ?? 'pass', by: o.by ?? 'user', statusEventId: e.id, at: new Date() }).run();
    for (const j of [d, u, by, kind, ok]) outcomeOf(j, 'Abandoned');
    ev(d, { undoJson: '{}', dismissScore: 3 }); // would pass the undo clause; only the dismiss guard excludes it
    ev(u, { undoJson: '{}', dupRun: run.id });
    pass(by, ev(by), { by: 'system' });
    pass(kind, ev(kind), { kind: 'moved_back' });
    pass(ok, ev(ok));
    expect(cj().map((c) => c.jobId)).toEqual([ok]);
  });

  it('only a job whose current outcome is Abandoned counts: Rejected, Accepted, or a non-Done target, each with a note and undo_json, do not', () => {
    const [rej, acc, applied, ok] = [1, 2, 3, 4].map(mk);
    const ev = (jobId: number, o: Partial<typeof statusEvents.$inferInsert> = {}) =>
      f.handle.db.insert(statusEvents).values({ jobId, fromStatus: 'ingested', toStatus: 'done', outcome: 'Abandoned', note: 'n', undoJson: '{}', at: new Date(), ...o }).run();
    ev(rej, { outcome: 'Rejected' }); outcomeOf(rej, 'Rejected');
    ev(acc, { outcome: 'Accepted' }); outcomeOf(acc, 'Accepted');
    ev(applied, { toStatus: 'applied' });
    ev(ok); outcomeOf(ok, 'Abandoned');
    expect(cj().map((c) => c.jobId)).toEqual([ok]);
  });

  it('an outcome edit on a Done job changes whether its comment counts, in both directions, and leaves other jobs alone', () => {
    const [a, b, c] = [1, 2, 3].map(mk);
    f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned', note: 'no ruby' });
    f.svc.setStatus(b, 'done', 'user', { outcome: 'Rejected', note: 'they said no' });
    f.svc.setStatus(c, 'done', 'user', { outcome: 'Abandoned', note: 'too junior' });
    expect(cj().map((x) => x.jobId).sort()).toEqual([a, c].sort());
    f.svc.setStatus(a, 'done', 'user', { outcome: 'Rejected' }); // Abandoned -> Rejected: stops counting
    expect(cj().map((x) => x.jobId)).toEqual([c]);
    f.svc.setStatus(b, 'done', 'user', { outcome: 'Abandoned' }); // Rejected -> Abandoned: its note now counts
    expect(cj().map((x) => x.jobId).sort()).toEqual([b, c].sort());
    expect(lessonCount(f.handle)).toBe(2);
  });

  it('lessonCount: 3 rated plus 2 comment-only jobs is 5; scorePrefs then sends active prefs', () => {
    for (const i of [1, 2, 3]) f.svc.setScores(mk(i), historyOverall(7));
    expect(lessonCount(f.handle)).toBe(3);
    f.svc.setStatus(mk(4), 'done', 'user', { outcome: 'Abandoned', note: 'a' });
    f.svc.setStatus(mk(5), 'done', 'user', { outcome: 'Abandoned', note: 'b' });
    expect(lessonCount(f.handle)).toBe(5);
    f.handle.db.update(profile).set({ useLearned: true }).run();
    f.handle.db.insert(learnedPrefs).values({ text: 'p', origin: 'user', createdAt: new Date(), updatedAt: new Date() }).run();
    expect(scorePrefs(f.handle, mk(6))?.prefs.map((p) => p.text)).toEqual(['p']);
  });

  it('commentCursor: the newest non-null max_status_event_id; a newer row with null (old code) is skipped; none is 0', () => {
    const run = (m: number | null) => f.handle.db.insert(learnRuns).values({ state: 'failed', fresh: false, rated: 5, weight: 5, maxEventId: 0, maxStatusEventId: m, jobIds: [], sentIds: [], startedAt: new Date() }).run();
    expect(commentCursor(f.handle)).toBe(0);
    run(7);
    run(9);
    run(null);
    expect(commentCursor(f.handle)).toBe(9);
  });
});

describe('ruleStates and scorePrefs rules', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await makeFixture();
    f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
  });
  afterEach(() => f.cleanup());
  const mk = (n: number) => f.svc.create([`https://c.com/j/${n}`], false).created[0].id;
  const comment = (n: number) => { const id = mk(n); f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned', note: `c${n}` }); return id; };
  /** 5 rated jobs (the LEARN_MIN gate), then the job to score. */
  const target = () => { for (let i = 100; i < 105; i++) f.svc.setScores(mk(i), historyOverall(7)); return mk(999); };
  const rules = (id: number) => scorePrefs(f.handle, id)?.rules ?? [];
  const set = (v: Partial<typeof profile.$inferInsert>) => f.handle.db.update(profile).set(v).run();

  it('I1: waiting, paused, conflict-blocked, off and the switch off each send no rule; the control sends it', () => {
    const t = target();
    const [c1, c2] = [comment(1), comment(2)];
    const waiting = seedRule(f, { text: 'W', jobs: [c1] });
    expect(rules(t)).toEqual([]);
    f.handle.db.delete(learnedPrefs).where(eq(learnedPrefs.id, waiting)).run();

    const paused = seedRule(f, { text: 'P', jobs: [c1, c2] });
    for (const n of [10, 11]) { const m = mk(n); f.svc.moveBack(m, rejectedBy(f, m, [{ id: paused, text: 'P' }])); }
    expect(ruleStates(f.handle).map((s) => s.state)).toEqual(['paused']);
    expect(rules(t)).toEqual([]);
    f.handle.db.delete(learnedPrefs).where(eq(learnedPrefs.id, paused)).run();

    const blocked = seedRule(f, { text: 'B', jobs: [c1, c2], block: 'conflict' });
    expect(rules(t)).toEqual([]);
    f.handle.db.delete(learnedPrefs).where(eq(learnedPrefs.id, blocked)).run();

    const off = seedRule(f, { text: 'O', jobs: [c1, c2], userOn: false });
    expect(rules(t)).toEqual([]);
    f.handle.db.delete(learnedPrefs).where(eq(learnedPrefs.id, off)).run();

    const ok = seedRule(f, { text: 'OK', jobs: [c1, c2] });
    expect(rules(t)).toEqual([{ id: ok, text: 'OK' }]);
    set({ useLearned: false });
    expect(scorePrefs(f.handle, t)).toBeNull();
  });

  it('I15: a rule whose text equals a dealbreaker chip (any case or spacing) is not sent: the chip covers it; another text still is', () => {
    const t = target();
    const [c1, c2] = [comment(1), comment(2)];
    const same = seedRule(f, { text: 'No  Java roles', jobs: [c1, c2] });
    const other = seedRule(f, { text: 'No Ruby', jobs: [c1, c2] });
    set({ prefsJson: JSON.stringify({ dealbreakers: ['no java ROLES'] }) });
    expect(rules(t)).toEqual([{ id: other, text: 'No Ruby' }]);
    set({ prefsJson: JSON.stringify({ dealbreakers: [] }) });
    expect(rules(t).map((r) => r.id)).toEqual([other, same]); // equal support: newest first
  });

  it('rules list by stored support desc, then newest first (an older, better supported rule precedes a newer, lesser one)', () => {
    const [c1, c2] = [comment(1), comment(2)];
    const [a, b, c] = ['A', 'B', 'C'].map((text) => seedRule(f, { text, jobs: [c1, c2] }));
    for (const [id, support] of [[a, 3], [b, 2], [c, 3]] as const) f.handle.db.update(learnedPrefs).set({ support }).where(eq(learnedPrefs.id, id)).run();
    expect(rules(target()).map((r) => r.id)).toEqual([c, b, a]); // the stored support (3, 2, 3) does not decide: live support is equal, newest first
    expect(activeRules(f.handle).map((r) => r.id)).toEqual([c, a, b]); // the learn and finish readers keep the stored order
  });

  it('rules and the score prompt order by current backing, not the stored support: reopening backing jobs inverts them with no learn run', () => {
    const [j1, j2, j3, j4, j5] = [1, 2, 3, 4, 5].map(mk);
    f.handle.db.update(profile).set({ learnRuleMin: 1 }).run();
    for (const j of [j1, j2, j3, j4, j5]) f.svc.setStatus(j, 'done', 'user', { outcome: 'Abandoned', note: `n${j}` });
    const a = seedRule(f, { text: 'A', jobs: [j1, j2, j3] });
    const b = seedRule(f, { text: 'B', jobs: [j4, j5] });
    for (const [id, support] of [[a, 3], [b, 2]] as const) f.handle.db.update(learnedPrefs).set({ support }).where(eq(learnedPrefs.id, id)).run();
    const t = f.svc.create(['https://c.com/j/99'], false).created[0].id;
    f.svc.setScores(t, historyOverall(7));
    f.handle.db.update(profile).set({ useLearned: true }).run();
    for (const i of [11, 12, 13]) f.svc.setScores(mk(i), historyOverall(7));
    expect(ruleStates(f.handle).map((r) => [r.row.id, r.support])).toEqual([[a, 3], [b, 2]]);
    f.svc.setStatus(j1, 'ingested', 'user');
    f.svc.setStatus(j2, 'ingested', 'user');
    expect(ruleStates(f.handle).map((r) => [r.row.id, r.support])).toEqual([[b, 2], [a, 1]]);
    expect(scorePrefs(f.handle, t)?.rules.map((r) => r.id)).toEqual([b, a]);
  });

  it('I3: a conflict-blocked rule rejects only once the user switched it on', () => {
    const t = target();
    const id = seedRule(f, { text: 'B', jobs: [comment(1), comment(2)], block: 'conflict' });
    expect(rules(t)).toEqual([]);
    f.handle.db.update(learnedPrefs).set({ userOn: true }).where(eq(learnedPrefs.id, id)).run();
    expect(rules(t)).toEqual([{ id, text: 'B' }]);
  });

  it('I7: lowering N makes a waiting rule reject on the next score, no learn run', () => {
    const t = target();
    const id = seedRule(f, { text: 'W', jobs: [comment(1)] });
    expect(rules(t)).toEqual([]);
    set({ learnRuleMin: 1 });
    expect(rules(t)).toEqual([{ id, text: 'W' }]);
  });

  it('support counts a cited job only while it backs: a rated-9 job, a cleared rating and an unknown id do not', () => {
    const hi = mk(1), cleared = mk(2), low = mk(3);
    f.svc.setScores(hi, historyOverall(9));
    f.svc.setScores(cleared, historyOverall(2));
    f.svc.setScores(cleared, historyOverall(null));
    f.svc.setScores(low, historyOverall(3));
    const edge = mk(4);
    f.svc.setScores(edge, historyOverall(5)); // equal to autoDismissBelow: not below
    seedRule(f, { text: 'R', jobs: [hi, cleared, low, edge, 987654] });
    expect(ruleStates(f.handle)[0]).toMatchObject({ support: 1, state: 'waiting' });
    f.svc.setScores(hi, historyOverall(4));
    expect(ruleStates(f.handle)[0]).toMatchObject({ support: 2, state: 'rejecting' });
    expect([...backing(f.handle).keys()].sort()).toEqual([hi, low].sort());
  });

  it('P13: a rule and no prefs: scorePrefs is non-null with prefs []', () => {
    const t = target();
    const id = seedRule(f, { text: 'R', jobs: [comment(1), comment(2)] });
    expect(scorePrefs(f.handle, t)).toMatchObject({ prefs: [], rules: [{ id, text: 'R' }] });
  });
  describe('scoreInputsChanged on a backing change', () => {
    const setup = () => {
      const [j1, j2, j3, j4, j5] = [1, 2, 3, 4, 5].map(mk);
      f.handle.db.update(profile).set({ learnRuleMin: 1 }).run();
      for (const j of [j1, j2, j3, j4, j5]) f.svc.setStatus(j, 'done', 'user', { outcome: 'Abandoned', note: `n${j}` });
      const a = seedRule(f, { text: 'A', jobs: [j1, j2, j3] });
      const b = seedRule(f, { text: 'B', jobs: [j4, j5] });
      for (const [id, support] of [[a, 3], [b, 2]] as const) f.handle.db.update(learnedPrefs).set({ support }).where(eq(learnedPrefs.id, id)).run();
      const t = f.svc.create(['https://c.com/j/99'], false).created[0].id;
      f.svc.setScores(t, historyOverall(7));
      f.handle.db.update(profile).set({ useLearned: true }).run();
      for (const i of [11, 12, 13]) f.svc.setScores(mk(i), historyOverall(7));
      noteScoreInputs(f.handle, 4242, scorePrefs(f.handle, t));
      return { j1, j2, a, b, t };
    };

    it('a change that only reorders the same rules is not a change', () => {
      const { j1, j2, a, b, t } = setup();
      f.svc.setStatus(j1, 'ingested', 'user');
      f.svc.setStatus(j2, 'ingested', 'user');
      expect(scorePrefs(f.handle, t)?.rules.map((r) => r.id)).toEqual([b, a]);
      expect(scoreInputsChanged(f.handle, { id: 4242, jobId: t })).toBe(false);
    });

    it('a rule edited is still a change', () => {
      const { a, t } = setup();
      f.handle.db.update(learnedPrefs).set({ text: 'A edited' }).where(eq(learnedPrefs.id, a)).run();
      expect(scoreInputsChanged(f.handle, { id: 4242, jobId: t })).toBe(true);
    });

    it('a rule removed is still a change', () => {
      const { b, t } = setup();
      f.handle.db.delete(learnedPrefs).where(eq(learnedPrefs.id, b)).run();
      expect(scorePrefs(f.handle, t)?.rules).toHaveLength(1);
      expect(scoreInputsChanged(f.handle, { id: 4242, jobId: t })).toBe(true);
    });
  });
});
