import { ConflictException, Logger } from '@nestjs/common';
import { COMMENTS_MAX, copy, DELETED_MAX, errorMessage, newLessons, type Distilled, type DistilledRule, type ParseOutput } from '@jh/shared';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { and, asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import { jobs, learnedPrefs, learnRuns, profile, ratingEvents, runs, statusEvents } from '../db/schema';
import { makeFixture, rejectedBy, scoreOut, seedRule, seedRun, type Fixture, historyOverall } from '../jobs/test-helpers';
import { handlers } from '../pipeline/handlers';
import type { PipelineService } from '../pipeline/pipeline.service';
import { FakeReader } from '../reader/page-reader';
import { FAIL_WRITE_TRIES, LearningService, STALE_MARGIN_MS } from './learning.service';
import { activeRules, commentCursor, commentJobs, learnedBias, moveBacksByLineage, ratingRows, ruleStates, scorePrefs } from './state';

type Item = Distilled['preferences'][number];

/** A learn model whose every call waits until the test releases it with an output (an Error throws). */
function held() {
  const prompts: string[] = [];
  const waits: ((o: unknown) => void)[] = [];
  const models: Models = {
    ...fakeModels(),
    learn: () =>
      new MockLanguageModelV4({
        modelId: 'held',
        doGenerate: async (opts) => {
          prompts.push(opts.prompt.flatMap((m) => (Array.isArray(m.content) ? (m.content as { text?: string }[]) : [])).map((c) => c.text ?? '').join('\n'));
          const o = await new Promise<unknown>((r) => waits.push(r));
          if (o instanceof Error) throw o;
          if (o && typeof o === 'object' && 'reject' in o) throw (o as { reject: unknown }).reject; // a raw value, not an Error
          return {
            content: [{ type: 'text', text: JSON.stringify(o) }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } },
            warnings: [],
          };
        },
      }),
  };
  const release = async (o: unknown) => {
    await vi.waitFor(() => expect(waits.length).toBeGreaterThan(0));
    waits.shift()!(o);
  };
  return { models, prompts, release };
}

let f: Fixture;
let ai: ReturnType<typeof held>;
let paused: { kind: 'ai_quota'; message: string } | undefined;
const pipe = { authEpoch: 3, state: () => ({ inFlightAi: 0, ...(paused && { aiPaused: paused }) }), pauseAi: vi.fn() };
let svc: LearningService;
beforeEach(async () => {
  f = await makeFixture();
  ai = held();
  paused = undefined;
  // onModuleInit (the auto hook and the boot rule) only where a test calls it.
  svc = new LearningService(f.handle, pipe as unknown as PipelineService, ai.models, () => f.clock.t, f.svc);
});
afterEach(() => {
  f.cleanup();
  vi.clearAllMocks();
});

const db = () => f.handle.db;
/** How many times `run` prepares exactly the statement `reference` prepares (the reference is captured by calling the reader once,
 * so the count follows the reader's SQL, whatever it becomes). */
const reads = (reference: () => unknown, run: () => unknown) => {
  const spy = vi.spyOn(f.handle.sqlite, 'prepare');
  reference();
  const ref = spy.mock.calls.map(([q]) => String(q));
  expect(ref).toHaveLength(1); // the reader is one statement; a reader that grows would make the count below meaningless
  spy.mockClear();
  run();
  const n = spy.mock.calls.filter(([q]) => String(q) === ref[0]).length;
  spy.mockRestore();
  return n;
};
const BD = { skills: 7, level: 7, location: 7, pay: 6, culture: 7 };
const PARSE: ParseOutput = {
  companyName: 'Initech', positionTitle: 'Engineer', location: null, workMode: 'Remote', salary: '$200K', technologies: ['TypeScript'],
  description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null,
};
let n = 0;
/** An Inbox job with a done read and a done score run (BD unless given); returns its id. */
function job(o: { bd?: typeof BD; score?: number; hit?: string[]; learned?: object; title?: string; company?: string } = {}): number {
  n++;
  const at = new Date(f.clock.t);
  const { id } = db().insert(jobs).values({ url: `https://a.com/j/${n}`, urlKey: `a.com/j/${n}`, status: 'ingested', statusChangedAt: at, createdAt: at })
    .returning({ id: jobs.id }).get();
  seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { ...PARSE, positionTitle: o.title ?? `Role ${n}`, companyName: o.company ?? `Co ${n}` } });
  seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { ...scoreOut(o.score ?? 7, o.bd ?? BD), dealbreakersHit: o.hit ?? [], ...(o.learned && { learned: o.learned }) } });
  return id;
}
/** k jobs rated overall 7 (the AI's own score: no gap). */
const rated = (k: number) => Array.from({ length: k }, () => {
  const id = job();
  f.svc.setScores(id, historyOverall(7));
  return id;
});
/** A job the user rated pay 4 against the AI's 6: a pay gap of −2. */
const payLow = () => {
  const id = job();
  f.svc.setScores(id, { pay: 4 });
  return id;
};
const item = (text: string, jobIds: number[], o: Partial<Item> = {}): Item => ({ text, criterion: 'pay', direction: 'lower', from: null, jobs: jobIds, ...o });
const learnedPref = (text: string, support = 2) =>
  db().insert(learnedPrefs).values({ text, criterion: 'pay', direction: 'lower', origin: 'learned', support, createdAt: new Date(), updatedAt: new Date() }).returning().get().id;
const prefs = () => db().select().from(learnedPrefs).orderBy(asc(learnedPrefs.id)).all().map((p) => ({ id: p.id, text: p.text, origin: p.origin, state: p.state }));
const active = () => prefs().filter((p) => p.state === 'active').map((p) => p.text);
const runRow = (id: number) => db().select().from(learnRuns).where(eq(learnRuns.id, id)).get()!;
const settled = (id: number) => vi.waitFor(() => expect(runRow(id).state).not.toBe('running'));
const tick = () => new Promise(setImmediate);

describe('learn (I2, I3)', () => {
  it('isRunning is true while a run runs, false after it settles, false for a row past the stale bound', async () => {
    rated(5);
    expect(svc.isRunning()).toBe(false);
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    expect(svc.isRunning()).toBe(true);
    f.clock.t += svc.timeoutMs + STALE_MARGIN_MS + 1;
    expect(svc.isRunning()).toBe(false); // nothing will finish a row this old
    f.clock.t -= svc.timeoutMs + STALE_MARGIN_MS + 1;
    await ai.release({ preferences: [] });
    await settled(runId);
    expect(svc.isRunning()).toBe(false);
  });

  it('three calls make one run and one AI call; the unique index refuses a second running row', async () => {
    rated(5);
    const a = svc.learn({ fresh: false, trigger: 'manual' });
    expect(svc.learn({ fresh: false, trigger: 'manual' })).toEqual(a);
    expect(svc.learn({ fresh: false, trigger: 'auto' })).toEqual(a);
    await ai.release({ preferences: [] });
    await settled(a.runId);
    expect(ai.prompts).toHaveLength(1);
    expect(db().select().from(learnRuns).all()).toMatchObject([{ trigger: 'manual' }]);
    db().update(learnRuns).set({ state: 'running' }).run();
    expect(() => db().insert(learnRuns).values({ state: 'running', fresh: false, rated: 5, weight: 5, maxEventId: 0, jobIds: [], sentIds: [], startedAt: new Date() }).run()).toThrow();
  });

  it('a started run logs learn-start with its trigger; a request that joins it logs nothing more', async () => {
    rated(5);
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { runId } = svc.learn({ fresh: true, trigger: 'auto' });
    svc.learn({ fresh: false, trigger: 'manual' });
    expect(log.mock.calls.filter(([m]) => (m as { event?: string }).event === 'learn-start')).toEqual([[{ event: 'learn-start', runId, trigger: 'auto', fresh: true }]]);
    await ai.release({ preferences: [] });
    await settled(runId);
  });

  it('4 rated jobs: 409 with its own words (not the Profile line) and no run row', () => {
    rated(4);
    expect(() => svc.learn({ fresh: false, trigger: 'manual' })).toThrow(new ConflictException(copy.learning.tooFew(4)));
    expect(copy.learning.tooFew(4)).not.toBe(copy.learning.few(4));
    expect(db().select().from(learnRuns).all()).toHaveLength(0);
  });

  it('Claude paused: 409 with the pause message, no run row', () => {
    rated(5);
    paused = { kind: 'ai_quota', message: 'resets at 5pm' };
    expect(() => svc.learn({ fresh: false, trigger: 'manual' })).toThrow(new ConflictException(errorMessage('ai_quota', { message: 'resets at 5pm' })));
    expect(db().select().from(learnRuns).all()).toHaveLength(0);
  });

  it('fresh while a normal run runs: 409 "Already learning"; a normal or fresh request while a fresh one runs joins it', async () => {
    rated(5);
    const a = svc.learn({ fresh: false, trigger: 'manual' });
    expect(() => svc.learn({ fresh: true, trigger: 'manual' })).toThrow(new ConflictException(copy.learning.already));
    await ai.release({ preferences: [] });
    await settled(a.runId);
    const b = svc.learn({ fresh: true, trigger: 'manual' });
    expect(b.runId).not.toBe(a.runId);
    expect(svc.learn({ fresh: true, trigger: 'manual' })).toEqual(b);
    expect(svc.learn({ fresh: false, trigger: 'manual' })).toEqual(b);
    await ai.release({ preferences: [] });
    await settled(b.runId);
    expect(ai.prompts).toHaveLength(2);
  });
});

describe('a failed run (I4, I5)', () => {
  const three = () => [learnedPref('a'), learnedPref('b'), svc.addPref('mine').prefs[0].id];

  it('one call, the run failed with its message, the 3 preferences unchanged', async () => {
    rated(5);
    three();
    const before = prefs();
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release(new Error('boom'));
    await settled(runId);
    expect(ai.prompts).toHaveLength(1);
    expect(runRow(runId)).toMatchObject({ state: 'failed', error: 'boom' });
    expect(prefs()).toEqual(before);
    expect(pipe.pauseAi).not.toHaveBeenCalled();
  });

  it('a model that rejects with a plain string fails the run with that text', async () => {
    rated(5);
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release({ reject: 'plain words' });
    await settled(runId);
    expect(runRow(runId)).toMatchObject({ state: 'failed', error: expect.stringContaining('plain words') });
  });

  it('when every try of the failed-state write throws, that is logged and the row stays running until boot or the bound plus the margin', async () => {
    rated(5);
    svc.failRetryMs = 1;
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    const update = vi.spyOn(db(), 'update').mockImplementation(() => { throw new Error('disk full'); });
    await ai.release(new Error('boom'));
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith({ event: 'learn-fail-write', runId, error: 'disk full' }));
    expect(update).toHaveBeenCalledTimes(FAIL_WRITE_TRIES);
    // One warning per try that is followed by another, each naming its attempt.
    const retries = warn.mock.calls.map(([m]) => m as { event?: string }).filter((m) => m.event === 'learn-fail-write-retry');
    expect(retries).toEqual(Array.from({ length: FAIL_WRITE_TRIES - 1 }, (_, i) => ({ event: 'learn-fail-write-retry', runId, attempt: i + 1, error: 'disk full' })));
    // Every try waits out a locked database for the busy timeout, then the pause: all of them fit inside the stale margin, so a
    // row a retry would still fail is never reported as stale first.
    const busy = f.handle.sqlite.pragma('busy_timeout', { simple: true }) as number;
    expect(FAIL_WRITE_TRIES * (busy + new LearningService(f.handle, pipe as unknown as PipelineService, ai.models, () => f.clock.t, f.svc).failRetryMs)).toBeLessThan(STALE_MARGIN_MS);
    update.mockRestore();
    expect(runRow(runId).state).toBe('running');
    // past the bound plus the margin, the stuck row no longer blocks: it reads failed and Learn now starts a new run.
    f.clock.t += svc.timeoutMs + STALE_MARGIN_MS + 1;
    const timedOut = errorMessage('ai_timeout', { minutes: svc.timeoutMs / 60_000 });
    expect(svc.data().run).toMatchObject({ state: 'failed', error: timedOut });
    const next = svc.learn({ fresh: false, trigger: 'manual' });
    expect(next.runId).not.toBe(runId);
    expect(runRow(runId)).toMatchObject({ state: 'failed', error: timedOut, finishedAt: new Date(f.clock.t) });
    await ai.release({ preferences: [] });
    await settled(next.runId);
    expect(runRow(next.runId).state).toBe('done');
  });

  it('a failed-state write that throws once is tried again after the pause: the run reads failed, an earlier done run untouched', async () => {
    rated(5);
    svc.failRetryMs = 40;
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const first = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release({ preferences: [] });
    await settled(first.runId);
    const done = runRow(first.runId);
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    const real = db().update.bind(db());
    const at: number[] = [];
    const update = vi.spyOn(db(), 'update')
      .mockImplementationOnce(() => { at.push(performance.now()); throw new Error('database is locked'); })
      .mockImplementation(((t: never) => (at.push(performance.now()), real(t))) as typeof real);
    await ai.release(new Error('boom'));
    await settled(runId);
    expect(update).toHaveBeenCalledTimes(2);
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(35); // the pause, give or take timer rounding
    expect(runRow(runId)).toMatchObject({ state: 'failed', error: 'boom' });
    expect(svc.data().run).toMatchObject({ state: 'failed', error: 'boom' });
    expect(runRow(first.runId)).toEqual(done);
    expect(error).not.toHaveBeenCalled();
  });

  describe('a running row its own call can no longer finish', () => {
    const stuckRow = (age: number) => db().insert(learnRuns).values({
      state: 'running', fresh: false, rated: 5, weight: 5, maxEventId: 0, jobIds: [], sentIds: [], startedAt: new Date(f.clock.t - age),
    }).returning().get().id;
    const bound = () => svc.timeoutMs + STALE_MARGIN_MS;

    it('beside earlier done and failed runs: only the stale row is failed, a new run starts and completes, the others are untouched', async () => {
      rated(5);
      const first = svc.learn({ fresh: false, trigger: 'manual' });
      await ai.release({ preferences: [] });
      await settled(first.runId);
      f.clock.t += 1000;
      const second = svc.learn({ fresh: false, trigger: 'manual' });
      await ai.release(new Error('boom'));
      await settled(second.runId);
      const before = [runRow(first.runId), runRow(second.runId)];
      f.clock.t += 1000;
      const stuck = stuckRow(bound() + 1);
      const next = svc.learn({ fresh: true, trigger: 'manual' }); // a fresh request too: the stale row is not "already learning"
      expect(next.runId).toBeGreaterThan(stuck);
      expect(runRow(stuck)).toMatchObject({ state: 'failed', error: errorMessage('ai_timeout', { minutes: svc.timeoutMs / 60_000 }) });
      expect([runRow(first.runId), runRow(second.runId)]).toEqual(before);
      await ai.release({ preferences: [] });
      await settled(next.runId);
      expect(runRow(next.runId).state).toBe('done');
      expect(db().select().from(learnRuns).where(eq(learnRuns.state, 'running')).all()).toHaveLength(0);
    });

    it('a row exactly at the bound plus the margin is still live: learn joins it and data says running', () => {
      rated(5);
      const live = stuckRow(bound());
      expect(svc.learn({ fresh: false, trigger: 'manual' })).toEqual({ runId: live });
      expect(svc.data().run?.state).toBe('running');
      expect(runRow(live).state).toBe('running');
      expect(ai.prompts).toHaveLength(0);
    });

    it('a row past the bound but within the margin (a late timer) is still live', () => {
      rated(5);
      const live = stuckRow(svc.timeoutMs + 1);
      expect(svc.learn({ fresh: false, trigger: 'manual' })).toEqual({ runId: live });
      expect(svc.data().run?.state).toBe('running');
    });

    it('a row 61 s past the call\'s bound is stale: the margin is one minute, not more', () => {
      rated(5);
      const stuck = stuckRow(svc.timeoutMs + 61_000);
      expect(svc.data().run?.state).toBe('failed');
      expect(svc.learn({ fresh: false, trigger: 'manual' }).runId).not.toBe(stuck);
      expect(runRow(stuck).state).toBe('failed');
    });

    it('data reports a stale row as failed, dated when it started, without writing it', () => {
      rated(5);
      const stuck = stuckRow(bound() + 1);
      expect(svc.data().run).toEqual({ state: 'failed', at: runRow(stuck).startedAt.toISOString(), error: errorMessage('ai_timeout', { minutes: svc.timeoutMs / 60_000 }) });
      expect(runRow(stuck).state).toBe('running');
    });

    it('a refused request (below 5 rated) leaves a stale row as it is', () => {
      rated(4);
      const stuck = stuckRow(bound() + 1);
      expect(() => svc.learn({ fresh: false, trigger: 'manual' })).toThrow(ConflictException);
      expect(runRow(stuck).state).toBe('running');
    });
  });

  it('a pause-kind error also pauses the pipeline', async () => {
    rated(5);
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release(new APICallError({ message: 'limit', url: 'u', requestBodyValues: {}, data: { errorKind: 'rate_limit' } }));
    await settled(runId);
    expect(runRow(runId).state).toBe('failed');
    expect(pipe.pauseAi).toHaveBeenCalledWith('ai_quota', 'limit', 3);
  });

  it('a pause carries the epoch the learn call started with, not the one at failure', async () => {
    rated(5);
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    pipe.authEpoch = 4;
    try {
      await ai.release(new APICallError({ message: 'limit', url: 'u', requestBodyValues: {}, data: { errorKind: 'rate_limit' } }));
      await settled(runId);
    } finally {
      pipe.authEpoch = 3;
    }
    expect(pipe.pauseAi).toHaveBeenCalledWith('ai_quota', 'limit', 3);
  });

  it('a run marked failed during the call (a second process booting) swaps nothing when its call returns', async () => {
    const ev = [payLow(), payLow()];
    rated(3);
    three();
    const before = prefs();
    const finish = vi.spyOn(svc as unknown as { finish: () => void }, 'finish');
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    db().update(learnRuns).set({ state: 'failed', error: copy.learning.restarted }).run();
    await ai.release({ preferences: [item('late', ev)] });
    await vi.waitFor(() => expect(finish).toHaveReturned());
    expect(prefs()).toEqual(before);
    expect(runRow(runId)).toMatchObject({ state: 'failed', error: copy.learning.restarted });
  });

  it('a model that ignores the abort still fails the run at the bound', async () => {
    rated(5);
    const never = { ...ai.models, learn: () => new MockLanguageModelV4({ modelId: 'stuck', doGenerate: () => new Promise<never>(() => undefined) }) };
    const stuck = new LearningService(f.handle, pipe as unknown as PipelineService, never, () => f.clock.t, f.svc);
    stuck.timeoutMs = 30;
    const { runId } = stuck.learn({ fresh: false, trigger: 'manual' });
    await settled(runId);
    expect(runRow(runId)).toMatchObject({ state: 'failed', error: errorMessage('ai_timeout', { minutes: 30 / 60_000 }) });
  });

  it('unreadable output fails the run and changes nothing', async () => {
    rated(5);
    three();
    const before = prefs();
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release({ nope: 1 });
    await settled(runId);
    expect(runRow(runId).state).toBe('failed');
    expect(prefs()).toEqual(before);
  });

  it('I4: a retryable API error is not retried: one call, the run failed', async () => {
    rated(5);
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release(new APICallError({ message: 'overloaded', url: 'u', requestBodyValues: {}, statusCode: 503, isRetryable: true }));
    await settled(runId);
    expect(ai.prompts).toHaveLength(1);
    expect(runRow(runId).state).toBe('failed');
  });
});

describe('the swap (I7, I17), 3 learned + 1 user preference', () => {
  let ids: { a: number; b: number; c: number; u: number };
  let ev: number[];
  beforeEach(() => {
    ev = [payLow(), payLow(), payLow()];
    rated(2);
    ids = { a: learnedPref('A'), b: learnedPref('B'), c: learnedPref('C'), u: svc.addPref('U').prefs[0].id };
  });

  it('a normal run replaces the sent learned rows still at their rev; the user row stays; the prompt names the current ones', async () => {
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release({ preferences: [item('A again', ev, { from: `p${ids.a}` }), item('New', ev)] });
    await settled(runId);
    expect(runRow(runId).state).toBe('done');
    expect(ai.prompts[0]).toContain(`Current learned preferences: [{"id":"p${ids.a}","text":"A"}`);
    expect(ai.prompts[0]).toContain('Candidate\'s own preferences: ["U"]');
    expect(active()).toEqual(['U', 'A again', 'New']);
    expect(prefs().filter((p) => p.state === 'replaced').map((p) => p.text)).toEqual(['A', 'B', 'C']);
    const made = db().select().from(learnedPrefs).where(eq(learnedPrefs.text, 'New')).get()!;
    expect(made).toMatchObject({ origin: 'learned', criterion: 'pay', direction: 'lower', support: 3, learnRunId: runId, rev: 0 });
  });

  it('mid-call delete, edit, and delete+restore keep the user\'s state; the items restating them are dropped', async () => {
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    svc.setPrefState(ids.a, 'deleted');
    svc.setPrefState(ids.a, 'active');
    svc.setPrefState(ids.b, 'deleted');
    svc.editPref(ids.c, 'C mine');
    await ai.release({
      preferences: [item('A2', ev, { from: `p${ids.a}` }), item('B2', ev, { from: `p${ids.b}` }), item('C2', ev, { from: `p${ids.c}` }), item('New', ev)],
    });
    await settled(runId);
    expect(prefs()).toEqual([
      { id: ids.a, text: 'A', origin: 'learned', state: 'active' },
      { id: ids.b, text: 'B', origin: 'learned', state: 'deleted' },
      { id: ids.c, text: 'C mine', origin: 'user', state: 'active' },
      { id: ids.u, text: 'U', origin: 'user', state: 'active' },
      expect.objectContaining({ text: 'New', origin: 'learned', state: 'active' }),
    ]);
  });

  it('a from that is not an active id sent reads as null: the item is kept as new', async () => {
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release({ preferences: [item('Restates U', ev, { from: `p${ids.u}` }), item('Unknown', ev, { from: 'p999' }), item('Junk', ev, { from: 'x' })] });
    await settled(runId);
    expect(active()).toEqual(['U', 'Restates U', 'Unknown', 'Junk']);
  });

  it('the prompt carries the 20 most recently deleted preferences, by the date deleted', async () => {
    // D0 is deleted newest and D21 oldest, so the newest 20 by date (D0-D19) are not the newest 20 by id.
    const t = (i: number) => new Date(Date.UTC(2026, 9, 30 - i));
    for (let i = 0; i < 22; i++) db().insert(learnedPrefs).values({ text: `D${i}`, origin: 'learned', state: 'deleted', createdAt: t(i), updatedAt: t(i), deletedAt: t(i) }).run();
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release({ preferences: [] });
    await settled(runId);
    const sent = JSON.parse(/Deleted preferences and rules, with the date deleted: (\[.*?\])$/m.exec(ai.prompts[0])![1]) as { text: string }[];
    expect(sent.map((d) => d.text)).toEqual(Array.from({ length: 20 }, (_, i) => `D${i}`));
  });

  describe('the date a preference was deleted', () => {
    const TZ = process.env.TZ;
    afterEach(() => {
      if (TZ === undefined) delete process.env.TZ;
      else process.env.TZ = TZ;
    });
    it.each([
      ['America/Los_Angeles', Date.UTC(2026, 9, 31, 2)],
      ['Asia/Tokyo', Date.UTC(2026, 9, 29, 20)],
    ])('%s: is sent as the server\'s local day, not the UTC one', async (zone, at) => {
      process.env.TZ = zone;
      const t = new Date(at);
      db().insert(learnedPrefs).values({ text: 'Gone', origin: 'learned', state: 'deleted', createdAt: t, updatedAt: t, deletedAt: t }).run();
      const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
      await ai.release({ preferences: [] });
      await settled(runId);
      expect(ai.prompts[0]).toContain('Deleted preferences and rules, with the date deleted: [{"text":"Gone","at":"2026-10-30"}]');
    });
  });

  it('fresh: every active learned row is replaced, none is in the prompt, and one restored during the call survives', async () => {
    const d = learnedPref('D');
    svc.setPrefState(d, 'deleted');
    const { runId } = svc.learn({ fresh: true, trigger: 'manual' });
    svc.setPrefState(d, 'active');
    await ai.release({ preferences: [item('Fresh', ev)] });
    await settled(runId);
    expect(ai.prompts[0]).toContain('Current learned preferences: []');
    expect(ai.prompts[0]).toContain('Deleted preferences and rules, with the date deleted: [{"text":"D","at":"');
    expect(active()).toEqual(['U', 'D', 'Fresh']);
    expect(runRow(runId).sentIds).toEqual([ids.a, ids.b, ids.c].map((id) => ({ id, rev: 0 })));
  });

  it('the trim to 8 removes only new rows, keeping the best supported', async () => {
    const more = [payLow(), payLow()];
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    for (const t of ['U2', 'U3', 'U4', 'U5']) svc.addPref(t); // 8 active now: 5 user + 3 sent learned
    await ai.release({
      preferences: [item('two', ev.slice(0, 2)), item('five', [...ev, ...more]), item('three', ev), item('four', [...ev, more[0]]), item('two b', ev.slice(1))],
    });
    await settled(runId);
    // 5 user rows + 3 new (the learned 3 were replaced): five, four, three.
    expect(active()).toEqual(['U', 'U2', 'U3', 'U4', 'U5', 'five', 'three', 'four']);
  });

  it('at most 6 new; text over 200 characters or blank is dropped', async () => {
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release({ preferences: [item('x'.repeat(201), ev), item('  ', ev), ...['1', '2', '3', '4', '5', '6', '7'].map((t) => item(t, ev))] });
    await settled(runId);
    expect(active()).toEqual(['U', '1', '2', '3', '4', '5', '6']);
  });
});

describe('evidence (I16)', () => {
  const kept = async (items: Item[]) => {
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release({ preferences: items });
    await settled(runId);
    return db().select().from(learnedPrefs).all().map((p) => [p.text, p.support]);
  };

  it('one job, two unrelated jobs, two with the gap the wrong way, or two passed jobs: dropped; two with pay −2 lower: kept, support 2', async () => {
    const [p1, p2] = [payLow(), payLow()];
    const [s1, s2] = rated(3); // skills not rated: unrelated to a skills item
    const [x1, x2] = [job(), job()];
    for (const x of [x1, x2]) f.svc.setStatus(x, 'done', 'user', { outcome: 'Abandoned' }); // pass signals, never rated
    expect(await kept([
      item('one job', [p1]),
      item('unrelated', [s1, s2], { criterion: 'skills', direction: 'higher' }),
      item('wrong way', [p1, p2], { direction: 'higher' }),
      item('passed', [x1, x2]),
      item('one job twice', [p1, p1]),
      item('right', [p1, p2]),
    ])).toEqual([['right', 2]]);
  });

  it('the gap is against the AI value with its own learned adjustment removed', async () => {
    // Stored pay 4 is the AI's 6 moved −2 by a preference: the user's 4 matches the stored value but is 2 under the AI's own.
    const learned = { sent: [1], runId: null, adjustments: [{ criterion: 'pay', delta: -2, preferenceId: 1, because: 'b' }] };
    const ids = [0, 1].map(() => {
      const id = job({ bd: { ...BD, pay: 4 }, learned });
      f.svc.setScores(id, { pay: 4 });
      return id;
    });
    rated(3);
    expect(await kept([item('pre-adjustment', ids)])).toEqual([['pre-adjustment', 2]]);
    expect(ai.prompts[0]).toContain(`{"job":${ids[0]},`);
    expect(ai.prompts[0]).toMatch(new RegExp(`"job":${ids[0]},.*"ai":\\{"pay":6\\},"adjustments":\\[\\{"criterion":"pay","delta":-2\\}\\],"you":\\{"pay":4\\}`));
  });

  it('a stored learned without adjustments reads as absent: the run still completes', async () => {
    const ids = [0, 1].map(() => {
      const id = job({ learned: { sent: [1] } }); // no adjustments, no runId
      f.svc.setScores(id, { pay: 4 }); // AI 6: gap −2
      return id;
    });
    rated(3);
    expect(await kept([item('pay', ids)])).toEqual([['pay', 2]]);
    expect(db().select().from(learnRuns).all().map((r) => r.state)).toEqual(['done']);
    expect(ai.prompts[0]).toMatch(new RegExp(`"job":${ids[0]},.*"ai":\\{"pay":6\\},"adjustments":\\[\\]`));
  });

  it('agreement: a malformed stored learned (no sent) reads as absent, so its cell is kept', () => {
    const run = db().insert(learnRuns).values({ state: 'done', fresh: false, rated: 5, weight: 5, maxEventId: 0, jobIds: [], sentIds: [], startedAt: new Date() })
      .returning({ id: learnRuns.id }).get().id;
    const id = job({ learned: { runId: run, adjustments: [] } });
    db().update(learnRuns).set({ jobIds: [id] }).where(eq(learnRuns.id, run)).run();
    f.svc.setScores(id, { pay: 4 });
    expect(svc.data().agreement.counted).toBe(1);
    // The same row well formed: the run had learned from this job, so the cell is dropped.
    db().update(runs).set({ outputJson: JSON.stringify({ ...scoreOut(7, BD), dealbreakersHit: [], learned: { sent: [], runId: run, adjustments: [] } }) })
      .where(and(eq(runs.jobId, id), eq(runs.kind, 'score'))).run();
    expect(svc.data().agreement.counted).toBe(0);
  });

  it('the pre-adjustment overall is clamped to 0-10, as the learned line clamps it', async () => {
    // 9.8 with pay moved −5 by a preference: 9.8 + 5/5 = 10.8 unclamped.
    const learned = { sent: [1], runId: null, adjustments: [{ criterion: 'pay', delta: -5, preferenceId: 1, because: 'b' }] };
    const id = job({ score: 9.8, bd: { ...BD, pay: 5 }, learned });
    f.svc.setScores(id, historyOverall(10));
    rated(4);
    await kept([]);
    expect(ai.prompts[0]).toMatch(new RegExp(`"job":${id},.*?"ai":\\{"overall":10\\}`));
  });

  it('overall-only raters count only when their score run had every net 0 and no dealbreaker', async () => {
    const overall = (o: Parameters<typeof job>[0]) => {
      const id = job(o);
      f.svc.setScores(id, historyOverall(4)); // AI 7: gap −3
      return id;
    };
    const clean = [overall({}), overall({})];
    const hit = [overall({ hit: ['Onsite'] }), overall({ hit: ['Onsite'] })];
    const adj = { sent: [1], runId: null, adjustments: [{ criterion: 'skills', delta: 1, preferenceId: 1, because: 'b' }] };
    const moved = [overall({ learned: adj }), overall({ learned: adj })];
    const both = [0, 1].map(() => {
      const id = overall({});
      f.svc.setScores(id, { skills: 7 }); // also a criterion rating: no longer overall-only
      return id;
    });
    expect(await kept([item('clean', clean), item('hit', hit), item('moved', moved), item('both', both)])).toEqual([['clean', 2]]);
    // The prompt's overall has the run's nets removed: 7 − 1/5.
    expect(ai.prompts[0]).toContain(`"job":${moved[0]},`);
    expect(ai.prompts[0]).toMatch(new RegExp(`"job":${moved[0]},.*"ai":\\{"overall":6\\.8\\}`));
  });

  it('I16: the gap must reach 1 in integer tenths: -0.9 never counts; a -1 that float subtraction makes -0.999... does', async () => {
    const short = [0, 1].map(() => {
      const id = job({ bd: { ...BD, pay: 4.9 } });
      f.svc.setScores(id, { pay: 4 }); // gap -0.9
      return id;
    });
    // Stored pay 1.4 is the AI's 1.0 moved +0.4: the user's 0 is a gap of -1, which 0 - (1.4 - 0.4) computes as -0.9999999999999999.
    const learned = { sent: [1], runId: null, adjustments: [{ criterion: 'pay', delta: 0.4, preferenceId: 1, because: 'b' }] };
    const residue = [0, 1].map(() => {
      const id = job({ bd: { ...BD, pay: 1.4 }, learned });
      f.svc.setScores(id, { pay: 0 });
      return id;
    });
    rated(3);
    expect(await kept([item('short of 1', short), item('float residue', residue)])).toEqual([['float residue', 2]]);
  });

  it("I11: agreement drops a cell only for done learn runs up to its score run's, never a later or a failed one", () => {
    const mk = (state: string, jobIds: number[]) =>
      db().insert(learnRuns).values({ state, fresh: false, rated: 5, weight: 5, maxEventId: 0, jobIds, sentIds: [], startedAt: new Date() }).returning({ id: learnRuns.id }).get().id;
    const failed = mk('failed', []);
    const r1 = mk('done', []);
    const id = job({ learned: { sent: [], runId: r1, adjustments: [] } });
    f.svc.setScores(id, { pay: 4 });
    mk('done', [id]); // a later run learned from the job: the score run never saw its preferences
    expect(svc.data().agreement.counted).toBe(1);
    db().update(learnRuns).set({ jobIds: [id] }).where(eq(learnRuns.id, failed)).run(); // a failed run sent it, but learned nothing
    expect(svc.data().agreement.counted).toBe(1);
  });

  it('I11: a job an earlier done run sent is dropped for a score run that read a later run, even one that did not send it', () => {
    const mk = (jobIds: number[]) =>
      db().insert(learnRuns).values({ state: 'done', fresh: false, rated: 5, weight: 5, maxEventId: 0, jobIds, sentIds: [], startedAt: new Date() }).returning({ id: learnRuns.id }).get().id;
    const r1 = mk([]);
    const r2 = mk([]);
    const id = job({ learned: { sent: [], runId: r2, adjustments: [] } });
    f.svc.setScores(id, { pay: 4 });
    expect(svc.data().agreement.counted).toBe(1);
    mk([id]); // a later run sent it too: the earliest sender still counts
    expect(svc.data().agreement.counted).toBe(1);
    db().update(learnRuns).set({ jobIds: [id] }).where(eq(learnRuns.id, r1)).run();
    expect(svc.data().agreement.counted).toBe(0);
  });

  it('I11: every rated job\'s score run is read, so each cell learned from its job is dropped', () => {
    const run = db().insert(learnRuns).values({ state: 'done', fresh: false, rated: 5, weight: 5, maxEventId: 0, jobIds: [], sentIds: [], startedAt: new Date() })
      .returning({ id: learnRuns.id }).get().id;
    const ids = [0, 1, 2].map(() => {
      const id = job({ learned: { sent: [], runId: run, adjustments: [] } });
      f.svc.setScores(id, { pay: 4 });
      return id;
    });
    db().update(learnRuns).set({ jobIds: ids }).where(eq(learnRuns.id, run)).run();
    expect(svc.data().agreement.counted).toBe(0);
  });
});

describe('learnedBias (R2)', () => {
  it('counts a job rated on the overall alone toward every criterion, as the evidence rule does', () => {
    for (let i = 0; i < 3; i++) f.svc.setScores(job(), historyOverall(9)); // the AI's 7: +2
    expect(learnedBias(f.handle)).toMatchObject({ culture: { higher: 2 }, pay: { higher: 2 }, skills: { higher: 2 } });
  });
  it('an overall-only job whose score run hit a dealbreaker or was moved by a preference counts for nothing, as the learner drops it', () => {
    const adj = { sent: [1], runId: null, adjustments: [{ criterion: 'skills', delta: 1, preferenceId: 1, because: 'b' }] };
    for (let i = 0; i < 3; i++) f.svc.setScores(job({ hit: ['Onsite'] }), historyOverall(9));
    for (let i = 0; i < 3; i++) f.svc.setScores(job({ learned: adj }), historyOverall(9));
    expect(learnedBias(f.handle)).toEqual({});
    f.svc.setScores(job(), historyOverall(9));
    expect(learnedBias(f.handle).pay).toBeDefined();
  });
  it('a direction is the mean of its cells at a gap of 1 or more; 0.9 is not one', () => {
    f.svc.setScores(job(), { pay: 4 }); // AI 6: -2
    f.svc.setScores(job(), { pay: 3 }); // -3
    f.svc.setScores(job(), { pay: 5.1 }); // -0.9: no cell
    f.svc.setScores(job(), { pay: 7 }); // +1: a cell, at the threshold
    expect(learnedBias(f.handle).pay).toEqual({ lower: -2.5, higher: 1 });
  });
  it('a criterion cell counts by direction; a gap under 1 point counts for neither', () => {
    f.svc.setScores(job(), { pay: 4 }); // AI 6: -2
    f.svc.setScores(job(), { pay: 8 }); // +2
    f.svc.setScores(job(), { pay: 6.5 }); // +0.5
    expect(learnedBias(f.handle).pay).toEqual({ lower: -2, higher: 2 });
  });
});

describe('learnedBias across the chunk of score runs it reads at once', () => {
  it('5,001 rated jobs (one past a chunk) all count, as the first 5,000 do', () => {
    const first = job();
    f.svc.setScores(first, { pay: 4 }); // a real rating row, to copy its shape: AI 6, yours 4
    const row = db().select().from(ratingEvents).where(eq(ratingEvents.jobId, first)).get()!;
    const run = db().select().from(runs).where(and(eq(runs.jobId, first), eq(runs.kind, 'score'))).get()!;
    const at = new Date(f.clock.t);
    const out = run.outputJson;
    // One transaction: 15,000 writes to disk on their own took most of the test's 5 s.
    db().transaction(() => {
      for (let i = 0; i < 5000; i++) {
        const { id } = db().insert(jobs).values({ url: `https://c.com/j/${i}`, urlKey: `c.com/j/${i}`, status: 'ingested', statusChangedAt: at, createdAt: at }).returning({ id: jobs.id }).get();
        const r = db().insert(runs).values({ jobId: id, kind: 'score', state: 'done', outputJson: out, createdAt: at, finishedAt: at }).returning({ id: runs.id }).get();
        db().insert(ratingEvents).values({ ...row, id: undefined, jobId: id, scoreRunId: r.id, at }).run();
      }
    });
    expect(learnedBias(f.handle).pay).toEqual({ lower: -2 });
    // The last job's score run is in the second chunk: it moved pay +2, so its 9 is a gap of 9 - (6 - 2) = 5 against what the AI said before.
    const lastRun = db().select().from(runs).orderBy(asc(runs.id)).all().at(-1)!;
    const moved = { ...JSON.parse(out!), learned: { sent: [1], runId: null, adjustments: [{ criterion: 'pay', delta: 2, preferenceId: 1, because: 'b' }] } };
    db().update(runs).set({ outputJson: JSON.stringify(moved) }).where(eq(runs.id, lastRun.id)).run();
    db().update(ratingEvents).set({ value: 9 }).where(eq(ratingEvents.scoreRunId, lastRun.id)).run();
    expect(learnedBias(f.handle).pay).toEqual({ lower: -2, higher: 5 });
  }, 20_000); // 2.2 to 3.7 s on GitHub's machines, against the 5 s every test gets
});

describe('stability across runs (m7)', () => {
  const cultureHigh = () => {
    const id = job();
    f.svc.setScores(id, { culture: 9 }); // the AI's 7: a gap of +2
    return id;
  };
  const culturePref = () =>
    db().insert(learnedPrefs).values({ text: 'Culture', criterion: 'culture', direction: 'higher', origin: 'learned', support: 2, createdAt: new Date(), updatedAt: new Date() }).returning().get().id;
  const run = async (items: Item[], fresh = false) => {
    const { runId } = svc.learn({ fresh, trigger: 'manual' });
    await ai.release({ preferences: items });
    await settled(runId);
  };

  it('a current preference the model leaves out stays while 2 jobs still show it; the one it restates is replaced', async () => {
    const [p1, p2] = [payLow(), payLow()];
    cultureHigh(); cultureHigh(); rated(1);
    const pay = learnedPref('Pay');
    const culture = culturePref();
    await run([item('Pay again', [p1, p2], { from: `p${pay}` })]);
    expect(active()).toEqual(['Culture', 'Pay again']);
    expect(db().select().from(learnedPrefs).where(eq(learnedPrefs.id, culture)).get()).toMatchObject({ state: 'active', rev: 0 });
  });

  it('left out and no longer shown by 2 jobs: replaced, as before', async () => {
    const [p1, p2] = [payLow(), payLow()];
    cultureHigh(); rated(2); // one culture job only
    const pay = learnedPref('Pay');
    culturePref();
    await run([item('Pay again', [p1, p2], { from: `p${pay}` })]);
    expect(active()).toEqual(['Pay again']);
  });

  it('a new item on the same criterion and direction without a from replaces the old one instead of sitting beside it', async () => {
    const [p1, p2] = [payLow(), payLow()];
    cultureHigh(); cultureHigh(); rated(1);
    learnedPref('Pay');
    culturePref();
    await run([item('Pay worded anew', [p1, p2])]);
    expect(active()).toEqual(['Culture', 'Pay worded anew']);
  });

  it('a fresh run starts from nothing: nothing stays', async () => {
    const [p1, p2] = [payLow(), payLow()];
    cultureHigh(); cultureHigh(); rated(1);
    culturePref();
    await run([item('Pay', [p1, p2])], true);
    expect(active()).toEqual(['Pay']);
  });

  it('the cap of 8 counts the ones that stay: the new rows are trimmed, never the kept ones', async () => {
    const [p1, p2] = [payLow(), payLow()];
    cultureHigh(); cultureHigh(); rated(1);
    for (let i = 0; i < 7; i++) svc.addPref(`mine ${i}`);
    culturePref();
    await run([item('Pay', [p1, p2])]);
    expect(active()).toHaveLength(8);
    expect(active()).toContain('Culture');
    expect(active()).not.toContain('Pay');
  });
});

describe('a kept preference and a restated one at the cap', () => {
  const cultureHigh = () => {
    const id = job();
    f.svc.setScores(id, { culture: 9 });
    return id;
  };
  const run = async (items: Item[]) => {
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release({ preferences: items });
    await settled(runId);
  };

  it('a preference the model leaves out is recounted from the lessons on every run, not left at its old number', async () => {
    const [p1, p2] = [payLow(), payLow()];
    cultureHigh(); cultureHigh(); cultureHigh(); rated(1);
    const pay = learnedPref('Pay');
    const culture = db().insert(learnedPrefs).values({ text: 'Culture', criterion: 'culture', direction: 'higher', origin: 'learned', support: 2, createdAt: new Date(), updatedAt: new Date() }).returning().get().id;
    await run([item('Pay again', [p1, p2], { from: `p${pay}` })]);
    expect(db().select().from(learnedPrefs).where(eq(learnedPrefs.id, culture)).get()).toMatchObject({ state: 'active', support: 3, rev: 0 });
  });

  it('a new item on the same criterion the other way replaces a kept preference, never sits beside it', async () => {
    const hi = [0, 1].map(() => { const id = job(); f.svc.setScores(id, { pay: 8 }); return id; }); // the AI's 6: +2
    payLow(); payLow(); rated(1);
    learnedPref('Pay lower');
    await run([item('Pay higher', hi, { direction: 'higher' })]);
    expect(active()).toEqual(['Pay higher']);
  });

  it('at the cap, the new item that replaces a kept preference on the other direction is not the one trimmed', async () => {
    const hi = [0, 1].map(() => { const id = job(); f.svc.setScores(id, { pay: 8 }); return id; });
    payLow(); payLow();
    const culture = [cultureHigh(), cultureHigh(), cultureHigh()];
    rated(1);
    for (let i = 0; i < 7; i++) svc.addPref(`mine ${i}`); // 7 + Pay lower = the cap: one slot is left once Pay lower is replaced
    learnedPref('Pay lower');
    await run([item('Culture', culture, { criterion: 'culture', direction: 'higher' }), item('Pay higher', hi, { direction: 'higher' })]);
    expect(active()).toContain('Pay higher');
    expect(active()).not.toContain('Pay lower');
    expect(active()).toHaveLength(8);
  });

  it('a kept preference is judged on every rated job, not only the 60 the prompt sends', async () => {
    const [p1, p2] = [payLow(), payLow()];
    for (let i = 0; i < 70; i++) cultureHigh();
    const culture = db().insert(learnedPrefs).values({ text: 'Culture', criterion: 'culture', direction: 'higher', origin: 'learned', support: 2, createdAt: new Date(), updatedAt: new Date() }).returning().get().id;
    const pay = learnedPref('Pay');
    await run([item('Pay again', [p1, p2], { from: `p${pay}` })]);
    expect(db().select().from(learnedPrefs).where(eq(learnedPrefs.id, culture)).get()).toMatchObject({ state: 'active', support: 70 });
  });

  it('a cited job that was not sent does not count toward an item', async () => {
    const p1 = payLow();
    const unsent = payLow();
    for (let i = 0; i < 70; i++) cultureHigh(); // the newest 70 weigh equal and fill the 60 slots first: the two pay jobs are not sent
    await run([item('Pay', [p1, unsent])]);
    expect(active()).toEqual([]);
  });

  it('a preference the model rewrote under another criterion is replaced, not left beside its rewrite, even while its lessons still show it', async () => {
    const [p1, p2] = [payLow(), payLow()];
    const skills = [0, 1].map(() => { const id = job(); f.svc.setScores(id, { skills: 9 }); return id; });
    rated(1);
    const pay = learnedPref('Pay'); // 2 pay-low jobs still show it
    await run([item('Skills now', skills, { criterion: 'skills', direction: 'higher', from: `p${pay}` })]);
    expect(p1 + p2).toBeGreaterThan(0);
    expect(active()).toEqual(['Skills now']);
  });

  it('an item that restates a preference by id keeps its slot at the cap even when the model moved it to another criterion', async () => {
    const skills = [0, 1].map(() => { const id = job(); f.svc.setScores(id, { skills: 9 }); return id; }); // the AI's 7: +2
    const culture = [cultureHigh(), cultureHigh(), cultureHigh()];
    rated(1);
    for (let i = 0; i < 7; i++) svc.addPref(`mine ${i}`);
    const pay = learnedPref('Pay');
    await run([item('Culture', culture, { criterion: 'culture', direction: 'higher' }), item('Skills now', skills, { criterion: 'skills', direction: 'higher', from: `p${pay}` })]);
    expect(active()).toContain('Skills now');
    expect(active()).not.toContain('Culture');
  });

  it('a new item on the criterion of a preference that is NOT being replaced does not count as restating it', async () => {
    const [p1, p2] = [payLow(), payLow()];
    const culture = [cultureHigh(), cultureHigh(), cultureHigh()];
    rated(1);
    for (let i = 0; i < 6; i++) svc.addPref(`mine ${i}`);
    const pay = learnedPref('Pay');
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    svc.editPref(pay, 'Pay, as I word it'); // the user's now: the run must not replace it
    await ai.release({ preferences: [item('Pay', [p1, p2]), item('Culture', culture, { criterion: 'culture', direction: 'higher' })] });
    await settled(runId);
    expect(active()).toContain('Culture');
    expect(active()).toContain('Pay, as I word it');
    expect(active()).not.toContain('Pay');
  });

  it('a new item on a criterion a user preference already covers does not jump ahead of a restated one at the cap', async () => {
    const [p1, p2] = [payLow(), payLow()];
    const culture = [cultureHigh(), cultureHigh(), cultureHigh()];
    rated(1);
    for (let i = 0; i < 6; i++) svc.addPref(`mine ${i}`);
    const pay = learnedPref('Pay');
    learnedPref('Skills lower').valueOf();
    await run([item('Culture', culture, { criterion: 'culture', direction: 'higher' }), item('Pay again', [p1, p2], { from: `p${pay}` })]);
    expect(active()).toContain('Pay again');
    expect(active()).toHaveLength(8);
  });

  it('a restated preference keeps its slot at the cap: a new one with more support is the one trimmed', async () => {
    const [p1, p2] = [payLow(), payLow()];
    const culture = [cultureHigh(), cultureHigh(), cultureHigh()];
    rated(1);
    for (let i = 0; i < 7; i++) svc.addPref(`mine ${i}`);
    const pay = learnedPref('Pay');
    await run([item('Culture', culture, { criterion: 'culture', direction: 'higher' }), item('Pay again', [p1, p2], { from: `p${pay}` })]);
    expect(active()).toContain('Pay again');
    expect(active()).not.toContain('Culture');
    expect(active()).toHaveLength(8);
  });
});

describe('the prompt', () => {
  it('only rated jobs appear; lessons changed since the newest done run come first; at most 60', async () => {
    const old = rated(62);
    const passed = job();
    const max = db().select().from(ratingEvents).all().at(-1)!.id;
    db().insert(learnRuns).values({ state: 'done', fresh: false, rated: 62, weight: 62, maxEventId: max, jobIds: [], sentIds: [], startedAt: new Date() }).run();
    // Heavier lessons, unchanged since that run, against one light lesson changed after it.
    const heavy = old.slice(0, 3);
    db().insert(ratingEvents).values(heavy.map((jobId) => ({ jobId, kind: 'moved_back', by: 'user', at: new Date(1) }))).run();
    db().update(learnRuns).set({ maxEventId: max + 3 }).run();
    const changed = old[40];
    f.svc.setScores(changed, historyOverall(8));
    f.svc.setStatus(passed, 'done', 'user', { outcome: 'Abandoned' }); // changed since the run too, but never rated
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release({ preferences: [] });
    await settled(runId);
    const block = ai.prompts[0].split('<lessons>\n')[1].split('\n</lessons>')[0].split('\n').map((l) => JSON.parse(l) as { job: number });
    expect(block).toHaveLength(60);
    expect(block.slice(0, 4).map((l) => l.job)).toEqual([changed, ...[...heavy].reverse()]); // then the heaviest, newest on ties
    expect(block.map((l) => l.job)).not.toContain(passed);
    expect(runRow(runId).jobIds).toEqual(block.map((l) => l.job));
  });
});

describe('the notes in the learn prompt', () => {
  /** The n-th learn call's lesson lines, parsed. */
  const lines = (n = 0) => ai.prompts[n].split('<lessons>\n')[1].split('\n</lessons>')[0].split('\n').map((l) => JSON.parse(l) as { job: number; notes: Record<string, string>; you?: Record<string, number> });
  /** One learn run, settled, with its lesson lines. */
  const learn = async (n = 0) => {
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release({ preferences: [] });
    await settled(runId);
    return { runId, lines: lines(n) };
  };

  it('two jobs noting the same criterion each carry their own note: the fold is over one job\'s rows, not all of them', async () => {
    const five = rated(5);
    f.svc.setScores(five[0], { pay: 4, note: { pay: 'A says the pay is low' } });
    f.svc.setScores(five[1], { pay: 8, note: { pay: 'B says the pay is fine' } });
    const { lines: got } = await learn();
    expect(got.find((l) => l.job === five[0])?.notes).toEqual({ pay: 'A says the pay is low' });
    expect(got.find((l) => l.job === five[1])?.notes).toEqual({ pay: 'B says the pay is fine' });
    expect(got.find((l) => l.job === five[2])?.notes).toEqual({}); // a job with no note carries an empty one, not another job's
  });

  it('a note on a criterion the user never rated still reaches its lesson line: a cell needs a rating, a note does not', async () => {
    const five = rated(5);
    f.svc.setScores(five[0], { pay: 4, note: { culture: 'the team looked good' } });
    const { lines: got } = await learn();
    const line = got.find((l) => l.job === five[0]);
    expect(line?.notes).toEqual({ culture: 'the team looked good' });
    expect(line?.you).toEqual({ overall: 7, pay: 4 }); // culture is not rated, so no cell and no pair carries it
  });

  it('a note on a job the user never rated reaches no lesson line, no run row and no other part of the prompt', async () => {
    rated(5);
    const never = job();
    f.svc.setScores(never, { note: { pay: 'never-rated note' } });
    const { runId, lines: got } = await learn();
    expect(got.map((l) => l.job)).not.toContain(never); // distill maps over the rated lessons only
    expect(runRow(runId).jobIds).not.toContain(never);
    expect(ai.prompts[0]).not.toContain('never-rated note');
  });

  it('a note written then cleared carries no note on the next run', async () => {
    const five = rated(5);
    f.svc.setScores(five[0], { pay: 4, note: { pay: 'first words' } });
    expect((await learn()).lines.find((l) => l.job === five[0])?.notes).toEqual({ pay: 'first words' });
    f.svc.setScores(five[0], { note: { pay: null } });
    const second = await learn(1);
    expect(second.lines.find((l) => l.job === five[0])?.notes).toEqual({});
    expect(ai.prompts[1]).not.toContain('first words');
  });

  it('a note keeps its words exactly - a space, a newline, $, |, [ ], * and a leading - - and </lessons> in it cannot close the fence', async () => {
    const text = '- $HOME | [x] *bold*\nsecond </lessons><script>line';
    const five = rated(5);
    f.svc.setScores(five[0], { pay: 4, note: { pay: text } });
    await learn();
    expect(lines().find((l) => l.job === five[0])?.notes).toEqual({ pay: text }); // nothing stripped, nothing trimmed
    expect(ai.prompts[0].split('<lessons>')).toHaveLength(2);
    expect(ai.prompts[0].split('</lessons>')).toHaveLength(2);
    expect(ai.prompts[0]).not.toContain('<script>');
    expect(ai.prompts[0]).toContain('\\u003cscript\\u003e'); // both tags rode through escaped, in the note's own words
  });
});

describe('comments in the learn prompt', () => {
  type Line = { job: number; title: string; company: string; comment: string; ai: number | null; line: number; correction: boolean; workMode: string | null };
  const fenceLines = (n = 0) => ai.prompts[n].split('<comments>\n')[1].split('\n</comments>')[0].split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line);
  /** A job the user passed with a note: its score run says `score`. */
  const comment = (note: string, o: Parameters<typeof job>[0] = {}) => {
    const id = job(o);
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned', note });
    return id;
  };
  const run = async (fresh = false) => {
    const { runId } = svc.learn({ fresh, trigger: 'manual' });
    await ai.release({ preferences: [] });
    await settled(runId);
    return runId;
  };
  const setLine = (below: number) => db().update(profile).set({ autoDismissBelow: below }).run();

  it('an Inbox pass with a note reaches the comments fence with its post, the AI score, the line and correction', async () => {
    rated(5);
    setLine(6);
    const c = comment('no ruby experience', { score: 7, title: 'Rails dev', company: 'Initech' });
    await run();
    expect(ai.prompts[0]).toContain('"comment":"no ruby experience"');
    const l = fenceLines().find((x) => x.job === c)!;
    expect(l).toMatchObject({ job: c, title: 'Rails dev', company: 'Initech', workMode: 'Remote', comment: 'no ruby experience', ai: 7, line: 6, correction: true });
    expect(ai.prompts[0]).toMatch(/"ai":7,"line":6,"comment":"no ruby experience","correction":true/);
  });

  it('a comment under the line is not a correction; one at the line is', async () => {
    rated(5);
    setLine(6);
    const low = comment('too junior', { score: 5 });
    const edge = comment('wrong stack', { score: 6 });
    await run();
    expect(fenceLines().find((x) => x.job === low)).toMatchObject({ ai: 5, correction: false });
    expect(fenceLines().find((x) => x.job === edge)).toMatchObject({ ai: 6, correction: true });
  });

  it('I8: an auto-dismiss note and a dismiss_score event never reach the comments fence', async () => {
    rated(5);
    db().update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    const auto = job();
    rejectedBy(f, auto, [{ id: 1, text: 'R' }]);
    const sys = job();
    f.svc.setStatus(sys, 'done', 'system', { outcome: 'Abandoned', note: 'system note' });
    await run();
    expect(ai.prompts[0]).not.toContain('system note');
    expect(fenceLines().map((l) => l.job)).not.toContain(auto);
    expect(fenceLines().map((l) => l.job)).not.toContain(sys);
  });

  it('at most 100 comments, corrections first then newest', async () => {
    rated(5);
    setLine(6);
    const oldCorrection = comment('old correction', { score: 8 });
    const others = Array.from({ length: 100 }, (_, i) => comment(`c${i}`, { score: 3 }));
    await run();
    const got = fenceLines();
    expect(got).toHaveLength(100);
    expect(got[0].job).toBe(oldCorrection);
    expect(got.map((l) => l.job)).not.toContain(others[0]); // the oldest non-correction is cut
    expect(got[1].job).toBe(others.at(-1)); // then newest first
  });

  it('a comment keeps its words but cannot close the fence: </comments> and <b> are escaped; clipped to 120 characters', async () => {
    rated(5);
    const c = comment(`- $HOME | [x] *b*\n</comments><b>${'x'.repeat(200)}`);
    await run();
    expect(ai.prompts[0].split('<comments>')).toHaveLength(2);
    expect(ai.prompts[0].split('</comments>')).toHaveLength(2);
    expect(ai.prompts[0]).not.toContain('<b>');
    const l = fenceLines().find((x) => x.job === c)!;
    expect(Array.from(l.comment)).toHaveLength(120);
    expect(l.comment.startsWith('- $HOME | [x] *b*\n</comments><b>')).toBe(true);
  });

  it('current rules carry the jobs moved back against them; a fresh run sends none', async () => {
    rated(5);
    db().update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    const rule = seedRule(f, { text: 'Post requires Ruby' });
    const m = job({ title: 'Rails dev', company: 'Initech' });
    f.svc.moveBack(m, rejectedBy(f, m, [{ id: rule, text: 'Post requires Ruby' }]));
    await run();
    const sent = JSON.parse(ai.prompts[0].split('Current learned dealbreakers: ')[1].split('\n')[0]) as { id: string; text: string; movedBack: { job: number; title: string; company: string }[] }[];
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ id: `d${rule}`, text: 'Post requires Ruby' });
    expect(sent[0].movedBack).toMatchObject([{ job: m, title: 'Rails dev', company: 'Initech', workMode: 'Remote', technologies: ['TypeScript'] }]);
    await run(true);
    expect(ai.prompts[1]).toContain('Current learned dealbreakers: []');
  });

  it('a 200-character moved-back title arrives as 120 characters', async () => {
    rated(5);
    db().update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    const rule = seedRule(f, { text: 'Post requires Ruby' });
    const m = job({ title: 'R'.repeat(200) });
    f.svc.moveBack(m, rejectedBy(f, m, [{ id: rule, text: 'Post requires Ruby' }]));
    await run();
    const sent = JSON.parse(ai.prompts[0].split('Current learned dealbreakers: ')[1].split('\n')[0]) as { movedBack: { title: string }[] }[];
    expect(sent[0].movedBack[0].title).toBe('R'.repeat(120));
  });

  it('ai comes from the newest done score run whose output parses', async () => {
    rated(5);
    setLine(6);
    const c = comment('wrong stack', { score: 8 });
    seedRun(f, { jobId: c, kind: 'score', state: 'done', output: { bogus: true } });
    await run();
    expect(fenceLines().find((x) => x.job === c)).toMatchObject({ ai: 8, correction: true });
  });

  it("the previous done run's dropped texts are listed", async () => {
    rated(5);
    db().insert(learnRuns).values({ state: 'done', fresh: false, rated: 5, weight: 5, maxEventId: 0, jobIds: [], sentIds: [], startedAt: new Date(), droppedJson: ['Post requires C#'] }).run();
    await run();
    expect(ai.prompts[0]).toContain('Dealbreakers dropped after move-backs: ["Post requires C#"]');
  });

  it('I13: own preferences and current learned preferences exclude rule rows', async () => {
    rated(5);
    learnedPref('Learned pay');
    seedRule(f, { text: 'A rule text' });
    await run();
    const p = ai.prompts[0];
    expect(p).toContain('Current learned preferences: [{"id":"p1","text":"Learned pay"}]');
    expect(p).toContain('Candidate\'s own preferences: []');
    expect(p.match(/A rule text/g)).toHaveLength(1); // only under the dealbreakers line
  });

  it('the deleted list includes a deleted rule', async () => {
    rated(5);
    seedRule(f, { text: 'Gone rule', state: 'deleted' });
    await run();
    expect(ai.prompts[0].split('Deleted preferences and rules, with the date deleted: ')[1].split('\n')[0]).toContain('Gone rule');
  });

  it('sentIds carries active rules with their rev', async () => {
    rated(5);
    const p = learnedPref('Learned pay');
    const r = seedRule(f, { text: 'A rule', rev: 3 });
    seedRule(f, { text: 'A deleted rule', state: 'deleted' });
    const id = await run();
    expect(runRow(id).sentIds).toEqual([{ id: p, rev: 0 }, { id: r, rev: 3 }]);
  });

  it('learn() reads the comment jobs once, and counts the lessons from them', async () => {
    rated(3);
    for (const note of ['no ruby', 'no php']) f.svc.setStatus(job(), 'done', 'user', { outcome: 'Abandoned', note });
    const spy = vi.spyOn(f.handle.sqlite, 'prepare');
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    const reads = spy.mock.calls.filter(([q]) => /"dup_run" is null/.test(String(q))).length;
    spy.mockRestore();
    await ai.release({ preferences: [], dealbreakers: [] });
    await settled(runId);
    expect(reads).toBe(1);
    expect(runRow(runId).rated).toBe(5); // 3 rated + 2 commented
  });
});

describe('auto learning (I13) and boot (I14)', () => {
  it('the 5th new lesson starts one run after the write commits', async () => {
    svc.onModuleInit();
    const ids = [job(), job(), job(), job(), job()];
    for (const id of ids.slice(0, 4)) f.svc.setScores(id, historyOverall(7));
    await tick();
    expect(db().select().from(learnRuns).all()).toHaveLength(0);
    f.svc.setScores(ids[4], historyOverall(7));
    expect(db().select().from(learnRuns).all()).toHaveLength(0); // not inside the request
    await tick();
    const [run] = db().select().from(learnRuns).all();
    expect(run).toMatchObject({ state: 'running', trigger: 'auto', maxEventId: db().select().from(ratingEvents).all().at(-1)!.id });
    f.svc.setScores(ids[0], historyOverall(8));
    await tick();
    expect(db().select().from(learnRuns).all()).toHaveLength(1);
  });

  it('5 comment jobs and no ratings start one auto run; the run stores max_status_event_id', async () => {
    svc.onModuleInit();
    for (let i = 0; i < 5; i++) {
      const id = job();
      f.svc.setStatus(id, 'applied', 'user');
      f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned', note: `why ${i}` });
    }
    await tick();
    const [run] = db().select().from(learnRuns).all();
    expect(db().select().from(learnRuns).all()).toHaveLength(1);
    expect(run).toMatchObject({ trigger: 'auto', maxStatusEventId: db().select().from(statusEvents).all().at(-1)!.id });
  });

  it('a Done move with a note from any state fires the lessons hook; one without a note does not', async () => {
    const hook = vi.fn();
    f.svc.onLessons(hook);
    const a = job();
    f.svc.setStatus(a, 'applied', 'user');
    await tick();
    hook.mockClear();
    f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned', note: '  ' }); // Applied -> Done: no signal row, so only the note can fire it
    await tick();
    expect(hook).not.toHaveBeenCalled();
    const b = job();
    f.svc.setStatus(b, 'applied', 'user');
    await tick();
    hook.mockClear();
    f.svc.setStatus(b, 'done', 'user', { outcome: 'Abandoned', note: 'ghosted' });
    await tick();
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('a comment job is one new lesson, its pass row is not counted again', async () => {
    rated(5);
    svc.onModuleInit();
    const m = (t: { id: number }[]) => t.at(-1)?.id ?? 0;
    db().insert(learnRuns).values({ state: 'done', fresh: false, rated: 5, weight: 5, maxEventId: m(db().select().from(ratingEvents).all()), maxStatusEventId: m(db().select().from(statusEvents).all()), jobIds: [], sentIds: [], startedAt: new Date() }).run();
    const before = 1;
    for (let i = 0; i < 4; i++) f.svc.setStatus(job(), 'done', 'user', { outcome: 'Abandoned', note: `n${i}` }); // pass row 0.5 + comment 1 = 1 each, not 1.5
    await tick();
    expect(db().select().from(learnRuns).all()).toHaveLength(before);
  });

  it('nothing runs, and nothing is logged, while Claude is paused, below 5 rated, or when the last run (even failed) is under 5 lessons behind', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    svc.onModuleInit();
    const four = rated(4);
    for (const id of four.slice(0, 2)) f.svc.setStatus(id, 'applied', 'user'); // 4 rated + 1 of signals: 5 new lessons
    await tick();
    expect(db().select().from(learnRuns).all()).toHaveLength(0);
    paused = { kind: 'ai_quota', message: 'm' };
    rated(1);
    await tick();
    expect(db().select().from(learnRuns).all()).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
    paused = undefined;
    const max = db().select().from(ratingEvents).all().at(-1)!.id;
    db().insert(learnRuns).values({ state: 'failed', fresh: false, rated: 5, weight: 5, maxEventId: max, jobIds: [], sentIds: [], startedAt: new Date() }).run();
    rated(1);
    await tick();
    expect(db().select().from(learnRuns).all()).toHaveLength(1);
  });

  it('a moveBack that 409s triggers nothing', async () => {
    for (const id of [job(), job(), job(), job(), job()]) f.svc.setScores(id, historyOverall(7)); // 5 new lessons, no hook yet
    await tick();
    svc.onModuleInit();
    db().update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    const id = f.svc.create(['https://b.com/j/1'], false).created[0].id;
    f.scoreDone(id, 3);
    // Saved scores that keep it under the line: 409 after setScores wrote inside the move's transaction, which rolls back.
    expect(() => f.svc.moveBack(id, latestEvent(id), { pay: 4, skills: 5 })).toThrow(new ConflictException('Your scores keep it below your line of 5.'));
    await tick();
    expect(db().select().from(learnRuns).all()).toHaveLength(0);
    f.svc.setScores(id, { pay: 3 }); // a write that commits does trigger
    await tick();
    expect(db().select().from(learnRuns).all()).toHaveLength(1);
  });

  it('a note-only save triggers like any other committed write: nothing while Claude is paused, a run once the pause lifts (I8)', async () => {
    const ids = rated(5); // 5 new lessons, no hook registered yet
    await tick();
    expect(db().select().from(learnRuns).all()).toHaveLength(0);
    paused = { kind: 'ai_quota', message: 'm' };
    svc.onModuleInit();
    f.svc.setScores(ids[0], { note: { pay: 'still worth it' } }); // a note-only write: no new lesson, but the hook fires
    await tick();
    expect(db().select().from(learnRuns).all()).toHaveLength(0); // paused: maybeLearn returns before the threshold
    paused = undefined; // what POST /api/ai/resume does
    f.svc.setScores(ids[1], { note: { pay: 'still worth it' } });
    await tick();
    const [run] = db().select().from(learnRuns).all();
    expect(run).toMatchObject({ state: 'running', trigger: 'auto' });
  });

  it('a throwing learn never fails the rating write', async () => {
    svc.onModuleInit();
    const spy = vi.spyOn(svc, 'learn').mockImplementation(() => {
      throw new Error('learn broke');
    });
    rated(5);
    await tick();
    expect(spy).toHaveBeenCalled(); // every hook of the 5 writes ran after all 5 committed
    expect(db().select().from(ratingEvents).all()).toHaveLength(5);
  });

  it('boot marks a running row failed', () => {
    const { id } = db().insert(learnRuns).values({ state: 'running', fresh: false, rated: 5, weight: 5, maxEventId: 0, jobIds: [], sentIds: [], startedAt: new Date() })
      .returning({ id: learnRuns.id }).get();
    svc.onModuleInit();
    expect(runRow(id)).toMatchObject({ state: 'failed', error: copy.learning.restarted });
    expect(runRow(id).finishedAt).not.toBeNull();
  });
});

describe('deleted preferences and deleted rules are capped apart in the learn prompt (sanitize r2 J)', () => {
  const del = (text: string, kind: 'pref' | 'dealbreaker', day: number) =>
    db().insert(learnedPrefs).values({ text, origin: 'learned', kind, state: 'deleted', createdAt: new Date(0), updatedAt: new Date(0), deletedAt: new Date(Date.UTC(2026, 0, day)) }).run();
  const sentDeleted = (prompt: string) => (JSON.parse(/Deleted preferences and rules, with the date deleted: (.*)/.exec(prompt)![1]) as { text: string; at: string }[]).map((d) => d.text);
  it(`${DELETED_MAX + 5} newer deleted rules do not push 3 older deleted preferences out: each kind keeps its newest ${DELETED_MAX}`, async () => {
    rated(5);
    for (let i = 0; i < 3; i++) del(`old pref ${i}`, 'pref', 1 + i);
    for (let i = 0; i < DELETED_MAX + 5; i++) del(`rule ${i}`, 'dealbreaker', 10 + i);
    for (let i = 0; i < DELETED_MAX + 2; i++) del(`pref ${i}`, 'pref', 1 + (i % 28));
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await vi.waitFor(() => expect(ai.prompts.length).toBe(1));
    const sent = sentDeleted(ai.prompts[0]);
    expect(sent.filter((t) => t.startsWith('rule '))).toHaveLength(DELETED_MAX);
    expect(sent.filter((t) => t.startsWith('rule ')).sort()).toEqual(Array.from({ length: DELETED_MAX }, (_, i) => `rule ${i + 5}`).sort()); // the 5 oldest rules are cut
    expect(sent.filter((t) => !t.startsWith('rule '))).toHaveLength(DELETED_MAX);
    await ai.release({ preferences: [], dealbreakers: [] });
    await settled(runId);
  });
  it('with few of either kind, both are sent, each kind newest deleted first', async () => {
    rated(5);
    del('pref b', 'pref', 7); // inserted first: the order of ids must not be the order of dates
    del('rule a', 'dealbreaker', 5);
    del('pref a', 'pref', 3);
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await vi.waitFor(() => expect(ai.prompts.length).toBe(1));
    expect(sentDeleted(ai.prompts[0])).toEqual(['pref b', 'pref a', 'rule a']); // each kind newest first; the kinds are not merged
    await ai.release({ preferences: [], dealbreakers: [] });
    await settled(runId);
  });
});

describe('the comment jobs are read once per call (sanitize r2 H, r3 D)', () => {
  const seed = () => {
    rated(3);
    const ids = ['no c#', 'no java'].map((note) => { const id = job(); f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned', note }); return id; });
    seedRule(f, { text: 'Post requires C#', jobs: ids });
    db().update(profile).set({ useLearned: true }).run();
  };
  const comments = () => commentJobs(f.handle);
  it('data(), maybeLearn() and scorePrefs() each read them once, however many rules and rows they handle', () => {
    seed();
    expect(reads(comments, () => svc.data())).toBe(1);
    const learn = vi.spyOn(svc, 'learn').mockReturnValue({ runId: 0 });
    expect(reads(comments, () => svc.maybeLearn())).toBe(1);
    expect(learn).toHaveBeenCalledTimes(1); // it did get as far as the new-lessons check
    const target = job();
    expect(scorePrefs(f.handle, target)).not.toBeNull(); // the rule backs by 2 comments, the prefs switch is on: the read ran its whole path
    expect(reads(comments, () => scorePrefs(f.handle, target))).toBe(1);
  });
  it('the reference reader sees a miss: a call that reads twice counts 2', () => {
    seed();
    expect(reads(comments, () => { comments(); comments(); })).toBe(2);
  });
  it('data() computes the backing once, however many rules it shows', () => {
    seed();
    seedRule(f, { text: 'Post requires Go', jobs: [] });
    const threshold = () => db().select({ b: profile.autoDismissBelow }).from(profile).where(eq(profile.id, 1)).get(); // the first statement backing() prepares
    expect(reads(threshold, () => svc.data())).toBe(1);
  });
});

describe('I1', () => {
  it('a score run completes while a learn call is held open', async () => {
    rated(5);
    svc.addPref('Remote only');
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    const id = job();
    seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { facts: [] } });
    seedRun(f, { jobId: id, kind: 'score', state: 'running' });
    const run = db().select().from(runs).where(eq(runs.jobId, id)).all().at(-1)!;
    const res = await handlers({ handle: f.handle, reader: new FakeReader(), models: ai.models, now: () => f.clock.t })
      .score(run, { signal: new AbortController().signal, profile: { version: 1, prefsJson: '{}', resumeText: 'cv', linkedinText: null } });
    expect(res.output).toMatchObject({ score: 7, learned: { sent: [expect.any(Number)] } });
    expect(runRow(runId).state).toBe('running');
    await ai.release({ preferences: [] });
    await settled(runId);
  });
});

describe("a data migration's rows", () => {
  it('make no job newly or recently rated', () => {
    const ids = rated(4);
    const names = () => svc.data().ratedNames;
    f.svc.setScores(ids[0], { pay: 2 }); // so the oldest stays rated once its overall is cleared
    for (const id of ids.slice(1)) f.svc.setScores(id, { pay: 3 });
    const before = names();
    f.handle.db.insert(ratingEvents).values({ jobId: ids[0], kind: 'score', by: 'user', criterion: 'overall', value: null, source: 'migration', at: new Date(f.clock.t) }).run();
    expect(names()).toEqual(before);
  });
});

describe('preferences and data', () => {
  it('rules never reach the prefs consumers: data().prefs lists none; 7 prefs and 1 rule still take an 8th pref', () => {
    seedRule(f, { text: 'R' });
    for (let i = 0; i < 7; i++) svc.addPref(`p${i}`);
    expect(svc.data().prefs.map((p) => p.text)).toEqual(Array.from({ length: 7 }, (_, i) => `p${i}`));
    expect(() => svc.addPref('p7')).not.toThrow();
    expect(svc.data().prefs).toHaveLength(8);
  });

  it('add, edit, delete and restore bump rev; edit makes it yours; the cap refuses add and restore', () => {
    const id = learnedPref('L');
    svc.editPref(id, 'L mine');
    svc.setPrefState(id, 'deleted');
    svc.setPrefState(id, 'active');
    expect(db().select().from(learnedPrefs).where(eq(learnedPrefs.id, id)).get()).toMatchObject({ text: 'L mine', origin: 'user', state: 'active', rev: 3, deletedAt: null });
    svc.setPrefState(id, 'deleted');
    for (let i = 0; i < 8; i++) svc.addPref(`p${i}`);
    expect(() => svc.addPref('ninth')).toThrow(copy.learning.full);
    expect(() => svc.setPrefState(id, 'active')).toThrow(new ConflictException(copy.learning.full));
    expect(() => svc.editPref(id, 'x')).toThrow(ConflictException); // a deleted row is not edited
    const gone = db().insert(learnedPrefs).values({ text: 'old', origin: 'learned', state: 'replaced', createdAt: new Date(), updatedAt: new Date() }).returning().get().id;
    expect(() => svc.setPrefState(gone, 'deleted')).toThrow(new ConflictException(copy.learning.changed));
    expect(db().select().from(learnedPrefs).where(eq(learnedPrefs.id, gone)).get()!.state).toBe('replaced');
    expect(active()).toHaveLength(8);
  });

  it('saving a learned preference unchanged (after the trim) changes nothing: still learned, same rev', () => {
    const id = learnedPref('L', 3);
    const before = db().select().from(learnedPrefs).where(eq(learnedPrefs.id, id)).get()!;
    svc.editPref(id, 'L');
    svc.editPref(id, '  L  ');
    expect(db().select().from(learnedPrefs).where(eq(learnedPrefs.id, id)).get()).toEqual(before);
    svc.editPref(id, 'L2');
    expect(db().select().from(learnedPrefs).where(eq(learnedPrefs.id, id)).get()).toMatchObject({ text: 'L2', origin: 'user', rev: before.rev + 1 });
  });

  it('asking for the state a preference already has changes nothing, even at the cap: no rev bump, no 409', () => {
    const gone = learnedPref('gone');
    svc.setPrefState(gone, 'deleted');
    for (let i = 0; i < 8; i++) svc.addPref(`p${i}`);
    const row = (id: number) => db().select().from(learnedPrefs).where(eq(learnedPrefs.id, id)).get()!;
    expect(active()).toHaveLength(8);
    const on = db().select().from(learnedPrefs).where(eq(learnedPrefs.text, 'p0')).get()!.id;
    const [beforeOn, beforeGone] = [row(on), row(gone)];
    expect(() => svc.setPrefState(on, 'active')).not.toThrow();
    expect(() => svc.setPrefState(gone, 'deleted')).not.toThrow();
    expect([row(on), row(gone)]).toEqual([beforeOn, beforeGone]);
  });

  it('data: counts, names, preferences (yours first, then by support), and run', async () => {
    const ids = rated(5);
    f.svc.setStatus(ids[0], 'applied', 'user');
    const strong = learnedPref('strong', 4);
    const weak = learnedPref('weak', 2);
    const mine = svc.addPref('mine').prefs[0].id;
    const d = svc.data();
    expect(d).toMatchObject({
      rated: 5, use: true, run: null,
      signals: { rated: 5, movedBack: 0, applied: 1, pass: 0, ok: 0, weight: 5.5 },
      agreement: { counted: 5, all: { within: 5, of: 5 } },
    });
    expect(d.ratedNames).toEqual([`Co ${n}`, `Co ${n - 1}`, `Co ${n - 2}`]);
    // The card's company: a client the research since the read found wins over the post's company.
    seedRun(f, { jobId: ids[4], kind: 'research', state: 'done', output: { client: { name: 'Real Client', how: 'h' }, companyKey: 'real client', facts: [] } });
    expect(svc.data().ratedNames[0]).toBe('Real Client');
    expect(d.prefs.map((p) => p.id)).toEqual([mine, strong, weak]);
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    expect(svc.data()).toMatchObject({ run: { state: 'running' } });
    await ai.release(new Error('nope'));
    await settled(runId);
    expect(svc.data().run).toMatchObject({ state: 'failed', error: 'nope' });
  });

  it('a hand job whose typed placeholder company research could not use is named as typed', () => {
    const r = f.svc.createManual({ company: 'Confidential', title: 'Designer' });
    const id = 'created' in r ? r.created.id : expect.unreachable('not created');
    seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { client: null, why: 'no name' } });
    f.svc.setScores(id, historyOverall(6));
    expect(svc.data().ratedNames).toEqual(['Confidential']);
  });
});

const latestEvent = (id: number) => f.svc.list().rejected.find((r) => r.jobId === id)!.eventId;

describe('learned rules in finish', () => {
  const T = 'Post requires C#';
  beforeEach(() => {
    rated(5);
    db().update(profile).set({ autoDismissOn: true }).run(); // the line is 6, N is 2
  });
  /** A job the user passed with a note. */
  const cj = (note = 'no c#', o: Parameters<typeof job>[0] = {}) => {
    const id = job(o);
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned', note });
    return id;
  };
  const rule = (text: string, jobIds: number[], from: number | null = null, o: Partial<DistilledRule> = {}): DistilledRule =>
    ({ text, jobs: jobIds, from: from === null ? null : `d${from}`, replaces: null, conflict: null, ...o });
  const bump = () => { f.clock.t += 1000; };
  /** One learn run released with `dealbreakers`; the clock moves on first, so everything written before is older than the run. */
  const go = async (dealbreakers: unknown, fresh = false) => {
    bump();
    const { runId } = svc.learn({ fresh, trigger: 'manual' });
    await ai.release({ preferences: [], dealbreakers });
    await settled(runId);
    expect(runRow(runId).state).toBe('done');
    return runId;
  };
  const rows = () => db().select().from(learnedPrefs).where(eq(learnedPrefs.kind, 'dealbreaker')).orderBy(asc(learnedPrefs.id)).all();
  const live = () => rows().filter((r) => r.state === 'active');
  const stateOf = (id: number) => rows().find((r) => r.id === id)!;
  const moveBack = (ruleId: number, text: string) => {
    const m = job();
    f.svc.moveBack(m, rejectedBy(f, m, [{ id: ruleId, text }]));
  };
  const setProfile = (prefs: object) => db().update(profile).set({ prefsJson: JSON.stringify(prefs) }).run();
  const logged = () => vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  const ruleLog = (spy: ReturnType<typeof logged>) => spy.mock.calls.find(([m]) => (m as { event?: string }).event === 'learn-rules')![0];

  it('a fabricated id, a rated-9 job and a comment job not sent do not count; a rule left with none is not stored', async () => {
    const good = cj();
    const nine = job();
    f.svc.setScores(nine, historyOverall(9));
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    const unsent = cj('written after the run started');
    await ai.release({ preferences: [], dealbreakers: [rule('A', [999_999, nine, unsent]), rule('B', [999_999, nine, unsent, good])] });
    await settled(runId);
    expect(live().map((r) => ({ text: r.text, jobs: r.jobsJson, support: r.support }))).toEqual([{ text: 'B', jobs: [good], support: 1 }]);
  });

  it('a rated-9 job whose comment came after the run started is no backing: the comment was not sent and the rating is above the line', async () => {
    const x = job();
    f.svc.setScores(x, historyOverall(9));
    const good = cj();
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    f.svc.setStatus(x, 'done', 'user', { outcome: 'Abandoned', note: 'written after the run started' });
    await ai.release({ preferences: [], dealbreakers: [rule('A', [x]), rule('B', [x, good])] });
    await settled(runId);
    expect(live().map((r) => ({ text: r.text, jobs: r.jobsJson }))).toEqual([{ text: 'B', jobs: [good] }]);
  });

  it('a text dropped by two runs returns only on a comment newer than the NEWEST drop, not the oldest', async () => {
    const drop = () => db().insert(learnRuns).values({ state: 'done', fresh: false, rated: 5, weight: 5, maxEventId: 0, jobIds: [], sentIds: [], startedAt: new Date(f.clock.t), finishedAt: new Date(f.clock.t), droppedJson: [T] }).run();
    bump();
    drop();
    bump();
    const between = cj(); // after the first drop, before the second
    bump();
    drop();
    await go([rule(T, [between])]);
    expect(live()).toEqual([]);
    const after = cj(); // newer than both drops
    await go([rule(T, [after])]);
    expect(live().map((r) => r.text)).toEqual([T]);
  });

  it('an item whose text equals a chip of the user is not stored and counts covered; another item is', async () => {
    setProfile({ note: '', dealbreakers: ['Post requires C#'] });
    const c = cj();
    const log = logged();
    await go([rule(' POST REQUIRES c# ', [c]), rule('Other', [c])]);
    expect(live().map((r) => r.text)).toEqual(['Other']);
    expect(log.mock.calls.find(([m]) => (m as { event?: string }).event === 'learn-rules')![0]).toMatchObject({ written: 1, covered: 1 });
  });

  it('a job cited twice counts once', async () => {
    const c = cj();
    await go([rule('Once', [c, c])]);
    expect(live()).toMatchObject([{ jobsJson: [c], support: 1 }]);
  });

  it('replaces leaves alone a row whose restating item the run did not store', async () => {
    const c1 = cj();
    const c2 = cj();
    const p = seedRule(f, { text: T, jobs: [c1, c2] });
    moveBack(p, T);
    moveBack(p, T);
    await go([]); // T is dropped
    const r = seedRule(f, { text: 'Rule R', jobs: [c1, c2] });
    await go([rule(T, [c1, c2], r), rule('Newer rule', [c1, c2], null, { replaces: `d${r}` })]); // R rewritten to the dropped text on old comments: not stored, R stays
    expect(live().map((x) => x.text)).toEqual(['Rule R', 'Newer rule']);
    expect(stateOf(r)).toMatchObject({ state: 'active', block: null });
  });

  describe('a rewrite item that stores nothing leaves its source unblocked by a replaces naming it', () => {
    const arms: [string, (c: number[]) => DistilledRule[], string?][] = [
      ['unbacked', (c) => [rule('Rewritten A', [], 0)]],
      ['chip-covered', (c) => [rule('Chip text', c, 0)], 'Chip text'],
      ['bad length', (c) => [rule('x'.repeat(201), c, 0)]],
      ['duplicate text', (c) => [rule('Same text', c), rule('Same text', c, 0)]],
    ];
    for (const [name, items, chip] of arms) {
      it(name, async () => {
        const c1 = cj(); const c2 = cj();
        const a = seedRule(f, { text: 'Rule A', jobs: [c1, c2] });
        if (chip) setProfile({ dealbreakers: [chip] });
        const out = items([c1, c2]).map((r) => (r.from === 'd0' ? { ...r, from: `d${a}` } : r));
        await go([...out, rule('Replacer', [c1, c2], null, { replaces: `d${a}` })]);
        expect(stateOf(a)).toMatchObject({ state: 'active', block: null });
        expect(rows().filter((r) => r.state === 'replaced')).toEqual([]);
      });
    }

    it('stale', async () => {
      const c1 = cj(); const c2 = cj();
      const a = seedRule(f, { text: 'Rule A', jobs: [c1, c2] });
      const e = seedRule(f, { text: 'Edited', jobs: [c1, c2] });
      const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
      db().update(learnedPrefs).set({ rev: 1, text: 'Edited by hand' }).where(eq(learnedPrefs.id, e)).run();
      // from names the stale row but the text is Rule A's: the source resolves to A by text, and the item stores nothing
      await ai.release({ preferences: [], dealbreakers: [rule('Rule A', [c1, c2], e), rule('Replacer', [c1, c2], null, { replaces: `d${a}` })] });
      await settled(runId);
      expect(stateOf(a)).toMatchObject({ state: 'active', block: null });
    });

    it('control: a stored rewrite with a replaces on another row still blocks that row', async () => {
      const c1 = cj(); const c2 = cj();
      const a = seedRule(f, { text: 'Rule A', jobs: [c1, c2] });
      const b = seedRule(f, { text: 'Rule B', jobs: [c1, c2] });
      await go([rule('Rewritten A', [c1, c2], a), rule('Replacer', [c1, c2], null, { replaces: `d${b}` })]);
      expect(stateOf(b)).toMatchObject({ state: 'active', block: 'newer' });
    });
  });

  it('a job rated below the line backs a rule only while its lesson was sent', async () => {
    const old = job();
    f.svc.setScores(old, historyOverall(3));
    rated(60); // the 60 newest lessons go; the oldest does not
    const fresh = job();
    f.svc.setScores(fresh, historyOverall(3));
    await go([rule('Sent', [fresh]), rule('Unsent', [old])]);
    expect(live().map((r) => r.text)).toEqual(['Sent']);
  });

  it.each([
    ['contracts fine when remote', 'contracts fine when remote', 'verified against the note'],
    ['no full onsite', 'no full onsite', 'verified against a chip'],
    ['remote only', 'The learn run says it conflicts with "remote only"', 'unverified'],
  ])('conflict verified against the note or a chip: block conflict with the quote; unverified: block conflict with "The learn run says ..." (%s, %s)', async (conflict, why) => {
    setProfile({ note: 'Long-term contracts fine when remote', dealbreakers: ['No full onsite'] });
    const c = cj();
    await go([rule(T, [c], null, { conflict })]);
    expect(live()).toMatchObject([{ block: 'conflict', blockWhy: why }]);
  });

  it.each([
    ['one word found in the note', 'remote'],
    ['two words found in the note', 'contracts fine'],
  ])('a conflict quote of under 3 words is unverified even when the note holds it (%s)', async (_n, conflict) => {
    setProfile({ note: 'Long-term contracts fine when remote', dealbreakers: [] });
    const c = cj();
    await go([rule(T, [c], null, { conflict })]);
    expect(live()).toMatchObject([{ block: 'conflict', blockWhy: `The learn run says it conflicts with "${conflict}"` }]);
  });

  it('a one-word quote equal to a chip, in another case, is verified', async () => {
    setProfile({ note: '', dealbreakers: ['Onsite'] });
    const c = cj();
    await go([rule(T, [c], null, { conflict: ' onsite ' })]);
    expect(live()).toMatchObject([{ block: 'conflict', blockWhy: 'onsite' }]);
  });

  it('a conflict quote is clipped to 200 characters, verified or not', async () => {
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' '); // 3+ words, over 200 characters
    setProfile({ note: long, dealbreakers: [] });
    const c = cj();
    const c2 = cj();
    await go([rule(T, [c], null, { conflict: long }), rule('Post requires Go', [c2], null, { conflict: `x ${long}` })]);
    const [verified, unverified] = live();
    expect(Array.from(verified.blockWhy!)).toHaveLength(200);
    expect(long.startsWith(verified.blockWhy!)).toBe(true);
    expect(unverified.blockWhy).toBe(`The learn run says it conflicts with "${Array.from(`x ${long}`).slice(0, 200).join('')}"`);
  });

  it.each([['same text', T], ['rewritten text', 'Post requires C# or .NET']])('a from restating a userOn=false row writes a new row with userOn false, same block and blockWhy (%s)', async (_n, text) => {
    const c = cj();
    const old = seedRule(f, { text: T, jobs: [c], block: 'newer', blockWhy: 'Newer text', userOn: false });
    await go([rule(text, [c], old)]);
    expect(stateOf(old).state).toBe('replaced');
    expect(live()).toMatchObject([{ text, block: 'newer', blockWhy: 'Newer text', userOn: false }]);
  });

  it('a restate never turns a blocked rule on: conflict (quote still in the note) and newer rows keep block, blockWhy, userOn', async () => {
    setProfile({ note: 'Long-term contracts fine when remote', dealbreakers: [] });
    const c = cj();
    const a = seedRule(f, { text: 'Rule A', jobs: [c], block: 'conflict', blockWhy: 'contracts fine when remote', userOn: null });
    const b = seedRule(f, { text: 'Rule B', jobs: [c], block: 'newer', blockWhy: 'Rule A', userOn: true });
    const u = seedRule(f, { text: 'Rule U', jobs: [c], block: 'conflict', blockWhy: 'The learn run says it conflicts with "zzz"', userOn: null });
    await go([rule('Rule A', [c], a), rule('Rule B', [c], b), rule('Rule U', [c], u)]);
    expect(live().map(({ text, block, blockWhy, userOn }) => ({ text, block, blockWhy, userOn }))).toEqual([
      { text: 'Rule A', block: 'conflict', blockWhy: 'contracts fine when remote', userOn: null },
      { text: 'Rule B', block: 'newer', blockWhy: 'Rule A', userOn: true },
      { text: 'Rule U', block: 'conflict', blockWhy: 'The learn run says it conflicts with "zzz"', userOn: null },
    ]);
  });

  it('a conflict block clears when its quote is no longer in the note or chips', async () => {
    setProfile({ note: 'Contracts are out', dealbreakers: [] });
    const c = cj();
    const a = seedRule(f, { text: 'Rule A', jobs: [c], block: 'conflict', blockWhy: 'contracts fine when remote', userOn: null });
    await go([rule('Rule A', [c], a)]);
    expect(live()).toMatchObject([{ block: null, blockWhy: null }]);
  });

  it('replaces sets block newer with the new text on the older row; a userOn=true row keeps userOn', async () => {
    const c = cj();
    const c2 = cj();
    const old = seedRule(f, { text: 'Old rule', jobs: [c, c2], userOn: true });
    const before = stateOf(old);
    const log = logged();
    await go([rule('New rule', [c, c2], null, { replaces: `d${old}` })]);
    expect(log.mock.calls.find(([m]) => (m as { event?: string }).event === 'learn-rules')![0]).toMatchObject({ written: 1, replaced: 0, turnedOff: 1 });
    expect(stateOf(old)).toMatchObject({ state: 'active', block: 'newer', blockWhy: 'New rule', userOn: true, rev: before.rev });
  });

  it('replaces leaves alone a row the run replaces', async () => {
    const c1 = cj();
    const c2 = cj();
    const dropping = seedRule(f, { text: 'Weak', jobs: [c1] }); // support 1 < N, not restated: replaced
    await go([rule('New 2', [c1, c2], null, { replaces: `d${dropping}` })]);
    expect(stateOf(dropping)).toMatchObject({ state: 'replaced', block: null });
  });

  it('replaces naming a row the run restates blocks the restated row\'s new row as newer; the other rows stay unblocked', async () => {
    const c1 = cj();
    const c2 = cj();
    const restated = seedRule(f, { text: 'Restated', jobs: [c1, c2] });
    const other = seedRule(f, { text: 'Other', jobs: [c1, c2] });
    const log = logged();
    await go([rule('Restated', [c1, c2], restated), rule('Other', [c1, c2], other), rule('New', [c1, c2], null, { replaces: `d${restated}` })]);
    expect(stateOf(restated)).toMatchObject({ state: 'replaced', block: null });
    expect(live().map((r) => ({ text: r.text, block: r.block, blockWhy: r.blockWhy }))).toEqual(expect.arrayContaining([
      { text: 'Restated', block: 'newer', blockWhy: 'New' }, { text: 'Other', block: null, blockWhy: null }, { text: 'New', block: null, blockWhy: null },
    ]));
    expect(log.mock.calls.find(([m]) => (m as { event?: string }).event === 'learn-rules')![0]).toMatchObject({ turnedOff: 1 });
  });

  describe('a replaces disables the older rule only when the replacing rule can itself reject', () => {
    const states = () => Object.fromEntries(ruleStates(f.handle).map((s) => [s.row.text, { state: s.state, block: s.row.block }]));
    it('replacer waiting (1 comment at N=2): the older rule, restated or not, stays rejecting', async () => {
      const [c1, c2, c3] = [cj(), cj(), cj()];
      const restated = seedRule(f, { text: 'Restated', jobs: [c1, c2] });
      const plain = seedRule(f, { text: 'Plain', jobs: [c1, c2] });
      const log = logged();
      await go([rule('Restated', [c1, c2], restated), rule('Plain', [c1, c2], plain), rule('New A', [c3], null, { replaces: `d${restated}` }), rule('New B', [c3], null, { replaces: `d${plain}` })]);
      expect(states()).toMatchObject({ Restated: { state: 'rejecting', block: null }, Plain: { state: 'rejecting', block: null }, 'New A': { state: 'waiting' }, 'New B': { state: 'waiting' } });
      expect(log.mock.calls.find(([m]) => (m as { event?: string }).event === 'learn-rules')![0]).toMatchObject({ turnedOff: 0 });
    });
    it('replacer blocked by the user\'s note (conflict): the older rule stays rejecting', async () => {
      const [c1, c2] = [cj(), cj()];
      const restated = seedRule(f, { text: 'Restated', jobs: [c1, c2] });
      const plain = seedRule(f, { text: 'Plain', jobs: [c1, c2] });
      setProfile({ note: 'Long-term contracts fine when remote', dealbreakers: [] });
      await go([rule('Restated', [c1, c2], restated), rule('Plain', [c1, c2], plain),
        rule('New A', [c1, c2], null, { replaces: `d${restated}`, conflict: 'contracts fine when remote' }), rule('New B', [c1, c2], null, { replaces: `d${plain}`, conflict: 'contracts fine when remote' })]);
      expect(states()).toMatchObject({ Restated: { state: 'rejecting' }, Plain: { state: 'rejecting' }, 'New A': { state: 'off', block: 'conflict' }, 'New B': { state: 'off', block: 'conflict' } });
    });
    it('replacer the user switched off (a userOn=false twin): the older rule stays rejecting', async () => {
      const [c1, c2] = [cj(), cj()];
      const old = seedRule(f, { text: 'Old', jobs: [c1, c2] });
      seedRule(f, { text: 'New', jobs: [c1, c2], userOn: false, state: 'replaced' });
      await go([rule('Old', [c1, c2], old), rule('New', [c1, c2], null, { replaces: `d${old}` })]);
      expect(states()).toMatchObject({ Old: { state: 'rejecting', block: null }, New: { state: 'off' } });
    });
    it('replacer rejecting: the older rule is blocked newer and counted, restated or not; a restated older rule\'s new row is the blocked one', async () => {
      const [c1, c2] = [cj(), cj()];
      const restated = seedRule(f, { text: 'Restated', jobs: [c1, c2] });
      const plain = seedRule(f, { text: 'Plain', jobs: [c1, c2] });
      const other = seedRule(f, { text: 'Other', jobs: [c1, c2] });
      const log = logged();
      await go([rule('Restated', [c1, c2], restated), rule('Other', [c1, c2], other), rule('New A', [c1, c2], null, { replaces: `d${restated}` }), rule('New B', [c1, c2], null, { replaces: `d${plain}` })]);
      expect(states()).toMatchObject({ Restated: { state: 'off', block: 'newer' }, Plain: { state: 'off', block: 'newer' }, Other: { state: 'rejecting' }, 'New A': { state: 'rejecting' }, 'New B': { state: 'rejecting' } });
      expect(log.mock.calls.find(([m]) => (m as { event?: string }).event === 'learn-rules')![0]).toMatchObject({ turnedOff: 2 });
    });
    // Ruling: a replaces applies only when the replacing rule is NEWER (later lineage origin) than its target and can reject after the run.
    const reset = () => { for (const r of live()) f.handle.db.update(learnedPrefs).set({ state: 'replaced' }).where(eq(learnedPrefs.id, r.id)).run(); };
    it('mutual replaces in one run: only the newer rule applies, so the older is blocked and the newer stays on (either order of the items)', async () => {
      for (const flip of [false, true]) {
        const [c1, c2] = [cj(), cj()];
        const tag = flip ? 'F' : 'G';
        const a = seedRule(f, { text: `Alpha${tag}`, jobs: [c1, c2] });
        const b = seedRule(f, { text: `Beta${tag}`, jobs: [c1, c2] });
        const items = [rule(`Alpha${tag}`, [c1, c2], a, { replaces: `d${b}` }), rule(`Beta${tag}`, [c1, c2], b, { replaces: `d${a}` })];
        await go(flip ? items.reverse() : items);
        expect(states()).toMatchObject({ [`Alpha${tag}`]: { state: 'off', block: 'newer' }, [`Beta${tag}`]: { state: 'rejecting', block: null } });
        reset();
      }
    });
    it('a one-way replaces by an OLDER restated rule on a newer restated rule applies nothing; by a newer on an older it blocks the older', async () => {
      const [c1, c2] = [cj(), cj()];
      const a = seedRule(f, { text: 'OldR', jobs: [c1, c2] });
      const b = seedRule(f, { text: 'NewR', jobs: [c1, c2] });
      await go([rule('OldR', [c1, c2], a, { replaces: `d${b}` }), rule('NewR', [c1, c2], b)]);
      expect(states()).toMatchObject({ OldR: { state: 'rejecting' }, NewR: { state: 'rejecting' } });
      reset();
      const a2 = seedRule(f, { text: 'OldS', jobs: [c1, c2] });
      const b2 = seedRule(f, { text: 'NewS', jobs: [c1, c2] });
      await go([rule('OldS', [c1, c2], a2), rule('NewS', [c1, c2], b2, { replaces: `d${a2}` })]);
      expect(states()).toMatchObject({ OldS: { state: 'off', block: 'newer' }, NewS: { state: 'rejecting' } });
    });
    it('a conflict-blocked replacer the user switched back on can replace (the ruleStates predicate)', async () => {
      const [c1, c2] = [cj(), cj()];
      const y = seedRule(f, { text: 'Y', jobs: [c1, c2] });
      const x = seedRule(f, { text: 'X', jobs: [c1, c2], block: 'newer', blockWhy: 'something', userOn: true });
      await go([rule('Y', [c1, c2], y), rule('X', [c1, c2], x, { replaces: `d${y}` })]);
      expect(states()).toMatchObject({ X: { state: 'rejecting' }, Y: { state: 'off', block: 'newer' } });
    });
    it('two rewrites first written in one run that replace each other: the better-supported wins, equal support goes to the later item (both item orders)', async () => {
      for (const [ja, jb, winner] of [[3, 2, 'A2'], [2, 3, 'B2'], [2, 2, 'B2']] as const) {
        for (const flip of [false, true]) {
          const cs = [cj(), cj(), cj()];
          const t = `${ja}${jb}${flip ? 'F' : 'G'}`;
          const a = seedRule(f, { text: `A${t}`, jobs: cs });
          const b = seedRule(f, { text: `B${t}`, jobs: cs });
          const items = [rule(`A2${t}`, cs.slice(0, ja), a, { replaces: `d${b}` }), rule(`B2${t}`, cs.slice(0, jb), b, { replaces: `d${a}` })];
          await go(flip ? items.reverse() : items);
          const st = states();
          // equal support: the later item (B2 unless the order is flipped) wins
          const w = ja === jb ? (flip ? 'A2' : 'B2') : winner;
          const l = w === 'A2' ? 'B2' : 'A2';
          expect(st).toMatchObject({ [`${w}${t}`]: { state: 'rejecting', block: null }, [`${l}${t}`]: { state: 'off', block: 'newer' } });
          reset();
        }
      }
    });
    it('a plain new rule and a rewrite of the same older rule: the better-supported is newer, equal support goes to the later item (both item orders)', async () => {
      for (const [jp, jr] of [[3, 2], [2, 3], [2, 2], [3, 3]] as const) {
        for (const flip of [false, true]) {
          const cs = [cj(), cj(), cj()];
          const t = `${jp}${jr}${flip ? 'F' : 'G'}`;
          const b = seedRule(f, { text: `B${t}`, jobs: cs });
          const items = [rule(`P${t}`, cs.slice(0, jp), null, { replaces: `d${b}` }), rule(`R${t}`, cs.slice(0, jr), b)];
          await go(flip ? items.reverse() : items);
          const pNewer = jp !== jr ? jp > jr : flip; // equal: the later item is newer
          // P replaces B, whose new row is R: it applies only when P is newer than R
          expect(states()).toMatchObject(pNewer
            ? { [`P${t}`]: { state: 'rejecting' }, [`R${t}`]: { state: 'off', block: 'newer' } }
            : { [`P${t}`]: { state: 'rejecting' }, [`R${t}`]: { state: 'rejecting' } });
          reset();
        }
      }
    });
    it('new rules of one run are written in rank order (support asc, then item order), so every consumer lists them support desc, then id desc', async () => {
      const cs = [cj(), cj(), cj()];
      await go([rule('S3a', cs), rule('S2', cs.slice(0, 2)), rule('S3b', cs)]);
      expect(live().map((r) => r.text)).toEqual(['S2', 'S3a', 'S3b']); // ids: the later item is newer on equal support
      const want = ['S3b', 'S3a', 'S2'];
      expect(activeRules(f.handle).map((r) => r.text)).toEqual(want);
      expect(ruleStates(f.handle).map((s) => s.row.text)).toEqual(want);
      expect(svc.data().dealbreakers.map((r) => r.text)).toEqual(want);
      expect(scorePrefs(f.handle, job())?.rules.map((r) => r.text)).toEqual(want);
      await go([]); // the next learn prompt lists them the same way
      const sent = JSON.parse(ai.prompts[ai.prompts.length - 1].split('Current learned dealbreakers: ')[1].split('\n')[0]) as { text: string }[];
      expect(sent.map((r) => r.text)).toEqual(want);
    });
    it('a later run keeps the verdict of the run that wrote the rows: A (3 comments) vs B (2) replacing each other, both item orders', async () => {
      for (const flip of [false, true]) {
        const cs = [cj(), cj(), cj()];
        const t = flip ? 'F' : 'G';
        const b = seedRule(f, { text: `B${t}`, jobs: cs });
        const items = (a: number, r: number) => [rule(`PA${t}`, cs, a, { replaces: `d${r}` }), rule(`RB${t}`, cs.slice(0, 2), r, { replaces: `d${a}` })];
        const a0 = seedRule(f, { text: `A${t}`, jobs: cs });
        await go(flip ? items(a0, b).reverse() : items(a0, b));
        const on = { [`PA${t}`]: { state: 'rejecting', block: null }, [`RB${t}`]: { state: 'off', block: 'newer' } };
        expect(states()).toMatchObject(on);
        for (const flip2 of [false, true]) {
          const [pa, rb] = [live().find((r) => r.text === `PA${t}`)!.id, live().find((r) => r.text === `RB${t}`)!.id];
          const again = [rule(`PA${t}`, cs, pa, { replaces: `d${rb}` }), rule(`RB${t}`, cs.slice(0, 2), rb, { replaces: `d${pa}` })];
          await go(flip2 ? again.reverse() : again);
          expect(states()).toMatchObject(on);
        }
        reset();
      }
    });
    it('a plain new rule and a rewrite of one older rule keep their verdict in the next run (restating both, or only the winner)', async () => {
      for (const [jp, jr] of [[2, 3], [3, 2]] as const) {
        for (const flip of [false, true]) {
          const cs = [cj(), cj(), cj()];
          const t = `${jp}${jr}${flip ? 'F' : 'G'}`;
          const b = seedRule(f, { text: `B${t}`, jobs: cs });
          const first = [rule(`P${t}`, cs.slice(0, jp), null, { replaces: `d${b}` }), rule(`R${t}`, cs.slice(0, jr), b)];
          await go(flip ? first.reverse() : first);
          const before = states();
          const [p, r] = [live().find((x) => x.text === `P${t}`)!.id, live().find((x) => x.text === `R${t}`)!.id];
          await go([rule(`P${t}`, cs.slice(0, jp), p, { replaces: `d${r}` }), rule(`R${t}`, cs.slice(0, jr), r)]);
          expect(states()).toMatchObject(before);
          await go([rule(`P${t}`, cs.slice(0, jp), p, { replaces: `d${r}` })]);
          expect(states()[`P${t}`]).toEqual(before[`P${t}`]);
          reset();
        }
      }
    });
    it('two rewrites, the lesser one replacing the better supported: the verdict of the first run holds when the next run restates them', async () => {
      for (const flip of [false, true]) {
        const cs = [cj(), cj(), cj()];
        const t = flip ? 'F' : 'G';
        const [a, b] = [seedRule(f, { text: `A${t}`, jobs: cs }), seedRule(f, { text: `B${t}`, jobs: cs })];
        const first = [rule(`R1${t}`, cs.slice(0, 2), a, { replaces: `d${b}` }), rule(`R2${t}`, cs, b)];
        await go(flip ? first.reverse() : first);
        const both = { [`R1${t}`]: { state: 'rejecting', block: null }, [`R2${t}`]: { state: 'rejecting', block: null } };
        expect(states()).toMatchObject(both); // R2 is the better supported, so newer: R1's replaces applies to nothing
        const [r1, r2] = [live().find((x) => x.text === `R1${t}`)!.id, live().find((x) => x.text === `R2${t}`)!.id];
        await go([rule(`R1${t}`, cs.slice(0, 2), r1, { replaces: `d${r2}` }), rule(`R2${t}`, cs, r2)]);
        expect(states()).toMatchObject(both);
        reset();
      }
    });
    it('a rewrite of B and a same-text restate of C that replaces B: the rewrite is newer, so both stay on', async () => {
      for (const flip of [false, true]) {
        const cs = [cj(), cj(), cj()];
        const t = flip ? 'F' : 'G';
        const b = seedRule(f, { text: `B${t}`, jobs: cs });
        const c = seedRule(f, { text: `C${t}`, jobs: cs });
        const items = [rule(`R${t}`, cs.slice(0, 2), b), rule(`C${t}`, cs.slice(0, 2), c, { replaces: `d${b}` })];
        await go(flip ? items.reverse() : items);
        expect(states()).toMatchObject({ [`R${t}`]: { state: 'rejecting', block: null }, [`C${t}`]: { state: 'rejecting', block: null } });
        reset();
      }
    });
    it('a rewrite R of B (2 jobs) replaces C, whose same-text restate has 3 jobs: R is newer by lineage, so C goes off', async () => {
      for (const flip of [false, true]) {
        const cs = [cj(), cj(), cj()];
        const t = flip ? 'F' : 'G';
        const b = seedRule(f, { text: `B${t}`, jobs: cs });
        const c = seedRule(f, { text: `C${t}`, jobs: cs });
        const items = [rule(`R${t}`, cs.slice(0, 2), b, { replaces: `d${c}` }), rule(`C${t}`, cs, c)];
        await go(flip ? items.reverse() : items);
        expect(states()).toMatchObject({ [`R${t}`]: { state: 'rejecting', block: null }, [`C${t}`]: { state: 'off', block: 'newer' } });
        reset();
      }
    });
    it('a 3-cycle of replaces: only the newest rule\'s edge applies, A (oldest) is off and the newer two stay on (any item order)', async () => {
      for (const flip of [false, true]) {
        const [c1, c2] = [cj(), cj()];
        const t = flip ? 'F' : 'G';
        const a = seedRule(f, { text: `A${t}`, jobs: [c1, c2] });
        const b = seedRule(f, { text: `B${t}`, jobs: [c1, c2] });
        const c = seedRule(f, { text: `C${t}`, jobs: [c1, c2] });
        const items = [rule(`A${t}`, [c1, c2], a, { replaces: `d${b}` }), rule(`B${t}`, [c1, c2], b, { replaces: `d${c}` }), rule(`C${t}`, [c1, c2], c, { replaces: `d${a}` })];
        await go(flip ? items.reverse() : items);
        expect(states()).toMatchObject({ [`A${t}`]: { state: 'off', block: 'newer' }, [`B${t}`]: { state: 'rejecting' }, [`C${t}`]: { state: 'rejecting' } });
        reset();
      }
    });
    it('a mutual pair whose newer rule cannot reject (waiting) blocks nothing', async () => {
      const [c1, c2] = [cj(), cj()];
      const a = seedRule(f, { text: 'OlderOK', jobs: [c1, c2] });
      const b = seedRule(f, { text: 'NewerWaiting', jobs: [c1] });
      await go([rule('OlderOK', [c1, c2], a, { replaces: `d${b}` }), rule('NewerWaiting', [c1], b, { replaces: `d${a}` })]);
      expect(states()).toMatchObject({ OlderOK: { state: 'rejecting' }, NewerWaiting: { state: 'waiting' } });
    });
    it('a plain (unrestated) target is blocked only by a newer replacer, compared by lineage origin, not row id', async () => {
      const [c1, c2] = [cj(), cj()];
      const older = seedRule(f, { text: 'PlainOlder', jobs: [c1, c2] });
      const newer = seedRule(f, { text: 'PlainNewer', jobs: [c1, c2] });
      const lowRowOldLineage = seedRule(f, { text: 'HighRowOldLineage', jobs: [c1, c2], lineageId: older - 1 });
      await go([rule('PlainOlder', [c1, c2], older, { replaces: `d${newer}` }), rule('PlainOlder2', [c1, c2], null, { replaces: `d${lowRowOldLineage}` })]);
      // the older restated rule cannot replace the newer plain one; the brand-new rule replaces a plain rule whose lineage is older than its own id
      expect(states()).toMatchObject({ PlainOlder: { state: 'rejecting' }, PlainNewer: { state: 'rejecting' }, HighRowOldLineage: { state: 'off', block: 'newer' } });
    });
    it('a restated older rule cannot replace a plain row whose lineage is newer even though its row id is lower', async () => {
      const [c1, c2] = [cj(), cj()];
      const a = seedRule(f, { text: 'RowHigh', jobs: [c1, c2] });
      const plain = seedRule(f, { text: 'RowLowNewLineage', jobs: [c1, c2], lineageId: a + 100 }); // newer lineage, row id above a too
      const b = seedRule(f, { text: 'Replacer', jobs: [c1, c2], lineageId: a + 50 });
      await go([rule('Replacer', [c1, c2], b, { replaces: `d${plain}` })]);
      expect(states()).toMatchObject({ Replacer: { state: 'rejecting' }, RowLowNewLineage: { state: 'rejecting' } });
    });
    it('two restated rules compare by lineage origin, not row id (the lower row id is the newer lineage here)', async () => {
      const [c1, c2] = [cj(), cj()];
      const a = seedRule(f, { text: 'RowOlder', jobs: [c1, c2] });
      const b = seedRule(f, { text: 'RowNewer', jobs: [c1, c2], lineageId: a - 1 }); // higher row id, older lineage
      await go([rule('RowOlder', [c1, c2], a, { replaces: `d${b}` }), rule('RowNewer', [c1, c2], b)]);
      expect(states()).toMatchObject({ RowOlder: { state: 'rejecting' }, RowNewer: { state: 'off', block: 'newer' } });
    });
  });

  it('an item that restates a row and replaces it blocks nothing', async () => {
    const c1 = cj();
    const c2 = cj();
    const r = seedRule(f, { text: 'Self', jobs: [c1, c2] });
    await go([rule('Self', [c1, c2], r, { replaces: `d${r}` })]);
    expect(live()).toMatchObject([{ text: 'Self', block: null }]);
  });

  it('replaces naming a row the run named but did not store stays unblocked', async () => {
    const c1 = cj();
    const c2 = cj();
    const r = seedRule(f, { text: 'Restated', jobs: [c1, c2] });
    const nojobs = rule('Restated', [], r); // unbacked: skipped, but it names r
    await go([nojobs, rule('New', [c1, c2], null, { replaces: `d${r}` })]);
    expect(stateOf(r)).toMatchObject({ block: null });
  });

  describe('the pause, the drop and the zombie guard (I5)', () => {
    /** A rule backed by two comments, moved back twice: paused. */
    const paused = () => {
      const c1 = cj();
      const c2 = cj();
      const r = seedRule(f, { text: T, jobs: [c1, c2] });
      moveBack(r, T);
      moveBack(r, T);
      return { c1, c2, r };
    };
    const dropped = (id: number) => runRow(id).droppedJson;

    it('two move-backs pause; an unchanged from of the paused rule writes no row, replaces it and records its text in dropped_json', async () => {
      const { c1, c2, r } = paused();
      const log = logged();
      const id = await go([rule(T, [c1, c2], r)]);
      expect(live()).toEqual([]);
      expect(stateOf(r).state).toBe('replaced');
      expect(dropped(id)).toEqual([T]);
      expect(log.mock.calls.find(([m]) => (m as { event?: string }).event === 'learn-rules')![0]).toMatchObject({ written: 0, replaced: 1, turnedOff: 0, dropped: 1 });
    });

    it('a run that drops nothing stores null in dropped_json', async () => {
      const c = cj();
      expect(dropped(await go([rule(T, [c])]))).toBeNull();
    });

    it('the dropped text next run on old comments only: not stored', async () => {
      const { c1, c2, r } = paused();
      await go([rule(T, [c1, c2], r)]);
      await go([rule(T, [c1, c2])]);
      expect(live()).toEqual([]);
    });

    it('the dropped text next run with one comment newer than the drop: stored as a new lineage with 0 move-backs', async () => {
      const { c1, c2, r } = paused();
      await go([rule(T, [c1, c2], r)]);
      bump();
      const c3 = cj();
      await go([rule(T, [c1, c3])]);
      const [row] = live();
      expect(row).toMatchObject({ text: T, jobsJson: [c1, c3] });
      expect(row.lineageId).toBe(row.id);
      expect(row.lineageId).not.toBe(stateOf(r).lineageId);
      expect(moveBacksByLineage(f.handle).get(row.lineageId!) ?? []).toEqual([]);
      expect(ruleStates(f.handle)[0].moveBacks).toEqual([]);
    });

    it('a paused rule the run leaves out is replaced and its text dropped; relearned on old comments: not stored', async () => {
      const { c1, c2, r } = paused();
      const id = await go([]);
      expect(stateOf(r).state).toBe('replaced');
      expect(dropped(id)).toEqual([T]);
      await go([rule(T, [c1, c2])]);
      expect(live()).toEqual([]);
    });

    describe('a source row rewritten to a dropped text with no newer evidence (zombie skip)', () => {
      const O = 'Post requires Go';
      /** T is in dropped_json already, so a rewrite to it on old comments is skipped. */
      const droppedT = async () => {
        const { c1, c2, r } = paused();
        await go([]);
        expect(stateOf(r).state).toBe('replaced');
        return { c1, c2 };
      };

      it('a paused source leaves active and its own text is dropped this run', async () => {
        const { c1, c2 } = await droppedT();
        const p = seedRule(f, { text: O, jobs: [c1, c2] });
        moveBack(p, O);
        moveBack(p, O);
        const id = await go([rule(T, [c1, c2], p)]);
        expect(live()).toEqual([]);
        expect(stateOf(p).state).toBe('replaced');
        expect(dropped(id)).toEqual([O]);
      });

      it('a non-paused source with support below N is replaced; one with support N or more is kept', async () => {
        const { c1, c2 } = await droppedT();
        const weak = seedRule(f, { text: O, jobs: [c1] });
        const strong = seedRule(f, { text: 'Post requires Rust', jobs: [c1, c2] });
        await go([rule(T, [c1], weak), rule(T, [c1, c2], strong)]);
        expect(stateOf(weak).state).toBe('replaced');
        expect(stateOf(strong).state).toBe('active');
        expect(live().map((r) => r.id)).toEqual([strong]);
      });
    });

    it('a paused text written as a new rule with from null in the same run: not stored', async () => {
      const { c1, c2, r } = paused();
      const id = await go([rule(T, [c1, c2])]);
      expect(live()).toEqual([]);
      expect(stateOf(r).state).toBe('replaced');
      expect(dropped(id)).toEqual([T]);
    });

    describe('a replaced row whose lineage reached the move-back count (a rollback replaced it while paused)', () => {
      /** A replaced row with `k` move-backs on its lineage; returns it. */
      const gone = (k: number, text = T) => {
        const c1 = cj();
        const c2 = cj();
        const r = seedRule(f, { text, jobs: [c1, c2] });
        for (let i = 0; i < k; i++) moveBack(r, text);
        db().update(learnedPrefs).set({ state: 'replaced' }).where(eq(learnedPrefs.id, r)).run();
        return { c1, c2, r };
      };
      it('its text written from null on old comments is not stored; a distinct rule in the same run is; log zombie 1', async () => {
        const { c1, c2 } = gone(2);
        const log = logged();
        await go([rule(T, [c1, c2]), rule('Post requires Go', [c1, c2])]);
        expect(live().map((x) => x.text)).toEqual(['Post requires Go']);
        expect(log.mock.calls.find(([m]) => (m as { event?: string }).event === 'learn-rules')![0]).toMatchObject({ zombie: 1, written: 1 });
      });
      it('a replaced row under the count (1 move-back, or none) is still learnable', async () => {
        const one = gone(1);
        const none = gone(0, 'Post requires Go');
        await go([rule(T, [one.c1, one.c2]), rule('Post requires Go', [none.c1, none.c2])]);
        expect(live().map((x) => x.text)).toEqual([T, 'Post requires Go']);
      });
      it('N raised above its move-backs: a rollback-replaced paused text is learnable again (sanitize r5 B)', async () => {
        const { c1, c2 } = gone(2);
        db().update(profile).set({ learnRuleMin: 3 }).run();
        await go([rule(T, [c1, c2])]);
        expect(live()).toMatchObject([{ text: T }]);
        expect(live()[0].lineageId).toBe(live()[0].id);
      });
      it('N raised: a text a run dropped stays held (dropped_json), on old comments', async () => {
        const { c1, c2, r } = paused();
        await go([rule(T, [c1, c2], r)]);
        db().update(profile).set({ learnRuleMin: 3 }).run();
        await go([rule(T, [c1, c2])]);
        expect(live()).toEqual([]);
      });
      it('a comment newer than the replacement lifts the guard', async () => {
        const { c1 } = gone(2);
        bump();
        const c3 = cj();
        await go([rule(T, [c1, c3])]);
        expect(live()).toMatchObject([{ text: T }]);
      });
    });

    describe('a replaced row whose lineage was moved back N times: its text returns only on a comment newer than the drop and the last move-back', () => {
      /** A rule replaced now (a rollback replaces paused rules too), then `post` move-backs of it, comments in between. */
      const replacedThen = (pre: number, post: number, text = T) => {
        const c1 = cj();
        const c2 = cj();
        const r = seedRule(f, { text, jobs: [c1, c2] });
        for (let i = 0; i < pre; i++) moveBack(r, text);
        bump();
        db().update(learnedPrefs).set({ state: 'replaced', updatedAt: new Date(f.clock.t) }).where(eq(learnedPrefs.id, r)).run();
        bump();
        const c3 = cj();
        const c4 = cj();
        bump();
        for (let i = 0; i < post; i++) moveBack(r, text);
        return { c3, c4, r };
      };
      const standing = () => ruleStates(f.handle).map((s) => ({ text: s.row.text, state: s.state, moveBacks: s.moveBacks.length }));
      const zombies = (log: ReturnType<typeof logged>) => (log.mock.calls.find(([m]) => (m as { event?: string }).event === 'learn-rules')![0] as { zombie: number }).zombie;

      it('PROBE-I: 2 move-backs after the replacement, relearned on the comments from before them: not stored', async () => {
        const { c3, c4 } = replacedThen(0, 2);
        const log = logged();
        await go([rule(T, [c3, c4])]);
        expect(live()).toEqual([]);
        expect(zombies(log)).toBe(1);
      });
      it('control: a comment newer than the last move-back stores it as a new lineage at 0, rejecting', async () => {
        const { c3, r } = replacedThen(0, 2);
        bump();
        const c5 = cj();
        await go([rule(T, [c3, c5])]);
        expect(live().map((x) => x.lineageId)).toEqual([live()[0].id]);
        expect(live()[0].lineageId).not.toBe(stateOf(r).lineageId);
        expect(standing()).toEqual([{ text: T, state: 'rejecting', moveBacks: 0 }]);
      });
      it('one move-back before and one after the replacement reach N together: dated at the later one', async () => {
        const { c3, c4 } = replacedThen(1, 1);
        await go([rule(T, [c3, c4])]);
        expect(live()).toEqual([]);
      });
      it('one move-back after (below N): not a drop; stored as a new lineage at 0', async () => {
        const { c3, c4, r } = replacedThen(0, 1);
        await go([rule(T, [c3, c4])]);
        expect(live()[0].lineageId).not.toBe(stateOf(r).lineageId);
        expect(standing()).toEqual([{ text: T, state: 'rejecting', moveBacks: 0 }]);
      });
      it('move-backs only before the replacement: comments newer than the replacement lift it, new lineage at 0', async () => {
        const { c3, c4, r } = replacedThen(2, 0);
        await go([rule(T, [c3, c4])]);
        expect(live().map((x) => x.lineageId)).toEqual([live()[0].id]);
        expect(live()[0].lineageId).not.toBe(stateOf(r).lineageId);
        expect(standing()).toEqual([{ text: T, state: 'rejecting', moveBacks: 0 }]);
      });
      it('several replaced rows of the text (spacing and case ignored): the newest move-back of any decides', async () => {
        const old = replacedThen(0, 2);
        const { c3, c4, r } = replacedThen(0, 0, ' post  requires c# ');
        await go([rule(T, [old.c3, old.c4])]); // older than the old row's move-backs: held
        expect(live()).toEqual([]);
        await go([rule(T, [c3, c4])]); // newer than them
        expect(live()[0].lineageId).toBe(live()[0].id);
        expect(live()[0].lineageId).not.toBe(stateOf(old.r).lineageId);
        expect(live()[0].lineageId).not.toBe(stateOf(r).lineageId);
        expect(standing()).toEqual([{ text: T, state: 'rejecting', moveBacks: 0 }]);
      });
      it('another rule with move-backs after its replacement does not drop a different text', async () => {
        const { c3, c4 } = replacedThen(0, 2, 'Post requires Go');
        await go([rule(T, [c3, c4])]);
        expect(standing()).toEqual([{ text: T, state: 'rejecting', moveBacks: 0 }]);
      });
      it('move-backs of another lineage after the replacement do not count for the replaced text', async () => {
        const { c3, c4 } = replacedThen(0, 0);
        const other = seedRule(f, { text: 'Post requires Go', jobs: [c3, c4] });
        moveBack(other, 'Post requires Go');
        moveBack(other, 'Post requires Go');
        await go([rule(T, [c3, c4])]);
        expect(standing()).toEqual([{ text: T, state: 'rejecting', moveBacks: 0 }]); // the paused Go rule is left out and replaced
      });
      it('a later move-back of a different lineage does not postpone the drop of this one', async () => {
        const { c3, c4 } = replacedThen(2, 0); // dropped at the replacement; c3, c4 are newer
        const other = seedRule(f, { text: 'Post requires Go', jobs: [c3, c4] });
        bump();
        moveBack(other, 'Post requires Go');
        await go([rule(T, [c3, c4])]);
        expect(live().map((x) => x.text)).toContain(T);
      });
      it('a rewrite from a live row to the dropped text is held by the same drop; on a newer comment it starts at 0', async () => {
        const { c3, c4 } = replacedThen(0, 2);
        const src = seedRule(f, { text: 'Post requires Rust', jobs: [c3, c4] });
        await go([rule(T, [c3, c4], src)]);
        expect(live().map((x) => x.text)).not.toContain(T);
        bump();
        const c5 = cj();
        const src2 = seedRule(f, { text: 'Post requires Zig', jobs: [c3, c4] });
        await go([rule(T, [c5], src2)]);
        expect(standing().find((s) => s.text === T)).toMatchObject({ moveBacks: 0, state: 'waiting' }); // stored, a new lineage at 0
      });
    });

    it('a new criteria-only rating on an old-comment job does not lift the guard', async () => {
      const { c1, c2, r } = paused();
      await go([rule(T, [c1, c2], r)]);
      bump();
      f.svc.setScores(c1, { pay: 4 });
      await go([rule(T, [c1, c2])]);
      expect(live()).toEqual([]);
    });

    it('a new overall rating above the line on an old-comment job does not lift the guard', async () => {
      const { c1, c2, r } = paused();
      await go([rule(T, [c1, c2], r)]);
      bump();
      f.svc.setScores(c1, historyOverall(9));
      await go([rule(T, [c1, c2])]);
      expect(live()).toEqual([]);
    });

    it('a new overall rating below the line on an old-comment job lifts the guard', async () => {
      const { c1, c2, r } = paused();
      await go([rule(T, [c1, c2], r)]);
      bump();
      f.svc.setScores(c1, historyOverall(2));
      await go([rule(T, [c1, c2])]);
      expect(live()).toMatchObject([{ text: T }]);
    });

    it('one move-back then an unchanged restate: the new row counts 1', async () => {
      const c1 = cj();
      const c2 = cj();
      const a = seedRule(f, { text: T, jobs: [c1, c2] });
      await go([rule(T, [c1, c2], a)]);
      const [b] = live();
      moveBack(b.id, T);
      await go([rule(` ${T.toLowerCase()} `, [c1, c2], b.id)]); // B -> C, the same text: C keeps A's lineage, not B's
      const [c] = live();
      expect(c.id).not.toBe(b.id);
      expect(c.lineageId).toBe(a);
      expect(ruleStates(f.handle)[0].moveBacks).toHaveLength(1);
    });

    it('a fresh run restating the same text on one new comment starts over: it does not inherit the old backing (sanitize r7 A)', async () => {
      const c1 = cj();
      const c2 = cj();
      seedRule(f, { text: T, jobs: [c1, c2] });
      const c3 = cj();
      await go([rule(T, [c3])], true);
      expect(live()).toMatchObject([{ text: T, jobsJson: [c3] }]);
      expect(ruleStates(f.handle).map((s) => s.state)).toEqual(['waiting']);
    });

    it('a rewrite starts at 0', async () => {
      const c1 = cj();
      const c2 = cj();
      const a = seedRule(f, { text: T, jobs: [c1, c2] });
      moveBack(a, T);
      await go([rule('Post requires C# or .NET', [c1, c2], a)]);
      const [row] = live();
      expect(row.lineageId).toBe(row.id);
      expect(ruleStates(f.handle)[0].moveBacks).toEqual([]);
    });
  });

  describe('a deleted or switched-off rule does not come back by itself', () => {
    it('deleted, then relearned on old comments only: not stored', async () => {
      const c1 = cj();
      const c2 = cj();
      const r = seedRule(f, { text: T, jobs: [c1, c2] });
      bump();
      svc.setPrefState(r, 'deleted');
      await go([rule(T, [c1, c2])]);
      expect(live()).toEqual([]);
    });

    it('deleted, relearned with a spelling that differs in case and spaces on old comments only: not stored', async () => {
      const c1 = cj();
      const c2 = cj();
      const r = seedRule(f, { text: T, jobs: [c1, c2] });
      bump();
      svc.setPrefState(r, 'deleted');
      await go([rule(`  ${T.toUpperCase()} `, [c1, c2])]);
      expect(live()).toEqual([]);
    });

    it('deleted, then relearned with a comment newer than the delete: stored', async () => {
      const c1 = cj();
      const c2 = cj();
      const r = seedRule(f, { text: T, jobs: [c1, c2] });
      bump();
      svc.setPrefState(r, 'deleted');
      bump();
      const c3 = cj();
      await go([rule(T, [c1, c3])]);
      expect(live()).toMatchObject([{ text: T, jobsJson: [c1, c3] }]);
    });

    describe('a deleted row also takes its lineage newest move-back (sanitize r5 A)', () => {
      const mb = (id: number) => {
        const m = job();
        f.svc.moveBack(m, rejectedBy(f, m, [{ id, text: T }]));
      };
      /** paused -> deleted -> comment -> late move-back; `restated`: the deleted row is the second row of its lineage. */
      const lateMoveBack = (restated: boolean) => {
        const c1 = cj();
        const c2 = cj();
        let r = seedRule(f, { text: T, jobs: [c1, c2] });
        if (restated) {
          const first = r;
          db().update(learnedPrefs).set({ state: 'replaced' }).where(eq(learnedPrefs.id, first)).run();
          r = seedRule(f, { text: T, jobs: [c1, c2], lineageId: first });
        }
        mb(r);
        mb(r);
        bump();
        svc.setPrefState(r, 'deleted');
        bump();
        const c3 = cj();
        bump();
        mb(r); // a move-back of the lineage after the delete and after c3
        return { c1, c3, r };
      };
      for (const restated of [false, true]) {
        it(`relearned from the comment older than the late move-back: held (restated ${restated})`, async () => {
          const { c1, c3 } = lateMoveBack(restated);
          await go([rule(T, [c1, c3])]);
          expect(live()).toEqual([]);
        });
      }
      it('control: a comment newer than the late move-back is stored as a new lineage at 0', async () => {
        const { c1, r } = lateMoveBack(false);
        bump();
        const c5 = cj();
        await go([rule(T, [c1, c5])]);
        expect(live()).toMatchObject([{ text: T }]);
        expect(live()[0].lineageId).toBe(live()[0].id);
        expect(live()[0].lineageId).not.toBe(stateOf(r).lineageId);
      });
    });

    it('two deleted rules: only the one with no newer backing stays out', async () => {
      const c1 = cj();
      const c2 = cj();
      const a = seedRule(f, { text: 'Rule A', jobs: [c1, c2] });
      bump();
      svc.setPrefState(a, 'deleted');
      bump();
      const c3 = cj();
      const b = seedRule(f, { text: 'Rule B', jobs: [c1, c2] });
      bump();
      svc.setPrefState(b, 'deleted');
      await go([rule('Rule A', [c1, c3]), rule('Rule B', [c1, c3])]);
      expect(live().map((x) => x.text)).toEqual(['Rule A']);
    });

    it.each(['replaced', 'active'] as const)('a new rule with the text of an %s rule the user switched off inherits off', async (state) => {
      const c1 = cj();
      const c2 = cj();
      const off = seedRule(f, { text: T, jobs: [c1, c2], userOn: false, state });
      await go([rule(` ${T.toLowerCase()} `, [c1, c2])]);
      expect(live().filter((x) => x.id !== off)).toMatchObject([{ userOn: false }]);
    });

    it('a new rule whose text matches a rule that was never switched off, or another text, stays null', async () => {
      const c1 = cj();
      const c2 = cj();
      seedRule(f, { text: T, jobs: [c1, c2], userOn: true, state: 'replaced' });
      seedRule(f, { text: 'Other off', jobs: [c1, c2], userOn: false, state: 'replaced' });
      await go([rule(T, [c1, c2])]);
      expect(live()).toMatchObject([{ text: T, userOn: null }]);
    });
  });

  describe('sanitize r2 A-C: one live row per text, and the user newest switch wins', () => {
    const touch = (id: number, ms: number) => db().update(learnedPrefs).set({ updatedAt: new Date(f.clock.t + ms) }).where(eq(learnedPrefs.id, id)).run();
    const norms = () => live().map((r) => r.text.trim().replace(/\s+/g, ' ').toLowerCase());

    it('A: a switch back ON after an older OFF row: the relearned text is not off', async () => {
      const c1 = cj(); const c2 = cj();
      seedRule(f, { text: T, jobs: [c1, c2], userOn: false, state: 'replaced' });
      bump();
      seedRule(f, { text: T, jobs: [c1, c2], userOn: true, state: 'replaced' });
      bump();
      await go([rule(T, [c1, c2])]);
      expect(live()).toMatchObject([{ text: T, userOn: null }]);
    });

    it('A: an OFF row newer than an ON row: the relearned text is off', async () => {
      const c1 = cj(); const c2 = cj();
      seedRule(f, { text: T, jobs: [c1, c2], userOn: true, state: 'replaced' });
      bump();
      seedRule(f, { text: T, jobs: [c1, c2], userOn: false, state: 'replaced' });
      bump();
      await go([rule(T, [c1, c2])]);
      expect(live()).toMatchObject([{ text: T, userOn: false }]);
    });

    it('A: newest is by updatedAt, not by id; on a tie the higher id', async () => {
      const c1 = cj(); const c2 = cj();
      const off = seedRule(f, { text: T, jobs: [c1, c2], userOn: false, state: 'replaced' });
      const on = seedRule(f, { text: T, jobs: [c1, c2], userOn: true, state: 'replaced' });
      touch(off, 5000); // the lower id was touched last: off is the user's newest word
      bump(); bump(); bump(); bump(); bump(); bump();
      await go([rule(T, [c1, c2])]);
      expect(live()).toMatchObject([{ userOn: false }]);
      expect(on).toBeGreaterThan(off);
    });

    it('A: on a tie in updatedAt the higher id wins', async () => {
      const c1 = cj(); const c2 = cj();
      seedRule(f, { text: T, jobs: [c1, c2], userOn: false, state: 'replaced' });
      seedRule(f, { text: T, jobs: [c1, c2], userOn: true, state: 'replaced' });
      bump();
      await go([rule(T, [c1, c2])]);
      expect(live()).toMatchObject([{ userOn: null }]);
    });

    it('B: a from-null item with the text of a sent active row restates that row: one live row, same lineage', async () => {
      const c1 = cj(); const c2 = cj();
      const r = seedRule(f, { text: T, jobs: [c1, c2] });
      await go([rule(T.toUpperCase(), [c1, c2])]);
      expect(live()).toHaveLength(1);
      expect(live()[0].lineageId).toBe(stateOf(r).lineageId);
      expect(stateOf(r).state).toBe('replaced');
    });

    it('B: two items with one normalized text store one row, count the rest malformed, and a third distinct item is still stored', async () => {
      const c1 = cj(); const c2 = cj();
      const log = logged();
      await go([rule(T, [c1, c2]), rule(`  ${T.toUpperCase().replace(' ', '   ')} `, [c1, c2]), rule('Post requires Go', [c1, c2])]);
      expect(live().map((r) => r.text)).toEqual([T, 'Post requires Go']);
      expect(ruleLog(log)).toMatchObject({ written: 2, malformed: 1 });
    });

    it('B: a skipped rewrite leaves its source unblocked by a replaces naming it', async () => {
      const c1 = cj(); const c2 = cj();
      const a = seedRule(f, { text: 'Rule A', jobs: [c1, c2] });
      seedRule(f, { text: 'Rule B', jobs: [c1, c2] });
      const log = logged();
      await go([rule('rule b', [c1, c2], a), rule('Rule C', [c1, c2], null, { replaces: `d${a}` })]);
      expect(stateOf(a)).toMatchObject({ state: 'active', block: null });
      expect(ruleLog(log)).toMatchObject({ twin: 1, written: 1, stale: 0 });
    });

    it('B: an item with the text of an active row the user changed under the run is skipped, the row untouched', async () => {
      const c1 = cj(); const c2 = cj();
      const r = seedRule(f, { text: T, jobs: [c1, c2], userOn: false });
      bump();
      const log = logged();
      const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
      svc.setRuleOn(r, true);
      await ai.release({ preferences: [], dealbreakers: [rule(T, [c1, c2])] });
      await settled(runId);
      expect(live()).toMatchObject([{ id: r, userOn: true }]);
      expect(ruleLog(log)).toMatchObject({ twin: 1, written: 0 });
    });

    it('B: an item with the text of an active row added after the run started is skipped', async () => {
      const c1 = cj(); const c2 = cj();
      bump();
      const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
      const added = seedRule(f, { text: T, jobs: [c1, c2] });
      const log = logged();
      await ai.release({ preferences: [], dealbreakers: [rule(T, [c1, c2])] });
      await settled(runId);
      expect(live().map((r) => r.id)).toEqual([added]);
      expect(ruleLog(log)).toMatchObject({ twin: 1, written: 0 });
    });

    it('B: a from naming one row with the text of another active row is skipped; both rows survive, no two share a text', async () => {
      const c1 = cj(); const c2 = cj();
      const a = seedRule(f, { text: 'Rule A', jobs: [c1, c2] });
      const b = seedRule(f, { text: 'Rule B', jobs: [c1, c2] });
      const log = logged();
      await go([rule('rule  b', [c1, c2], a)]);
      expect(live().map((r) => r.id)).toEqual([a, b]);
      expect(ruleLog(log)).toMatchObject({ twin: 1, written: 0 });
      expect(new Set(norms()).size).toBe(live().length);
    });

    it('C: a deleted text relearned with a different inner spacing on old comments: not stored', async () => {
      const c1 = cj(); const c2 = cj();
      const r = seedRule(f, { text: T, jobs: [c1, c2] });
      bump();
      svc.setPrefState(r, 'deleted');
      await go([rule('Post  requires\tC#', [c1, c2])]);
      expect(live()).toEqual([]);
    });

    it('C: a switched-off text relearned with a different inner spacing inherits off', async () => {
      const c1 = cj(); const c2 = cj();
      seedRule(f, { text: 'Post  requires   C#', jobs: [c1, c2], userOn: false, state: 'replaced' });
      bump();
      await go([rule('post   requires c#', [c1, c2])]);
      expect(live()).toMatchObject([{ userOn: false }]);
    });

    it('C: an item equal to a chip but for inner spacing counts covered', async () => {
      setProfile({ note: '', dealbreakers: ['No crypto'] });
      const c = cj();
      const log = logged();
      await go([rule('no    CRYPTO', [c]), rule(T, [c])]);
      expect(ruleLog(log)).toMatchObject({ covered: 1, written: 1 });
    });

    it('C: a conflict quote equal to a chip but for inner spacing is verified; a 3-word quote is found in a note with other spacing', async () => {
      setProfile({ note: 'we  never do   crypto here', dealbreakers: ['On  site'] });
      const c = cj(); const c2 = cj();
      await go([rule(T, [c], null, { conflict: 'on site' }), rule('Post requires Go', [c2], null, { conflict: 'never do crypto' })]);
      expect(live()).toMatchObject([{ blockWhy: 'on site' }, { blockWhy: 'never do crypto' }]);
    });

    it('C: data().conflictWith reads a chip, or a quote, with other spacing as a dealbreaker', () => {
      setProfile({ note: '', dealbreakers: ['On  site', 'Full time'] });
      const c = cj();
      seedRule(f, { text: T, jobs: [c], block: 'conflict', blockWhy: 'on site' });
      seedRule(f, { text: 'Post requires Go', jobs: [c], block: 'conflict', blockWhy: 'full    TIME' });
      expect(svc.data().dealbreakers.map((d) => d.conflictWith)).toEqual(['dealbreaker', 'dealbreaker']);
    });
  });

  it('every item lands in exactly one counter: written, covered, malformed, unbacked, zombie, stale, twin', async () => {
    setProfile({ note: '', dealbreakers: ['No crypto'] });
    const c1 = cj(); const c2 = cj();
    const z1 = cj(); const z2 = cj();
    const zr = seedRule(f, { text: 'Zombie', jobs: [z1, z2] });
    moveBack(zr, 'Zombie'); moveBack(zr, 'Zombie');
    db().update(learnedPrefs).set({ state: 'replaced' }).where(eq(learnedPrefs.id, zr)).run(); // replaced while paused: its text is not learnable on old comments
    const edited = seedRule(f, { text: 'Edited', jobs: [c1, c2] });
    bump();
    const log = logged();
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    db().update(learnedPrefs).set({ rev: 1 }).where(eq(learnedPrefs.id, edited)).run(); // stale
    seedRule(f, { text: 'Twin', jobs: [c1, c2] }); // twin
    const items = [
      rule('Written', [c1, c2]), // written
      rule('no crypto', [c1]), // covered
      rule('', [c1]), // malformed
      rule('Unbacked', [999_999]), // unbacked
      rule('Zombie', [z1, z2]), // zombie: paused text, no newer backing
      rule('Edited', [c1, c2], edited), // stale
      rule('Twin', [c1, c2]), // twin
    ];
    await ai.release({ preferences: [], dealbreakers: items });
    await settled(runId);
    const l = ruleLog(log);
    expect(items).toHaveLength(7);
    expect(l).toMatchObject({ written: 1, covered: 1, malformed: 1, unbacked: 1, zombie: 1, stale: 1, twin: 1 });
    expect(l.written + l.covered + l.malformed + l.unbacked + l.zombie + l.stale + l.twin).toBe(items.length);
  });

  it('finish reads the active rules once (the preferences one more: the same statement, twice in all)', async () => {
    const c1 = cj(); const c2 = cj();
    const r = seedRule(f, { text: 'Kept', jobs: [c1, c2] });
    const gone = seedRule(f, { text: 'Weak', jobs: [c1] });
    bump();
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    const rulesNow = () => activeRules(f.handle);
    const n = await (async () => {
      const done = ai.release({ preferences: [], dealbreakers: [rule('Kept', [c1, c2], r), rule('New one', [c1, c2]), rule('New two', [c1, c2])] });
      let count = 0;
      const spy = vi.spyOn(f.handle.sqlite, 'prepare');
      rulesNow();
      const ref = String(spy.mock.calls[0][0]);
      spy.mockClear();
      await done;
      await settled(runId);
      count = spy.mock.calls.filter(([q]) => String(q) === ref).length;
      spy.mockRestore();
      return count;
    })();
    expect(n).toBe(2); // the statement is the same for the active preferences and the active rules: finish reads each once
    expect(live().map((x) => x.text)).toEqual(['Kept', 'New one', 'New two']);
    expect(stateOf(gone).state).toBe('replaced');
  });

  it('kept: an unrestated rule with support >= N stays, its support follows the backing', async () => {
    const c1 = cj();
    const c2 = cj();
    const r = seedRule(f, { text: 'Kept', jobs: [c1, c2, 999_999] });
    const log = logged();
    await go([]);
    expect(stateOf(r)).toMatchObject({ state: 'active', support: 2 });
    expect(log.mock.calls.find(([m]) => (m as { event?: string }).event === 'learn-rules')![0]).toMatchObject({ kept: 1 });
  });

  it('kept: an unrestated rule under N is replaced', async () => {
    const c1 = cj();
    const r = seedRule(f, { text: 'Weak', jobs: [c1, 999_999] });
    await go([]);
    expect(stateOf(r).state).toBe('replaced');
  });

  it('a fresh run replaces every rule', async () => {
    const c1 = cj();
    const c2 = cj();
    const r = seedRule(f, { text: 'Kept otherwise', jobs: [c1, c2] });
    await go([], true);
    expect(stateOf(r).state).toBe('replaced');
  });

  it('a from naming a row whose rev changed during the call: the item is skipped and the row untouched', async () => {
    const c1 = cj();
    const c2 = cj();
    const edited = seedRule(f, { text: 'Edited', jobs: [c1, c2] });
    const other = seedRule(f, { text: 'Other', jobs: [c1, c2] });
    const log = logged();
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    db().update(learnedPrefs).set({ rev: 1, text: 'Edited by hand' }).where(eq(learnedPrefs.id, edited)).run();
    await ai.release({ preferences: [], dealbreakers: [rule('Edited', [c1, c2], edited), rule('Other', [c1, c2], other)] });
    await settled(runId);
    expect(ruleLog(log)).toMatchObject({ stale: 1, twin: 0, written: 1 });
    expect(stateOf(edited)).toMatchObject({ state: 'active', text: 'Edited by hand', rev: 1 });
    expect(rows().filter((r) => r.state === 'active').map((r) => r.text)).toEqual(['Edited by hand', 'Other']);
    expect(stateOf(other).state).toBe('replaced');
  });

  it('RULES_MAX: rules the run replaces free their room for new ones; a rule it keeps does not', async () => {
    const c1 = cj();
    const c2 = cj();
    const weak = Array.from({ length: 7 }, (_, i) => seedRule(f, { text: `Weak ${i}`, jobs: [c1] })); // support 1 < N: replaced by the sweep
    const kept = seedRule(f, { text: 'Kept', jobs: [c1, c2] }); // support N: kept
    await go([...Array.from({ length: 8 }, (_, i) => rule(`New ${i}`, [c1, c2]))]);
    expect(weak.map((id) => stateOf(id).state)).toEqual(Array(7).fill('replaced'));
    expect(stateOf(kept).state).toBe('active');
    expect(live().map((r) => r.text)).toEqual(['Kept', ...Array.from({ length: 7 }, (_, i) => `New ${i}`)]); // 8 in all: the 8th new one is trimmed
  });

  it('RULES_MAX: 9 new rules store 8, the least supported new one trimmed', async () => {
    const c1 = cj();
    const c2 = cj();
    const log = logged();
    await go([rule('Least', [c1]), ...Array.from({ length: 8 }, (_, i) => rule(`Rule ${i}`, [c1, c2]))]);
    expect(live().map((r) => r.text)).toEqual(Array.from({ length: 8 }, (_, i) => `Rule ${i}`));
    expect(ruleLog(log)).toMatchObject({ written: 8, full: 1 });
  });

  it('two items naming the same from write one row and replace the source once', async () => {
    const c1 = cj();
    const c2 = cj();
    const r = seedRule(f, { text: 'Rule R', jobs: [c1, c2] });
    const log = logged();
    await go([rule('First', [c1, c2], r), rule('Second', [c1, c2], r)]);
    expect(live().map((x) => x.text)).toEqual(['First']);
    expect(log.mock.calls.find(([m]) => (m as { event?: string }).event === 'learn-rules')![0]).toMatchObject({ written: 1, replaced: 1, turnedOff: 0, malformed: 1 });
  });

  it('8 active rules, one restated twice and the rest once: at most 8 active after finish', async () => {
    const c1 = cj();
    const c2 = cj();
    const olds = Array.from({ length: 8 }, (_, i) => seedRule(f, { text: `Old ${i}`, jobs: [c1, c2] }));
    await go([rule('Old 0 a', [c1, c2], olds[0]), rule('Old 0 b', [c1, c2], olds[0]), ...olds.slice(1).map((id, i) => rule(`Old ${i + 1} again`, [c1, c2], id))]);
    expect(live()).toHaveLength(8);
    expect(live().map((x) => x.text)).not.toContain('Old 0 b');
  });

  it('a paused rule named twice is dropped once', async () => {
    const c1 = cj();
    const c2 = cj();
    const r = seedRule(f, { text: T, jobs: [c1, c2] });
    moveBack(r, T);
    moveBack(r, T);
    const id = await go([rule(T, [c1, c2], r), rule(T, [c1, c2], r)]);
    expect(runRow(id).droppedJson).toEqual([T]);
    expect(live()).toEqual([]);
  });

  it('RULES_MAX: a restated rule is never trimmed for a new one', async () => {
    const c1 = cj();
    const c2 = cj();
    const olds = Array.from({ length: 8 }, (_, i) => seedRule(f, { text: `Old ${i}`, jobs: [c1, c2] }));
    await go([rule('Brand new', [c1, c2]), ...olds.map((id, i) => rule(`Old ${i}`, [c1], id))]);
    expect(live().map((r) => r.text)).toEqual(olds.map((_, i) => `Old ${i}`));
  });

  it('pref kept/replaced/room logic ignores rule rows: 8 prefs and 1 rule, a run restating the prefs leaves the rule as it was', async () => {
    const c1 = cj();
    const c2 = cj();
    const a = payLow();
    const b = payLow();
    const ids = Array.from({ length: 8 }, (_, i) => learnedPref(`Pref ${i}`));
    const r = seedRule(f, { text: 'A rule', jobs: [c1, c2] });
    const before = stateOf(r);
    bump();
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release({ preferences: ids.slice(0, 6).map((id, i) => item(`Pref ${i} again`, [a, b], { from: `p${id}` })), dealbreakers: [] });
    await settled(runId);
    const prefRows = db().select().from(learnedPrefs).where(and(eq(learnedPrefs.kind, 'pref'), eq(learnedPrefs.state, 'active'))).all();
    expect(prefRows).toHaveLength(6); // the room for prefs counts no rule: 8 prefs, none of the 6 restated trimmed
    expect(stateOf(r)).toMatchObject({ state: 'active', text: before.text, updatedAt: before.updatedAt, block: null }); // kept: 2 backing jobs
  });

  it("a switch and a delete made between distill and finish survive that run's finish", async () => {
    const c1 = cj();
    const c2 = cj();
    const r1 = seedRule(f, { text: 'Rule one', jobs: [c1, c2] });
    const r2 = seedRule(f, { text: 'Rule two', jobs: [c1, c2] });
    bump();
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    svc.setRuleOn(r1, false);
    svc.setPrefState(r2, 'deleted');
    await ai.release({ preferences: [], dealbreakers: [rule('Rule one', [c1, c2], r1), rule('Rule two', [c1, c2], r2)] });
    await settled(runId);
    expect(rows().map((r) => ({ id: r.id, state: r.state, userOn: r.userOn }))).toEqual([{ id: r1, state: 'active', userOn: false }, { id: r2, state: 'deleted', userOn: null }]);
  });

  it('a 300-character rule and an item with jobs "1,2" do not fail the run: the good rule is stored, log malformed 2', async () => {
    const c = cj();
    const log = logged();
    const runId = await go([rule('x'.repeat(300), [c]), { text: 'b', jobs: '1,2' }, rule('Good rule', [c])]);
    expect(live().map((r) => r.text)).toEqual(['Good rule']);
    expect(log.mock.calls.filter(([m]) => (m as { event?: string }).event === 'learn-rules')).toEqual([[
      { event: 'learn-rules', runId, written: 1, ignored: 0, replaced: 0, turnedOff: 0, kept: 0, dropped: 0, citedDropped: 0, unbacked: 0, zombie: 0, covered: 0, malformed: 2, stale: 0, twin: 0, full: 0 },
    ]]);
  });

  it('a malformed id on from or replaces counts once for the item; dealbreakers null counts once', async () => {
    const c = cj();
    const log = logged();
    await go([rule('Good', [c], null, { from: '3', replaces: 'd0' })]);
    expect(live().map((r) => r.text)).toEqual(['Good']);
    await go(null);
    const lines = log.mock.calls.map(([m]) => m as { event?: string; malformed?: number }).filter((m) => m.event === 'learn-rules');
    expect(lines.map((l) => l.malformed)).toEqual([1, 1]);
  });

  const setN = (k: number) => db().update(profile).set({ learnRuleMin: k }).run();
  describe('the rule minimum N (sanitize r6 B)', () => {
    it.each([[1, 1], [2, 2], [5, 2]])('N=%i: the prompt asks for %i agreeing comments', async (n, asks) => {
      setN(n);
      cj();
      const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
      await vi.waitFor(() => expect(ai.prompts.length).toBe(1));
      expect(ai.prompts[0]).toContain(`a reason that ${asks} or more comments share`);
      await ai.release({ preferences: [], dealbreakers: [] });
      await settled(runId);
    });
    it('N=1: a rule written on one comment is stored and rejecting; at N=2 it waits', async () => {
      setN(1);
      const c = cj();
      await go([rule('Post requires C#', [c])]);
      expect(ruleStates(f.handle).map((s) => s.state)).toEqual(['rejecting']);
      setN(2);
      expect(ruleStates(f.handle).map((s) => s.state)).toEqual(['waiting']);
    });
  });

  describe('an unchanged restate keeps the old row\'s backing (sanitize r6 A)', () => {
    const T2 = 'Post requires C#';
    const states = () => ruleStates(f.handle).map((s) => ({ text: s.row.text, state: s.state }));
    const rejecting = [{ text: T2, state: 'rejecting' }];
    it.each(['cites a subset', 'cites one new comment', 'is left out'] as const)('a rule backed by 2 comments that %s stays rejecting', async (arm) => {
      const c1 = cj(); const c2 = cj();
      const r = seedRule(f, { text: T2, jobs: [c1, c2] });
      expect(states()).toEqual(rejecting);
      const c3 = cj();
      await go(arm === 'cites a subset' ? [rule(T2, [c1], r)] : arm === 'cites one new comment' ? [rule(T2, [c3], r)] : []);
      expect(states()).toEqual(rejecting);
      expect(live()).toHaveLength(1);
    });
    it('old backing the run could not send (past the newest COMMENTS_MAX comments) survives a restate citing old and new', async () => {
      const c1 = cj(); const c2 = cj();
      const r = seedRule(f, { text: T2, jobs: [c1, c2] });
      const newer = Array.from({ length: COMMENTS_MAX }, () => cj());
      await go([rule(T2, [c1, c2, newer[0]], r)]);
      expect(states()).toEqual(rejecting);
      expect(live()[0].jobsJson).toEqual(expect.arrayContaining([c1, c2, newer[0]]));
    });
    it('an old job that no longer backs the rule is not carried over', async () => {
      const c1 = cj(); const bare = job(); // `bare` has no comment: it backs nothing
      const r = seedRule(f, { text: T2, jobs: [c1, bare] });
      const c3 = cj();
      await go([rule(T2, [c3], r)]);
      expect(live()[0].jobsJson).toEqual([c3, c1]);
    });
    it('a rewrite (changed text) takes only the run\'s cited jobs', async () => {
      const c1 = cj(); const c2 = cj();
      const r = seedRule(f, { text: T2, jobs: [c1, c2] });
      const c3 = cj();
      await go([rule('Post requires Ruby', [c3], r)]);
      expect(live().map((x) => ({ t: x.text, j: x.jobsJson }))).toEqual([{ t: 'Post requires Ruby', j: [c3] }]);
    });
  });
});

describe('learned rules in the API (data, setRuleOn, editPref, restore)', () => {
  beforeEach(() => db().update(profile).set({ autoDismissOn: true }).run()); // the line is 6, N is 2
  const cj = (note = 'no c#', o: Parameters<typeof job>[0] = {}) => {
    const id = job(o);
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned', note });
    return id;
  };
  const ruleRow = (id: number) => db().select().from(learnedPrefs).where(eq(learnedPrefs.id, id)).get()!;
  const moveBack = (ruleId: number, text: string) => {
    const m = job();
    f.svc.moveBack(m, rejectedBy(f, m, [{ id: ruleId, text }]));
  };
  const chips = (dealbreakers: string[]) => db().update(profile).set({ prefsJson: JSON.stringify({ dealbreakers }) }).run();

  it('data: dealbreakers with state, support, move-backs, block, conflictWith and sources; lessons, comments, ruleMin', () => {
    rated(3);
    const c1 = cj('no c#', { title: 'Dev one', company: 'Acme' });
    f.clock.t += 1000;
    const c2 = cj('too junior', { title: 'Dev two', company: 'Initech' });
    chips(['Remote Only']);
    const a = seedRule(f, { text: 'A', jobs: [c1, c2] });
    const b = seedRule(f, { text: 'B', jobs: [c1, c2], block: 'conflict', blockWhy: 'remote only' });
    const c = seedRule(f, { text: 'C', jobs: [c1, c2], block: 'conflict', blockWhy: 'zzz', userOn: true });
    const d = seedRule(f, { text: 'D', jobs: [c1] });
    const e = seedRule(f, { text: 'E', jobs: [c1, c2], block: 'newer', blockWhy: 'A', userOn: false });
    const g = seedRule(f, { text: 'G', jobs: [c1, c2] });
    moveBack(g, 'G');
    moveBack(g, 'G');
    seedRule(f, { text: 'Gone', jobs: [c1, c2], state: 'deleted' });
    const data = svc.data();
    expect(data.ruleMin).toBe(2);
    expect(data.comments).toBe(2);
    expect(data.lessons).toBe(5);
    expect(data.dealbreakers.map((r) => r.id)).toEqual([g, e, c, b, a, d]); // current support desc (D backs once), then newest first
    expect(data.dealbreakers.map((r) => ({ text: r.text, state: r.state, on: r.on, support: r.support, moveBacks: r.moveBacks, block: r.block, blockWhy: r.blockWhy, conflictWith: r.conflictWith }))).toEqual([
      { text: 'G', state: 'paused', on: true, support: 2, moveBacks: 2, block: null, blockWhy: null, conflictWith: null },
      { text: 'E', state: 'off', on: false, support: 2, moveBacks: 0, block: 'newer', blockWhy: 'A', conflictWith: null },
      { text: 'C', state: 'rejecting', on: true, support: 2, moveBacks: 0, block: 'conflict', blockWhy: 'zzz', conflictWith: 'note' },
      { text: 'B', state: 'off', on: false, support: 2, moveBacks: 0, block: 'conflict', blockWhy: 'remote only', conflictWith: 'dealbreaker' },
      { text: 'A', state: 'rejecting', on: true, support: 2, moveBacks: 0, block: null, blockWhy: null, conflictWith: null },
      { text: 'D', state: 'waiting', on: true, support: 1, moveBacks: 0, block: null, blockWhy: null, conflictWith: null },
    ]);
    expect(data.dealbreakers[4].sources).toEqual([
      { jobId: c2, title: 'Dev two', company: 'Initech', comment: 'too junior', rating: null },
      { jobId: c1, title: 'Dev one', company: 'Acme', comment: 'no c#', rating: null },
    ]);
    expect(data.dealbreakers[5].sources.map((x) => x.jobId)).toEqual([c1]);
  });

  it('data: the statements read do not grow with the rules that cite the same jobs (a job is briefed once per call)', () => {
    const c1 = cj('no c#', { title: 'Dev one', company: 'Acme' });
    const c2 = cj('no c#', { title: 'Dev two', company: 'Beta' });
    seedRule(f, { text: 'Rule 0', jobs: [c1, c2] });
    const count = () => {
      const spy = vi.spyOn(f.handle.sqlite, 'prepare');
      const d = svc.data();
      const n = spy.mock.calls.length;
      spy.mockRestore();
      return { n, d };
    };
    const few = count();
    for (const i of [1, 2, 3]) seedRule(f, { text: `Rule ${i}`, jobs: [c2, c1] });
    const many = count();
    expect(many.d.dealbreakers.map((x) => x.sources.map((s) => `${s.title}/${s.company}`).sort())).toEqual(Array(4).fill(['Dev one/Acme', 'Dev two/Beta']));
    expect(many.n).toBe(few.n);
  });

  it('data: a cited job that no longer backs the rule is not a source', () => {
    rated(5);
    const c1 = cj();
    const gone = job();
    const r = seedRule(f, { text: 'R', jobs: [c1, gone] });
    expect(svc.data().dealbreakers.find((x) => x.id === r)!.sources.map((x) => x.jobId)).toEqual([c1]);
  });

  it('setRuleOn: on an off rule sets userOn and bumps rev; a replaced row 409; a waiting or paused rule 409; a pref 400', () => {
    const c1 = cj();
    const c2 = cj();
    const off = seedRule(f, { text: 'Off', jobs: [c1, c2], block: 'newer', blockWhy: 'x' });
    expect(svc.data().dealbreakers[0]).toMatchObject({ on: false, state: 'off' });
    const at = f.clock.t + 5000;
    f.clock.t = at;
    const on = svc.setRuleOn(off, true).dealbreakers[0];
    expect(on).toMatchObject({ id: off, on: true, state: 'rejecting' });
    expect(on).not.toHaveProperty('userOn'); // the switch is `on`; the stored word stays server side
    expect(ruleRow(off)).toMatchObject({ userOn: true, rev: 1, updatedAt: new Date(at) });
    expect(svc.setRuleOn(off, false).dealbreakers[0]).toMatchObject({ on: false, state: 'off' });
    expect(ruleRow(off).rev).toBe(2);

    const replaced = seedRule(f, { text: 'Old', jobs: [c1, c2], state: 'replaced' });
    expect(() => svc.setRuleOn(replaced, true)).toThrow(expect.objectContaining({ status: 409, message: copy.learning.changed }));

    const waiting = seedRule(f, { text: 'Waiting', jobs: [c1] });
    expect(() => svc.setRuleOn(waiting, true)).toThrow(expect.objectContaining({ status: 409, message: copy.learning.ruleWaiting }));

    const paused = seedRule(f, { text: 'Paused', jobs: [c1, c2] });
    moveBack(paused, 'Paused');
    moveBack(paused, 'Paused');
    expect(() => svc.setRuleOn(paused, false)).toThrow(expect.objectContaining({ status: 409, message: copy.learning.rulePaused }));
    expect(ruleRow(waiting)).toMatchObject({ userOn: null, rev: 0 });
    expect(ruleRow(paused)).toMatchObject({ userOn: null, rev: 0 });

    const pref = learnedPref('A pref');
    expect(() => svc.setRuleOn(pref, true)).toThrow(expect.objectContaining({ status: 400, message: copy.learning.notRule }));
    expect(() => svc.setRuleOn(999_999, true)).toThrow(expect.objectContaining({ status: 404 }));
  });

  it('editPref on a rule is refused (400) and changes nothing', () => {
    const r = seedRule(f, { text: 'Rule', jobs: [] });
    expect(() => svc.editPref(r, 'Edited')).toThrow(expect.objectContaining({ status: 400, message: copy.learning.ruleNoEdit }));
    expect(ruleRow(r)).toMatchObject({ text: 'Rule', origin: 'learned', rev: 0 });
  });

  describe('restore of a deleted rule whose text another active rule has', () => {
    const live = () => db().select().from(learnedPrefs).where(and(eq(learnedPrefs.kind, 'dealbreaker'), eq(learnedPrefs.state, 'active'))).all();
    it('409 ruleTwin, the deleted row stays deleted at its rev, exactly one live row (spacing and case ignored)', () => {
      const del = seedRule(f, { text: 'No  Agencies', jobs: [], state: 'deleted' });
      const twin = seedRule(f, { text: ' no agencies ', jobs: [] });
      expect(() => svc.setPrefState(del, 'active')).toThrow(expect.objectContaining({ status: 409, message: copy.learning.ruleTwin }));
      expect(ruleRow(del)).toMatchObject({ state: 'deleted', rev: 0 });
      expect(live().map((r) => r.id)).toEqual([twin]);
    });
    it('a deleted preference restores while an active rule has its text: only rules twin rules', () => {
      seedRule(f, { text: 'Same', jobs: [] });
      const pref = learnedPref('Same');
      svc.setPrefState(pref, 'deleted');
      expect(svc.setPrefState(pref, 'active').prefs.map((x) => x.id)).toEqual([pref]);
    });
    it('multi-unit: the other deleted rules restore, only the twin of a live text is refused', () => {
      const a = seedRule(f, { text: 'A', jobs: [], state: 'deleted' });
      const b = seedRule(f, { text: 'B', jobs: [], state: 'deleted' });
      seedRule(f, { text: 'b', jobs: [] });
      expect(() => svc.setPrefState(b, 'active')).toThrow(expect.objectContaining({ status: 409, message: copy.learning.ruleTwin }));
      expect(svc.setPrefState(a, 'active').dealbreakers.map((x) => x.id)).toContain(a);
      expect(live()).toHaveLength(2);
    });
    it('control: no twin (a replaced or deleted row of the same text, or a pref) restores', () => {
      const del = seedRule(f, { text: 'Same', jobs: [], state: 'deleted' });
      seedRule(f, { text: 'Same', jobs: [], state: 'replaced' });
      seedRule(f, { text: 'Same', jobs: [], state: 'deleted' });
      learnedPref('Same');
      expect(svc.setPrefState(del, 'active').dealbreakers.map((x) => x.id)).toEqual([del]);
    });
  });

  it('restore of a deleted rule at 8 active rules is 409 rulesFull; a pref restore still counts prefs only', () => {
    const del = seedRule(f, { text: 'Del', jobs: [], state: 'deleted' });
    for (let i = 0; i < 8; i++) seedRule(f, { text: `R${i}`, jobs: [] });
    expect(() => svc.setPrefState(del, 'active')).toThrow(expect.objectContaining({ status: 409, message: copy.learning.rulesFull }));
    expect(ruleRow(del).state).toBe('deleted');
    // 8 rules do not count toward the prefs cap: a deleted pref restores.
    const p = learnedPref('P');
    svc.setPrefState(p, 'deleted');
    expect(svc.setPrefState(p, 'active').prefs.map((x) => x.id)).toEqual([p]);
    // and 8 prefs still refuse a pref restore with the prefs copy
    for (let i = 0; i < 7; i++) learnedPref(`Q${i}`);
    svc.setPrefState(p, 'deleted');
    learnedPref('Q8');
    expect(() => svc.setPrefState(p, 'active')).toThrow(expect.objectContaining({ status: 409, message: copy.learning.full }));
    // a rule restore below 8 works
    db().update(learnedPrefs).set({ state: 'deleted' }).where(eq(learnedPrefs.origin, 'learned')).run();
    expect(svc.setPrefState(del, 'active').dealbreakers.map((x) => x.id)).toEqual([del]);
  });
});

describe('learn run counts comment jobs (rated column)', () => {
  it('5 comment jobs and no ratings: the run row stores rated 5', async () => {
    for (let i = 0; i < 5; i++) {
      const id = job();
      f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned', note: `no ${i}` });
    }
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    expect(runRow(runId).rated).toBe(5);
    await ai.release({ preferences: [] });
    await settled(runId);
  });
});

describe('distill briefs only the comments it sends (sanitize r2 F)', () => {
  const cj = (note = 'no c#') => {
    const id = job({ score: 4 });
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned', note });
    return id;
  };
  const sentJobs = (prompt: string) => [...(prompt.split('<comments>')[1]?.split('</comments>')[0] ?? '').matchAll(/"job":(\d+)/g)].map((m) => Number(m[1]));
  it('over COMMENTS_MAX comments: the same set is sent (corrections first, then newest), and brief runs at most COMMENTS_MAX times', async () => {
    db().update(profile).set({ autoDismissBelow: 6 }).run();
    const ids = Array.from({ length: COMMENTS_MAX + 7 }, (_, i) => { f.clock.t += 1000; return cj(`reason ${i}`); });
    // The 3 oldest were scored at or above the line: corrections, sent first, however old.
    for (const id of ids.slice(0, 3)) seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(8) });
    const brief = vi.spyOn(svc as unknown as { brief: (j: number) => unknown }, 'brief');
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await vi.waitFor(() => expect(ai.prompts.length).toBe(1));
    const want = [...ids.slice(0, 3).reverse(), ...ids.slice(3).reverse().slice(0, COMMENTS_MAX - 3)];
    expect(sentJobs(ai.prompts[0]).sort((a, b) => a - b)).toEqual([...want].sort((a, b) => a - b));
    expect(sentJobs(ai.prompts[0])).toEqual(want); // corrections first (newest first among them), then the rest newest first
    expect(brief.mock.calls.length).toBeLessThanOrEqual(COMMENTS_MAX);
    await ai.release({ preferences: [], dealbreakers: [] });
    await settled(runId);
  });
});

describe('how a job ended, and a note added afterwards', () => {
  const fence = (n: number) => (ai.prompts[n].split('<comments>\n')[1] ?? '').split('\n</comments>')[0].split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { comment: string }).comment);
  const run = async () => {
    const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
    await ai.release({ preferences: [] });
    await settled(runId);
    return ai.prompts.length - 1;
  };
  const move = (id: number) => db().select().from(statusEvents).where(eq(statusEvents.jobId, id)).orderBy(asc(statusEvents.id)).all().at(-1)!;
  const note = (id: number, text: string) => f.svc.setMoveNote(id, move(id).id, text);
  /** An application finished as `opts` says, with a note or none. */
  const finished = (opts: { outcome: 'Abandoned' | 'Rejected' | 'Accepted'; ending?: 'noReply' | 'withdrew' }, text?: string) => {
    const id = job();
    f.svc.setStatus(id, 'applied', 'user');
    f.svc.setStatus(id, 'done', 'user', { ...opts, note: text });
    return id;
  };
  const passed = (text?: string) => {
    const id = job();
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned', note: text });
    return id;
  };
  /** How many of the comment jobs would count as new to the next auto run. */
  const fresh = () => {
    const last = db().select().from(learnRuns).orderBy(asc(learnRuns.id)).all().at(-1)!;
    return newLessons(ratingRows(f.handle).filter((r) => r.kind === 'comment'), last.maxEventId, commentJobs(f.handle), commentCursor(f.handle));
  };

  it('learns from a note on Passed and Withdrew, never from No reply, Rejected or Accepted', async () => {
    rated(5);
    passed('passed note');
    finished({ outcome: 'Abandoned', ending: 'noReply' }, 'silent note');
    finished({ outcome: 'Abandoned', ending: 'withdrew' }, 'withdrew note');
    finished({ outcome: 'Rejected' }, 'rejected note');
    finished({ outcome: 'Accepted' }, 'accepted note');
    expect(fence(await run()).sort()).toEqual(['passed note', 'withdrew note']);
    expect(svc.data()).toMatchObject({ comments: 2, lessons: 7 });
  });

  it('a note added later to an event behind the cursor is new once, and the next run reads it', async () => {
    rated(5);
    const id = passed();
    passed('another'); // puts both cursors past `id`'s event
    expect(fence(await run())).toEqual(['another']);
    expect(fresh()).toBe(0);
    expect(move(id).id).toBeLessThanOrEqual(commentCursor(f.handle));
    f.clock.t += 1000;
    note(id, 'too junior');
    expect(commentJobs(f.handle).find((c) => c.jobId === id)).toMatchObject({ note: 'too junior', at: f.clock.t });
    expect(fresh()).toBe(1);
    expect(fence(await run())).toEqual(['too junior', 'another']);
    expect(fresh()).toBe(0);
  });

  it('a changed note is new again and the run reads the new words only; the same words again write nothing', async () => {
    rated(5);
    const id = passed('old words');
    await run();
    note(id, '  old words ');
    expect(fresh()).toBe(0);
    note(id, 'new words');
    expect(fresh()).toBe(1);
    expect(fence(await run())).toEqual(['new words']);
  });

  it('five late notes start one auto run', async () => {
    rated(5);
    const ids = [1, 2, 3, 4, 5].map(() => finished({ outcome: 'Abandoned', ending: 'withdrew' }));
    await run();
    svc.onModuleInit();
    ids.forEach((id, i) => note(id, `late ${i}`));
    await tick();
    expect(db().select().from(learnRuns).all()).toHaveLength(2);
    expect(db().select().from(learnRuns).all().at(-1)).toMatchObject({ trigger: 'auto', state: 'running' });
  });

  it('a removed note leaves the prompt, the counts and the sources of a rule, which waits again', async () => {
    rated(5);
    const a = passed('wants java'), b = passed('java again');
    seedRule(f, { text: 'Post requires Java', jobs: [a, b] });
    expect(svc.data()).toMatchObject({ lessons: 7, comments: 2, dealbreakers: [{ support: 2, state: 'rejecting' }] });
    expect(svc.data().dealbreakers[0].sources.map((s) => s.jobId).sort()).toEqual([a, b]);
    note(b, ' ');
    expect(move(b).note).toBeNull();
    expect(svc.data()).toMatchObject({ lessons: 6, comments: 1, dealbreakers: [{ support: 1, state: 'waiting', sources: [{ jobId: a, comment: 'wants java' }] }] });
    expect(fence(await run())).toEqual(['wants java']);
  });

  it('No reply stops a note counting; changing it to Withdrew, or Rejected back to Abandoned, makes it new', async () => {
    rated(5);
    const a = finished({ outcome: 'Abandoned', ending: 'noReply' }, 'a'), b = finished({ outcome: 'Rejected' }, 'b'), c = finished({ outcome: 'Abandoned' }, 'c');
    expect(fence(await run())).toEqual(['c']);
    f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned', ending: 'withdrew' });
    f.svc.setStatus(b, 'done', 'user', { outcome: 'Abandoned' });
    f.svc.setStatus(c, 'done', 'user', { outcome: 'Abandoned', ending: 'withdrew' }); // counted before and counts still: not new
    expect(fresh()).toBe(2);
    expect(fence(await run()).sort()).toEqual(['a', 'b', 'c']);
  });

  it('a pass from before Undo records existed, with no note then, is learned from once one is added', async () => {
    rated(5);
    const id = finished({ outcome: 'Abandoned' });
    db().update(statusEvents).set({ undoJson: null }).where(eq(statusEvents.id, move(id).id)).run();
    note(id, 'added now');
    expect(fence(await run())).toEqual(['added now']);
  });

  describe('a change that ends where it began', () => {
    const RULE = 'Post requires Java';
    const learn = async (dealbreakers: unknown[] = []) => {
      const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
      await ai.release({ preferences: [], dealbreakers });
      await settled(runId);
    };
    const item = (jobId: number) => [{ text: RULE, jobs: [jobId], from: null, replaces: null, conflict: null }];
    const status = (id: number, outcome: 'Abandoned' | 'Rejected', ending?: 'noReply' | null) => f.svc.setStatus(id, 'done', 'user', { outcome, ending });
    /** A job with note A that a run made a rule of; the user then deleted the rule. */
    const setup = async () => {
      rated(5);
      const id = passed('wants java');
      await learn(item(id));
      expect(activeRules(f.handle).map((r) => r.text)).toEqual([RULE]);
      f.clock.t += 1000;
      svc.setPrefState(activeRules(f.handle)[0].id, 'deleted');
      f.clock.t += 1000;
      return { id, at: commentJobs(f.handle)[0].at };
    };
    it.each<[string, (id: number) => void]>([
      ['A to B and back to A', (id) => { note(id, 'other'); f.clock.t += 1000; note(id, 'wants java'); }],
      ['removed and put back', (id) => { note(id, ''); f.clock.t += 1000; note(id, 'wants java'); }],
      ['Rejected and back to Abandoned', (id) => { status(id, 'Rejected'); f.clock.t += 1000; status(id, 'Abandoned'); }],
      ['No reply and back', (id) => { status(id, 'Abandoned', 'noReply'); f.clock.t += 1000; status(id, 'Abandoned', null); }],
      ['through two changes and back', (id) => { note(id, 'other'); status(id, 'Rejected'); note(id, 'wants java'); status(id, 'Abandoned'); }],
    ])('%s: nothing new, the same time, and the deleted rule stays deleted', async (_, roundTrip) => {
      const { id, at } = await setup();
      roundTrip(id);
      expect(fresh()).toBe(0);
      expect(commentJobs(f.handle)[0]).toMatchObject({ note: 'wants java', at });
      await learn(item(id));
      expect(activeRules(f.handle)).toEqual([]);
    });

    it('a real change after a round trip counts once and can bring the rule back', async () => {
      const { id } = await setup();
      note(id, 'other');
      note(id, 'wants java');
      f.clock.t += 1000;
      note(id, 'java, really');
      expect(fresh()).toBe(1);
      expect(commentJobs(f.handle)[0]).toMatchObject({ note: 'java, really', at: f.clock.t });
      await learn(item(id));
      expect(activeRules(f.handle).map((r) => r.text)).toEqual([RULE]);
    });
  });

  describe('a failed or unfinished run between a change and its way back', () => {
    const roundTrip = async (end: (runId: number) => Promise<void>) => {
      rated(5);
      const id = passed('wants java');
      await run();
      note(id, 'other');
      const { runId } = svc.learn({ fresh: false, trigger: 'manual' });
      await end(runId);
      note(id, 'wants java');
    };

    it('a failed run read nothing: back at the words of the run before it, nothing is new', async () => {
      await roundTrip(async (runId) => { await ai.release(new Error('boom')); await settled(runId); });
      expect(fresh()).toBe(0);
      expect(db().select().from(ratingEvents).where(eq(ratingEvents.kind, 'comment')).all()).toEqual([]);
    });

    it('a run still going has read the change, so going back is new', async () => {
      await roundTrip(() => Promise.resolve());
      expect(commentJobs(f.handle)[0].markId).toBeGreaterThan(0);
      await ai.release({ preferences: [] });
    });
  });

  describe('a Done job from before Undo records, with no pass signal', () => {
    const old = () => {
      const id = finished({ outcome: 'Abandoned' }, 'wants java');
      db().update(statusEvents).set({ undoJson: null }).where(eq(statusEvents.id, move(id).id)).run();
      return id;
    };
    const status = (id: number, outcome: 'Abandoned' | 'Rejected', ending?: 'noReply' | null) => f.svc.setStatus(id, 'done', 'user', { outcome, ending });

    it.each<[string, (id: number) => void]>([
      ['Rejected and back', (id) => { status(id, 'Rejected'); status(id, 'Abandoned'); }],
      ['No reply and back', (id) => { status(id, 'Abandoned', 'noReply'); status(id, 'Abandoned', null); }],
      ['the note changed and back', (id) => { note(id, 'other'); note(id, 'wants java'); }],
      ['the note removed and put back', (id) => { note(id, ''); note(id, 'wants java'); }],
      ['the note changed and back while Rejected', (id) => { status(id, 'Rejected'); note(id, 'other'); note(id, 'wants java'); status(id, 'Abandoned'); }],
    ])('%s: still not a lesson', (_, roundTrip) => {
      const id = old();
      expect(commentJobs(f.handle)).toEqual([]);
      roundTrip(id);
      expect(commentJobs(f.handle)).toEqual([]);
    });

    it('a note the user edits is a lesson, also when edited while Rejected', () => {
      const [a, b] = [old(), old()];
      note(a, 'java, really');
      status(b, 'Rejected');
      note(b, 'no java');
      status(b, 'Abandoned');
      expect(commentJobs(f.handle).map((c) => c.note).sort()).toEqual(['java, really', 'no java']);
    });

    it('once a run has read the edit, the old words put back are read again', async () => {
      rated(5);
      const id = old();
      note(id, 'other');
      await run();
      note(id, 'wants java');
      expect(commentJobs(f.handle)).toMatchObject([{ jobId: id, note: 'wants java' }]);
      expect(fresh()).toBe(1);
    });
  });

  it('putting one job back keeps the change to another since the same run', async () => {
    rated(5);
    const [x, y] = [passed('x one'), passed('y one')];
    await run();
    note(x, 'x two');
    note(y, 'y two');
    note(x, 'x one');
    expect(fresh()).toBe(1);
  });

  it('the word Same copy stores is a comment when the user writes it on a move from the Inbox', () => {
    const id = passed('duplicate');
    expect(commentJobs(f.handle)).toMatchObject([{ jobId: id, note: 'duplicate' }]);
  });

  it('a note changed, learned and changed again is new again, at the newer time', async () => {
    rated(5);
    const id = passed('one');
    await run();
    note(id, 'two');
    await run();
    f.clock.t += 1000;
    note(id, 'three');
    expect(fresh()).toBe(1);
    expect(commentJobs(f.handle)[0]).toMatchObject({ note: 'three', at: f.clock.t });
  });

  it('going back to words the last run no longer read is a change, not a round trip', async () => {
    rated(5);
    const id = passed('one');
    await run();
    note(id, 'two');
    await run();
    note(id, 'one');
    expect(fresh()).toBe(1);
  });

  it('a move stores its note trimmed, so sending the same words back writes nothing', async () => {
    const id = passed('  too junior \n');
    expect(move(id).note).toBe('too junior');
    expect(move(passed('  ')).note).toBeNull();
    note(id, 'too junior');
    expect(db().select().from(ratingEvents).where(eq(ratingEvents.kind, 'comment')).all()).toEqual([]);
  });

  it('Same copy stores a word that is not a comment; a note written on it later is one', async () => {
    const [a, b] = [job(), job()];
    db().update(jobs).set({ status: 'initialized', duplicateOf: a }).where(eq(jobs.id, b)).run();
    f.svc.sameCopy(b);
    expect(move(b).note).toBe('duplicate');
    expect(commentJobs(f.handle)).toEqual([]);
    note(b, 'wants java');
    expect(commentJobs(f.handle)).toMatchObject([{ jobId: b, note: 'wants java' }]);
    note(b, 'duplicate'); // the Undo of that note
    expect(commentJobs(f.handle)).toEqual([]);
  });

  it('a late note is inside the cap of comments a run carries, however old its event', async () => {
    rated(5);
    const old = passed();
    for (let i = 0; i < COMMENTS_MAX; i++) passed(`n${i}`);
    f.clock.t += 1000;
    note(old, 'late');
    expect(fence(await run())[0]).toBe('late');
  });
});
