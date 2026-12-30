import { belowLine, type RunKind, type SkillMatchCall } from '@jh/shared';
import { Logger } from '@nestjs/common';
import { APICallError } from 'ai';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { openDb, type DbHandle } from '../db/db';
import { jobs, profile, ratingEvents, runs, skillMatches, statusEvents } from '../db/schema';
import { JobsService } from '../jobs/jobs.service';
import { defaultClassify, scoreOut } from '../jobs/test-helpers';
import { PipelineService, type Handler } from '../pipeline/pipeline.service';
import { ProfileService } from '../profile/profile.service';
import { LinkedinLane } from '../reader/linkedin-lane';
import { SkillsService } from './skills.service';
import { hashOf, LIST_FAILED, putList, readSettings, resumeKeyOf, savePage } from './state';
import { fakes, HOLD, LIST, option, PARSE, REPLY } from './test-helpers';

// The real pipeline, jobs service and skills worker on one database; only the AI and the page reader are fake.
const RESUME = 'I built widgets for years.';
const NO: SkillMatchCall = { ...REPLY, items: [{ ...REPLY.items[0], options: [{ ...option('Zeta'), match: 'no' }] }] };
/** By the AI `v`; with a match that says 10 `0.8*10 + 0.2*v`, with NO `0.2*v`. */
const scored = (v: number) => scoreOut(v, { skills: v, level: v, location: v, pay: v, bonus_equity: v, culture: v });
const gone = () => Object.assign(new Error('gone'), { kind: 'removed' });
const quota = () => new APICallError({ message: 'out of quota', url: 'x', requestBodyValues: {}, data: { errorKind: 'rate_limit' } });

let home: string;
let handle: DbHandle;
let ai: ReturnType<typeof fakes>;
let pipe: PipelineService;
let svc: JobsService;
let skills: SkillsService;
let profiles: ProfileService;
let decide: MockInstance<JobsService['decide']>;
let decided: number[];
/** What a step answers instead of its default; an Error fails it. */
let step: (jobId: number, kind: RunKind) => unknown;
/** Steps that wait for `release`, as `${jobId}:${kind}`. */
let holds: Map<string, () => void>;

const db = () => handle.db;
const DEFAULTS: Record<RunKind, unknown> = {
  read: PARSE, match: { looks: [], checked: [] }, screen: { obviousMisfit: false, reason: '' }, research: { facts: [] }, score: scored(4), round: { people: [] }, posts: { posts: [], candidates: [], failedJudges: 0, costUsd: null },
};
function boot() {
  const handler: Handler = async (run) => {
    const key = `${run.jobId}:${run.kind}`;
    if (holds.has(key)) await new Promise<void>((resolve) => holds.set(key, resolve));
    const o = step(run.jobId, run.kind as RunKind);
    if (o instanceof Error) throw o;
    if (o !== undefined) return { output: o, model: 'm' };
    return { output: run.kind === 'read' ? { ...PARSE, companyName: `Co${run.jobId}`, positionTitle: `Role-${run.jobId}` } : DEFAULTS[run.kind as RunKind], model: 'm' };
  };
  pipe = new PipelineService(handle, { read: handler, match: handler, screen: handler, research: handler, score: handler, round: handler, posts: handler }, defaultClassify, new LinkedinLane(() => 0));
  svc = new JobsService(handle, pipe, () => Date.now());
  svc.onModuleInit();
  const real = svc.decide.bind(svc);
  decide = vi.spyOn(svc, 'decide').mockImplementation((id) => {
    const eff = real(id);
    decided.push(id);
    return eff;
  });
  profiles = new ProfileService(handle, {} as never, home);
  skills = new SkillsService(handle, pipe, ai.models, () => Date.now(), profiles, svc);
  skills.onModuleInit();
}
function halt() {
  pipe.stop();
  skills.onModuleDestroy();
}
const flush = async () => {
  for (let i = 0; i < 40; i++) await new Promise(setImmediate);
};
const restart = async () => {
  halt();
  boot();
  pipe.start();
  await flush();
};

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-owed-'));
  handle = await openDb(home);
  ai = fakes();
  decided = [];
  holds = new Map();
  step = () => undefined;
  db().update(profile).set({ resumeText: RESUME, autoDismissOn: true, autoDismissBelow: 6 }).run();
  putList(handle, { mode: 'on', state: 'done', listJson: JSON.stringify(LIST.skills), resumeKey: resumeKeyOf({ resumeText: RESUME, linkedinText: null }), resumeHash: hashOf(RESUME), madeAt: new Date(1) });
  boot();
  pipe.start();
});
afterEach(() => {
  halt();
  handle.close();
  rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

let n = 0;
const add = (k: number) => svc.create(Array.from({ length: k }, () => `https://z${++n}.com/job/${n}`), false).created.map((c) => c.id);
const row = (id: number) => db().select().from(skillMatches).where(eq(skillMatches.jobId, id)).get()!;
const setRow = (id: number, set: Partial<typeof skillMatches.$inferInsert>) => db().update(skillMatches).set(set).where(eq(skillMatches.jobId, id)).run();
const status = (id: number) => svc.job(id).status;
const listed = (id: number) => svc.list().jobs.find((j) => j.id === id)!;
const decisions = (id: number) => decided.filter((d) => d === id).length;
/** The numbers the filter moved the job to Done with. */
const filtered = (id: number) => db().select().from(statusEvents).where(eq(statusEvents.jobId, id)).orderBy(asc(statusEvents.id)).all().filter((e) => e.dismissScore !== null).map((e) => e.dismissScore);
const live = (id: number) => db().select().from(runs).where(and(eq(runs.jobId, id), inArray(runs.state, ['queued', 'running']))).all().map((r) => `${r.kind}:${r.state}`);
const matchCalls = (id?: number) => ai.of('skillMatch').filter((c) => id === undefined || c.prompt.includes(`Role-${id}`));
const release = async (id: number, kind: RunKind) => {
  const go = holds.get(`${id}:${kind}`)!;
  holds.delete(`${id}:${kind}`);
  go();
  await flush();
};
const hold = (id: number, kind: RunKind) => holds.set(`${id}:${kind}`, () => undefined);
/** Answers the call in flight. */
const reply = async (o: unknown = NO) => {
  ai.of('skillMatch').at(-1)!.reply(o);
  await flush();
};
const fail = async () => {
  ai.of('skillMatch').at(-1)!.fail(new Error('boom'));
  await flush();
};
/** Jobs whose score is in and whose match is not: the first one's call is in flight. */
const owedJobs = async (k: number) => {
  ai.plan = () => HOLD;
  const ids = add(k);
  await flush();
  expect(ids.map((id) => [row(id).owed, status(id), decisions(id)])).toEqual(ids.map(() => [1, 'ingested', 0]));
  return ids;
};
const quiet = (level: 'warn' | 'error' = 'warn') => vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);

describe('the order of score and match', () => {
  it('match first: decided at the score, with the match', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const ids = add(3);
    for (const id of ids) hold(id, 'score');
    await flush();
    expect(ids.map((id) => [row(id).state, row(id).owed, decisions(id)])).toEqual(ids.map(() => ['done', 0, 0]));
    for (const id of ids) await release(id, 'score');
    expect(ids.map((id) => [decisions(id), row(id).owed, status(id), listed(id).score])).toEqual(ids.map(() => [1, 0, 'ingested', 8.8])); // the AI alone: 4
    expect(matchCalls()).toHaveLength(3);
    expect(log.mock.calls.filter(([m]) => (m as { event?: string }).event === 'skill-owed-decided')).toEqual([]); // at the score itself
  });

  it('score first: no number and no decision until the match is in, then one', async () => {
    step = (_id, kind) => (kind === 'score' ? scored(9) : undefined);
    const [a, b] = await owedJobs(2);
    expect(listed(a)).toMatchObject({ matching: true, score: null, owed: true });
    await reply();
    expect([decisions(a), filtered(a), row(a).owed]).toEqual([1, [1.8], 0]);
    expect([decisions(b), status(b), row(b).owed]).toEqual([0, 'ingested', 1]);
    await reply(REPLY);
    expect([decisions(b), filtered(b), listed(b).score]).toEqual([1, [], 9.8]);
    expect(listed(b)).not.toHaveProperty('owed');
  });

  it('rescored while its match runs: one decision, on the new score', async () => {
    const [a, b] = await owedJobs(2);
    step = (_id, kind) => (kind === 'score' ? scored(8) : undefined);
    pipe.enqueue(a, 'score');
    await flush();
    expect([decisions(a), row(a)]).toMatchObject([0, { state: 'running', owed: 1, attempts: 1 }]);
    await reply();
    expect([decisions(a), filtered(a)]).toEqual([1, [1.6]]);
    expect(matchCalls(a)).toHaveLength(1);
    expect(decisions(b)).toBe(0);
  });

  it("a rescore of a job never matched shows the AI's number while it is owed, then the match's, with one decision", async () => {
    const [a] = await owedJobs(1);
    step = (_id, kind) => (kind === 'score' ? scored(8) : undefined);
    pipe.enqueue(a, 'score');
    await flush();
    expect(listed(a)).toMatchObject({ score: 8, owed: true });
    expect(listed(a)).not.toHaveProperty('matching');
    expect(svc.detail(a).score).toBe(8);
    expect(decisions(a)).toBe(0);
    await reply();
    expect([listed(a).score, decisions(a), row(a).owed]).toEqual([1.6, 1, 0]);
  });

  it('a match settled while the rescore runs waits for that score', async () => {
    const [a] = await owedJobs(1);
    hold(a, 'score');
    pipe.enqueue(a, 'score');
    await flush();
    await reply();
    expect([decisions(a), row(a)]).toMatchObject([0, { state: 'done', owed: 1 }]);
    await release(a, 'score');
    expect([decisions(a), filtered(a), row(a).owed]).toEqual([1, [0.8], 0]);
  });

  it('the match starts when the quick check ends, beside research; not for a job it stops', async () => {
    const [a, stopped, original] = add(3);
    for (const id of [a, stopped]) hold(id, 'screen');
    hold(a, 'research');
    await flush();
    expect([matchCalls(a), matchCalls(stopped)]).toEqual([[], []]);
    db().update(jobs).set({ duplicateOf: original }).where(eq(jobs.id, stopped)).run();
    await release(stopped, 'screen');
    await release(a, 'screen');
    expect(live(a)).toEqual(['research:running']);
    expect([matchCalls(a), matchCalls(stopped)]).toMatchObject([{ length: 1 }, []]);
    expect(row(stopped)).toBeUndefined();
    expect(listed(a)).not.toHaveProperty('matching'); // nothing scored yet
  });

  it('a match that cannot be queued fails neither the check nor the score', async () => {
    const warn = quiet();
    handle.sqlite.exec("CREATE TRIGGER no_match BEFORE INSERT ON skill_matches BEGIN SELECT RAISE(ABORT, 'no match'); END");
    const [a] = add(1);
    await flush();
    expect([filtered(a), db().select().from(runs).where(eq(runs.state, 'failed')).all()]).toEqual([[4], []]);
    expect(warn.mock.calls.map(([m]) => m)).toEqual([1, 2].map(() => expect.objectContaining({ event: 'skill-match-failed', jobId: a })));
  });

  it('a score with no output decides nothing and clears what was owed', async () => {
    const [a] = await owedJobs(1);
    step = (_id, kind) => (kind === 'score' ? null : undefined);
    pipe.enqueue(a, 'score');
    await flush();
    expect(row(a).owed).toBe(0);
    await reply();
    expect([decisions(a), status(a)]).toEqual([0, 'ingested']);
  });
});

describe('a score that cannot ask', () => {
  it('one with no output asks for no match, though the one there is old', async () => {
    const [a] = add(1);
    await flush();
    skills.readAgain();
    await flush();
    step = (_id, kind) => (kind === 'score' ? null : undefined);
    pipe.enqueue(a, 'score');
    await flush();
    expect([matchCalls().length, row(a)]).toMatchObject([1, { state: 'done', owed: 0 }]);
    step = () => undefined;
    pipe.enqueue(a, 'score');
    await flush();
    expect(matchCalls()).toHaveLength(2); // one with an output does
  });

  it('one that cannot store that it waits leaves the decision that was owed: one for the score', async () => {
    quiet();
    const [a, b] = await owedJobs(2);
    handle.sqlite.exec("CREATE TRIGGER no_owed BEFORE UPDATE OF owed ON skill_matches WHEN NEW.owed = 1 BEGIN SELECT RAISE(ABORT, 'no owed'); END");
    step = (_id, kind) => (kind === 'score' ? scored(5) : undefined);
    pipe.enqueue(a, 'score');
    await flush();
    expect([decisions(a), row(a).owed]).toEqual([0, 1]);
    await reply();
    expect([decisions(a), filtered(a), row(a).owed, decisions(b)]).toEqual([1, [1], 0, 0]);
  });
});

describe('a run that ends without a score', () => {
  /** Two owed jobs whose matches are in, the first still running `kind`. */
  const settledWith = async (kind: RunKind) => {
    const [a, b] = await owedJobs(2);
    hold(a, kind);
    pipe.enqueue(a, kind);
    await flush();
    await reply();
    await reply();
    expect([row(a), decisions(a), decisions(b)]).toMatchObject([{ state: 'done', owed: 1 }, 0, 1]);
    return a;
  };
  const once = (id: number) => expect([decisions(id), filtered(id), row(id).owed]).toEqual([1, [0.8], 0]);

  it('a re-read finds the post removed', async () => {
    const a = await settledWith('read');
    step = (id, kind) => (id === a && kind === 'read' ? gone() : undefined);
    await release(a, 'read');
    expect(live(a)).toEqual([]);
    once(a);
  });

  it('a rescore fails for good: not decided between its two tries', async () => {
    const a = await settledWith('score');
    let tries = 0;
    step = (id, kind) => {
      if (id !== a || kind !== 'score') return undefined;
      if (++tries === 1) hold(a, 'score');
      return new Error('no');
    };
    await release(a, 'score');
    expect([tries, live(a), decisions(a)]).toEqual([1, ['score:running'], 0]);
    await release(a, 'score');
    expect([tries, live(a)]).toEqual([2, []]);
    once(a);
  });

  it('a re-read is judged a copy', async () => {
    const [other] = add(1);
    await flush();
    ai.of('skillMatch').forEach((c) => c.reply(NO));
    const a = await settledWith('match');
    // Any step after the judge would be one more score; a flag on an Inbox job ends the chain there.
    step = (id, kind) => (id === a && kind === 'match' ? { looks: [{ id: other, exact: false, via: 'ai', verdict: 'same' }], checked: [other] } : undefined);
    await release(a, 'match');
    expect([svc.job(a).duplicateOf, live(a)]).toEqual([other, []]);
    once(a);
  });

  it('a quick check asked for again', async () => {
    const a = await settledWith('screen');
    await release(a, 'screen');
    expect(live(a)).toEqual([]); // research is there since the read: nothing follows
    once(a);
  });

  it('a run is blocked', async () => {
    const a = await settledWith('research');
    step = (id, kind) => (id === a && kind === 'research' ? gone() : undefined);
    pipe.stop(); // so that the score is queued while the research still runs
    db().update(runs).set({ state: 'failed' }).where(and(eq(runs.jobId, a), eq(runs.kind, 'research'), eq(runs.state, 'running'))).run();
    db().insert(runs).values({ jobId: a, kind: 'score', state: 'queued', attempts: 0, createdAt: new Date() }).run();
    skills.wake();
    await flush();
    expect(decisions(a)).toBe(0);
    pipe.start();
    await flush();
    expect(db().select().from(runs).where(eq(runs.jobId, a)).orderBy(asc(runs.id)).all().at(-1)).toMatchObject({ kind: 'score', errorKind: 'blocked' });
    once(a);
  });

  it('boot marks an interrupted run failed; one with a try left runs again first', async () => {
    const [a, b] = await owedJobs(2);
    halt();
    db().insert(runs).values([a, b].map((jobId, i) => ({ jobId, kind: 'score', state: 'running', attempts: 2 - i, createdAt: new Date() }))).run();
    for (const id of [a, b]) setRow(id, { state: 'failed', error: 'boom' });
    hold(b, 'score');
    boot();
    await flush();
    expect([decisions(a), decisions(b)]).toEqual([0, 0]); // the pipeline has not looked yet
    pipe.start();
    await flush();
    expect([filtered(a), decisions(a), decisions(b), live(b)]).toEqual([[4], 1, 0, ['score:running']]);
    step = (_id, kind) => (kind === 'score' ? scored(5) : undefined);
    await release(b, 'score');
    await fail();
    await fail();
    expect([decisions(b), filtered(b)]).toEqual([1, [5]]);
  });

  it('a live run is cancelled', async () => {
    const a = await settledWith('score');
    pipe.cancelJob(a);
    await flush();
    once(a);
  });
});

describe('what ends the wait', () => {
  it('the match fails for good: decided by the AI, not between its two tries', async () => {
    quiet();
    const [a, b] = await owedJobs(2);
    await fail();
    expect([row(a), decisions(a)]).toMatchObject([{ state: 'running', attempts: 2 }, 0]);
    await fail();
    expect([row(a).state, filtered(a), decisions(a), decisions(b)]).toEqual(['failed', [4], 1, 0]);
  });

  it('the mode goes off: at once, but not under a live run', async () => {
    const [a, b] = await owedJobs(2);
    hold(a, 'score');
    pipe.enqueue(a, 'score');
    await flush();
    skills.setMode('off');
    await flush();
    expect([filtered(b), decisions(a), row(a).owed]).toEqual([[4], 0, 1]);
    step = (_id, kind) => (kind === 'score' ? scored(5) : undefined);
    await release(a, 'score');
    expect([decisions(a), filtered(a)]).toEqual([1, [5]]);
  });

  it('the texts are removed', async () => {
    const [a, b] = await owedJobs(2);
    profiles.update({ resumeText: '' });
    await flush();
    expect([filtered(a), filtered(b)]).toEqual([[4], [4]]);
  });

  it('the first list fails for good: every waiting job is decided by the AI', async () => {
    quiet();
    db().transaction(() => putList(handle, { listJson: null, state: 'none', madeAt: null, resumeKey: null, resumeHash: null }));
    ai.plan = () => HOLD;
    const [a, b] = add(2);
    await flush();
    for (let i = 0; i < 2; i++) {
      expect([decisions(a), decisions(b)]).toEqual([0, 0]);
      ai.of('skillList').at(-1)!.fail(new Error('boom'));
      await flush();
    }
    expect(readSettings(handle).state).toBe('failed');
    expect([a, b].map((id) => [row(id).error, filtered(id), row(id).owed])).toEqual([a, b].map(() => [LIST_FAILED, [4], 0]));
    // A new score on the same read tries the list again.
    svc.moveBack(a, db().select().from(statusEvents).where(eq(statusEvents.jobId, a)).orderBy(asc(statusEvents.id)).all().at(-1)!.id);
    setRow(a, { queuedAt: new Date() });
    pipe.enqueue(a, 'score');
    await flush();
    expect([ai.of('skillList').length, row(a)]).toMatchObject([3, { state: 'queued', owed: 1, error: null }]);
  });

  it('a restart: matched again first, or decided at once when it had settled', async () => {
    const [running, queued, settled] = await owedJobs(3);
    halt();
    setRow(settled, { state: 'failed', error: 'boom' });
    boot();
    pipe.start();
    await flush();
    expect([running, queued, settled].map(decisions)).toEqual([0, 0, 1]);
    expect(row(running)).toMatchObject({ state: 'running', attempts: 1 });
    await reply();
    await reply(REPLY);
    expect([running, queued, settled].map(filtered)).toEqual([[0.8], [], [4]]);
    await restart();
    expect([running, queued, settled].map(decisions)).toEqual([1, 1, 1]);
  });

  it('a row whose end could not be written is recovered before the decisions are made', async () => {
    quiet('error');
    const [a, b] = await owedJobs(2);
    handle.sqlite.exec("CREATE TRIGGER no_end BEFORE UPDATE ON skill_matches WHEN OLD.state = 'running' BEGIN SELECT RAISE(ABORT, 'no end'); END");
    await fail();
    expect(row(a)).toMatchObject({ state: 'running', owed: 1 });
    handle.sqlite.exec('DROP TRIGGER no_end');
    setRow(a, { attempts: 2 });
    skills.wake();
    await Promise.resolve(); // one kick, no more
    expect([row(a).state, filtered(a), decisions(b)]).toEqual(['failed', [4], 0]);
  });

  it('an AI pause and an account error do not: nothing is decided or filtered until the match is in', async () => {
    quiet();
    const [a, b] = await owedJobs(2);
    ai.of('skillMatch').at(-1)!.fail(quota());
    await flush();
    pipe.pauseAi('ai_quota', 'm');
    skills.wake();
    await flush();
    expect([a, b].map((id) => [decisions(id), row(id).owed, row(id).state])).toEqual([a, b].map(() => [0, 1, 'queued']));
    // The AI's number is on screen by now: "Filter now" and the count it shows leave both jobs alone.
    const s = [a, b].map((id) => ({ ...svc.summariesOf([id])[0], score: 4 }));
    expect(s.map((j) => [j.owed, belowLine(j, { enabled: true, below: 6 }), belowLine({ ...j, owed: undefined }, { enabled: true, below: 6 })])).toEqual(s.map(() => [true, false, true]));
    svc.onCallsHeld(() => true);
    expect([listed(a).score, svc.dismissBelowLine(6)]).toEqual([4, { moved: 0 }]);
    pipe.resumeAi();
    await flush();
    await reply();
    await reply();
    expect([decisions(a), decisions(b)]).toEqual([1, 1]);
  });
});

it('a pause that ends wakes the worker, its own hold over too', async () => {
  quiet();
  const [a, b] = await owedJobs(2);
  ai.of('skillMatch').at(-1)!.fail(quota());
  await flush();
  expect([skills.held(), matchCalls().length]).toEqual([true, 1]);
  pipe.resumeAi({ signedIn: true }); // the pipeline itself was not paused
  await flush();
  await reply();
  await reply();
  expect([skills.held(), decisions(a), decisions(b)]).toEqual([false, 1, 1]);
});

describe('a decision that throws', () => {
  it('leaves the match and the other decisions alone, and the next kick makes it', async () => {
    const error = quiet('error');
    const [a, b] = await owedJobs(2);
    for (const id of [a, b]) hold(id, 'score');
    for (const id of [a, b]) pipe.enqueue(id, 'score');
    await flush();
    await reply();
    await reply();
    pipe.cancelJob(a);
    pipe.cancelJob(b);
    const real = decide.getMockImplementation()!;
    decide.mockImplementation((id) => {
      if (id !== a) return real(id);
      svc.setStatus(a, 'applied', 'user'); // half done: rolled back with the rest
      throw new Error('no decision');
    });
    await flush();
    expect([row(a), status(a), decisions(a)]).toMatchObject([{ state: 'done', owed: 1, error: null }, 'ingested', 0]);
    expect([filtered(b), row(b).owed]).toEqual([[0.8], 0]);
    expect(error).toHaveBeenCalledWith({ event: 'skill-owed-failed', jobId: a, error: 'no decision' });
    decide.mockImplementation(real);
    skills.wake();
    await flush();
    expect([decisions(a), filtered(a), row(a).owed]).toEqual([1, [0.8], 0]);
  });

  it('once, with nothing else going on: made after the wait', async () => {
    quiet('error');
    const [a] = await owedJobs(2);
    skills.retryMs = 40;
    await reply();
    await reply();
    decide.mockClear();
    setRow(a, { owed: 1 }); // nothing runs or waits any more
    decide.mockImplementationOnce(() => {
      throw new Error('no decision');
    });
    skills.wake();
    await flush();
    expect([decide.mock.calls.length, row(a).owed]).toEqual([1, 1]);
    await new Promise((r) => setTimeout(r, 80));
    expect([decide.mock.calls.length, row(a).owed]).toEqual([2, 0]);
  });

  it('every time: tried once a wait, no faster', async () => {
    quiet('error');
    const [a] = await owedJobs(1);
    decide.mockImplementation(() => {
      throw new Error('no decision');
    });
    skills.retryMs = 40;
    await reply();
    const before = decide.mock.calls.length;
    await new Promise((r) => setTimeout(r, 150));
    const more = decide.mock.calls.length - before;
    expect(more).toBeGreaterThanOrEqual(1);
    expect(more).toBeLessThanOrEqual(4);
    expect(row(a).owed).toBe(1);
  });

  it('every time: no loop, and the next job is still matched', async () => {
    quiet('error');
    const [a, b] = await owedJobs(2);
    decide.mockImplementation(() => {
      throw new Error('no decision');
    });
    await reply();
    const before = decide.mock.calls.length;
    await new Promise((r) => setTimeout(r, 50));
    expect(before).toBeLessThan(5);
    expect(decide.mock.calls).toHaveLength(before);
    expect([row(a).owed, row(b).state]).toEqual([1, 'running']);
  });
});

describe('what the user does while it is owed', () => {
  it('own Skills rated, then taken back: still waiting, and decided once', async () => {
    const [a] = await owedJobs(1);
    svc.setScores(a, { skills: 9 });
    expect(listed(a)).toMatchObject({ score: 8, owed: true });
    svc.setScores(a, { skills: null });
    expect(listed(a)).toMatchObject({ matching: true, score: null });
    expect(decisions(a)).toBe(0);
    await reply();
    expect([decisions(a), filtered(a)]).toEqual([1, [0.8]]);
    expect(db().select().from(ratingEvents).where(eq(ratingEvents.kind, 'rescore')).all()).toEqual([]);
  });

  it('a pass or a move to Applied: not moved a second time', async () => {
    const [passed, applied] = await owedJobs(2);
    svc.setStatus(passed, 'done', 'user', { outcome: 'Abandoned', note: 'not for me' });
    svc.setStatus(applied, 'applied', 'user');
    await reply();
    await reply();
    expect([passed, applied].map((id) => [status(id), filtered(id), row(id).owed])).toEqual([['done', [], 0], ['applied', [], 0]]);
  });

  it('archived: left owed, and decided when it is restored', async () => {
    const [a, b] = await owedJobs(2);
    svc.patch(a, { archived: true });
    await flush();
    await reply();
    await reply();
    expect([decisions(a), row(a), decisions(b)]).toMatchObject([0, { state: 'done', owed: 1 }, 1]);
    svc.patch(a, { archived: false });
    await flush();
    expect([decisions(a), filtered(a)]).toEqual([1, [0.8]]);
  });

  it('put back as a stopped copy: left until the user answers, then decided with no run to end', async () => {
    const [original] = add(1);
    await flush();
    const [a, b] = await owedJobs(2);
    db().update(jobs).set({ status: 'initialized', duplicateOf: original }).where(eq(jobs.id, a)).run();
    await reply();
    await reply();
    expect([decisions(a), status(a), row(a).owed, decisions(b)]).toEqual([0, 'initialized', 1, 1]);
    const before = db().select().from(runs).all().length;
    svc.applyAgain(a, true);
    await flush();
    expect(db().select().from(runs).all()).toHaveLength(before);
    expect([decisions(a), filtered(a)]).toEqual([1, [0.8]]);
  });
});

describe('when a score asks for a match', () => {
  const rescore = async (id: number) => {
    pipe.enqueue(id, 'score');
    await flush();
  };

  it('a failed one is tried again after a new list, not before', async () => {
    quiet();
    ai.plan = (task) => (task === 'skillList' ? LIST : new Error('boom'));
    const [a] = add(1);
    await flush();
    expect([row(a).state, matchCalls(a).length, decisions(a)]).toEqual(['failed', 2, 1]);
    svc.moveBack(a, db().select().from(statusEvents).where(eq(statusEvents.jobId, a)).orderBy(asc(statusEvents.id)).all().at(-1)!.id);
    await rescore(a);
    expect([matchCalls(a).length, decisions(a), row(a).owed]).toEqual([2, 2, 0]);
    skills.readAgain();
    await flush();
    expect(matchCalls(a)).toHaveLength(2); // the list alone does not
    ai.plan = () => REPLY;
    await rescore(a);
    expect([row(a).state, matchCalls(a).length, decisions(a)]).toEqual(['done', 3, 3]);
  });

  it('a failed one is tried again after a new read', async () => {
    quiet();
    ai.plan = (task) => (task === 'skillList' ? LIST : new Error('boom'));
    step = (_id, kind) => (kind === 'score' ? scored(9) : undefined);
    const [a] = add(1);
    await flush();
    ai.plan = () => REPLY;
    await new Promise((r) => setTimeout(r, 5)); // the read ends later than the failure
    pipe.enqueue(a, 'read');
    await flush();
    expect([row(a).state, matchCalls(a).length]).toEqual(['done', 3]);
  });

  it('one queued before the first list that failed for good is not called again at the score', async () => {
    quiet();
    putList(handle, { listJson: null, state: 'none', madeAt: null, resumeKey: null, resumeHash: null });
    ai.plan = (task) => (task === 'skillList' ? HOLD : new Error('boom'));
    const id = add(1)[0];
    hold(id, 'score');
    await flush();
    expect(row(id).state).toBe('queued');
    await new Promise((r) => setTimeout(r, 5)); // the list is made after the row was queued
    ai.of('skillList')[0].reply(LIST);
    await flush();
    await new Promise((r) => setTimeout(r, 5));
    expect([row(id).state, matchCalls().length]).toEqual(['failed', 2]);
    await release(id, 'score');
    expect([matchCalls().length, filtered(id)]).toEqual([2, [4]]);
  });

  it('a Done job without its page is not matched, and nothing is owed', async () => {
    const [a, kept] = add(2);
    await flush();
    for (const id of [a, kept]) {
      svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' });
      setRow(id, { state: 'none', readRunId: null, replyJson: null, pageText: null });
    }
    const read = db().select().from(runs).where(and(eq(runs.jobId, kept), eq(runs.kind, 'read'))).get()!;
    savePage(handle, kept, read.id, `PAGE Role-${kept}`);
    const before = matchCalls().length;
    await rescore(a);
    await rescore(kept);
    expect([matchCalls().length - before, row(a), row(kept)]).toMatchObject([1, { state: 'none', owed: 0 }, { state: 'done', owed: 0 }]);
    expect([status(a), status(kept)]).toEqual(['done', 'done']);
  });

  it('a match asked for by hand on a Done job: a rescore meanwhile waits for it, and is recorded once with its number', async () => {
    const [a] = add(1);
    await flush();
    svc.setScores(a, { level: 9 });
    svc.setStatus(a, 'done', 'user', { outcome: 'Rejected' });
    ai.plan = () => HOLD;
    skills.queue(a);
    await flush();
    await rescore(a);
    const rescores = () => db().select().from(ratingEvents).where(eq(ratingEvents.kind, 'rescore')).all().map((r) => r.score);
    expect([row(a), rescores()]).toMatchObject([{ state: 'running', owed: 1 }, []]);
    await reply();
    expect(rescores()).toEqual([listed(a).score]);
    expect([status(a), filtered(a), matchCalls().length]).toEqual(['done', [], 2]);
  });

  it('a kick while a call runs neither queues its row again nor starts a second call', async () => {
    const [a, b] = await owedJobs(2);
    for (let i = 0; i < 3; i++) skills.wake();
    await flush();
    expect([row(a), row(b)]).toMatchObject([{ state: 'running', attempts: 1 }, { state: 'queued', attempts: 0 }]);
    expect(matchCalls()).toHaveLength(1);
    await reply();
    expect([matchCalls(a).length, matchCalls(b).length, filtered(a)]).toEqual([1, 1, [0.8]]);
  });
});

describe('a post that closes while the decision is owed', () => {
  const close = (id: number) => svc.setStatus(id, 'done', 'system', { from: 'ingested', outcome: 'Abandoned', note: 'Post closed: page not found (404).', closed: { code: 'gone', status: 404 } });
  const events = (id: number) => db().select().from(statusEvents).where(eq(statusEvents.jobId, id)).orderBy(asc(statusEvents.id)).all();
  const closedIds = () => svc.list().closed?.map((c) => c.jobId);

  it('a late score, match and re-score leave it closed: not moved, filtered or relabelled, and moved back it is not filtered', async () => {
    const [a] = await owedJobs(1);
    expect(listed(a)).toMatchObject({ matching: true, score: null });
    close(a);
    const before = events(a);
    const stays = () => {
      expect([status(a), events(a), closedIds(), svc.list().rejected, filtered(a)]).toEqual(['done', before, [a], [], []]);
      expect(db().select().from(ratingEvents).all()).toEqual([]);
    };
    await reply(); // the held first score: 0.8, under the line
    expect([row(a).owed, listed(a).score]).toEqual([0, 0.8]);
    stays();
    step = (_id, kind) => (kind === 'score' ? scored(2) : undefined);
    pipe.enqueue(a, 'score');
    await flush();
    expect(listed(a).score).toBe(0.4);
    stays();
    expect(svc.dismissBelowLine(6)).toEqual({ moved: 0 });
    stays();

    svc.moveBack(a, before.at(-1)!.id);
    await flush();
    expect([status(a), filtered(a), closedIds()]).toEqual(['ingested', [], []]);
    expect(belowLine(listed(a), { enabled: true, below: 6 })).toBe(false);
  });
});
