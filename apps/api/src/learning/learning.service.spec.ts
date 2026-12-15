import { ConflictException, Logger } from '@nestjs/common';
import { copy, errorMessage, type Distilled, type ParseOutput } from '@jh/shared';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { and, asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import { jobs, learnedPrefs, learnRuns, profile, ratingEvents, runs } from '../db/schema';
import { makeFixture, scoreOut, seedRun, type Fixture } from '../jobs/test-helpers';
import { handlers } from '../pipeline/handlers';
import type { PipelineService } from '../pipeline/pipeline.service';
import { FakeReader } from '../reader/page-reader';
import { FAIL_WRITE_TRIES, LearningService, STALE_MARGIN_MS } from './learning.service';
import { learnedBias } from './state';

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
  f.svc.setScores(id, { overall: 7 });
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
    const sent = JSON.parse(/Deleted preferences, with the date deleted: (\[.*?\])$/m.exec(ai.prompts[0])![1]) as { text: string }[];
    expect(sent.map((d) => d.text)).toEqual(Array.from({ length: 20 }, (_, i) => `D${i}`));
  });

  it('fresh: every active learned row is replaced, none is in the prompt, and one restored during the call survives', async () => {
    const d = learnedPref('D');
    svc.setPrefState(d, 'deleted');
    const { runId } = svc.learn({ fresh: true, trigger: 'manual' });
    svc.setPrefState(d, 'active');
    await ai.release({ preferences: [item('Fresh', ev)] });
    await settled(runId);
    expect(ai.prompts[0]).toContain('Current learned preferences: []');
    expect(ai.prompts[0]).toContain('Deleted preferences, with the date deleted: [{"text":"D","at":"');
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
    f.svc.setScores(id, { overall: 10 });
    rated(4);
    await kept([]);
    expect(ai.prompts[0]).toMatch(new RegExp(`"job":${id},.*?"ai":\\{"overall":10\\}`));
  });

  it('overall-only raters count only when their score run had every net 0 and no dealbreaker', async () => {
    const overall = (o: Parameters<typeof job>[0]) => {
      const id = job(o);
      f.svc.setScores(id, { overall: 4 }); // AI 7: gap −3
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
    for (let i = 0; i < 3; i++) f.svc.setScores(job(), { overall: 9 }); // the AI's 7: +2
    expect(learnedBias(f.handle)).toMatchObject({ culture: { higher: 2 }, pay: { higher: 2 }, skills: { higher: 2 } });
  });
  it('an overall-only job whose score run hit a dealbreaker or was moved by a preference counts for nothing, as the learner drops it', () => {
    const adj = { sent: [1], runId: null, adjustments: [{ criterion: 'skills', delta: 1, preferenceId: 1, because: 'b' }] };
    for (let i = 0; i < 3; i++) f.svc.setScores(job({ hit: ['Onsite'] }), { overall: 9 });
    for (let i = 0; i < 3; i++) f.svc.setScores(job({ learned: adj }), { overall: 9 });
    expect(learnedBias(f.handle)).toEqual({});
    f.svc.setScores(job(), { overall: 9 });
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
    for (let i = 0; i < 5000; i++) {
      const { id } = db().insert(jobs).values({ url: `https://c.com/j/${i}`, urlKey: `c.com/j/${i}`, status: 'ingested', statusChangedAt: at, createdAt: at }).returning({ id: jobs.id }).get();
      const r = db().insert(runs).values({ jobId: id, kind: 'score', state: 'done', outputJson: out, createdAt: at, finishedAt: at }).returning({ id: runs.id }).get();
      db().insert(ratingEvents).values({ ...row, id: undefined, jobId: id, scoreRunId: r.id, at }).run();
    }
    expect(learnedBias(f.handle).pay).toEqual({ lower: -2 });
    // The last job's score run is in the second chunk: it moved pay +2, so its 9 is a gap of 9 - (6 - 2) = 5 against what the AI said before.
    const lastRun = db().select().from(runs).orderBy(asc(runs.id)).all().at(-1)!;
    const moved = { ...JSON.parse(out!), learned: { sent: [1], runId: null, adjustments: [{ criterion: 'pay', delta: 2, preferenceId: 1, because: 'b' }] } };
    db().update(runs).set({ outputJson: JSON.stringify(moved) }).where(eq(runs.id, lastRun.id)).run();
    db().update(ratingEvents).set({ value: 9 }).where(eq(ratingEvents.scoreRunId, lastRun.id)).run();
    expect(learnedBias(f.handle).pay).toEqual({ lower: -2, higher: 5 });
  });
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
    f.svc.setScores(changed, { overall: 8 });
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

describe('auto learning (I13) and boot (I14)', () => {
  it('the 5th new lesson starts one run after the write commits', async () => {
    svc.onModuleInit();
    const ids = [job(), job(), job(), job(), job()];
    for (const id of ids.slice(0, 4)) f.svc.setScores(id, { overall: 7 });
    await tick();
    expect(db().select().from(learnRuns).all()).toHaveLength(0);
    f.svc.setScores(ids[4], { overall: 7 });
    expect(db().select().from(learnRuns).all()).toHaveLength(0); // not inside the request
    await tick();
    const [run] = db().select().from(learnRuns).all();
    expect(run).toMatchObject({ state: 'running', trigger: 'auto', maxEventId: db().select().from(ratingEvents).all().at(-1)!.id });
    f.svc.setScores(ids[0], { overall: 8 });
    await tick();
    expect(db().select().from(learnRuns).all()).toHaveLength(1);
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
    for (const id of [job(), job(), job(), job(), job()]) f.svc.setScores(id, { overall: 7 }); // 5 new lessons, no hook yet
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

describe('preferences and data', () => {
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
    f.svc.setScores(id, { overall: 6 });
    expect(svc.data().ratedNames).toEqual(['Confidential']);
  });
});

const latestEvent = (id: number) => f.svc.list().rejected.find((r) => r.jobId === id)!.eventId;
