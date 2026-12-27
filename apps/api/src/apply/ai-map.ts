// The AI step after the rules (backlog 28): the main applyMap call (pay and other-person fields saved-only, plain fields) and,
// in parallel, the voluntary call (each field with only its own detail). The runner and the matching probe both call this.
import { ApplyMapOutput, prompts } from '@jh/shared';
import type { Models } from '../ai/models';
import { runTask } from '../ai/tasks';
import type { Field } from './extract';
import { applyAi, classOf, type FillPlan, mapInputs, type MapIn, type MapOut, type ResolveCtx } from './resolve';

const count = (fields: Field[]): Record<string, number> => {
  const c: Record<string, number> = {};
  for (const f of fields) {
    const k = classOf(f).split(':')[0];
    c[k] = (c[k] ?? 0) + 1;
  }
  return c;
};

export type MapLog = (event: Record<string, unknown>) => void;
/** One event per call that had fields: class counts and, for a failed call, the error's name; never a label, value, detail, saved text or message. */
function logCall(log: MapLog | undefined, call: 'main' | 'voluntary', fields: Field[], out: MapOut | null, error: string | null, plans: FillPlan[]): void {
  if (!log || !fields.length) return;
  const kept = new Set(plans.filter((p) => p.source === 'guess').map((p) => p.fieldId));
  log({ event: 'applyMap', call, ok: out !== null, ...(error ? { error } : {}), sent: count(fields), kept: count(fields.filter((f) => kept.has(f.id))), rejected: count(fields.filter((f) => !kept.has(f.id))), flagged: plans.filter((p) => p.aimed || p.ask?.aim).length });
}

export async function mapLeftover(
  leftover: Field[],
  ctx: ResolveCtx,
  o: { models: Models; job: { company: string; title: string }; resume: string | null; signal: AbortSignal; log?: MapLog },
): Promise<FillPlan[]> {
  const i = mapInputs(leftover, ctx.details, ctx.saved); // built once: `i.sent` is the very list the main call indexes (I11)
  const call = (input: MapIn | null, resume: string | null): Promise<{ out: MapOut | null; error: string | null }> =>
    input
      ? runTask(o.models, 'applyMap', prompts.applyMap({ ...input, job: o.job, resume }), ApplyMapOutput, o.signal).then(
          (r) => ({ out: r.output, error: null }),
          (e: unknown) => ({ out: null, error: e instanceof Error ? e.name : 'unknown' }),
        )
      : Promise.resolve({ out: null, error: null });
  const [{ out: main, error: mainErr }, { out: vol, error: volErr }] = await Promise.all([call(i.mainFields.length ? i.main : null, o.resume), call(i.vol, null)]);
  o.signal.throwIfAborted();
  // Each call's output fills only the fields that call was sent (I4).
  const mainPlans = applyAi(i.mainFields, main, i.sent);
  const volPlans = applyAi(i.volFields, vol);
  logCall(o.log, 'main', i.mainFields, main, mainErr, mainPlans);
  logCall(o.log, 'voluntary', i.volFields, vol, volErr, volPlans);
  const byId = new Map([...mainPlans, ...volPlans].map((p) => [p.fieldId, p]));
  return leftover.map((f) => byId.get(f.id) ?? applyAi([f], null)[0]);
}
