import { companyKey, copy, DAY, json, ParseOutput, type Look, type ScoreOutput } from '@jh/shared';
import { APICallError, LoadAPIKeyError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classify } from '../ai/classify';
import { AiTimeout } from '../ai/tasks';
import { fakeModels, type Models, type Task } from '../ai/models';
import { openDb, type DbHandle } from '../db/db';
import { and, eq } from 'drizzle-orm';
import { duplicateAnswers, jobPosts, jobs, learnedPrefs, learnRuns, profile, ratingEvents, rounds, runs, searches, searchHits, searchRuns, statusEvents } from '../db/schema';
import type { Enqueuer } from '../jobs/enqueuer';
import type { RunRow } from '../jobs/jobs.service';
import { LinkedinLane } from '../reader/linkedin-lane';
import { chromium } from 'playwright';
import { startFixtureServer, type Route } from '../test/fixture-server';
import type { LinkedinBrowser } from '../reader/linkedin-browser';
import { FakeReader, PlaywrightReader, ReaderError, type PageReader } from '../reader/page-reader';
import { handlers, JUDGE_PAR, needsLinkedinLane, type MatchPass } from './handlers';
import { scoreInputsChanged } from '../learning/state';
import { companyRecord, JobsService } from '../jobs/jobs.service';
import { MatchProgress, type ProfileSnapshot } from './pipeline.service';

let home: string;
let handle: DbHandle;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-hd-'));
  handle = await openDb(home);
});
afterEach(() => {
  vi.useRealTimers();
  handle.close();
  rmSync(home, { recursive: true, force: true });
});

const live = () => new AbortController().signal;
const PARSE: ParseOutput = {
  companyName: 'Initech', positionTitle: 'Staff Eng', location: null, workMode: 'Remote', salary: null,
  technologies: [], description: 'd', benefits: [], companyClaims: ['500 people'], postedBy: [], employer: null,
};

const PARSE_POSTING = { ...PARSE, postedBy: [{ name: 'Board', kind: 'aggregator' as const }], isJobPosting: true };

/** Models whose task outputs are scripted (an Error throws); every prompt is recorded per task. */
function scripted(outputs: Partial<Record<Task, unknown>> = {}) {
const prompts: Record<Task, string[]> = { parse: [], screen: [], client: [], research: [], pay: [], score: [], round: [], learn: [], search: [], match: [], posts: [], resumeWording: [], jobResume: [], resumeAsk: [], resumeFacts: [], skillList: [], skillMatch: [], reportSkills: [], careerRead: [], careerCompare: [], formRead: [], applyMap: [], applyEssay: [], chat: [] };
  const base = fakeModels();
  const models = { ...base } as Models;
  for (const task of Object.keys(outputs) as Task[]) {
    models[task] = () =>
      new MockLanguageModelV4({
        modelId: 'scripted',
        doGenerate: async () => {
          const o = outputs[task];
          if (o instanceof Error) throw o;
          return {
            content: [{ type: 'text', text: JSON.stringify(o) }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } },
            warnings: [],
          };
        },
      });
  }
  // Record prompts for every task, scripted or not.
  for (const task of Object.keys(models) as Task[]) {
    const make = models[task];
    models[task] = () => {
      const m = make() as MockLanguageModelV4;
      const orig = m.doGenerate.bind(m);
      m.doGenerate = (opts) => (prompts[task].push(JSON.stringify(opts.prompt)), orig(opts));
      return m;
    };
  }
  return { models, prompts };
}

function spyReader(inner: Pick<PageReader, 'read'> = new FakeReader()) {
  const urls: string[] = [];
  const opts: unknown[] = [];
  const reader: Pick<PageReader, 'read'> = { read: (url, signal, o) => (urls.push(url), opts.push(o), inner.read(url, signal)) };
  return { reader, urls, opts };
}

const db = () => handle.db;
const addJob = (url = 'https://a.com/j/1', sourceText: string | null = null) =>
  db().insert(jobs).values({ url, urlKey: url, status: 'initialized', statusChangedAt: new Date(), createdAt: new Date(), sourceText }).returning().get();
const addRun = (jobId: number, kind: string, extra: Partial<RunRow> = {}) =>
  db().insert(runs).values({ jobId, kind, state: 'running', attempts: 1, createdAt: new Date(), ...extra }).returning().get();
const addRound = (jobId: number, people: unknown) =>
  db().insert(rounds).values({ jobId, n: 1, kind: 'tech', peopleJson: JSON.stringify(people) }).returning().get();
const PROFILE = (prefs: object): ProfileSnapshot => ({ version: 3, prefsJson: JSON.stringify(prefs), resumeText: 'cv', linkedinText: null });
const scoreSetup = (out: object) => {
  const s = scripted({ score: { score: 8, rationale: 'r', strengths: [], gaps: [], breakdown: { skills: 8, level: 7, location: 9, pay: 6, culture: 8 }, ...out } });
  const j = addJob();
  addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) });
  addRun(j.id, 'research', { state: 'done', outputJson: JSON.stringify({ facts: [] }) });
  return { ...s, run: addRun(j.id, 'score') };
};

describe('read', () => {
  it('pasted source_text is parsed without opening the page', async () => {
    const { reader, urls } = spyReader();
    const { models, prompts } = scripted();
    const j = addJob('https://a.com/j/1', 'PASTED POST TEXT');
    const res = await handlers({ handle, now: Date.now, reader, models }).read(addRun(j.id, 'read'), { signal: live() });
    expect(urls).toEqual([]);
    expect(prompts.parse[0]).toContain('PASTED POST TEXT');
    expect(res).toMatchObject({ output: { companyName: 'Acme' }, model: 'fake' });
  });

  it('no source text -> the reader reads the job URL, then parse', async () => {
    const { reader, urls } = spyReader(new FakeReader({ 'https://a.com/j/1': 'POST FROM THE PAGE '.repeat(30) }));
    const { models, prompts } = scripted();
    const j = addJob();
    await handlers({ handle, now: Date.now, reader, models }).read(addRun(j.id, 'read'), { signal: live() });
    expect(urls).toEqual(['https://a.com/j/1']);
    expect(prompts.parse[0]).toContain('POST FROM THE PAGE');
  });

  it('every job URL is read public-only: a pasted one, a search\'s, and an Add anyway one', async () => {
    const { reader, urls, opts } = spyReader();
    const { models } = scripted();
    const [pasted, added, anyway] = [addJob('https://a.com/j/1'), addJob('https://a.com/j/2'), addJob('https://a.com/j/3')];
    const at = new Date();
    const s = db().insert(searches).values({ name: 'S', queries: 'q', sites: '', cap: 10, createdAt: at, updatedAt: at }).returning().get();
    const r = db().insert(searchRuns).values({ searchId: s.id, trigger: 'manual', state: 'done', startedAt: at }).returning().get();
    const hit = { runId: r.id, urlKey: 'k', title: 't', snippet: 's' };
    db().insert(searchHits).values([
      { ...hit, url: added.url, verdict: 'added', jobId: added.id },
      { ...hit, url: anyway.url, verdict: 'dropped', reason: 'pay', addedAnywayJobId: anyway.id },
    ]).run();
    const h = handlers({ handle, now: Date.now, reader, models });
    for (const j of [pasted, added, anyway]) await h.read(addRun(j.id, 'read'), { signal: live() });
    expect(urls).toEqual([pasted.url, added.url, anyway.url]);
    expect(opts).toEqual([{ publicOnly: true }, { publicOnly: true }, { publicOnly: true }]);
  });

  // Real Chrome: a pasted link whose server redirects to a private address.
  it('a pasted job whose URL redirects to a private address fails as removed, and the private page is never requested', { timeout: 30_000 }, async () => {
    const routes: Record<string, Route> = { '/302-ip': { location: '' }, '/secret': { html: `<p>${'PRIVATE PAGE TEXT. '.repeat(40)}</p>` } };
    const srv = await startFixtureServer(routes);
    routes['/302-ip'].location = `http://127.0.0.1:${srv.port}/secret`;
    const reader = new PlaywrightReader({
      linkedin: {} as LinkedinBrowser,
      idleCapMs: 500,
      launchHeadless: (o) => chromium.launch({ ...o, args: ['--host-resolver-rules=MAP jobs.example.com 127.0.0.1'] }),
      lookup: async () => [{ address: '93.184.216.34' }],
    });
    try {
      const j = addJob(`http://jobs.example.com:${srv.port}/302-ip`);
      await expect(handlers({ handle, now: Date.now, reader, models: scripted().models }).read(addRun(j.id, 'read'), { signal: live() }))
        .rejects.toMatchObject({ kind: 'removed', message: copy.search.privateLink });
      expect(srv.hits.filter((h) => h === '/secret')).toEqual([]);
    } finally {
      await reader.close();
      await srv.close();
    }
  });

  it('a linked page the parse step says is no job posting (a careers listing) fails as removed, with no status', async () => {
    const { models } = scripted({ parse: { ...PARSE, isJobPosting: false } });
    const j = addJob('https://a.com/j/1');
    await expect(handlers({ handle, now: Date.now, reader: new FakeReader(), models }).read(addRun(j.id, 'read'), { signal: live() }))
      .rejects.toMatchObject({ kind: 'removed', message: 'This link shows no job posting; it may be closed.', reachedAi: true });
  });

  it('pasted or uploaded text is never refused as no job posting', async () => {
    const { models } = scripted({ parse: { ...PARSE, isJobPosting: false } });
    const j = addJob('https://a.com/j/1', 'No longer accepting applications. The role: build things.');
    const res = await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).read(addRun(j.id, 'read'), { signal: live() });
    expect(res.output).toEqual({ ...PARSE, aiLine: null });
  });

  it.each<[string, string, string | null, object | undefined]>([
    ['a page that says it is closed', 'Sorry, this job was removed', null, { code: 'removed', said: 'Sorry, this job was removed' }],
    ['an open page', 'Staff Eng', null, undefined],
    ['a page nobody can judge', 'Data Scientist', null, undefined],
    ['pasted text with the same words', '', 'Sorry, this job was removed', undefined],
  ])('a read tells the queue whether the post is closed: %s', async (_name, page, pasted, closed) => {
    const url = 'https://builtin.com/job/p/1';
    const { models } = scripted({ parse: { ...PARSE, isJobPosting: true } });
    const res = await handlers({ handle, now: Date.now, reader: new FakeReader({ [url]: page }), models }).read(addRun(addJob(url, pasted).id, 'read'), { signal: live() });
    expect(res.closed).toEqual(closed);
    expect(res.output).toEqual({ ...PARSE, aiLine: null }); // beside the parse, never stored in it
  });

  it('a job posting is stored without the isJobPosting flag', async () => {
    const { models } = scripted({ parse: { ...PARSE, isJobPosting: true } });
    const j = addJob('https://a.com/j/1', 'A real post');
    const res = await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).read(addRun(j.id, 'read'), { signal: live() });
    expect(res.output).toEqual({ ...PARSE, aiLine: null });
  });

  const LINE = 'Please mention the word PANGOLIN when applying.';
  const AI_LINE = { kind: 'word', quote: LINE };

  it('a post\'s line aimed at applicants is stored beside the parse, from the page and from pasted text; only counts are logged', async () => {
    const logged = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const page = `${'Build things. '.repeat(30)}${LINE}`;
    const { models } = scripted({ parse: { ...PARSE, isJobPosting: true } });
    const h = handlers({ handle, now: Date.now, reader: new FakeReader({ 'https://a.com/j/1': page }), models });
    for (const j of [addJob(), addJob('https://a.com/j/2', page)]) {
      const res = await h.read(addRun(j.id, 'read'), { signal: live() });
      expect(res.output).toEqual({ ...PARSE, aiLine: AI_LINE });
    }
    expect(logged.mock.calls.filter(([m]) => typeof m === 'object' && m && 'event' in m && m.event === 'post-line')).toEqual([[{ event: 'post-line', jobId: 1, kind: 'word' }], [{ event: 'post-line', jobId: 2, kind: 'word' }]]);
    expect(JSON.stringify(logged.mock.calls)).not.toContain('PANGOLIN');
    logged.mockRestore();
  });

  it('a read that finds no line says so with null', async () => {
    const { models } = scripted({ parse: { ...PARSE, isJobPosting: true } });
    const h = handlers({ handle, now: Date.now, reader: new FakeReader({ 'https://a.com/j/1': 'Build things. '.repeat(30) }), models });
    const res = await h.read(addRun(addJob().id, 'read'), { signal: live() });
    expect(res.output).toEqual({ ...PARSE, aiLine: null });
  });

  it('the stored line never enters a later prompt', async () => {
    const { models, prompts } = scripted({ parse: PARSE_POSTING, screen: { obviousMisfit: false, reason: 'ok' }, client: { client: 'Initech', poster: null, direct: false, confidence: 'high', how: 'h', evidence: [] }, score: { score: 8, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] } });
    const h = handlers({ handle, now: Date.now, reader: new FakeReader(), models });
    const j = addJob('https://a.com/j/1', LINE);
    const read = await h.read(addRun(j.id, 'read'), { signal: live() });
    expect(read.output).toHaveProperty('aiLine');
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(read.output) });
    const profile = PROFILE({ dealbreakers: [] });
    await h.screen(addRun(j.id, 'screen'), { signal: live(), profile });
    await h.research(addRun(j.id, 'research'), { signal: live() });
    addRun(j.id, 'research', { state: 'done', outputJson: JSON.stringify({ facts: [] }) });
    await h.score(addRun(j.id, 'score'), { signal: live(), profile });
    for (const task of ['screen', 'client', 'research', 'score'] as const) {
      expect(prompts[task].length, task).toBeGreaterThan(0);
      expect(prompts[task].join(), task).not.toContain('PANGOLIN');
    }
  });

  it('a reader error propagates and no AI call is made', async () => {
    const { models, prompts } = scripted();
    const j = addJob('https://a.com/j/1?login');
    await expect(handlers({ handle, now: Date.now, reader: new FakeReader(), models }).read(addRun(j.id, 'read'), { signal: live() }))
      .rejects.toMatchObject({ kind: 'needs_login' });
    expect(prompts.parse).toEqual([]);
  });
});

describe('research and score', () => {
  it('research prompts with the newest done read output', async () => {
    const { models, prompts } = scripted();
    const j = addJob();
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify({ ...PARSE, companyName: 'Old Co' }) });
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) });
    addRun(j.id, 'read', { state: 'failed' });
    const res = await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).research(addRun(j.id, 'research'), { signal: live() });
    expect(prompts.research[0]).toContain('Initech');
    expect(prompts.research[0]).not.toContain('Old Co');
    expect((res.output as { facts: unknown[] }).facts).toHaveLength(20);
  });

  it('research without a done read throws (never prompts on nothing)', async () => {
    const { models, prompts } = scripted();
    const j = addJob();
    await expect(handlers({ handle, now: Date.now, reader: new FakeReader(), models }).research(addRun(j.id, 'research'), { signal: live() }))
      .rejects.toThrow(`No finished read for job ${j.id}`);
    expect(prompts.research).toEqual([]);
  });

  it('I5: score uses the profile snapshot and normalizes: a kept dealbreaker clamps to 2', async () => {
    const { models, prompts, run } = scoreSetup({ dealbreakersHit: ['onsite 5 days'] });
    const res = await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).score(run, { signal: live(), profile: PROFILE({ dealbreakers: ['Onsite 5 days'] }) });
    expect(res.output).toMatchObject({ score: 2, dealbreakersHit: ['onsite 5 days'] });
    expect(prompts.score[0]).toContain('Onsite 5 days');
    expect(prompts.score[0]).toContain('Initech');
  });

  it('I5: a non-matching dealbreaker ("None") never clamps; empty prefs mean no chips', async () => {
    const a = scoreSetup({ dealbreakersHit: ['None'] });
    expect((await handlers({ handle, now: Date.now, reader: new FakeReader(), models: a.models }).score(a.run, { signal: live(), profile: PROFILE({}) })).output)
      .toMatchObject({ score: 8, dealbreakersHit: [] });
  });

  it('an empty profile makes no AI call and finishes with no score', async () => {
    const { models, prompts, run } = scoreSetup({ dealbreakersHit: [] });
    const empty: ProfileSnapshot = { version: 1, prefsJson: '{}', resumeText: null, linkedinText: null };
    const res = await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).score(run, { signal: live(), profile: empty });
    expect(res.output).toBeNull();
    expect(prompts.score).toEqual([]);
  });

  it('a profile with only a resume is scored', async () => {
    const { models, prompts, run } = scoreSetup({ dealbreakersHit: [] });
    const snap: ProfileSnapshot = { version: 2, prefsJson: '{}', resumeText: 'Ten years of TypeScript', linkedinText: null };
    const res = await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).score(run, { signal: live(), profile: snap });
    expect(res.output).toMatchObject({ score: 8 });
    expect(prompts.score).toHaveLength(1);
  });

  it('a score reply without a breakdown scores normally, with none', async () => {
    const { models, run } = scoreSetup({ dealbreakersHit: [], breakdown: undefined });
    const res = await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).score(run, { signal: live(), profile: PROFILE({}) });
    expect(res.output).toMatchObject({ score: 8, rationale: 'r' });
    expect(res.output).not.toHaveProperty('breakdown');
  });

  it('score keeps the breakdown', async () => {
    const ok = scoreSetup({ dealbreakersHit: [] });
    expect((await handlers({ handle, now: Date.now, reader: new FakeReader(), models: ok.models }).score(ok.run, { signal: live(), profile: PROFILE({}) })).output)
      .toMatchObject({ breakdown: { skills: 8, level: 7, location: 9, pay: 6, culture: 8 } });
  });

  it('score without a profile snapshot throws', async () => {
    const { models, run } = scoreSetup({ dealbreakersHit: [] });
    await expect(handlers({ handle, now: Date.now, reader: new FakeReader(), models }).score(run, { signal: live() })).rejects.toThrow(/profile/);
  });
});

describe('score: pay against the Home city band (R1)', () => {
  const GEO = '$180,000 - $240,000 USD; $210,000 - $270,000 NYC/SF';
  const withSalary = (salary: string | null, home: string | null) => {
    const s = scoreSetup({ dealbreakersHit: [] });
    db().update(runs).set({ outputJson: JSON.stringify({ ...PARSE, salary }) }).where(and(eq(runs.jobId, s.run.jobId), eq(runs.kind, 'read'))).run();
    db().update(profile).set({ homeCity: home }).where(eq(profile.id, 1)).run();
    return s;
  };
  const prompt = async (salary: string | null, home: string | null) => {
    const s = withSalary(salary, home);
    await handlers({ handle, now: Date.now, reader: new FakeReader(), models: s.models }).score(s.run, { signal: live(), profile: PROFILE({}) });
    return s.prompts.score[0];
  };

  it('names the Home city and the band the card shows, so the score and the card read the same band', async () => {
    const p = await prompt(GEO, 'New York, NY');
    expect(p).toContain('Home city: New York, NY. The pay band for it is $210K - $270K/yr (NYC/SF).');
  });
  it('another city reads the other band', async () => {
    expect(await prompt(GEO, 'Austin, TX')).toContain('The pay band for it is $180K - $240K/yr.');
  });
  it('no Home city adds no line', async () => {
    expect(await prompt(GEO, null)).not.toContain('Home city:');
  });
  it('no salary adds no line', async () => {
    expect(await prompt(null, 'New York, NY')).not.toContain('Home city:');
  });
  it.each([['New York, NY', 'New York, NY'], [null, null]])('the stored score records the city it read (%s)', async (home, recorded) => {
    const s = withSalary(GEO, home);
    const res = await handlers({ handle, now: Date.now, reader: new FakeReader(), models: s.models }).score(s.run, { signal: live(), profile: PROFILE({}) });
    expect(res.output).toHaveProperty('homeCity', recorded);
  });
  it('an unlisted stored city records as none', async () => {
    const s = withSalary(GEO, 'Atlantis');
    const res = await handlers({ handle, now: Date.now, reader: new FakeReader(), models: s.models }).score(s.run, { signal: live(), profile: PROFILE({}) });
    expect(res.output).toHaveProperty('homeCity', null);
  });
});

describe('score with learned preferences', () => {
  const BD = { skills: 8, level: 7, location: 9, pay: 6, culture: 8 };
  const rateJobs = (n: number) => {
    for (let i = 0; i < n; i++) {
      const j = addJob(`https://r.com/${i}`);
      db().insert(ratingEvents).values({ jobId: j.id, kind: 'score', by: 'user', criterion: 'overall', value: 7, at: new Date() }).run();
    }
  };
  const addPref = (text: string) => db().insert(learnedPrefs).values({ text, origin: 'user', createdAt: new Date(), updatedAt: new Date() }).returning().get();
  const addLearnRun = (state: string) =>
    db().insert(learnRuns).values({ state, fresh: false, rated: 5, weight: 5, maxEventId: 0, jobIds: [], sentIds: [], startedAt: new Date() }).returning().get();
  /** 5 rated jobs (or `rated`), two active preferences, a done learn run then a newer failed one, and the job to score. */
  type Pref = typeof learnedPrefs.$inferSelect;
  const setup = (reply: object | ((prefs: Pref[]) => object), rated = 5) => {
    rateJobs(rated);
    const prefs = [addPref('Weak pay under 230K'), addPref('Likes small teams')];
    const done = addLearnRun('done');
    addLearnRun('failed');
    const s = scoreSetup({ dealbreakersHit: [], ...(typeof reply === 'function' ? reply(prefs) : reply) });
    return { ...s, prefs, done, jobId: s.run.jobId };
  };
  const score = async (models: Models, run: RunRow, prefs = {}) => {
    const res = await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).score(run, { signal: live(), profile: PROFILE(prefs) });
    return res as { output: ScoreOutput | null };
  };
  const adj = (preferenceId: string, criterion = 'pay') => ({ criterion, delta: -1, preferenceId, because: 'band is low' });

  it('sends the active preferences and stores the ids sent, the newest done learn run, and adjustments normalised against the ids sent', async () => {
    // A p99 was never sent, and the second pay item of the same preference is a duplicate: both are dropped.
    const s = setup(([a, b]) => ({ breakdown: { ...BD, pay: 12 }, adjustments: [adj(`p${a.id}`), adj('p99', 'skills'), adj(`p${a.id}`), adj(`p${b.id}`, 'culture')] }));
    const [a, b] = s.prefs;
    const res = await score(s.models, s.run);
    expect(s.prompts.score[0]).toContain('Learned preferences');
    expect(s.prompts.score[0]).toContain('Weak pay under 230K');
    expect(s.prompts.score[0]).toContain('Likes small teams');
    expect(s.prompts.score[0]).toContain(`p${a.id}`);
    expect(res.output).toMatchObject({ score: 8, breakdown: { ...BD, pay: 10 } });
    expect(res.output).not.toHaveProperty('adjustments');
    expect(res.output?.learned).toEqual({
      sent: [a.id, b.id],
      runId: s.done.id,
      adjustments: [{ ...adj(`p${a.id}`), preferenceId: a.id }, { ...adj(`p${b.id}`, 'culture'), preferenceId: b.id }],
    });
  });

  describe('learned dealbreakers (rules)', () => {
    const TEXT = 'Post requires C#/.NET as the primary language';
    /** A rule that is rejecting: two jobs the user rated 1 (under the auto-dismiss threshold) back it. */
    const addRule = () => {
      db().update(profile).set({ autoDismissBelow: 5 }).where(eq(profile.id, 1)).run();
      const backers = [0, 1].map((i) => {
        const j = addJob(`https://rule.com/${i}`);
        db().insert(ratingEvents).values({ jobId: j.id, kind: 'score', by: 'user', criterion: 'overall', value: 1, at: new Date() }).run();
        return j.id;
      });
      const row = db().insert(learnedPrefs).values({ text: TEXT, kind: 'dealbreaker', origin: 'learned', jobsJson: backers, createdAt: new Date(), updatedAt: new Date() }).returning().get();
      db().update(learnedPrefs).set({ lineageId: row.id }).where(eq(learnedPrefs.id, row.id)).run();
      return row;
    };
    /** rated jobs and a rule, no preferences; the model's reply is built from the rule's id. */
    const ruleSetup = (reply: (id: number) => object) => {
      rateJobs(5);
      const r = addRule();
      addLearnRun('done');
      const s = scoreSetup({ dealbreakersHit: [], ...reply(r.id) });
      return { ...s, rule: r };
    };
    const spied = async (fn: () => Promise<unknown>) => {
      const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try { await fn(); return { log: log.mock.calls.map((c) => c[0]), warn: warn.mock.calls.map((c) => c[0]) }; } finally { log.mockRestore(); warn.mockRestore(); }
    };
    it('a rule and no prefs: plain path, the prompt has the learned-dealbreakers block and no learned-preferences block, a hit logs learned-rule-hit', async () => {
      const s = ruleSetup((id) => ({ learnedHit: [`d${id}`], dealbreakerWhy: { [`d${id}`]: 'needs C#' } }));
      let res: { output: ScoreOutput | null } | undefined;
      const logs = await spied(async () => { res = await score(s.models, s.run); });
      expect(s.prompts.score[0]).toContain('<learned-dealbreakers>');
      expect(s.prompts.score[0]).toContain(TEXT);
      expect(s.prompts.score[0]).not.toContain('Learned preferences');
      expect(res?.output).toMatchObject({ score: 2, dealbreakersHit: [TEXT], learnedHits: [{ id: s.rule.id, text: TEXT }], dealbreakerWhy: { [`d${s.rule.id}`]: 'needs C#' } });
      expect(res?.output).not.toHaveProperty('learned');
      expect(res?.output).not.toHaveProperty('learnedHit');
      expect(logs.log).toEqual([{ event: 'learned-rule-hit', runId: s.run.id, jobId: s.run.jobId, ruleId: s.rule.id }]);
    });
    it('learnedHit holding rule text: scored, uncapped, learned-hit-malformed logged', async () => {
      const s = ruleSetup(() => ({ learnedHit: TEXT }));
      let res: { output: ScoreOutput | null } | undefined;
      const logs = await spied(async () => { res = await score(s.models, s.run); });
      expect(res?.output).toMatchObject({ score: 8, dealbreakersHit: [] });
      expect(res?.output).not.toHaveProperty('learnedHits');
      expect(logs.warn).toEqual([{ event: 'learned-hit-malformed', runId: s.run.id, jobId: s.run.jobId }]);
      expect(logs.log).toEqual([]);
    });
    it('learnedHit as an ARRAY holding rule text: scored, uncapped, learned-hit-malformed logged', async () => {
      const s = ruleSetup(() => ({ learnedHit: [TEXT] }));
      let res: { output: ScoreOutput | null } | undefined;
      const logs = await spied(async () => { res = await score(s.models, s.run); });
      expect(res?.output).toMatchObject({ score: 8, dealbreakersHit: [] });
      expect(res?.output).not.toHaveProperty('learnedHits');
      expect(logs.warn).toEqual([{ event: 'learned-hit-malformed', runId: s.run.id, jobId: s.run.jobId }]);
    });
    for (const [name, withPref] of [['plain path', false], ['learned path', true]] as const) {
      for (const learnedHit of ['text', ['d9']]) {
        it(`no rules sent (${name}): learnedHit ${JSON.stringify(learnedHit)} logs nothing`, async () => {
          if (withPref) { rateJobs(5); addPref('Likes small teams'); addLearnRun('done'); }
          const s = scoreSetup({ dealbreakersHit: [], learnedHit, adjustments: [] });
          const logs = await spied(async () => { await score(s.models, s.run); });
          expect(logs.warn).toEqual([]);
        });
      }
    }
    it('a rule and a preference: the learned path also reports the rule hit', async () => {
      rateJobs(5);
      const r = addRule();
      addPref('Likes small teams');
      addLearnRun('done');
      const s = scoreSetup({ dealbreakersHit: [], learnedHit: [`d${r.id}`], adjustments: [] });
      let res: { output: ScoreOutput | null } | undefined;
      const logs = await spied(async () => { res = await score(s.models, s.run); });
      expect(s.prompts.score[0]).toContain('Learned preferences');
      expect(res?.output).toMatchObject({ score: 2, dealbreakersHit: [TEXT], learned: { adjustments: [] } });
      expect(logs.log).toEqual([{ event: 'learned-rule-hit', runId: s.run.id, jobId: s.run.jobId, ruleId: r.id }]);
    });
    it('a rule and a preference: a malformed learnedHit is logged on the learned path too', async () => {
      rateJobs(5);
      addRule();
      addPref('Likes small teams');
      addLearnRun('done');
      const s = scoreSetup({ dealbreakersHit: [], learnedHit: [TEXT], adjustments: [] });
      const logs = await spied(async () => { await score(s.models, s.run); });
      expect(logs.warn).toEqual([{ event: 'learned-hit-malformed', runId: s.run.id, jobId: s.run.jobId }]);
    });
  });

  describe('adjustments stay within what the lessons show (R2)', () => {
    /** 5 jobs the user rated pay 4 against the AI's 6 (a bias of -2), so the lessons show pay -2 and nothing else. */
    const biased = () => {
      for (let i = 0; i < 5; i++) {
        const j = addJob(`https://b.com/${i}`);
        db().insert(ratingEvents).values({ jobId: j.id, kind: 'score', by: 'user', criterion: 'pay', value: 4, aiValue: 6, aiScore: 7, at: new Date() }).run();
      }
    };
    const learnedPref = (text: string) =>
      db().insert(learnedPrefs).values({ text, criterion: 'pay', direction: 'lower', origin: 'learned', support: 5, createdAt: new Date(), updatedAt: new Date() }).returning().get();
    const run = (reply: object) => {
      biased();
      const pref = learnedPref('Pay under 230K is weak');
      addLearnRun('done');
      // The model took 3 off pay: 9 -> 6 in the breakdown and 0.6 off the overall.
      const s = scoreSetup({ dealbreakersHit: [], score: 7.4, breakdown: { ...BD, pay: 6 }, adjustments: [{ criterion: 'pay', delta: -3, preferenceId: `p${pref.id}`, because: 'much lower' }], ...reply });
      return { ...s, pref };
    };

    it('a -3 against a -2 bias is cut to -2, and the breakdown and the overall give the 1 back', async () => {
      const s = run({});
      const res = await score(s.models, s.run);
      expect(res.output?.learned?.adjustments).toEqual([{ criterion: 'pay', delta: -2, preferenceId: s.pref.id, because: 'much lower' }]);
      expect(res.output).toMatchObject({ breakdown: { ...BD, pay: 7 }, score: 7.6 });
      expect(s.prompts.score[0]).toContain('pay -2.0');
    });
    it('the learned path records the Home city it read too', async () => {
      db().update(profile).set({ homeCity: 'Austin, TX' }).where(eq(profile.id, 1)).run();
      const s = run({});
      expect((await score(s.models, s.run)).output).toHaveProperty('homeCity', 'Austin, TX');
    });
    it('a cut is logged once with the counts', async () => {
      const logged = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      try {
        const s = run({});
        await score(s.models, s.run);
        expect(logged.mock.calls.map((c) => c[0])).toEqual([{ event: 'learned-capped', runId: s.run.id, jobId: s.run.jobId, asked: 1, kept: 1 }]);
      } finally { logged.mockRestore(); }
    });
    it('a score the cap did not touch logs nothing', async () => {
      const logged = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      try {
        const s = run({ adjustments: [] });
        await score(s.models, s.run);
        expect(logged).not.toHaveBeenCalled();
      } finally { logged.mockRestore(); }
    });
    it('a criterion the lessons show nothing on, or one the wrong way, is not moved', async () => {
      const s = run({ adjustments: [{ criterion: 'culture', delta: -1, preferenceId: 'PREF', because: 'x' }, { criterion: 'pay', delta: 1, preferenceId: 'PREF', because: 'wrong way' }] });
      const res = await score(s.models, s.run);
      expect(res.output?.learned?.adjustments).toEqual([]);
    });
    it('a preference the candidate wrote is theirs: its adjustment is not cut', async () => {
      biased();
      const own = db().insert(learnedPrefs).values({ text: 'Pay matters a lot', origin: 'user', createdAt: new Date(), updatedAt: new Date() }).returning().get();
      addLearnRun('done');
      const s = scoreSetup({ dealbreakersHit: [], score: 7.4, breakdown: { ...BD, pay: 6 }, adjustments: [{ criterion: 'pay', delta: -3, preferenceId: `p${own.id}`, because: 'mine' }] });
      const res = await score(s.models, s.run);
      expect(res.output?.learned?.adjustments).toMatchObject([{ delta: -3 }]);
      expect(res.output).toMatchObject({ breakdown: { pay: 6 }, score: 7.4 });
    });
  });

  // JobsService.run reads these to tell a Re-score made while this score runs from a duplicate.
  it('notes the learned inputs it read while its call is out, sees a preference deleted under it, and forgets them when done', async () => {
    const s = setup(([a]) => ({ breakdown: BD, adjustments: [adj(`p${a.id}`)] }));
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const held = { ...s.models, score: () => { const m = s.models.score() as MockLanguageModelV4; const g = m.doGenerate.bind(m); m.doGenerate = async (o) => { await gate; return g(o); }; return m; } } as Models;
    const p = score(held, s.run);
    await new Promise((r) => setTimeout(r, 20));
    expect(scoreInputsChanged(handle, s.run)).toBe(false);
    db().update(learnedPrefs).set({ state: 'deleted' }).where(eq(learnedPrefs.id, s.prefs[0].id)).run();
    expect(scoreInputsChanged(handle, s.run)).toBe(true);
    release();
    await p;
    expect(scoreInputsChanged(handle, s.run)).toBe(false); // forgotten: not noted reads as unchanged
  });

  it('forgets the inputs when its call fails too', async () => {
    const s = setup({ breakdown: BD });
    const failing = { ...s.models, score: () => new MockLanguageModelV4({ modelId: 'x', doGenerate: async () => { throw new Error('boom'); } }) } as Models;
    await expect(score(failing, s.run)).rejects.toThrow();
    db().update(learnedPrefs).set({ state: 'deleted' }).where(eq(learnedPrefs.id, s.prefs[0].id)).run();
    expect(scoreInputsChanged(handle, s.run)).toBe(false);
  });

  it('the dealbreaker cap still applies with preferences sent: a 9 that hits a profile chip is stored as 2, adjustments kept', async () => {
    const s = setup(([a]) => ({ score: 9, breakdown: BD, dealbreakersHit: [' onsite 5 days '], adjustments: [adj(`p${a.id}`)] }));
    const res = await score(s.models, s.run, { dealbreakers: ['Onsite 5 days'] });
    expect(s.prompts.score[0]).toContain('Learned preferences');
    expect(res.output).toMatchObject({ score: 2, dealbreakersHit: ['onsite 5 days'] });
    expect(res.output?.learned?.adjustments).toEqual([{ ...adj(`p${s.prefs[0].id}`), preferenceId: s.prefs[0].id }]);
  });

  it('I3: with 4 rated jobs the prompt is plain and the output has no learned, whatever the model returns', async () => {
    const s = setup({ adjustments: [adj('p1')], learned: { sent: [1], runId: 1, adjustments: [] } }, 4);
    const res = await score(s.models, s.run);
    expect(s.prompts.score[0]).not.toContain('Learned preferences');
    expect(s.prompts.score[0]).not.toContain('Weak pay under 230K');
    expect(res.output).toMatchObject({ score: 8 });
    expect(res.output).not.toHaveProperty('learned');
    expect(res.output).not.toHaveProperty('adjustments');
  });

  it.each([
    ['the switch is off', () => db().update(profile).set({ useLearned: false }).where(eq(profile.id, 1)).run()],
    ['the job has no_adjust', (jobId: number) => db().update(jobs).set({ noAdjust: true }).where(eq(jobs.id, jobId)).run()],
  ])('I12: when %s the prompt is plain and the output has no learned', async (_l, turnOff) => {
    const s = setup({});
    turnOff(s.jobId);
    const res = await score(s.models, s.run);
    expect(s.prompts.score[0]).not.toContain('Learned preferences');
    expect(res.output).not.toHaveProperty('learned');
  });

  it('one malformed adjustment item is dropped, not the whole score: the score is stored with the good one', async () => {
    const s = setup(([a]) => ({ breakdown: BD, adjustments: [adj(`p${a.id}`), { ...adj(`p${a.id}`, 'vibe') }, { criterion: 'pay', delta: 'lots' }, 'pay', null] }));
    const res = await score(s.models, s.run);
    expect(res.output).toMatchObject({ score: 8, breakdown: BD });
    expect(res.output?.learned?.adjustments).toEqual([{ ...adj(`p${s.prefs[0].id}`), preferenceId: s.prefs[0].id }]);
  });

  it('a reply without a breakdown keeps no adjustments, and still records what was sent', async () => {
    const s = setup({ breakdown: undefined, adjustments: [adj('p1')] });
    const res = await score(s.models, s.run);
    expect(res.output?.learned).toEqual({ sent: s.prefs.map((p) => p.id), runId: s.done.id, adjustments: [] });
  });

  it('I15: a preference deleted while the call runs is still in sent, and its adjustment is kept', async () => {
    const s = setup({});
    const [a] = s.prefs;
    const models = { ...s.models, score: () => new MockLanguageModelV4({
      modelId: 'scripted',
      doGenerate: async () => {
        db().update(learnedPrefs).set({ state: 'deleted' }).where(eq(learnedPrefs.id, a.id)).run();
        addLearnRun('done');
        return {
          content: [{ type: 'text', text: JSON.stringify({ score: 8, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], breakdown: BD, adjustments: [adj(`p${a.id}`)] }) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } },
          warnings: [],
        };
      },
    }) } as Models;
    const res = await score(models, s.run);
    expect(res.output?.learned).toEqual({ sent: s.prefs.map((p) => p.id), runId: s.done.id, adjustments: [{ ...adj(`p${a.id}`), preferenceId: a.id }] });
  });

  // the switch is read once, when the prompt is built (I15); flipping it during the call changes neither what was sent nor the shape.
  it.each([
    ['off while a learned call runs: the output still records what was sent', true, false],
    ['on while a plain call runs: the output stays plain', false, true],
  ])('I15: the switch flipped %s', async (_l, before, during) => {
    const s = setup({});
    const [a] = s.prefs;
    db().update(profile).set({ useLearned: before }).where(eq(profile.id, 1)).run();
    const models = { ...s.models, score: () => new MockLanguageModelV4({
      modelId: 'scripted',
      doGenerate: async () => {
        db().update(profile).set({ useLearned: during }).where(eq(profile.id, 1)).run();
        return {
          content: [{ type: 'text', text: JSON.stringify({ score: 8, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], breakdown: BD, adjustments: [adj(`p${a.id}`)] }) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } },
          warnings: [],
        };
      },
    }) } as Models;
    const res = await score(models, s.run);
    expect(db().select().from(profile).get()?.useLearned).toBe(during);
    if (before) expect(res.output?.learned).toEqual({ sent: s.prefs.map((p) => p.id), runId: s.done.id, adjustments: [{ ...adj(`p${a.id}`), preferenceId: a.id }] });
    else expect(res.output).not.toHaveProperty('learned');
  });
});

describe('match', () => {
  const post = (title: string): ParseOutput => ({ ...PARSE, positionTitle: title });
  let n = 0;
  const seed = (title: string, o: Partial<typeof jobs.$inferInsert> = {}, url = `https://x.com/m/${++n}`) => {
    const j = addJob(url); // url_key is unique: two jobs may share a title
    if (Object.keys(o).length) db().update(jobs).set(o).where(eq(jobs.id, j.id)).run();
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(post(title)) });
    return j.id;
  };
  const go = async (verdicts: Record<string, unknown>) => judgeFor(seed('Staff Eng Me'), verdicts);
  const judgeFor = async (me: number, verdicts: Record<string, unknown>, before?: () => unknown) => {
    before?.();
    const { models, prompts } = scripted({ match: { verdict: 'different', reason: 'r' } });
    const asked: string[] = [];
    models.match = () => new MockLanguageModelV4({ modelId: 'haiku', doGenerate: async (o) => {
      const b = /POST B:\n([\s\S]*)/.exec(JSON.parse(JSON.stringify(o.prompt))[0].content[0].text)![1];
      const title = JSON.parse(b).title as string;
      asked.push(title);
      const v = verdicts[title] ?? { verdict: 'different', reason: 'r' };
      if (v instanceof Error) throw v;
      return { content: [{ type: 'text', text: JSON.stringify(v) }], finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } }, warnings: [] };
    } });
    const h = handlers({ handle, reader: new FakeReader(), models, now: () => Date.now() });
    const run = addRun(me, 'match');
    return { me, asked, prompts, res: await h.match(run, { signal: live() }) };
  };

  const looksOf = (res: { output: unknown }) => (res.output as MatchPass).looks;
  const idsOf = (res: { output: unknown }) => looksOf(res).map((l) => l.id);
  const verdictsOf = (res: { output: unknown }) => looksOf(res).map((l) => l.verdict);
  const applied = (id: number) => db().insert(statusEvents).values({ jobId: id, fromStatus: 'ingested', toStatus: 'applied', at: new Date() }).run();
  const doneMatch = (jobId: number, looks: Look[]) => addRun(jobId, 'match', { state: 'done', outputJson: JSON.stringify({ copyOf: null, checked: [], failed: false, looks }) });
  const knownFor = (me: number, owner: number) => {
    const url = db().select().from(jobs).where(eq(jobs.id, me)).get()!.url;
    db().insert(jobPosts).values({ jobId: owner, url, urlKey: url, site: 'Board', employer: false, confidence: 82, createdAt: new Date(Date.now() - 60_000) }).run();
    db().update(jobs).set({ createdAt: new Date() }).where(eq(jobs.id, me)).run();
  };

  type Call = { title: string; signal: AbortSignal; ok(v?: object): void; fail(e: unknown): void };
  const reply = (v: object) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v) }], finishReason: { unified: 'stop' as const, raw: 'stop' }, usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } }, warnings: [] });
  /** A judge whose calls are parked until the test settles them. `deaf`: an abort does not settle the call (the test does). */
  const held = (deaf: string[] = []) => {
    const calls: Call[] = [];
    const st = { calls, inFlight: 0, max: 0 };
    const { models } = scripted();
    models.match = () => new MockLanguageModelV4({ modelId: 'haiku', doGenerate: ({ prompt, abortSignal }) => new Promise((res, rej) => {
      const title = JSON.parse(/POST B:\n([\s\S]*)/.exec(JSON.parse(JSON.stringify(prompt))[0].content[0].text)![1]).title as string;
      st.max = Math.max(st.max, ++st.inFlight);
      let open = true;
      const end = (fn: () => void) => { if (!open) return; open = false; st.inFlight--; fn(); };
      const call: Call = { title, signal: abortSignal!, ok: (v = { verdict: 'different', reason: 'r' }) => end(() => res(reply(v))), fail: (e) => end(() => rej(e)) };
      calls.push(call);
      if (!deaf.includes(title)) abortSignal?.addEventListener('abort', () => call.fail(abortSignal.reason), { once: true });
    }) });
    return { st, models };
  };
  const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
  /** `me` plus `count` other-title looks ('Role 0'...), a match started on held calls. Calls start newest first. */
  const start = async (count: number, o: { deaf?: string[]; signal?: AbortSignal } = {}) => {
    const me = seed('Staff Eng Me');
    const ids = Array.from({ length: count }, (_, i) => seed(`Role ${i}`));
    const { st, models } = held(o.deaf);
    const progress = new MatchProgress();
    const ctl = new AbortController();
    const run = addRun(me, 'match');
    const done = { settled: false };
    const p = handlers({ handle, reader: new FakeReader(), models, now: () => Date.now(), progress }).match(run, { signal: o.signal ?? ctl.signal });
    void p.catch(() => undefined).finally(() => { done.settled = true; });
    await flush();
    return { me, ids, st, progress, ctl, run, p, done };
  };
  const quota = () => new APICallError({ message: 'm', url: 'u', requestBodyValues: {}, data: { errorKind: 'rate_limit' } });
  const logged = () => {
    const spies = [vi.spyOn(Logger.prototype, 'log'), vi.spyOn(Logger.prototype, 'warn')].map((s) => s.mockImplementation(() => undefined));
    return {
      of: (event: string) => spies.flatMap((s) => s.mock.calls.map((c) => c[0] as Record<string, unknown>)).filter((l) => l.event === event),
      restore: () => spies.forEach((s) => s.mockRestore()),
    };
  };

  it('I2: judges every look once; output lists each look in order, without its parse', async () => {
    const [t1, t2] = [seed('Staff Eng Me'), seed('Staff Eng Me')];
    const others = Array.from({ length: 5 }, (_, i) => seed(`Role ${i}`));
    applied(others[0]);
    const { asked, res } = await go({ 'Role 4': { verdict: 'same', reason: 's', confidence: 90 }, 'Role 2': { verdict: 'unsure', reason: 'u' } });
    expect([...asked].sort()).toEqual(['Role 0', 'Role 1', 'Role 2', 'Role 3', 'Role 4', 'Staff Eng Me', 'Staff Eng Me']);
    const order = [t1, t2, others[0], others[4], others[3], others[2], others[1]];
    expect(idsOf(res)).toEqual(order);
    expect((res.output as MatchPass).checked).toEqual(order);
    expect(looksOf(res)[3]).toEqual({ id: others[4], exact: false, via: 'ai', verdict: 'same', reason: 's', confidence: 90 });
    expect(looksOf(res)[0]).toEqual({ id: t1, exact: true, via: 'title', verdict: 'different', reason: 'r' });
    expect(looksOf(res).some((l) => 'post' in l)).toBe(false);
    expect(res.output).not.toHaveProperty('capped');
    expect(res.model).toBe('haiku');
  });

  it('13 look-alikes: 12 are judged and the output says capped', async () => {
    for (let i = 0; i < 13; i++) seed(`Role ${i}`);
    const { asked, res } = await go({});
    expect([asked.length, (res.output as MatchPass).capped]).toEqual([12, true]);
  });

  it('I3: never more than 3 calls in flight', async () => {
    const { st, p } = await start(7);
    expect([st.inFlight, st.calls.length]).toEqual([JUDGE_PAR, 3]);
    for (let i = 0; i < 7; i++) {
      st.calls[i].ok();
      await flush();
      expect(st.inFlight).toBe(Math.min(3, 6 - i));
    }
    await p;
    expect([st.max, st.calls.length]).toEqual([3, 7]);
  });

  it('a non-pause failure is that look null; the rest are judged', async () => {
    const ids = Array.from({ length: 6 }, (_, i) => seed(`Role ${i}`));
    const { asked, res } = await go({ 'Role 5': new Error('boom'), 'Role 2': new Error('bang') });
    expect(asked).toHaveLength(6);
    expect(idsOf(res)).toEqual([...ids].reverse());
    expect(verdictsOf(res)).toEqual([null, 'different', 'different', null, 'different', 'different']);
    expect((res.output as MatchPass).checked).toEqual([ids[4], ids[3], ids[1], ids[0]]);
  });

  it('every call failing: all looks null, nothing checked, no model', async () => {
    seed('Role A');
    seed('Role B');
    const { res } = await go({ 'Role A': new Error('boom'), 'Role B': new Error('boom') });
    expect([verdictsOf(res), (res.output as MatchPass).checked, 'model' in res]).toEqual([[null, null], [], false]);
  });

  it('I4: a pause on one aborts the held siblings, waits for all to settle, and rethrows the pause', async () => {
    const l = logged();
    // Role 3 and Role 2 ignore the abort, so the test decides when they settle.
    const { st, p, done, progress, run } = await start(5, { deaf: ['Role 3', 'Role 2'] });
    expect(st.calls.map((c) => c.title)).toEqual(['Role 4', 'Role 3', 'Role 2']);
    const pause = quota();
    st.calls[0].fail(pause);
    await flush();
    expect([st.calls[1].signal.aborted, st.calls[2].signal.aborted, done.settled]).toEqual([true, true, false]);
    expect(progress.get(run.id)).toBeDefined();
    st.calls[1].ok(); // a sibling that still succeeds must start nothing new
    await flush();
    expect(done.settled).toBe(false);
    st.calls[2].fail(new Error('late'));
    await expect(p).rejects.toBe(pause);
    expect(st.calls).toHaveLength(3);
    expect(progress.get(run.id)).toBeUndefined();
    expect(l.of('match-aborted')).toEqual([{ event: 'match-aborted', jobId: run.jobId, runId: run.id, cause: 'ai_quota', inFlight: 2, ms: expect.any(Number) }]);
    expect(l.of('match-failed')).toEqual([]);
    l.restore();
  });

  it('supersede: aborting the run signal aborts every call and rethrows its reason', async () => {
    const l = logged();
    const { st, p, ctl, progress, run } = await start(5);
    const reason = new Error('Superseded');
    ctl.abort(reason);
    await expect(p).rejects.toBe(reason);
    expect(st.calls.map((c) => c.signal.aborted)).toEqual([true, true, true]);
    expect(progress.get(run.id)).toBeUndefined();
    expect(l.of('match-failed')).toEqual([]);
    l.restore();
  });

  it('a supersede after a pause rethrows the abort, not the sibling pause', async () => {
    const { st, p, ctl } = await start(3, { deaf: ['Role 1'] });
    st.calls[0].fail(quota());
    await flush();
    const reason = new Error('Superseded');
    ctl.abort(reason);
    st.calls[1].ok();
    await expect(p).rejects.toBe(reason);
  });

  it('a run already superseded starts no call', async () => {
    const reason = new Error('Superseded');
    const { st, p } = await start(2, { signal: AbortSignal.abort(reason) });
    await expect(p).rejects.toBe(reason);
    expect(st.calls).toEqual([]);
  });

  it('Check again re-judges the failed looks only', async () => {
    const [a, b] = [seed('Role A'), seed('Role B')];
    const me = seed('Staff Eng Me');
    const l = logged();
    const { asked, res } = await judgeFor(me, {}, () => doneMatch(me, [
      { id: a, exact: false, via: 'ai', verdict: 'same', reason: 'kept', confidence: 91 },
      { id: b, exact: false, via: 'ai', verdict: null },
    ]));
    expect(asked).toEqual(['Role B']);
    expect(looksOf(res)).toEqual([
      { id: b, exact: false, via: 'ai', verdict: 'different', reason: 'r' },
      { id: a, exact: false, via: 'ai', verdict: 'same', reason: 'kept', confidence: 91 },
    ]);
    expect((res.output as MatchPass).checked).toEqual([b, a]);
    expect(l.of('match-start')).toMatchObject([{ toJudge: 1, reused: 1 }]);
    l.restore();
  });

  it('nothing left to judge: the reused verdicts, no call, no model', async () => {
    const a = seed('Role A');
    const me = seed('Staff Eng Me');
    const { asked, res } = await judgeFor(me, {}, () => doneMatch(me, [{ id: a, exact: false, via: 'ai', verdict: 'unsure' }]));
    expect([asked, verdictsOf(res), 'model' in res]).toEqual([[], ['unsure'], false]);
  });

  it('a done match before the newest read is not reused', async () => {
    const a = seed('Role A');
    const me = seed('Staff Eng Me');
    const { asked } = await judgeFor(me, {}, () => {
      doneMatch(me, [{ id: a, exact: false, via: 'ai', verdict: 'same' }]);
      addRun(me, 'read', { state: 'done', outputJson: JSON.stringify(post('Staff Eng Me')) });
    });
    expect(asked).toEqual(['Role A']);
  });

  it('a match that did not finish is not reused', async () => {
    const a = seed('Role A');
    const me = seed('Staff Eng Me');
    const { asked } = await judgeFor(me, {}, () => addRun(me, 'match', { state: 'failed', outputJson: JSON.stringify({ copyOf: null, checked: [], failed: false, looks: [{ id: a, exact: false, via: 'ai', verdict: 'same' }] }) }));
    expect(asked).toEqual(['Role A']);
  });

  it('a verdict from a post that is no longer known is judged again', async () => {
    const a = seed('Role A');
    const me = seed('Staff Eng Me');
    const { asked } = await judgeFor(me, {}, () => doneMatch(me, [{ id: a, exact: false, via: 'post', verdict: 'same' }]));
    expect(asked).toEqual(['Role A']);
  });

  it('known post: first look, no AI call for it; alone it returns no model key', async () => {
    const owner = seed('Role P');
    const me = seed('Staff Eng Me');
    knownFor(me, owner);
    const l = logged();
    // An older AI verdict on the owner never replaces the post's own.
    const { asked, res } = await judgeFor(me, {}, () => doneMatch(me, [{ id: owner, exact: false, via: 'ai', verdict: 'different' }]));
    expect(asked).toEqual([]);
    expect(looksOf(res)).toEqual([{ id: owner, exact: false, via: 'post', verdict: 'same', confidence: 82, reason: expect.stringMatching(/^Research found/), foundAt: expect.any(String) }]);
    expect('model' in res).toBe(false);
    expect(l.of('known-post')).toEqual([{ event: 'known-post', jobId: me, runId: expect.any(Number), owner, confidence: 82, ms: expect.any(Number) }]);
    l.restore();
  });

  it('known post with 2 AI looks: 3 looks and a model', async () => {
    const owner = seed('Role P');
    const [a, b] = [seed('Role A'), seed('Role B')];
    const me = seed('Staff Eng Me');
    knownFor(me, owner);
    const { asked, res } = await judgeFor(me, {});
    expect([...asked].sort()).toEqual(['Role A', 'Role B']);
    expect([idsOf(res), res.model]).toEqual([[owner, b, a], 'haiku']);
  });

  it('a known post and a flag on another job: both looks, post first', async () => {
    const x = seed('Staff Eng Me');
    const owner = seed('Role P');
    const me = seed('Staff Eng Me', { duplicateOf: x });
    knownFor(me, owner);
    const { res } = await judgeFor(me, {});
    expect(idsOf(res)).toEqual([owner, x]);
  });

  it('progress: set before the first call, updated per verdict, dropped at the end', async () => {
    const { ids, st, p, progress, run } = await start(2);
    expect(progress.get(run.id)).toEqual([ids[1], ids[0]].map((id) => ({ id, exact: false, via: 'ai', verdict: null })));
    st.calls[0].ok({ verdict: 'same', reason: 's' });
    await flush();
    expect(progress.get(run.id)!.map((l) => l.verdict)).toEqual(['same', null]);
    st.calls[1].ok();
    await p;
    expect(progress.get(run.id)).toBeUndefined();
  });

  it("a stale claim's update and drop leave the new claim's entry", () => {
    const progress = new MatchProgress();
    const [oldClaim, newClaim] = [live(), live()];
    const look = (id: number): Look[] => [{ id, exact: false, via: 'ai', verdict: null }];
    progress.set(1, oldClaim, look(1));
    progress.set(2, oldClaim, look(9));
    progress.set(1, newClaim, look(2));
    progress.update(1, oldClaim, look(3));
    progress.drop(1, oldClaim);
    expect(progress.get(1)).toEqual(look(2));
    progress.update(1, newClaim, look(4));
    expect(progress.get(1)).toEqual(look(4));
    progress.drop(1, newClaim);
    expect([progress.get(1), progress.get(2)]).toEqual([undefined, look(9)]);
  });

  it('logs: match-start, then match-verdict and match-failed with runId and ms', async () => {
    const [a, b] = [seed('Role A'), seed('Role B')];
    const l = logged();
    const { me } = await go({ 'Role B': new Error('boom') });
    const runId = db().select().from(runs).where(and(eq(runs.jobId, me), eq(runs.kind, 'match'))).get()!.id;
    expect(l.of('match-start')).toEqual([{ event: 'match-start', jobId: me, runId, ids: [b, a], toJudge: 2, reused: 0, capped: false }]);
    expect(l.of('match-verdict')).toMatchObject([{ jobId: me, runId, otherId: a, verdict: 'different', ms: expect.any(Number) }]);
    expect(l.of('match-failed')).toMatchObject([{ jobId: me, runId, otherId: b, error: 'boom', ms: expect.any(Number) }]);
    expect(l.of('known-post')).toEqual([]);
    l.restore();
  });

  it.each([
    ['ai_auth', new LoadAPIKeyError({ message: 'not logged in' })],
    ['ai_quota', new APICallError({ message: 'm', url: 'u', requestBodyValues: {}, data: { errorKind: 'rate_limit' } })],
    ['ai_billing', new APICallError({ message: 'm', url: 'u', requestBodyValues: {}, data: { errorKind: 'billing_error' } })],
    ['ai_config', new APICallError({ message: 'm', url: 'u', requestBodyValues: {}, data: { errorKind: 'model_not_found' } })],
    ['ai_cli_missing', new APICallError({ message: 'm', url: 'u', requestBodyValues: {}, data: { code: 'ENOENT' } })],
  ])('a failure that pauses Claude (%s) is rethrown, never failed:true', async (kind, e) => {
    expect(classify(e)).toBe(kind);
    seed('Role A');
    await expect(go({ 'Role A': e })).rejects.toBe(e);
  });

  it('no company key (placeholder employer), or a missing key, asks nobody', async () => {
    const other = addJob('https://x.com/m/nokey-other'); // also keyless: a null key must never match a null key
    addRun(other.id, 'read', { state: 'done', outputJson: JSON.stringify({ ...PARSE, companyName: 'Confidential', positionTitle: 'Role A' }) });
    const me = addJob('https://x.com/m/nokey');
    addRun(me.id, 'read', { state: 'done', outputJson: JSON.stringify({ ...PARSE, companyName: 'Confidential', positionTitle: 'Staff Eng Me' }) });
    const { models } = scripted();
    let n = 0;
    models.match = () => { n++; return fakeModels().match(); };
    const res = await handlers({ handle, reader: new FakeReader(), models, now: () => Date.now() }).match(addRun(me.id, 'match'), { signal: live() });
    expect([n, res.output]).toEqual([0, { looks: [], checked: [] }]);
  });

  it('another company is never a candidate', async () => {
    seed('Role A', {});
    const o = addJob('https://x.com/m/other');
    addRun(o.id, 'read', { state: 'done', outputJson: JSON.stringify({ ...PARSE, companyName: 'Globex', positionTitle: 'Role Z' }) });
    const { asked } = await go({});
    expect(asked).toEqual(['Role A']);
  });

  it('a dismissed pair (either way round) and a job flagged as a copy of this one are never asked', async () => {
    const me = seed('Staff Eng Me');
    const [a, b, c] = [seed('Role A'), seed('Role B'), seed('Role C')];
    db().update(jobs).set({ notDuplicates: [a] }).where(eq(jobs.id, me)).run();
    db().update(jobs).set({ notDuplicates: [me] }).where(eq(jobs.id, b)).run();
    db().update(jobs).set({ duplicateOf: me }).where(eq(jobs.id, c)).run();
    const { models } = scripted();
    let n = 0;
    models.match = () => { n++; return fakeModels().match(); };
    const res = await handlers({ handle, reader: new FakeReader(), models, now: () => Date.now() }).match(addRun(me, 'match'), { signal: live() });
    expect([n, res.output]).toEqual([0, { looks: [], checked: [] }]);
  });

  it('a folded link is asked about once, as its root', async () => {
    const R = seed('Role A');
    const L = seed('Role A', { status: 'done', outcome: 'Abandoned', duplicateOf: R }); // another post of R, folded into it
    db().insert(statusEvents).values({ jobId: L, fromStatus: 'initialized', toStatus: 'done', outcome: 'Abandoned', at: new Date() }).run();
    const { asked, res } = await go({});
    expect([asked, idsOf(res)]).toEqual([['Role A'], [R]]);
  });

  it('the candidates are keyed from one runs read, not one per same-company job', async () => {
    const reads = async (others: number) => {
      const me = seed('Staff Eng Me');
      for (let i = 0; i < others; i++) seed(`Role ${others}-${i}`);
      const { models } = scripted({ match: { verdict: 'different', reason: 'r' } });
      const h = handlers({ handle, reader: new FakeReader(), models, now: () => Date.now() });
      const run = addRun(me, 'match');
      const spy = vi.spyOn(handle.sqlite, 'prepare');
      await h.match(run, { signal: live() });
      const n = spy.mock.calls.filter(([q]) => /from "runs"/.test(String(q))).length;
      spy.mockRestore();
      return n;
    };
    const few = await reads(2);
    expect(await reads(8)).toBe(few);
  });

  describe('two postings on one ATS board are never judged', () => {
    const applied = (id: number) => db().insert(statusEvents).values({ jobId: id, fromStatus: 'ingested', toStatus: 'applied', at: new Date() }).run();
    const run = async (meUrl: string, others: [string, string][]) => {
      const me = seed('Staff Eng Me', {}, meUrl);
      const ids = others.map(([t, u]) => seed(t, {}, u));
      ids.forEach(applied);
      const { models } = scripted({ match: { verdict: 'different', reason: 'r' } });
      const asked: string[] = [];
      models.match = () => new MockLanguageModelV4({ modelId: 'haiku', doGenerate: async (o) => {
        asked.push(JSON.parse(/POST B:\n([\s\S]*)/.exec(JSON.parse(JSON.stringify(o.prompt))[0].content[0].text)![1]).title);
        const same = asked.at(-1) === 'Role LI';
        return { content: [{ type: 'text', text: JSON.stringify({ verdict: same ? 'same' : 'different', reason: 'r' }) }], finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } }, warnings: [] };
      } });
      const res = await handlers({ handle, reader: new FakeReader(), models, now: () => Date.now() }).match(addRun(me, 'match'), { signal: live() });
      return { asked, res, ids };
    };

    it('Ashby, same board, different ids: the judge is not called', async () => {
      const { asked, res } = await run('https://jobs.ashbyhq.com/trm-labs/aaa', [['Role A', 'https://jobs.ashbyhq.com/TRM-Labs/bbb']]);
      expect([asked, res.output]).toEqual([[], { looks: [], checked: [] }]);
    });

    it('Greenhouse: boards. and job-boards. are one ATS', async () => {
      const { asked } = await run('https://boards.greenhouse.io/acme/jobs/1', [['Role A', 'https://job-boards.greenhouse.io/acme/jobs/2']]);
      expect(asked).toEqual([]);
    });

    it('Lever, same board, different ids: not judged', async () => {
      expect((await run('https://jobs.lever.co/acme/1', [['Role A', 'https://jobs.lever.co/acme/2']])).asked).toEqual([]);
    });

    it('control: another board, or another ATS, is still judged', async () => {
      expect((await run('https://jobs.ashbyhq.com/a/1', [['Role A', 'https://jobs.ashbyhq.com/b/2']])).asked).toEqual(['Role A']);
      // The first arm's job has this one's title, so it is asked too.
      expect((await run('https://jobs.ashbyhq.com/c/1', [['Role B', 'https://www.linkedin.com/jobs/view/2']])).asked).toEqual(['Staff Eng Me', 'Role B', 'Role A']);
    });

    it('ids that differ only in letter case are not two postings: the judge is still called', async () => {
      expect((await run('https://jobs.ashbyhq.com/trm/AbC', [['Role A', 'https://jobs.ashbyhq.com/trm/abc']])).asked).toEqual(['Role A']);
    });

    it('same-board candidates are dropped before the cap of 12: 13 newer ones never crowd out the LinkedIn one', async () => {
      const others: [string, string][] = [['Role LI', 'https://www.linkedin.com/jobs/view/77']];
      for (let i = 0; i < 13; i++) others.push([`Role S${i}`, `https://jobs.ashbyhq.com/capb/s${i}`]);
      const { asked, res, ids } = await run('https://jobs.ashbyhq.com/capb/me', others);
      expect(asked).toEqual(['Role LI']);
      expect(res.output).toMatchObject({ checked: [ids[0]] });
    });

    it('multi-candidate: the same-board one is skipped, the LinkedIn one is judged', async () => {
      const { asked, res, ids } = await run('https://jobs.ashbyhq.com/a/1', [['Role LI', 'https://www.linkedin.com/jobs/view/9'], ['Role A', 'https://jobs.ashbyhq.com/a/2']]);
      expect(asked).toEqual(['Role LI']);
      expect(res.output).toMatchObject({ looks: [{ id: ids[0], verdict: 'same' }], checked: [ids[0]] });
    });
  });

  it('control for the dismissed-pair test: three same-company jobs, none dismissed, are each asked', async () => {
    const me = seed('Staff Eng Me');
    for (const t of ['Role A', 'Role B', 'Role C']) seed(t);
    const { models } = scripted({ match: { verdict: 'different', reason: 'r' } });
    const res = await handlers({ handle, reader: new FakeReader(), models, now: () => Date.now() }).match(addRun(me, 'match'), { signal: live() });
    expect((res.output as { checked: number[] }).checked).toHaveLength(3);
  });
});

describe('screen', () => {
  const FULL = PROFILE({ dealbreakers: ['Onsite 5 days'] });
  const withRead = () => {
    const j = addJob();
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify({ ...PARSE, companyName: 'Old Co' }) });
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) });
    return j;
  };

  it('prompts with the newest done read and the profile, and returns the verdict', async () => {
    const { models, prompts } = scripted({ screen: { obviousMisfit: true, reason: 'Sales role.' } });
    const j = withRead();
    const res = await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).screen(addRun(j.id, 'screen'), { signal: live(), profile: FULL });
    expect(res).toMatchObject({ output: { obviousMisfit: true, reason: 'Sales role.' }, model: 'scripted' });
    for (const s of ['Initech', 'cv', 'Onsite 5 days']) expect(prompts.screen[0]).toContain(s);
    expect(prompts.screen[0]).not.toContain('Old Co');
  });

  it.each([
    ['empty', { version: 1, prefsJson: '{}', resumeText: null, linkedinText: null }],
    ['missing', undefined],
  ])('a %s profile makes no AI call and finishes with no verdict (research follows)', async (_l, profile) => {
    const { models, prompts } = scripted();
    const j = withRead();
    expect(await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).screen(addRun(j.id, 'screen'), { signal: live(), profile })).toEqual({ output: null });
    expect(prompts.screen).toEqual([]);
  });

  it('a failing AI call is logged and finishes with no verdict, never failing the job', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { models } = scripted({ screen: new Error('claude exited 1') });
    const j = withRead();
    expect(await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).screen(addRun(j.id, 'screen'), { signal: live(), profile: FULL })).toEqual({ output: null });
    expect(warn.mock.calls[0][0]).toMatch(new RegExp(`job ${j.id}.*claude exited 1`));
    warn.mockRestore();
  });

  // The queue pauses Claude on these kinds (AI_PAUSE), as for every other step; swallowing them would mark each queued check done with
  // no verdict, so a probe never re-paused.
  it.each([
    ['ai_auth', new LoadAPIKeyError({ message: 'not logged in' })],
    ['ai_quota', new APICallError({ message: 'm', url: 'u', requestBodyValues: {}, data: { errorKind: 'rate_limit' } })],
    ['ai_billing', new APICallError({ message: 'm', url: 'u', requestBodyValues: {}, data: { errorKind: 'billing_error' } })],
    ['ai_config', new APICallError({ message: 'm', url: 'u', requestBodyValues: {}, data: { errorKind: 'model_not_found' } })],
    ['ai_cli_missing', new APICallError({ message: 'm', url: 'u', requestBodyValues: {}, data: { code: 'ENOENT' } })],
  ])('a failure that pauses Claude (%s) is rethrown, not swallowed', async (kind, e) => {
    expect(classify(e)).toBe(kind);
    const { models } = scripted({ screen: e });
    const j = withRead();
    await expect(handlers({ handle, now: Date.now, reader: new FakeReader(), models }).screen(addRun(j.id, 'screen'), { signal: live(), profile: FULL })).rejects.toBe(e);
  });

  it('a missing read is also no verdict, not a failure', async () => {
    const { models, prompts } = scripted();
    const j = addJob();
    expect(await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).screen(addRun(j.id, 'screen'), { signal: live(), profile: FULL })).toEqual({ output: null });
    expect(prompts.screen).toEqual([]);
  });

  it('an aborted run (superseded) rethrows its reason so the queue sees the abort', async () => {
    const slow = { ...fakeModels(), screen: () => new MockLanguageModelV4({ doGenerate: ({ abortSignal }) => new Promise((_, rej) => abortSignal?.addEventListener('abort', () => rej(abortSignal.reason))) }) } as Models;
    const j = withRead();
    const ctl = new AbortController();
    const p = handlers({ handle, now: Date.now, reader: new FakeReader(), models: slow }).screen(addRun(j.id, 'screen'), { signal: ctl.signal, profile: FULL });
    const reason = new Error('Superseded');
    setTimeout(() => ctl.abort(reason), 5);
    await expect(p).rejects.toBe(reason);
  });

  it.each([
    ['a client that is not an object', { client: 5, companyKey: 'x' }],
    ['facts that are not a list', { client: null, facts: 'many' }],
    ['an old shape with a fact of no known topic', { facts: [{ key: 'bogus', value: 'v', sources: [], vsPost: 'confirmed' }] }],
    ['an old shape whose facts are not objects', { facts: [1, 2] }],
    ['a list', []],
    ['a string', 'research'],
    ['null', null],
  ])('score with valid JSON of the wrong shape (%s) fails with the same plain message', async (_l, output) => {
    const { models, prompts } = scripted();
    const j = addJob();
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) });
    addRun(j.id, 'research', { state: 'done', outputJson: JSON.stringify(output) });
    await expect(handlers({ handle, now: Date.now, reader: new FakeReader(), models }).score(addRun(j.id, 'score'), { signal: live(), profile: FULL }))
      .rejects.toThrow(/^Research data unreadable\. Re-run research\.$/);
    expect(prompts.score).toEqual([]);
  });

  it('score whose company record has wrong-shape facts fails with the same plain message; a good record on another job still scores', async () => {
    const SCORE = { score: 6, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], breakdown: { skills: 6, level: 6, location: 6, pay: 6, culture: 6 } };
    const { models, prompts } = scripted({ score: SCORE });
    const h = handlers({ handle, now: Date.now, reader: new FakeReader(), models });
    // Each job's own research is a good reuse of a record (client, key, no facts); only the record another job holds differs.
    const [holder, bad, good] = [addJob('https://a.com/r/0'), addJob('https://a.com/r/1'), addJob('https://a.com/r/2')];
    const hit = (key: string, facts?: unknown) => JSON.stringify({ client: { name: key, how: 'post' }, companyKey: key, ...(facts !== undefined && { facts }) });
    addRun(holder.id, 'research', { state: 'done', outputJson: hit('badco', [{ key: 'size' }]), startedAt: new Date() });
    addRun(holder.id, 'research', { state: 'done', outputJson: hit('goodco', [{ key: 'size', value: 'GOOD', sources: [], vsPost: 'confirmed' }]), startedAt: new Date() });
    for (const [j, key] of [[bad, 'badco'], [good, 'goodco']] as const) {
      addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) });
      addRun(j.id, 'research', { state: 'done', outputJson: hit(key), startedAt: new Date() });
    }
    await expect(h.score(addRun(bad.id, 'score'), { signal: live(), profile: FULL })).rejects.toThrow(/^Research data unreadable\. Re-run research\.$/);
    await h.score(addRun(good.id, 'score'), { signal: live(), profile: FULL });
    expect(prompts.score).toHaveLength(1);
    expect(prompts.score[0]).toContain('GOOD');
  });

  it('score with a corrupted research row fails with a plain message, not the parser text', async () => {
    const { models } = scripted();
    const j = addJob();
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) });
    addRun(j.id, 'research', { state: 'done', outputJson: '{not json' });
    await expect(handlers({ handle, now: Date.now, reader: new FakeReader(), models }).score(addRun(j.id, 'score'), { signal: live(), profile: FULL }))
      .rejects.toThrow(/^Research data unreadable\. Re-run research\.$/);
  });

  it('score after an obvious misfit: no research needed, and the prompt says research was skipped', async () => {
    const { models, prompts } = scripted({ score: { score: 2, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], breakdown: { skills: 1, level: 1, location: 1, pay: 1, culture: 1 } } });
    const j = addJob();
    addRun(j.id, 'research', { state: 'done', outputJson: JSON.stringify({ facts: [{ key: 'news', value: 'OLD FACT', sources: [], vsPost: 'not_in_post' }] }) });
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) }); // a re-read whose check found a misfit
    addRun(j.id, 'screen', { state: 'done', outputJson: JSON.stringify({ obviousMisfit: true, reason: 'Sales role.' }) });
    const res = await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).score(addRun(j.id, 'score'), { signal: live(), profile: FULL });
    expect(res.output).toMatchObject({ score: 2 });
    expect(prompts.score[0]).toContain('Research was skipped');
    expect(prompts.score[0]).not.toContain('OLD FACT');
  });

  it('score after "Research now" on a skipped job uses that research', async () => {
    const { models, prompts } = scripted({ score: { score: 6, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], breakdown: { skills: 6, level: 6, location: 6, pay: 6, culture: 6 } } });
    const j = withRead();
    addRun(j.id, 'screen', { state: 'done', outputJson: JSON.stringify({ obviousMisfit: true, reason: 'Sales role.' }) });
    addRun(j.id, 'research', { state: 'done', outputJson: JSON.stringify({ facts: [{ key: 'news', value: 'NEW FACT', sources: [], vsPost: 'not_in_post' }] }) });
    await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).score(addRun(j.id, 'score'), { signal: live(), profile: FULL });
    expect(prompts.score[0]).toContain('NEW FACT');
    expect(prompts.score[0]).not.toContain('Research was skipped');
  });
});

describe('round', () => {
  const ANN = 'https://www.linkedin.com/in/ann/';
  const BOB = 'https://www.linkedin.com/in/bob/';
  const HOSTILE = '-Zoë $x | [a] *\nnew';
  const people = [{ name: 'Ann', linkedinUrl: ANN }, { name: HOSTILE, role: 'EM', linkedinUrl: BOB }, { name: 'Cy', linkedinUrl: 'https://cy.example.com/me' }];

  it('reads each LinkedIn interviewer page, never a non-LinkedIn URL, then one round call with names and pages', async () => {
    const { reader, urls } = spyReader(new FakeReader({ [ANN]: 'ANN PAGE', [BOB]: 'BOB PAGE' }));
    const { models, prompts } = scripted();
    const j = addJob();
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) });
    const r = addRound(j.id, people);
    const res = await handlers({ handle, now: Date.now, reader, models }).round(addRun(j.id, 'round', { roundId: r.id }), { signal: live() });
    expect(urls).toEqual([ANN, BOB]);
    expect(prompts.round).toHaveLength(1);
    for (const s of ['ANN PAGE', 'BOB PAGE', 'Initech', 'Staff Eng', 'Cy']) expect(prompts.round[0]).toContain(s);
    expect(JSON.parse(prompts.round[0])[0].content[0].text).toContain(HOSTILE);
    expect(res.output).toMatchObject({ tips: ['Be concise'] });
  });

  it('round cache: pause re-queue then re-run of the same round id -> each interviewer URL fetched once', async () => {
    const { reader, urls } = spyReader(new FakeReader({ [ANN]: 'ANN PAGE', [BOB]: 'BOB PAGE' }));
    let calls = 0;
    const ok = scripted();
    const paused = scripted({ round: new Error('logged out') });
    const models = { ...ok.models, round: () => (++calls === 1 ? paused.models.round() : ok.models.round()) } as Models;
    const h = handlers({ handle, now: Date.now, reader, models }); // built once at boot, so its cache spans runs
    const j = addJob();
    const r = addRound(j.id, people);
    await expect(h.round(addRun(j.id, 'round', { roundId: r.id }), { signal: live() })).rejects.toThrow();
    await h.round(addRun(j.id, 'round', { roundId: r.id }), { signal: live() });
    expect(urls).toEqual([ANN, BOB]);
    expect(ok.prompts.round[0]).toContain('BOB PAGE');
  });

  it('round cache survives a re-run on the same handlers; a different round id reads again; a failed person is re-read', async () => {
    const pages: Record<string, string> = { [ANN]: 'ANN PAGE' };
    const inner: Pick<PageReader, 'read'> = {
      read: async (url) => {
        if (!(url in pages)) throw new Error('net::ERR_CONNECTION_RESET');
        return { text: pages[url] };
      },
    };
    const { reader, urls } = spyReader(inner);
    let failAi = true;
    const base = scripted();
    const flaky = scripted({ round: new Error('logged out') });
    const models = { ...base.models, round: () => (failAi ? flaky.models.round() : base.models.round()) } as Models;
    const h = handlers({ handle, now: Date.now, reader, models });
    const j = addJob();
    const r1 = addRound(j.id, people);
    const r2 = addRound(j.id, people);
    // run 1: Ann read, Bob's page fails to load -> the run fails before any AI call
    await expect(h.round(addRun(j.id, 'round', { roundId: r1.id }), { signal: live() })).rejects.toThrow('ERR_CONNECTION_RESET');
    pages[BOB] = 'BOB PAGE';
    // run 2 (the retry): only Bob is read; the AI call then fails
    await expect(h.round(addRun(j.id, 'round', { roundId: r1.id }), { signal: live() })).rejects.toThrow();
    failAi = false;
    // run 3: nothing re-read
    await h.round(addRun(j.id, 'round', { roundId: r1.id }), { signal: live() });
    expect(urls).toEqual([ANN, BOB, BOB]);
    // another round id has its own cache
    await h.round(addRun(j.id, 'round', { roundId: r2.id }), { signal: live() });
    expect(urls).toEqual([ANN, BOB, BOB, ANN, BOB]);
  });

  it('I8: a 2-person round superseded after person 1 -> no navigation for person 2 (real lane, fake clock)', async () => {
    vi.useFakeTimers();
    const lane = new LinkedinLane(() => Date.now(), () => 0);
    const navs: string[] = [];
    const reader: Pick<PageReader, 'read'> = { read: (url, signal) => lane.withNavigation(async (markStart) => (markStart(), navs.push(url), { text: `page ${url}` }), signal) };
    const { models, prompts } = scripted();
    const j = addJob();
    const r = addRound(j.id, people.slice(0, 2));
    const ctl = new AbortController();
    const p = handlers({ handle, now: Date.now, reader, models }).round(addRun(j.id, 'round', { roundId: r.id }), { signal: ctl.signal });
    const settled = p.then(() => 'resolved', (e) => e);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(navs).toEqual([ANN]);
    const reason = new Error('Superseded');
    ctl.abort(reason);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(await settled).toBe(reason);
    expect(navs).toEqual([ANN]);
    expect(prompts.round).toEqual([]);
  });

  it.each([
    ['removed', '?removed'],
    ['needs_login', '?login'],
    ['too_little_text', '?tiny'],
    ['site_blocked', '?blocked'],
    ['linkedin_login', '?linkedin-login'],
  ])('R9: 3-person round, person 2 page %s -> skipped, named unavailable to the AI; persons 1 and 3 read once', async (kind, q) => {
    const CY = 'https://www.linkedin.com/in/cy/';
    const BAD = `https://www.linkedin.com/in/bob/${q}`;
    const { reader, urls } = spyReader(new FakeReader({ [ANN]: 'ANN PAGE', [CY]: 'CY PAGE' }));
    const { models, prompts } = scripted();
    const h = handlers({ handle, now: Date.now, reader, models });
    const j = addJob();
    const r = addRound(j.id, [{ name: 'Ann', linkedinUrl: ANN }, { name: HOSTILE, linkedinUrl: BAD }, { name: 'Cy', role: 'CTO', linkedinUrl: CY }]);
    const res = await h.round(addRun(j.id, 'round', { roundId: r.id }), { signal: live() });
    expect(res.output).toMatchObject({ tips: ['Be concise'] });
    const text = JSON.parse(prompts.round[0])[0].content[0].text as string;
    expect(text).toContain(`${HOSTILE}: page unavailable (${kind})`);
    expect(text).toContain('ANN PAGE');
    expect(text).toContain('CY PAGE');
    expect(urls).toEqual([ANN, BAD, CY]);
    // a re-run of the same round reopens nothing, the unavailable page included; except a LinkedIn login wall, which the
    // user may have logged in to since (in the server's Chrome window), so it is tried again
    await h.round(addRun(j.id, 'round', { roundId: r.id }), { signal: live() });
    expect(urls).toEqual(kind === 'linkedin_login' ? [ANN, BAD, CY, BAD] : [ANN, BAD, CY]);
  });

  it.each([
    ['chrome_locked', new ReaderError('chrome_locked')],
    ['a plain error carrying a skip kind', Object.assign(new Error('x'), { kind: 'removed' })],
    ['a rate limit (HTTP 429, a plain error the queue retries)', new Error('HTTP 429 from www.linkedin.com')],
    ['an abort reason', new Error('Superseded')],
  ])('R9: person 2 failing with %s fails the round (no AI call); person 3 is not read', async (_label, e) => {
    const CY = 'https://www.linkedin.com/in/cy/';
    const inner: Pick<PageReader, 'read'> = { read: async (url) => (url === BOB ? Promise.reject(e) : { text: `page ${url}` }) };
    const { reader, urls } = spyReader(inner);
    const { models, prompts } = scripted();
    const j = addJob();
    const r = addRound(j.id, [{ name: 'Ann', linkedinUrl: ANN }, { name: 'Bob', linkedinUrl: BOB }, { name: 'Cy', linkedinUrl: CY }]);
    await expect(handlers({ handle, now: Date.now, reader, models }).round(addRun(j.id, 'round', { roundId: r.id }), { signal: live() })).rejects.toBe(e);
    expect(urls).toEqual([ANN, BOB]);
    expect(prompts.round).toEqual([]);
  });

  it('invalid people JSON fails the run without reading anything', async () => {
    const { reader, urls } = spyReader();
    const j = addJob();
    const r = db().insert(rounds).values({ jobId: j.id, n: 1, kind: 'tech', peopleJson: '{nope' }).returning().get();
    await expect(handlers({ handle, now: Date.now, reader, models: fakeModels() }).round(addRun(j.id, 'round', { roundId: r.id }), { signal: live() }))
      .rejects.toThrow('unreadable interviewer data');
    expect(urls).toEqual([]);
  });
});

describe('needsLinkedinLane', () => {
  const run = (kind: string) => ({ kind }) as RunRow;
  const job = (url: string, sourceText: string | null = null) => ({ url, sourceText }) as typeof jobs.$inferSelect;
  it.each([
    ['read', job('https://www.linkedin.com/jobs/view/1/'), null, true],
    ['read', job('https://linkedin.com/jobs/view/1/'), null, true],
    ['read', job('https://www.linkedin.com/jobs/view/1/', 'pasted'), null, false],
    ['read', job('https://evillinkedin.com/jobs/view/1/'), null, false],
    ['read', job('https://a.com/j'), null, false],
    ['screen', job('https://www.linkedin.com/jobs/view/1/'), null, false],
    ['research', job('https://www.linkedin.com/jobs/view/1/'), null, false],
    ['score', job('https://www.linkedin.com/jobs/view/1/'), null, false],
    ['round', job('https://a.com/j'), JSON.stringify([{ name: 'A', linkedinUrl: 'https://www.linkedin.com/in/a' }]), true],
    ['round', job('https://a.com/j'), JSON.stringify([{ name: 'A', linkedinUrl: 'https://a.com/in/a' }, { name: 'B' }]), false],
    ['round', job('https://a.com/j'), '{nope', false],
    ['round', job('https://a.com/j'), null, false],
  ] as const)('%s %s people=%s -> %s', (kind, j, peopleJson, want) => {
    expect(needsLinkedinLane(run(kind), j, peopleJson)).toBe(want);
  });
});

describe('company research (client, record, refresh)', () => {
  const NOW = 1_800_000_000_000;
  const LADDERS: ParseOutput = { ...PARSE, companyName: 'Ladders', postedBy: [{ name: 'Ladders', kind: 'aggregator' }], employer: null };
  /** Job 1's real stored parse (made before postedBy/employer existed); its description is shortened. */
  const JOB1 = {
    companyName: 'Ladders (posting for a client company)', positionTitle: 'Forward Deployed Engineer', location: 'United States', workMode: 'Remote',
    salary: '$180K/yr - $240K/yr', technologies: ['AI/ML', 'APIs', 'Backend'], description: 'posted by Ladders on behalf of one of our clients',
    benefits: ['Unlimited PTO with management approval', 'Mental health benefits through Tara Mind'],
    companyClaims: ['Equal opportunity employer'],
  } as ParseOutput;
  const search = (o: object) => ({ client: null, poster: null, direct: false, confidence: 'high', how: 'searched the web', evidence: ['https://e.com'], ...o });
  const facts = (value: string) => [{ key: 'news', value, sources: [], asOf: '2026-01', vsPost: 'conflicting' }];
  let n = 0;
  /** A job whose newest done read is `post` (the read started and finished at `at`). */
  const jobWith = (post: object, opts: { clientOverride?: string; at?: number } = {}) => {
    const j = addJob(`https://a.com/cr/${++n}`);
    if (opts.clientOverride) db().update(jobs).set({ clientOverride: opts.clientOverride }).where(eq(jobs.id, j.id)).run();
    const at = new Date(opts.at ?? NOW - 2 * 3600_000);
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(post), startedAt: at, finishedAt: at });
    return j;
  };
  /** A done research run of `jobId` with `output`, started and finished at `at`. */
  const doneResearch = (jobId: number, output: unknown, at: number, extra: Partial<RunRow> = {}) =>
    addRun(jobId, 'research', { state: 'done', outputJson: JSON.stringify(output), startedAt: new Date(at), finishedAt: new Date(at), ...extra });
  const research = async (models: Models, jobId: number, opts: { intent?: 'refresh'; now?: number } = {}) => {
    const run = addRun(jobId, 'research', { intent: opts.intent ?? null, startedAt: new Date(opts.now ?? NOW) });
    const res = await handlers({ handle, reader: new FakeReader(), models, now: () => opts.now ?? NOW }).research(run, { signal: live() });
    return { run, res, out: res.output as { client: { name: string; how: string; why?: string; evidence?: string[] } | null; companyKey?: string; facts?: unknown[]; why?: string } };
  };
  /** Writes a handler result back as the run's done output, as the queue's complete() would. */
  const finish = (run: RunRow, output: unknown, at = NOW) =>
    db().update(runs).set({ state: 'done', outputJson: JSON.stringify(output), finishedAt: new Date(at) }).where(eq(runs.id, run.id)).run();

  describe('I2: never researches a poster, a placeholder or an empty name', () => {
    it.each([
      ['client null', search({})],
      ['low confidence', search({ client: 'Acme Robotics', confidence: 'low' })],
      ['"Confidential Client, Inc."', search({ client: 'Confidential Client, Inc.' })],
      ['"Confidential Client"', search({ client: 'Confidential Client' })],
      ['"Stealth, Inc."', search({ client: 'Stealth, Inc.' })],
      ['"Stealth Startup"', search({ client: 'Stealth Startup' })],
      ['"Our client"', search({ client: 'Our client' })],
      ['"The Company"', search({ client: 'The Company' })],
      ['"Hiring Company"', search({ client: 'Hiring Company' })],
      ['"a client company Ladders"', search({ client: 'a client company Ladders' })],
      ['"Ladders"', search({ client: 'Ladders' })],
      ['"Ladders, Inc."', search({ client: 'Ladders, Inc.' })],
      ['an empty name', search({ client: '  ' })],
    ])('postedBy Ladders, employer null, search gives %s: one client call, no research, client null', async (_l, s) => {
      const { models, prompts } = scripted({ client: s });
      const { out, res } = await research(models, jobWith(LADDERS).id);
      expect(prompts.client).toHaveLength(1);
      expect(prompts.research).toEqual([]);
      expect(prompts.pay).toEqual([]);
      expect(out).toEqual({ client: null, why: 'searched the web' });
      expect(res.model).toBe('scripted'); // the search reached the AI
    });

    it.each([
      ['client null', search({})],
      ['client "Ladders, Inc." posted by "Ladders"', search({ client: 'Ladders, Inc.', poster: 'Ladders', direct: false })],
    ])('job 1\'s legacy parse, search gives %s: no research, client null', async (_l, s) => {
      const { models, prompts } = scripted({ client: s });
      const { out } = await research(models, jobWith(JOB1).id);
      expect(prompts.client).toHaveLength(1);
      expect(prompts.research).toEqual([]);
      expect(out.client).toBeNull();
    });

    it('a legacy direct post whose search says direct researches the employer ("Stripe" posted by "Stripe")', async () => {
      const { postedBy: _p, employer: _e, ...legacy } = { ...PARSE, companyName: 'Stripe' };
      const { models, prompts } = scripted({ client: search({ client: 'Stripe', poster: 'Stripe', direct: true }) });
      const { out } = await research(models, jobWith(legacy).id);
      expect(prompts.research).toHaveLength(1);
      expect(prompts.research[0]).toContain('Research the company \\"Stripe\\"');
      expect(out).toMatchObject({ client: { name: 'Stripe', how: 'search', sure: 'high' }, companyKey: 'stripe' });
    });

    it('poster "Dice" does not reject client "Dicerna"', async () => {
      const { models, prompts } = scripted({ client: search({ client: 'Dicerna' }) });
      await research(models, jobWith({ ...LADDERS, postedBy: [{ name: 'Dice', kind: 'aggregator' }] }).id);
      expect(prompts.research).toHaveLength(1);
    });

    it.each(['The Company', 'Ladders Inc.'])('post employer "%s" (posted by Ladders) falls through to the client search', async (employer) => {
      const { models, prompts } = scripted({ client: search({ client: 'Trase Systems' }) });
      const { out } = await research(models, jobWith({ ...LADDERS, employer }).id);
      expect(prompts.client).toHaveLength(1);
      expect(out.client).toMatchObject({ name: 'Trase Systems', how: 'search' });
    });

    it('a post employer with a description is researched by its name', async () => {
      const { models, prompts } = scripted({ research: { facts: [] } });
      const { out } = await research(models, jobWith({ ...LADDERS, employer: 'Trase Systems (a Red Cell Partners portfolio company)' }).id);
      expect(prompts.client).toEqual([]);
      expect(out).toMatchObject({ client: { name: 'Trase Systems', how: 'post' }, companyKey: 'trase systems' });
    });

    it('a real post employer is researched with no client search', async () => {
      const { models, prompts } = scripted();
      const { out } = await research(models, jobWith({ ...LADDERS, employer: 'Trase Systems' }).id);
      expect(prompts.client).toEqual([]);
      expect(out.client).toEqual({ name: 'Trase Systems', how: 'post' });
    });

    it('a direct post named "Confidential (Fintech)" is a placeholder once its tail is cut: client null, no research', async () => {
      const { models, prompts } = scripted();
      const { out } = await research(models, jobWith({ ...PARSE, postedBy: [], companyName: 'Confidential (Fintech)' }).id);
      expect(prompts.research).toEqual([]);
      expect(prompts.pay).toEqual([]);
      expect(out.client).toBeNull();
    });

    it('a placeholder companyName on a direct post is not researched', async () => {
      const { models, prompts } = scripted();
      const { out } = await research(models, jobWith({ ...PARSE, companyName: 'Confidential' }).id);
      expect(prompts.research).toEqual([]);
      expect(prompts.pay).toEqual([]);
      expect(out.client).toBeNull();
    });
  });

  describe('the search answer is stored short: evidence as bare http(s) URLs, why cut to 300 characters', () => {
    /** Live client-search answers (2026-11-25): evidence as "<url> (what the page shows)" or a search snippet, how up to 1,869 characters. */
    const live = (f: string) => JSON.parse(readFileSync(join(__dirname, '../test/fixtures', f), 'utf8')) as { how: string; evidence: string[] };
    const ladders = live('client-search-ladders.json');
    const legacy = live('client-search-legacy-job1.json');
    const cut300 = (how: string) => `${how.slice(0, 299)}…`;

    it('job 1\'s live answer: the snippet entry is dropped, each URL kept without its description, why cut', async () => {
      const { models } = scripted({ client: legacy, research: { facts: [] } });
      const { out } = await research(models, jobWith(JOB1).id);
      const c = out.client!;
      expect(c.evidence).toEqual([
        'https://freehire.me/jobs/forward-deployed-engineer-trase-systems-uqsfuqhz',
        'https://workopia.io/jobs/fd6828f82c18991f6d2aa4516c6ce0b7',
        'https://startup.jobs/forward-deployed-engineer-federal-national-security-red-cell-partners-8779926',
        'https://www.dreamworkhq.com/job/8a030b91-9019-46cd-a453-87f5c46e1431',
      ]);
      expect(legacy.how.length).toBeGreaterThan(300);
      expect(c.why).toBe(cut300(legacy.how));
      expect(c.why).toHaveLength(300);
    });

    it('the Ladders live answer with a bare client: every URL kept, descriptions dropped', async () => {
      const { models } = scripted({ client: { ...ladders, client: 'Trase Systems' }, research: { facts: [] } });
      const { out } = await research(models, jobWith(LADDERS).id);
      expect(out.client!.evidence).toEqual([
        'https://www.theladders.com/job/global-business-development-representative-manager-maya-htt-montreal-qc_89696874',
        'https://freehire.me/jobs/forward-deployed-engineer-red-cell-partners-spnufcxl',
        'https://freehire.me/jobs/forward-deployed-engineer-trase-systems-uqsfuqhz',
        'https://www.dreamworkhq.com/job/8a030b91-9019-46cd-a453-87f5c46e1431',
        'https://job-boards.greenhouse.io/redcellpartners',
      ]);
    });

    it('the Ladders live answer as given: its client\'s description (naming the poster Red Cell Partners) is cut, and Trase Systems is researched', async () => {
      expect(ladders).toMatchObject({ client: 'Trase Systems (an incubated portfolio company of Red Cell Partners)', poster: 'Red Cell Partners' });
      const { models, prompts } = scripted({ client: ladders, research: { facts: [] } });
      const { out } = await research(models, jobWith(LADDERS).id);
      expect(prompts.research).toHaveLength(1);
      expect(prompts.research[0]).toContain('Research the company \\"Trase Systems\\" with');
      expect(out).toMatchObject({ client: { name: 'Trase Systems', how: 'search', why: cut300(ladders.how) }, companyKey: 'trase systems' });
    });

    it('job 1\'s live answer: client and poster are cut to their names, so the client is keyed "trase systems"', async () => {
      const { models } = scripted({ client: legacy, research: { facts: [] } });
      const { out } = await research(models, jobWith(JOB1).id);
      expect(out).toMatchObject({ client: { name: 'Trase Systems' }, companyKey: 'trase systems' });
    });

    it('a described poster still rejects the poster as client: client "Ladders", poster "Ladders (theladders.com), aggregating…"', async () => {
      const { models, prompts } = scripted({ client: { ...legacy, client: 'Ladders' } });
      const { out } = await research(models, jobWith(JOB1).id);
      expect(prompts.research).toEqual([]);
      expect(out.client).toBeNull();
    });

    it('a client that would cut to nothing is kept whole: "[Initech]" is researched, "(Stealth)" is still a placeholder', async () => {
      const one = scripted({ client: search({ client: '[Initech]' }), research: { facts: [] } });
      expect((await research(one.models, jobWith(LADDERS).id)).out).toMatchObject({ client: { name: '[Initech]' }, companyKey: 'initech' });
      const two = scripted({ client: search({ client: '(Stealth)' }) });
      expect((await research(two.models, jobWith(LADDERS).id)).out.client).toBeNull();
    });

    it.each([
      ['-Acme $HOME | [x] *', '-Acme $HOME |', 'acme home'],
      ['Acme\nCorp (a firm)', 'Acme\nCorp', 'acme'],
    ])('hostile client %j is stored as %j', async (raw, name, key) => {
      const { models } = scripted({ client: search({ client: raw }), research: { facts: [] } });
      expect((await research(models, jobWith(LADDERS).id)).out).toMatchObject({ client: { name }, companyKey: key });
    });

    it.each([
      ['a low-confidence answer', { client: 'Acme', confidence: 'low' }],
      ['no client', { client: null }],
    ])('%s stores a cut why too', async (_l, o) => {
      const { models } = scripted({ client: search({ ...o, how: 'h'.repeat(301) }) });
      expect((await research(models, jobWith(LADDERS).id)).out).toEqual({ client: null, why: cut300('h'.repeat(301)) });
    });

    it('a why of 300 characters or less is kept whole', async () => {
      for (const how of ['h'.repeat(300), 'Found on the careers page.']) {
        const { models } = scripted({ client: search({ client: 'Acme Robotics', how }), research: { facts: [] } });
        expect((await research(models, jobWith(LADDERS).id)).out.client).toMatchObject({ why: how });
      }
    });

    it('only an entry led by an http(s) URL is kept, as that URL, once', async () => {
      const evidence = [
        'https://a.com/x', '  HTTPS://B.com/y (a page)', 'https://a.com/x — again', 'https://c.com/$p|[q]*?-r\nline two', 'http://d.com',
        'see https://e.com', '-https://f.com', 'javascript:alert(1)', 'ftp://g.com', 'https://', 'www.h.com', '', 'Search snippet: "x"',
      ];
      const { models } = scripted({ client: search({ client: 'Acme Robotics', evidence }), research: { facts: [] } });
      const { out } = await research(models, jobWith(LADDERS).id);
      expect(out.client!.evidence).toEqual(['https://a.com/x', 'HTTPS://B.com/y', 'https://c.com/$p|[q]*?-r', 'http://d.com']);
    });
  });

  describe('a described poster, punctuated evidence and a client kept from before the cut', () => {
    const D = 'Ladders (theladders.com)';
    const DESCRIBED = { ...LADDERS, employer: D, postedBy: [{ name: D, kind: 'aggregator' }] };

    it('employer and postedBy both "Ladders (theladders.com)": Ladders is not researched, the client search runs', async () => {
      const { models, prompts } = scripted({ client: search({ client: 'Trase Systems' }), research: { facts: [] } });
      const { out } = await research(models, jobWith(DESCRIBED).id);
      expect(prompts.client).toHaveLength(1);
      expect(out).toMatchObject({ client: { name: 'Trase Systems', how: 'search' }, companyKey: 'trase systems' });
    });

    it('a search that answers the described poster\'s name finds no client', async () => {
      const { models, prompts } = scripted({ client: search({ client: 'Ladders' }) });
      const { out } = await research(models, jobWith(DESCRIBED).id);
      expect(prompts.research).toEqual([]);
      expect(out.client).toBeNull();
    });

    it('evidence keeps the URL without the punctuation after it or the "<" or "(" around it', async () => {
      const evidence = ['https://acme.co.uk,', 'https://x.com/a).', '<https://y.com>', '(https://z.com)', 'https://en.wikipedia.org/wiki/Foo_(bar)', 'https://acme.co.uk'];
      const { models } = scripted({ client: search({ client: 'Acme', evidence }), research: { facts: [] } });
      const { out } = await research(models, jobWith(LADDERS).id);
      expect(out.client!.evidence).toEqual(['https://acme.co.uk', 'https://x.com/a', 'https://y.com', 'https://z.com', 'https://en.wikipedia.org/wiki/Foo_(bar)']);
    });

    /** Research job 2 stored before the server cut names, why and evidence (2026-11-25). */
    const LONG = 'Trase Systems (an incubated portfolio company of Red Cell Partners)';
    const kept = (name = LONG) => ({
      client: { name, how: 'search', sure: 'high', why: 'w'.repeat(1_900), evidence: ['https://freehire.me/x (the Trase listing)', 'https://e.com,', 'a search snippet'] },
      companyKey: companyKey(name), facts: facts('OLD'),
    });

    it('a refresh of a kept long client researches its bare name, stores it short, and a second job shares that record', async () => {
      const a = jobWith(LADDERS);
      doneResearch(a.id, kept(), NOW - 40 * DAY);
      const one = scripted();
      const { run, out } = await research(one.models, a.id, { intent: 'refresh' });
      expect(one.prompts.client).toEqual([]); // the kept client is reused, not searched again
      expect(one.prompts.research[0]).toContain('Research the company \\"Trase Systems\\" with');
      expect(out).toMatchObject({
        client: { name: 'Trase Systems', how: 'search', sure: 'high', why: `${'w'.repeat(299)}…`, evidence: ['https://freehire.me/x', 'https://e.com'] },
        companyKey: 'trase systems',
      });
      finish(run, out);
      const two = scripted({ client: search({ client: 'Trase Systems' }) });
      const b = await research(two.models, jobWith(LADDERS).id);
      expect(two.prompts.research).toEqual([]);
      expect(b.out).toMatchObject({ client: expect.objectContaining({ name: 'Trase Systems' }), companyKey: 'trase systems' });
      expect(b.out).not.toHaveProperty('facts');
    });

    it('a refresh of a kept long client researches again even when another job holds a fresh record of its bare name', async () => {
      doneResearch(jobWith(LADDERS).id, { client: { name: 'Trase Systems', how: 'search' }, companyKey: 'trase systems', facts: facts('B') }, NOW - DAY);
      const a = jobWith(LADDERS);
      doneResearch(a.id, kept(), NOW - 2 * DAY);
      const plain = scripted();
      expect((await research(plain.models, a.id)).out).toMatchObject({ companyKey: 'trase systems' });
      expect(plain.prompts.research).toEqual([]); // control: without the intent the fresh record is reused
      const { models, prompts } = scripted();
      await research(models, a.id, { intent: 'refresh' });
      expect(prompts.research).toHaveLength(1);
    });

    it('a kept hostile name is cut and keyed like a new one', async () => {
      const a = jobWith(LADDERS);
      doneResearch(a.id, kept('-Acme $HOME | [x] *'), NOW - 40 * DAY);
      const { out } = await research(scripted().models, a.id, { intent: 'refresh' });
      expect(out).toMatchObject({ client: { name: '-Acme $HOME |' }, companyKey: 'acme home' });
    });
  });

  describe('I3/I4: the company record is reused for 30 days', () => {
    const STRIPE = { ...PARSE, companyName: 'Stripe' };
    const record = (at: number) => doneResearch(jobWith(STRIPE).id, { client: { name: 'Stripe', how: 'post' }, companyKey: 'stripe', facts: facts('F') }, at);

    it('a record finished 29 d 23 h ago is reused: no AI call, no facts, no model', async () => {
      record(NOW - 30 * DAY + 3600_000);
      const { models, prompts } = scripted();
      const { out, res } = await research(models, jobWith(STRIPE).id);
      expect(prompts.research).toEqual([]);
      expect(prompts.client).toEqual([]);
      expect(out).toMatchObject({ client: { name: 'Stripe', how: 'post' }, companyKey: 'stripe' });
      expect(out).not.toHaveProperty('facts');
      expect(res.model).toBe('fake'); // the pay call still ran, so the run has a model
    });

    it('at exactly 30 d (the instant the stale guard refreshes) it researches again', async () => {
      record(NOW - 30 * DAY);
      const { models, prompts } = scripted();
      await research(models, jobWith(STRIPE).id);
      expect(prompts.research).toHaveLength(1);
    });

    it('at 30 d + 1 ms it researches again', async () => {
      record(NOW - 30 * DAY - 1);
      const { models, prompts } = scripted();
      const { out } = await research(models, jobWith(STRIPE).id);
      expect(prompts.research).toHaveLength(1);
      expect(out.facts).toHaveLength(20);
    });

    it('"Stripe, Inc." on another job shares the record ("Stripe")', async () => {
      record(NOW - DAY);
      const { models, prompts } = scripted();
      await research(models, jobWith({ ...PARSE, companyName: 'Stripe, Inc.' }).id);
      expect(prompts.research).toEqual([]);
    });

    it('a refresh 1 h after the job\'s own research on the same key researches again', async () => {
      const j = jobWith(STRIPE);
      doneResearch(j.id, { client: { name: 'Stripe', how: 'post' }, companyKey: 'stripe', facts: facts('F') }, NOW - 3600_000);
      const plain = scripted();
      await research(plain.models, j.id);
      expect(plain.prompts.research).toEqual([]); // control: without the intent it is reused
      const { models, prompts } = scripted();
      const { out } = await research(models, j.id, { intent: 'refresh' });
      expect(prompts.research).toHaveLength(1);
      expect(out.facts).toHaveLength(20);
    });

    // The client is kept as named, so its key may carry a tail the bare name drops: the refresh still forces it.
    it.each([
      ['a direct post "Stripe (US)"', { ...PARSE, companyName: 'Stripe (US)' }, undefined],
      ['a typed "Acme (Europe)"', LADDERS, 'Acme (Europe)'],
      ['a typed "Acme - europe"', LADDERS, 'Acme - europe'],
      ['a direct post "Stripe" (control)', { ...PARSE, companyName: 'Stripe' }, undefined],
    ])('a refresh 1 h after the job\'s own research on %s researches again', async (_l, post, typed) => {
      const j = jobWith(post, typed ? { clientOverride: typed } : {});
      const first = scripted();
      const r1 = await research(first.models, j.id, { now: NOW - 3600_000 });
      expect(first.prompts.research).toHaveLength(1);
      finish(r1.run, r1.out, NOW - 3600_000);
      const { models, prompts } = scripted();
      await research(models, j.id, { intent: 'refresh' });
      expect(prompts.research).toHaveLength(1);
    });

    it('a refresh of a job whose client is now typed as another company reuses that company\'s fresh record', async () => {
      record(NOW - DAY);
      const j = jobWith(LADDERS, { clientOverride: 'Stripe' });
      doneResearch(j.id, { client: { name: 'Acme (Europe)', how: 'search', sure: 'high' }, companyKey: 'acme europe', facts: facts('OLD') }, NOW - 3600_000);
      const { models, prompts } = scripted();
      const { out } = await research(models, j.id, { intent: 'refresh' });
      expect(out).toMatchObject({ client: { name: 'Stripe', how: 'user' }, companyKey: 'stripe' });
      expect(prompts.research).toEqual([]);
    });

    it('a refresh whose search lands on another key with a fresh record reuses that record', async () => {
      record(NOW - DAY);
      const { postedBy: _p, employer: _e, ...legacy } = LADDERS;
      const j = jobWith(legacy);
      doneResearch(j.id, { facts: facts('OLD') }, NOW - 40 * DAY + 1); // old shape, since the read
      const { models, prompts } = scripted({ client: search({ client: 'Stripe', poster: 'Ladders' }) });
      const { out, res } = await research(models, j.id, { intent: 'refresh' });
      expect(prompts.client).toHaveLength(1);
      expect(prompts.research).toEqual([]);
      expect(out).toMatchObject({ client: { name: 'Stripe', how: 'search' }, companyKey: 'stripe' });
      expect(out).not.toHaveProperty('facts');
      expect(res.model).toBe('fake'); // I4: a pay call ran (the search's model is only the fallback)
    });

    it('a malformed, null, factless or failed run is never the record', async () => {
      const j = jobWith(STRIPE);
      addRun(j.id, 'research', { state: 'done', outputJson: '{not json', startedAt: new Date(NOW), finishedAt: new Date(NOW) });
      addRun(j.id, 'research', { state: 'done', outputJson: 'null', startedAt: new Date(NOW), finishedAt: new Date(NOW) });
      doneResearch(j.id, { client: { name: 'Stripe', how: 'post' }, companyKey: 'stripe' }, NOW); // a cache hit carries no facts
      doneResearch(j.id, { client: { name: 'Stripe', how: 'post' }, companyKey: 'stripe', facts: 'x' }, NOW);
      doneResearch(j.id, { client: { name: 'Stripe', how: 'post' }, companyKey: 'stripe', facts: facts('F') }, NOW, { state: 'failed' });
      expect(companyRecord(handle, 'stripe')).toBeUndefined();
      const good = doneResearch(j.id, { client: { name: 'Stripe', how: 'post' }, companyKey: 'stripe', facts: [] }, NOW - DAY);
      expect(companyRecord(handle, 'stripe')?.id).toBe(good.id);
    });
  });

  // F4: after a re-read the quick check skipped, the Company section still shows the job's older research; Refresh must redo that company.
  describe('Refresh on a job whose re-read the quick check skipped', () => {
    const STRIPE = { ...PARSE, companyName: 'Stripe' };
    const skippedReread = (post: object, shown: { key: string; name: string }) => {
      const j = jobWith(post, { at: NOW - 3 * DAY });
      doneResearch(j.id, { client: { name: shown.name, how: 'post' }, companyKey: shown.key, facts: facts('OLD') }, NOW - 2 * DAY); // what the section shows
      addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(post), startedAt: new Date(NOW - DAY), finishedAt: new Date(NOW - DAY) }); // re-read
      addRun(j.id, 'screen', { state: 'done', outputJson: JSON.stringify({ obviousMisfit: true, reason: 'Sales role.' }), startedAt: new Date(NOW - DAY), finishedAt: new Date(NOW - DAY) });
      return j;
    };

    it('Refresh researches the shown company again and stores the facts; "Research now" still reuses the 2-day-old record', async () => {
      const j = skippedReread(STRIPE, { name: 'Stripe', key: 'stripe' });
      const plain = scripted();
      await research(plain.models, j.id);
      expect(plain.prompts.research).toEqual([]); // control: not a refresh
      const { models, prompts } = scripted();
      const { out } = await research(models, j.id, { intent: 'refresh' });
      expect(prompts.research).toHaveLength(1);
      expect(out).toMatchObject({ client: { name: 'Stripe' }, companyKey: 'stripe' });
      expect(out.facts).toHaveLength(20);
    });

    it('control: a Refresh whose post now names another company with a fresh record reuses that record', async () => {
      doneResearch(jobWith({ ...PARSE, companyName: 'Acme' }).id, { client: { name: 'Acme', how: 'post' }, companyKey: 'acme', facts: facts('A') }, NOW - DAY);
      const j = skippedReread({ ...PARSE, companyName: 'Acme' }, { name: 'Stripe', key: 'stripe' });
      const { models, prompts } = scripted();
      const { out } = await research(models, j.id, { intent: 'refresh' });
      expect(prompts.research).toEqual([]);
      expect(out).toMatchObject({ client: { name: 'Acme', how: 'post' }, companyKey: 'acme' });
      expect(out).not.toHaveProperty('facts');
    });

    it('the shown research keyed by a long name from before the cut: a Refresh whose search lands on its bare name researches again', async () => {
      const LONG = 'Trase Systems (an incubated portfolio company of Foo)';
      doneResearch(jobWith(LADDERS).id, { client: { name: 'Trase Systems', how: 'search', sure: 'high' }, companyKey: 'trase systems', facts: facts('OTHER') }, NOW - DAY);
      const j = jobWith(LADDERS, { at: NOW - 3 * DAY });
      doneResearch(j.id, { client: { name: LONG, how: 'search', sure: 'high', why: 'w' }, companyKey: companyKey(LONG), facts: facts('OLD') }, NOW - 2 * DAY);
      addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(LADDERS), startedAt: new Date(NOW - DAY), finishedAt: new Date(NOW - DAY) });
      addRun(j.id, 'screen', { state: 'done', outputJson: JSON.stringify({ obviousMisfit: true, reason: 'Sales role.' }), startedAt: new Date(NOW - DAY), finishedAt: new Date(NOW - DAY) });
      const plain = scripted({ client: search({ client: 'Trase Systems' }) });
      await research(plain.models, j.id);
      expect(plain.prompts.research).toEqual([]); // control: not a refresh, the fresh record is reused
      const { models, prompts } = scripted({ client: search({ client: 'Trase Systems' }) });
      const { out } = await research(models, j.id, { intent: 'refresh' });
      expect(prompts.client).toHaveLength(1);
      expect(prompts.research).toHaveLength(1);
      expect(out).toMatchObject({ client: { name: 'Trase Systems' }, companyKey: 'trase systems', facts: expect.any(Array) });
    });
  });

  describe('company insights: the pay call and the stored insight fields', () => {
    const post = { ...PARSE, companyName: 'Stripe', positionTitle: 'Engineer' };
    const payMock = (doGenerate: () => Promise<never>) => () => new MockLanguageModelV4({ modelId: 'pay-model', doGenerate });

    it('I7 fresh: facts, summaries and this job\'s pay are stored with its title', async () => {
      const { models, prompts } = scripted();
      const { out } = await research(models, jobWith(post).id);
      expect(out).toMatchObject({ facts: expect.any(Array), summaries: expect.any(Object), pay: expect.any(Array), paySummary: expect.any(String), payTitle: 'Engineer' });
      expect(out.facts).toHaveLength(20);
      expect((out as unknown as { pay: unknown[] }).pay).toHaveLength(2);
      expect(prompts.pay).toHaveLength(1);
      expect(prompts.pay[0]).toContain('Engineer');
    });

    it('I7 reuse: a fresh company record skips research but still asks for pay; the model is the pay model', async () => {
      doneResearch(jobWith(post).id, { client: { name: 'Stripe', how: 'post' }, companyKey: 'stripe', facts: facts('F') }, NOW - DAY);
      const { models, prompts } = scripted();
      const { out, res } = await research(models, jobWith(post).id);
      expect(prompts.research).toEqual([]);
      expect(prompts.pay).toHaveLength(1);
      expect(out).toMatchObject({ pay: expect.any(Array), payTitle: 'Engineer' });
      expect(out).not.toHaveProperty('facts');
      expect(res.model).toBe('fake');
    });

    it('a research call whose summaries came back null stores all-null summaries, not null (null marks pre-insights research)', async () => {
      const { models } = scripted({ research: { facts: [], summaries: null } });
      const { out } = await research(models, jobWith(post).id);
      expect(out).toHaveProperty('summaries', { overview: null, about: null, culture: null, career: null, worklife: null, leadership: null, outlook: null, other: null });
    });

    it('I9: a pay figure dated on or after the day before the run is not kept as asOf; older dates are', async () => {
      const f = (asOf: string) => ({ source: 'S', title: 'Engineer', figure: '$150K', shape: 'point', low: 150_000, high: 150_000, basis: 'base', asOf, url: 'https://s.test' });
      const dates = ['2026-12-10', '2026-12-09', '2026-12', '2026', '2026-12-08', '2026-11', '2025-12-31'];
      const { models } = scripted({ pay: { pay: dates.map(f), summary: null } });
      const { out } = await research(models, jobWith(post).id, { now: new Date(2026, 11, 10, 12).getTime() });
      expect((out as unknown as { pay: { asOf: string | null }[] }).pay.map((p) => p.asOf)).toEqual([null, null, null, null, '2026-12-08', '2026-11', '2025-12-31']);
    });

    describe('the run\'s day is the server\'s local day, not the UTC one', () => {
      const TZ = process.env.TZ;
      afterEach(() => {
        if (TZ === undefined) delete process.env.TZ;
        else process.env.TZ = TZ;
      });

      it.each([
        ['America/Los_Angeles', Date.UTC(2026, 11, 11, 4), 'the evening of the 10th, the 11th in UTC'],
        ['Asia/Tokyo', Date.UTC(2026, 11, 9, 20), 'the morning of the 10th, the 9th in UTC'],
      ])('%s, %s: %s', async (zone, at) => {
        process.env.TZ = zone;
        const f = (asOf: string) => ({ source: 'S', title: 'Engineer', figure: '$150K', shape: 'point', low: 150_000, high: 150_000, basis: 'base', asOf, url: 'https://s.test' });
        const { models, prompts } = scripted({ pay: { pay: [f('2026-12-09'), f('2026-12-08')], summary: null } });
        const { out } = await research(models, jobWith(post).id, { now: at });
        expect(prompts.pay[0]).toContain('2026-12-10');
        expect(prompts.pay[0]).not.toMatch(/2026-12-(09|11)/);
        expect((out as unknown as { pay: { asOf: string | null }[] }).pay.map((p) => p.asOf)).toEqual([null, '2026-12-08']);
      });
    });

    it('I10a: a pay timeout leaves the run done with the company facts, the research model and payError', async () => {
      const { models } = scripted({ research: { facts: [], summaries: null }, pay: new AiTimeout(1) });
      const { out, res } = await research(models, jobWith(post).id);
      expect(out).toMatchObject({ facts: [], pay: null, paySummary: null, payTitle: 'Engineer', payError: 'ai_timeout' });
      expect(res.model).toBe('scripted');
    });

    it('a non-pause pay failure is logged with the job, run, kind and message before payError is stored', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { models } = scripted({ research: { facts: [], summaries: null }, pay: new Error('pay page unreadable') });
      try {
        const { run } = await research(models, jobWith(post).id);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toMatch(new RegExp(`job ${run.jobId}.*run ${run.id}.*research.*pay page unreadable`));
      } finally { warn.mockRestore(); }
    });

    it('I10b: a Claude-pause error from the pay call rejects the run', async () => {
      const { models } = scripted({ pay: new LoadAPIKeyError({ message: 'logged out' }) });
      await expect(research(models, jobWith(post).id)).rejects.toThrow('logged out');
    });

    it('I10c: a run aborted during the pay call rejects, whatever the error says', async () => {
      const { models } = scripted();
      const ctl = new AbortController();
      models.pay = payMock(async () => { ctl.abort(); throw new Error('boom'); });
      const run = addRun(jobWith(post).id, 'research', { startedAt: new Date(NOW) });
      await expect(handlers({ handle, reader: new FakeReader(), models, now: () => NOW }).research(run, { signal: ctl.signal })).rejects.toThrow();
    });

    it('I12: a failed company call starts no pay call', async () => {
      const { models, prompts } = scripted({ research: new Error('company down') });
      await expect(research(models, jobWith(post).id)).rejects.toThrow('company down');
      expect(prompts.pay).toEqual([]);
    });

    it('I11: a stored own research record with junk insight fields still scores', async () => {
      const { models, prompts } = scripted();
      const j = addJob();
      addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) });
      doneResearch(j.id, { client: { name: 'A', how: 'post' }, companyKey: 'a', facts: [], summaries: 7, pay: 'x' }, NOW - DAY);
      await handlers({ handle, now: Date.now, reader: new FakeReader(), models }).score(addRun(j.id, 'score'), { signal: live(), profile: PROFILE({ dealbreakers: ['Onsite 5 days'] }) });
      expect(prompts.score).toHaveLength(1);
    });
  });

  describe('I8: the record is the newest started research', () => {
    const out = (v: string) => ({ client: { name: 'Stripe', how: 'post' }, companyKey: 'stripe', facts: facts(v) });
    it('B starts, A\'s refresh starts after it and lands first, B lands later: the record is A', () => {
      const [a, b] = [jobWith(PARSE), jobWith(PARSE)];
      const B = doneResearch(b.id, out('B'), 0, { startedAt: new Date(NOW - 10_000), finishedAt: new Date(NOW) });
      const A = doneResearch(a.id, out('A'), 0, { startedAt: new Date(NOW - 5_000), finishedAt: new Date(NOW - 1_000), intent: 'refresh' });
      expect(B.id).toBeLessThan(A.id);
      expect(companyRecord(handle, 'stripe')?.id).toBe(A.id);
    });
    it('start time wins over row order', () => {
      const [a, b] = [jobWith(PARSE), jobWith(PARSE)];
      const A = doneResearch(a.id, out('A'), 0, { startedAt: new Date(NOW - 5_000), finishedAt: new Date(NOW - 1_000) });
      doneResearch(b.id, out('B'), 0, { startedAt: new Date(NOW - 10_000), finishedAt: new Date(NOW) });
      expect(companyRecord(handle, 'stripe')?.id).toBe(A.id);
    });
  });

  describe('I9: the typed name wins and skips the poster check', () => {
    it('override "Turing" beats employer "Ladders"', async () => {
      const { models, prompts } = scripted();
      const { out } = await research(models, jobWith({ ...LADDERS, employer: 'Ladders' }, { clientOverride: 'Turing' }).id);
      expect(prompts.client).toEqual([]);
      expect(prompts.research[0]).toContain('\\"Turing\\"');
      expect(out.client).toEqual({ name: 'Turing', how: 'user' });
    });
    // The employer here is valid (not a poster), so only the order makes Turing win (mutation walk: typed check moved below the employer stayed green).
    it('override "Turing" beats a valid employer "Acme Robotics" on a direct post', async () => {
      const { models, prompts } = scripted();
      const { out } = await research(models, jobWith({ ...LADDERS, postedBy: [], employer: 'Acme Robotics' }, { clientOverride: 'Turing' }).id);
      expect(prompts.client).toEqual([]);
      expect(prompts.research[0]).toContain('\\"Turing\\"');
      expect(prompts.research[0]).not.toContain('Acme Robotics');
      expect(out.client).toEqual({ name: 'Turing', how: 'user' });
    });
    it('override "Robert Half" posted by "Robert Half" researches "Robert Half"', async () => {
      const { models, prompts } = scripted();
      const { out } = await research(models, jobWith({ ...LADDERS, postedBy: [{ name: 'Robert Half', kind: 'agency' }] }, { clientOverride: 'Robert Half' }).id);
      expect(prompts.research[0]).toContain('\\"Robert Half\\"');
      expect(out.client).toEqual({ name: 'Robert Half', how: 'user' });
    });
    it.each(['Confidential (Fintech)', 'Stealth (AI startup)'])('a typed %j is a placeholder once its tail is cut, as the role key reads it: no research', async (typed) => {
      const { models, prompts } = scripted();
      const { out } = await research(models, jobWith(LADDERS, { clientOverride: typed }).id);
      expect(prompts.research).toEqual([]);
      expect(prompts.pay).toEqual([]);
      expect(out.client).toBeNull();
    });
    it('a typed "Acme (Europe)" is researched with its tail as typed', async () => {
      const { models, prompts } = scripted({ research: { facts: [] } });
      const { out } = await research(models, jobWith(LADDERS, { clientOverride: 'Acme (Europe)' }).id);
      expect(prompts.research[0]).toContain('Acme (Europe)');
      expect(out.client).toEqual({ name: 'Acme (Europe)', how: 'user' });
    });
    it('a hostile typed name is researched as typed, and a second job with it reuses that record', async () => {
      const HOSTILE = "-Zoë $x | [a] *\nnew 'O''Reilly'; --";
      const first = scripted();
      const a = await research(first.models, jobWith(LADDERS, { clientOverride: HOSTILE }).id);
      finish(a.run, a.out);
      expect(JSON.parse(first.prompts.research[0])[0].content[0].text).toContain(`Research the company ${json(HOSTILE)} with`);
      expect(a.out.companyKey).toBe('zoë xa new o reilly'); // single letters x and a are joined (companyKey)
      const second = scripted();
      await research(second.models, jobWith(LADDERS, { clientOverride: HOSTILE }).id);
      expect(second.prompts.research).toEqual([]);
    });
  });

  it('only a client the search found is kept from the research since the read (step 4)', async () => {
    const j = jobWith(LADDERS);
    doneResearch(j.id, { client: { name: 'Turing', how: 'user' }, companyKey: 'turing', facts: facts('F') }, NOW - 3600_000);
    const { models, prompts } = scripted({ client: search({ client: 'Trase Systems' }) });
    const { out } = await research(models, j.id);
    expect(prompts.client).toHaveLength(1);
    expect(out.client).toMatchObject({ name: 'Trase Systems', how: 'search' });
  });

  it('I11: a search then a refresh makes 1 client call; a re-read then research makes 2', async () => {
    const j = jobWith(LADDERS);
    const { models, prompts } = scripted({ client: search({ client: 'Trase Systems', poster: 'Ladders' }) });
    const first = await research(models, j.id);
    finish(first.run, first.out);
    const refresh = await research(models, j.id, { intent: 'refresh' });
    expect(prompts.client).toHaveLength(1);
    expect(prompts.research).toHaveLength(2); // the refresh re-researched the search-found client
    expect(refresh.out.client).toMatchObject({ name: 'Trase Systems', how: 'search' });
    finish(refresh.run, refresh.out);
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(LADDERS) });
    await research(models, j.id);
    expect(prompts.client).toHaveLength(2);
  });

  describe('the search\'s poster is kept on the client, so a legacy parse can name it', () => {
    it.each([
      ['a poster on a post the employer did not post', search({ client: 'Trase Systems', poster: 'Ladders (theladders.com)' }), 'Ladders'],
      ['a direct post', search({ client: 'Trase Systems', poster: 'Trase Systems', direct: true }), null],
      ['no poster named', search({ client: 'Trase Systems' }), null],
    ])('%s', async (_l, s, poster) => {
      const { models } = scripted({ client: s });
      const { out } = await research(models, jobWith(JOB1).id);
      expect(out.client).toMatchObject({ name: 'Trase Systems', how: 'search', poster });
    });

    it('a refresh of a legacy job whose kept client has no poster searches once more, lands on the same record and forces it', async () => {
      const j = jobWith(JOB1);
      doneResearch(j.id, { client: { name: 'Trase Systems', how: 'search', sure: 'high' }, companyKey: 'trase systems', facts: facts('OLD') }, NOW - DAY);
      const { models, prompts } = scripted({ client: search({ client: 'Trase Systems', poster: 'Ladders' }) });
      const first = await research(models, j.id, { intent: 'refresh' });
      expect(prompts.client).toHaveLength(1);
      expect(prompts.research).toHaveLength(1); // the same company: the refresh still forces it
      expect(first.out).toMatchObject({ client: { name: 'Trase Systems', poster: 'Ladders' }, companyKey: 'trase systems' });
      finish(first.run, first.out);
      const second = await research(models, j.id, { intent: 'refresh' });
      expect(prompts.client).toHaveLength(1);
      expect(prompts.research).toHaveLength(2);
      expect(second.out.client).toMatchObject({ poster: 'Ladders' });
    });

    // The re-search only learns the poster: whatever it answers, the kept client stays, and the next refresh does not search again.
    it.each([
      ['a miss', search({}), null],
      ['a low-confidence answer', search({ client: 'Acme Robotics', poster: 'Ladders', confidence: 'low' }), 'Ladders'],
      ['a different client', search({ client: 'Initech', poster: 'Ladders (theladders.com)' }), 'Ladders'],
      ['a direct result', search({ client: 'Trase Systems', poster: 'Trase Systems', direct: true }), null],
      ['a poster that is the kept client', search({ client: 'Trase Systems', poster: 'Trase Systems' }), null],
    ])('a legacy refresh re-search gives %s: the kept client stays and takes only the poster', async (_l, s, poster) => {
      const j = jobWith(JOB1);
      const kept = { name: 'Trase Systems', how: 'search', sure: 'high', why: 'w', evidence: ['https://e.com/t'] };
      doneResearch(j.id, { client: kept, companyKey: 'trase systems', facts: facts('OLD') }, NOW - DAY);
      const { models, prompts } = scripted({ client: s });
      const first = await research(models, j.id, { intent: 'refresh' });
      expect(prompts.client).toHaveLength(1);
      expect(first.out).toMatchObject({ client: { ...kept, poster }, companyKey: 'trase systems' });
      expect(prompts.research).toHaveLength(1);
      finish(first.run, first.out);
      await research(models, j.id, { intent: 'refresh' });
      expect(prompts.client).toHaveLength(1);
    });

    it('a search that found no poster is not searched again on the next refresh', async () => {
      const j = jobWith(JOB1);
      doneResearch(j.id, { client: { name: 'Trase Systems', how: 'search', sure: 'high', poster: null }, companyKey: 'trase systems', facts: facts('OLD') }, NOW - DAY);
      const { models, prompts } = scripted({ client: search({ client: 'Trase Systems' }) });
      await research(models, j.id, { intent: 'refresh' });
      expect(prompts.client).toEqual([]);
    });

    it.each([
      ['a parse with the chain', LADDERS],
      ['a plain research run (not a refresh)', JOB1],
    ])('control: %s keeps a client with no poster and makes no search', async (_l, post) => {
      const j = jobWith(post);
      doneResearch(j.id, { client: { name: 'Trase Systems', how: 'search', sure: 'high' }, companyKey: 'trase systems', facts: facts('OLD') }, NOW - DAY);
      const { models, prompts } = scripted({ client: search({ client: 'Trase Systems', poster: 'Ladders' }) });
      await research(models, j.id, post === LADDERS ? { intent: 'refresh' } : {});
      expect(prompts.client).toEqual([]);
    });
  });

  describe('I5/I10: the score input', () => {
    const SCORE = { score: 6, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], breakdown: { skills: 6, level: 6, location: 6, pay: 6, culture: 6 } };
    const score = async (jobId: number) => {
      const { models, prompts } = scripted({ score: SCORE });
      await handlers({ handle, reader: new FakeReader(), models, now: () => NOW }).score(addRun(jobId, 'score'), { signal: live(), profile: PROFILE({}) });
      return prompts.score[0];
    };
    const hit = { client: { name: 'Stripe', how: 'post' }, companyKey: 'stripe' };
    const full = (v: string) => ({ ...hit, facts: facts(v) });

    it('own research: facts with vsPost', async () => {
      const j = jobWith(PARSE);
      doneResearch(j.id, full('OWN FACT'), NOW);
      const p = await score(j.id);
      expect(p).toContain('OWN FACT');
      expect(p).toContain('vsPost');
    });

    it('a record reused from another job: its facts, no vsPost', async () => {
      doneResearch(jobWith(PARSE).id, full('B FACT'), NOW - DAY);
      const a = jobWith(PARSE);
      doneResearch(a.id, hit, NOW);
      const p = await score(a.id);
      expect(p).toContain('B FACT');
      expect(p).not.toContain('vsPost');
    });

    it('after job B refreshes the record, job A\'s score has B\'s facts and no vsPost', async () => {
      const a = jobWith(PARSE);
      doneResearch(a.id, full('A FACT'), NOW - DAY);
      doneResearch(jobWith(PARSE).id, full('B FACT'), NOW);
      const p = await score(a.id);
      expect(p).toContain('B FACT');
      expect(p).not.toContain('A FACT');
      expect(p).not.toContain('vsPost');
    });

    it('a cache hit on the job\'s own pre-read run: no vsPost', async () => {
      const j = addJob('https://a.com/cr/pre');
      addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) });
      doneResearch(j.id, full('PRE FACT'), NOW - DAY);
      addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) }); // re-read
      doneResearch(j.id, hit, NOW);
      const p = await score(j.id);
      expect(p).toContain('PRE FACT');
      expect(p).not.toContain('vsPost');
    });

    it.each([
      ['from another job', () => { doneResearch(jobWith(PARSE).id, full('B FACT'), NOW - DAY); const a = jobWith(PARSE); doneResearch(a.id, hit, NOW); return a.id; }],
      ['the job\'s own pre-read run', () => {
        const j = jobWith(PARSE, { at: NOW - 3 * DAY });
        doneResearch(j.id, full('PRE FACT'), NOW - 2 * DAY);
        addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE), startedAt: new Date(NOW - DAY), finishedAt: new Date(NOW - DAY) });
        doneResearch(j.id, hit, NOW);
        return j.id;
      }],
    ])('a reused record (%s): the score input and the Company section agree it is not the job\'s own', async (_l, seed) => {
      const id = seed();
      const enq: Enqueuer = { enqueue: () => 0, flagExact: () => undefined, cancelJob: () => undefined, resumeJob: () => undefined, onScoreDone: () => undefined, onDupMove: () => undefined, onCarried: () => undefined, onReadClosed: () => undefined, state: () => ({}), progress: () => undefined, waiting: () => undefined };
      const own = new JobsService(handle, enq, () => NOW).detail(id).companyResearch?.research?.own;
      expect(own).toBe(false);
      expect((await score(id)).includes('vsPost')).toBe(own);
    });

    it('client null: "none (employer unknown)"', async () => {
      const j = jobWith(LADDERS);
      doneResearch(j.id, { client: null, why: 'w' }, NOW);
      expect(await score(j.id)).toContain('Research: none (employer unknown)');
    });

    it('skipped: "none (skipped)"', async () => {
      const j = jobWith(PARSE);
      addRun(j.id, 'screen', { state: 'done', outputJson: JSON.stringify({ obviousMisfit: true, reason: 'Sales role.' }) });
      expect(await score(j.id)).toContain('Research: none (skipped)');
    });

    it('an old {facts} research scores with its facts and does not throw', async () => {
      const j = jobWith(PARSE);
      doneResearch(j.id, { facts: [{ key: 'size', value: 'OLD FACT', sources: [], vsPost: 'confirmed' }] }, NOW);
      const p = await score(j.id);
      expect(p).toContain('OLD FACT');
      expect(p).toContain('vsPost'); // its own research since the read
    });

    it('a research run with a client but no record fails the score rather than scoring on nothing', async () => {
      const j = jobWith(PARSE);
      doneResearch(j.id, hit, NOW);
      await expect(score(j.id)).rejects.toThrow(/No research record/);
    });
  });

  it('the round prompt names the resolved client, not the poster', async () => {
    const j = jobWith({ ...LADDERS, employer: 'Trase Systems' });
    const r = addRound(j.id, [{ name: 'Ann' }]);
    const { models, prompts } = scripted();
    await handlers({ handle, reader: new FakeReader(), models, now: () => NOW }).round(addRun(j.id, 'round', { roundId: r.id }), { signal: live() });
    expect(JSON.parse(prompts.round[0])[0].content[0].text).toContain('at "Trase Systems".');
  });
});

describe('round on a no-link job (I8)', () => {
  it('names the typed company and never reads a link', async () => {
    const { reader, urls } = spyReader();
    const { models, prompts } = scripted();
    const j = addJob('');
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify({ ...PARSE, companyName: 'Linear' }) });
    const r = addRound(j.id, [{ name: 'Ann' }]);
    await handlers({ handle, now: Date.now, reader, models }).round(addRun(j.id, 'round', { roundId: r.id }), { signal: live() });
    expect(prompts.round[0]).toContain('Linear');
    expect(urls).toEqual([]);
  });
  it('with no read and no link, still no throw', async () => {
    const { models, prompts } = scripted();
    const j = addJob('');
    const r = addRound(j.id, []);
    await handlers({ handle, now: Date.now, reader: spyReader().reader, models }).round(addRun(j.id, 'round', { roundId: r.id }), { signal: live() });
    expect(prompts.round).toHaveLength(1);
  });
});

describe('match: confident duplicates', () => {
  const OK = { finishReason: { unified: 'stop' as const, raw: 'stop' }, usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } }, warnings: [] };
  let n = 0;
  const seed = (title: string, o: Partial<typeof jobs.$inferInsert> = {}) => {
    const j = addJob(`https://x.com/cd/${++n}`);
    if (Object.keys(o).length) db().update(jobs).set(o).where(eq(jobs.id, j.id)).run();
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify({ ...PARSE, positionTitle: title }) });
    return j.id;
  };
  /** Runs the match step for `me`; `v` scripts a verdict (or an Error) per POST B title. Returns the titles asked and every prompt. */
  const judge = async (me: number, v: Record<string, unknown>) => {
    const asked: string[] = [];
    const sent: string[] = [];
    const { models } = scripted();
    models.match = () => new MockLanguageModelV4({ modelId: 'haiku', doGenerate: async (o) => {
      const text = JSON.parse(JSON.stringify(o.prompt))[0].content[0].text as string;
      sent.push(text);
      const title = JSON.parse(/POST B:\n([\s\S]*)/.exec(text)![1]).title as string;
      asked.push(title);
      const x = v[title] ?? { verdict: 'different', reason: 'r' };
      if (x instanceof Error) throw x;
      return { ...OK, content: [{ type: 'text' as const, text: JSON.stringify(x) }] };
    } });
    const res = await handlers({ handle, reader: new FakeReader(), models, now: () => Date.now() }).match(addRun(me, 'match'), { signal: live() });
    return { res, asked, sent };
  };

  const looks = (res: { output: unknown }) => (res.output as MatchPass).looks;

  it('a flagged job is judged against every look-alike, not only its original', async () => {
    const [orig, other] = [seed('Role A'), seed('Role B')];
    const me = seed('Staff Eng Me', { duplicateOf: orig });
    const { asked, res } = await judge(me, { 'Role A': { verdict: 'same', reason: 'r', confidence: 92 } });
    expect([...asked].sort()).toEqual(['Role A', 'Role B']);
    expect(looks(res)).toMatchObject([{ id: other, verdict: 'different' }, { id: orig, verdict: 'same', confidence: 92 }]);
  });

  it.each([[101], [120], [0.92], ['90'], [-1], [null]])('confidence %j keeps the verdict, drops the confidence, failed false, later candidates still judged', async (c) => {
    const [a, b] = [seed('Role A'), seed('Role B')];
    const me = seed('Staff Eng Me');
    const { asked, res } = await judge(me, { 'Role B': { verdict: 'same', reason: 'r', confidence: c } });
    expect(asked).toEqual(['Role B', 'Role A']); // an unusable confidence does not fail the call
    expect((res.output as MatchPass).checked).toEqual([b, a]);
    expect(looks(res)[0]).toEqual({ id: b, exact: false, via: 'ai', verdict: 'same', reason: 'r' }); // no confidence key at all
  });

  it('0 and 100 are kept', async () => {
    const b = seed('Role B');
    const me = seed('Staff Eng Me');
    for (const c of [0, 100]) expect(looks((await judge(me, { 'Role B': { verdict: 'same', reason: 'r', confidence: c } })).res)).toMatchObject([{ id: b, confidence: c }]);
  });

  it('the match-verdict log line carries the kept confidence, and none when dropped', async () => {
    seed('Role B');
    const me = seed('Staff Eng Me');
    const spy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    await judge(me, { 'Role B': { verdict: 'different', reason: 'r', confidence: 70 } });
    await judge(me, { 'Role B': { verdict: 'different', reason: 'r', confidence: 7.5 } });
    const lines = spy.mock.calls.map((c) => c[0] as { event: string; confidence?: number; droppedConfidence?: number }).filter((l) => l.event === 'match-verdict');
    spy.mockRestore();
    expect(lines.map((l) => l.confidence)).toEqual([70, undefined]);
    expect(lines.map((l) => l.droppedConfidence)).toEqual([undefined, 7.5]); // the raw value is logged when it is dropped
  });

  it('a failed call leaves its look with no verdict and moves nothing', async () => {
    const orig = seed('Role A');
    const me = seed('Staff Eng Me', { duplicateOf: orig });
    const { res } = await judge(me, { 'Role A': new Error('boom') });
    expect(res.output).toEqual({ looks: [{ id: orig, exact: false, via: 'ai', verdict: null }], checked: [] });
    expect(db().select().from(jobs).where(eq(jobs.id, me)).get()).toMatchObject({ status: 'initialized', duplicateOf: orig });
    expect(db().select().from(statusEvents).all()).toEqual([]);
  });

  it('examples are passed from matchExamples; none when there are no answers', async () => {
    const [a, b] = [seed('Role A'), seed('Role B')];
    const me = seed('Staff Eng Me');
    expect((await judge(me, {})).sent[0]).not.toContain('Past answers');
    const m = addRun(me, 'match', { state: 'done', outputJson: JSON.stringify({ copyOf: b, checked: [b], failed: false, confidence: 90 }) });
    db().insert(duplicateAnswers).values({ jobId: me, runId: m.id, same: false, at: new Date() }).run();
    const { sent } = await judge(me, {});
    expect(sent[0]).toContain('Past answers');
    expect(sent[0]).toContain('"Staff Eng Me" vs "Role B": different');
    void a;
  });

  it('an examples read failure runs without examples', async () => {
    seed('Role B');
    const me = seed('Staff Eng Me');
    handle.sqlite.exec('alter table duplicate_answers rename to dup_gone');
    const { asked, sent } = await judge(me, {});
    expect(asked).toEqual(['Role B']);
    expect(sent[0]).not.toContain('Past answers');
  });
});
