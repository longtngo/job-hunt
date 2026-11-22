import { ParseOutput } from '@jh/shared';
import { APICallError, LoadAPIKeyError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classify } from '../ai/classify';
import { fakeModels, type Models, type Task } from '../ai/models';
import { openDb, type DbHandle } from '../db/db';
import { jobs, rounds, runs } from '../db/schema';
import type { RunRow } from '../jobs/jobs.service';
import { LinkedinLane } from '../reader/linkedin-lane';
import { FakeReader, ReaderError, type PageReader } from '../reader/page-reader';
import { handlers, needsLinkedinLane } from './handlers';
import type { ProfileSnapshot } from './pipeline.service';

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
  technologies: [], description: 'd', benefits: [], companyClaims: ['500 people'],
};

/** Models whose task outputs are scripted (an Error throws); every prompt is recorded per task. */
function scripted(outputs: Partial<Record<Task, unknown>> = {}) {
  const prompts: Record<Task, string[]> = { parse: [], screen: [], research: [], score: [], round: [] };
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
  const reader: Pick<PageReader, 'read'> = { read: (url, signal) => (urls.push(url), inner.read(url, signal)) };
  return { reader, urls };
}

const db = () => handle.db;
const addJob = (url = 'https://a.com/j/1', sourceText: string | null = null) =>
  db().insert(jobs).values({ url, urlKey: url, status: 'initialized', statusChangedAt: new Date(), createdAt: new Date(), sourceText }).returning().get();
const addRun = (jobId: number, kind: string, extra: Partial<RunRow> = {}) =>
  db().insert(runs).values({ jobId, kind, state: 'running', attempts: 1, createdAt: new Date(), ...extra }).returning().get();
const addRound = (jobId: number, people: unknown) =>
  db().insert(rounds).values({ jobId, n: 1, kind: 'tech', peopleJson: JSON.stringify(people) }).returning().get();
const PROFILE = (prefs: object): ProfileSnapshot => ({ version: 3, prefsJson: JSON.stringify(prefs), resumeText: 'cv', linkedinText: null });

describe('read', () => {
  it('pasted source_text is parsed without opening the page', async () => {
    const { reader, urls } = spyReader();
    const { models, prompts } = scripted();
    const j = addJob('https://a.com/j/1', 'PASTED POST TEXT');
    const res = await handlers({ handle, reader, models }).read(addRun(j.id, 'read'), { signal: live() });
    expect(urls).toEqual([]);
    expect(prompts.parse[0]).toContain('PASTED POST TEXT');
    expect(res).toMatchObject({ output: { companyName: 'Acme' }, model: 'fake' });
  });

  it('no source text -> the reader reads the job URL, then parse', async () => {
    const { reader, urls } = spyReader(new FakeReader({ 'https://a.com/j/1': 'POST FROM THE PAGE '.repeat(30) }));
    const { models, prompts } = scripted();
    const j = addJob();
    await handlers({ handle, reader, models }).read(addRun(j.id, 'read'), { signal: live() });
    expect(urls).toEqual(['https://a.com/j/1']);
    expect(prompts.parse[0]).toContain('POST FROM THE PAGE');
  });

  it('a linked page the parse step says is no job posting (a careers listing) fails as removed, with no status', async () => {
    const { models } = scripted({ parse: { ...PARSE, isJobPosting: false } });
    const j = addJob('https://a.com/j/1');
    await expect(handlers({ handle, reader: new FakeReader(), models }).read(addRun(j.id, 'read'), { signal: live() }))
      .rejects.toMatchObject({ kind: 'removed', message: 'This link shows no job posting; it may be closed.', reachedAi: true });
  });

  it('pasted or uploaded text is never refused as no job posting', async () => {
    const { models } = scripted({ parse: { ...PARSE, isJobPosting: false } });
    const j = addJob('https://a.com/j/1', 'No longer accepting applications. The role: build things.');
    const res = await handlers({ handle, reader: new FakeReader(), models }).read(addRun(j.id, 'read'), { signal: live() });
    expect(res.output).toEqual(PARSE);
  });

  it('a job posting is stored without the isJobPosting flag', async () => {
    const { models } = scripted({ parse: { ...PARSE, isJobPosting: true } });
    const j = addJob('https://a.com/j/1', 'A real post');
    const res = await handlers({ handle, reader: new FakeReader(), models }).read(addRun(j.id, 'read'), { signal: live() });
    expect(res.output).toEqual(PARSE);
  });

  it('a reader error propagates and no AI call is made', async () => {
    const { models, prompts } = scripted();
    const j = addJob('https://a.com/j/1?login');
    await expect(handlers({ handle, reader: new FakeReader(), models }).read(addRun(j.id, 'read'), { signal: live() }))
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
    const res = await handlers({ handle, reader: new FakeReader(), models }).research(addRun(j.id, 'research'), { signal: live() });
    expect(prompts.research[0]).toContain('Initech');
    expect(prompts.research[0]).not.toContain('Old Co');
    expect(res.output).toEqual({ facts: [] });
  });

  it('research without a done read throws (never prompts on nothing)', async () => {
    const { models, prompts } = scripted();
    const j = addJob();
    await expect(handlers({ handle, reader: new FakeReader(), models }).research(addRun(j.id, 'research'), { signal: live() }))
      .rejects.toThrow(`No finished read for job ${j.id}`);
    expect(prompts.research).toEqual([]);
  });

  const scoreSetup = (out: object) => {
    const s = scripted({ score: { score: 8, rationale: 'r', strengths: [], gaps: [], breakdown: { skills: 8, level: 7, location: 9, pay: 6, culture: 8 }, ...out } });
    const j = addJob();
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) });
    addRun(j.id, 'research', { state: 'done', outputJson: JSON.stringify({ facts: [] }) });
    return { ...s, run: addRun(j.id, 'score') };
  };

  it('I5: score uses the profile snapshot and normalizes: a kept dealbreaker clamps to 2', async () => {
    const { models, prompts, run } = scoreSetup({ dealbreakersHit: ['onsite 5 days'] });
    const res = await handlers({ handle, reader: new FakeReader(), models }).score(run, { signal: live(), profile: PROFILE({ dealbreakers: ['Onsite 5 days'] }) });
    expect(res.output).toMatchObject({ score: 2, dealbreakersHit: ['onsite 5 days'] });
    expect(prompts.score[0]).toContain('Onsite 5 days');
    expect(prompts.score[0]).toContain('Initech');
  });

  it('I5: a non-matching dealbreaker ("None") never clamps; empty prefs mean no chips', async () => {
    const a = scoreSetup({ dealbreakersHit: ['None'] });
    expect((await handlers({ handle, reader: new FakeReader(), models: a.models }).score(a.run, { signal: live(), profile: PROFILE({}) })).output)
      .toMatchObject({ score: 8, dealbreakersHit: [] });
  });

  it('an empty profile makes no AI call and finishes with no score', async () => {
    const { models, prompts, run } = scoreSetup({ dealbreakersHit: [] });
    const empty: ProfileSnapshot = { version: 1, prefsJson: '{}', resumeText: null, linkedinText: null };
    const res = await handlers({ handle, reader: new FakeReader(), models }).score(run, { signal: live(), profile: empty });
    expect(res.output).toBeNull();
    expect(prompts.score).toEqual([]);
  });

  it('a profile with only a resume is scored', async () => {
    const { models, prompts, run } = scoreSetup({ dealbreakersHit: [] });
    const snap: ProfileSnapshot = { version: 2, prefsJson: '{}', resumeText: 'Ten years of TypeScript', linkedinText: null };
    const res = await handlers({ handle, reader: new FakeReader(), models }).score(run, { signal: live(), profile: snap });
    expect(res.output).toMatchObject({ score: 8 });
    expect(prompts.score).toHaveLength(1);
  });

  it('a score reply without a breakdown scores normally, with none', async () => {
    const { models, run } = scoreSetup({ dealbreakersHit: [], breakdown: undefined });
    const res = await handlers({ handle, reader: new FakeReader(), models }).score(run, { signal: live(), profile: PROFILE({}) });
    expect(res.output).toMatchObject({ score: 8, rationale: 'r' });
    expect(res.output).not.toHaveProperty('breakdown');
  });

  it('score keeps the breakdown', async () => {
    const ok = scoreSetup({ dealbreakersHit: [] });
    expect((await handlers({ handle, reader: new FakeReader(), models: ok.models }).score(ok.run, { signal: live(), profile: PROFILE({}) })).output)
      .toMatchObject({ breakdown: { skills: 8, level: 7, location: 9, pay: 6, culture: 8 } });
  });

  it('score without a profile snapshot throws', async () => {
    const { models, run } = scoreSetup({ dealbreakersHit: [] });
    await expect(handlers({ handle, reader: new FakeReader(), models }).score(run, { signal: live() })).rejects.toThrow(/profile/);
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
    const res = await handlers({ handle, reader: new FakeReader(), models }).screen(addRun(j.id, 'screen'), { signal: live(), profile: FULL });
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
    expect(await handlers({ handle, reader: new FakeReader(), models }).screen(addRun(j.id, 'screen'), { signal: live(), profile })).toEqual({ output: null });
    expect(prompts.screen).toEqual([]);
  });

  it('a failing AI call is logged and finishes with no verdict, never failing the job', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { models } = scripted({ screen: new Error('claude exited 1') });
    const j = withRead();
    expect(await handlers({ handle, reader: new FakeReader(), models }).screen(addRun(j.id, 'screen'), { signal: live(), profile: FULL })).toEqual({ output: null });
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
    await expect(handlers({ handle, reader: new FakeReader(), models }).screen(addRun(j.id, 'screen'), { signal: live(), profile: FULL })).rejects.toBe(e);
  });

  it('a missing read is also no verdict, not a failure', async () => {
    const { models, prompts } = scripted();
    const j = addJob();
    expect(await handlers({ handle, reader: new FakeReader(), models }).screen(addRun(j.id, 'screen'), { signal: live(), profile: FULL })).toEqual({ output: null });
    expect(prompts.screen).toEqual([]);
  });

  it('an aborted run (superseded) rethrows its reason so the queue sees the abort', async () => {
    const slow = { ...fakeModels(), screen: () => new MockLanguageModelV4({ doGenerate: ({ abortSignal }) => new Promise((_, rej) => abortSignal?.addEventListener('abort', () => rej(abortSignal.reason))) }) } as Models;
    const j = withRead();
    const ctl = new AbortController();
    const p = handlers({ handle, reader: new FakeReader(), models: slow }).screen(addRun(j.id, 'screen'), { signal: ctl.signal, profile: FULL });
    const reason = new Error('Superseded');
    setTimeout(() => ctl.abort(reason), 5);
    await expect(p).rejects.toBe(reason);
  });

  it('score after an obvious misfit: no research needed, and the prompt says research was skipped', async () => {
    const { models, prompts } = scripted({ score: { score: 2, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], breakdown: { skills: 1, level: 1, location: 1, pay: 1, culture: 1 } } });
    const j = addJob();
    addRun(j.id, 'research', { state: 'done', outputJson: JSON.stringify({ facts: [{ key: 'news', value: 'OLD FACT', sources: [], vsPost: 'not_in_post' }] }) });
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) }); // a re-read whose check found a misfit
    addRun(j.id, 'screen', { state: 'done', outputJson: JSON.stringify({ obviousMisfit: true, reason: 'Sales role.' }) });
    const res = await handlers({ handle, reader: new FakeReader(), models }).score(addRun(j.id, 'score'), { signal: live(), profile: FULL });
    expect(res.output).toMatchObject({ score: 2 });
    expect(prompts.score[0]).toContain('Research was skipped');
    expect(prompts.score[0]).not.toContain('OLD FACT');
  });

  it('score after "Research now" on a skipped job uses that research', async () => {
    const { models, prompts } = scripted({ score: { score: 6, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], breakdown: { skills: 6, level: 6, location: 6, pay: 6, culture: 6 } } });
    const j = withRead();
    addRun(j.id, 'screen', { state: 'done', outputJson: JSON.stringify({ obviousMisfit: true, reason: 'Sales role.' }) });
    addRun(j.id, 'research', { state: 'done', outputJson: JSON.stringify({ facts: [{ key: 'news', value: 'NEW FACT', sources: [], vsPost: 'not_in_post' }] }) });
    await handlers({ handle, reader: new FakeReader(), models }).score(addRun(j.id, 'score'), { signal: live(), profile: FULL });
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
    const res = await handlers({ handle, reader, models }).round(addRun(j.id, 'round', { roundId: r.id }), { signal: live() });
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
    const h = handlers({ handle, reader, models }); // built once at boot, so its cache spans runs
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
    const h = handlers({ handle, reader, models });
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
    const p = handlers({ handle, reader, models }).round(addRun(j.id, 'round', { roundId: r.id }), { signal: ctl.signal });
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
    const h = handlers({ handle, reader, models });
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
    await expect(handlers({ handle, reader, models }).round(addRun(j.id, 'round', { roundId: r.id }), { signal: live() })).rejects.toBe(e);
    expect(urls).toEqual([ANN, BOB]);
    expect(prompts.round).toEqual([]);
  });

  it('invalid people JSON fails the run without reading anything', async () => {
    const { reader, urls } = spyReader();
    const j = addJob();
    const r = db().insert(rounds).values({ jobId: j.id, n: 1, kind: 'tech', peopleJson: '{nope' }).returning().get();
    await expect(handlers({ handle, reader, models: fakeModels() }).round(addRun(j.id, 'round', { roundId: r.id }), { signal: live() }))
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
