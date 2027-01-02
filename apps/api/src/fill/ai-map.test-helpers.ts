// Test helper (backlog 297): `mapLeftover` moved out of ai-map.ts — Apply for me's mapping call, and the log helper only
// it used. Only the specs import it; the production file holds what Fill the form runs.
import { ApplyMapOutput, prompts } from '@jh/shared';
import type { Models } from '../ai/models';
import { runTask } from '../ai/tasks';
import { mayTell } from './policy';
import type { Field } from './extract';
import { applyAi, classOf, entry, type FillPlan, mapInputs, type MapIn, type MapOut, type ResolveCtx } from './resolve';
import { type Mapped, mapMain, mapVol } from './ai-map';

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

export async function mapLeftover(
  page: Field[],
  ctx: ResolveCtx,
  o: { models: Models; job: { company: string; title: string }; resume: string | null; signal: AbortSignal; log?: MapLog; /** How many of the form's fields the rules held, for the log. */ held?: number },
): Promise<FillPlan[]> {
  const leftover = page.map(entry);
  const i = mapInputs(leftover, ctx.details, ctx.saved.filter(mayTell));
  const call = (input: MapIn, resume: string | null): Promise<Mapped> =>
    runTask(o.models, 'applyMap', prompts.applyMap({ ...input, job: o.job, resume }), ApplyMapOutput, o.signal).then(
      (r) => ({ out: r.output, error: null }),
      (e: unknown) => ({ out: null, error: e instanceof Error ? e.name : 'unknown' }),
    );
  const [{ out: main, error: mainErr, plans: mainPlans }, vol] = await Promise.all([mapMain(i, { call: (input) => call(input, o.resume), resume: o.resume, details: ctx.details, saved: ctx.saved }), mapVol(i.vol, (input) => call(input, null), o.signal)]);
  o.signal.throwIfAborted();
  // Each call's output fills only the fields that call was sent (I4).
  logCall(o.log, 'main', i.mainFields, main, mainErr, mainPlans, o.held);
  for (const r of vol) logCall(o.log, 'voluntary', [r.field], r.out, r.error, [r.plan]);
  const byId = new Map([...mainPlans, ...vol.map((r) => r.plan)].map((p) => [p.fieldId, p]));
  return leftover.map((f, n) => {
    const p = byId.get(f.id) ?? applyAi([f], null)[0];
    // The page's own label and section on the question: the runner keys on the one and compares the other.
    return p.ask ? { ...p, ask: { ...p.ask, label: page[n].label, context: p.ask.context === f.section ? page[n].section : p.ask.context } } : p;
  });
}
