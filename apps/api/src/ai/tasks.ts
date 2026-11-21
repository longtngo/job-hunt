import { generateText, Output } from 'ai';
import type { ScoreOutput } from '@jh/shared';
import type { z } from 'zod';
import type { Models, Task } from './models';

/** Per-task bound: tool-using runs (web research, interview rounds) get 10 minutes. */
export const TIMEOUT_MS: Record<Task, number> = { parse: 300_000, research: 600_000, score: 300_000, round: 600_000 };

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
): Promise<{ output: z.infer<S>; model: string }> {
  const model = models[task]();
  const timeout = AbortSignal.timeout(timeoutMs);
  let result;
  try {
    result = await generateText({ model, output: Output.object({ schema }), prompt, maxRetries: 0, abortSignal: AbortSignal.any([signal, timeout]) });
  } catch (e) {
    // The caller's abort wins: its reason (Superseded) must reach classify unchanged.
    throw timeout.aborted && !signal.aborted ? new AiTimeout(timeoutMs) : e;
  }
  return { output: result.output as z.infer<S>, model: typeof model === 'string' ? model : model.modelId };
}

/** Keeps only dealbreakers that are profile chips; any hit caps the score at 2. */
export function normalizeScore(out: ScoreOutput, dealbreakers: string[]): ScoreOutput {
  const chips = new Set(dealbreakers.map((d) => d.toLowerCase()));
  const trim = (xs: string[]) => xs.map((x) => x.trim()).filter(Boolean);
  const hit = trim(out.dealbreakersHit).filter((d) => chips.has(d.toLowerCase()));
  const capped = hit.length ? Math.min(out.score, 2) : out.score;
  // A non-finite score (NaN, Infinity) is no score: 0, never NaN on the board.
  const score = Number.isFinite(capped) ? Math.round(Math.min(10, Math.max(0, capped)) * 10) / 10 : 0;
  return { ...out, strengths: trim(out.strengths), gaps: trim(out.gaps), dealbreakersHit: hit, score };
}
