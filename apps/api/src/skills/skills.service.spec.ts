import { type ListSkill, type ParseOutput, type SkillMatchCall } from '@jh/shared';
import { Logger } from '@nestjs/common';
import { MockLanguageModelV4 } from 'ai/test';
import { APICallError } from 'ai';
import { and, asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import { jobs, profile, ratingEvents, runs, skillList, skillMatches, statusEvents } from '../db/schema';
import { makeFixture, scoreOut, seedRun, type Fixture } from '../jobs/test-helpers';
import { handlers } from '../pipeline/handlers';
import type { PipelineService } from '../pipeline/pipeline.service';
import { FakeReader } from '../reader/page-reader';
import { SkillsService } from './skills.service';
import { putList, resumeKeyOf, savePage, skillSettings } from './state';

const skill = (name: string, o: Partial<ListSkill> = {}): ListSkill => ({ name, kind: 'tool', lastYear: null, platform: null, from: 'list', evidence: '', ...o });
const LIST = { skills: [skill('Alpha'), skill('Beta')] };
const option = (name: string, evidence = '') => ({ skill: name, match: 'yes' as const, evidence, listSkill: null });
const REPLY: SkillMatchCall = {
  items: [{ name: 'Alpha', need: 'required', importance: 'core', options: [option('Alpha', 'built widgets')], similarOk: false, quote: 'Alpha' }],
  mainLanguage: null,
  kindOfWork: null,
};
const PARSE: ParseOutput = {
  companyName: 'Initech', positionTitle: 'Widget Engineer', location: null, workMode: 'Remote', salary: null, technologies: ['Alpha'],
  description: 'summary words', benefits: [], companyClaims: [], postedBy: [], employer: null,
};

type Task = 'skillList' | 'skillMatch';
interface Call { task: Task; prompt: string; signal: AbortSignal; reply(o: unknown): void; fail(e: unknown): void }
/** Every call is recorded; `plan` answers it at once (an Error throws), or returns HOLD to leave it for the test. */
const HOLD = Symbol('hold');
function fakes() {
  const calls: Call[] = [];
  const ai = {
    calls,
    plan: (task: Task, _prompt: string): unknown => (task === 'skillList' ? LIST : REPLY),
    of: (task: Task) => calls.filter((c) => c.task === task),
    models: null as unknown as Models,
  };
  const model = (task: Task) => () =>
    new MockLanguageModelV4({
      modelId: 'scripted',
      doGenerate: async (opts) => {
        const prompt = opts.prompt.flatMap((m) => (Array.isArray(m.content) ? (m.content as { text?: string }[]) : [])).map((c) => c.text ?? '').join('\n');
        const o = await new Promise<unknown>((reply, reject) => {
          calls.push({ task, prompt, signal: opts.abortSignal!, reply, fail: reject });
          const now = ai.plan(task, prompt);
          if (now instanceof Error) reject(now);
          else if (now !== HOLD) reply(now);
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(o) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } },
          warnings: [],
        };
      },
    });
  ai.models = { ...fakeModels(), skillList: model('skillList'), skillMatch: model('skillMatch') };
  return ai;
}
const loggedOut = () => new APICallError({ message: 'please log in', url: 'x', requestBodyValues: {}, data: { errorKind: 'rate_limit' } });

let f: Fixture;
let ai: ReturnType<typeof fakes>;
let paused = false;
let svc: SkillsService;
const pipe = {
  state: () => ({ inFlightAi: 0, ...(paused && { aiPaused: { kind: 'ai_quota' as const, message: 'm' } }) }),
  onScoreDone: (fn: (id: number, score: number | null) => void) => f.enq.onScoreDone(fn),
  pauseAi: vi.fn(),
};
const make = () => new SkillsService(f.handle, pipe as unknown as PipelineService, ai.models, () => f.clock.t);
beforeEach(async () => {
  f = await makeFixture();
  ai = fakes();
  paused = false;
  setResume('I built widgets for years.');
  svc = make();
  svc.onModuleInit();
});
afterEach(() => {
  svc.onModuleDestroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  f.cleanup();
});

const db = () => f.handle.db;
function setResume(resumeText: string | null, linkedinText: string | null = null) {
  db().update(profile).set({ resumeText, linkedinText }).run();
}
let n = 0;
const readRun = (jobId: number, o: Partial<ParseOutput> = {}) => {
  seedRun(f, { jobId, kind: 'read', state: 'done', output: { ...PARSE, ...o } });
  return db().select().from(runs).where(and(eq(runs.jobId, jobId), eq(runs.kind, 'read'))).orderBy(asc(runs.id)).all().at(-1)!.id;
};
/** An Inbox job with a done read. */
function job(o: { status?: 'ingested' | 'done'; read?: boolean } = {}): number {
  n++;
  const at = new Date(f.clock.t);
  const { id } = db().insert(jobs).values({ url: `https://a.com/s/${n}`, urlKey: `a.com/s/${n}`, status: o.status ?? 'ingested', statusChangedAt: at, createdAt: at })
    .returning({ id: jobs.id }).get();
  if (o.read !== false) readRun(id, { positionTitle: `Role-${id}` });
  return id;
}
const row = (jobId: number) => db().select().from(skillMatches).where(eq(skillMatches.jobId, jobId)).get();
const newestRead = (jobId: number) => db().select().from(runs).where(and(eq(runs.jobId, jobId), eq(runs.kind, 'read'))).orderBy(asc(runs.id)).all().at(-1)!.id;
const until = (jobId: number, state: string) => vi.waitFor(() => expect(row(jobId)?.state).toBe(state));
const calls = (k: number, task: Task = 'skillMatch') => vi.waitFor(() => expect(ai.of(task)).toHaveLength(k));
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
};
/** The call for one job: its title is in the prompt (from the stored summary). */
const about = (jobId: number) => (p: string) => p.includes(`Role-${jobId}`);
const on = () => svc.setMode('shadow');

describe('mode off (I11)', () => {
  it('queues nothing, saves no page and makes no call; a queued row stays queued', async () => {
    const a = job();
    savePage(f.handle, a, newestRead(a), 'PAGE');
    expect(svc.ensure(a)).toBe(false);
    f.scoreDone(a, 8);
    expect(row(a)).toBeUndefined();
    svc.queue(a);
    await flush();
    expect(row(a)).toMatchObject({ state: 'queued' });
    expect(ai.calls).toHaveLength(0);
  });

  it('switching off clears every page text and keeps the rows and replies', async () => {
    on();
    const [a, b] = [job(), job()];
    svc.ensure(a);
    await until(a, 'done');
    savePage(f.handle, a, newestRead(a), 'PAGE A');
    savePage(f.handle, b, newestRead(b), 'PAGE B');
    svc.setMode('shadow');
    expect([row(a)!.pageText, row(b)!.pageText]).toEqual(['PAGE A', 'PAGE B']);
    svc.setMode('off');
    expect([row(a)!.pageText, row(b)!.pageText]).toEqual([null, null]);
    expect(row(a)).toMatchObject({ state: 'done' });
    expect(row(a)!.replyJson).toBeTruthy();
    expect(skillSettings(f.handle)).toMatchObject({ mode: 'off', window: 5, share: 80 });
  });
});

describe('a finished score', () => {
  it('queues and matches from the page text, which is then cleared', async () => {
    on();
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const a = job();
    savePage(f.handle, a, newestRead(a), 'PAGEWORDS');
    f.scoreDone(a, 8);
    await until(a, 'done');
    expect(ai.of('skillMatch')[0].prompt).toContain('PAGEWORDS');
    expect(ai.of('skillMatch')[0].prompt).not.toContain('summary words');
    expect(row(a)).toMatchObject({ source: 'page', pageText: null, pageReadId: newestRead(a), readRunId: newestRead(a), resumeKey: resumeKeyOf({ resumeText: 'I built widgets for years.', linkedinText: null }), model: 'scripted', costUsd: null, attempts: 1, error: null });
    expect(row(a)!.matchedAt).toEqual(new Date(f.clock.t));
    expect(JSON.parse(row(a)!.replyJson!).items[0].options[0].proven).toBe(true);
    const events = log.mock.calls.map(([m]) => m as { event: string });
    expect(events.map((e) => e.event)).toEqual(['skill-match-queued', 'skill-list-done', 'skill-match-done']);
    expect(events[2]).toMatchObject({ jobId: a, number: 10, limit: null, costUsd: null });
  });

  it('with no page, or a page of an older read, matches from the stored summary and leaves that page', async () => {
    on();
    const [a, b] = [job(), job()];
    savePage(f.handle, b, newestRead(b), 'OLDPAGE');
    const old = newestRead(b);
    readRun(b, { positionTitle: `Role-${b}` });
    svc.ensure(a);
    svc.ensure(b);
    await until(b, 'done');
    expect(ai.of('skillMatch').map((c) => c.prompt.includes('summary words'))).toEqual([true, true]);
    expect(row(a)).toMatchObject({ source: 'summary' });
    expect(row(b)).toMatchObject({ source: 'summary', pageText: 'OLDPAGE', pageReadId: old });
  });

  it('proves evidence against the LinkedIn text too', async () => {
    on();
    setResume('nothing here', 'I BUILT   widgets');
    const a = job();
    svc.ensure(a);
    await until(a, 'done');
    expect(JSON.parse(row(a)!.replyJson!).items[0].options[0].proven).toBe(true);
  });

  it('writes its row inside the score transaction and calls only after the commit', async () => {
    on();
    await vi.waitFor(() => expect(skillSettings(f.handle).state).toBe('done'));
    const [a, b] = [job(), job()];
    expect(() => db().transaction(() => {
      f.scoreDone(a, 8);
      expect(row(a)).toMatchObject({ state: 'queued' });
      throw new Error('rollback');
    })).toThrow('rollback');
    await flush();
    expect(row(a)).toBeUndefined();
    expect(ai.of('skillMatch')).toHaveLength(0);
    db().transaction(() => {
      f.scoreDone(b, 8);
      expect(row(b)).toMatchObject({ state: 'queued' }); // not claimed yet
      expect(ai.of('skillMatch')).toHaveLength(0);
    });
    await until(b, 'done');
  });

  it('never throws into the hook', () => {
    on();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const a = job();
    f.handle.sqlite.exec('DROP TABLE skill_matches');
    expect(svc.ensure(a)).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'skill-match-failed', jobId: a }));
  });

  it('queues once while queued or running, and again only when the read or the resume changed', async () => {
    const a = job();
    on();
    ai.plan = (task) => (task === 'skillList' ? LIST : HOLD);
    expect(svc.ensure(a)).toBe(true);
    expect(svc.ensure(a)).toBe(false); // queued
    await calls(1);
    expect(svc.ensure(a)).toBe(false); // running
    f.scoreDone(a, 8);
    svc.queue(a);
    expect(row(a)).toMatchObject({ state: 'running', attempts: 1 });
    ai.of('skillMatch')[0].reply(REPLY);
    await until(a, 'done');
    await flush();
    expect(ai.of('skillMatch')).toHaveLength(1);
    expect(svc.ensure(a)).toBe(false); // done for this read and resume
    paused = true;
    readRun(a);
    expect(svc.ensure(a)).toBe(true);
    db().update(skillMatches).set({ state: 'done', readRunId: newestRead(a) }).run();
    expect(svc.ensure(a)).toBe(false);
    setResume('a new resume');
    expect(svc.ensure(a)).toBe(true);
    db().update(skillMatches).set({ state: 'failed', attempts: 2, error: 'x' }).run();
    expect(svc.ensure(a)).toBe(true);
    expect(row(a)).toMatchObject({ state: 'queued', attempts: 0, error: null });
    expect(row(a)!.replyJson).toBeTruthy(); // the last good reply stays
  });

  it('needs a resume and a done read', () => {
    on();
    const [a, b] = [job(), job({ read: false })];
    expect(svc.ensure(b)).toBe(false);
    setResume('  ', '\n');
    expect(svc.ensure(a)).toBe(false);
    expect([row(a), row(b)]).toEqual([undefined, undefined]);
  });

  it('does not queue Done jobs without their page text; queue() does', async () => {
    on();
    paused = true;
    const done = [job({ status: 'done' }), job({ status: 'done' }), job({ status: 'done' })];
    savePage(f.handle, done[2], newestRead(done[2]), 'OLD');
    readRun(done[2]); // the page is now an older read's
    expect(done.map((id) => svc.ensure(id))).toEqual([false, false, false]);
    done.forEach((id) => svc.queue(id));
    expect(done.map((id) => row(id)!.state)).toEqual(['queued', 'queued', 'queued']);
    const d = job({ status: 'done' });
    savePage(f.handle, d, newestRead(d), 'FRESH');
    expect(svc.ensure(d)).toBe(true); // just moved to Done, its page still here
    db().update(skillMatches).set({ state: 'done', pageText: null }).where(eq(skillMatches.jobId, d)).run();
    expect(svc.ensure(d)).toBe(false); // the page was used and cleared
  });
});

describe('savePage', () => {
  it('never puts an older read over a newer one', () => {
    on();
    const a = job();
    savePage(f.handle, a, 7, 'seven');
    savePage(f.handle, a, 6, 'six');
    expect(row(a)).toMatchObject({ pageReadId: 7, pageText: 'seven', state: 'none' });
    savePage(f.handle, a, 7, 'seven again');
    savePage(f.handle, a, 8, 'eight');
    expect(row(a)).toMatchObject({ pageReadId: 8, pageText: 'eight' });
  });

  const read = (jobId: number, id: number) =>
    handlers({ handle: f.handle, reader: new FakeReader(), models: fakeModels(), now: () => f.clock.t })
      .read({ id, jobId, kind: 'read' } as typeof runs.$inferSelect, { signal: new AbortController().signal });

  it('the read handler keeps the page text under its run id', async () => {
    on();
    const a = job({ read: false });
    db().update(jobs).set({ sourceText: 'PASTED' }).where(eq(jobs.id, a)).run();
    await read(a, 41);
    expect(row(a)).toMatchObject({ pageReadId: 41, pageText: 'PASTED' });
  });

  it('a page save that throws does not fail the read', async () => {
    on();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const a = job({ read: false });
    f.handle.sqlite.exec('DROP TABLE skill_matches');
    await expect(read(a, 41)).resolves.toMatchObject({ output: expect.objectContaining({ companyName: expect.any(String) }) });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('skills page save'));
  });
});

describe('failures', () => {
  it('a throwing model fails job A after 2 attempts, keeps its last reply, and job B is still matched', async () => {
    on();
    const [a, b] = [job(), job()];
    db().insert(skillMatches).values({ jobId: a, state: 'none', replyJson: 'OLD' }).run();
    const log = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    ai.plan = (task, p) => (task === 'skillList' ? LIST : about(a)(p) ? new Error('boom') : REPLY);
    svc.queue(a);
    svc.queue(b);
    await until(b, 'done');
    expect(row(a)).toMatchObject({ state: 'failed', attempts: 2, replyJson: 'OLD' });
    expect(row(a)!.error).toContain('boom');
    expect(ai.of('skillMatch').map((c) => about(a)(c.prompt))).toEqual([true, true, false]);
    expect(log.mock.calls.filter(([m]) => (m as { event?: string }).event === 'skill-match-failed')).toHaveLength(2);
  });

  it('a refused reply and a job with no read are ordinary failures', async () => {
    on();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const [a, b, c] = [job(), job({ read: false }), job()];
    ai.plan = (task, p) => (task === 'skillList' ? LIST : about(a)(p) ? { ...REPLY, items: [{ ...REPLY.items[0], options: [] }] } : REPLY);
    [a, b, c].forEach((id) => svc.queue(id));
    await until(c, 'done');
    expect(row(a)).toMatchObject({ state: 'failed', attempts: 2 });
    expect(row(b)).toMatchObject({ state: 'failed', attempts: 2 });
    expect(row(b)!.error).toContain('No finished read');
  });

  it('a hanging model that ignores the abort times out', async () => {
    on();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    svc.timeoutMs = 30;
    const [a, b] = [job(), job()];
    ai.plan = (task, p) => (task === 'skillList' ? LIST : about(a)(p) ? HOLD : REPLY);
    svc.queue(a);
    svc.queue(b);
    await until(b, 'done');
    expect(row(a)).toMatchObject({ state: 'failed', attempts: 2 });
  });

  it('a logged-out model leaves the job queued, never pauses the pipeline, and goes on after retryMs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    on();
    const [a, b] = [job(), job()];
    let out = true;
    ai.plan = (task) => (task === 'skillList' ? LIST : out ? loggedOut() : REPLY);
    svc.queue(a);
    svc.queue(b);
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(ai.of('skillMatch')).toHaveLength(1);
    expect(row(a)).toMatchObject({ state: 'queued', attempts: 0 });
    expect(row(a)!.error).toBeTruthy();
    expect(row(b)).toMatchObject({ state: 'queued', attempts: 0 });
    f.clock.t += svc.retryMs - 1;
    await vi.advanceTimersByTimeAsync(svc.retryMs - 1);
    await flush();
    expect(ai.of('skillMatch')).toHaveLength(1);
    out = false;
    f.clock.t += 1;
    await vi.advanceTimersByTimeAsync(1);
    await until(b, 'done');
    expect(row(a)).toMatchObject({ state: 'done', attempts: 1, error: null });
    expect(pipe.pauseAi).not.toHaveBeenCalled();
  });

  it('waits while the pipeline is paused; its timer does not hold the process', async () => {
    on();
    paused = true;
    svc.retryMs = 20;
    const a = job();
    svc.ensure(a);
    await flush();
    expect(ai.calls).toHaveLength(0);
    expect((svc as unknown as { timer: NodeJS.Timeout }).timer.hasRef()).toBe(false);
    paused = false;
    await until(a, 'done');
  });

  it('a broken settings row is logged, not thrown, and tried again', async () => {
    on();
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const a = job();
    svc.retryMs = 10;
    svc.queue(a);
    putList(f.handle, { editsJson: 'not json' });
    await vi.waitFor(() => expect(error.mock.calls.length).toBeGreaterThan(1));
    expect(ai.calls).toHaveLength(0);
    putList(f.handle, { editsJson: '{}' });
    await until(a, 'done');
  });

  it('a row write that throws outside the call is logged and the worker goes on', async () => {
    on();
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    svc.retryMs = 10;
    f.handle.sqlite.exec("CREATE TRIGGER no_list BEFORE INSERT ON skill_list WHEN NEW.state = 'running' BEGIN SELECT RAISE(ABORT, 'no list'); END");
    const a = job();
    svc.queue(a);
    await vi.waitFor(() => expect(error.mock.calls.length).toBeGreaterThan(1));
    expect(ai.calls).toHaveLength(0);
    f.handle.sqlite.exec('DROP TRIGGER no_list');
    await until(a, 'done');
  });

  it('a list that fails twice leaves the matches queued until the next trigger', async () => {
    on();
    const log = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const [a, b] = [job(), job()];
    let broken = true;
    ai.plan = (task) => (task === 'skillMatch' ? REPLY : broken ? new Error('list boom') : LIST);
    svc.queue(a);
    await vi.waitFor(() => expect(skillSettings(f.handle).state).toBe('failed'));
    await flush();
    expect(ai.of('skillList')).toHaveLength(2);
    expect(ai.of('skillMatch')).toHaveLength(0);
    expect(skillSettings(f.handle).error).toContain('list boom');
    expect(row(a)).toMatchObject({ state: 'queued', attempts: 0 });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: 'skill-list-failed' }));
    broken = false;
    expect(svc.ensure(a)).toBe(false); // already queued, and still a trigger
    await until(a, 'done');
    expect(ai.of('skillList')).toHaveLength(3);
    broken = true;
    setResume('another resume');
    svc.queue(b);
    await vi.waitFor(() => expect(skillSettings(f.handle).state).toBe('failed'));
    broken = false;
    const made = ai.of('skillList').length;
    svc.queue(b); // queued already: POST is a trigger too
    await until(b, 'done');
    expect(ai.of('skillList')).toHaveLength(made + 1); // never matched with the old resume's list
  });

  it('a logged-out list call is tried again after retryMs without using an attempt', async () => {
    on();
    svc.retryMs = 10;
    const a = job();
    let k = 0;
    ai.plan = (task) => (task === 'skillMatch' ? REPLY : ++k < 4 ? loggedOut() : LIST);
    svc.queue(a);
    await vi.waitFor(() => {
      f.clock.t += svc.retryMs;
      expect(row(a)?.state).toBe('done');
    });
    expect(ai.of('skillList')).toHaveLength(4);
    expect(skillSettings(f.handle)).toMatchObject({ state: 'done', error: null });
    expect(pipe.pauseAi).not.toHaveBeenCalled();
  });
});

describe('a stuck row', () => {
  /** Every write of a result or of a call's error for job A fails, as a lock that never lifts would. */
  const lock = (jobId: number) => f.handle.sqlite.exec(`CREATE TRIGGER locked BEFORE UPDATE ON skill_matches
    WHEN OLD.job_id = ${jobId} AND (NEW.state = 'done' OR NEW.error LIKE '%database is locked%')
    BEGIN SELECT RAISE(ABORT, 'database is locked'); END`);
  const setup = () => {
    on();
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    svc.retryMs = 10;
    return [job(), job()];
  };

  it('a settle write that always fails ends the job failed after 2 calls, and the next job is matched', async () => {
    const [a, b] = setup();
    lock(a);
    svc.queue(a);
    f.clock.t += 1;
    svc.queue(b);
    await until(b, 'done');
    await until(a, 'failed');
    await flush();
    expect(row(a)).toMatchObject({ attempts: 2, error: 'The result could not be saved.' });
    expect(ai.of('skillMatch').map((c) => about(a)(c.prompt))).toEqual([true, true, false]);
  });

  it('a settle write that fails once is tried again, the first call still counted', async () => {
    const [a, b] = setup();
    lock(a);
    ai.plan = (task) => (task === 'skillList' ? LIST : HOLD);
    svc.queue(a);
    f.clock.t += 1;
    svc.queue(b);
    await calls(1);
    ai.of('skillMatch')[0].reply(REPLY);
    await calls(2);
    f.handle.sqlite.exec('DROP TRIGGER locked');
    ai.of('skillMatch')[1].reply(REPLY);
    await calls(3);
    ai.of('skillMatch')[2].reply(REPLY);
    await until(b, 'done');
    expect(row(a)).toMatchObject({ state: 'done', attempts: 2, error: null });
  });
});

describe('the list by itself', () => {
  const listState = (state: string) => vi.waitFor(() => expect(skillSettings(f.handle).state).toBe(state));
  const quiet = () => vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  const timers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  /** The clock and the timers move together. */
  const pass = async (ms: number) => {
    f.clock.t += ms;
    await vi.advanceTimersByTimeAsync(ms);
    await flush();
  };

  it('is made when the mode goes on, with no job queued', async () => {
    on();
    await listState('done');
    expect(ai.of('skillList')).toHaveLength(1);
    expect(ai.of('skillMatch')).toHaveLength(0);
  });

  it('waits out a pause with no job queued', async () => {
    paused = true;
    svc.retryMs = 10;
    on();
    await flush();
    expect(ai.calls).toHaveLength(0);
    paused = false;
    await listState('done');
  });

  it.each(['the mode goes off', 'the pipeline pauses', 'the resume changes'])('gets no second try when %s during the first', async (what) => {
    quiet();
    ai.plan = (task) => (task === 'skillList' ? HOLD : REPLY);
    on();
    const [a, b] = [job(), job()];
    svc.queue(a);
    svc.queue(b);
    await calls(1, 'skillList');
    if (what === 'the mode goes off') svc.setMode('off');
    if (what === 'the pipeline pauses') paused = true;
    if (what === 'the resume changes') setResume('a new resume');
    ai.of('skillList')[0].fail(new Error('boom'));
    await flush();
    if (what === 'the resume changes') {
      await calls(2, 'skillList'); // a new list, for the new resume, with both its own tries
      expect(ai.of('skillList')[1].prompt).toContain('a new resume');
      ai.of('skillList')[1].fail(new Error('boom'));
      await calls(3, 'skillList');
    } else {
      expect(ai.of('skillList')).toHaveLength(1);
      expect(skillSettings(f.handle).state).toBe('none');
    }
    expect([row(a), row(b)]).toMatchObject([{ state: 'queued', attempts: 0 }, { state: 'queued', attempts: 0 }]);
  });

  it('with queued jobs, a resume added later wakes the queue without a trigger', async () => {
    timers();
    setResume(null);
    on();
    const [a, b] = [job(), job()];
    svc.queue(a);
    svc.queue(b);
    await flush();
    expect(ai.calls).toHaveLength(0);
    setResume('late resume');
    await pass(svc.retryMs);
    expect([row(a)!.state, row(b)!.state]).toEqual(['done', 'done']);
  });

  it('with queued jobs, a failed list is not retried for the same resume and is made again for a new one', async () => {
    timers();
    quiet();
    let broken = true;
    ai.plan = (task) => (task === 'skillMatch' ? REPLY : broken ? new Error('list boom') : LIST);
    on();
    const [a, b] = [job(), job()];
    svc.queue(a);
    svc.queue(b);
    await flush();
    await pass(svc.retryMs);
    await pass(svc.retryMs);
    expect(ai.of('skillList')).toHaveLength(2);
    broken = false;
    setResume('a new resume');
    await pass(svc.retryMs);
    expect([row(a)!.state, row(b)!.state]).toEqual(['done', 'done']);
  });

  it('sets no timer while nothing waits', async () => {
    timers();
    setResume(null);
    on();
    await flush();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['skillList', 'skillMatch'] as const)('after an account error from %s no trigger calls again before retryMs', async (failing) => {
    timers();
    quiet();
    let out = true;
    ai.plan = (task) => (task === failing && out ? loggedOut() : task === 'skillList' ? LIST : REPLY);
    on();
    const [a, b] = [job(), job()];
    svc.queue(a);
    await flush();
    for (let i = 0; i < 5; i++) {
      svc.queue(b);
      await flush();
    }
    expect(ai.of(failing)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(svc.retryMs); // the timer fires before the clock is there: it is set again
    await flush();
    expect(ai.of(failing)).toHaveLength(1);
    out = false;
    await pass(svc.retryMs);
    expect([row(a)!.state, row(b)!.state]).toEqual(['done', 'done']);
  });

  it('a clock stepped back does not stretch the wait or the timer', async () => {
    timers();
    quiet();
    let out = true;
    ai.plan = (task) => (task === 'skillList' && out ? loggedOut() : task === 'skillList' ? LIST : REPLY);
    on();
    const [a, b] = [job(), job()];
    svc.queue(a);
    await flush();
    f.clock.t -= 365 * 24 * 3_600_000;
    const set = vi.spyOn(globalThis, 'setTimeout');
    svc.queue(b);
    await flush();
    expect(set.mock.calls.map((c) => c[1]).filter((ms) => ms! > 0)).toEqual([svc.retryMs]);
    out = false;
    await pass(svc.retryMs);
    expect([row(a)!.state, row(b)!.state]).toEqual(['done', 'done']);
  });

  it('switching the mode on again makes a failed list again', async () => {
    quiet();
    let broken = true;
    ai.plan = (task) => (task === 'skillMatch' ? REPLY : broken ? new Error('list boom') : LIST);
    on();
    await listState('failed');
    await flush();
    broken = false;
    on();
    await listState('done');
    expect(ai.of('skillList')).toHaveLength(3);
  });

  it('switching the mode on again tries at once after an account error', async () => {
    timers();
    quiet();
    let out = true;
    ai.plan = (task) => (task === 'skillList' && out ? loggedOut() : task === 'skillList' ? LIST : REPLY);
    on();
    const [a, b] = [job(), job()];
    svc.queue(a);
    svc.queue(b);
    await flush();
    out = false;
    on();
    await flush();
    expect([row(a)!.state, row(b)!.state]).toEqual(['done', 'done']);
  });
});

describe('stale replies (I4)', () => {
  const held = () => (ai.plan = (task) => (task === 'skillList' ? LIST : HOLD));

  it('the resume changed during the call: matched again for the new one', async () => {
    on();
    held();
    const a = job();
    svc.ensure(a);
    await calls(1);
    setResume('a new resume');
    ai.of('skillMatch')[0].reply(REPLY);
    await calls(2);
    expect(row(a)).toMatchObject({ state: 'running', attempts: 1, replyJson: null });
    expect(ai.of('skillList')).toHaveLength(2);
    ai.of('skillMatch')[1].reply(REPLY);
    await until(a, 'done');
    expect(row(a)!.resumeKey).toBe(resumeKeyOf({ resumeText: 'a new resume', linkedinText: null }));
  });

  it('a re-read during the call: the new page text is kept and the job matched again from it', async () => {
    on();
    held();
    const a = job();
    savePage(f.handle, a, newestRead(a), 'FIRSTPAGE');
    svc.ensure(a);
    await calls(1);
    const second = readRun(a);
    savePage(f.handle, a, second, 'SECONDPAGE');
    ai.of('skillMatch')[0].fail(new Error('late failure for the old read'));
    await calls(2);
    expect(ai.of('skillMatch')[1].prompt).toContain('SECONDPAGE');
    expect(row(a)).toMatchObject({ attempts: 1, replyJson: null, pageText: 'SECONDPAGE' });
    ai.of('skillMatch')[1].reply(REPLY);
    await until(a, 'done');
    expect(row(a)).toMatchObject({ readRunId: second, pageText: null });
  });

  it('a page saved by a re-read that is not done yet survives the old match', async () => {
    on();
    held();
    const a = job();
    const first = newestRead(a);
    savePage(f.handle, a, first, 'FIRSTPAGE');
    svc.ensure(a);
    await calls(1);
    savePage(f.handle, a, first + 100, 'NEXTPAGE'); // a running re-read
    ai.of('skillMatch')[0].reply(REPLY);
    await until(a, 'done');
    expect(row(a)).toMatchObject({ readRunId: first, pageText: 'NEXTPAGE', pageReadId: first + 100 });
  });

  it('a failed re-read keeps the last reply', async () => {
    on();
    const a = job();
    svc.ensure(a);
    await until(a, 'done');
    const before = row(a)!;
    seedRun(f, { jobId: a, kind: 'read', state: 'failed', error: 'x' });
    expect(svc.ensure(a)).toBe(false);
    expect(row(a)).toEqual(before);
  });

  it('writes nothing to a row that is no longer this attempt', async () => {
    on();
    held();
    const [a, b] = [job(), job()];
    svc.queue(b);
    await calls(1);
    db().update(skillMatches).set({ state: 'none' }).where(eq(skillMatches.jobId, b)).run();
    ai.of('skillMatch')[0].reply(REPLY);
    await flush();
    expect(row(b)).toMatchObject({ state: 'none', replyJson: null });
    svc.queue(a);
    await calls(2);
    db().update(skillMatches).set({ attempts: 7 }).where(eq(skillMatches.jobId, a)).run();
    savePage(f.handle, a, newestRead(a), 'PAGE');
    putList(f.handle, { mode: 'off' }); // so that no later turn takes the foreign row for an orphan
    ai.of('skillMatch')[1].reply(REPLY);
    await flush();
    expect(row(a)).toMatchObject({ state: 'running', attempts: 7, replyJson: null, pageText: 'PAGE' });
  });
});

describe('the list and the names sent (I7)', () => {
  it('is dated once for two jobs and again after a new resume; edits are kept and steer the names', async () => {
    on();
    const edits = { alpha: { name: 'Alpha', counts: 'never' }, gamma: { name: 'Gamma', kind: 'tool' } };
    putList(f.handle, { editsJson: JSON.stringify(edits) });
    const [a, b, c] = [job(), job(), job()];
    svc.ensure(a);
    svc.ensure(b);
    await until(b, 'done');
    expect(ai.of('skillList')).toHaveLength(1);
    expect(ai.of('skillList')[0].prompt).toContain(String(new Date(f.clock.t).getFullYear()));
    const names = ai.of('skillMatch')[0].prompt.split('SKILL LIST\n').at(-1)!;
    expect(names).toContain('Beta');
    expect(names).toContain('Gamma');
    expect(names).not.toContain('Alpha');
    setResume('a new resume');
    svc.ensure(c);
    await until(c, 'done');
    expect(ai.of('skillList')).toHaveLength(2);
    expect(skillSettings(f.handle).edits).toEqual(edits);
  });

  it('an unreadable stored list is made again', async () => {
    on();
    putList(f.handle, { state: 'done', resumeKey: resumeKeyOf({ resumeText: 'I built widgets for years.', linkedinText: null }), listJson: '[{"name":1}]' });
    const a = job();
    svc.ensure(a);
    await until(a, 'done');
    expect(ai.of('skillList')).toHaveLength(1);
  });

  it('a queued job with no resume waits, with no call', async () => {
    on();
    setResume(null);
    const a = job();
    svc.queue(a);
    await flush();
    expect(ai.calls).toHaveLength(0);
    expect(row(a)).toMatchObject({ state: 'queued', attempts: 0 });
  });

  it('resumeKeyOf is null only when both are blank, and tells the two fields apart', () => {
    expect(resumeKeyOf({ resumeText: null, linkedinText: ' ' })).toBeNull();
    const k = resumeKeyOf({ resumeText: 'x', linkedinText: null });
    const l = resumeKeyOf({ resumeText: null, linkedinText: 'x' });
    expect([k, l]).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/), expect.stringMatching(/^[0-9a-f]{64}$/)]);
    expect(k).not.toBe(l);
  });
});

describe('order, restart and stop (I5)', () => {
  it('one call at a time, oldest queued first', async () => {
    on();
    ai.plan = (task) => (task === 'skillList' ? LIST : HOLD);
    paused = true;
    const [a, b] = [job(), job()];
    svc.queue(b);
    f.clock.t += 1000;
    svc.queue(a);
    paused = false;
    svc.queue(a);
    await calls(1);
    await flush();
    expect(ai.of('skillMatch')).toHaveLength(1);
    expect(about(b)(ai.of('skillMatch')[0].prompt)).toBe(true);
  });

  it('at start a running row is queued again without the attempt, and a running list is made again', async () => {
    svc.onModuleDestroy();
    const [a, b] = [job(), job()];
    putList(f.handle, { mode: 'shadow', state: 'running', resumeKey: resumeKeyOf({ resumeText: 'I built widgets for years.', linkedinText: null }) });
    db().insert(skillMatches).values([{ jobId: a, state: 'running', attempts: 2 }, { jobId: b, state: 'queued', attempts: 1 }]).run();
    svc = make();
    svc.onModuleInit();
    await until(b, 'done');
    await until(a, 'done');
    expect(row(a)!.attempts).toBe(2); // 2 - 1 at start, + 1 for this call
    expect(row(b)!.attempts).toBe(2);
    expect(ai.of('skillList')).toHaveLength(1);
  });

  it('at start running rows are queued again without the attempt, mode off too', () => {
    const [a, b] = [job(), job()];
    db().insert(skillMatches).values([{ jobId: a, state: 'running', attempts: 2 }, { jobId: b, state: 'running', attempts: 1 }]).run();
    make().onModuleInit();
    expect([row(a), row(b)]).toMatchObject([{ state: 'queued', attempts: 1 }, { state: 'queued', attempts: 0 }]);
  });

  it('at start a list left running reads as none', () => {
    putList(f.handle, { state: 'running' });
    make().onModuleInit();
    expect(skillSettings(f.handle).state).toBe('none');
  });

  const snapshot = () => [db().select().from(skillMatches).all(), db().select().from(skillList).all()];
  const ENDS = (['skillList', 'skillMatch'] as const).flatMap((task) => [[task, 'reply'], [task, 'error']] as const);

  it.each(ENDS)('a stop during a %s call aborts it, and its later %s writes nothing', async (task, end) => {
    on();
    ai.plan = (t) => (t === task ? HOLD : LIST);
    const [a, b] = [job(), job()];
    svc.queue(a);
    svc.queue(b);
    await calls(1, task);
    const before = snapshot();
    svc.onModuleDestroy();
    const call = ai.of(task)[0];
    expect(call.signal.aborted).toBe(true);
    if (end === 'reply') call.reply(task === 'skillList' ? LIST : REPLY);
    else call.fail(new Error('aborted'));
    await flush();
    svc.queue(b);
    await flush();
    expect(snapshot()).toEqual(before);
    expect(ai.of(task)).toHaveLength(1);
  });

  it.each(ENDS)('a %s %s that lands just before the stop writes nothing', async (task, end) => {
    on();
    ai.plan = (t) => (t === task ? HOLD : LIST);
    svc.queue(job());
    await calls(1, task);
    const before = snapshot();
    if (end === 'reply') ai.of(task)[0].reply(task === 'skillList' ? LIST : REPLY);
    else ai.of(task)[0].fail(new Error('boom'));
    svc.onModuleDestroy();
    await flush();
    expect(snapshot()).toEqual(before);
  });

  it('a stop clears the retry timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    on();
    paused = true;
    svc.ensure(job());
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    svc.onModuleDestroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('switching the mode on starts the queued rows', async () => {
    const a = job();
    svc.queue(a);
    await flush();
    on();
    await until(a, 'done');
  });
});

describe('I1: nothing shown changes', () => {
  it('a done match of 0 in shadow leaves the job list, scores and statuses as with mode off, through an auto-dismiss', async () => {
    const shown = async (mode: 'off' | 'shadow') => {
      svc.onModuleDestroy();
      f.cleanup();
      f = await makeFixture();
      n = 0;
      setResume('I built widgets for years.');
      db().update(profile).set({ autoDismissOn: true, autoDismissBelow: 6 }).run();
      svc = make();
      svc.onModuleInit();
      svc.setMode(mode);
      ai.plan = (task) => (task === 'skillList' ? { skills: [] } : { ...REPLY, items: [{ ...REPLY.items[0], options: [{ ...option('Alpha'), match: 'no' }] }] });
      const [a, b] = [job(), job()];
      for (const [id, score] of [[a, 9], [b, 2]] as const) {
        savePage(f.handle, id, newestRead(id), 'PAGE');
        seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(score, { skills: score, level: score, location: score, pay: score, culture: score }) });
        f.scoreDone(id, score);
      }
      if (mode === 'shadow') {
        await until(a, 'done');
        await until(b, 'done'); // auto-dismissed in the same transaction, and still matched: its page was there
        expect(JSON.parse(row(a)!.replyJson!).items[0].options[0].match).toBe('no');
      }
      await flush();
      return {
        list: f.svc.list().jobs,
        jobs: db().select().from(jobs).all(),
        ratings: db().select().from(ratingEvents).all(),
        events: db().select().from(statusEvents).all(),
      };
    };
    const off = await shown('off');
    expect(off.jobs.map((j) => j.status)).toEqual(['ingested', 'done']);
    const shadow = await shown('shadow');
    const fixed = (o: object) => JSON.parse(JSON.stringify(o, (k, v) => (k === 'now' || k === 'url' || k === 'urlKey' ? undefined : v)));
    expect(fixed(shadow)).toEqual(fixed(off));
  });
});
