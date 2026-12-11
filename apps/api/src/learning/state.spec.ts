import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { effectiveScore } from '@jh/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, type DbHandle } from '../db/db';
import { jobs, learnedPrefs, learnRuns, profile, ratingEvents } from '../db/schema';
import { newestDoneRun, newestRun, ratingRows, researchOutput, scoreOutput, scorePrefs, useLearned } from './state';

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
    expect(scorePrefs(handle, id)).toEqual({ prefs: [{ id: a.id, text: 'a' }, { id: b.id, text: 'b' }], runId: done.id });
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
