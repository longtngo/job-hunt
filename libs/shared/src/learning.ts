import { BREAKDOWN_KEYS, LEARN_MIN, type Adjustment, type ScoreOutput, type Breakdown, type BreakdownKey, type LearnedOutput, type SignalKind } from './schemas';
import { effectiveScore, SCORE_KEYS, type ScoreKey, type YourScores } from './your-scores';

export { LEARN_MIN };
/** Auto learning runs once this many new lessons have come in since the last run. */
export const LEARN_EVERY = 5;
export const PREFS_MAX = 8;
/** A learned dealbreaker id the score model cites: `d<id>`, no leading zero. */
export const RULE_ID = /^d([1-9]\d*)$/;
/** Active learned dealbreakers at most; separate from PREFS_MAX. */
export const RULES_MAX = 8;
/** Comment lessons one learn run carries; separate from LESSONS_MAX so comments do not crowd out rated lessons. */
export const COMMENTS_MAX = 100;
export const PREF_TEXT_MAX = 200;
/** The one way a rule's or chip's text is compared with another: trimmed, inner whitespace collapsed to one space, lower-cased. */
export const normText = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase();
/** `normText` of the NFC form: a letter typed two ways is one letter. */
export const normNfc = (s: string): string => normText(s).normalize('NFC');
/** A learned rule's hit is also in dealbreakersHit (the score caps on it); the hits left are the user's own chips. */
export const chipHits = (hit: string[] = [], learnedHits: { text: string }[] = []): string[] => hit.filter((t) => !learnedHits.some((h) => h.text === t));
/** Opens the reason of a conflict the learn run claimed but the API could not verify against the user's note or chips. */
export const LEARN_RUN_SAYS = 'The learn run says';
export const LESSONS_MAX = 60;
/** Deleted preferences the learn prompt carries, newest deleted first. */
export const DELETED_MAX = 20;
export const BECAUSE_MAX = 60;
export const LEARN_TIMEOUT_MS = 600_000;
/** What one signal row weighs as a lesson; a rated job weighs 1. */
export const SIGNAL_WEIGHT: Record<SignalKind, number> = { moved_back: 1, applied: 0.5, pass: 0.5, ok: 0.25 };
const SIGNAL_KINDS = Object.keys(SIGNAL_WEIGHT) as SignalKind[];
export const isSignal = (kind: string): kind is SignalKind => (SIGNAL_KINDS as string[]).includes(kind);
const isScoreKey = (k: string | null): k is ScoreKey => (SCORE_KEYS as readonly (string | null)[]).includes(k);
const isBreakdownKey = (k: unknown): k is BreakdownKey => (BREAKDOWN_KEYS as readonly unknown[]).includes(k);

/** One `rating_events` row as the learning rules read it; `at` is ms since epoch. */
export type RatingRow = {
  id: number;
  jobId: number;
  kind: string;
  criterion: string | null;
  value: number | null;
  /** The user's note about the criterion, as stored: null for none. A 'note' row carries one, and so does a 'comment' row: the comment counted before that change
   * (with `value` 0, the words the change replaced). */
  note: string | null;
  aiValue: number | null;
  aiScore: number | null;
  scoreRunId: number | null;
  source: 'back' | 'undo' | 'migration' | null;
  /** The status event a signal row was written with (a pass's own comment); null or absent for none. */
  statusEventId?: number | null;
  at: number;
};

const byId = (rows: RatingRow[]) => [...rows].sort((a, b) => a.id - b.id);

/** The user's current ratings (item 4's rule): 'score' rows in id order, the newest per key wins, a null value clears it. */
export function foldRatings(rows: RatingRow[]): YourScores {
  const mine: YourScores = {};
  for (const r of byId(rows)) {
    if (r.kind !== 'score' || !isScoreKey(r.criterion)) continue;
    if (r.value === null) delete mine[r.criterion];
    else mine[r.criterion] = r.value;
  }
  return mine;
}

/** The user's notes per criterion, the same fold over the 'note' rows: newest per criterion wins, a NULL note clears it.
 * The caller scopes the rows to one job (or groups them by job first), as with `foldRatings`. */
export function foldNotes(rows: RatingRow[]): Partial<Record<BreakdownKey, string>> {
  const notes: Partial<Record<BreakdownKey, string>> = {};
  for (const r of byId(rows)) {
    if (r.kind !== 'note' || !isBreakdownKey(r.criterion)) continue;
    if (r.note === null) delete notes[r.criterion];
    else notes[r.criterion] = r.note;
  }
  return notes;
}

export interface Lesson {
  jobId: number;
  ratings: YourScores;
  signals: Record<SignalKind, number>;
  weight: number;
  rated: boolean;
}

/** Rows grouped by their jobId, each job's rows in the order they came. A caller holding rows for several jobs groups them first:
 * the folds below read one job's rows at a time. */
export function byJob<T extends { jobId: number }>(xs: T[]): Map<number, T[]> {
  const m = new Map<number, T[]>();
  for (const x of xs) {
    const own = m.get(x.jobId);
    if (own) own.push(x);
    else m.set(x.jobId, [x]);
  }
  return m;
}

/** Per job: the current fold of its ratings and a count of its signal rows, weighed (rated 1, then SIGNAL_WEIGHT each). */
export function lessons(rows: RatingRow[]): Map<number, Lesson> {
  const out = new Map<number, Lesson>();
  for (const [jobId, own] of byJob(rows)) {
    const ratings = foldRatings(own);
    const signals = Object.fromEntries(SIGNAL_KINDS.map((k) => [k, own.filter((r) => r.kind === k).length])) as Record<SignalKind, number>;
    const rated = SCORE_KEYS.some((k) => ratings[k] != null);
    const weight = (rated ? 1 : 0) + SIGNAL_KINDS.reduce((s, k) => s + signals[k] * SIGNAL_WEIGHT[k], 0);
    out.set(jobId, { jobId, ratings, signals, weight, rated });
  }
  return out;
}

/** Every job's lesson, the rated ones (LEARN_MIN counts these), the total weight, and `lessons`: rated jobs plus comment-only jobs, each once. */
export function lessonStats(rows: RatingRow[], commentJobIds: number[] = []): { all: Lesson[]; rated: Lesson[]; weight: number; lessons: number } {
  const all = [...lessons(rows).values()];
  const rated = all.filter((l) => l.rated);
  return { all, rated, weight: all.reduce((s, l) => s + l.weight, 0), lessons: new Set([...rated.map((l) => l.jobId), ...commentJobIds]).size };
}

/** Two folds hold the same value (or none) on every key. */
export const sameScores = (a: YourScores, b: YourScores) => SCORE_KEYS.every((k) => (a[k] ?? null) === (b[k] ?? null));

/** Lessons since `cursor` (a rating_events id): +1 per job whose fold changed and is rated now, + each newer signal row's weight.
 * Back then Undo, or a flip-flop back to where it began, nets 0. Each comment past `commentCursor` (a status event id) adds 1, less the weight
 * of its own newer signal row (`statusEventId` = the comment's `eventId`), so a pass with a comment counts 1, not 1.5. A comment written or
 * changed later keeps its old event id: it is new when its `markId` (the rating_events row that write left) is past `cursor`. */
export function newLessons(rows: RatingRow[], cursor: number, comments: { jobId: number; eventId: number; markId?: number }[] = [], commentCursor = 0): number {
  // A data migration's rows count as already seen: what one cleared is not the user rating again.
  const before = lessons(rows.filter((r) => r.id <= cursor || r.source === 'migration'));
  let n = 0;
  for (const [jobId, now] of lessons(rows)) if (now.rated && !sameScores(before.get(jobId)?.ratings ?? {}, now.ratings)) n++;
  const counted = new Set(comments.filter((c) => c.eventId > commentCursor || (c.markId ?? 0) > cursor).map((c) => c.eventId));
  n += counted.size;
  for (const r of rows) {
    if (r.id <= cursor || !isSignal(r.kind)) continue;
    n += SIGNAL_WEIGHT[r.kind];
    if (r.statusEventId != null && counted.has(r.statusEventId)) n -= SIGNAL_WEIGHT[r.kind];
  }
  return n;
}

/** A deliberate rating cell and the AI value it was set against. */
export interface Pair {
  jobId: number;
  key: ScoreKey;
  value: number;
  ai: number;
  rowId: number;
  scoreRunId: number | null;
  at: number;
}

/** Agreement pairs (I6, I11): per job, each key set in the full fold whose value the fold over rows with no `source` also holds,
 * paired with the newest no-source row of that key holding it (`ai_value`, or `ai_score` for the overall and when it is null). A cell
 * is dropped when its score run had learned from this job: `learnedRunOf(scoreRunId)` is a learn run whose `sentBy` holds the job. */
export function pairs(
  rows: RatingRow[],
  learnedRunOf: (scoreRunId: number) => number | null,
  sentBy: (runId: number) => Pick<Set<number>, 'has'>,
): Pair[] {
  const out: Pair[] = [];
  for (const [jobId, own] of [...byJob(rows)].sort((a, b) => a[0] - b[0])) {
    const full = foldRatings(own);
    const deliberate = byId(own.filter((r) => r.source === null)).reverse();
    for (const key of SCORE_KEYS) {
      const value = full[key];
      // The no-source fold holds `value` exactly when the newest no-source row of this key does.
      const r = deliberate.find((x) => x.kind === 'score' && x.criterion === key);
      if (value == null || !r || r.value !== value) continue;
      const ai = key === 'overall' ? r.aiScore : (r.aiValue ?? r.aiScore);
      if (ai == null) continue;
      const learnRun = r.scoreRunId == null ? null : learnedRunOf(r.scoreRunId);
      if (learnRun != null && sentBy(learnRun).has(jobId)) continue;
      out.push({ jobId, key, value, ai, rowId: r.id, scoreRunId: r.scoreRunId, at: r.at });
    }
  }
  return out;
}

type Share = { within: number; of: number };
export interface Agreement {
  counted: number;
  last: Share;
  all: Share;
  /** 7 weekly shares within 1 point, oldest first; null for a week with no rated job. */
  trend: (number | null)[];
  dropped: { within: number; of: number; wasWithin: number; wasOf: number } | null;
}

const WEEK = 7 * 86_400_000;
const share = (js: { within: boolean }[]): Share => ({ within: js.filter((j) => j.within).length, of: js.length });

/** How often the AI lands within 1 point of the user, per counted job (one with a pair), compared in integer tenths. A job counts as within when
 * the MEAN gap over the scores the user rated on it (criteria and overall, whichever they set) is at most 1 point; not the overall alone,
 * which most jobs have no rating for (ruling m3, 2026-11-28-live-walk/scoring). */
export function agreement(ps: Pair[], now: number): Agreement {
  const jobs = [...byJob(ps).values()]
    .map((own) => ({
      within: own.reduce((s, p) => s + Math.abs(p.value * 10 - Math.round(p.ai * 10)), 0) <= 10 * own.length,
      at: Math.max(...own.map((p) => p.at)),
    }))
    .sort((a, b) => b.at - a.at);
  const last = jobs.slice(0, 10);
  const prev = jobs.slice(10, 20);
  const trend = Array.from({ length: 7 }, (_, i) => {
    // Week i is [now − (7 − i)·7d, now − (6 − i)·7d); the last week also takes a rating stamped at `now`.
    const week = jobs.filter((j) => j.at >= now - (7 - i) * WEEK && (j.at < now - (6 - i) * WEEK || (i === 6 && j.at === now)));
    return week.length ? share(week).within / week.length : null;
  });
  const l = share(last);
  const p = share(prev);
  // 15 counted means the window before the last 10 holds at least 5 jobs, so that rule needs no check of its own.
  const dropped =
    jobs.length >= 15 && 5 * (p.within * l.of - l.within * p.of) >= p.of * l.of ? { within: l.within, of: l.of, wasWithin: p.within, wasOf: p.of } : null;
  return { counted: jobs.length, last: l, all: share(jobs), trend, dropped };
}

/** To 0.1 steps; + 0 turns -0 into 0. */
export const round1 = (x: number) => Math.round(x * 10) / 10 + 0;
const clamp = (x: number, lo = 0, hi = 10) => Math.min(hi, Math.max(lo, x));

/** Where the user differs from the AI: per criterion, the mean of (value − ai) over the pairs, 0.1 steps; 0 with none. */
export function differ(ps: Pair[]): { criterion: BreakdownKey; delta: number }[] {
  return BREAKDOWN_KEYS.map((criterion) => {
    const own = ps.filter((p) => p.key === criterion);
    return { criterion, delta: own.length ? round1(own.reduce((s, p) => s + p.value - p.ai, 0) / own.length) : 0 };
  });
}


/** A reason of at most BECAUSE_MAX characters: a longer one is cut at the last word that fits, then an ellipsis (a cut mid-word read as a typo). */
export function cutReason(s: string): string {
  const cs = Array.from(s.trim());
  if (cs.length <= BECAUSE_MAX) return cs.join('');
  const head = cs.slice(0, BECAUSE_MAX - 1);
  // Cut at the last space when the word the limit fell in is not the only one; a single long word is cut where it stands.
  const at = cs[BECAUSE_MAX - 1] === ' ' ? BECAUSE_MAX - 1 : head.lastIndexOf(' ');
  const kept = (at > 0 ? head.slice(0, at) : head).join('').replace(/[\s,;:.\-–—]+$/, '');
  return `${kept}…`;
}

/** A preference id as prompts give it: `p<id>`. */
export const PREF_ID = /^p([1-9]\d*)$/;

/** The model's adjustments, checked against the preference ids sent (I15): an item needs a `p<id>` that was sent, a criterion, a finite
 * delta, a string reason and a number in the breakdown for its criterion; the first per (preference, criterion) wins; reasons are cut to BECAUSE_MAX characters; none without a breakdown. */
export function normalizeAdjustments(raw: unknown[], sent: number[], breakdown: Breakdown | undefined): Adjustment[] {
  if (!breakdown) return [];
  const out: Adjustment[] = [];
  for (const a of raw) {
    if (!a || typeof a !== 'object') continue;
    const { criterion, delta, preferenceId, because } = a as Record<string, unknown>;
    const m = typeof preferenceId === 'string' ? PREF_ID.exec(preferenceId) : null;
    const id = m ? Number(m[1]) : NaN;
    // Number.isFinite is false for anything but a finite number.
    if (!sent.includes(id) || !isBreakdownKey(criterion) || !Number.isFinite(delta) || typeof because !== 'string') continue;
    if (typeof breakdown[criterion] !== 'number') continue; // no AI value (null or absent) to adjust: nets and capLearned read it as a number
    if (out.some((o) => o.preferenceId === id && o.criterion === criterion)) continue;
    out.push({ criterion, delta: delta as number, preferenceId: id, because: cutReason(because) });
  }
  return out;
}

/** What the lessons show per criterion and direction: the mean gap (user's rating minus the AI's value before learning, 0.1 steps) over the
 * rated cells with a gap of 1 or more that way, the same cells that count as evidence for a preference. Absent where no cell shows it. */
export type Bias = Partial<Record<BreakdownKey, { lower?: number; higher?: number }>>;

/** Keeps the adjustments of preferences the ratings taught (`taught`) within what the lessons show (`bias`). A criterion's adjustments in one direction sum to at most
 * that direction's bias: one in a direction the lessons do not show is dropped, and the one that crosses the cap is cut to what is left. The model sizes an adjustment from a preference's wording ("a much stronger penalty"), which lessons
 * averaging -2 do not back (live walk R2: -3, -3, -2 against a -2 bias). */
function capAdjustments(adjs: Adjustment[], bias: Bias, taught: (preferenceId: number) => boolean): Adjustment[] {
  const used: Record<string, number> = {};
  const out: Adjustment[] = [];
  for (const a of adjs) {
    if (!taught(a.preferenceId)) { out.push(a); continue; } // the candidate's own written preference is their instruction, not a lesson
    const side = a.delta < 0 ? 'lower' : 'higher';
    const room = Math.abs(bias[a.criterion]?.[side] ?? 0) - Math.abs(used[`${a.criterion}.${side}`] ?? 0);
    if (room <= 0) continue;
    const delta = round1(Math.sign(a.delta) * Math.min(Math.abs(a.delta), room));
    if (delta === 0) continue;
    used[`${a.criterion}.${side}`] = (used[`${a.criterion}.${side}`] ?? 0) + delta;
    out.push(delta === a.delta ? a : { ...a, delta });
  }
  return out;
}

const sumOf = (adjs: Adjustment[], k: BreakdownKey) => adjs.filter((a) => a.criterion === k).reduce((s, a) => s + a.delta, 0);

/** `capAdjustments` applied to a scored job: the adjustments are cut, and what the model already took off (or put on) beyond the cut is put
 * back into the breakdown and, a fifth of it per criterion, the score, so the stored values stay "before + net" (the line under the score reads
 * them that way). A dealbreaker hit keeps the score at 2 or less. */
export function capLearned(scored: ScoreOutput, adjs: Adjustment[], bias: Bias, taught: (preferenceId: number) => boolean): { scored: ScoreOutput; adjustments: Adjustment[] } {
  const kept = capAdjustments(adjs, bias, taught);
  const bd = scored.breakdown;
  if (!bd) return { scored, adjustments: kept };
  const was = nets(adjs, bd);
  // The stored value is before + net: the value before the model's own adjustments, plus what is kept, kept in 0-10.
  const breakdown = { ...bd };
  let back = 0;
  for (const k of BREAKDOWN_KEYS) {
    if (sumOf(kept, k) === sumOf(adjs, k) && kept.filter((x) => x.criterion === k).length === adjs.filter((x) => x.criterion === k).length) continue; // nothing cut here
    const v = bd[k];
    if (typeof v !== 'number') continue; // no AI value: nothing to put back
    const before = v - (was[k] ?? 0);
    const value = clamp(round1(before + sumOf(kept, k)));
    if (value === v) continue;
    breakdown[k] = value;
    back += value - v;
  }
  // A dealbreaker hit holds the score at 2 or less. A score at the cap was clamped from higher, so a cut cannot be read off it: it stays;
  // one under the cap is the score itself and moves with the cut.
  const moved = clamp(round1(scored.score + back / 5));
  const score = scored.dealbreakersHit.length ? (scored.score >= 2 ? scored.score : Math.min(moved, 2)) : moved;
  return { scored: { ...scored, breakdown, score }, adjustments: kept };
}

// /5, not BREAKDOWN_KEYS.length: stored learned lines were read this way; see the bonus_equity design section 12.
/** The overall before learned adjustments: `score` with a fifth of the nets' sum taken back, kept in 0-10 (not rounded). */
export const scoreBefore = (score: number, n: Partial<Record<BreakdownKey, number>>) => clamp(score - BREAKDOWN_KEYS.reduce((s, k) => s + (n[k] ?? 0), 0) / 5);

/** The net adjustment per criterion: the sum of its deltas, clamped so the stored value minus the net stays in 0-10 (order-free). */
export function nets(adjs: Adjustment[], breakdown: Breakdown): Partial<Record<BreakdownKey, number>> {
  const out: Partial<Record<BreakdownKey, number>> = {};
  for (const a of adjs) out[a.criterion] = (out[a.criterion] ?? 0) + a.delta;
  // round1 first: +0.1 +0.2 −0.3 sums to 5.55e-17 (2.78e-17 reversed), which must read as 0 in either order.
  for (const k of Object.keys(out) as BreakdownKey[]) {
    const v = breakdown[k];
    if (typeof v !== 'number') delete out[k]; // no AI value (null or absent)
    else out[k] = clamp(round1(out[k] as number), v - 10, v);
  }
  return out;
}

type LineInput = {
  noAdjust: boolean;
  /** A score run of the job is queued or running. */
  scoreLive: boolean;
  /** The newest done score run's output. */
  newest: { score: number; breakdown?: Breakdown; dealbreakersHit: string[]; learned?: LearnedOutput } | null;
  /** The score run just before the newest (with output): only its adjustments can say a deleted preference no longer applies, so the
   * note shows on the first re-score after them, not on every later one. */
  previous: { breakdown?: Breakdown; learned?: LearnedOutput } | null;
  /** Ids of deleted preferences. */
  deleted: Set<number>;
  rated: number;
  use: boolean;
  /** Active preferences. */
  active: number;
  dropped: Agreement['dropped'];
  /** The person's own scores and weights: the line's numbers are worked out as the score tile's is. */
  mine: YourScores;
  weights: Record<BreakdownKey, number>;
  /** The job's score counts the skill match, not the AI's Skills number: see `overall`. */
  byMatch?: boolean;
};

export type LearnedLine =
  | { kind: 'noAdjust'; state: 'done' | 'live' | 'rescore' }
  | {
      kind: 'adjusted';
      items: { criterion: BreakdownKey; net: number; because: string }[];
      before: number | null;
      after: number;
      deletedShaped: boolean;
      dropped: Agreement['dropped'];
    }
  | { kind: 'deletedOnly' }
  | { kind: 'nothing' | 'off' | 'noPrefs' | 'scoredBefore'; deletedGone: BreakdownKey | null }
  | { kind: 'below'; rated: number; deletedGone: BreakdownKey | null };

const moved = (n: Partial<Record<BreakdownKey, number>>) => BREAKDOWN_KEYS.filter((k) => (n[k] ?? 0) !== 0);

/** The criterion of the first adjustment from a now-deleted preference that moved a net in the previous run: one that netted 0 there,
 * or clamped to nothing, changed nothing to drop (as deletedShaped). */
function goneCriterion(i: LineInput, counts: (k: BreakdownKey) => boolean): BreakdownKey | null {
  const prev = i.previous;
  const adjs = prev?.learned?.adjustments ?? [];
  if (!prev?.breakdown) return null;
  const gone = (a: Adjustment) => i.deleted.has(a.preferenceId); // read only when there is an adjustment to check (P1)
  const all = nets(adjs, prev.breakdown);
  const live = nets(adjs.filter((a) => !gone(a)), prev.breakdown);
  return adjs.find((a) => counts(a.criterion) && gone(a) && (all[a.criterion] ?? 0) !== (live[a.criterion] ?? 0))?.criterion ?? null;
}

/** The line under a job's score saying whether and how learned preferences moved it (design section 4, first matching case wins);
 * null for no line. */
export function learnedLine(i: LineInput): LearnedLine | null {
  // With the match used the AI's Skills number is not in the score, so nothing here speaks of it.
  const counts = (k: BreakdownKey) => !(i.byMatch && k === 'skills');
  const learned = i.newest?.learned;
  const sent = learned?.sent.length ?? 0;
  // (1) Don't adjust this job.
  if (i.noAdjust) return { kind: 'noAdjust', state: i.newest && sent === 0 ? 'done' : i.scoreLive ? 'live' : 'rescore' };
  // (2) The run's adjustments moved something.
  const bd = i.newest?.breakdown;
  if (i.newest && learned && bd) {
    const all = nets(learned.adjustments, bd);
    if (moved(all).length) {
      if (!moved(all).some(counts)) return null;
      const kept = learned.adjustments.filter((a) => !i.deleted.has(a.preferenceId));
      const live = nets(kept, bd);
      const items = moved(live).filter(counts).map((criterion) => ({
        criterion,
        net: live[criterion] as number,
        because: kept.filter((a) => a.criterion === criterion).map((a) => a.because).join('; '),
      }));
      if (!items.length) return { kind: 'deletedOnly' };
      const newest = i.newest;
      const tile = (breakdown: Breakdown) => effectiveScore({ ...newest, breakdown }, i.mine, i.weights).score!; // a breakdown always scores
      const without = { ...bd };
      for (const k of moved(all)) without[k] = bd[k]! - all[k]!; // nets() lists only criteria with a number
      const after = tile(bd), before = tile(without);
      return {
        kind: 'adjusted',
        items,
        // No totals where the tile would not have moved (the dealbreaker cap, your own scores, a weight of 0): the line names what changed.
        before: i.byMatch || before === after ? null : before,
        after,
        // Shaped only when the deleted ones change a net here; one that nets to 0 for this job has no effect to drop.
        deletedShaped: BREAKDOWN_KEYS.filter(counts).some((k) => (all[k] ?? 0) !== (live[k] ?? 0)),
        dropped: i.dropped,
      };
    }
  }
  const deletedGone = goneCriterion(i, counts);
  // (3) Preferences were sent and changed nothing.
  if (sent) return { kind: 'nothing', deletedGone };
  // (4) None were sent.
  if (i.rated < LEARN_MIN) return { kind: 'below', rated: i.rated, deletedGone };
  if (!i.use) return { kind: 'off', deletedGone };
  if (!i.active) return { kind: 'noPrefs', deletedGone };
  return { kind: 'scoredBefore', deletedGone };
}
