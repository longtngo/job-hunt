import { BREAKDOWN_KEYS, LEARN_MIN, LearnedOutput, lessonStats, nets, pairs, round1, scoreBefore, type Bias, type RatingRow, type ScoreOutput } from '@jh/shared';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { jobs, learnedPrefs, learnRuns, profile, ratingEvents, runs } from '../db/schema';

type LearnedPrefRow = typeof learnedPrefs.$inferSelect;
export type LearnRunRow = typeof learnRuns.$inferSelect;
const CHUNK = 5000; // SQLite's bound-parameter limit

/** A run's stored output; null when it has none or it is not JSON (a malformed row never breaks a reader). Here, not in jobs.service,
 * so the learning state jobs.service reads imports nothing back from it. */
export const out = <T>(r?: Pick<typeof runs.$inferSelect, 'outputJson'> | null): T | null => {
  try {
    return r?.outputJson ? (JSON.parse(r.outputJson) as T) : null;
  } catch {
    return null;
  }
};

/** Rating events as the learning rules read them, in id order; one job's when `jobId` is given. */
export const ratingRows = (handle: DbHandle, jobId?: number): RatingRow[] =>
  handle.db.select().from(ratingEvents).where(jobId === undefined ? undefined : eq(ratingEvents.jobId, jobId)).orderBy(asc(ratingEvents.id)).all()
    .map((r) => ({ ...r, at: r.at.getTime() }));

export const activePrefs = (handle: DbHandle): LearnedPrefRow[] =>
  handle.db.select().from(learnedPrefs).where(eq(learnedPrefs.state, 'active')).orderBy(asc(learnedPrefs.id)).all();

export const newestDoneRun = (handle: DbHandle): LearnRunRow | undefined =>
  handle.db.select().from(learnRuns).where(eq(learnRuns.state, 'done')).orderBy(desc(learnRuns.id)).get();

export const newestRun = (handle: DbHandle): LearnRunRow | undefined => handle.db.select().from(learnRuns).orderBy(desc(learnRuns.id)).get();

// Row 1 always exists (db.ts); were it missing, nothing learned would adjust a score.
export const useLearned = (handle: DbHandle): boolean => handle.db.select().from(profile).where(eq(profile.id, 1)).get()?.useLearned === true;

/** What a score prompt of `jobId` gets (I3, I12): the active preferences and the newest done learn run, or null when the switch is off,
 * the job is not to be adjusted (or is gone), fewer than LEARN_MIN jobs are rated, or no preference is active. Synchronous, so the
 * caller reads one consistent state when it builds the prompt (I15). */
export function scorePrefs(handle: DbHandle, jobId: number): { prefs: { id: number; text: string }[]; runId: number | null } | null {
  if (!useLearned(handle)) return null;
  const job = handle.db.select({ noAdjust: jobs.noAdjust }).from(jobs).where(eq(jobs.id, jobId)).get();
  if (job?.noAdjust !== false) return null;
  if (lessonStats(ratingRows(handle)).rated.length < LEARN_MIN) return null;
  const prefs = activePrefs(handle).map(({ id, text }) => ({ id, text }));
  return prefs.length ? { prefs, runId: newestDoneRun(handle)?.id ?? null } : null;
}

// What each running score read of the learned inputs (scorePrefs) when it started, by run id, per database. In memory: a run left
// running by a restart is claimed again, and its handler notes them again.
const noted = new WeakMap<DbHandle, Map<number, string>>();
const inputsKey = (l: ReturnType<typeof scorePrefs>) => JSON.stringify(l);
export const noteScoreInputs = (handle: DbHandle, runId: number, l: ReturnType<typeof scorePrefs>) => {
  if (!noted.has(handle)) noted.set(handle, new Map());
  noted.get(handle)?.set(runId, inputsKey(l));
};
export const forgetScoreInputs = (handle: DbHandle, runId: number) => { noted.get(handle)?.delete(runId); };
/** The learned inputs a running score noted differ from what a score started now would read (a preference added, edited or deleted, a
 * learn run, Use these when scoring). A run not noted yet reads them as they are now: not changed. */
export const scoreInputsChanged = (handle: DbHandle, run: { id: number; jobId: number }): boolean => {
  const was = noted.get(handle)?.get(run.id);
  return was !== undefined && was !== inputsKey(scorePrefs(handle, run.jobId));
};

/** A score output's `learned`, the only way stored `learned` is read: one that is not a LearnedOutput (missing `sent` or `adjustments`)
 * reads as absent, so one malformed row never breaks a reader. */
export const learnedOf = (o: ScoreOutput | null): LearnedOutput | undefined => {
  const r = LearnedOutput.safeParse(o?.learned);
  return r.success ? r.data : undefined;
};

/** A job rated on the overall alone counts toward the criteria only when its score run moved nothing and hit no dealbreaker: else the
 * pre-adjustment overall is a derived number (design P1). The one rule the learner (distill) and the bias (learnedBias) share. */
export const overallCounts = (o: ScoreOutput | null, netsOf: (o: ScoreOutput | null) => Record<string, number>): boolean =>
  !!o && Object.values(netsOf(o)).every((x) => x === 0) && o.dealbreakersHit.length === 0;

/** Every rated cell with the AI value it was rated against BEFORE any learned adjustment, and the user's gap from it. The same rows
 * agreement pairs each cell with, without agreement's learned-from-this-job drop: the learn prompt wants every rated cell. */
export function gapCells(handle: DbHandle, rows: RatingRow[]) {
  const ps = pairs(rows, () => null, () => new Set());
  const byId = new Map(rows.map((r) => [r.id, r]));
  // Every score run the cells were set against, in one statement per CHUNK ids rather than one per rated job: a score reads this each time.
  const outputs = new Map<number, ScoreOutput | null>();
  const ids = [...new Set(ps.flatMap((p) => (p.scoreRunId === null ? [] : [p.scoreRunId])))];
  for (let i = 0; i < ids.length; i += CHUNK) {
    for (const r of handle.db.select({ id: runs.id, outputJson: runs.outputJson }).from(runs).where(inArray(runs.id, ids.slice(i, i + CHUNK))).all()) outputs.set(r.id, out<ScoreOutput>(r));
  }
  const scoreOf = (id: number | null) => (id === null ? null : (outputs.get(id) ?? null));
  const netsOf = (o: ScoreOutput | null) => {
    const l = learnedOf(o);
    return l && o?.breakdown ? nets(l.adjustments, o.breakdown) : {};
  };
  const cells = ps.map((p) => {
    const row = byId.get(p.rowId)!;
    const n = netsOf(scoreOf(p.scoreRunId));
    const before = p.key === 'overall' ? scoreBefore(row.aiScore!, n) : row.aiValue !== null ? row.aiValue - (n[p.key] ?? 0) : row.aiScore!;
    return { p, before, gap: p.value - before };
  });
  return { cells, scoreOf, netsOf };
}

/** What the lessons show per criterion and direction (see Bias): a rated cell counts the way learning counts evidence, at a gap of 1 or
 * more in integer tenths. A learned adjustment may not exceed this (capLearned). */
export function learnedBias(handle: DbHandle): Bias {
  const { cells, scoreOf, netsOf } = gapCells(handle, ratingRows(handle));
  const mean = (gs: number[]) => round1(gs.reduce((s, g) => s + g, 0) / gs.length);
  const out: Bias = {};
  // A job rated on the overall alone speaks for every criterion, as learning counts its evidence (`counts`), on the same terms.
  const first = new Map<number, (typeof cells)[number]>();
  const other = new Set<number>(); // jobs with a cell on a criterion
  for (const c of cells) {
    if (!first.has(c.p.jobId)) first.set(c.p.jobId, c);
    if (c.p.key !== 'overall') other.add(c.p.jobId);
  }
  const overallOnly = new Set([...first].filter(([j, c]) => !other.has(j) && overallCounts(scoreOf(c.p.scoreRunId), netsOf)).map(([j]) => j));
  for (const k of BREAKDOWN_KEYS) {
    const gaps = cells.filter((c) => c.p.key === k || (c.p.key === 'overall' && overallOnly.has(c.p.jobId))).map((c) => c.gap);
    const lower = gaps.filter((g) => Math.round(g * 10) <= -10);
    const higher = gaps.filter((g) => Math.round(g * 10) >= 10);
    if (lower.length || higher.length) out[k] = { ...(lower.length > 0 && { lower: mean(lower) }), ...(higher.length > 0 && { higher: mean(higher) }) };
  }
  return out;
}

/** Agreement pairs over the stored rows (I11): a cell is dropped when its score run had learned from its job. The score runs the cells
 * were set against are read in one statement per CHUNK ids (SQLite's bound-parameter limit), each learned-from set built once. */
export function storedPairs(handle: DbHandle, rows: RatingRow[]) {
  const done = handle.db.select({ id: learnRuns.id, jobIds: learnRuns.jobIds }).from(learnRuns).where(eq(learnRuns.state, 'done')).all();
  // Only a hand-set score cell is ever paired (pairs reads no-source 'score' rows).
  const ids = [...new Set(rows.flatMap((r) => (r.kind === 'score' && r.source === null && r.scoreRunId !== null ? [r.scoreRunId] : [])))];
  const learnedRun = new Map<number, number | null>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const got = handle.db.select({ id: runs.id, outputJson: runs.outputJson }).from(runs).where(inArray(runs.id, ids.slice(i, i + CHUNK))).all();
    for (const r of got) learnedRun.set(r.id, learnedOf(out<ScoreOutput>(r))?.runId ?? null);
  }
  // One pass in id order: the first done run that sent each job. A run up to `runId` sent it exactly when that first one is <= runId.
  const firstSent = new Map<number, number>();
  for (const r of [...done].sort((a, b) => a.id - b.id)) for (const j of r.jobIds) if (!firstSent.has(j)) firstSent.set(j, r.id);
  const sentBy = (runId: number) => ({ has: (jobId: number) => (firstSent.get(jobId) ?? Infinity) <= runId });
  return pairs(rows, (scoreRunId) => learnedRun.get(scoreRunId) ?? null, sentBy);
}
