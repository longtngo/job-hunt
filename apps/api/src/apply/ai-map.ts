// The AI step after the rules (backlog 28): the main applyMap call (plain fields, the saved answers it may be told) and,
// in parallel, one voluntary call per field (with only its own detail). The runner and the matching probe both call this.
import { ApplyMapOutput, prompts } from '@jh/shared';
import { mayTell } from '../fill/policy';
import type { Models } from '../ai/models';
import { runTask } from '../ai/tasks';
import type { Field } from './extract';
import { applyAi, classOf, type FillPlan, mapInputs, type MapIn, type MapOut, type ResolveCtx, type VolIn } from './resolve';

const count = (fields: Field[]): Record<string, number> => {
  const c: Record<string, number> = {};
  for (const f of fields) {
    const k = classOf(f).split(':')[0];
    c[k] = (c[k] ?? 0) + 1;
  }
  return c;
};

export type MapLog = (event: Record<string, unknown>) => void;
/** One event per call that had fields: class counts (a voluntary call: only how many), the form's `held` fields and, for a failed call, the error's name; never a label, value, detail, saved text or message. */
function logCall(log: MapLog | undefined, call: 'main' | 'voluntary', fields: Field[], out: MapOut | null, error: string | null, plans: FillPlan[], held?: number): void {
  if (!log || !fields.length) return;
  const kept = new Set(plans.filter((p) => p.source === 'guess').map((p) => p.fieldId));
  // A voluntary call's fields are never split by class: the class would tell what was asked.
  const tally = (fs: Field[]): Record<string, number> => (call === 'main' ? count(fs) : fs.length ? { voluntary: fs.length } : {});
  log({ event: 'applyMap', call, ok: out !== null, ...(error ? { error } : {}), sent: tally(fields), kept: tally(fields.filter((f) => kept.has(f.id))), rejected: tally(fields.filter((f) => !kept.has(f.id))), flagged: plans.filter((p) => p.aimed || p.ask?.aim).length, ...(held ? { held } : {}) });
}

type Mapped = { out: MapOut | null; error: string | null };
/** Voluntary calls running at once: each is its own model process. */
const AT_ONCE = 4;

/** Every voluntary input in its own call, so one failing call leaves only its own field unfilled. Results are in field order; after an abort no further call starts. */
export async function mapVol(vol: VolIn[], call: (input: MapIn) => Promise<Mapped>, signal?: AbortSignal): Promise<(Mapped & { field: Field; plan: FillPlan })[]> {
  const results: (Mapped & { field: Field; plan: FillPlan })[] = [];
  // one iterator shared by the workers, so each input is taken once
  const todo = vol.entries();
  const worker = async () => {
    for (const [n, { field, input }] of todo) {
      const r = signal?.aborted ? { out: null, error: 'AbortError' } : await call(input);
      results[n] = { field, plan: applyAi([field], r.out)[0], ...r };
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return results;
}

export async function mapLeftover(
  leftover: Field[],
  ctx: ResolveCtx,
  o: { models: Models; job: { company: string; title: string }; resume: string | null; signal: AbortSignal; log?: MapLog; /** How many of the form's fields the rules held, for the log. */ held?: number },
): Promise<FillPlan[]> {
  const i = mapInputs(leftover, ctx.details, ctx.saved.filter(mayTell));
  const call = (input: MapIn | null, resume: string | null): Promise<Mapped> =>
    input
      ? runTask(o.models, 'applyMap', prompts.applyMap({ ...input, job: o.job, resume }), ApplyMapOutput, o.signal).then(
          (r) => ({ out: r.output, error: null }),
          (e: unknown) => ({ out: null, error: e instanceof Error ? e.name : 'unknown' }),
        )
      : Promise.resolve({ out: null, error: null });
  const [{ out: main, error: mainErr }, vol] = await Promise.all([call(i.mainFields.length ? i.main : null, o.resume), mapVol(i.vol, (input) => call(input, null), o.signal)]);
  o.signal.throwIfAborted();
  // Each call's output fills only the fields that call was sent (I4).
  const mainPlans = applyAi(i.mainFields, main);
  logCall(o.log, 'main', i.mainFields, main, mainErr, mainPlans, o.held);
  for (const r of vol) logCall(o.log, 'voluntary', [r.field], r.out, r.error, [r.plan]);
  const byId = new Map([...mainPlans, ...vol.map((r) => r.plan)].map((p) => [p.fieldId, p]));
  return leftover.map((f) => byId.get(f.id) ?? applyAi([f], null)[0]);
}
