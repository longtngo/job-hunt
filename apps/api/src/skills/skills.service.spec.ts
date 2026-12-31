import { type ParseOutput } from '@jh/shared';
import { Logger } from '@nestjs/common';
import { APICallError, LoadAPIKeyError } from 'ai';
import { and, asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeModels } from '../ai/models';
import { putCareer } from '../career/state';
import { jobs, profile, ratingEvents, resumes, runs, skillList, skillMatches, statusEvents } from '../db/schema';
import { makeFixture, scoreOut, seedRun, type Fixture } from '../jobs/test-helpers';
import { handlers } from '../pipeline/handlers';
import type { PipelineService } from '../pipeline/pipeline.service';
import { FakeReader } from '../reader/page-reader';
import { ProfileService } from '../profile/profile.service';
import { SkillsView } from './skills-view';
import { SkillsService } from './skills.service';
import { aboutOf, hashOf, LIST_FAILED, putList, queueMatch, readSettings, resumeKeyOf, savePage, skillSettings, uploadedAbout } from './state';
import { fakes, HOLD, LIST, option, PARSE, REPLY, skill, type Task } from './test-helpers';

const loggedOut = () => new APICallError({ message: 'please log in', url: 'x', requestBodyValues: {}, data: { errorKind: 'rate_limit' } });

let f: Fixture;
let ai: ReturnType<typeof fakes>;
let paused = false;
let svc: SkillsService;
const pipe = {
  state: () => ({ inFlightAi: 0, ...(paused && { aiPaused: { kind: 'ai_quota' as const, message: 'm' } }) }),
  /** The fixture's finished score is the end of its run. */
  onRunEnded: (fn: (id: number) => void) => f.enq.onScoreDone((id) => queueMicrotask(() => fn(id))),
  onAiResumed: () => undefined,
  authEpoch: 0,
  pauseAi: vi.fn(),
};
let profiles: ProfileService;
const make = () => new SkillsService(f.handle, pipe as unknown as PipelineService, ai.models, () => f.clock.t, profiles, f.svc);
beforeEach(async () => {
  f = await makeFixture();
  ai = fakes();
  paused = false;
  setResume('I built widgets for years.');
  profiles = new ProfileService(f.handle, {} as never, f.home);
  putList(f.handle, { mode: 'off' }); // so nothing is read at boot: each test turns it on
  svc = make();
  svc.onModuleInit();
});
afterEach(() => {
  svc.onModuleDestroy();
  vi.restoreAllMocks(); // first: a spy on a fake setTimeout would otherwise put the fake back
  vi.useRealTimers();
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
const on = () => svc.setMode('on');
/** As the quick check's end asks for a match. */
const ensure = (id: number) => {
  const waits = queueMatch(f.handle, id, f.clock.t);
  svc.wake();
  return waits;
};

it('aboutOf gives the approved text while on, uploadedAbout the upload', () => {
  setResume('UPLOADED', 'LINKEDIN');
  putCareer(f.handle, { enabled: true });
  db().insert(resumes).values({ jobId: null, approvedJson: '{}', approvedText: 'GENERAL', approvedPdf: Buffer.from('%PDF-g'), approvedHash: 'x', approvedAt: new Date(5), updatedAt: new Date(5) }).run();
  expect(aboutOf(f.handle)).toEqual({ resumeText: 'GENERAL', linkedinText: 'LINKEDIN' });
  expect(uploadedAbout(f.handle)).toEqual({ resumeText: 'UPLOADED', linkedinText: 'LINKEDIN' });
});

it('an upload while a copy is approved leaves a stopped list stopped (I10)', () => {
  putCareer(f.handle, { enabled: true });
  db().insert(resumes).values({ jobId: null, approvedJson: '{}', approvedText: 'GENERAL', approvedPdf: Buffer.from('%PDF-g'), approvedHash: 'x', approvedAt: new Date(5), updatedAt: new Date(5) }).run();
  putList(f.handle, { heldKey: 'held', heldWhy: 'stopped' });
  profiles.update({ resumeText: 'NEW UPLOAD' });
  expect(readSettings(f.handle).heldKey).toBe('held');
});

describe('mode off (I11)', () => {
  it('queues nothing, saves no page and makes no call; a queued row stays queued', async () => {
    const a = job();
    savePage(f.handle, a, newestRead(a), 'PAGE');
    expect(ensure(a)).toBe(false);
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
    ensure(a);
    await until(a, 'done');
    savePage(f.handle, a, newestRead(a), 'PAGE A');
    savePage(f.handle, b, newestRead(b), 'PAGE B');
    svc.setMode('on');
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
    expect(events.map((e) => e.event)).toEqual(['skill-match-queued', 'skill-list-started', 'skill-list-done', 'skill-match-done', 'skill-owed-decided']);
    expect(events[3]).toMatchObject({ jobId: a, number: 10, limit: null, costUsd: null });
    expect(events[4]).toMatchObject({ jobId: a, by: 'match' });
  });

  it('with no page, or a page of an older read, matches from the stored summary and leaves that page', async () => {
    on();
    const [a, b] = [job(), job()];
    savePage(f.handle, b, newestRead(b), 'OLDPAGE');
    const old = newestRead(b);
    readRun(b, { positionTitle: `Role-${b}` });
    ensure(a);
    ensure(b);
    await until(b, 'done');
    expect(ai.of('skillMatch').map((c) => c.prompt.includes('summary words'))).toEqual([true, true]);
    expect(row(a)).toMatchObject({ source: 'summary' });
    expect(row(b)).toMatchObject({ source: 'summary', pageText: 'OLDPAGE', pageReadId: old });
  });

  it('proves evidence against the LinkedIn text too', async () => {
    on();
    setResume('nothing here', 'I BUILT   widgets');
    const a = job();
    ensure(a);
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

  it('never throws into the hook: the decision is made without the match', () => {
    on();
    db().update(profile).set({ autoDismissOn: true, autoDismissBelow: 6 }).run();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const a = job();
    f.handle.sqlite.exec("CREATE TRIGGER no_match BEFORE INSERT ON skill_matches BEGIN SELECT RAISE(ABORT, 'no match'); END");
    f.scoreDone(a, 3);
    expect(f.svc.job(a).status).toBe('done');
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'skill-match-failed', jobId: a }));
  });

  it('queues once while queued or running, and again only when the read or the resume changed', async () => {
    const a = job();
    on();
    ai.plan = (task) => (task === 'skillList' ? LIST : HOLD);
    expect(ensure(a)).toBe(true);
    expect(ensure(a)).toBe(true); // queued
    await calls(1);
    expect(ensure(a)).toBe(true); // running
    f.scoreDone(a, 8);
    svc.queue(a);
    expect(row(a)).toMatchObject({ state: 'running', attempts: 1 });
    ai.of('skillMatch')[0].reply(REPLY);
    await until(a, 'done');
    await flush();
    expect(ai.of('skillMatch')).toHaveLength(1);
    expect(ensure(a)).toBe(false); // done for this read and resume
    paused = true;
    readRun(a);
    expect(ensure(a)).toBe(true);
    db().update(skillMatches).set({ state: 'done', readRunId: newestRead(a) }).run();
    expect(ensure(a)).toBe(false);
    setResume('a new resume');
    expect(ensure(a)).toBe(true);
    db().update(skillMatches).set({ state: 'failed', attempts: 2, error: 'x' }).run();
    expect(ensure(a)).toBe(true);
    expect(row(a)).toMatchObject({ state: 'queued', attempts: 0, error: null });
    expect(row(a)!.replyJson).toBeTruthy(); // the last good reply stays
  });

  it('needs a resume and a done read', () => {
    on();
    const [a, b] = [job(), job({ read: false })];
    expect(ensure(b)).toBe(false);
    setResume('  ', '\n');
    expect(ensure(a)).toBe(false);
    expect([row(a), row(b)]).toEqual([undefined, undefined]);
  });

  it('does not queue Done jobs without their page text; queue() does', async () => {
    on();
    paused = true;
    const done = [job({ status: 'done' }), job({ status: 'done' }), job({ status: 'done' })];
    savePage(f.handle, done[2], newestRead(done[2]), 'OLD');
    readRun(done[2]); // the page is now an older read's
    expect(done.map((id) => ensure(id))).toEqual([false, false, false]);
    done.forEach((id) => svc.queue(id));
    expect(done.map((id) => row(id)!.state)).toEqual(['queued', 'queued', 'queued']);
    const d = job({ status: 'done' });
    savePage(f.handle, d, newestRead(d), 'FRESH');
    expect(ensure(d)).toBe(true); // just moved to Done, its page still here
    db().update(skillMatches).set({ state: 'done', pageText: null }).where(eq(skillMatches.jobId, d)).run();
    expect(ensure(d)).toBe(false); // the page was used and cleared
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

  it.each(['skillList', 'skillMatch'] as const)('a %s call begun before a sign-in, failing with the old login, holds nothing and is made again at once', async (failing) => {
    on();
    const a = job();
    ai.plan = (task) => (task === failing ? HOLD : task === 'skillList' ? LIST : REPLY);
    ensure(a);
    await calls(1, failing);
    pipe.authEpoch++; // a sign-in while the call is out
    ai.of(failing)[0].fail(new LoadAPIKeyError({ message: 'login expired' }));
    await calls(2, failing);
    expect(svc.held()).toBe(false);
    expect(readSettings(f.handle).error).toBeNull();
    expect(row(a)).toMatchObject({ error: null, ...(failing === 'skillMatch' && { state: 'running', attempts: 1 }) });
    // The call begun since fails for itself.
    ai.of(failing)[1].fail(new LoadAPIKeyError({ message: 'login expired' }));
    await vi.waitFor(() => expect(svc.held()).toBe(true));
    await flush();
    expect(ai.of(failing)).toHaveLength(2);
  });

  it('an account error that is not the login holds, whatever sign-in came meanwhile', async () => {
    on();
    const a = job();
    ai.plan = (task) => (task === 'skillList' ? LIST : HOLD);
    ensure(a);
    await calls(1);
    pipe.authEpoch++;
    ai.of('skillMatch')[0].fail(loggedOut());
    await vi.waitFor(() => expect(svc.held()).toBe(true));
    await flush();
    expect(ai.of('skillMatch')).toHaveLength(1);
    expect(row(a)).toMatchObject({ state: 'queued', attempts: 0 });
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
    ensure(a);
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

  it('a list that fails twice with none stored fails the queued matches; with one stored, matches go on with it', async () => {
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
    expect(row(a)).toMatchObject({ state: 'failed', attempts: 0, error: LIST_FAILED });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: 'skill-list-failed' }));
    broken = false;
    expect(ensure(a)).toBe(true); // a new request, and a trigger
    await until(a, 'done');
    expect(ai.of('skillList')).toHaveLength(3);
    broken = true;
    setResume('another resume');
    const made = ai.of('skillList').length;
    svc.queue(b);
    await until(b, 'done'); // matched with the old list once the new one failed
    expect(ai.of('skillList')).toHaveLength(made + 2);
    expect(skillSettings(f.handle)).toMatchObject({ state: 'failed', list: LIST.skills });
    svc.queue(b); // a request does not try a stored list's failure again
    await flush();
    expect(ai.of('skillList')).toHaveLength(made + 2);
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
    expect([row(a)!.error, row(b)!.error]).toEqual([LIST_FAILED, LIST_FAILED]);
    broken = false;
    profiles.update({ resumeText: 'a new resume' });
    await flush();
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
    ensure(a);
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
    ensure(a);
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
    ensure(a);
    await calls(1);
    savePage(f.handle, a, first + 100, 'NEXTPAGE'); // a running re-read
    ai.of('skillMatch')[0].reply(REPLY);
    await until(a, 'done');
    expect(row(a)).toMatchObject({ readRunId: first, pageText: 'NEXTPAGE', pageReadId: first + 100 });
  });

  it('a failed re-read keeps the last reply', async () => {
    on();
    const a = job();
    ensure(a);
    await until(a, 'done');
    const before = row(a)!;
    seedRun(f, { jobId: a, kind: 'read', state: 'failed', error: 'x' });
    expect(ensure(a)).toBe(false);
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
    ai.of('skillMatch')[1].reply(REPLY);
    await flush();
    // The late reply was not written; the next turn then took the foreign row for one whose end was lost.
    expect(row(a)).toMatchObject({ state: 'failed', error: 'The result could not be saved.', attempts: 7, replyJson: null, pageText: 'PAGE' });
  });
});

describe('the list and the names sent (I7)', () => {
  it('logs why each list call starts, with no text in the line', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const started = () => log.mock.calls.map(([m]) => m as { event: string }).filter((e) => e.event === 'skill-list-started');
    const after = async (k: number) => {
      await calls(k, 'skillList');
      await flush();
      return started().at(-1);
    };
    on();
    expect(await after(1)).toEqual({ event: 'skill-list-started', reason: 'no list', changed: [] });
    setResume('a new resume');
    svc.wake();
    expect(await after(2)).toEqual({ event: 'skill-list-started', reason: 'changed', changed: ['resume'] });
    setResume('a new resume', 'a profile');
    svc.wake();
    expect(await after(3)).toEqual({ event: 'skill-list-started', reason: 'changed', changed: ['linkedin'] });
    svc.readAgain();
    expect(await after(4)).toEqual({ event: 'skill-list-started', reason: 'asked', changed: [] });
    expect(started()).toHaveLength(4);
  });

  it('is dated once for two jobs and again after a new resume; edits are kept and steer the names', async () => {
    on();
    const edits = { alpha: { name: 'Alpha', counts: 'never' }, gamma: { name: 'Gamma', kind: 'tool' } };
    putList(f.handle, { editsJson: JSON.stringify(edits) });
    const [a, b, c] = [job(), job(), job()];
    ensure(a);
    ensure(b);
    await until(b, 'done');
    expect(ai.of('skillList')).toHaveLength(1);
    expect(ai.of('skillList')[0].prompt).toContain(String(new Date(f.clock.t).getFullYear()));
    const names = ai.of('skillMatch')[0].prompt.split('SKILL LIST\n').at(-1)!;
    expect(names).toContain('Beta');
    expect(names).toContain('Gamma');
    // A turned-off name is sent too: the reply can then say which skill shows the match, whatever the post's spelling, and
    // the rules count it as nothing. Left out, the resume's text alone brought it back in full.
    expect(names).toContain('Alpha');
    setResume('a new resume');
    ensure(c);
    await until(c, 'done');
    expect(ai.of('skillList')).toHaveLength(2);
    expect(skillSettings(f.handle).edits).toEqual(edits);
  });

  it('an unreadable stored list is made again', async () => {
    on();
    putList(f.handle, { state: 'done', resumeKey: resumeKeyOf({ resumeText: 'I built widgets for years.', linkedinText: null }), resumeHash: hashOf('I built widgets for years.'), listJson: '[{"name":1}]' });
    const a = job();
    ensure(a);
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

describe('Stop and Undo', () => {
  const NEWER = { skills: [skill('Alpha'), skill('Gamma')] };
  const quiet = () => vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  const s = () => readSettings(f.handle);
  const names = () => s().list?.map((x) => x.name);
  const lists = () => ai.of('skillList').length;
  const view = () => new SkillsView(f.handle, f.svc, svc, pipe as unknown as PipelineService, () => f.clock.t);
  const settle = async (change?: () => void) => {
    change?.();
    svc.wake();
    await flush();
  };
  const newText = async (t: string) => {
    profiles.update({ resumeText: t });
    await flush();
  };
  /** A first list, then what each further list call answers. */
  const listed = async (next: unknown = NEWER) => {
    on();
    await flush();
    ai.plan = (t) => (t === 'skillList' ? next : REPLY);
    f.clock.t += 1000;
  };
  /** Read again, and on to the end. */
  const readOnce = async () => {
    svc.readAgain();
    await flush();
    f.clock.t += 1000;
  };

  it.each(['reply', 'error'] as const)('a stopped read writes nothing and is not tried again, its late %s included (I14)', async (end) => {
    await listed(HOLD);
    await readOnce();
    expect(view().data().list.canStop).toBe(true);
    expect(view().stop().list).toMatchObject({ state: 'done', held: 'stopped', canStop: false, error: null });
    const call = ai.of('skillList')[1];
    expect(call.signal.aborted).toBe(true);
    const stored = s();
    if (end === 'reply') call.reply(NEWER);
    else call.fail(loggedOut());
    await flush();
    expect([s(), lists(), svc.held()]).toEqual([stored, 2, false]);
  });

  it('Read again pressed before the stopped call ends: its reply is not written and the new call is made after it (I14)', async () => {
    await listed(HOLD);
    await readOnce();
    view().stop();
    await readOnce();
    ai.of('skillList')[1].reply(NEWER);
    await flush();
    expect([names(), s().state, lists()]).toEqual([['Alpha', 'Beta'], 'running', 3]);
  });

  it('after Stop these texts are not read by themselves; a new text, a switch going on and Read again each start one (I12)', async () => {
    quiet();
    await listed(HOLD);
    const stopNewText = async (t: string) => {
      await newText(t);
      view().stop();
      ai.of('skillList').at(-1)!.fail(new Error('aborted'));
      await flush();
    };
    await stopNewText('B');
    await settle();
    expect(lists()).toBe(2);
    paused = true; // another text and back again, before any read could start
    await newText('C');
    await newText('B');
    paused = false;
    await settle();
    expect(lists()).toBe(3);

    view().stop();
    ai.of('skillList').at(-1)!.fail(new Error('aborted'));
    await settle(() => view().put({ autoResume: true })); // on already
    expect(lists()).toBe(3);
    await settle(() => view().put({ autoResume: false }));
    await settle(() => view().put({ autoResume: true }));
    expect(lists()).toBe(4);
    view().stop();
    ai.of('skillList').at(-1)!.fail(new Error('aborted'));
    await settle(() => view().put({ autoLinkedin: false }));
    await settle(() => view().put({ autoLinkedin: true }));
    expect(lists()).toBe(5);

    view().stop();
    ai.of('skillList').at(-1)!.fail(new Error('aborted'));
    paused = true; // asked for, and not started
    await readOnce();
    expect(view().data().list.held).toBeNull();
    paused = false;
    await settle();
    expect(lists()).toBe(6);
  });

  it.each<[string, () => void]>([
    ['its texts changed with nothing to say so (a crash before the hook)', () => setResume('B')],
    ['the stored list cannot be read', () => putList(f.handle, { listJson: '{{' })],
  ])('a hold ends when %s', async (_what, change) => {
    await listed(HOLD);
    await readOnce();
    view().stop();
    ai.of('skillList')[1].fail(new Error('aborted'));
    await flush();
    await settle(change);
    expect([lists(), view().data().list.held]).toEqual([3, null]);
  });

  it('Stop needs a stored list and a read asked for or running', async () => {
    await listed(HOLD);
    expect(() => view().stop()).toThrow('There is no read to stop');
    paused = true; // asked for, not running
    await readOnce();
    expect(view().data().list.canStop).toBe(true);
    putList(f.handle, { listJson: null });
    expect(view().data().list.canStop).toBe(false);
    expect(() => view().stop()).toThrow('There is no read to stop');
  });

  it('a queued match starts once the read it waited for is stopped, and the other matches stay', async () => {
    await listed(HOLD);
    const [a, b] = [job(), job()];
    svc.queue(a);
    await until(a, 'done');
    const kept = row(a);
    paused = true;
    await readOnce();
    svc.queue(b);
    await flush(); // both wait, and nothing but a kick looks again for minutes
    paused = false;
    view().stop(); // before the worker made the asked call
    await until(b, 'done');
    expect(row(a)).toEqual(kept);
  });

  it('a finished read says what changed; Undo restores list, hashes and date exactly, once (I13)', async () => {
    await listed();
    const was = s();
    setResume('I built other things.');
    await readOnce();
    expect(view().data().list.change).toEqual({ added: ['Gamma'], gone: ['Beta'], other: 0 });
    quiet();
    ai.plan = () => new Error('boom'); // a failed read after it leaves the list and what Undo holds
    await readOnce();
    expect(view().data().list.state).toBe('failed');
    expect(view().undo().list).toMatchObject({ state: 'done', held: 'undone', change: null, error: null });
    const { list, resumeKey, resumeHash, linkedinHash, madeAt } = s();
    expect({ list, resumeKey, resumeHash, linkedinHash, madeAt }).toEqual({
      list: was.list, resumeKey: was.resumeKey, resumeHash: was.resumeHash, linkedinHash: was.linkedinHash, madeAt: was.madeAt,
    });
    await settle();
    expect(lists()).toBe(4); // the present text is not read again by itself (I12)
    expect(() => view().undo()).toThrow('There is nothing to undo');
  });

  it('a skill your edits keep is not gone, another kind or year counts, and a read that changed nothing leaves nothing to undo', async () => {
    await listed({ skills: [skill('Alpha')] });
    view().put({ edits: [['Beta', { counts: 'always' }]] });
    await readOnce();
    expect(view().data().list.change).toBeNull(); // the one that left is kept
    ai.plan = () => ({ skills: [skill('Alpha', { lastYear: 2001 })] });
    await readOnce();
    expect(view().data().list.change).toEqual({ added: [], gone: [], other: 1 });
    await readOnce();
    expect(view().data().list.change).toBeNull();
    expect(() => view().undo()).toThrow('There is nothing to undo');
  });

  it('a skill you added, or whose kind or year you set, is not told as news', async () => {
    await listed({ skills: [skill('Alpha', { lastYear: 2001 }), skill('Beta', { kind: 'language' }), skill('Gamma'), skill('Delta')] });
    view().put({ edits: [['Alpha', { lastYear: 2020 }], ['Beta', { kind: 'cloud' }], ['Gamma', { kind: 'tool' }]] });
    await readOnce();
    expect(view().data().list.change).toEqual({ added: ['Delta'], gone: [], other: 0 });
  });

  it('with the mode off no read is under way, so Undo is not refused', async () => {
    await listed();
    await readOnce();
    putList(f.handle, { mode: 'off' });
    setResume('I built other things.'); // wanted, were the mode on
    expect(view().data().list.canStop).toBe(false);
    expect(view().undo().list.held).toBe('undone');
  });

  it.each(['stop', 'undo'] as const)('after %s an account error that still holds the calls is no longer shown', async (press) => {
    quiet();
    await listed();
    await readOnce();
    ai.plan = () => loggedOut();
    if (press === 'stop') await readOnce(); // asked for again, held back
    else {
      await newText('B'); // read by itself, and failed
      view().put({ autoResume: false }); // so nothing is wanted, and nothing has looked at the error since
    }
    expect(view().data().list.error).toEqual(expect.any(String));
    expect(view()[press]().list.error).toBeNull();
    expect(svc.held()).toBe(true);
  });

  it('a change of kind alone can be undone', async () => {
    await listed({ skills: [skill('Alpha', { kind: 'language' }), skill('Beta')] });
    await readOnce();
    expect(view().data().list.change).toEqual({ added: [], gone: [], other: 1 });
  });

  it('Undo is refused while a read is under way', async () => {
    await listed();
    await readOnce();
    ai.plan = () => HOLD;
    await readOnce();
    expect(() => view().undo()).toThrow('The list is being read: stop that first');
    expect(names()).toEqual(['Alpha', 'Gamma']);
  });

  it('after Undo a match made with the undone list is stale, an older one is current again (I18)', async () => {
    await listed();
    const [a, b] = [job(), job()];
    svc.queue(a);
    await until(a, 'done');
    f.clock.t += 1000;
    await readOnce();
    svc.queue(b);
    await until(b, 'done');
    view().undo();
    expect([view().job(a).stale, view().job(b).stale]).toEqual([false, true]);
  });

  it('a match running while Undo is pressed is made again with the list put back (I18)', async () => {
    await listed();
    await readOnce();
    ai.plan = () => HOLD;
    const a = job();
    svc.queue(a);
    await calls(1);
    view().undo();
    ai.of('skillMatch')[0].reply(REPLY);
    await calls(2);
    expect(row(a)).toMatchObject({ state: 'running', replyJson: null });
    expect(ai.of('skillMatch')[1].prompt).toContain('Beta');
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
    putList(f.handle, { mode: 'on', state: 'running', resumeKey: resumeKeyOf({ resumeText: 'I built widgets for years.', linkedinText: null }) });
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
    ensure(job());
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

describe('what the match changes', () => {
  it('the listed numbers and the decision, which is made once', async () => {
    db().update(profile).set({ autoDismissOn: true, autoDismissBelow: 6 }).run();
    ai.plan = (task) => (task === 'skillList' ? { skills: [] } : { ...REPLY, items: [{ ...REPLY.items[0], options: [{ ...option('Alpha'), match: 'no' }] }] });
    const scored = (score: number) => {
      const id = job();
      savePage(f.handle, id, newestRead(id), 'PAGE');
      seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(score, { skills: score, level: score, location: score, pay: score, culture: score }) });
      f.scoreDone(id, score);
      return id;
    };
    const seen = (ids: number[]) => ids.map((id) => {
      const events = db().select().from(statusEvents).where(eq(statusEvents.jobId, id)).all();
      return [f.svc.detail(id).score, f.svc.job(id).status, ...events.map((e) => e.dismissScore)];
    });
    expect(seen([scored(9), scored(2)])).toEqual([[9, 'ingested'], [2, 'done', 2]]); // mode off: the AI's number, at once
    on();
    const [a, b] = [scored(9), scored(2)];
    expect([f.svc.job(a).status, f.svc.job(b).status]).toEqual(['ingested', 'ingested']);
    await until(b, 'done');
    await flush();
    expect(seen([a, b])).toEqual([[1.8, 'done', 1.8], [0.4, 'done', 0.4]]); // 0.8*0 + 0.2 of the rest
  });
});

describe('working (health busy)', () => {
  const queued = (id: number) => db().insert(skillMatches).values({ jobId: id, state: 'queued' }).run();

  it('is true for a queued match that can start and for a running call, false once done', async () => {
    on();
    await flush();
    expect(svc.working()).toBe(false);
    ai.plan = (task) => (task === 'skillList' ? LIST : HOLD);
    const a = job();
    queued(a);
    expect(svc.working()).toBe(true); // queued, not started
    svc.wake();
    await calls(1);
    paused = true; // a call in flight still runs
    expect(svc.working()).toBe(true);
    paused = false;
    ai.of('skillMatch')[0].reply(REPLY);
    await until(a, 'done');
    await flush();
    expect(svc.working()).toBe(false);
  });

  it.each<[string, () => void]>([
    ['the mode is off', () => putList(f.handle, { mode: 'off' })],
    ['there is no resume', () => setResume(null)],
    ['the AI is paused', () => (paused = true)],
  ])('is false for a queued match while %s', (_n, stop) => {
    putList(f.handle, { mode: 'on' });
    queued(job());
    expect(svc.working()).toBe(true);
    stop();
    expect(svc.working()).toBe(false);
  });

  it('is false for a queued match held after an account error', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    ai.plan = (task) => (task === 'skillList' ? LIST : loggedOut());
    on();
    const a = job();
    svc.queue(a);
    await vi.waitFor(() => expect(row(a)?.error).toBeTruthy());
    await flush();
    expect(row(a)!.state).toBe('queued');
    expect(svc.working()).toBe(false);
  });
});

describe('the list and its sources', () => {
  const quiet = () => vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  const s = () => readSettings(f.handle);
  const listDone = async () => {
    await flush();
    expect(s().state).toBe('done');
  };
  const made = () => ai.of('skillList').length;
  /** As the profile page saves it: the write and the listener, no other trigger. */
  const save = async (p: { resumeText?: string; linkedinText?: string | null }) => {
    profiles.update(p);
    await flush();
  };
  /** Fails the list; gives in after 8 calls, so a worker that retried for ever fails a count instead of hanging the run. */
  const failing = () => {
    let k = 0;
    ai.plan = (task) => (task !== 'skillList' ? REPLY : ++k > 8 ? LIST : new Error('list boom'));
  };
  const working = () => (ai.plan = (task) => (task === 'skillList' ? LIST : REPLY));
  const holding = () => (ai.plan = (task) => (task === 'skillList' ? HOLD : REPLY));
  const last = () => ai.of('skillList').at(-1)!;
  const FIRST = 'I built widgets for years.';

  it('records what it was made from and when', async () => {
    on();
    await listDone();
    expect(s()).toMatchObject({ resumeHash: hashOf(FIRST), linkedinHash: null, triedKey: resumeKeyOf({ resumeText: FIRST, linkedinText: null }), madeAt: new Date(f.clock.t), error: null });
  });

  it('auto off: a changed text makes no call, the old list is matched with, and the match is current', async () => {
    on();
    await listDone();
    putList(f.handle, { autoResume: false });
    const a = job();
    await save({ resumeText: 'changed' });
    expect(ensure(a)).toBe(true);
    await until(a, 'done');
    expect(made()).toBe(1);
    expect(s()).toMatchObject({ resumeHash: hashOf(FIRST), list: LIST.skills });
    expect(row(a)!.resumeKey).toBe(s().resumeKey);
    expect(ensure(a)).toBe(false); // current for the stored list
  });

  it('auto off: a change during a match starts no call and the match is kept', async () => {
    on();
    await listDone();
    putList(f.handle, { autoResume: false });
    ai.plan = () => HOLD;
    const a = job();
    ensure(a);
    await calls(1);
    await save({ resumeText: 'changed' });
    ai.of('skillMatch')[0].reply(REPLY);
    await until(a, 'done');
    await flush();
    expect([made(), ai.of('skillMatch').length]).toEqual([1, 1]);
  });

  it('auto on: a changed text is read at once, with no other trigger; an older one put back is read again', async () => {
    on();
    await listDone();
    await save({ resumeText: 'B' });
    expect(made()).toBe(2);
    expect(s().resumeHash).toBe(hashOf('B'));
    await save({ resumeText: FIRST });
    expect(made()).toBe(3);
    expect(s().resumeHash).toBe(hashOf(FIRST));
    await save({ resumeText: FIRST }); // the same text
    expect(made()).toBe(3);
  });

  it('each source has its own switch; a first LinkedIn text reads with the switch off', async () => {
    on();
    await listDone();
    putList(f.handle, { autoLinkedin: false });
    await save({ linkedinText: 'mine' });
    expect(made()).toBe(2);
    expect(s().linkedinHash).toBe(hashOf('mine'));
    await save({ linkedinText: 'mine, changed' });
    expect(made()).toBe(2);
    await save({ resumeText: 'B' }); // the resume's switch is on; the list is made from both texts as they are
    expect(made()).toBe(3);
    putList(f.handle, { autoResume: false, autoLinkedin: true });
    await save({ resumeText: 'C' });
    expect(made()).toBe(3);
    await save({ linkedinText: 'mine again' });
    expect(made()).toBe(4);
  });

  it('a removed text is a change like any other; with no text left nothing is read or matched', async () => {
    on();
    await save({ linkedinText: 'mine' });
    await listDone();
    let n0 = made();
    await save({ linkedinText: null });
    expect(made()).toBe(n0 + 1);
    expect(s().linkedinHash).toBeNull();
    putList(f.handle, { autoResume: false });
    n0 = made();
    await save({ linkedinText: 'mine' });
    await save({ resumeText: '' });
    expect(made()).toBe(n0 + 1); // the first LinkedIn text; removing the resume with its switch off reads nothing
    await save({ linkedinText: null });
    const a = job();
    svc.queue(a);
    await flush();
    expect([made(), ai.of('skillMatch').length, row(a)!.state]).toEqual([n0 + 1, 0, 'queued']);
  });

  it('text changed during a call that succeeds: the hashes are of the text sent, and with auto on a second call follows', async () => {
    on();
    await listDone();
    holding();
    await save({ resumeText: 'B' });
    await save({ resumeText: 'C' });
    last().reply(LIST);
    await flush();
    expect(s()).toMatchObject({ resumeHash: hashOf('B'), state: 'running' }); // already reading C
    expect(last().prompt).toContain('C');
    last().reply(LIST);
    await flush();
    expect(s()).toMatchObject({ resumeHash: hashOf('C'), state: 'done' });
    expect(made()).toBe(3);
  });

  it('text changed during a call with auto off since: the hashes are of the text sent and no call follows', async () => {
    on();
    await listDone();
    holding();
    svc.readAgain();
    await flush();
    putList(f.handle, { autoResume: false });
    await save({ resumeText: 'C' });
    last().reply(LIST);
    await flush();
    expect(s()).toMatchObject({ resumeHash: hashOf(FIRST), resumeKey: resumeKeyOf({ resumeText: FIRST, linkedinText: null }), state: 'done' });
    expect(made()).toBe(2);
  });

  it('text changed during a call that fails: the new text is read', async () => {
    quiet();
    on();
    await listDone();
    holding();
    await save({ resumeText: 'B' });
    await save({ resumeText: 'C' });
    working();
    last().fail(new Error('boom'));
    await flush();
    expect(s()).toMatchObject({ resumeHash: hashOf('C'), state: 'done', error: null });
    expect(made()).toBe(3);
  });

  it.each(['succeeds', 'fails'])('Read again during a call that %s is not lost', async (how) => {
    quiet();
    on();
    await listDone();
    holding();
    svc.readAgain();
    await flush();
    if (how === 'fails') {
      last().fail(new Error('boom'));
      await flush(); // the second try
    }
    svc.readAgain();
    await flush();
    const n0 = made();
    if (how === 'fails') last().fail(new Error('boom'));
    else last().reply(LIST);
    await flush();
    expect(made()).toBe(n0 + 1);
    expect(s().state).toBe('running');
    last().reply(LIST);
    await flush();
    expect(s().state).toBe('done');
  });

  it('a kick while a match runs does not queue it again', async () => {
    on();
    await listDone();
    ai.plan = () => HOLD;
    const a = job();
    ensure(a);
    await calls(1);
    svc.wake();
    await flush();
    expect(row(a)).toMatchObject({ state: 'running', attempts: 1 });
    expect(ai.of('skillMatch')).toHaveLength(1);
  });

  it('Read again with a match running: the match is made again with the new list', async () => {
    on();
    await listDone();
    ai.plan = (task) => (task === 'skillList' ? LIST : HOLD);
    const a = job();
    ensure(a);
    await calls(1);
    svc.readAgain();
    await flush();
    ai.of('skillMatch')[0].reply(REPLY);
    await calls(2);
    expect(made()).toBe(2);
  });

  it('Read again tries at once after an account error', async () => {
    quiet();
    ai.plan = () => loggedOut();
    on();
    await flush();
    working();
    svc.readAgain();
    await listDone();
    expect(made()).toBe(2);
  });

  it('failure with a stored list: matches go on with it, a new score does not try the list again, Read again does', async () => {
    quiet();
    on();
    await listDone();
    failing();
    await save({ resumeText: 'B' });
    expect(s()).toMatchObject({ state: 'failed', resumeHash: hashOf(FIRST), list: LIST.skills });
    expect(made()).toBe(3);
    const a = job();
    ensure(a);
    await until(a, 'done');
    f.scoreDone(a, 8);
    svc.queue(job());
    await flush();
    expect(made()).toBe(3);
    expect(s().error).toContain('list boom');
    working();
    svc.readAgain();
    await listDone();
    expect(s().resumeHash).toBe(hashOf('B'));
  });

  it('failure with none stored: every queued match fails, a new score tries again, then a good list queues them again with the error kept', async () => {
    quiet();
    failing();
    paused = true;
    on();
    const [a, b, c, done, other] = [job(), job(), job(), job(), job()];
    db().insert(skillMatches).values([{ jobId: done, state: 'done' }, { jobId: other, state: 'failed', error: 'boom' }]).run();
    svc.queue(a);
    svc.queue(b);
    paused = false;
    svc.wake();
    await flush();
    expect([row(a), row(b)]).toMatchObject([{ state: 'failed', error: LIST_FAILED, owed: 0 }, { state: 'failed', error: LIST_FAILED, owed: 0 }]);
    expect([row(done), row(other)]).toMatchObject([{ state: 'done', error: null }, { state: 'failed', error: 'boom' }]);
    expect(made()).toBe(2);
    holding();
    expect(ensure(c)).toBe(true); // a new score
    await flush();
    expect(made()).toBe(3);
    ai.plan = (task) => (task === 'skillList' ? LIST : HOLD);
    last().reply(LIST);
    await flush();
    expect([row(a), row(b)]).toMatchObject([{ state: 'running', attempts: 1, error: LIST_FAILED, owed: 0 }, { state: 'queued', attempts: 0, error: LIST_FAILED, owed: 0 }]);
    working();
    ai.of('skillMatch')[0].reply(REPLY);
    await until(c, 'done');
    expect([row(a), row(b), row(c)]).toMatchObject([{ state: 'done', error: null }, { state: 'done', error: null }, { state: 'done' }]);
    expect(row(other)).toMatchObject({ state: 'failed', error: 'boom' }); // only the rows the list failed are queued again
  });

  it('failure with none stored while another text waits: the matches wait for its list', async () => {
    quiet();
    holding();
    on();
    const [a, b] = [job(), job()];
    svc.queue(a);
    svc.queue(b);
    await flush();
    last().fail(new Error('boom'));
    await flush();
    setResume('B'); // changed while the second try runs
    last().fail(new Error('boom'));
    await flush();
    expect([row(a), row(b)]).toMatchObject([{ state: 'queued', error: null }, { state: 'queued', error: null }]);
    expect(last().prompt).toContain('B');
    working();
    last().reply(LIST);
    await until(b, 'done');
  });

  it('a settle write of the list that fails is tried again, a stored list or not', async () => {
    quiet();
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    on();
    await listDone();
    svc.retryMs = 10;
    f.handle.sqlite.exec("CREATE TRIGGER no_end BEFORE UPDATE ON skill_list WHEN NEW.state IN ('done', 'failed') BEGIN SELECT RAISE(ABORT, 'no end'); END");
    svc.readAgain();
    await flush();
    expect(s().state).toBe('running');
    f.handle.sqlite.exec('DROP TRIGGER no_end');
    await vi.waitFor(() => expect(s().state).toBe('done'));
  });

  it('a match that fails for good is stamped with that time; between two tries no error is written', async () => {
    quiet();
    on();
    await listDone();
    ai.plan = () => HOLD;
    const a = job();
    const queued = f.clock.t;
    svc.queue(a);
    await calls(1);
    f.clock.t += 1000;
    ai.of('skillMatch')[0].fail(new Error('boom'));
    await calls(2);
    expect(row(a)).toMatchObject({ error: null, queuedAt: new Date(queued) });
    f.clock.t += 1000;
    ai.of('skillMatch')[1].fail(new Error('boom'));
    await until(a, 'failed');
    expect(row(a)!.queuedAt).toEqual(new Date(queued + 2000));
  });

  it('a row that could never be saved is stamped when it fails', async () => {
    quiet();
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    on();
    await listDone();
    paused = true;
    const [a, b] = [job(), job()];
    db().insert(skillMatches).values([{ jobId: a, state: 'running', attempts: 2, queuedAt: new Date(1) }, { jobId: b, state: 'running', attempts: 1, queuedAt: new Date(1) }]).run();
    f.clock.t += 5000;
    svc.wake();
    await flush();
    expect([row(a), row(b)]).toMatchObject([{ state: 'failed', queuedAt: new Date(f.clock.t) }, { state: 'queued', queuedAt: new Date(1) }]);
  });

  it('a queued error survives a match requeued for a re-read', async () => {
    on();
    await listDone();
    ai.plan = () => HOLD;
    const a = job();
    db().insert(skillMatches).values({ jobId: a, state: 'queued', error: LIST_FAILED }).run();
    svc.wake();
    await calls(1);
    readRun(a);
    ai.of('skillMatch')[0].reply(REPLY);
    await calls(2);
    expect(row(a)!.error).toBe(LIST_FAILED);
  });

  it.each<[string, Partial<typeof skillList.$inferInsert>, boolean]>([
    ['a done list made from the texts as they are', { state: 'done' }, true],
    ['a list made from other texts', { state: 'done', resumeKey: 'other' }, false],
    ['a failed list', { state: 'failed' }, false],
    ['one with a hash already', { state: 'done', linkedinHash: 'kept' }, false],
  ])('boot fills the hashes of %s: %#', (_n, o, fills) => {
    putList(f.handle, { mode: 'off', resumeKey: resumeKeyOf({ resumeText: FIRST, linkedinText: null }), listJson: JSON.stringify(LIST.skills), ...o });
    make().onModuleInit();
    expect([s().resumeHash, s().linkedinHash]).toEqual(fills ? [hashOf(FIRST), null] : [null, o.linkedinHash ?? null]);
  });

  it('never writes over unreadable edits', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    putList(f.handle, { editsJson: '{{' });
    svc.readAgain();
    await save({ resumeText: 'B' });
    expect(made()).toBe(0);
    expect(db().select().from(skillList).get()!.editsJson).toBe('{{');
  });
});

describe('a list call that is interrupted or has failed', () => {
  const quiet = () => vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  const s = () => readSettings(f.handle);
  const A = 'I built widgets for years.';
  const made = () => ai.of('skillList').length;
  const last = () => ai.of('skillList').at(-1)!;
  const holding = () => (ai.plan = (task) => (task === 'skillList' ? HOLD : REPLY));
  const working = () => (ai.plan = (task) => (task === 'skillList' ? LIST : REPLY));
  const save = async (resumeText: string) => {
    profiles.update({ resumeText });
    await flush();
  };
  const fail = async (e: Error = new Error('boom')) => {
    last().fail(e);
    await flush();
  };
  const pastHold = async () => {
    f.clock.t += svc.retryMs;
    svc.wake();
    await flush();
  };
  const restart = async () => {
    svc.onModuleDestroy();
    working();
    svc = make();
    svc.onModuleInit();
    await flush();
  };
  const listA = async () => {
    quiet();
    on();
    await flush();
    expect(s().state).toBe('done');
  };
  /** A first call that is held, with two jobs queued and none stored. */
  const firstCall = async () => {
    quiet();
    holding();
    on();
    const jobs = [job(), job()];
    jobs.forEach((id) => svc.queue(id));
    await flush();
    return jobs;
  };
  const failedRows = [{ state: 'failed', error: LIST_FAILED }, { state: 'failed', error: LIST_FAILED }];

  it('queued jobs fail when the failed text is put back after it was removed', async () => {
    const [a, b] = await firstCall();
    await fail();
    await save('');
    await fail();
    expect([row(a)!.state, row(b)!.state]).toEqual(['queued', 'queued']);
    await save(A);
    expect([row(a), row(b)]).toMatchObject(failedRows);
    expect(made()).toBe(2);
  });

  it('queued jobs fail when the failed text is put back after another one waited out a pause', async () => {
    const [a, b] = await firstCall();
    await fail();
    setResume('C');
    paused = true;
    await fail();
    expect([row(a)!.state, row(b)!.state]).toEqual(['queued', 'queued']);
    setResume(A);
    svc.wake();
    await flush();
    expect([row(a), row(b)]).toMatchObject(failedRows); // even while paused
  });

  it('queued jobs fail at a restart when the list has failed for the present text', async () => {
    svc.onModuleDestroy();
    const [a, b] = [job(), job()];
    putList(f.handle, { mode: 'on', state: 'failed', triedKey: resumeKeyOf({ resumeText: A, linkedinText: null }) });
    db().insert(skillMatches).values([{ jobId: a, state: 'queued' }, { jobId: b, state: 'running', attempts: 1 }]).run();
    await restart();
    expect([row(a), row(b)]).toMatchObject(failedRows);
    expect(made()).toBe(0);
  });

  it('an account error on a new text, then auto off: no further call', async () => {
    await listA();
    holding();
    await save('B');
    await fail(loggedOut());
    expect(s()).toMatchObject({ state: 'done', resumeHash: hashOf(A) });
    putList(f.handle, { autoResume: false });
    working();
    await pastHold();
    expect(made()).toBe(2);
  });

  it('the error of an automatic call goes once auto is off, and stays while the call is still to be made', async () => {
    await listA();
    holding();
    await save('B');
    await fail(loggedOut());
    svc.wake();
    await flush();
    expect(s()).toMatchObject({ state: 'done', error: expect.stringMatching(/./) });
    putList(f.handle, { autoResume: false });
    await pastHold();
    expect(s()).toMatchObject({ state: 'done', error: null });
    expect(made()).toBe(2);
  });

  it('Read again pressed during an automatic call that hits an account error, then auto off: still read', async () => {
    await listA();
    holding();
    await save('B');
    svc.readAgain();
    await fail(loggedOut());
    putList(f.handle, { autoResume: false });
    expect(s().state).toBe('none');
    working();
    await pastHold();
    expect(made()).toBe(3);
    expect(s()).toMatchObject({ state: 'done', resumeHash: hashOf('B') });
  });

  it('an account error on a new text, the old one put back, then auto off: no further call', async () => {
    await listA();
    holding();
    await save('B');
    await fail(loggedOut());
    working();
    await save(A);
    putList(f.handle, { autoResume: false });
    await pastHold();
    expect(made()).toBe(2);
  });

  it('the old text put back before the first try fails: no further call', async () => {
    await listA();
    holding();
    await save('B');
    await save(A);
    working();
    await fail();
    expect(made()).toBe(2);
    expect(s()).toMatchObject({ state: 'done', resumeHash: hashOf(A) });
  });

  it('the old text put back with auto off, then a restart: no further call', async () => {
    await listA();
    holding();
    await save('B');
    await save(A);
    putList(f.handle, { autoResume: false });
    await restart();
    expect(made()).toBe(2);
    expect(s().state).toBe('done');
  });

  it('an interrupted Read again on the same text is made after the hold', async () => {
    await listA();
    holding();
    svc.readAgain();
    await flush();
    await fail(loggedOut());
    expect(s().state).toBe('none');
    working();
    await pastHold();
    expect(made()).toBe(3);
    expect(s().state).toBe('done');
  });

  it('an interrupted Read again on the same text is made after a restart', async () => {
    await listA();
    holding();
    svc.readAgain();
    await flush();
    await restart();
    expect(made()).toBe(3);
  });

  it('a second try given up for a pause keeps a Read again, and drops a call auto no longer wants', async () => {
    await listA();
    holding();
    svc.readAgain();
    await flush();
    paused = true;
    await fail();
    expect(s().state).toBe('none');
    paused = false;
    working();
    svc.wake();
    await flush();
    expect(made()).toBe(3);
    holding();
    await save('B');
    paused = true;
    await fail();
    expect(s().state).toBe('done');
  });

  it('after an account error an interrupted call with no list stored is still to be made', async () => {
    quiet();
    holding();
    on();
    await flush();
    await fail(loggedOut());
    expect(s().state).toBe('none');
  });

  it('a call for a new text with no list stored, after one failed, is still to be made after an account error', async () => {
    quiet();
    ai.plan = (task) => (task === 'skillList' ? new Error('boom') : REPLY);
    on();
    await flush();
    expect(s().state).toBe('failed');
    holding();
    await save('B');
    await fail(loggedOut());
    expect(s().state).toBe('none');
  });

  it('a second try given up because the text changed keeps a Read again, auto off too', async () => {
    await listA();
    holding();
    svc.readAgain();
    await flush();
    putList(f.handle, { autoResume: false });
    await save('C');
    await fail();
    expect(made()).toBe(3);
    expect(last().prompt).toContain('C');
  });

  it.each(['done', 'failed'] as const)('a restart leaves a %s list as it is', (state) => {
    putList(f.handle, { mode: 'off', state });
    make().onModuleInit();
    expect(s().state).toBe(state);
  });

  it('a restart during a call for a changed text leaves the choice to the hashes', async () => {
    await listA();
    holding();
    await save('B');
    putList(f.handle, { autoResume: false });
    await restart();
    expect(made()).toBe(2);
  });
});

describe('a match made for the stored list', () => {
  const matched = async () => {
    on();
    await flush();
    const a = job();
    ensure(a);
    await until(a, 'done');
    return a;
  };

  it('is matched again after Read again on the same text', async () => {
    const a = await matched();
    expect(ensure(a)).toBe(false);
    f.clock.t += 1000;
    svc.readAgain();
    await flush();
    expect(ensure(a)).toBe(true);
  });

  it('is matched again after the list was replaced for another text, with no time passed', async () => {
    const a = await matched();
    profiles.update({ resumeText: 'B' });
    await flush();
    expect(ai.of('skillList')).toHaveLength(2);
    expect(ensure(a)).toBe(true);
  });
});
