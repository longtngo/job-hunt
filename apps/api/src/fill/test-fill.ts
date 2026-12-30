// Harness for the fill service and controller specs: a real database and saved answers, stub models that record every prompt.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConflictException } from '@nestjs/common';
import { urlKey, type FillField } from '@jh/shared';
import { MockLanguageModelV4 } from 'ai/test';
import { eq } from 'drizzle-orm';
import { vi } from 'vitest';
import type { Models } from '../ai/models';
import type { ApplyService } from '../apply/apply.service';
import { SavedAnswers } from '../apply/saved-answers';
import { openDb } from '../db/db';
import { jobs, profile, runs } from '../db/schema';

export const RESUME = 'Ada Byron. Ten years of TypeScript at Initech.';
export const DETAILS = { fullName: 'Ada Byron', email: 'ada@byron.test', phone: '+1 512 555 0100', city: 'Austin' };
export const DESCRIPTION = 'DESCRIPTION-TEXT build the ledger.';
const usage = { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } };

export const field = (id: string, label: string, o: Partial<FillField> = {}): FillField => ({
  id, label, kind: 'text', name: null, required: true, options: [], value: '', stamped: false, userValue: false, formValue: '', attrs: '', placeholder: null, section: '', ...o,
});

export type Row = { id: string; value?: string | null; basis?: string; essay?: boolean; saved?: number | null; quote?: string | null; aimedAtAi?: boolean };
/** The field ids a map prompt lists. */
export const idsIn = (prompt: string): string[] => (JSON.parse(/\nForm fields: (.*)\n/.exec(prompt)![1]) as { id: string }[]).map((f) => f.id);

export type Call = { prompt: string; signal: AbortSignal };
export type Reply = (c: Call) => unknown;
const model = (calls: Call[], reply: () => Reply, extra: object = {}) =>
  Object.assign(new MockLanguageModelV4({
    doGenerate: async (o) => {
      const c = { prompt: o.prompt.flatMap((m) => (Array.isArray(m.content) ? m.content.map((p) => ('text' in p ? p.text : '')) : [])).join('\n'), signal: o.abortSignal! };
      calls.push(c);
      const out = await reply()(c);
      return { content: [{ type: 'text', text: JSON.stringify(out) }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] } as never;
    },
  }), extra);

export async function setup() {
  const home = mkdtempSync(join(tmpdir(), 'jh-fill-'));
  const h = await openDb(home);
  h.db.update(profile).set({ applyJson: JSON.stringify(DETAILS), resumeText: RESUME, resumeFile: 'cv.pdf' }).where(eq(profile.id, 1)).run();
  const s = {
    h,
    time: 1_000_000,
    map: [] as Call[],
    essay: [] as Call[],
    /** By default every listed field is unknown. */
    onMap: (({ prompt }) => ({ fields: idsIn(prompt).map((id) => ({ id, value: null, basis: 'unknown', essay: false })) })) as Reply,
    onEssay: (() => ({ text: 'A short draft.' })) as Reply,
    /** Extra properties of the essay model, as an attached MCP server's settings. */
    essayModel: {} as object,
    models: null as unknown as Models,
    applyEssay: vi.fn(),
    savedResume: vi.fn(() => ({ name: 'cv.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-resume') })),
    answers: new SavedAnswers(h),
    apply: null as unknown as ApplyService,
    now: () => s.time,
    /** A stored job at `url`; `read`: its read run's state, with a post when done. */
    job(url: string, read: 'done' | 'queued' | 'running' | 'failed' | null = 'done', description = DESCRIPTION) {
      const k = urlKey(url);
      if ('invalid' in k) throw new Error(url);
      const id = h.db.insert(jobs).values({ url: k.canonicalUrl, urlKey: k.key, status: 'ingested', statusChangedAt: new Date(), createdAt: new Date() }).returning({ id: jobs.id }).get().id;
      if (read) s.run(id, read, description);
      return id;
    },
    run(jobId: number, state: string, description = DESCRIPTION, named: { companyName?: string; positionTitle?: string } = {}) {
      const post = { companyName: 'Acme', positionTitle: 'Engineer', location: null, workMode: null, salary: null, technologies: [], description, benefits: [], companyClaims: [], ...named };
      h.db.insert(runs).values({ jobId, kind: 'read', state, outputJson: state === 'done' ? JSON.stringify(post) : null, createdAt: new Date() }).run();
    },
    close() {
      h.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
  s.applyEssay.mockImplementation(() => model(s.essay, () => s.onEssay, s.essayModel));
  s.models = { applyMap: () => model(s.map, () => s.onMap), applyEssay: s.applyEssay } as unknown as Models;
  s.apply = { savedResume: s.savedResume } as unknown as ApplyService;
  return s;
}
export type Setup = Awaited<ReturnType<typeof setup>>;
export const missing = () => { throw new ConflictException('Your saved resume is missing.'); };
