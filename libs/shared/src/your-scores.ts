import { z } from 'zod';
import { copy } from './copy';
import { BREAKDOWN_KEYS, type ScoreOutput } from './schemas';

export const SCORE_KEYS = [...BREAKDOWN_KEYS, 'overall'] as const;
export type ScoreKey = (typeof SCORE_KEYS)[number];
export type YourScores = Partial<Record<ScoreKey, number>>;
export const SCORE_LABEL: Record<ScoreKey, string> = {
  skills: 'Skills',
  level: 'Level',
  location: 'Location',
  pay: 'Pay',
  culture: 'Culture',
  overall: 'Overall',
};

const Rating = z.int().min(0).max(10).nullable().optional();
export const YourScoresPatch = z
  .strictObject({
    skills: Rating,
    level: Rating,
    location: Rating,
    pay: Rating,
    culture: Rating,
    overall: Rating,
  })
  .refine((p) => Object.keys(p).length > 0, 'Give at least one score');
export type YourScoresPatch = z.infer<typeof YourScoresPatch>;
/** Whether the user has rated anything, a criterion or the overall. */
export const hasRatings = (y: YourScores) => SCORE_KEYS.some((k) => y[k] != null);

type Working =
  | { kind: 'none' }
  | { kind: 'ai' }
  | { kind: 'overall' }
  | { kind: 'mean'; items: { key: ScoreKey; value: number }[] }
  | {
      kind: 'recomputed';
      ai: number;
      changes: { key: ScoreKey; delta: number }[];
      mean: number;
      raw: number;
    };

const round1 = (x: number) => Math.round(x * 10) / 10;
const clamp = (x: number) => Math.min(10, Math.max(0, x));

/** The score a job shows: the AI's, moved by the user's criterion ratings, or the user's own overall. */
export function effectiveScore(
  ai: Pick<ScoreOutput, 'score' | 'breakdown'> | null,
  mine: YourScores,
): { score: number | null; yours: boolean; rated: number; working: Working } {
  const set = BREAKDOWN_KEYS.filter((k) => mine[k] != null);
  const rated = set.length;
  if (mine.overall != null)
    return {
      score: mine.overall,
      yours: true,
      rated,
      working: { kind: 'overall' },
    };
  if (rated === 0)
    return { score: ai?.score ?? null, yours: false, rated, working: { kind: ai ? 'ai' : 'none' } };
  if (!ai) {
    const items = set.map((key) => ({ key, value: mine[key] as number }));
    return {
      score: round1(items.reduce((s, i) => s + i.value, 0) / rated),
      yours: rated === 5,
      rated,
      working: { kind: 'mean', items },
    };
  }
  // R6: a score run without a breakdown has the AI overall as each criterion's base.
  const changes = set.map((key) => ({
    key,
    delta: (mine[key] as number) - (ai.breakdown?.[key] ?? ai.score),
  }));
  const mean = changes.reduce((s, c) => s + c.delta, 0) / 5;
  const raw = round1(ai.score + mean);
  return {
    score: clamp(raw),
    yours: rated === 5,
    rated,
    working: { kind: 'recomputed', ai: ai.score, changes, mean, raw },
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
    case 'mean': {
      const list = w.items.map((i) => `${i.key} ${i.value}`).join(', ');
      return `No AI score: the mean of your ${w.items.length} ${w.items.length === 1 ? 'criterion' : 'criteria'} (${list}) = ${f1(r.score as number)}.`;
    }
    case 'recomputed': {
      const delta = (d: number) =>
        `${d < 0 ? '−' : '+'}${Number.isInteger(d) ? Math.abs(d) : Math.abs(round1(d)).toFixed(1)}`;
      const list = w.changes
        .map((c) => `${c.key} ${delta(c.delta)}`)
        .join(', ');
      const capped =
        r.score !== w.raw ? `, capped at ${f1(r.score as number)}` : '';
      return `Recomputed: AI overall ${f1(w.ai)} + your changes (${list}) averaged over 5 criteria = ${f1(w.ai)} ${w.mean < 0 ? '−' : '+'} ${f1(Math.abs(w.mean))} = ${f1(w.raw)}${capped}.`;
    }
  }
}
