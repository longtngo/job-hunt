// Judge every look-alike, then ask once (backlog 200): the match step's end, on job 977's company.
import { copy, urlKey, type RunKind } from '@jh/shared';
import { ConflictException, Logger } from '@nestjs/common';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { and, desc, eq } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { fakeModels, type Models } from '../ai/models';
import { openDb, type DbHandle } from '../db/db';
import { duplicateAnswers, jobPosts, jobs, profile, runs, statusEvents } from '../db/schema';
import { aiSame, listedDup, matchExamples, movedCopy, settle, settleRows } from '../jobs/duplicates';
import { dismissedOf, JobsService, matchOutput } from '../jobs/jobs.service';
import { defaultClassify } from '../jobs/test-helpers';
import { LinkedinLane } from '../reader/linkedin-lane';
import { FakeReader } from '../reader/page-reader';
import { handlers } from './handlers';
import { MatchProgress, PipelineService, type Handler } from './pipeline.service';

/** `MatchOutput` as released before `looks` (commit cc35886f1): a rollback must still parse a new row. */
const OLD = z.object({ copyOf: z.number().nullable(), checked: z.array(z.number()), failed: z.boolean(), reason: z.string().optional(), confidence: z.number().optional(), verdict: z.enum(['different', 'unsure']).optional(), knownPost: z.object({ foundAt: z.string().optional() }).optional() });

const OUT: Record<RunKind, unknown> = {
  screen: { obviousMisfit: false, reason: '' },
  read: {},
  research: { facts: [] },
  score: { score: 7, rationale: 'fit', strengths: [], gaps: [], dealbreakersHit: [] },
  round: { people: [] },
  match: { looks: [], checked: [] },
  posts: { posts: [], candidates: [], failedJudges: 0, costUsd: null },
};
// Job 977's company (prod, 2026-12-27): three same-title "AI Engineer" jobs and five under other titles.
const TITLES: Record<string, string> = {
  131: 'Staff AI Engineer (Remote Eligible)', 723: 'Senior AI Engineer', 743: 'Lead AI Engineer', 748: 'Principal AI Engineer', 756: 'Manager, AI Engineering',
  807: 'AI Engineer', 949: 'AI Engineer', 983: 'AI Engineer', 977: 'AI Engineer', X1: 'ML Platform Engineer', Y1: 'Machine Learning Engineer, Platform',
};
type Said = { verdict: 'same' | 'different'; confidence: number };
// The verdicts prod's judge gave for 977 (runs 4077, 4162, 4165, 4171).
const VERDICT: Record<string, Said> = {
  807: { verdict: 'different', confidence: 87 }, 949: { verdict: 'same', confidence: 76 }, 983: { verdict: 'different', confidence: 58 },
  131: { verdict: 'same', confidence: 63 }, 723: { verdict: 'different', confidence: 40 }, 743: { verdict: 'different', confidence: 40 },
  748: { verdict: 'different', confidence: 40 }, 756: { verdict: 'different', confidence: 40 },
};
const usage = { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } };

const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
let home: string;
let handle: DbHandle;
let pipes: PipelineService[] = [];
const open = async () => { home = mkdtempSync(join(tmpdir(), 'jh-b200-')); handle = await openDb(home); };
const close = () => { for (const p of pipes) p.stop(); pipes = []; handle.close(); rmSync(home, { recursive: true, force: true }); };
/** A second world in one test. */
const fresh = async () => { close(); await open(); };
beforeEach(open);
afterEach(() => { close(); vi.restoreAllMocks(); });
const db = () => handle.db;

async function world(o: { realFor?: string[]; quotaOn?: string; hold?: boolean; autoMin?: number; verdicts?: Record<string, Said>; client?: boolean; titles?: Record<string, string>; skip?: string[] } = {}) {
  const V = { ...VERDICT, ...o.verdicts };
  const name = new Map<number, string>(); // fixture id -> prod id
  const id = new Map<string, number>();
  const held: (() => void)[] = [];
  const gate = { hold: !!o.hold };
  const stats = { inFlight: 0, max: 0, calls: new Map<string, number>() };
  const models = { ...fakeModels(), match: () => new MockLanguageModelV4({ modelId: 'haiku', doGenerate: async (opts) => {
    const marks = [...JSON.stringify(opts.prompt).matchAll(/MARK-(\w+)/g)].map((m) => m[1]);
    const other = marks.includes('977') ? marks.find((n) => n !== '977')! : marks[1];
    if (marks.includes('977')) stats.calls.set(other, (stats.calls.get(other) ?? 0) + 1);
    stats.max = Math.max(stats.max, ++stats.inFlight);
    try {
      if (o.quotaOn === other) { await flush(); throw Object.assign(new APICallError({ message: '429', url: 'x', requestBodyValues: {}, statusCode: 429, data: { errorKind: 'rate_limit' } }), { kind: 'ai_quota' }); }
      if (gate.hold) await new Promise<void>((r, rej) => { held.push(r); opts.abortSignal?.addEventListener('abort', () => rej(opts.abortSignal!.reason)); });
      else await flush(); // judges overlap, so the count in flight shows the limit
      return { content: [{ type: 'text', text: JSON.stringify({ ...(V[other] ?? { verdict: 'same', confidence: 90 }), reason: `r${other}` }) }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
    } finally { stats.inFlight--; }
  } }) } as Models;
  const progress = new MatchProgress();
  const real = handlers({ handle, reader: new FakeReader(), models, now: Date.now, progress }).match;
  const fake: Handler = async (run) => ({ output: run.kind === 'read'
    ? { companyName: 'Capital One', positionTitle: o.titles?.[name.get(run.jobId)!] ?? TITLES[name.get(run.jobId)!], location: null, workMode: null, salary: null, technologies: [], description: `MARK-${name.get(run.jobId)}`, benefits: [], companyClaims: [] }
    : run.kind === 'research' && o.client ? { client: { name: 'Capital One', how: 'post' }, facts: [] } : OUT[run.kind as RunKind], model: 'fake' });
  const match: Handler = (run, ctx) => ([...(o.realFor ?? []), '977'].includes(name.get(run.jobId)!) ? real(run, ctx) : Promise.resolve({ output: OUT.match }));
  const pipe = new PipelineService(handle, { read: fake, match, screen: fake, research: fake, score: fake, round: fake, posts: fake }, defaultClassify, new LinkedinLane(() => 0), progress);
  const svc = new JobsService(handle, pipe, () => Date.now());
  svc.onModuleInit();
  // The fresh profile has auto-move on at 85 (as prod): off unless an arm asks for it.
  db().update(profile).set(o.autoMin === undefined ? { dupAutoOn: false } : { dupAutoOn: true, dupAutoMin: o.autoMin }).where(eq(profile.id, 1)).run();
  pipes.push(pipe);
  pipe.start();
  const settled = async () => { for (let i = 0; i < 8; i++) await flush(); };
  const add = async (n: string) => {
    const [j] = svc.create([`https://c1.example/job/${n}`], false).created.map((c) => c.id);
    name.set(j, n); id.set(n, j);
    await settled();
  };
  for (const n of ['131', '723', '743', '748', '756', '807', '949', '983']) if (!o.skip?.includes(n)) await add(n);
  await add('977');
  const J = id.get('977')!;
  const job = () => db().select().from(jobs).where(eq(jobs.id, J)).get()!;
  const matches = () => db().select().from(runs).where(and(eq(runs.jobId, J), eq(runs.kind, 'match'))).orderBy(runs.id).all();
  const kinds = () => db().select().from(runs).where(eq(runs.jobId, J)).orderBy(runs.id).all().filter((r) => r.kind !== 'posts').map((r) => `${r.kind}:${r.state}`);
  const moved = () => db().select().from(statusEvents).where(eq(statusEvents.jobId, J)).orderBy(desc(statusEvents.id)).get()?.dupRun ?? null;
  const release = async () => { for (let i = 0; i < 10; i++) { held.splice(0).forEach((r) => r()); await flush(); } };
  const of = (n: string) => id.get(n)!;
  const nm = (x: number | null | undefined) => (x === null || x === undefined ? null : name.get(x) ?? x);
  const set = (v: Partial<typeof jobs.$inferInsert>) => db().update(jobs).set(v).where(eq(jobs.id, J)).run();
  const ran = (kind: RunKind, state: 'done' | 'superseded' = 'done') => db().insert(runs).values({ jobId: J, kind, state, outputJson: JSON.stringify(OUT[kind]), attempts: 1, createdAt: new Date(), finishedAt: new Date() }).run();
  return { add, gate, pipe, svc, J, of, nm, set, ran, name, id, job, matches, kinds, moved, stats, held, release, settled, progress };
}
type World = Awaited<ReturnType<typeof world>>;
const out = (w: World) => matchOutput(w.matches().at(-1))!;
/** Every look but none left to ask about, as if the user answered all of them while the match ran. */
const dismissAll = (w: World) => w.set({ notDuplicates: w.progress.get(w.matches()[0].id)!.map((l) => l.id) });

describe('one match pass, then one flag', () => {
  it('one pass: flag is the first asked look; top level mirrors it', async () => {
    const w = await world();
    const o = out(w);
    expect(o.looks!.filter((l) => l.exact || aiSame(l)).map((l) => w.nm(l.id))).toEqual(['807', '949', '983', '131']);
    expect([w.stats.calls.size, [...w.stats.calls.values()].every((n) => n === 1), w.stats.max]).toEqual([8, true, 3]);
    expect([w.nm(w.job().duplicateOf), o.copyOf, o.verdict, o.confidence, o.failed, o.checked.length]).toEqual(['807', null, 'different', 87, false, 8]);
    expect([OLD.parse(JSON.parse(w.matches()[0].outputJson!)).verdict, w.kinds()]).toEqual(['different', ['read:done', 'match:done']]);
  });

  it('a flag look the judge failed on is stored as failed', async () => {
    const w = await world({ verdicts: { 807: { verdict: 'maybe' as never, confidence: 1 } } });
    expect([w.nm(w.job().duplicateOf), out(w).failed, out(w).copyOf]).toEqual(['807', true, null]);
  });

  it('I5: an exact flag the AI called different 95 never moves; same 90 moves', async () => {
    const a = await world({ autoMin: 85, verdicts: { 807: { verdict: 'different', confidence: 95 } } });
    expect([a.job().status, a.moved()]).toEqual(['initialized', null]);
    await fresh();
    const b = await world({ autoMin: 85, verdicts: { 807: { verdict: 'same', confidence: 90 } } });
    expect([b.job().status, b.moved()]).toEqual(['done', b.matches()[0].id]);
    // same, but under the line: it waits
    await fresh();
    const c = await world({ autoMin: 85, verdicts: { 807: { verdict: 'same', confidence: 76 } } });
    expect([c.job().status, c.moved()]).toEqual(['initialized', null]);
  });

  it('a Re-apply job keeps the flag it has and never moves', async () => {
    for (const flagged of [false, true]) {
      await fresh();
      const w = await world({ hold: true, autoMin: 85, verdicts: { 807: { verdict: 'same', confidence: 90 } } });
      w.set({ applyAgainAt: new Date(), ...(!flagged && { duplicateOf: null }) });
      await w.release();
      expect([w.matches()[0].state, w.nm(w.job().duplicateOf), w.moved()]).toEqual(['done', flagged ? '807' : null, null]);
      expect(w.job().status).not.toBe('done');
    }
  });

  it('I8: a match on a Done job queues nothing after it', async () => {
    const w = await world({ autoMin: 85, verdicts: { 807: { verdict: 'same', confidence: 90 } } });
    expect(w.job().status).toBe('done');
    w.pipe.enqueue(w.J, 'match');
    await w.settled();
    expect(w.kinds()).toEqual(['read:done', 'match:done', 'match:done']);
  });

  // A moved copy's Done event names the run whose flag moved it: only the user's answers may change either.
  it.each([
    ['its original closed, another look comes first', (w: World) => { db().insert(statusEvents).values({ jobId: w.of('807'), toStatus: 'ingested', closedJson: '{}', at: new Date() }).run(); }],
    ['every look dismissed', (w: World) => { w.set({ notDuplicates: out(w).looks!.map((l) => l.id) }); }],
  ])('a match on a moved copy changes nothing of it: %s', async (_n, change) => {
    const w = await world({ autoMin: 85, verdicts: { 807: { verdict: 'same', confidence: 90 } } });
    const [run] = w.matches();
    const move = movedCopy(db(), w.J)!;
    expect([w.job().status, move.runId]).toEqual(['done', run.id]);
    change(w);
    w.pipe.enqueue(w.J, 'match');
    await w.settled();
    expect(w.matches().map((r) => r.state)).toEqual(['done', 'done']);
    expect([w.job().status, w.nm(w.job().duplicateOf), w.kinds()]).toEqual(['done', '807', ['read:done', 'match:done', 'match:done']]);
    expect(movedCopy(db(), w.J)).toEqual(move);
    expect(listedDup(db(), w.J)).toEqual({ eventId: move.eventId, runId: run.id }); // still waiting for its OK
    w.svc.dupAnswer(w.J, true, move.eventId);
    expect(listedDup(db(), w.J)).toBeNull(); // and the OK is found against the flag
  });

  it("I8: a legacy waiting copy plus run {kind:'match'} lists every look", async () => {
    const w = await world();
    db().update(runs).set({ outputJson: JSON.stringify({ copyOf: null, checked: [w.of('807')], failed: false, verdict: 'different', confidence: 87, reason: 'old' }) }).where(eq(runs.id, w.matches()[0].id)).run();
    w.pipe.enqueue(w.J, 'match');
    await w.settled();
    expect(out(w).looks).toHaveLength(8);
  });

  it("a stale attempt settling keeps the new claim's progress", async () => {
    const w = await world({ hold: true });
    const runId = w.matches()[0].id;
    w.pipe.stop();
    w.pipe.start();
    await w.settled();
    expect([w.matches()[0].attempts, w.pipe.progress(runId)?.length]).toEqual([2, 8]);
  });

  it('I4: a pause leaves the run queued with attempts 0, no output, progress dropped, nothing in flight', async () => {
    const w = await world({ hold: true, quotaOn: '983' });
    await w.settled();
    const r = w.matches()[0];
    expect([r.state, r.attempts, r.outputJson, w.pipe.state().aiPaused?.kind, w.pipe.progress(r.id), w.stats.inFlight]).toEqual(['queued', 0, null, 'ai_quota', undefined, 0]);
  });

  for (const mode of ['together', 'slots-busy', 'slots-busy-auto'] as const) it(`N2 ${mode}: two jobs of one company judged at once never flag each other`, async () => {
    const low: Said = { verdict: 'different', confidence: 40 };
    const w = await world({ ...(mode === 'slots-busy-auto' && { autoMin: 85 }), realFor: ['X1', 'Y1', ...(mode !== 'together' ? ['131', '807'] : [])], verdicts: { 977: low, 949: low, 131: low } });
    w.gate.hold = true;
    if (mode !== 'together') { w.pipe.enqueue(w.of('131'), 'match'); w.pipe.enqueue(w.of('807'), 'match'); await flush(); }
    const [x, y] = w.svc.create(['https://c1.example/job/X1', 'https://c1.example/job/Y1'], false).created.map((c) => c.id);
    w.name.set(x, 'X1'); w.id.set('X1', x); w.name.set(y, 'Y1'); w.id.set('Y1', y);
    for (let i = 0; i < 8; i++) { await flush(); await w.release(); }
    const [X, Y] = [x, y].map((id) => db().select().from(jobs).where(eq(jobs.id, id)).get()!);
    const done = db().select().from(runs).where(eq(runs.kind, 'match')).all().filter((r) => (r.jobId === x || r.jobId === y) && r.state === 'done');
    expect([done.length, X.duplicateOf !== null || Y.duplicateOf !== null]).toEqual([2, true]); // both judged: the arm is not vacuous
    expect(X.duplicateOf === y && Y.duplicateOf === x).toBe(false);
    if (mode === 'slots-busy-auto') expect(Y.duplicateOf).not.toBe(x);
  });

  it('a match may move a waiting flag', async () => {
    const w = await world({ hold: true });
    expect(w.nm(w.job().duplicateOf)).toBe('807');
    w.set({ notDuplicates: [w.of('807')] });
    await w.release();
    expect([w.nm(w.job().duplicateOf), w.nm(out(w).copyOf), w.kinds()]).toEqual(['949', '949', ['read:done', 'match:done']]);
  });

  it('a flag on a closed job is replaced by the next asked look', async () => {
    const w = await world({ hold: true });
    db().insert(statusEvents).values({ jobId: w.of('807'), toStatus: 'ingested', closedJson: '{}', at: new Date() }).run();
    await w.release();
    expect(w.nm(w.job().duplicateOf)).toBe('949');
  });

  it('a flag with no look is replaced by the flag rule', async () => {
    const w = await world({ hold: true });
    w.set({ duplicateOf: 99999 }); // a job this match did not list: past the cap, or gone
    await w.release();
    expect(w.nm(w.job().duplicateOf)).toBe('807');
  });

  it('a match past the 12 closest says so in the stored row', async () => {
    const w = await world();
    expect(out(w).capped).toBeUndefined();
    const more = ['901', '902', '903', '904', '905'];
    for (const n of more) { TITLES[n] = 'AI Engineer'; await w.add(n); }
    w.pipe.enqueue(w.J, 'match');
    await w.settled();
    expect([out(w).looks!.length, out(w).capped]).toEqual([12, true]);
  });

  it('a re-read clears a flag only the exact check set; a match that said same keeps it until a newer one says otherwise', async () => {
    // the re-read's own judge is held, so the flag read back is the read step's
    const reread = async (w: World) => { w.gate.hold = true; TITLES['977'] = 'Data Scientist'; try { w.pipe.enqueue(w.J, 'read'); await w.settled(); } finally { TITLES['977'] = 'AI Engineer'; } };
    const row = (w: World, o: object) => db().insert(runs).values({ jobId: w.J, kind: 'match', state: 'done', outputJson: JSON.stringify(o), attempts: 1, createdAt: new Date(), finishedAt: new Date() }).run();
    // 807 is flagged because it is the exact role; the AI called it different
    const exact = await world();
    await reread(exact);
    expect(db().select().from(runs).where(and(eq(runs.jobId, exact.J), eq(runs.kind, 'read'))).all()).toHaveLength(2);
    expect(exact.nm(exact.job().duplicateOf)).not.toBe('807');
    // 949 is flagged because the AI said same
    for (const [later, kept] of [[null, '949'], ['same', '949'], ['different', null], ['legacy', null], ['different, another call failed', null], ['legacy failed', '949']] as const) {
      await fresh();
      const w = await world({ hold: true });
      w.set({ notDuplicates: [w.of('807')] });
      await w.release();
      const other = w.of('949');
      const look = { id: other, exact: true, via: 'ai', verdict: later };
      // a row with looks says failed when any look went unchecked, and `checked` proves the flag's own call answered
      if (later?.startsWith('legacy')) row(w, { copyOf: null, checked: [other], failed: later === 'legacy failed' });
      else if (later) row(w, { copyOf: later === 'same' ? other : null, checked: [other], failed: later.endsWith('failed'), looks: [{ ...look, verdict: later === 'same' ? 'same' : 'different' }, { id: w.of('983'), exact: true, via: 'title', verdict: null }] });
      await reread(w);
      expect([later, w.nm(w.job().duplicateOf)]).toEqual([later, kept]);
    }
  });

  // Backlog 235: a re-read never clears or moves a finished copy's flag, so the Undo of the Same still finds it.
  const reread = async (w: World, title: string) => {
    w.gate.hold = true; TITLES['977'] = title; // the re-read's own judge is held, so what is read back is the read step's
    try { w.svc.run(w.J, 'read'); await w.settled(); } finally { TITLES['977'] = 'AI Engineer'; }
  };

  it('a copy finished by Same keeps its flag when it is read again under a role that names no other job', async () => {
    const w = await world();
    w.svc.sameCopy(w.J); // done, a copy of 807: the exact check named it, the judge called it different
    expect([w.nm(w.job().duplicateOf), w.job().status]).toEqual(['807', 'done']);
    await reread(w, 'Data Scientist');
    expect([w.nm(w.job().duplicateOf), w.job().status]).toEqual(['807', 'done']);
    await w.release(); // the match the re-read queued: past the Inbox it never moves or clears a flag
    expect(w.nm(w.job().duplicateOf)).toBe('807');
  });

  it("a copy finished by Same keeps its flag when it is read again under another job's exact role", async () => {
    const w = await world();
    w.svc.sameCopy(w.J);
    await reread(w, 'Senior AI Engineer'); // 723's role: on a copy still waiting the exact check would name it
    expect([w.nm(w.job().duplicateOf), w.job().status]).toEqual(['807', 'done']);
    await w.release();
  });

  it('control: a copy still waiting clears its flag, or moves it to the exact role, on a re-read', async () => {
    const w = await world();
    await reread(w, 'Data Scientist'); // no other job names this role: the flag the exact check set is cleared
    expect([w.nm(w.job().duplicateOf), w.job().status]).toEqual([null, 'initialized']);
    await fresh();
    const b = await world();
    await reread(b, 'Senior AI Engineer'); // 723's role: the exact check names it
    expect([b.nm(b.job().duplicateOf), b.job().status]).toEqual(['723', 'initialized']);
  });

  it('the Undo of the Same still works after a re-read: a waiting copy again, with its flag', async () => {
    const w = await world();
    const { eventId } = w.svc.sameCopy(w.J);
    await reread(w, 'Data Scientist');
    w.svc.undoMove(w.J, eventId); // refused while the flag is gone: nothing queued and no way on
    expect([w.nm(w.job().duplicateOf), w.job().status]).toEqual(['807', 'initialized']);
  });

  it('logs match-done once with { jobId, runId, flag, asked, failed, ms }', async () => {
    const log = vi.spyOn(Logger.prototype, 'log');
    const w = await world({ hold: true });
    await new Promise((r) => setTimeout(r, 60)); // a judge that takes a while: ms counts from the claim
    await w.release();
    const done = log.mock.calls.map((c) => c[0] as unknown as Record<string, unknown>).filter((e) => e.event === 'match-done' && e.jobId === w.J);
    expect(done).toEqual([{ event: 'match-done', jobId: w.J, runId: w.matches()[0].id, flag: w.of('807'), asked: ['807', '949', '983', '131'].map((n) => w.of(n)), failed: false, ms: expect.any(Number) }]);
    expect(done[0].ms).toBeGreaterThanOrEqual(50);
  });
});

describe('a pair answered on one job is answered on both', () => {
  const low: Said = { verdict: 'different', confidence: 60 };
  /** 984 (A) and 985 (B), same title, both read; A's Check again lists B. `mid`: B's match is still running when the pair is made. */
  const pair = async (mid: boolean) => {
    TITLES['984'] = TITLES['985'] = 'AI Engineer';
    const w = await world({ realFor: ['984', '985'], verdicts: { 984: low, 985: low } });
    await w.add('984');
    w.gate.hold = mid;
    await w.add('985');
    const [a, b] = [w.of('984'), w.of('985')];
    w.pipe.enqueue(a, 'match');
    await w.settled();
    const finish = async () => { w.gate.hold = false; await w.release(); await w.settled(); };
    const row = (id: number) => db().select().from(jobs).where(eq(jobs.id, id)).get()!;
    const look = () => w.svc.detail(b).looks!.find((l) => l.job.id === a);
    const offered = () => { const l = look(); return [!!l?.canSame, !!l?.canDifferent]; };
    /** Different on each flag of B in turn, as its card asks them. */
    const walk = () => {
      for (let n = 0; n < 12 && row(b).duplicateOf !== null; n++) {
        expect(row(b).duplicateOf).not.toBe(a);
        w.svc.notDuplicate(b, [row(b).duplicateOf!]);
      }
      return row(b).duplicateOf;
    };
    return { w, a, b, finish, row, look, offered, walk };
  };

  it.each([['B\'s match runs after the answer', true], ['B\'s match ran before it', false]] as const)('%s: B is never flagged against A, nor offers it', async (_n, mid) => {
    const p = await pair(mid);
    p.w.svc.notDuplicate(p.a, [p.b]);
    await p.finish();
    expect(p.look()).toBeDefined(); // B's match did list A: the arm is not vacuous
    expect(p.offered()).toEqual([false, false]);
    for (const act of [() => p.w.svc.notDuplicate(p.b, [p.a]), () => p.w.svc.sameCopy(p.b, p.a)]) expect(act).toThrow(ConflictException);
    expect(p.walk()).toBeNull();
  });

  it('a pair dismissed before the list (not_duplicate_of) counts too', async () => {
    const p = await pair(false);
    db().update(jobs).set({ notDuplicateOf: p.b }).where(eq(jobs.id, p.a)).run();
    expect(p.offered()).toEqual([false, false]);
    expect(p.walk()).toBeNull();
  });

  it('the Undo of A\'s Different gives B its look of A back', async () => {
    const p = await pair(false);
    expect(p.offered()).toEqual([true, true]);
    p.w.svc.notDuplicate(p.a, [p.b]);
    p.w.svc.undoNotDuplicate(p.a, [p.b]);
    expect(p.offered()).toEqual([true, true]);
  });
});

// The judge's call on 723 failed, and the user answered Different about 977 on 723's card: the pair is closed, so nothing is left unchecked.
describe('a failed look the other job already answered', () => {
  // Under another title than every look-alike, so only the AI's verdicts could flag it.
  beforeEach(() => { TITLES['977'] = 'Data Platform Lead'; });
  afterEach(() => { TITLES['977'] = 'AI Engineer'; });
  const low: Said = { verdict: 'different', confidence: 60 };
  const bad = { verdict: 'bogus' as never, confidence: 1 };
  const verdicts = { 131: low, 723: bad, 743: low, 748: low, 756: low, 807: low, 949: low, 983: low };
  const answeredThere = (w: World) => db().update(jobs).set({ notDuplicates: [w.J] }).where(eq(jobs.id, w.of('723'))).run();
  const said = (w: World) => [w.svc.detail(w.J).matchFailed, w.svc.list().jobs.find((j) => j.id === w.J)!.matchFailed];

  it('the card shows no failure for it, and Check again makes no call about it', async () => {
    const w = await world({ verdicts });
    expect([w.job().duplicateOf, w.job().status, ...said(w)]).toEqual([null, 'ingested', true, true]);
    answeredThere(w);
    expect(said(w)).toEqual([false, false]);
    const calls = w.stats.calls.get('723');
    w.pipe.enqueue(w.J, 'match');
    await w.settled();
    expect([w.stats.calls.get('723'), ...said(w)]).toEqual([calls, false, false]);
  });

  it('answered while the match runs: the run does not say it failed', async () => {
    const w = await world({ verdicts, hold: true });
    answeredThere(w);
    w.gate.hold = false;
    await w.release();
    await w.settled();
    expect([w.stats.calls.get('723')! > 0, w.job().status, out(w).failed]).toEqual([true, 'ingested', false]);
  });
});

// A row stored before `looks` showed the flag alone: the research step's exact check may not ask about the others it then left out.
describe('a legacy match row, once research has named the company', () => {
  const legacy = async () => {
    const w = await world({ client: true });
    db().update(runs).set({ outputJson: JSON.stringify({ copyOf: null, checked: [w.of('807')], failed: false, verdict: 'different', confidence: 87, reason: 'old' }) }).where(eq(runs.id, w.matches()[0].id)).run();
    const no = async () => { w.svc.notDuplicate(w.J); await w.settled(); };
    return { w, no };
  };

  it('asks about no job there before the card: it carries on', async () => {
    const { w, no } = await legacy();
    await no();
    expect([w.job().duplicateOf, w.matches().length, w.job().status]).toEqual([null, 1, 'ingested']);
  });

  it('still asks about a same-title job added since', async () => {
    const { w, no } = await legacy();
    await new Promise((r) => setTimeout(r, 5));
    TITLES['985'] = 'AI Engineer';
    await w.add('985');
    await no();
    // one new card, which lists every look-alike, the new one among them
    expect([w.matches().length, out(w).looks!.map((l) => w.nm(l.id)).includes('985'), w.job().status, w.job().duplicateOf !== null]).toEqual([2, true, 'initialized', true]);
  });
});

describe('nothing left to ask when the match ends', () => {
  const after = async (before: (w: World) => void) => {
    const w = await world({ hold: true });
    before(w);
    dismissAll(w);
    await w.release();
    expect([w.job().duplicateOf, out(w).copyOf, out(w).failed]).toEqual([null, null, false]);
    return w;
  };
  const added = (w: World) => db().select().from(runs).where(eq(runs.jobId, w.J)).orderBy(runs.id).all().map((r) => r.kind);

  it('no step since the read: the screen', async () => {
    const w = await after(() => undefined);
    expect([w.kinds(), w.job().status]).toEqual([['read:done', 'match:done', 'screen:done', 'research:done', 'score:done'], 'ingested']);
  });

  it('every step already ran: the job goes to the Inbox', async () => {
    const w = await after((w) => { w.ran('screen'); w.ran('research'); w.ran('score'); });
    expect([w.job().status, w.kinds()]).toEqual(['ingested', ['read:done', 'match:done', 'screen:done', 'research:done', 'score:done']]);
    expect(added(w).filter((k) => k === 'posts')).toHaveLength(1); // the posts search the research owed
  });

  it('a job already past the check is not carried on, whatever steps are missing, and keeps its flag', async () => {
    const w = await world({ hold: true });
    w.ran('screen');
    w.set({ status: 'ingested' });
    dismissAll(w);
    await w.release();
    expect([w.nm(w.job().duplicateOf), w.kinds()]).toEqual(['807', ['read:done', 'match:done', 'screen:done']]);
  });

  it('a screen since the read: the chain goes on from the missing step, no second screen', async () => {
    const w = await after((w) => w.ran('screen'));
    expect([w.kinds(), w.job().status]).toEqual([['read:done', 'match:done', 'screen:done', 'research:done', 'score:done'], 'ingested']);
  });

  it('a cut refresh is carried on as a refresh', async () => {
    const w = await after((w) => {
      w.ran('screen');
      db().insert(runs).values({ jobId: w.J, kind: 'research', state: 'superseded', intent: 'refresh', attempts: 1, createdAt: new Date() }).run();
    });
    expect(db().select().from(runs).where(and(eq(runs.jobId, w.J), eq(runs.kind, 'research'))).orderBy(runs.id).all().map((r) => [r.state, r.intent])).toEqual([['superseded', 'refresh'], ['done', 'refresh']]);
  });

  it('a newest screen that was cut counts as none: the screen runs again', async () => {
    const w = await after((w) => { w.ran('screen'); w.ran('screen', 'superseded'); });
    expect(w.kinds()).toEqual(['read:done', 'match:done', 'screen:done', 'screen:superseded', 'screen:done', 'research:done', 'score:done']);
  });
});

// The answers on a waiting copy (design §4 Answers).
describe('answers on a waiting copy', () => {
  const answers = (w: World) => db().select().from(duplicateAnswers).where(eq(duplicateAnswers.jobId, w.J)).orderBy(duplicateAnswers.id).all();
  const no = (w: World, ...n: string[]) => w.svc.notDuplicate(w.J, n.map(w.of));
  const undo = (w: World, ...n: string[]) => w.svc.undoNotDuplicate(w.J, n.map(w.of));
  const dis = (w: World) => dismissedOf(w.job()).map(w.nm);
  const state = (w: World) => ({ flag: w.nm(w.job().duplicateOf), dis: dis(w).sort(), status: w.job().status, answers: answers(w).length });
  const carried = (w: World) => w.kinds().includes('score:done') && w.moved() === null;
  const refused = (act: () => unknown) => {
    let thrown: unknown;
    try { act(); } catch (e) { thrown = e; }
    expect(thrown).toBeInstanceOf(ConflictException);
    expect((thrown as ConflictException).getResponse()).toEqual({ statusCode: 409, message: copy.copies.listChanged, error: 'Conflict' });
  };
  // I1: no answer path ever queues a match: each world has the one its read queued, unless an arm asks for another.
  const oneMatch = (w: World) => expect(w.matches()).toHaveLength(1);

  it('R1b: rows Different in turn walk the asked list and never re-ask', async () => {
    const w = await world();
    const flags: unknown[] = [];
    for (const n of ['807', '949', '983', '131']) {
      expect(w.kinds()).toEqual(['read:done', 'match:done']); // stopped while a look is left to ask: nothing carries on
      no(w, n);
      await w.settled();
      flags.push(w.nm(w.job().duplicateOf));
    }
    expect([flags, carried(w), answers(w).map((a) => [w.nm(a.otherId), a.same, a.runId])]).toEqual([['949', '983', '131', null], true, ['807', '949', '983', '131'].map((n) => [n, false, w.matches()[0].id])]);
    oneMatch(w);
  });

  it('R2: bulk, every id in one call; an id never shown is a 409 and changes nothing', async () => {
    const w = await world();
    const before = state(w);
    refused(() => w.svc.notDuplicate(w.J, [w.J]));
    expect(state(w)).toEqual(before);
    // one unknown id beside shown ones is skipped, not fatal
    w.svc.notDuplicate(w.J, [w.J, ...out(w).looks!.map((l) => l.id), 99999]);
    await w.settled();
    expect([w.job().duplicateOf, carried(w), dis(w).length, answers(w).length]).toEqual([null, true, 8, 8]);
    oneMatch(w);
  });

  it('an other-title look the AI is not sure of is taken by Different from all, and recorded', async () => {
    const w = await world({ verdicts: { 723: { verdict: 'unsure' as never, confidence: 40 } } });
    const can = w.svc.detail(w.J).looks!.filter((l) => l.canDifferent).map((l) => l.job.id);
    expect(can).toContain(w.of('723'));
    w.svc.notDuplicate(w.J, can);
    expect(answers(w).map((a) => a.otherId)).toContain(w.of('723'));
  });

  it('a no-body Different on several open looks is a 409', async () => {
    const w = await world();
    const before = state(w);
    refused(() => w.svc.notDuplicate(w.J));
    expect(state(w)).toEqual(before);
  });

  it('a repeated row Different is a 409 and writes no second answer row', async () => {
    const w = await world();
    no(w, '949');
    const before = state(w);
    refused(() => no(w, '949'));
    expect(state(w)).toEqual(before);
    expect([before.flag, before.answers]).toEqual(['807', 1]);
  });

  it('a look closed since the match is no longer asked; a flag on a closed job can still be taken off', async () => {
    const w = await world();
    const close = (n: string) => db().insert(statusEvents).values({ jobId: w.of(n), toStatus: 'ingested', closedJson: '{}', at: new Date() }).run();
    close('949');
    refused(() => no(w, '949'));
    no(w, '807');
    expect(w.nm(w.job().duplicateOf)).toBe('983');
    close('983');
    no(w, '983');
    expect(w.nm(w.job().duplicateOf)).toBe('131');
  });

  it('a job that has flagged this one is not answerable', async () => {
    const w = await world();
    db().update(jobs).set({ duplicateOf: w.J }).where(eq(jobs.id, w.of('949'))).run();
    refused(() => no(w, '949'));
  });

  it('a moved copy is read from its move run, whatever matched since', async () => {
    const w = await world({ autoMin: 85, verdicts: { 807: { verdict: 'same', confidence: 90 } } });
    const [move] = w.matches();
    w.set({ notDuplicates: [w.of('949')] });
    w.pipe.enqueue(w.J, 'match');
    await w.settled();
    const seen = w.svc.looksOf(w.J);
    expect([seen.runId, seen.live, seen.looks.map((l) => w.nm(l.id)).includes('949')]).toEqual([move.id, false, true]);
  });

  it('an Undo that takes the job out of the Inbox tells the left-Inbox hooks', async () => {
    const w = await world();
    const left: number[] = [];
    w.svc.onLeftInbox((id) => left.push(id));
    w.svc.notDuplicate(w.J, out(w).looks!.map((l) => l.id));
    await w.settled();
    undo(w, '807');
    await w.settled();
    expect([w.job().status, left]).toEqual(['initialized', [w.J]]);
  });

  it('R4: a row Different while checking moves the flag over progress and carries nothing on; completion applies the rule', async () => {
    const w = await world({ hold: true });
    no(w, '807');
    await w.settled();
    expect([w.nm(w.job().duplicateOf), w.kinds()]).toEqual(['949', ['read:done', 'match:running']]);
    await w.release();
    expect([w.nm(w.job().duplicateOf), w.kinds(), w.job().status]).toEqual(['949', ['read:done', 'match:done'], 'initialized']);
    oneMatch(w);
  });

  it('N3: answers while the match is queued use the flag alone and carry nothing on', async () => {
    const w = await world({ hold: true, quotaOn: '983' }); // the pause leaves the run queued with no progress
    await w.settled();
    refused(() => no(w, '949')); // nothing but the flag is listed yet
    no(w, '807');
    expect([w.job().duplicateOf, w.kinds(), answers(w).map((a) => a.runId)]).toEqual([null, ['read:done', 'match:queued'], [w.matches()[0].id]]);
  });

  for (const mid of [true, false]) {
    it(mid ? 'N1, N8: every look answered mid-run after screen and research: completion queues the score (I2)' : 'N1b: the same answers with no match running carry on to the score', async () => {
      const w = await world({ hold: mid });
      w.ran('screen');
      w.ran('research');
      // under a running match the flag walks the same-title looks, which have no verdict yet
      w.svc.notDuplicate(w.J, ['807', '949', '983', '131', '723', '743', '748', '756'].map(w.of));
      if (mid) {
        expect(w.kinds()).toEqual(['read:done', 'match:running', 'screen:done', 'research:done']);
        await w.release();
      }
      await w.settled();
      expect([w.job().duplicateOf, w.job().status, w.kinds()]).toEqual([null, 'ingested', ['read:done', 'match:done', 'screen:done', 'research:done', 'score:done']]);
      oneMatch(w);
    });
  }

  it.each([[['807', '949', '983', '131']], [['131', '983', '949', '807']]])('R5 / I6: Undo in the order %j restores exactly', async (order) => {
    const w = await world();
    const seen = [state(w)];
    for (const n of ['807', '949', '983', '131']) { no(w, n); seen.push(state(w)); }
    await w.settled(); // carried on to the Inbox
    expect(w.job().status).toBe('ingested');
    for (const n of order) { undo(w, n); await w.settled(); }
    expect(state(w)).toEqual(seen[0]);
    oneMatch(w);
  });

  it('Undo of several at once restores them all, skipping an id that is no Different; with none left it is a 409', async () => {
    const w = await world();
    const before = state(w);
    no(w, '807', '949');
    const after = state(w);
    refused(() => undo(w, '983', '131'));
    expect(state(w)).toEqual(after);
    undo(w, '949', '807', '983');
    expect(state(w)).toEqual(before);
  });

  it('Different from all with a look closed in flight: the Undo sends the same ids and restores the rest', async () => {
    const w = await world();
    const before = state(w);
    const all = out(w).looks!.map((l) => l.id);
    db().insert(statusEvents).values({ jobId: w.of('949'), toStatus: 'ingested', closedJson: '{}', at: new Date() }).run();
    w.svc.notDuplicate(w.J, all); // the closed one is skipped
    w.svc.undoNotDuplicate(w.J, all);
    expect(state(w)).toEqual(before);
  });

  it('Different from all after another window answered one look: its Undo keeps that answer', async () => {
    const w = await world();
    const all = out(w).looks!.map((l) => w.nm(l.id) as string);
    no(w, '949'); // the other window
    const after = state(w);
    const sent = no(w, ...all) as { others?: number[] } | undefined; // stale: still lists 949
    w.svc.undoNotDuplicate(w.J, sent?.others ?? all.map(w.of)); // the toast's Undo: what the answer says it applied
    expect(state(w)).toEqual(after);
  });

  it('R6 / I6: Undo while checking restarts the match, which finishes', async () => {
    const w = await world({ hold: true });
    no(w, '807');
    undo(w, '807');
    expect([w.nm(w.job().duplicateOf), w.kinds(), dis(w), answers(w)]).toEqual(['807', ['read:done', 'match:superseded', 'match:queued'], [], []]);
    await w.settled();
    await w.release();
    expect([w.matches().map((r) => r.state), w.nm(w.job().duplicateOf)]).toEqual([['superseded', 'done'], '807']);
  });

  it('N7: Undo ids must be dismissed pairs, and their newest answer a Different (409)', async () => {
    const w = await world();
    refused(() => undo(w, '949'));
    no(w, '949');
    db().insert(duplicateAnswers).values({ jobId: w.J, runId: w.matches()[0].id, otherId: w.of('949'), same: true, at: new Date() }).run();
    refused(() => undo(w, '949'));
    expect([dis(w), answers(w).length]).toEqual([['949'], 2]);
  });

  it('N9: Undo does not restore a dismissed job that has since flagged this one', async () => {
    const w = await world();
    no(w, '807');
    db().update(jobs).set({ duplicateOf: w.J }).where(eq(jobs.id, w.of('807'))).run();
    undo(w, '807');
    expect([w.nm(w.job().duplicateOf), dis(w)]).toEqual(['949', []]);
  });

  it('Undo of an Inbox job flagged before the answer puts the flag back and leaves it in the Inbox', async () => {
    const w = await world();
    w.set({ status: 'ingested', statusChangedAt: new Date(0) });
    db().insert(statusEvents).values({ jobId: w.J, fromStatus: 'initialized', toStatus: 'ingested', at: new Date(Date.now() - 3_600_000) }).run();
    no(w, '807');
    undo(w, '807');
    expect([w.nm(w.job().duplicateOf), w.job().status]).toEqual(['807', 'ingested']);
  });

  it('an Undo slower than the window is refused for every id', async () => {
    const w = await world();
    no(w, '807');
    db().update(duplicateAnswers).set({ at: new Date(Date.now() - 10 * 60_000 - 1000) }).run();
    no(w, '949');
    expect(() => undo(w, '949', '807')).toThrow('Too late to undo that.');
    expect(dis(w)).toEqual(['807', '949']);
  });

  it('Undo is refused on an archived job and on one with Apply anyway on', async () => {
    const w = await world();
    no(w, '807');
    for (const [on, off] of [[{ archivedAt: new Date() }, { archivedAt: null }], [{ applyAgainAt: new Date() }, { applyAgainAt: null }]]) {
      w.set(on);
      expect(() => undo(w, '807')).toThrow(copy.rejected.undoRefused);
      w.set(off);
    }
    expect([dis(w), answers(w).length]).toEqual([['807'], 1]);
  });

  it('an Undo after a later match left the dismissed job out reads its look from the answer: an AI-different one is not asked again', async () => {
    const w = await world();
    no(w, '723');
    w.pipe.enqueue(w.J, 'match');
    await w.settled();
    no(w, '807', '949', '983', '131');
    await w.settled();
    undo(w, '723');
    expect([w.job().duplicateOf, w.job().status, dis(w).includes('723')]).toEqual([null, 'ingested', false]);
  });

  it('an Undo while a Check again is out leaves an arrived job where it is', async () => {
    const w = await world();
    w.svc.notDuplicate(w.J, out(w).looks!.map((l) => l.id));
    await w.settled();
    w.pipe.pauseAi('ai_quota', 'test');
    w.pipe.enqueue(w.J, 'match'); // queued
    undo(w, '807');
    expect([w.nm(w.job().duplicateOf), w.job().status, w.matches().at(-1)!.state]).toEqual(['807', 'ingested', 'queued']);
  });

  it('R7: Same on a dismissed look, or on an AI-different other-title look, is a 409', async () => {
    const w = await world();
    no(w, '949');
    const before = state(w);
    for (const n of ['949', '723']) refused(() => w.svc.sameCopy(w.J, w.of(n)));
    expect(state(w)).toEqual(before);
  });

  it('Same on a row names that job: the flag, the move and the answer row are all about it', async () => {
    const w = await world();
    db().insert(duplicateAnswers).values({ jobId: w.J, runId: w.matches()[0].id, otherId: w.of('983'), same: true, at: new Date() }).run(); // answered already
    w.svc.sameCopy(w.J, w.of('983'));
    expect([w.nm(w.job().duplicateOf), w.job().status, answers(w).map((a) => [w.nm(a.otherId), a.same])]).toEqual(['983', 'done', [['983', true]]]);
    oneMatch(w);
  });

  it('976 legacy shape: a no-body Different carries on and queues no match', async () => {
    const w = await world();
    db().update(runs).set({ outputJson: JSON.stringify({ copyOf: null, checked: [w.of('807')], failed: false, verdict: 'different', confidence: 87, reason: 'old' }) }).where(eq(runs.id, w.matches()[0].id)).run();
    w.svc.notDuplicate(w.J);
    await w.settled();
    expect([w.job().duplicateOf, carried(w), answers(w).map((a) => w.nm(a.otherId))]).toEqual([null, true, ['807']]);
    oneMatch(w);
  });

  it('a job blocked with no flag: Different dismisses the blocking job with no answer row, and its Undo gives the block back', async () => {
    const w = await world();
    w.svc.setStatus(w.of('807'), 'applied', 'user');
    db().delete(runs).where(and(eq(runs.jobId, w.J), eq(runs.kind, 'match'))).run();
    w.set({ duplicateOf: null });
    const blocked = () => w.nm(w.svc.detail(w.J).blockedBy?.id);
    expect(blocked()).toBe('807');
    refused(() => no(w, '949')); // a named id nobody showed is not the blocking job
    w.svc.notDuplicate(w.J);
    expect([dis(w), answers(w), blocked()]).toEqual([['807'], [], null]);
    undo(w, '807');
    expect([dis(w), blocked(), w.nm(w.job().duplicateOf), w.job().status]).toEqual([[], '807', '807', 'initialized']);
  });

  // A finished copy with no flag: a read no longer clears one (backlog 235), so it is set here.
  it.each([['an applied copy', true], ['no open look', false]] as const)('finished by Same with no flag, %s: a no-body Different is a 409, nothing written', async (_, applied) => {
    const w = await world();
    w.svc.sameCopy(w.J);
    w.set({ duplicateOf: null }); // the flag gone: what a read used to leave behind
    if (applied) w.svc.setStatus(w.of('807'), 'applied', 'user'); // an applied copy: the job it could be blocked by
    else w.set({ notDuplicates: [...w.name.keys()].filter((id) => id !== w.J) }); // no open look, no blocking job
    expect([w.job().duplicateOf, w.job().status]).toEqual([null, 'done']);
    const before = [w.job(), answers(w)];
    refused(() => w.svc.notDuplicate(w.J));
    expect([w.job(), answers(w)]).toEqual(before);
  });

  it('I7: a Different on a known post marks the post removed, AI looks beside it do not; its Undo brings it back', async () => {
    const w = await world({ hold: true });
    const key = (urlKey('https://c1.example/job/977') as { key: string }).key;
    for (const n of ['756', '949']) db().insert(jobPosts).values({ jobId: w.of(n), url: 'https://c1.example/job/977', urlKey: key, site: 'Board', employer: false, confidence: 82, createdAt: new Date(0) }).run();
    await w.release();
    w.gate.hold = false;
    w.pipe.enqueue(w.J, 'match'); // the known post is now a look
    await w.settled();
    const post = () => db().select().from(jobPosts).all().map((p) => [w.nm(p.jobId), p.removedBy]);
    const known = w.nm(out(w).looks!.find((l) => l.via === 'post')!.id) as string;
    const other = known === '756' ? '949' : '756';
    no(w, known, other);
    expect(post()).toEqual([['756', known === '756' ? 'answer' : null], ['949', known === '949' ? 'answer' : null]]);
    undo(w, known, other);
    expect(post()).toEqual([['756', null], ['949', null]]);
  });

  it('I6: 300 random Different/Undo sequences: the job row always equals settle(looks, dismissed)', async () => {
    const w = await world();
    const { looks } = w.svc.looksOf(w.J);
    const start = state(w);
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const some = (xs: number[]) => { const picked = xs.filter(() => !rnd(3)); return picked.length ? picked : [xs[rnd(xs.length)]]; };
    const check = () => {
      const flag = settle(looks, { dismissed: dismissedOf(w.job()), ...settleRows(db(), w.J), held: null, aiMoved: false }).flag?.id ?? null;
      expect(w.job().duplicateOf).toBe(flag);
      expect(dismissedOf(w.job())).not.toContain(w.job().duplicateOf);
    };
    for (let i = 0; i < 300; i++) {
      const gone = dismissedOf(w.job());
      const open = looks.map((l) => l.id).filter((x) => !gone.includes(x));
      if (open.length && (!gone.length || rnd(2))) w.svc.notDuplicate(w.J, some(open));
      else w.svc.undoNotDuplicate(w.J, some(gone));
      check();
      if (!(i % 25)) await w.settled();
    }
    await w.settled();
    if (dismissedOf(w.job()).length) w.svc.undoNotDuplicate(w.J, dismissedOf(w.job()));
    expect(state(w)).toEqual(start);
    oneMatch(w);
  });
});

// The real run's job 977 card: one listed look (the flag) and six judged different. A tab loaded before the card named its jobs sends none.
describe('a Different with no body, one look asked beside six judged different', () => {
  const no = { verdict: 'different', confidence: 95 } as const;
  const REAL = { titles: { 949: 'Applied AI Engineer' }, skip: ['983'], verdicts: { 807: no, 949: no, 131: no } };
  const ALL = ['807', '949', '131', '723', '743', '748', '756'];

  it('dismisses the flag alone', async () => {
    const w = await world(REAL);
    expect([out(w).looks!.length, settle(out(w).looks!, { dismissed: [], ...settleRows(db(), w.J), held: w.of('807'), aiMoved: false }).asked.map((l) => w.nm(l.id))]).toEqual([7, ['807']]);
    w.svc.notDuplicate(w.J);
    await w.settled();
    expect([w.job().notDuplicates!.map(w.nm), w.job().duplicateOf, w.matches().length]).toEqual([['807'], null, 1]);
  });

  it('naming all seven dismisses them and carries on, with no new match', async () => {
    const w = await world(REAL);
    expect(w.svc.notDuplicate(w.J, ALL.map(w.of))!.others.map(w.nm).sort()).toEqual([...ALL].sort());
    await w.settled();
    expect([w.job().notDuplicates!.length, w.matches().length]).toEqual([7, 1]);
    expect(w.kinds()).toContain('screen:done');
  });

  it('with two looks asked it is still a 409', async () => {
    const w = await world({ ...REAL, titles: {} });
    expect(() => w.svc.notDuplicate(w.J)).toThrow(ConflictException);
    expect(w.job().notDuplicates).toBeNull();
  });

  it('on a moved copy too, and the Undo with no body takes it back', async () => {
    const w = await world({ ...REAL, autoMin: 85, verdicts: { ...REAL.verdicts, 807: { verdict: 'same', confidence: 90 } } });
    const eventId = movedCopy(db(), w.J)!.eventId;
    w.svc.notDuplicate(w.J);
    expect(w.job().notDuplicates!.map(w.nm)).toEqual(['807']);
    w.svc.undoDupAnswer(w.J, eventId);
    expect([w.job().status, w.nm(w.job().duplicateOf), w.job().notDuplicates]).toEqual(['done', '807', null]);
  });

  const MOVED = { ...REAL, autoMin: 85, verdicts: { ...REAL.verdicts, 807: { verdict: 'same', confidence: 90 } as const } };
  const seen = (w: World) => [w.job().status, w.nm(w.job().duplicateOf), (w.job().notDuplicates ?? []).map(w.nm).sort(), db().select().from(duplicateAnswers).where(eq(duplicateAnswers.jobId, w.J)).orderBy(duplicateAnswers.id).all().map((a) => w.nm(a.otherId))] as const;

  it('the flag\'s job closed since the move: the Undo with no body still takes the Different back', async () => {
    const w = await world(MOVED);
    const eventId = movedCopy(db(), w.J)!.eventId;
    const before = seen(w);
    db().insert(statusEvents).values({ jobId: w.of('807'), toStatus: 'ingested', closedJson: '{}', at: new Date() }).run();
    w.svc.notDuplicate(w.J);
    expect(seen(w)[3]).toEqual(['807']);
    w.svc.undoDupAnswer(w.J, eventId);
    expect(seen(w)).toEqual(before);
  });

  it('an old tab\'s Undo with two looks open is a 409 and changes nothing', async () => {
    const w = await world(MOVED);
    const eventId = movedCopy(db(), w.J)!.eventId;
    w.svc.dupAnswer(w.J, false, eventId, ALL.slice(0, -1).map(w.of)); // one look left unanswered, and the newest answer to take back
    const before = seen(w);
    expect(() => w.svc.undoDupAnswer(w.J, eventId)).toThrow(expect.objectContaining({ status: 409 }));
    expect(seen(w)).toEqual(before);
  });

  it('with only the look to take back open, the Undo with no body takes it, asked or not', async () => {
    const w = await world(MOVED);
    const eventId = movedCopy(db(), w.J)!.eventId;
    w.svc.dupAnswer(w.J, false, eventId, ALL.map(w.of));
    const rows = seen(w)[3];
    w.svc.undoDupAnswer(w.J, eventId);
    expect(seen(w)[3]).toEqual(rows.slice(0, -1));
    expect(seen(w)[2]).toHaveLength(ALL.length - 1);
  });
});

describe('answers on a moved copy', () => {
  // Asked: 807 (the flag), 949, 983 (same title), 131.
  const MOVED = { autoMin: 85, verdicts: { 807: { verdict: 'same', confidence: 90 } as const, 949: { verdict: 'same', confidence: 90 } as const } };
  const ASKED = ['807', '949', '983', '131'];
  const moved = async (o: Parameters<typeof world>[0] = MOVED) => {
    const w = await world(o);
    const ev = db().select().from(statusEvents).where(eq(statusEvents.jobId, w.J)).orderBy(desc(statusEvents.id)).get()!.id;
    expect([w.job().status, w.nm(w.job().duplicateOf), w.moved()]).toEqual(['done', '807', w.matches()[0].id]);
    return { ...w, ev };
  };
  type Moved = Awaited<ReturnType<typeof moved>>;
  const rows = (w: World) => db().select().from(duplicateAnswers).where(eq(duplicateAnswers.jobId, w.J)).orderBy(duplicateAnswers.id).all();
  const state = (w: World) => [w.job().status, w.nm(w.job().duplicateOf), dismissedOf(w.job()).map(w.nm).sort(), rows(w).map((r) => w.nm(r.otherId))];
  const no = (w: Moved, ...n: string[]) => w.svc.dupAnswer(w.J, false, w.ev, n.map(w.of));
  const undo = (w: Moved, ...n: string[]) => w.svc.undoDupAnswer(w.J, w.ev, n.length ? n.map(w.of) : undefined);
  // A sure copy waits folded into its original (backlog 289); one the app is not sure of stays in Copies, with its count of looks.
  const listed = (w: Moved) => {
    const l = w.svc.list();
    return [...(l.folded ?? []).filter((d) => d.waiting).map((d) => [w.nm(d.jobId), w.nm(d.into.id), 'folded']), ...(l.duplicates ?? []).map((d) => [w.nm(d.jobId), w.nm(d.dupOf), d.looks])];
  };
  const refused = (w: World, act: () => unknown, status: number) => {
    const before = [state(w), w.kinds()];
    expect(act).toThrow(expect.objectContaining({ status }));
    expect([state(w), w.kinds()]).toEqual(before);
  };

  it('I9: a row Different on the flag keeps it moved, listed, flagged to the next asked look; no-body goes the same way', async () => {
    const w = await moved();
    expect(listed(w)).toEqual([['977', '807', 'folded']]);
    no(w, '807');
    await w.settled();
    expect([state(w), listed(w)]).toEqual([['done', '949', ['807'], ['807']], [['977', '949', 3]]]); // the dismissed one is not counted
    w.svc.notDuplicate(w.J, [w.of('949')]); // the card's button on a moved copy
    expect([state(w), w.kinds(), w.matches().length]).toEqual([['done', '983', ['807', '949'], ['807', '949']], ['read:done', 'match:done'], 1]);
  });

  it('N5: a row Different on a non-flag look keeps the flag; its Undo restores the pair', async () => {
    const w = await moved();
    no(w, '949');
    expect(state(w)).toEqual(['done', '807', ['949'], ['949']]);
    undo(w, '949');
    expect([w.job().status, w.nm(w.job().duplicateOf), w.job().notDuplicates, rows(w).length]).toEqual(['done', '807', null, 0]);
  });

  it('N6: Undo of the second of two answers restores its flag; an old tab with several open looks is a 409', async () => {
    const w = await moved();
    no(w, '807');
    no(w, '949');
    refused(w, () => undo(w), 409);
    refused(w, () => w.svc.dupAnswer(w.J, false, w.ev), 409);
    undo(w, '949');
    expect(state(w)).toEqual(['done', '949', ['807'], ['807']]);
  });

  it('I6: Different one by one until it moves back; Undo of the last restores it to Done and cuts the carry-on', async () => {
    const w = await moved();
    for (const n of ASKED) no(w, n);
    expect([w.job().status, w.job().duplicateOf, w.kinds().at(-1)]).toEqual(['initialized', null, 'screen:queued']);
    undo(w, '131');
    expect([state(w), w.kinds().slice(2)]).toEqual([['done', '131', ['807', '949', '983'], ['807', '949', '983']], ['screen:superseded']]);
    expect(movedCopy(db(), w.J)?.eventId).toBe(w.ev);
  });

  it('Different from all: one call, back in To decide, carried on; its Undo restores it', async () => {
    const w = await moved();
    const all = out(w).looks!.map((l) => w.nm(l.id) as string);
    no(w, ...all);
    await w.settled();
    expect([w.job().status, w.job().duplicateOf, rows(w).length, w.kinds().includes('score:done'), listed(w)]).toEqual(['ingested', null, 8, true, []]);
    refused(w, () => undo(w, ...all), 400); // the copy has gone past the answer
    await fresh();
    const b = await moved();
    no(b, ...all);
    undo(b, ...all);
    expect([state(b), listed(b)]).toEqual([['done', '807', [], []], [['977', '807', 'folded']]]);
  });

  it('applyAgain(off) on a moved-back copy restores every pair answered since it moved back, not the earlier ones', async () => {
    const w = await moved();
    let t = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => ++t);
    no(w, '807');
    db().update(duplicateAnswers).set({ at: new Date(t - 1000) }).run();
    no(w, '949', '983', '131');
    w.svc.notDuplicate(w.J, [w.of('723')]); // on the waiting card, after it moved back
    w.svc.applyAgain(w.J, false);
    expect(state(w)).toEqual(['done', '949', ['807'], ['807']]);
  });

  it('applyAgain(off) still takes back a newest answer stored before its event', async () => {
    const w = await moved();
    no(w, ...ASKED);
    db().update(duplicateAnswers).set({ at: new Date(Date.now() - 1000) }).run();
    w.svc.applyAgain(w.J, false);
    expect([w.job().status, dismissedOf(w.job()).length]).toEqual(['done', 3]);
  });

  it('Undo of Same, apply anyway takes back that answer only, however many looks are open', async () => {
    for (const byToggle of [false, true]) {
      await fresh();
      const w = await moved();
      no(w, '949');
      w.svc.applyAgain(w.J, true);
      refused(w, () => undo(w, '949'), 400); // a Different is not undone past Apply anyway
      if (byToggle) w.svc.applyAgain(w.J, false); else undo(w);
      expect([state(w), w.job().applyAgainAt]).toEqual([['done', '807', ['949'], ['949']], null]);
      await flush(); // the Undo's cancel aborts on a microtask, before the next world closes this database
    }
  });

  it('a copy whose outcome the user changed keeps its answers', async () => {
    const w = await moved();
    no(w, '949');
    w.set({ outcome: 'Rejected' });
    refused(w, () => undo(w, '949'), 400);
  });

  it('Undo OK keeps a flag whose job closed since, and any flag when nothing is left to ask', async () => {
    const w = await moved();
    const ok = () => w.svc.okRejected([{ jobId: w.J, eventId: w.ev }]);
    const back = () => w.svc.undoOk([{ jobId: w.J, eventId: w.ev }]);
    db().insert(statusEvents).values({ jobId: w.of('807'), toStatus: 'ingested', closedJson: '{}', at: new Date() }).run();
    ok();
    back();
    expect(state(w)).toEqual(['done', '807', [], []]);
    ok();
    w.set({ notDuplicates: ASKED.map(w.of) });
    back();
    expect(w.nm(w.job().duplicateOf)).toBe('807');
  });

  it('an Undo of Different refuses ids with no Different answer, and is too late for every id when one is old', async () => {
    const w = await moved();
    no(w, '807', '949');
    refused(w, () => undo(w, '983'), 409); // never dismissed
    w.set({ notDuplicates: [...w.job().notDuplicates!, w.of('983')] });
    refused(w, () => undo(w, '983'), 409); // dismissed with no row
    w.set({ notDuplicates: [w.of('949'), w.of('983')] });
    refused(w, () => undo(w, '807'), 409); // a row, no dismissal
    w.set({ notDuplicates: [w.of('807'), w.of('949'), w.of('983')] });
    db().update(duplicateAnswers).set({ same: true }).where(eq(duplicateAnswers.otherId, w.of('949'))).run();
    refused(w, () => undo(w, '949'), 409); // its row is not a Different
    db().update(duplicateAnswers).set({ at: new Date(Date.now() - 10 * 60_000 - 1000) }).where(eq(duplicateAnswers.otherId, w.of('807'))).run();
    refused(w, () => undo(w, '807'), 400);
    refused(w, () => w.svc.undoDupAnswer(w.J, w.ev - 1, [w.of('807')]), 400);
    w.set({ archivedAt: new Date() });
    refused(w, () => undo(w, '807'), 400);
  });

  it('Different from all with a look closed in flight: the Undo sends the same ids and restores the rest', async () => {
    const w = await moved();
    const all = out(w).looks!.map((l) => w.nm(l.id) as string);
    db().insert(statusEvents).values({ jobId: w.of('949'), toStatus: 'ingested', closedJson: '{}', at: new Date() }).run();
    no(w, ...all);
    undo(w, ...all);
    expect([state(w), listed(w).length]).toEqual([['done', '807', [], []], 1]);
  });

  it('Different from all after another window answered one look: its Undo keeps that answer', async () => {
    const w = await moved();
    const all = out(w).looks!.map((l) => w.nm(l.id) as string);
    no(w, '949'); // the other window
    const after = state(w);
    const sent = no(w, ...all) as { others?: number[] } | undefined; // stale: still lists 949
    w.svc.undoDupAnswer(w.J, w.ev, sent?.others ?? all.map(w.of)); // the toast's Undo: what the answer says it applied
    expect(state(w)).toEqual(after);
  });

  it('Undo restores a closed original as the flag, never one that has since flagged this copy', async () => {
    const w = await moved();
    no(w, '807');
    db().insert(statusEvents).values({ jobId: w.of('807'), toStatus: 'ingested', closedJson: '{}', at: new Date() }).run();
    undo(w, '807');
    expect(state(w)).toEqual(['done', '807', [], []]);
    no(w, '807');
    db().update(jobs).set({ duplicateOf: w.J }).where(eq(jobs.id, w.of('807'))).run();
    undo(w, '807');
    expect(state(w)).toEqual(['done', '949', [], []]);
  });

  it('Same naming a look keeps it Done as a copy of that job; Undo OK restores the flag, also after a later Different moved it', async () => {
    const w = await moved();
    const same = (n: string) => w.svc.okRejected([{ jobId: w.J, eventId: w.ev, same: true, other: w.of(n) }]);
    refused(w, () => same('723'), 409); // not asked
    same('949');
    expect([state(w), rows(w)[0].same, listed(w)]).toEqual([['done', '949', [], ['949']], true, []]);
    w.svc.undoOk([{ jobId: w.J, eventId: w.ev }]);
    expect([state(w), listed(w)]).toEqual([['done', '807', [], []], [['977', '807', 'folded']]]);
    same('949');
    no(w, '807');
    w.svc.undoOk([{ jobId: w.J, eventId: w.ev }]);
    expect(state(w)).toEqual(['done', '949', ['807'], ['807']]);
    expect(rows(w)[0].same).toBe(false);
  });

  it.each([['Same on 983, then Different on the flag of before', '983', '807'], ['a plain OK, then Different on another look', null, '949']] as const)(
    'an answered copy is not asked again: %s; its Undo restores it', async (_n, picked, other) => {
      const w = await moved();
      w.svc.okRejected([{ jobId: w.J, eventId: w.ev, ...(picked && { same: true as const, other: w.of(picked) }) }]);
      const x = picked ?? '807';
      const before = [state(w), listed(w)];
      expect(before).toEqual([['done', x, [], [x]], []]);
      no(w, other);
      expect([state(w), listed(w), rows(w).map((r) => r.same)]).toEqual([['done', x, [other], [x, other]], [], [picked ? true : null, false]]);
      undo(w, other);
      expect([state(w), listed(w)]).toEqual(before);
      // a look answered Same takes no Different (its Undo first); after a plain OK, which is no Same, it can still be dismissed
      if (picked) refused(w, () => no(w, x), 409);
      else {
        no(w, x);
        expect([w.job().duplicateOf === w.of(x), listed(w).length]).toEqual([false, 1]);
        undo(w, x);
      }
      expect([state(w), listed(w)]).toEqual(before);
      // confirmed, then closed: with every other look dismissed it still stays filtered against it
      db().insert(statusEvents).values({ jobId: w.of(x), toStatus: 'ingested', closedJson: '{}', at: new Date() }).run();
      no(w, ...ASKED.filter((n) => n !== x));
      expect([w.job().status, w.nm(w.job().duplicateOf), listed(w)]).toEqual(['done', x, []]);
    });

  it('a Different about a look answered Same is refused, alone or among others, from either route; another look is not', async () => {
    const w = await moved();
    w.svc.okRejected([{ jobId: w.J, eventId: w.ev, same: true, other: w.of('949') }]);
    refused(w, () => w.svc.notDuplicate(w.J, [w.of('949')]), 409);
    refused(w, () => w.svc.notDuplicate(w.J, [w.of('807'), w.of('949')]), 409);
    refused(w, () => no(w, '949'), 409);
    no(w, '807');
    expect(state(w)).toEqual(['done', '949', ['807'], ['949', '807']]);
  });

  it('a waiting copy finished by Same takes no Different, about that job or another; after its Undo it does', async () => {
    const w = await world();
    const { eventId } = w.svc.sameCopy(w.J, w.of('949'));
    refused(w, () => w.svc.notDuplicate(w.J, [w.of('949')]), 409);
    refused(w, () => w.svc.notDuplicate(w.J, [w.of('807')]), 409);
    w.svc.undoMove(w.J, eventId);
    w.svc.notDuplicate(w.J, [w.of('807')]);
    expect(dismissedOf(w.job()).map(w.nm)).toEqual(['807']);
  });

  it('a moved copy with no flag leaves the list once answered', async () => {
    const w = await moved();
    w.set({ duplicateOf: null });
    expect([listed(w), listedDup(db(), w.J)?.eventId]).toEqual([[['977', '807', 4]], w.ev]);
    w.svc.okRejected([{ jobId: w.J, eventId: w.ev }]);
    expect([listed(w), listedDup(db(), w.J)]).toEqual([[], null]);
  });

  it('answers while a Check again is out: moved back with nothing queued, completion carries it on; an Undo leaves a queued match in place', async () => {
    const w = await moved();
    w.pipe.stop(); // the Check again stays queued
    w.pipe.enqueue(w.J, 'match');
    no(w, ...ASKED);
    expect([w.job().status, w.kinds().slice(2)]).toEqual(['initialized', ['match:queued']]);
    w.ran('screen');
    db().update(runs).set({ state: 'queued' }).where(and(eq(runs.jobId, w.J), eq(runs.kind, 'screen'))).run();
    undo(w, ...ASKED);
    expect([w.job().status, w.kinds().slice(2)]).toEqual(['done', ['match:queued', 'screen:superseded']]);
    no(w, ...ASKED);
    w.pipe.start();
    await w.settled();
    expect([w.job().status, w.kinds().includes('score:done')]).toEqual(['ingested', true]);
  });
});

const ALL = ['807', '949', '983', '131', '723', '743', '748', '756'];
const asked = (w: World) => { const j = w.job(); return settle(w.svc.looksOf(w.J).looks, { dismissed: dismissedOf(j), ...settleRows(db(), w.J), held: j.duplicateOf, aiMoved: false }).asked.map((l) => `${w.nm(l.id)}:${l.via}:${l.verdict}`); };
describe('an answer given while Check again is queued goes on the run the card shows', () => {
  it.each(['forward', 'reverse'])('Undo of Different from all, ids sent %s, brings back the same flag and look order', async (order) => {
    const w = await world();
    const looks = () => w.svc.looksOf(w.J).looks.map((l) => `${w.nm(l.id)}:${l.verdict}`);
    const card = () => w.svc.detail(w.J).looks!.map((l) => w.nm(l.job.id));
    const state = () => ({ flag: w.nm(w.job().duplicateOf), status: w.job().status, asked: asked(w), looks: looks(), card: card() });
    const before = state();
    w.pipe.stop();
    w.pipe.enqueue(w.J, 'match'); // Check again, queued (slots busy, or AI paused)
    const ids = (order === 'forward' ? ALL : [...ALL].reverse()).map(w.of);
    w.svc.notDuplicate(w.J, ids);
    expect(new Set(db().select().from(duplicateAnswers).all().map((a) => a.runId))).toEqual(new Set([w.matches()[0].id]));
    w.pipe.start();
    await w.settled();
    expect(matchExamples(db(), 'Capital One', 20).map((e) => e.same)).toEqual(Array(8).fill(false));
    w.svc.undoNotDuplicate(w.J, ids);
    await w.settled();
    expect(state()).toEqual(before);
  });
});

describe('an Undo while a Check again is running restarts it, so the check is never lost', () => {
  // 983's call failed, so the card offers Check again, and that call is held: the pass is running.
  const FAILED = { verdicts: { '983': { verdict: 'bogus' as never, confidence: 1 } } };
  const state = (w: World) => ({
    flag: w.nm(w.job().duplicateOf), status: w.job().status, asked: asked(w),
    looks: w.svc.looksOf(w.J).looks.map((l) => `${w.nm(l.id)}:${l.verdict}`),
    card: (w.svc.detail(w.J).looks ?? []).map((l) => `${w.nm(l.job.id)}${l.dismissed ? ':x' : ''}`),
  });
  const held = async (w: World) => {
    w.gate.hold = true;
    w.pipe.enqueue(w.J, 'match'); // Check again
    await w.settled();
    expect(w.matches().at(-1)!.state).toBe('running');
  };
  const finish = async (w: World) => { w.gate.hold = false; await w.release(); await w.settled(); };

  it.each([[['807', '949']], [['807']], [['949']]])('Undo %s: the answer is taken back now and after the pass', async (ids) => {
    const w = await world(FAILED);
    const before = state(w);
    w.svc.notDuplicate(w.J, ids.map(w.of));
    await held(w);
    expect(w.svc.looksOf(w.J).judging).toBe(true);
    w.svc.undoNotDuplicate(w.J, ids.map(w.of));
    expect(state(w)).toEqual(before);
    await w.settled(); // the new pass is running
    expect(state(w)).toEqual(before);
    await finish(w);
    expect(state(w)).toEqual(before);
    expect(w.matches().map((r) => r.state)).toEqual(['done', 'superseded', 'done']);
    // only the failed look is asked again: the first pass, the cut Check again, the one that replaced it
    expect([w.stats.calls.size, [...w.stats.calls].filter(([, n]) => n > 1)]).toEqual([8, [['983', 3]]]);
  });

  it('an answer given during a pass an Undo cuts: its own later Undo restores the look and its verdict', async () => {
    const w = await world(FAILED);
    const before = state(w);
    w.svc.notDuplicate(w.J, [w.of('131')]);
    await held(w);
    w.svc.notDuplicate(w.J, [w.of('949')]); // its row is on the pass the next line cuts, which never gets an output
    w.svc.undoNotDuplicate(w.J, [w.of('131')]);
    await w.settled();
    await finish(w);
    w.svc.undoNotDuplicate(w.J, [w.of('949')]);
    await w.settled();
    expect(state(w)).toEqual(before);
  });

  it.each([['one row', ['949'], 'done'], ['every row, so it moved back', ['807', '949', '983', '131'], 'initialized']] as const)('a moved copy, Different on %s: its Undo holds after the pass', async (_n, ids, status) => {
    const w = await world({ autoMin: 85, verdicts: { 756: { verdict: 'bogus' as never, confidence: 1 }, 807: { verdict: 'same', confidence: 90 }, 949: { verdict: 'same', confidence: 90 } } });
    // 756's call failed and no answer is about it, so Check again has a call to hold even once every asked look is answered
    const ev = db().select().from(statusEvents).where(eq(statusEvents.jobId, w.J)).orderBy(desc(statusEvents.id)).get()!.id;
    const before = state(w);
    // moved back: the check is already out when the answer arrives, so nothing is carried on and the Undo is still taken
    if (status === 'initialized') await held(w);
    w.svc.dupAnswer(w.J, false, ev, ids.map(w.of));
    expect(w.job().status).toBe(status);
    if (status === 'done') await held(w);
    w.svc.undoDupAnswer(w.J, ev, ids.map(w.of));
    expect(state(w)).toEqual(before);
    await finish(w);
    expect(state(w)).toEqual(before);
  });
});

describe('judge calls that fail on a job no look flags', () => {
  const bad = { verdict: 'bogus' as never, confidence: 1 };
  const others = { verdict: 'different' as const, confidence: 60 };
  it.each([
    ['every call', { '131': bad, '723': bad, '743': bad, '748': bad, '756': bad, '807': bad, '949': bad, '983': bad, '977': bad, Z1: bad }, true],
    ['one call, the rest say different', { '131': others, '723': others, '743': others, '748': others, '756': others, '807': others, '949': others, '983': bad, '977': others, Z1: others }, true],
    ['no call, all say different', { '131': others, '723': others, '743': others, '748': others, '756': others, '807': others, '949': others, '983': others, '977': others, Z1: others }, false],
  ])('%s: the job carries on, and says so only when a look went unchecked', async (_n, verdicts, failed) => {
    TITLES.Z1 = 'Data Platform Lead'; // every look-alike of it has another title
    const w = await world({ realFor: ['Z1'], verdicts });
    await w.add('Z1');
    const z = w.of('Z1');
    const j = db().select().from(jobs).where(eq(jobs.id, z)).get()!;
    const o = matchOutput(db().select().from(runs).where(and(eq(runs.jobId, z), eq(runs.kind, 'match'))).all().at(-1))!;
    expect([j.status, j.duplicateOf, o.failed]).toEqual(['ingested', null, failed]);
    const d = w.svc.detail(z);
    expect([d.matchFailed, d.stopped, !!d.looks?.length]).toEqual([failed, false, failed]);
  });
});

// The flag's job closed since: the card still offers Different on it, so every answer and Undo path keeps it answerable.
describe('a flag on a job closed since stays answerable and comes back on Undo', () => {
  const no = { verdict: 'different', confidence: 95 } as const;
  // 807 is the one look asked (949 has another title); ONE_OF_TWO asks 949 beside it.
  const ONE = { titles: { 949: 'Applied AI Engineer' }, skip: ['983'], verdicts: { 807: no, 949: no, 131: no } };
  const TWO = { ...ONE, titles: {} };
  const MOVE = { autoMin: 85, verdicts: { ...ONE.verdicts, 807: { verdict: 'same', confidence: 90 } as const } };
  const close = (w: World, n: string) => db().insert(statusEvents).values({ jobId: w.of(n), toStatus: 'ingested', closedJson: '{}', at: new Date() }).run();
  const state = (w: World) => ({ flag: w.nm(w.job().duplicateOf), status: w.job().status, dismissed: dismissedOf(w.job()).map(w.nm).sort(),
    answers: db().select().from(duplicateAnswers).where(eq(duplicateAnswers.jobId, w.J)).orderBy(duplicateAnswers.id).all().map((a) => `${w.nm(a.otherId)}:${a.same}`) });
  const offered = (w: World) => w.svc.detail(w.J).looks!.filter((l) => l.canDifferent).map((l) => l.job.id);

  it.each([['an old tab', false, false], ['an old tab, from the Inbox', false, true], ['the card', true, false], ['the card, from the Inbox', true, true]] as const)(
    'a waiting copy, Different on the flag from %s: its Undo restores the flag', async (_n, named, wait) => {
      const w = await world(ONE);
      close(w, '807');
      const before = state(w);
      const r = w.svc.notDuplicate(w.J, named ? offered(w) : undefined);
      if (wait) await w.settled();
      w.svc.undoNotDuplicate(w.J, r?.others ?? [w.of('807')]);
      await w.settled();
      expect([state(w), before.flag]).toEqual([before, '807']);
    });

  it.each([['the one look asked', ONE, '723'], ['a second look asked', TWO, '949']] as const)(
    'a waiting copy, Different on another row (%s): the flag holds, and the row Undo keeps it', async (_n, o, row) => {
      const w = await world(o);
      close(w, '807');
      const before = state(w);
      w.svc.notDuplicate(w.J, [w.of(row)]);
      expect([state(w).flag, w.job().status]).toEqual(['807', 'initialized']);
      await w.settled();
      w.svc.undoNotDuplicate(w.J, [w.of(row)]);
      await w.settled();
      expect(state(w)).toEqual(before);
    });

  it.each([['the one look asked', {}, '723'], ['a second look asked', { titles: {} }, '949']] as const)(
    'a moved copy, Different on another row (%s): it stays moved on the flag, and the row Undo keeps it', async (_n, titles, row) => {
      const w = await world({ ...ONE, ...MOVE, ...titles });
      const ev = movedCopy(db(), w.J)!.eventId;
      close(w, '807');
      const before = state(w);
      w.svc.notDuplicate(w.J, [w.of(row)]);
      expect([state(w).flag, w.job().status]).toEqual(['807', 'done']);
      w.svc.undoDupAnswer(w.J, ev, [w.of(row)]);
      await w.settled();
      expect(state(w)).toEqual(before);
    });

  it.each([['the one look asked', {}, '723'], ['a second look asked', { titles: {} }, '949']] as const)('a moved copy, the flag closed since: an old tab\'s Undo of another row (%s) is a 409, as with the flag open', async (_n, titles, row) => {
    const w = await world({ ...ONE, ...MOVE, ...titles });
    const ev = movedCopy(db(), w.J)!.eventId;
    close(w, '807');
    w.svc.notDuplicate(w.J, [w.of(row)]);
    const before = state(w);
    expect(() => w.svc.undoDupAnswer(w.J, ev)).toThrow(expect.objectContaining({ status: 409 }));
    expect(state(w)).toEqual(before);
  });

  it.each([['waiting', {}], ['moved', MOVE]] as const)('a %s copy: a closed job that is not the flag is neither offered nor made the flag', async (_n, o) => {
    const w = await world({ ...TWO, ...o });
    close(w, '807');
    close(w, '949');
    expect(offered(w).map(w.nm)).not.toContain('949');
    expect(() => w.svc.notDuplicate(w.J, [w.of('949')])).toThrow(expect.objectContaining({ status: 409 }));
    w.svc.notDuplicate(w.J, [w.of('723')]);
    expect(state(w).flag).toBe('807');
    w.svc.notDuplicate(w.J, [w.of('807')]);
    expect([state(w).flag, state(w).dismissed]).toEqual([null, ['723', '807']]);
  });

  it('a waiting copy whose flag\'s job closed since: Same is taken, and its Undo restores', async () => {
    const w = await world(ONE);
    close(w, '807');
    const before = state(w);
    const { eventId } = w.svc.sameCopy(w.J);
    expect(state(w)).toEqual({ ...before, status: 'done', answers: ['807:true'] });
    w.svc.undoMove(w.J, eventId);
    await w.settled();
    expect(state(w)).toEqual(before);
  });
});
