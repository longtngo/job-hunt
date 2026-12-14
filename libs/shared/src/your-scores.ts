import { z } from 'zod';
import { copy } from './copy';
import { BREAKDOWN_KEYS, type BreakdownKey, type ScoreOutput } from './schemas';

export const SCORE_KEYS = [...BREAKDOWN_KEYS, 'overall'] as const;
export type ScoreKey = (typeof SCORE_KEYS)[number];
export type YourScores = Partial<Record<ScoreKey, number>>;

const Rating = z.int().min(0).max(10).nullable().optional();
export const YourScoresPatch = z
  .strictObject({
    skills: Rating,
    level: Rating,
    location: Rating,
    pay: Rating,
    bonus_equity: Rating,
    culture: Rating,
    overall: Rating,
    // A note per criterion: a key of the patch but never a ScoreKey, so the write path pulls it out before its
    // criterion loop. The record is enum-bounded, so an unknown key is refused and one request writes at most six
    // note rows; the record itself must stay `.optional()` — transcribed as "all keys optional" the record becomes
    // required and every rating save the web sends today is refused.
    note: z.partialRecord(z.enum(BREAKDOWN_KEYS), z.string().nullable()).optional(),
  })
  // At least one score key OR at least one note entry. `note` is not a score key, so it does not count here: `{}` and
  // `{ note: {} }` are both refused.
  .refine((p) => SCORE_KEYS.some((k) => k in p) || Object.keys(p.note ?? {}).length > 0, 'Give at least one score');
export type YourScoresPatch = z.infer<typeof YourScoresPatch>;
/** Whether the user has rated anything, a criterion or the overall. */
export const hasRatings = (y: YourScores) => SCORE_KEYS.some((k) => y[k] != null);

/** Every criterion's weight when nothing is stored — the one place the default lives. */
export const DEFAULT_WEIGHTS: Record<BreakdownKey, number> = {
  skills: 1,
  level: 1,
  location: 1,
  pay: 1,
  bonus_equity: 1,
  culture: 1,
};

/** The stored weights as a complete record. A NULL or absent column is "no weights", not corruption:
 * every install is in this state until the weights card saves. A present key that fails the range is
 * rejected and reset to the default, the others are kept; fellBack names that rejection, not the fallback. */
export function scoreWeightsFromProfile(raw: string | null): {
  weights: Record<BreakdownKey, number>;
  fellBack: boolean;
} {
  if (raw == null) return { weights: { ...DEFAULT_WEIGHTS }, fellBack: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { weights: { ...DEFAULT_WEIGHTS }, fellBack: true };
  }
  // All three clauses are load-bearing: JSON.parse('null') is null, and an array is an object.
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    return { weights: { ...DEFAULT_WEIGHTS }, fellBack: true };
  const obj = parsed as Record<string, unknown>;
  const weights = { ...DEFAULT_WEIGHTS };
  let fellBack = false;
  for (const k of BREAKDOWN_KEYS) {
    const v = obj[k];
    if (v === undefined) continue; // a missing key is legitimate growth, never corruption
    // typeof rejects the wrong types JSON can carry (and narrows for tsc); the range rejects the
    // Infinity JSON.parse emits for 1e400 — NaN cannot be parsed, and fails >= 0 anyway.
    if (typeof v === 'number' && v >= 0 && v <= 5) weights[k] = v;
    else fellBack = true;
  }
  return { weights, fellBack };
}

type Working =
  | { kind: 'none' }
  | { kind: 'ai' }
  | { kind: 'overall' }
  | {
      kind: 'weighted';
      /** Whether an AI score existed at all. */
      hasAi: boolean;
      /** Whether a criterion that has a value carries a non-default weight above 0 — the weights that
       * actually contribute to the mean. A 0 weight and an absent criterion's weight do not count. */
      nonDefault: boolean;
      /** Whether the weighted path was taken (the present weights sum above 0). */
      taken: boolean;
      /** How many of the user's rated criteria actually move the mean: all of them on the plain-mean path
       * (the present weights sum to 0), else the rated ones whose weight is above 0. */
      ratedMoved: number;
      /** The uncapped mean, before the dealbreaker cap. */
      raw: number;
    };

const round1 = (x: number) => Math.round(x * 10) / 10;

/** The score a job shows: the user's overall when set, else the weighted average of the criteria that
 * have a value (the user's rating, else the AI's breakdown number), capped at 2 on a dealbreaker hit. */
export function effectiveScore(
  ai: Pick<ScoreOutput, 'score' | 'breakdown' | 'dealbreakersHit'> | null,
  mine: YourScores,
  weights: Record<BreakdownKey, number> = DEFAULT_WEIGHTS,
): { score: number | null; yours: boolean; rated: number; working: Working } {
  const rated = BREAKDOWN_KEYS.filter((k) => mine[k] != null).length;
  if (mine.overall != null)
    return { score: mine.overall, yours: true, rated, working: { kind: 'overall' } };
  // The criteria that have a value: the user's rating where set, else the AI's breakdown number.
  const items = BREAKDOWN_KEYS.flatMap((k) => {
    const value = mine[k] ?? ai?.breakdown?.[k];
    return typeof value === 'number' ? [{ k, value, weight: weights[k] }] : [];
  });
  if (items.length === 0)
    return { score: ai?.score ?? null, yours: false, rated, working: { kind: ai ? 'ai' : 'none' } };
  // The divisor is the weights of the criteria that HAVE a value, never all six; a 0 sum takes the
  // plain mean, so all-zero weights can never produce NaN.
  const wsum = items.reduce((s, i) => s + i.weight, 0);
  const raw = round1(
    wsum > 0
      ? items.reduce((s, i) => s + i.value * i.weight, 0) / wsum
      : items.reduce((s, i) => s + i.value, 0) / items.length,
  );
  // ponytail: defensive read - a score output without the field reads as no hits (probe fixtures
  // omit it; the Pick type says it exists). Upgrade: drop the ?? once every caller is type-checked.
  // The run-time cap in ai/tasks.ts stays as the belt.
  const hit = (ai?.dealbreakersHit ?? []).length > 0;
  return {
    score: hit ? Math.min(raw, 2) : raw,
    yours: rated === BREAKDOWN_KEYS.length,
    rated,
    working: {
      kind: 'weighted',
      hasAi: ai != null,
      // Over the criteria that contribute, not all six: a weight of 0 drops the criterion out of the
      // mean, and an absent criterion's weight never reaches it, so neither can make the mean "weighted".
      nonDefault: items.some((i) => i.weight > 0 && i.weight !== DEFAULT_WEIGHTS[i.k]),
      taken: wsum > 0,
      ratedMoved: wsum > 0 ? BREAKDOWN_KEYS.filter((k) => mine[k] != null && weights[k] > 0).length : rated,
      raw,
    },
  };
}

const f1 = (x: number) => x.toFixed(1).replace('-', '−');

export function scoreCaption(r: ReturnType<typeof effectiveScore>): string {
  const w = r.working;
  switch (w.kind) {
    case 'none':
      return copy.yours.captionNone;
    case 'ai':
      return copy.yours.captionAi;
    case 'overall':
      return copy.yours.captionOverall;
    case 'weighted': {
      const capped = r.score !== w.raw ? `, capped at ${f1(r.score as number)}` : '';
      if (!w.hasAi) return `No AI score: the average of the criteria you rated${capped}.`;
      // "weighted" only when a non-default weight actually took the weighted path.
      const adj = w.nonDefault && w.taken ? 'weighted ' : '';
      const base =
        w.ratedMoved === 0
          ? `The ${adj}average of the AI's scores below`
          : r.rated === BREAKDOWN_KEYS.length
            ? `The ${adj}average of your six scores`
            : `The ${adj}average of the scores below. Yours replace the AI's for the ones you rated`;
      return `${base}${capped}.`;
    }
  }
}
