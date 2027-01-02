import { generateText, Output } from 'ai';
import { cutReason, LEARN_TIMEOUT_MS, normText, PAY_TIMEOUT_MS, RULE_ID, type ScoreOutput } from '@jh/shared';
import type { z } from 'zod';
import { mcpAttached, type Models, type Task } from './models';
import { toolCallsOf, type ToolCall } from './tool-calls';

/** Per-task bound: tool-using runs (employer search, web research, interview rounds) get 10 minutes (pay, a narrower search, 6; posts, 3). */
export const TIMEOUT_MS: Record<Task, number> = { parse: 300_000, screen: 300_000, client: 600_000, research: 600_000, pay: PAY_TIMEOUT_MS, score: 300_000, round: 600_000, learn: LEARN_TIMEOUT_MS, search: 600_000, match: 120_000, posts: 180_000, skillList: 300_000, skillMatch: 300_000, reportSkills: 300_000, careerRead: 300_000, careerCompare: 300_000, resumeWording: 180_000, jobResume: 180_000, resumeAsk: 90_000, resumeFacts: 300_000, formRead: 30_000, applyMap: 120_000, applyEssay: 240_000, chat: 180_000 };

/** runTask's own per-task bound fired (not the run's signal): classify recognises it by class, never by message or name. */
export class AiTimeout extends Error {
  constructor(readonly ms: number) {
    super('AI call timed out');
    this.name = 'AiTimeout';
  }
}

/** The timeout clock starts here, at the call, not when the run was queued. */
export async function runTask<S extends z.ZodType>(
  models: Models,
  task: Task,
  prompt: string,
  schema: S,
  signal: AbortSignal,
  timeoutMs = TIMEOUT_MS[task],
): Promise<{ output: z.infer<S>; model: string; costUsd: number | null; toolCalls: ToolCall[]; mcpAttached: boolean }> {
  const model = models[task]();
  const timeout = AbortSignal.timeout(timeoutMs);
  let result;
  try {
    result = await generateText({ model, output: Output.object({ schema }), prompt, maxRetries: 0, abortSignal: AbortSignal.any([signal, timeout]) });
  } catch (e) {
    // The caller's abort wins: its reason (Superseded) must reach classify unchanged.
    throw timeout.aborted && !signal.aborted ? new AiTimeout(timeoutMs) : e;
  }
  // The claude-code provider reports the call's cost in its metadata; any other shape is no cost, never NaN.
  const cost = (result.providerMetadata?.['claude-code'] as { costUsd?: unknown } | undefined)?.costUsd;
  return { output: result.output as z.infer<S>, model: typeof model === 'string' ? model : model.modelId, costUsd: typeof cost === 'number' && Number.isFinite(cost) ? cost : null, toolCalls: toolCallsOf(result.steps), mcpAttached: mcpAttached(model) };
}

/** Keeps only dealbreakers that are profile chips, and the learned rules (`learned`, as sent) the model named by id in `learnedHit`: a rule's text
 * joins `dealbreakersHit`, which the three score caps read; any hit caps the score at 2. An id not sent, or not spelled `d<id>`, is no hit. */
export function normalizeScore(out: ScoreOutput & { learnedHit?: string[] | null }, dealbreakers: string[], learned: { id: number; text: string }[] = []): ScoreOutput {
  const { learnedHit, learnedHits: _h, dealbreakerWhy, ...rest } = out;
  const chips = new Set(dealbreakers.map(normText));
  const trim = (xs: string[]) => xs.map((x) => x.trim()).filter(Boolean);
  const byId = new Map(learned.map((r) => [r.id, r]));
  const idOf = (x: unknown) => { const m = typeof x === 'string' ? RULE_ID.exec(x.trim()) : null; return m && byId.has(Number(m[1])) ? [Number(m[1])] : []; };
  const ids = [...new Set((learnedHit ?? []).flatMap(idOf))];
  const hits = ids.map((id) => byId.get(id)!);
  const why = ids.flatMap((id) => { const v = dealbreakerWhy?.[`d${id}`]; return typeof v === 'string' ? [[`d${id}`, cutReason(v)] as const] : []; });
  const chipHit = trim(out.dealbreakersHit).filter((d) => chips.has(normText(d)));
  const seen = new Set(chipHit.map(normText));
  const hit = [...chipHit, ...hits.map((r) => r.text).filter((t) => !seen.has(normText(t)))];
  // A non-finite score (NaN, Infinity) is no score: 0, never NaN on the board.
  const clamp = (n: number) => (Number.isFinite(n) ? Math.round(Math.min(10, Math.max(0, n)) * 10) / 10 : 0);
  const score = clamp(hit.length ? Math.min(out.score, 2) : out.score);
  const b = out.breakdown;
  const breakdown = b && { skills: clamp(b.skills), level: clamp(b.level), location: clamp(b.location), pay: clamp(b.pay), culture: clamp(b.culture), bonus_equity: typeof b.bonus_equity === 'number' && Number.isFinite(b.bonus_equity) ? clamp(b.bonus_equity) : null };
  // Only a rated bonus_equity has a source; clipped to 80 characters.
  const bonusEquityFrom = (breakdown?.bonus_equity != null && Array.from(out.bonusEquityFrom?.trim() ?? '').slice(0, 80).join('')) || null;
  return { ...rest, bonusEquityFrom, strengths: trim(out.strengths), gaps: trim(out.gaps), dealbreakersHit: hit, score, ...(breakdown && { breakdown }), ...(hits.length && { learnedHits: hits }), ...(why.length && { dealbreakerWhy: Object.fromEntries(why) }) };
}
