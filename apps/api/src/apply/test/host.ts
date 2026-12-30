// A fake RunHost for the runner's chrome specs: records every call in order, with the profile rules of the catalogs.
import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplyReason, ApplyReviewAt, ApplyStop, ApplyTurn, RunStep, SavedAnswer } from '@jh/shared';
import type { LanguageModel } from 'ai';
import { fakeModels, type Models } from '../../ai/models';
import type { RunJson } from '../../db/schema';
import { ApplyRunner, type RunHost, type RunnerOpts } from '../runner';
import { type FormRoute, type Forms, type Gated, withGated } from './forms';

type State = 'running' | 'waiting' | 'review' | 'stopped' | 'confirm';

/** The catalogs' 3000-byte resume: one shared file, written atomically when missing (no temp dir per process). */
export const resumeFile = (): string => {
  const dir = join(tmpdir(), 'jh-apply-resume');
  mkdirSync(dir, { recursive: true });
  const resume = join(dir, 'resume.pdf'); // the specs expect this file name in the POST
  if (!existsSync(resume) || statSync(resume).size !== 3000) {
    const part = `${resume}.${process.pid}.${Math.random().toString(36).slice(2)}`;
    writeFileSync(part, Buffer.alloc(3000, 'r'));
    renameSync(part, resume);
  }
  return resume;
};

export function fakeHost(o: { stop?: ApplyStop; reviewAt?: ApplyReviewAt; toolCalls?: number; firstForEmployer?: (host: string) => boolean; blocked?: (url: string, full: boolean) => number | { other: number; pending: boolean } | null; saved?: SavedAnswer[]; include?: string[] } = {}) {
  const calls: string[] = [];
  const states: { s: State; reason?: ApplyReason; turn?: ApplyTurn }[] = [];
  const steps: Omit<RunStep, 'at'>[] = [];
  const records: Partial<RunJson>[] = [];
  const firstCalls: string[] = [];
  const st = {
    ingested: true,
    closed: null as ApplyReason | null,
    submitted: null as { jpeg: Buffer | null; confirmation: string } | null,
    /** The latest state. */
    get state(): (typeof states)[number] | undefined {
      return states[states.length - 1];
    },
  };
  const out = Object.assign(st, {
    calls,
    states,
    steps,
    records,
    firstCalls,
    host: {
      job: () => ({ company: 'Acme', title: 'Engineer', url: 'http://127.0.0.1/', description: 'Build things.', ingested: st.ingested }),
      profile: () => ({
        details: { fullName: 'Ada Lovelace', email: 'ada@x.io', phone: '5550100', authorizedUs: 'Yes' as const },
        resumePath: resumeFile(),
        resumeText: 'Ada Lovelace. Engineer.',
        stop: o.stop ?? 'never',
        reviewAt: o.reviewAt ?? 'page',
        toolCalls: o.toolCalls ?? 8,
      }),
      blocked: (url: string, full = false): { other: number; pending: boolean } | null => {
        const b = o.blocked?.(url, full) ?? null;
        return typeof b === 'number' ? { other: b, pending: false } : b;
      },
      saved: () => o.saved ?? [],
      include: () => o.include ?? [],
      firstForEmployer: (h: string): boolean => {
        firstCalls.push(h);
        return o.firstForEmployer?.(h) ?? false;
      },
      setState: (s: State, x?: { reason?: ApplyReason; turn?: ApplyTurn }): void => {
        calls.push(`state ${s}`);
        states.push({ s, ...x });
      },
      commitSubmitting: (): void => void calls.push('commitSubmitting'),
      step: (s: Omit<RunStep, 'at'>): void => void steps.push(s),
      record: (p: Partial<RunJson>): void => void records.push(p),
      submitted: (jpeg: Buffer | null, confirmation: string): void => {
        calls.push('submitted');
        st.submitted = { jpeg, confirmation };
      },
      closed: (r: ApplyReason): void => {
        calls.push(`closed ${r}`);
        st.closed = r;
      },
      changed: (): void => undefined,
    } satisfies RunHost,
    /** Until the latest state is `s` (and `turn`/`reason`, when given); throws after `ms`. */
    async until(s: State, ms = 20_000): Promise<void> {
      const deadline = Date.now() + ms;
      while (states[states.length - 1]?.s !== s) {
        if (Date.now() > deadline) throw new Error(`state ${s} not reached; states: ${JSON.stringify(states)}`);
        await new Promise((r) => setTimeout(r, 25));
      }
    },
  });
  return out;
}
export type FakeHost = ReturnType<typeof fakeHost>;

/** The catalogs' 4 s poll standing in for the design's 15 s; the upload bounds keep the design's 60 s, with the 10 s window cut to 2.5 s and the 3 s quiet time to 1 s (a spec whose page uploads later sets its own). */
export const TIMING = { pollMs: 4000, upload: { window: 2500, quiet: 1000, pending: 60_000 } };

/** Serves `routes`, starts a gated Chrome and a runner over a fake host, runs `body`, and always closes all three. */
export function withRunner(
  routes: Record<string, FormRoute>,
  o: Parameters<typeof fakeHost>[0] & { b2?: boolean } & Partial<Pick<RunnerOpts, 'beforeRelease' | 'models' | 'timing' | 'selfUrl' | 'signInUrl' | 'chipHosts'>>,
  body: (t: { f: Forms; g: Gated; h: FakeHost; runner: ApplyRunner }) => Promise<void>,
): () => Promise<void> {
  return () =>
    withGated(routes, { b2: o.b2 }, async (f, g) => {
      const h = fakeHost(o);
      const runner = new ApplyRunner({ context: async () => g.ctx, gate: g.gate, models: o.models ?? essaysAsked(), host: h.host, beforeRelease: o.beforeRelease, timing: { ...TIMING, ...o.timing }, selfUrl: o.selfUrl, signInUrl: o.signInUrl, chipHosts: o.chipHosts });
      try {
        await body({ f, g, h, runner });
      } finally {
        await runner.close('closed-by-you').catch(() => undefined);
      }
    });
}

/** withRunner with a short settle, for specs where the agent's 2 s settle is not under test; a test's own timing wins. */
export const withQuickRunner: typeof withRunner = (routes, o, body) => withRunner(routes, { ...o, timing: { settleMs: 300, ...o.timing } }, body);

/**
 * fakeModels whose essay draft fails, so an essay is asked with an empty box (as when the AI is down): the specs that need
 * a question to wait on use a Cover letter. The inline-drafting specs pass fakeModels() itself.
 */
export function essaysAsked(): Models {
  const base = fakeModels();
  const model = base.applyEssay() as Exclude<LanguageModel, string>;
  return { ...base, applyEssay: () => ({ ...model, doGenerate: () => Promise.reject(new Error('no essay draft in this spec')) }) as unknown as LanguageModel };
}

/** The POSTs that reached the server, as `POST /path`. */
export const posts = (f: Forms): string[] => f.log.filter((l) => l.method === 'POST').map((l) => `POST ${new URL(l.url, 'http://x').pathname}`);

/** Until the latest state is `s`, answering every question on the way (an option's first, else `text`). */
export async function answering(h: FakeHost, runner: ApplyRunner, s: State, text = 'I build things.', ms = 20_000): Promise<string[]> {
  const asked: string[] = [];
  const deadline = Date.now() + ms;
  while (h.state?.s !== s) {
    if (Date.now() > deadline) throw new Error(`state ${s} not reached; states: ${JSON.stringify(h.states)}`);
    if (h.state?.s === 'waiting' && h.state.turn === 'question')
      for (const q of runner.snapshot().questions) {
        asked.push(q.label);
        runner.answer({ fieldId: q.fieldId, value: q.options[0] ?? text }, () => undefined);
      }
    await new Promise((r) => setTimeout(r, 25));
  }
  return asked;
}
