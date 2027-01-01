import { ParseOutput } from '@jh/shared';
import { Logger } from '@nestjs/common';
import { LoadAPIKeyError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { and, eq } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classify } from '../ai/classify';
import { fakeModels, type Models } from '../ai/models';
import { runTask } from '../ai/tasks';
import { openDb, type DbHandle } from '../db/db';
import { jobPosts, jobs, runs } from '../db/schema';
import { FakeReader } from '../reader/page-reader';
import type { BoardPost } from './boards';
import { handlers } from './handlers';
import { asParse, isEmployerUrl, keepCandidates, MAX_CANDIDATES, postsCompany, registrableDomain } from './posts';

vi.mock('../ai/tasks', async (orig) => {
  const actual = await orig<typeof import('../ai/tasks')>();
  return { ...actual, runTask: vi.fn(actual.runTask) };
});

let home: string;
let handle: DbHandle;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-posts-'));
  handle = await openDb(home);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(runTask).mockClear();
  handle.close();
  rmSync(home, { recursive: true, force: true });
});

const PARSE: ParseOutput = {
  companyName: 'Initech', positionTitle: 'Staff Eng', location: 'Austin', workMode: 'Remote', salary: null,
  technologies: [], description: 'the description', benefits: [], companyClaims: [], postedBy: [], employer: null,
};
const PUBLIC = async () => [{ address: '93.184.216.34' }];
const c = (n: number) => `https://b${n}.example.com/j/${n}`;
const cand = (url: string, o: Record<string, unknown> = {}) => ({
  url, site: 'Model Says', title: 'Staff Eng', location: null, workMode: null, salary: null, technologies: null, description: null, ...o,
});
const same = (confidence: unknown = 90) => ({ verdict: 'same', reason: 'r', confidence });

type Step = unknown | ((signal: AbortSignal) => Promise<unknown>);
/** `posts` answers `found`; `match` answers the next of `judged` on each call (an Error throws, a function is awaited). */
function scripted(found: unknown[], judged: Step[] = [], cost?: { search?: number; judge?: number }) {
  const prompts = { posts: [] as string[], match: [] as string[] };
  const queue = [...judged];
  const model = (task: 'posts' | 'match', answer: (signal: AbortSignal) => Promise<unknown>, costUsd?: number) => () =>
    new MockLanguageModelV4({
      modelId: `scripted-${task}`,
      doGenerate: async (opts) => {
        prompts[task].push(JSON.stringify(opts.prompt));
        const o = await answer(opts.abortSignal!);
        if (o instanceof Error) throw o;
        return {
          content: [{ type: 'text', text: JSON.stringify(o) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } },
          warnings: [],
          ...(costUsd !== undefined && { providerMetadata: { 'claude-code': { costUsd } } }),
        };
      },
    });
  const models: Models = {
    ...fakeModels(),
    posts: model('posts', async () => ({ posts: found }), cost?.search),
    match: model('match', async (signal) => {
      const s = queue.shift() ?? same();
      return typeof s === 'function' ? s(signal) : s;
    }, cost?.judge),
  };
  return { models, prompts };
}

const db = () => handle.db;
const addRun = (jobId: number, kind: string, extra: object = {}) =>
  db().insert(runs).values({ jobId, kind, state: 'running', attempts: 1, createdAt: new Date(), ...extra }).returning().get();
function setup(o: { url?: string; parse?: Partial<ParseOutput>; client?: string | null } = {}) {
  const url = o.url ?? 'https://www.linkedin.com/jobs/view/1';
  const j = db().insert(jobs).values({ url, urlKey: url ? 'linkedin:1' : 'hand:1', status: 'initialized', statusChangedAt: new Date(), createdAt: new Date() }).returning().get();
  addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify({ ...PARSE, ...o.parse }) });
  const name = o.client === undefined ? 'Initech' : o.client;
  addRun(j.id, 'research', { state: 'done', outputJson: JSON.stringify({ client: name === null ? null : { name, how: 'post' }, companyKey: 'initech', facts: [] }) });
  return { job: j, run: addRun(j.id, 'posts') };
}
type Out = {
  posts: { url: string; urlKey: string; site: string; title: string | null; employer: boolean; confidence: number }[];
  candidates: { url: string; verdict: string; confidence?: number; reason?: string }[];
  failedJudges: number;
  costUsd: number | null;
};
async function go(models: Models, run = setup().run, signal = new AbortController().signal) {
  const lookup = async (h: string) => [{ address: h === 'private.example.com' ? '10.0.0.1' : '93.184.216.34' }];
  const r = await handlers({ handle, now: Date.now, reader: new FakeReader(), models, lookup }).posts(run, { signal });
  return { model: r.model, output: r.output as Out };
}
const judgeCalls = (p: { match: string[] }) => p.match.length;
const verdicts = (o: Out) => o.candidates.map((x) => x.verdict);

describe('posts handler', () => {
  it('I13: kept only for same at 70 or more', async () => {
    const s = scripted([1, 2, 3, 4, 5].map((n) => cand(c(n))), [same(70), same(69), { verdict: 'different', reason: 'd', confidence: 90 }, { verdict: 'unsure', reason: 'u', confidence: 80 }, new Error('boom')]);
    const r = await go(s.models);
    expect(r.output.posts).toEqual([{ url: c(1), urlKey: 'b1.example.com/j/1', site: 'b1.example.com', title: null, employer: false, confidence: 70 }]);
    expect(r.output.failedJudges).toBe(1);
    expect(verdicts(r.output)).toEqual(['same', 'same', 'different', 'unsure', 'failed']);
    expect(r.output.candidates[1]).toEqual({ url: c(2), verdict: 'same', confidence: 69, reason: 'r' });
    expect(r.model).toBe('scripted-posts');
  });

  it('a failed judge does not stop the ones after it', async () => {
    const s = scripted([cand(c(1)), cand(c(2))], [new Error('boom'), same()]);
    const r = await go(s.models);
    expect(r.output.posts.map((p) => p.url)).toEqual([c(2)]);
    expect(r.output.failedJudges).toBe(1);
  });

  it('I13: a non-integer or out-of-range confidence is no confidence', async () => {
    const s = scripted([cand(c(1)), cand(c(2)), cand(c(3)), cand(c(4))], [same(85.5), same(101), same('90'), same(100)]);
    const r = await go(s.models);
    expect(r.output.posts.map((p) => p.url)).toEqual([c(4)]);
    expect(r.output.candidates[0]).toEqual({ url: c(1), verdict: 'same', reason: 'r' });
    expect(r.output.candidates[1]).toEqual({ url: c(2), verdict: 'same', reason: 'r' });
  });

  it('I1: the job\'s own link, a private host, a user:pass URL, a ftp: URL and junk are never judged or stored', async () => {
    const bad = [
      'https://www.linkedin.com/jobs/view/1?trk=x', 'https://private.example.com/1', 'https://u:secret@b.example.com/1', 'ftp://b.example.com/1',
      '-rf', 'http://[*', 'https://127.0.0.1/x', 'a b\n$|',
    ];
    const s = scripted(bad.map((u) => cand(u)));
    const r = await go(s.models);
    expect(judgeCalls(s.prompts)).toBe(0);
    expect(r.output.posts).toEqual([]);
    expect(new Set(verdicts(r.output))).toEqual(new Set(['dropped']));
    expect(Object.fromEntries(r.output.candidates.map((x) => [x.url, x.reason]))).toEqual({
      'https://www.linkedin.com/jobs/view/1/': 'own', 'https://private.example.com/1': 'private', 'https://b.example.com/1': 'credentials',
      'ftp://b.example.com/1': 'invalid', '-rf': 'invalid', 'http://[*': 'invalid', 'https://127.0.0.1/x': 'private', 'a b\n$|': 'invalid',
    });
    expect(JSON.stringify(r.output)).not.toContain('secret');
  });

  it('I1: a same-board other posting is never judged', async () => {
    const { run } = setup({ url: 'https://jobs.lever.co/initech/11111111-1111-1111-1111-111111111111' });
    const s = scripted([cand('https://jobs.lever.co/initech/22222222-2222-2222-2222-222222222222')]);
    const r = await go(s.models, run);
    expect(judgeCalls(s.prompts)).toBe(0);
    expect(r.output.candidates.map((x) => x.reason)).toEqual(['same-board']);
  });

  it('I5: two candidates with one key are judged once and stored once', async () => {
    const s = scripted([cand('https://b.example.com/j/1'), cand('https://b.example.com/j/1?utm_source=x')]);
    const r = await go(s.models);
    expect(judgeCalls(s.prompts)).toBe(1);
    expect(r.output.posts.map((p) => p.url)).toEqual(['https://b.example.com/j/1']);
    expect(verdicts(r.output)).toEqual(['dropped', 'same']);
  });

  it('at most 10 candidates are judged, after the dropped ones', async () => {
    const s = scripted([cand('ftp://x.example.com/1'), ...Array.from({ length: 12 }, (_, i) => cand(c(i)))]);
    const r = await go(s.models);
    expect(judgeCalls(s.prompts)).toBe(10);
    expect(r.output.posts.map((p) => p.url)).toEqual(Array.from({ length: 10 }, (_, i) => c(i)));
    expect(r.output.candidates.filter((x) => x.reason === 'over-cap').map((x) => x.url)).toEqual([c(10), c(11)]);
  });

  it('I18: employer comes from the host, never the model', async () => {
    const s = scripted([cand('https://jobs.lever.co/initech/1'), cand('https://careers.initech.com/1'), cand('https://remoteok.com/x', { employerSite: true, employer: true })]);
    const r = await go(s.models);
    expect(r.output.posts.map((p) => [p.site, p.employer])).toEqual([['Lever', true], ['careers.initech.com', true], ['Remote OK', false]]);
  });

  it('title is null when it equals the job title after trim and case-fold', async () => {
    const s = scripted([cand(c(1), { title: ' staff eng ' }), cand(c(2), { title: ' Staff Engineer ' }), cand(c(3), { title: null }), cand(c(4), { title: '  ' })]);
    const r = await go(s.models);
    expect(r.output.posts.map((p) => p.title)).toEqual([null, 'Staff Engineer', null, null]);
  });

  it('I21: a pause-kind judge error fails the run as that kind, at once', async () => {
    const s = scripted([cand(c(1)), cand(c(2))], [new LoadAPIKeyError({ message: 'not logged in' })]);
    await expect(go(s.models)).rejects.toSatisfy((e) => classify(e) === 'ai_auth');
    expect(judgeCalls(s.prompts)).toBe(1);
  });

  it('an aborted signal is rethrown, not counted', async () => {
    const ac = new AbortController();
    const reason = new Error('superseded');
    const s = scripted([cand(c(1)), cand(c(2))], [async () => { ac.abort(reason); throw reason; }]);
    await expect(go(s.models, setup().run, ac.signal)).rejects.toBe(reason);
    expect(judgeCalls(s.prompts)).toBe(1);
  });

  it('a signal aborted during the host checks is not a finished run with no posts', async () => {
    const ac = new AbortController();
    const reason = new Error('superseded');
    const s = scripted([cand(c(1))]);
    const lookup = async () => (ac.abort(reason), [{ address: '93.184.216.34' }]);
    await expect(handlers({ handle, now: Date.now, reader: new FakeReader(), models: s.models, lookup }).posts(setup().run, { signal: ac.signal })).rejects.toBe(reason);
    expect(judgeCalls(s.prompts)).toBe(0);
  });

  it('no post kept and a judge failed: the run fails', async () => {
    const s = scripted([cand(c(1)), cand(c(2))], [new Error('boom'), same(10)]);
    await expect(go(s.models)).rejects.toThrow('No post kept; 1 judge calls failed');
  });

  it('the run logs its id, cost and elapsed time even when it fails, and names the link a judge failed on without its query or fragment', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const s = scripted([cand(`${c(1)}?token=secret#frag`), cand(c(2))], [new Error('boom'), same(10)], { search: 0.5, judge: 0.25 });
    const { run } = setup();
    let t = 0;
    const lookup = async () => [{ address: '93.184.216.34' }];
    await expect(handlers({ handle, now: () => (t += 1000), reader: new FakeReader(), models: s.models, lookup }).posts(run, { signal: new AbortController().signal })).rejects.toThrow('judge calls failed');
    expect(warn).toHaveBeenCalledWith({ event: 'posts-judge-failed', jobId: run.jobId, url: c(1), error: 'boom' });
    expect(log).toHaveBeenCalledWith({ event: 'posts', runId: run.id, jobId: run.jobId, candidates: 2, kept: 0, failedJudges: 1, costUsd: 0.75, ms: 1000, boards: [], searched: true });
    log.mockRestore();
    warn.mockRestore();
  });

  it('no post kept and none failed: done with none', async () => {
    const s = scripted([cand(c(1))], [same(10)]);
    expect((await go(s.models)).output).toMatchObject({ posts: [], failedJudges: 0 });
    expect((await go(scripted([]).models, setup2().run)).output).toEqual({ posts: [], candidates: [], failedJudges: 0, costUsd: null });
  });

  it('a slow judge is cut off and counted, and the next one is still judged', async () => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => real(ms === 30_000 ? 20 : ms));
    const hang = (signal: AbortSignal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    const s = scripted([cand(c(1)), cand(c(2))], [hang, same()]);
    const r = await go(s.models);
    expect(verdicts(r.output)).toEqual(['failed', 'same']);
  });

  it('the cost is the search plus the judges', async () => {
    const s = scripted([cand(c(1)), cand(c(2))], [], { search: 0.5, judge: 0.25 });
    expect((await go(s.models)).output.costUsd).toBe(1);
  });

  it('the prompt carries the host only and the employer from research', async () => {
    const s = scripted([]);
    await go(s.models, setup({ parse: { companyName: 'Recruiter Co' } }).run);
    expect(s.prompts.posts[0]).toContain('www.linkedin.com');
    expect(s.prompts.posts[0]).not.toContain('/jobs/view/1');
    expect(s.prompts.posts[0]).toContain('Company: \\"Initech\\"');
    expect(s.prompts.posts[0]).toContain('Staff Eng');
    expect(s.prompts.posts[0]).toContain('Austin');
    expect(s.prompts.posts[0]).toContain('the description');
  });

  it('the judge compares the job with the candidate under the employer name', async () => {
    const s = scripted([cand(c(1), { title: 'Other Title', description: 'CANDIDATE TEXT' })]);
    await go(s.models);
    expect(s.prompts.match[0]).toContain('the description');
    expect(s.prompts.match[0]).toContain('CANDIDATE TEXT');
    expect(s.prompts.match[0]).toContain('Other Title');
  });

  it('a hand job\'s prompt names no host', async () => {
    const s = scripted([]);
    await go(s.models, setup({ url: '' }).run);
    expect(s.prompts.posts).toHaveLength(1);
    expect(s.prompts.posts[0]).not.toContain('Known post host');
  });

  it('no company to search for: no AI call and no model', async () => {
    const s = scripted([cand(c(1))]);
    const r = await go(s.models, setup({ client: null, parse: { companyName: 'Confidential' } }).run);
    expect(r).toEqual({ model: undefined, output: { posts: [], candidates: [], failedJudges: 0, costUsd: null } });
    expect(s.prompts.posts).toHaveLength(0);
  });

  it('research older than the newest read is not used', async () => {
    const { job } = setup({ client: 'Old Client' });
    addRun(job.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) });
    const s = scripted([]);
    await go(s.models, addRun(job.id, 'posts'));
    expect(s.prompts.posts[0]).not.toContain('Old Client');
  });

  it('the search call keeps the task timeout and each judge is bounded at 30 s', async () => {
    const s = scripted([cand(c(1)), cand(c(2))]);
    await go(s.models);
    const calls = vi.mocked(runTask).mock.calls;
    expect(calls.map((a) => [a[1], a.length, a[5]])).toEqual([['posts', 5, undefined], ['match', 6, 30_000], ['match', 6, 30_000]]);
  });
});

const setup2 = () => {
  const j = db().insert(jobs).values({ url: 'https://a.com/2', urlKey: 'a.com/2', status: 'initialized', statusChangedAt: new Date(), createdAt: new Date() }).returning().get();
  addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify(PARSE) });
  return { run: addRun(j.id, 'posts') };
};

describe('postsCompany', () => {
  const post = (companyName: string, poster?: string) => ({ ...PARSE, companyName, postedBy: poster ? [{ name: poster, kind: 'aggregator' as const }] : [] });
  it('is the research client, else the post\'s company unless it is a poster or a placeholder', () => {
    expect(postsCompany({ name: 'Client', how: 'post' }, post('Acme'))).toBe('Client');
    expect(postsCompany(null, post('Acme'))).toBe('Acme');
    expect(postsCompany(undefined, post('Ladders Inc', 'Ladders (theladders.com)'))).toBeNull();
    expect(postsCompany(undefined, post('Confidential (Fintech)'))).toBeNull();
  });
});

describe('employer host', () => {
  it.each([
    ['https://jobs.ashbyhq.com/initech/1', 'Initech'], ['https://boards.greenhouse.io/initech/jobs/1', 'Initech'],
    ['https://job-boards.greenhouse.io/initech/jobs/1', 'Initech'], ['https://jobs.lever.co/initech/1', 'Initech'],
    ['https://jobs.smartrecruiters.com/initech/1', 'Initech'], ['https://apply.workable.com/initech/', 'Initech'],
    ['https://initech.wd5.myworkdayjobs.com/x', 'Initech'], ['https://boards.greenhouse.io/embed/job_board?for=initech', 'Initech'],
    ['https://jobs.lever.co/initechcareers/1', 'Initech'], ['https://jobs.lever.co/initech/1', 'Initech Systems'],
    ['https://jobs.lever.co/go/1', 'Go'],
    // Uppercase and accented on both sides; at two letters the contains rule (>=3) cannot mask a broken fold.
    ['https://jobs.lever.co/G%C3%96/1', 'Gö'],
    ['https://careers.avaya.com/x', 'Avaya'], ['https://clipboardhealth.com/x', 'Clipboard Health'],
    ['https://www.initech.co.uk/x', 'Initech, Inc.'], ['https://initech.com./x', 'Initech'],
    ['https://initech.com/x', '-Ini tech\n$|[*'], ['https://nestle.com/x', 'Nestlé'],
  ])('%s is %j\'s own', (url, company) => expect(isEmployerUrl(url, company)).toBe(true));
  it.each([
    ['https://jobs.lever.co/jobgether/1', 'Initech'], ['https://jobs.lever.co/mongodb/1', 'Go'],
    // 'J' keys to 'j', the only company the board-less /j/ link could ever match: any other company makes this row vacuous.
    ['https://apply.workable.com/j/abc123', 'J'], ['https://acme.wd5.myworkdayjobs.com/x', 'Initech'],
    ['https://boards.greenhouse.io/inite%zz/jobs/1', 'Initech'],
    // A name holding letters outside a-z never matches, even when its latin fragment is the board's.
    ['https://boards.greenhouse.io/abc/jobs/1', '株式会社 ABC'],
    // A board of two letters inside a longer name does not match.
    ['https://jobs.lever.co/in/1', 'Initech'],
    ['https://himalayas.app/x', 'Initech'], ['https://freehire.me/x', 'Initech'], ['https://initech.freehire.me/x', 'Initech'],
    ['https://initech.com.evil.io/x', 'Initech'], ['https://myworkdayjobs.com.evil.io/x', 'Initech'],
    ['https://evilmyworkdayjobs.com/x', 'Initech'], ['https://evil-jobs.lever.co.io/x', 'Initech'],
    ['https://.com/x', '株式会社'], ['https://go.com/x', 'Яндекс Go'], ['https://abc.com/x', '株式会社 ABC'],
    ['https://яндексgo.com/x', 'Яндекс Go'],
  ])('%s is not %j\'s', (url, company) => expect(isEmployerUrl(url, company)).toBe(false));
  it('registrableDomain takes two labels, or three under a country second level', () => {
    expect(registrableDomain('a.b.initech.com')).toBe('initech.com');
    expect(registrableDomain('careers.initech.co.uk')).toBe('initech.co.uk');
    expect(registrableDomain('careers.initech.co.com')).toBe('co.com');
    expect(registrableDomain('careers.initech.io.uk')).toBe('io.uk');
  });
});

describe('keepCandidates', () => {
  const me = { url: 'https://www.linkedin.com/jobs/view/1', urlKey: 'linkedin:1' };
  it('drops a link whose host check never finished', async () => {
    const r = await keepCandidates(me, [cand(c(1))], PUBLIC, AbortSignal.abort());
    expect(r).toEqual({ kept: [], dropped: [{ url: c(1), why: 'unchecked' }] });
  });
  it('stores the trimmed link, and a LinkedIn one in its canonical form', async () => {
    const r = await keepCandidates(me, [cand(`  ${c(1)}\n`), cand('https://linkedin.com/jobs/view/2?trk=x')], PUBLIC);
    expect(r.kept.map((k) => [k.url, k.urlKey])).toEqual([[c(1), 'b1.example.com/j/1'], ['https://www.linkedin.com/jobs/view/2/', 'linkedin:2']]);
  });
});

describe('keepCandidates cap', () => {
  it('checks the hosts of the first MAX_CANDIDATES survivors only; a repeat or the own link takes no place', async () => {
    const looked: string[] = [];
    const lookup = async (h: string) => (looked.push(h), [{ address: '93.184.216.34' }]);
    const all = Array.from({ length: MAX_CANDIDATES + 2 }, (_, i) => c(i));
    const me = { url: 'https://www.linkedin.com/jobs/view/1', urlKey: 'linkedin:1' };
    const r = await keepCandidates(me, [all[0], `${all[0]}?utm_source=x`, me.url, ...all.slice(1)].map((u) => cand(u)), lookup);
    expect(looked).toEqual(all.slice(0, MAX_CANDIDATES).map((u) => new URL(u).hostname));
    expect(r.kept.map((k) => k.url)).toEqual(all.slice(0, MAX_CANDIDATES));
    expect(r.dropped.map((d) => d.why)).toEqual(['repeat', 'own', 'over-cap', 'over-cap']);
    expect(r.dropped.slice(2).map((d) => d.url)).toEqual(all.slice(MAX_CANDIDATES));
  });
});

describe('asParse', () => {
  it('maps work mode by case only and fills what the search did not give', () => {
    expect(asParse(cand(c(1), { workMode: 'REMOTE' }), 'Initech')).toEqual({
      companyName: 'Initech', positionTitle: 'Staff Eng', location: null, workMode: 'Remote', salary: null, technologies: [], description: '', benefits: [], companyClaims: [],
    });
    expect(asParse(cand(c(1), { workMode: 'on-site', title: null, technologies: ['go'], description: 'x' }), 'I')).toMatchObject({ workMode: null, positionTitle: '', technologies: ['go'], description: 'x' });
    expect(ParseOutput.safeParse(asParse(cand(c(1)), 'I')).success).toBe(true);
  });
});

describe('the employer\'s own board', () => {
  const WORK = 'Build mission planning screens in React and TypeScript with telemetry maps, operators, pilots, radio links, flight logs, debrief playback, alerts, sensors, waypoints';
  const on = (id: string, o: Partial<BoardPost> = {}): BoardPost => ({ id, url: `https://jobs.ashbyhq.com/initech/${id}`, title: 'Staff Eng', req: null, places: ['Austin, TX'], text: WORK, ...o });
  const rest = [1, 2, 3].map((i) => on(`r${i}`, { title: `Clerk ${i}`, text: 'Payroll, leases, travel policy' }));
  const PARSED = { parse: { description: WORK } };
  /** Another job of `company`, whose own link is on the board `slug`. */
  const sibling = (slug = 'initech', company = 'Initech') => {
    const url = `https://jobs.ashbyhq.com/${slug}/sib`;
    const j = db().insert(jobs).values({ url, urlKey: url.slice(8), status: 'initialized', statusChangedAt: new Date(), createdAt: new Date() }).returning().get();
    addRun(j.id, 'read', { state: 'done', outputJson: JSON.stringify({ ...PARSE, companyName: company, positionTitle: 'Other' }) });
  };
  async function run(s: ReturnType<typeof scripted>, lists: Record<string, BoardPost[] | null>, r = setup(PARSED).run) {
    const read: string[] = [];
    const boards = async (b: string) => { read.push(b); return lists[b] ?? null; };
    const res = await handlers({ handle, now: Date.now, reader: new FakeReader(), models: s.models, lookup: PUBLIC, boards }).posts(r, { signal: new AbortController().signal });
    return { read, model: res.model, output: res.output as Out, searches: s.prompts.posts.length, judged: s.prompts.match.length };
  }

  it('a sure post there is kept with no AI call at all', async () => {
    sibling();
    const r = await run(scripted([cand(c(1))]), { 'ashby/initech': [...rest, on('a')] });
    expect(r).toMatchObject({ read: ['ashby/initech'], searches: 0, judged: 0, model: undefined });
    expect(r.output.posts).toEqual([{ url: 'https://jobs.ashbyhq.com/initech/a', urlKey: 'jobs.ashbyhq.com/initech/a', site: 'Ashby', title: null, employer: true, confidence: 99 }]);
    expect(r.output.candidates).toMatchObject([{ verdict: 'same', confidence: 99 }]);
  });

  it('a post there that is not sure is the judge\'s, and its yes spares the search', async () => {
    sibling();
    const r = await run(scripted([cand(c(1))], [same(80)]), { 'ashby/initech': [...rest, on('a', { places: ['Canada'] })] });
    expect(r).toMatchObject({ searches: 0, judged: 1, model: 'scripted-match' });
    expect(r.output.posts).toMatchObject([{ url: 'https://jobs.ashbyhq.com/initech/a', confidence: 80 }]);
  });

  it('two the judge is as sure of are both left out; the surer of two is kept', async () => {
    sibling();
    const lists = { 'ashby/initech': [...rest, on('a'), on('b')] };
    expect((await run(scripted([], [same(80), same(80)]), lists)).output.posts).toEqual([]);
    db().update(jobs).set({ url: 'https://x.example.com/1', urlKey: 'x' }).where(eq(jobs.urlKey, 'linkedin:1')).run();
    expect((await run(scripted([], [same(80), same(90)]), lists)).output.posts).toMatchObject([{ url: 'https://jobs.ashbyhq.com/initech/b' }]);
  });

  it('no board known, one that cannot be read, or one without the job: the search runs as before', async () => {
    const s = () => scripted([cand(c(1))], [same()]);
    expect(await run(s(), {})).toMatchObject({ read: [], searches: 1, output: { posts: [{ url: c(1) }] } });
  });
  it.each([['cannot be read', null], ['does not have the job', rest]])('a board that %s: the search runs', async (_n, list) => {
    sibling();
    expect(await run(scripted([cand(c(1))], [same()]), { 'ashby/initech': list })).toMatchObject({ read: ['ashby/initech'], searches: 1, output: { posts: [{ url: c(1) }] } });
  });

  it('a board of another company, or one under a poster\'s name, is never read', async () => {
    sibling('initechlabs', 'Initech Labs');
    sibling('jobgether');
    expect((await run(scripted([]), {})).read).toEqual([]);
  });

  it('the job\'s own board is not searched for another post of it', async () => {
    sibling();
    const { run: r } = setup({ ...PARSED, url: 'https://jobs.ashbyhq.com/initech/me' });
    expect((await run(scripted([]), { 'ashby/initech': [on('a')] }, r)).read).toEqual([]);
  });

  it('a job the board itself lists under the company\'s site has no other post there', async () => {
    sibling();
    const { run: site } = setup({ ...PARSED, url: 'https://x.example.com/1' });
    db().update(jobs).set({ url: 'https://initech.com/jobs/1', urlKey: 'initech.com/jobs/1' }).where(eq(jobs.id, site.jobId)).run();
    expect(await run(scripted([]), { 'ashby/initech': [...rest, on('me', { url: 'https://initech.com/jobs/1' }), on('a')] }, site)).toMatchObject({ judged: 0, output: { posts: [] } });
  });

  it('at most two boards are read, the newest job\'s first', async () => {
    for (const b of ['initech', 'initech-us', 'initech-eu']) sibling(b);
    expect((await run(scripted([]), {})).read).toEqual(['ashby/initech-eu', 'ashby/initech-us']);
  });
  it('a board known only from a post taken off is not read', async () => {
    const { run: r, job } = setup(PARSED);
    db().insert(jobPosts).values({ jobId: job.id, url: 'https://jobs.ashbyhq.com/initech/a', urlKey: 'k', site: 'Ashby', employer: true, confidence: 99, createdAt: new Date(), removedAt: new Date(), removedBy: 'person' }).run();
    expect((await run(scripted([]), {}, r)).read).toEqual([]);
  });
  it('a board named in the research\'s evidence is read', async () => {
    const { run: r, job } = setup(PARSED);
    db().update(runs).set({ outputJson: JSON.stringify({ client: { name: 'Initech', how: 'search', evidence: ['https://jobs.ashbyhq.com/initech/z (its jobs)'] }, companyKey: 'initech', facts: [] }) }).where(and(eq(runs.jobId, job.id), eq(runs.kind, 'research'))).run();
    expect((await run(scripted([]), {}, r)).read).toEqual(['ashby/initech']);
  });

  it('a board the search gave a link to is read, and its own words are judged, not the search\'s', async () => {
    const url = 'https://jobs.ashbyhq.com/initech/a';
    const s = scripted([cand(url, { description: null }), cand('https://jobs.ashbyhq.com/initech/r1'), cand(c(1))], [same(75)]);
    const r = await run(s, { 'ashby/initech': [...rest, on('a')] });
    expect(r).toMatchObject({ read: ['ashby/initech'], searches: 1, judged: 1 });
    expect(r.output.posts.map((p) => [p.url, p.confidence])).toEqual([[url, 99], [c(1), 75]]);
    expect(r.output.candidates.find((x) => x.url.endsWith('/r1'))).toMatchObject({ verdict: 'dropped', reason: 'same-board' });
    const unsure = await run(scripted([cand(url, { description: null })], [same(75)]), { 'ashby/initech': [...rest, on('a', { places: ['Canada'] })] }, setup2().run);
    expect(unsure).toMatchObject({ judged: 1 });
  });

  it('a link the board\'s pass judged and left out is not judged again', async () => {
    const r = await run(scripted([cand('https://jobs.ashbyhq.com/initech/a')], [same(40)]), { 'ashby/initech': [...rest, on('a', { places: ['Canada'] })] });
    expect(r).toMatchObject({ judged: 1, output: { posts: [] } });
  });

  it('a post under the company\'s own site that the search gives twice is stored once, as sure as the board made it', async () => {
    const url = 'https://initech.com/jobs?gh_jid=77';
    const r = await run(scripted([cand('https://job-boards.greenhouse.io/initech/jobs/77'), cand(url)], [same(75)]), { 'greenhouse/initech': [...rest, on('77', { url })] });
    expect(r.output.posts.map((p) => [p.url, p.confidence])).toEqual([[url, 99]]);
  });

  it('a board post the person took off is not kept again, and the search runs', async () => {
    sibling();
    const { run: r, job } = setup(PARSED);
    db().insert(jobPosts).values({ jobId: job.id, url: 'https://jobs.ashbyhq.com/initech/a', urlKey: 'jobs.ashbyhq.com/initech/a', site: 'Ashby', employer: true, confidence: 99, createdAt: new Date(), removedAt: new Date(), removedBy: 'person' }).run();
    expect(await run(scripted([cand(c(1))], [same()]), { 'ashby/initech': [...rest, on('a')] }, r)).toMatchObject({ searches: 1, output: { posts: [{ url: c(1) }] } });
  });
});
