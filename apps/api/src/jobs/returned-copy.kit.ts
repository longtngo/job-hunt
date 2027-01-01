import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { roleKey, type ClosedReason, type Look, type ParseOutput, type RunKind } from '@jh/shared';
import { openDb, type DbHandle } from '../db/db';
import { duplicateAnswers, jobs, profile, runs, statusEvents } from '../db/schema';
import { PipelineService, type Handler } from '../pipeline/pipeline.service';
import { PostCheckService } from '../post-check/post-check.service';
import { LinkedinLane } from '../reader/linkedin-lane';
import type { PageReader } from '../reader/page-reader';
import { Logger } from '@nestjs/common';
import { appliedOf } from './applied';
import { copySkip, JobsService, lookAlikes } from './jobs.service';
import { foldsIn } from './duplicates';
import { defaultClassify } from './test-helpers';

export type Verdict = { verdict: 'same' | 'different' | 'unsure' | null; confidence?: number };
export const tick = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

/** The three real services on one real database; the AI answers and the pages are scripted. */
export async function world(o: { li?: boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'jh-p194-'));
  const h: DbHandle = await openDb(home);
  const off = { t: 0 };
  const now = () => Date.now() + off.t;
  const titles = new Map<number, string>();
  const verdicts = new Map<string, Verdict>(); // "me:other"
  const scores = new Map<number, number>();
  /** Kinds whose runs wait: `${jobId}:${kind}` */
  const hold = new Set<string>();
  const gates: (() => void)[] = [];
  let dflt: Verdict = { verdict: 'same', confidence: 95 };
  const log = new Logger('x');
  const runsOf = (id: number) => h.db.select().from(runs).where(eq(runs.jobId, id)).orderBy(asc(runs.id)).all();
  const post = (id: number): ParseOutput => ({ companyName: 'Acme', positionTitle: titles.get(id) ?? 'Staff Engineer', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [] }) as ParseOutput;
  const out: Record<string, (jobId: number) => unknown> = {
    read: post, screen: () => ({ obviousMisfit: false, reason: '' }),
    research: () => ({ client: { name: 'Acme', how: 'post' }, companyKey: 'acme', facts: [] }),
    score: (id) => ({ score: scores.get(id) ?? 8, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] }),
    round: () => ({ people: [] }), posts: () => ({ posts: [], candidates: [], failedJudges: 0, costUsd: null }),
  };
  const calls: string[] = [];
  /** Jobs whose read finds the post closed. */
  const shut = new Map<number, ClosedReason>();
  /** The error a run ends with, once: `${jobId}:${kind}` */
  const fail = new Map<string, Error>();
  let old = false;
  /** Checks stored before backlog 295: today's looks plus every job folded into a root among them, each with the `exact` and the `via`
   * its own title gives, in the order a check was listed then (the exact ones oldest first, then the others newest first). */
  const backOf = (me: Parameters<typeof lookAlikes>[1], looks: Look[]): Look[] => {
    const folds = foldsIn(h.db);
    const named = new Set(looks.map((l) => l.id));
    const title = roleKey('x', post(me.id).positionTitle);
    const skip = copySkip(h.db, me);
    // each job's newest done read, in the order the reads were made: the order a check was listed then
    const read = new Map(h.db.select({ jobId: runs.jobId, id: runs.id }).from(runs)
      .where(and(eq(runs.kind, 'read'), eq(runs.state, 'done'))).orderBy(asc(runs.id)).all().map((r) => [r.jobId, r.id] as const));
    const back = [...folds].flatMap(([id, f]) => {
      const j = h.db.select().from(jobs).where(eq(jobs.id, id)).get();
      if (!j || named.has(id) || !named.has(f.root) || skip(j)) return []; // a link the check never offered is not one it named
      const exact = roleKey('x', titles.get(id) ?? 'Staff Engineer') === title;
      return [{ id, exact, via: exact ? ('title' as const) : ('ai' as const), verdict: null }];
    });
    const applied = appliedOf(h.db, [...named, ...back.map((b) => b.id)]);
    const before = (a: { id: number }, b: { id: number }) => Number(applied.has(b.id)) - Number(applied.has(a.id));
    const rest = [...looks, ...back].filter((l) => l.via !== 'post');
    return [...looks.filter((l) => l.via === 'post'),
      ...rest.filter((l) => l.exact).sort((a, b) => before(a, b) || (read.get(a.id) ?? 0) - (read.get(b.id) ?? 0)),
      ...rest.filter((l) => !l.exact).sort((a, b) => before(a, b) || (read.get(b.id) ?? 0) - (read.get(a.id) ?? 0))];
  };
  const handler: Handler = async (run) => {
    calls.push(`${run.jobId}:${run.kind}`);
    if (hold.has(`${run.jobId}:${run.kind}`)) await new Promise<void>((r) => gates.push(r));
    const err = fail.get(`${run.jobId}:${run.kind}`);
    if (err && fail.delete(`${run.jobId}:${run.kind}`)) throw err;
    if (run.kind === 'match') {
      const me = h.db.select().from(jobs).where(eq(jobs.id, run.jobId)).get()!;
      const { looks } = lookAlikes(h.db, me, post(me.id), runsOf(me.id), runsOf, log);
      const shown: (Look & { post?: ParseOutput })[] = old ? backOf(me, looks) : looks; // checks stored before backlog 295 named folded links too
      const judged = shown.map(({ post: _p, ...l }) => (l.via === 'post' ? l : { ...l, ...(verdicts.get(`${me.id}:${l.id}`) ?? dflt) }));
      if (hold.has(`${run.jobId}:judged`)) await new Promise<void>((r) => gates.push(r)); // the looks are listed, the answer not yet in
      return { output: { looks: judged, checked: judged.filter((l) => l.verdict !== null).map((l) => l.id) }, model: 'fake' };
    }
    const closed = run.kind === 'read' ? shut.get(run.jobId) : undefined;
    return { output: out[run.kind](run.jobId), model: 'fake', ...(closed && { closed }) };
  };
  const handlers = Object.fromEntries((['read', 'match', 'screen', 'research', 'score', 'round', 'posts'] as RunKind[]).map((k) => [k, handler])) as Record<RunKind, Handler>;
  h.db.update(profile).set({ dupAutoOn: true, dupAutoMin: 80, closedEveryHours: 24, linkedinLogin: 'ok' }).run();
  const make = () => {
    const pipe = new PipelineService(h, handlers, defaultClassify, new LinkedinLane(() => 0));
    const svc = new JobsService(h, pipe, now);
    svc.onModuleInit();
    pipe.start();
    return { pipe, svc };
  };
  let live = make();
  const pages = new Map<string, string | Error | (() => Promise<string>)>();
  const reads: string[] = [];
  const reader: PageReader = { read: async (url: string) => {
    reads.push(url);
    const id = h.db.select().from(jobs).where(eq(jobs.url, url)).get()!.id;
    const a = pages.get(url) ?? `${titles.get(id) ?? 'Staff Engineer'}\nwords`;
    if (a instanceof Error) throw a;
    return { text: typeof a === 'function' ? await a() : a };
  } } as PageReader;
  const checks: PostCheckService[] = [];
  const mkCheck = () => {
    const s = new PostCheckService(h, live.svc, live.pipe, new LinkedinLane(() => 0), reader, null, now);
    s.sleep = async () => { await new Promise((r) => setImmediate(r)); };
    checks.push(s);
    return s;
  };
  let check = mkCheck();
  let n = 0;
  const w = {
    h, off, shut, fail, titles, verdicts, scores, hold, calls, reads, pages, now,
    get svc() { return live.svc; }, get pipe() { return live.pipe; }, get check() { return check; },
    dflt: (v: Verdict) => { dflt = v; },
    /** Store checks the way they were before backlog 295: a folded link is named beside the job it belongs to. */
    oldChecks: (on = true) => { old = on; },
    release: () => { hold.clear(); gates.splice(0).forEach((g) => g()); },
    idle: async () => {
      for (let i = 0; i < 80; i++) {
        await tick(6);
        const busy = h.db.select().from(runs).where(inArray(runs.state, ['queued', 'running'])).all();
        if (!busy.length) return;
      }
    },
    add: async (title?: string, url = `https://builtin.com/job/p/${++n + 1000}`) => {
      const next = (h.sqlite.prepare('select coalesce(max(id),0)+1 as n from jobs').get() as { n: number }).n;
      if (title) titles.set(next, title);
      const id = w.svc.create([url], false).created[0].id;
      await w.idle();
      return id;
    },
    closedPage: (id: number) => pages.set(w.row(id).url, `${titles.get(id) ?? 'Staff Engineer'}\nSorry, this job was removed\nwords`),
    openPage: (id: number) => pages.delete(w.row(id).url),
    /** One scheduled round a bit over an hour later. */
    round: async (hours = 25) => { off.t += hours * 3_600_000; await check.tick(); await w.idle(); },
    restart: () => { live.pipe.stop(); live = make(); check = mkCheck(); },
    row: (id: number) => h.db.select().from(jobs).where(eq(jobs.id, id)).get()!,
    events: (id: number) => h.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).orderBy(asc(statusEvents.id)).all(),
    move: (id: number) => w.events(id).filter((e) => e.dupRun !== null).at(-1)!,
    last: (id: number) => w.events(id).at(-1)!,
    answers: (id: number) => h.db.select().from(duplicateAnswers).where(eq(duplicateAnswers.jobId, id)).orderBy(asc(duplicateAnswers.id)).all().map(({ id: _i, ...a }) => a),
    runs: (id: number, kind?: string) => runsOf(id).filter((r) => !kind || r.kind === kind),
    st: (id: number) => { const j = w.row(id); return `${j.status}>${j.duplicateOf ?? '-'}`; },
    /** The moved copies waiting for an answer: the folded ones (backlog 289), and `(copy)` for one still listed as a job. */
    listed: () => {
      const l = w.svc.list();
      return [...(l.folded ?? []).filter((d) => d.waiting).map((d) => `${d.jobId}>${d.into.id}`), ...(l.duplicates ?? []).map((d) => `${d.jobId}>${d.dupOf} (copy)`)];
    },
    fk: () => h.sqlite.pragma('foreign_key_check') as unknown[],
    end: async () => { for (const c of checks) void c.onModuleDestroy(); w.release(); live.pipe.stop(); await tick(5); h.close(); rmSync(home, { recursive: true, force: true }); },
  };
  return w;
}
export type World = Awaited<ReturnType<typeof world>>;
