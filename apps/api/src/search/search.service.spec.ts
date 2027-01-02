import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { copy, errorMessage, localDay, urlKey, type AdapterEntry, type SearchHit, type SearchInput } from '@jh/shared';
import { APICallError, LoadAPIKeyError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import { jobPosts, jobs, profile, runs, searches, searchAdapterState, searchHits, searchRuns, statusEvents } from '../db/schema';
import { makeFixture, seedRun, type Fixture } from '../jobs/test-helpers';
import { chromium } from 'playwright';
import { handlers } from '../pipeline/handlers';
import type { PipelineService } from '../pipeline/pipeline.service';
import type { LinkedinBrowser } from '../reader/linkedin-browser';
import { PlaywrightReader } from '../reader/page-reader';
import { startFixtureServer, type Route } from '../test/fixture-server';
import type { AdapterCtx, AdapterHit, AdapterResult, SearchAdapter } from './adapters/types';
import type { Fetcher } from './liveness';
import { SearchModule } from './search.module';
import { ADAPTERS, SearchService, type AdapterDeps } from './search.service';

/** A search model: each call takes the next queued reply (hits, an Error to throw, or 'hold' to wait for `release`). */
function searchAi() {
  const replies: (SearchHit[] | Error | 'hold')[] = [];
  const waits: ((o: SearchHit[] | Error) => void)[] = [];
  const prompts: string[] = [];
  let calls = 0;
  const models: Models = {
    ...fakeModels(),
    search: () =>
      new MockLanguageModelV4({
        modelId: 'mock-search',
        doGenerate: async (opts) => {
          calls++;
          prompts.push(opts.prompt.flatMap((m) => (Array.isArray(m.content) ? (m.content as { text?: string }[]) : [])).map((c) => c.text ?? '').join('\n'));
          let o = replies.shift() ?? [];
          if ((o as unknown) === 'abortable') {
            await new Promise((_, rej) => opts.abortSignal?.addEventListener('abort', () => rej(opts.abortSignal!.reason)));
          }
          if (o === 'hold') o = await new Promise<SearchHit[] | Error>((r) => waits.push(r));
          if (o instanceof Error) throw o;
          return {
            content: [{ type: 'text', text: JSON.stringify({ hits: o }) }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } },
            providerMetadata: { 'claude-code': { costUsd: 0.5 } },
            warnings: [],
          };
        },
      }),
  };
  const release = async (o: SearchHit[] | Error) => {
    await vi.waitFor(() => expect(waits.length).toBeGreaterThan(0));
    waits.shift()!(o);
  };
  return { models, replies, release, prompts, calls: () => calls };
}

const hit = (i: number, o: Partial<SearchHit> = {}): SearchHit => ({
  url: `https://boards.greenhouse.io/co${i}/jobs/${i}`, title: `Role ${i}`, company: `Co ${i}`, location: null, workMode: null, salary: null, snippet: 's', postedAt: null, ...o,
});
const input = (o: Partial<SearchInput> = {}): SearchInput => ({ name: 'S', queries: 'q', sites: '', everyHours: 24, cap: 10, ...o });

let f: Fixture;
let ai: ReturnType<typeof searchAi>;
let paused: { kind: 'ai_auth'; message: string } | undefined;
const pipe = { authEpoch: 3, state: () => ({ inFlightAi: 0, ...(paused && { aiPaused: paused }) }), pauseAi: vi.fn() };
/** url -> status; unlisted urls answer 200. */
let statuses: Map<string, number | string>;
const fetcher: Fetcher = async (url) => {
  const s = statuses.get(url) ?? 200;
  return typeof s === 'string' ? { status: 302, headers: { get: (n) => (n === 'location' ? s : null) } } : { status: s, headers: { get: () => null } };
};
let svc: SearchService;
const make = (fetch: Fetcher | null = fetcher, adapters: SearchAdapter[] = [], adapterDeps: AdapterDeps = { fetch: globalThis.fetch, lane: null, now: () => f.clock.t }) => {
  const s = new SearchService(f.handle, pipe as unknown as PipelineService, ai.models, () => f.clock.t, f.svc, fetch, adapters, adapterDeps);
  s.lookup = async () => [{ address: '93.184.216.34' }];
  return s;
};
beforeEach(async () => {
  f = await makeFixture();
  ai = searchAi();
  paused = undefined;
  statuses = new Map();
  svc = make();
  svc.onModuleInit();
});
afterEach(() => {
  svc.onModuleDestroy();
  f.cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
});

const db = () => f.handle.db;
const H = 3_600_000;
const runRow = (id: number) => db().select().from(searchRuns).where(eq(searchRuns.id, id)).get()!;
const settled = (id: number) => vi.waitFor(() => expect(runRow(id).state).not.toBe('running'));
const hitRows = (runId: number) => db().select().from(searchHits).where(eq(searchHits.runId, runId)).orderBy(asc(searchHits.id)).all();
const allRuns = () => db().select().from(searchRuns).orderBy(asc(searchRuns.id)).all();
const searchRow = (id: number) => db().select().from(searches).where(eq(searches.id, id)).get()!;
const jobCount = () => db().select().from(jobs).all().length;
const setPrefs = (p: object) => db().update(profile).set({ prefsJson: JSON.stringify(p) }).where(eq(profile.id, 1)).run();
/** The run's persisted adapter results; fails the test loudly when the column is null. */
const windowOf = (runId: number) => {
  const raw = runRow(runId).adapterResults;
  expect(raw).not.toBeNull();
  return JSON.parse(raw!) as { windowStart: string; entries: AdapterEntry[] };
};
/** Runs a manual search to the end with these hits; returns the run id. */
async function run(hits: SearchHit[], o: Partial<SearchInput> = {}) {
  const s = svc.create(input(o));
  ai.replies.push(hits);
  const { runId } = svc.start(s.id, 'manual');
  await settled(runId);
  return runId;
}
/** A job whose link is `url`, with a done read naming company and title. */
function job(url: string, company = 'Acme', title = 'Engineer'): number {
  const { id } = f.svc.create([url], false).created[0];
  seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: company, positionTitle: title, location: null, workMode: null, salary: null, description: '', technologies: [], benefits: [], companyClaims: [], postedBy: [], employer: null } });
  f.svc.markIngested(id);
  return id;
}

describe('an empty query', () => {
  // Titles/locations/lines: which of them carry text decides whether the web search is paid for.
  const cases: [string, object, string, boolean][] = [
    ['whitespace-only titles', { titles: ' \t ', locations: [] }, '', false],
    ['a whitespace-only location', { titles: '', locations: ['  '] }, ' \n ', false],
    ['a location with text', { titles: '', locations: [' ', 'NYC'] }, '', true],
    ['a title with text', { titles: ' Staff ', locations: [] }, '', true],
    ['query lines with text', { titles: '', locations: [] }, '\n q \n', true],
  ];
  it.each(cases)('%s', async (_n, prefs, queries, runs) => {
    setPrefs({ workMode: 'remote-only', ...prefs });
    const s = svc.create(input({ queries }));
    ai.replies.push([hit(1)]);
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    if (runs) return expect(runRow(runId).state).toBe('done');
    expect(runRow(runId)).toMatchObject({ state: 'failed', error: copy.search.noQuery, costUsd: null, found: 0 });
    expect(ai.calls()).toBe(0);
  });

  it('a scheduled trigger fails once, advances the schedule and is not run again by the next tick', async () => {
    setPrefs({ titles: '', locations: [] });
    const s = svc.create(input({ queries: '' }));
    db().update(searches).set({ nextRunAt: new Date(f.clock.t - H) }).run();
    svc.tick();
    const runId = allRuns()[0].id;
    await settled(runId);
    svc.tick();
    expect(allRuns()).toHaveLength(1);
    expect(runRow(runId)).toMatchObject({ state: 'failed', error: copy.search.noQuery });
    expect(searchRow(s.id).nextRunAt!.getTime()).toBeGreaterThan(f.clock.t);
    expect(ai.calls()).toBe(0);
  });
});

describe('start (I1)', () => {
  it('isRunning is true exactly while a run is running', async () => {
    const a = svc.create(input());
    expect(svc.isRunning()).toBe(false);
    ai.replies.push('hold');
    const { runId } = svc.start(a.id, 'manual');
    expect(svc.isRunning()).toBe(true);
    await ai.release([hit(1)]);
    await settled(runId);
    expect(svc.isRunning()).toBe(false);
  });
  it('a second start while one runs is refused; the unique index refuses a second running row', async () => {
    const a = svc.create(input());
    const b = svc.create(input());
    ai.replies.push('hold');
    const { runId } = svc.start(a.id, 'manual');
    expect(() => svc.start(b.id, 'manual')).toThrow(new ConflictException(copy.search.already));
    expect(() => db().insert(searchRuns).values({ searchId: b.id, trigger: 'manual', state: 'running', startedAt: new Date() }).run()).toThrow();
    await ai.release([hit(1)]);
    await settled(runId);
    expect(runRow(runId)).toMatchObject({ state: 'done', found: 1, added: 1, costUsd: 0.5, phase: null });
    expect(allRuns()).toHaveLength(1);
    expect(ai.calls()).toBe(1);
  });

  it('an unknown search is 404 and starts nothing', () => {
    expect(() => svc.start(999, 'manual')).toThrow('Search 999 not found');
    expect(allRuns()).toHaveLength(0);
  });
});

describe('hand off (I2, I3, I9)', () => {
  it('30 survivors, cap 10: one create with 10 urls, 10 added, 20 over_cap', async () => {
    const create = vi.spyOn(f.svc, 'create');
    const hits = Array.from({ length: 30 }, (_, i) => hit(i));
    const runId = await run(hits);
    const real = create.mock.calls.filter(([, dry]) => !dry);
    expect(real).toHaveLength(1);
    expect(real[0][0]).toEqual(hits.slice(0, 10).map((h) => h.url));
    const rows = hitRows(runId);
    expect(rows.filter((r) => r.verdict === 'added').map((r) => r.url)).toEqual(hits.slice(0, 10).map((h) => h.url));
    expect(rows.filter((r) => r.verdict === 'over_cap')).toHaveLength(20);
    expect(jobCount()).toBe(10);
    expect(runRow(runId)).toMatchObject({ found: 30, added: 10 });
    expect(rows.filter((r) => r.verdict === 'added').every((r) => r.jobId !== null)).toBe(true);
  });

  it('every hit gets exactly one row in search order; every dropped row has a reason', async () => {
    job('https://jobs.lever.co/x/in-app');
    const hits = [hit(1), hit(1), { ...hit(2), url: 'not a url' }, { ...hit(3), url: 'http://127.0.0.1:3410/x' }, { ...hit(4), url: 'https://jobs.lever.co/x/in-app' }, hit(5), hit(6)];
    const runId = await run(hits, { cap: 1 });
    const rows = hitRows(runId);
    expect(rows.map((r) => r.url)).toEqual(hits.map((h) => h.url));
    expect(rows.map((r) => [r.verdict, r.reason])).toEqual([
      ['added', null], ['dropped', 'repeated'], ['dropped', 'not_a_post'], ['dropped', 'not_a_post'], ['dropped', 'in_app'], ['over_cap', null], ['over_cap', null],
    ]);
    // The runs view's grouped count query agrees with the rows: every verdict bucket, not just one.
    expect(svc.runs(1).runs[0].counts).toEqual({ added: 1, dropped: 4, overCap: 2 });
  });

  it('a search with no hits finishes with no rows', async () => {
    const runId = await run([]);
    expect(runRow(runId)).toMatchObject({ state: 'done', found: 0, added: 0 });
    expect(hitRows(runId)).toHaveLength(0);
    expect(svc.runs(1).runs[0].counts).toEqual({ added: 0, dropped: 0, overCap: 0 }); // the grouped query returns nothing: every count stays at its seeded zero
  });

  it('create throwing in the hand-off fails the run: no hit rows, no jobs (one txn), and the next run works', async () => {
    const real = f.svc.create.bind(f.svc);
    const spy = vi.spyOn(f.svc, 'create').mockImplementation((urls, dry) => {
      if (dry) return real(urls, dry);
      real(urls.slice(0, 1), false); // one job written before the throw: the txn must roll it back
      throw new Error('disk full');
    });
    const runId = await run([hit(1), hit(2)]);
    // The search call was paid: its cost and what it found survive the failure.
    expect(runRow(runId)).toMatchObject({ state: 'failed', error: errorMessage('unknown', { message: 'disk full' }), costUsd: 0.5, found: 2 });
    expect(hitRows(runId)).toHaveLength(0);
    expect(jobCount()).toBe(0);
    spy.mockRestore();
    const again = await run([hit(1), hit(2)]);
    expect(runRow(again)).toMatchObject({ state: 'done', added: 2 });
  });

  it('nothing in search/ inserts jobs itself (I9)', () => {
    const dir = __dirname;
    const src = readdirSync(dir).filter((n) => n.endsWith('.ts') && !n.endsWith('.spec.ts')).map((n) => readFileSync(join(dir, n), 'utf8'));
    expect(src.length).toBeGreaterThan(0);
    expect(src.join('\n')).not.toMatch(/insert\(\s*jobs\b/);
  });

  it('hostile titles and companies are stored and shown verbatim', async () => {
    const names = ['A B', 'line\nbreak', '$HOME', 'a|b', '[x]', '*', '-rf'];
    // Titles differ past the punctuation: "A B" and "a|b" are one role key otherwise.
    const hits = names.map((n, i) => hit(i, { title: `${n} ${i}`, company: n }));
    const runId = await run(hits);
    expect(hitRows(runId).map((r) => [r.title, r.company, r.verdict])).toEqual(names.map((n, i) => [`${n} ${i}`, n, 'added']));
    expect(svc.runHits(searchRow(1).id, runId).map((h) => h.company)).toEqual(names);
  });
});

describe('filter', () => {
  describe('known posts (I6)', () => {
    /** A live post row of `jobId` at `url`. */
    const post = (jobId: number, url: string, o: Partial<typeof jobPosts.$inferInsert> = {}) => {
      const k = urlKey(url);
      if (!('key' in k)) throw new Error('bad url');
      db().insert(jobPosts).values({ jobId, url, urlKey: k.key, site: 'Board', employer: false, confidence: 90, createdAt: new Date(f.clock.t), ...o }).run();
    };

    it('a hit whose link is a live known post is dropped as known_post, can be added, and Add anyway creates the job; its neighbours are added', async () => {
      const a = job('https://jobs.lever.co/a/1');
      post(a, 'https://board.example/acme-1');
      const fetched: string[] = [];
      svc.onModuleDestroy();
      svc = make(async (url, init) => (fetched.push(url), fetcher(url, init)));
      svc.onModuleInit();
      const before = jobCount();
      // the hit's own spelling of the link differs from the stored one: both are keyed by urlKey
      const url = 'https://board.example/acme-1/?utm_source=x';
      const runId = await run([hit(1, { url }), hit(2)], { cap: 1 });
      expect(hitRows(runId).map((r) => [r.verdict, r.reason, r.detail])).toEqual([['dropped', 'known_post', 'Acme - Engineer (Inbox)'], ['added', null, null]]);
      expect(fetched).toEqual([hit(2).url]);
      expect(jobCount()).toBe(before + 1);
      const h = svc.runHits(searchRow(1).id, runId)[0];
      expect([h.text, h.canAdd]).toEqual(['Another post of Acme - Engineer (Inbox)', true]);
      const { jobId } = await svc.addAnyway(h.id);
      expect(db().select().from(jobs).where(eq(jobs.id, jobId)).get()!.urlKey).toBe((urlKey(url) as { key: string }).key);
      expect(jobCount()).toBe(before + 2);
    });

    it('a removed post, and another posting on the owner\'s own job board, are not marked', async () => {
      const a = job('https://boards.greenhouse.io/acme/jobs/1');
      post(a, 'https://board.example/removed', { removedAt: new Date(f.clock.t), removedBy: 'person' });
      post(a, 'https://boards.greenhouse.io/acme/jobs/2');
      const runId = await run([hit(1, { url: 'https://board.example/removed' }), hit(2, { url: 'https://boards.greenhouse.io/acme/jobs/2' })]);
      expect(hitRows(runId).map((r) => [r.verdict, r.reason])).toEqual([['added', null], ['added', null]]);
    });

    it('a folded copy\'s link is in the app as the job it is a post of: its label, its id, on the run and on Add anyway', async () => {
      const root = job('https://jobs.lever.co/a/1'), copy = job('https://board.example/copy', 'Acme', 'Lead');
      db().update(jobs).set({ status: 'done', outcome: 'Abandoned', duplicateOf: root }).where(eq(jobs.id, copy)).run();
      db().insert(statusEvents).values({ jobId: copy, fromStatus: 'initialized', toStatus: 'done', outcome: 'Abandoned', note: 'duplicate', at: new Date(f.clock.t) }).run();
      const runId = await run([hit(1, { url: 'https://board.example/copy' })]);
      expect(hitRows(runId).map((r) => [r.reason, r.detail])).toEqual([['in_app', 'Acme - Engineer (Inbox)']]);
      const [h] = svc.runHits(searchRow(1).id, runId);
      expect(h.jobId).toBe(root);
    });

    it('a link a post search finds during the run\'s own checks is still added, as before', async () => {
      const a = job('https://jobs.lever.co/a/1');
      svc.onModuleDestroy();
      svc = make(async (url, init) => (post(a, url), fetcher(url, init)));
      svc.onModuleInit();
      const runId = await run([hit(1)]);
      expect(hitRows(runId).map((r) => r.verdict)).toEqual(['added']);
    });

    it('a link that is no link has no owner', () => {
      expect(f.svc.knownPostLabel('not a link')).toBeNull();
    });
  });

  it('a link that is a job in any status, archived included, is in_app and never created again (I4)', async () => {
    const archived = job('https://jobs.lever.co/a/1', 'Arch', 'One');
    f.svc.patch(archived, { archived: true });
    const done = job('https://jobs.lever.co/a/2', 'Fin', 'Two');
    f.svc.setStatus(done, 'done', 'user', { outcome: 'Rejected' });
    const dismissed = job('https://jobs.lever.co/a/3', 'Dis', 'Three');
    f.svc.setStatus(dismissed, 'done', 'system', { outcome: 'Abandoned', note: 'below the line' });
    const bare = f.svc.create(['https://jobs.lever.co/a/4'], false).created[0].id; // no read yet
    const before = jobCount();
    const runId = await run([hit(1, { url: 'https://jobs.lever.co/a/1' }), hit(2, { url: 'https://jobs.lever.co/a/2/' }), hit(3, { url: 'https://jobs.lever.co/a/3' }), hit(4, { url: 'https://jobs.lever.co/a/4' })]);
    expect(jobCount()).toBe(before);
    expect(hitRows(runId).map((r) => [r.verdict, r.reason, r.detail])).toEqual([
      ['dropped', 'in_app', 'Arch - One (Archived)'],
      ['dropped', 'in_app', 'Fin - Two (Finished, Rejected)'],
      ['dropped', 'in_app', 'Dis - Three (Finished, Abandoned)'],
      ['dropped', 'in_app', 'https://jobs.lever.co/a/4 (Being read)'],
    ]);
    expect(bare).toBeGreaterThan(0);
  });

  it('an archived link is dropped before the hand-off, so it takes no cap slot and is never fetched (I4)', async () => {
    const archived = job('https://jobs.lever.co/a/1', 'Arch', 'One');
    f.svc.patch(archived, { archived: true });
    const fetched: string[] = [];
    svc.onModuleDestroy();
    svc = make(async (url, init) => (fetched.push(url), fetcher(url, init)));
    svc.onModuleInit();
    const before = jobCount();
    const runId = await run([hit(1, { url: 'https://jobs.lever.co/a/1' }), hit(2)], { cap: 1 });
    expect(hitRows(runId).map((r) => [r.verdict, r.reason, r.detail])).toEqual([['dropped', 'in_app', 'Arch - One (Archived)'], ['added', null, null]]);
    expect(jobCount()).toBe(before + 1);
    expect(fetched).toEqual([hit(2).url]);
  });

  it('a LinkedIn link is never fetched by the liveness step and is kept; a neighbour in the batch is still checked', async () => {
    const li = 'https://www.linkedin.com/jobs/view/123/';
    const fetched: string[] = [];
    svc.onModuleDestroy();
    svc = make(async (url, init) => (fetched.push(url), fetcher(url, init)));
    svc.onModuleInit();
    statuses.set(hit(2).url, 404);
    const runId = await run([hit(1, { url: li }), hit(2)]);
    expect(hitRows(runId).map((r) => [r.verdict, r.reason])).toEqual([['added', null], ['dropped', 'gone']]);
    expect(fetched).toEqual([hit(2).url]);
  });

  it('a 404 is gone, an unsafe redirect is not_a_post, a 403 passes; gone is sticky for the next run, same_role is not', async () => {
    const urls = [hit(1).url, hit(2).url, hit(3).url];
    statuses.set(urls[0], 404).set(urls[1], 'http://localhost/x').set(urls[2], 403);
    const r1 = await run([hit(1), hit(2), hit(3), hit(1)]);
    expect(hitRows(r1).map((r) => [r.verdict, r.reason, r.detail])).toEqual([
      ['dropped', 'gone', 'HTTP 404'], ['dropped', 'not_a_post', copy.search.privateRedirect], ['added', null, null], ['dropped', 'repeated', null],
    ]);
    statuses.clear();
    const r2 = await run([hit(1), hit(2)]);
    expect(hitRows(r2).map((r) => [r.verdict, r.reason, r.detail])).toEqual([['dropped', 'seen', 'Post is gone (HTTP 404)'], ['added', null, null]]);
  });

  it('with no fetcher, liveness is skipped: every survivor passes', async () => {
    svc.onModuleDestroy();
    svc = make(null);
    statuses.set(hit(1).url, 404);
    const runId = await run([hit(1)]);
    expect(hitRows(runId)[0].verdict).toBe('added');
  });

  it('same_role: a job in the app with the role drops the hit with its label; a dead copy never hides a live one (I12)', async () => {
    job('https://jobs.lever.co/old/1', 'Initech', 'Platform Engineer');
    statuses.set(hit(2).url, 404);
    const runId = await run([
      hit(1, { company: 'Initech, Inc.', title: 'Platform Engineer' }),
      hit(2, { company: 'Globex', title: 'Staff Engineer' }),
      hit(3, { company: 'Globex', title: 'Staff Engineer' }),
      hit(4, { company: 'Globex', title: 'Staff Engineer' }),
    ]);
    expect(hitRows(runId).map((r) => [r.verdict, r.reason, r.detail])).toEqual([
      ['dropped', 'same_role', 'Initech - Platform Engineer (Inbox)'],
      ['dropped', 'gone', 'HTTP 404'],
      ['added', null, null],
      ['dropped', 'same_role', 'Globex - Staff Engineer'],
    ]);
  });

  it('a link in the app holds its role for later hits even before its read (in_app counts in pass 2)', async () => {
    f.svc.create(['https://jobs.lever.co/x/1'], false);
    const runId = await run([hit(1, { url: 'https://jobs.lever.co/x/1', company: 'Globex', title: 'Staff' }), hit(2, { company: 'Globex', title: 'Staff' })]);
    expect(hitRows(runId).map((r) => [r.reason, r.detail])).toEqual([['in_app', 'https://jobs.lever.co/x/1 (Being read)'], ['same_role', 'Globex - Staff']]);
  });

  it('roleIndex: the first job by id labels a role; the typed client keys it; a malformed read keys nothing and breaks nothing', async () => {
    job('https://jobs.lever.co/r/1', 'Initech', 'Platform Engineer');
    const second = job('https://jobs.lever.co/r/2', 'Initech', 'Platform Engineer');
    f.svc.setStatus(second, 'applied', 'user');
    const viaAgency = job('https://jobs.lever.co/r/3', 'Hays', 'Data Lead');
    db().update(jobs).set({ clientOverride: 'Umbrella' }).where(eq(jobs.id, viaAgency)).run();
    const bad = f.svc.create(['https://jobs.lever.co/r/4'], false).created[0].id;
    seedRun(f, { jobId: bad, kind: 'read', state: 'done', output: { companyName: 7, positionTitle: { x: 1 }, postedBy: 3 } });
    expect(f.svc.roleIndex()).toEqual(new Map([
      ['initech\nplatform engineer', 'Initech - Platform Engineer (Inbox)'],
      ['umbrella\ndata lead', expect.stringContaining('Data Lead (Inbox)')],
    ]));
    const runId = await run([hit(1, { company: 'Umbrella', title: 'Data Lead' })]);
    expect(hitRows(runId)[0].reason).toBe('same_role');
  });

  it('pay: a readable minimum drops a lower top; an unreadable one turns the rule off and notes it', async () => {
    setPrefs({ minSalary: '$170,000' });
    const low = hit(1, { salary: '$120,000 - $143,706' });
    const r1 = await run([low, hit(2, { salary: '$200k' })]);
    expect(hitRows(r1).map((r) => [r.reason, r.detail])).toEqual([['pay', 'Top $143,706, you want $170,000'], [null, null]]);
    expect(runRow(r1).note).toBeNull();
    // A later search with a lower minimum still drops it as seen, and says why it was dropped first.
    setPrefs({ minSalary: '$100,000' });
    const again = await run([low]);
    expect(hitRows(again).map((r) => [r.reason, r.detail])).toEqual([['seen', 'Pay below your minimum (Top $143,706, you want $170,000)']]);
    expect(svc.runHits(runRow(again).searchId, again)[0].text).toBe('Dropped by an earlier search: Pay below your minimum (Top $143,706, you want $170,000)');
    setPrefs({ minSalary: '£90k' });
    const r2 = await run([hit(3, { salary: '$1' })]);
    expect(runRow(r2).note).toBe(copy.search.payOff);
    expect(hitRows(r2)[0].verdict).toBe('added');
    setPrefs({ minSalary: '  ' });
    const r3 = await run([]);
    expect(runRow(r3).note).toBeNull();
  });

  it('remote-only drops an on-site hit', async () => {
    setPrefs({ workMode: 'remote-only' });
    const runId = await run([hit(1, { workMode: 'On-site' }), hit(2, { workMode: null })]);
    expect(hitRows(runId).map((r) => [r.verdict, r.reason])).toEqual([['dropped', 'not_remote'], ['added', null]]);
  });
});

describe('host safety step', () => {
  const at = (i: number) => hit(i, { url: `https://h${i}.example.com/j` });

  it('25 survivors whose fetches all hang past the 30 s budget: the one whose name resolves to 10.0.0.5 is dropped, never created', async () => {
    vi.useFakeTimers();
    svc.onModuleDestroy();
    svc = make(() => new Promise(() => undefined));
    svc.lookup = async (h) => [{ address: h === 'h20.example.com' ? '10.0.0.5' : '93.184.216.34' }];
    const s = svc.create(input({ cap: 30 }));
    ai.replies.push(Array.from({ length: 25 }, (_, i) => at(i)));
    const { runId } = svc.start(s.id, 'manual');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runRow(runId)).toMatchObject({ state: 'done', found: 25, added: 24 });
    const rows = hitRows(runId);
    expect(rows.filter((r) => r.verdict !== 'added').map((r) => [r.url, r.reason, r.detail])).toEqual([[at(20).url, 'not_a_post', copy.search.privateAddress]]);
    expect(db().select().from(jobs).all().map((j) => j.url)).not.toContain(at(20).url);
  });

  // The host step ends at 15 s; a link it never reached is not handed off, even when the HTTP step's own budget runs out before its hop check.
  it('35 hosts whose first lookups hang: the links the host step never reached are dropped, the private one among them never created', async () => {
    vi.useFakeTimers();
    const looked: [string, number][] = [];
    const t0 = Date.now();
    // The host step's lookup hangs; a later one (the HTTP step's per-hop check) answers public at once.
    svc.lookup = (h) => {
      const again = looked.some(([x]) => x === h);
      looked.push([h, Date.now() - t0]);
      return h === 'intranet.example.com' ? Promise.resolve([{ address: '127.0.0.1' }]) : again ? Promise.resolve([{ address: '93.184.216.34' }]) : new Promise(() => undefined);
    };
    const s = svc.create(input({ cap: 25 }));
    const priv = hit(99, { url: 'https://intranet.example.com/jobs/1' });
    ai.replies.push([...Array.from({ length: 35 }, (_, i) => at(i)), priv]);
    const { runId } = svc.start(s.id, 'manual');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(runRow(runId).state).toBe('done');
    const rows = hitRows(runId);
    const skipped = rows.filter((r) => r.detail === copy.search.hostUnchecked);
    expect(skipped.map((r) => r.url)).toContain(priv.url);
    expect(skipped.every((r) => r.verdict === 'dropped' && r.reason === 'not_a_post')).toBe(true);
    expect(skipped.length).toBeLessThan(36);
    expect(rows.filter((r) => r.verdict !== 'dropped').length).toBe(36 - skipped.length); // a lookup that timed out at 5 s passes (ruling)
    expect(db().select().from(jobs).all().map((j) => j.url)).not.toContain(priv.url);
    // Nor sent on to the HTTP step: its per-hop check (from 15 s) would look their hosts up again; the checked ones hang there before that.
    const late = new Set(looked.filter(([, t]) => t >= 15_000).map(([h]) => h));
    expect(skipped.filter((r) => late.has(new URL(r.url).hostname))).toEqual([]);
  });

  it('a lookup hung past 5 s passes', async () => {
    vi.useFakeTimers();
    svc.lookup = (h) => (h === 'h1.example.com' ? new Promise(() => undefined) : Promise.resolve([{ address: '93.184.216.34' }]));
    const s = svc.create(input());
    ai.replies.push([at(1), at(2)]);
    const { runId } = svc.start(s.id, 'manual');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runRow(runId)).toMatchObject({ state: 'done', added: 2 });
  });

  it('several units: only the private host is dropped, and the HTTP step never looks it up again', async () => {
    const lookup = vi.fn(async (h: string) => [{ address: h === 'h2.example.com' ? '192.168.1.1' : '93.184.216.34' }]);
    svc.lookup = lookup;
    statuses.set(at(3).url, 404);
    const runId = await run([at(1), at(2), at(3)]);
    expect(hitRows(runId).map((r) => [r.verdict, r.reason, r.detail])).toEqual([['added', null, null], ['dropped', 'not_a_post', copy.search.privateAddress], ['dropped', 'gone', 'HTTP 404']]);
    expect(lookup.mock.calls.filter(([h]) => h === 'h2.example.com')).toHaveLength(1);
  });

  it('a redirect to a private address keeps its own detail', async () => {
    statuses.set(at(1).url, 'http://127.0.0.1/');
    const runId = await run([at(1)]);
    expect(hitRows(runId).map((r) => [r.reason, r.detail])).toEqual([['not_a_post', copy.search.privateRedirect]]);
  });

  it('a link whose redirect chain the HTTP budget cut short is dropped as unchecked, never created, and Add anyway refuses it', async () => {
    vi.useFakeTimers();
    svc.onModuleDestroy();
    svc = make((url, init) =>
      url === at(1).url
        ? Promise.resolve({ status: 302, headers: { get: (n) => (n === 'location' ? 'https://slow.example.com/next' : null) } })
        : url.includes('slow') ? new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))) : fetcher(url, init));
    const s = svc.create(input());
    ai.replies.push([at(1), at(2)]);
    const { runId } = svc.start(s.id, 'manual');
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
    expect(hitRows(runId).map((r) => [r.verdict, r.reason, r.detail])).toEqual([['dropped', 'not_a_post', copy.search.redirectUnchecked], ['added', null, null]]);
    expect(db().select().from(jobs).all().map((j) => j.url)).toEqual([at(2).url]);
    const view = svc.runHits(s.id, runId)[0];
    expect(view).toMatchObject({ text: 'Could not be checked in time', canAdd: false });
    await expect(svc.addAnyway(view.id)).rejects.toThrow(copy.search.cantAdd);
  });

  it.each(['lookup', 'fetch'] as const)('shutdown during the %s step fails the run as stopped: no jobs, no hits', async (step) => {
    let reached = false;
    svc.onModuleDestroy();
    svc = make(step === 'fetch' ? (_u, init) => ((reached = true), new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))))) : fetcher);
    if (step === 'lookup') svc.lookup = () => ((reached = true), new Promise(() => undefined));
    const s = svc.create(input());
    ai.replies.push([at(1), at(2)]);
    const { runId } = svc.start(s.id, 'manual');
    await vi.waitFor(() => expect(reached).toBe(true));
    svc.onModuleDestroy();
    await settled(runId);
    expect(runRow(runId)).toMatchObject({ state: 'failed', error: copy.search.restarted, costUsd: 0.5, found: 2 });
    expect(jobCount()).toBe(0);
    expect(hitRows(runId)).toHaveLength(0);
  });
});

describe('failures', () => {
  it('phase reads searching during the call and filtering during liveness', async () => {
    let free: () => void = () => undefined;
    svc.onModuleDestroy();
    svc = make(async () => {
      await new Promise<void>((r) => (free = r));
      return { status: 200, headers: { get: () => null } };
    });
    const s = svc.create(input());
    ai.replies.push('hold');
    const { runId } = svc.start(s.id, 'manual');
    expect(runRow(runId).phase).toBe('searching');
    await ai.release([hit(1)]);
    await vi.waitFor(() => expect(runRow(runId).phase).toBe('filtering'));
    free();
    await settled(runId);
    expect(runRow(runId)).toMatchObject({ state: 'done', phase: null, added: 1 });
  });

  it('a link that became a job between the dry run and the hand-off is dropped in_app, not added twice', async () => {
    const id = job(hit(1).url, 'Raced', 'Role');
    const real = f.svc.create.bind(f.svc);
    vi.spyOn(f.svc, 'create').mockImplementation((urls, dry) => (dry ? real([], true) : real(urls, dry))); // the dry run saw nothing
    const runId = await run([hit(1), hit(2)]);
    expect(hitRows(runId).map((r) => [r.verdict, r.reason, r.detail])).toEqual([['dropped', 'in_app', 'Raced - Role (Inbox)'], ['added', null, null]]);
    expect(runRow(runId).added).toBe(1);
    expect(id).toBe(1);
  });

  it('a run no longer running when the call returns writes no jobs and no hits', async () => {
    const logs = vi.spyOn(Logger.prototype, 'log');
    const s = svc.create(input());
    ai.replies.push('hold');
    const { runId } = svc.start(s.id, 'manual');
    db().update(searchRuns).set({ state: 'failed', error: 'elsewhere' }).run();
    await ai.release([hit(1)]);
    await vi.waitFor(() => expect(logs).toHaveBeenCalledWith(expect.objectContaining({ event: 'search-done', runId })));
    expect(jobCount()).toBe(0);
    expect(hitRows(runId)).toHaveLength(0);
    expect(runRow(runId).error).toBe('elsewhere');
  });

  it('shutdown aborts the call: the run fails', async () => {
    ai.replies.push('abortable' as never);
    const s = svc.create(input());
    const { runId } = svc.start(s.id, 'manual');
    await vi.waitFor(() => expect(ai.calls()).toBe(1));
    svc.onModuleDestroy();
    await settled(runId);
    expect(runRow(runId).state).toBe('failed');
  });

  it('shutdown frees a call whose model ignores the abort: the run fails at once, not at the 10-minute bound', async () => {
    svc.timeoutMs = 600_000;
    ai.replies.push('hold');
    const s = svc.create(input());
    const { runId } = svc.start(s.id, 'manual');
    await vi.waitFor(() => expect(ai.calls()).toBe(1));
    svc.onModuleDestroy();
    await settled(runId);
    expect(runRow(runId)).toMatchObject({ state: 'failed' });
  });

  it('a timeout fails the run with the timeout message', async () => {
    svc.timeoutMs = 30;
    const s = svc.create(input());
    ai.replies.push('hold');
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    expect(runRow(runId).error).toBe(errorMessage('ai_timeout', { message: 'x', minutes: 30 / 60_000 }));
    expect(pipe.pauseAi).not.toHaveBeenCalled();
  });

  it('a plain error fails the run, does not pause, and leaves the schedule advanced', async () => {
    const s = svc.create(input());
    ai.replies.push(new Error('boom'));
    db().update(searches).set({ nextRunAt: new Date(f.clock.t - H) }).run();
    svc.tick();
    const runId = allRuns()[0].id;
    await settled(runId);
    expect(runRow(runId)).toMatchObject({ state: 'failed', trigger: 'catch_up' });
    expect(pipe.pauseAi).not.toHaveBeenCalled();
    expect(searchRow(s.id).nextRunAt!.getTime()).toBe(f.clock.t + 24 * H);
  });
});

describe('schedule (I6, I7, I8, I14)', () => {
  it('a running row at boot is failed and not re-run (I6)', () => {
    const s = svc.create(input());
    db().insert(searchRuns).values({ searchId: s.id, trigger: 'schedule', state: 'running', startedAt: new Date(f.clock.t - H) }).run();
    db().update(searches).set({ nextRunAt: new Date(f.clock.t + 23 * H) }).run(); // advanced at its start
    svc.onModuleInit();
    expect(allRuns()).toMatchObject([{ state: 'failed', error: copy.search.restarted }]);
    svc.tick();
    expect(allRuns()).toHaveLength(1);
  });

  it('a search 3 days overdue runs once as catch_up; next = start + 24h (I7)', async () => {
    const s = svc.create(input());
    db().update(searches).set({ nextRunAt: new Date(f.clock.t - 72 * H) }).run();
    f.clock.t += 60_000;
    svc.tick();
    await settled(allRuns()[0].id);
    const start = allRuns()[0].startedAt.getTime();
    expect(allRuns()).toMatchObject([{ trigger: 'catch_up', state: 'done' }]);
    expect(searchRow(s.id).nextRunAt!.getTime()).toBe(start + 24 * H);
    svc.tick();
    expect(allRuns()).toHaveLength(1);
    f.clock.t = start + 24 * H;
    svc.tick();
    await settled(allRuns()[1].id);
    expect(allRuns()[1].trigger).toBe('schedule');
  });

  it('the tick takes the oldest due search, and skips while a run runs', async () => {
    const a = svc.create(input({ name: 'a' }));
    const b = svc.create(input({ name: 'b' }));
    db().update(searches).set({ nextRunAt: new Date(f.clock.t - H) }).where(eq(searches.id, a.id)).run();
    db().update(searches).set({ nextRunAt: new Date(f.clock.t - 2 * H) }).where(eq(searches.id, b.id)).run();
    const errors = vi.spyOn(Logger.prototype, 'error');
    ai.replies.push('hold');
    svc.tick();
    svc.tick();
    expect(allRuns().map((r) => r.searchId)).toEqual([b.id]);
    expect(errors).not.toHaveBeenCalled(); // skipped, not refused by start
    await ai.release([]);
    await settled(allRuns()[0].id);
    svc.tick();
    await settled(allRuns()[1].id);
    expect(allRuns().map((r) => r.searchId)).toEqual([b.id, a.id]);
  });

  it('the timer ticks every 60 s', () => {
    vi.useFakeTimers();
    const tick = vi.spyOn(svc, 'tick').mockImplementation(() => undefined);
    svc.startTimer();
    vi.advanceTimersByTime(59_999);
    expect(tick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(tick).toHaveBeenCalledTimes(1);
    svc.stopTimer();
    vi.advanceTimersByTime(120_000);
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('paused: start is refused and the tick skips (I8)', () => {
    const s = svc.create(input());
    db().update(searches).set({ nextRunAt: new Date(f.clock.t - H) }).run();
    paused = { kind: 'ai_auth', message: 'logged out' };
    expect(() => svc.start(s.id, 'manual')).toThrow(new ConflictException(errorMessage('ai_auth', { message: 'logged out' })));
    const errors = vi.spyOn(Logger.prototype, 'error');
    svc.tick();
    expect(allRuns()).toHaveLength(0);
    expect(errors).not.toHaveBeenCalled();
    expect(svc.list().aiPaused).toEqual(paused);
  });

  it('a sign-in during the run: the pause carries the epoch the run STARTED with, and the scheduled run still stays due', async () => {
    const s = svc.create(input());
    const due = new Date(f.clock.t - H);
    db().update(searches).set({ nextRunAt: due }).run();
    ai.replies.push('hold');
    f.clock.t += 60_000;
    svc.tick();
    pipe.authEpoch = 4; // the friend signed in while the call was out
    await ai.release(new LoadAPIKeyError({ message: 'logged out' }));
    await settled(allRuns()[0].id);
    pipe.authEpoch = 3;
    expect(pipe.pauseAi).toHaveBeenCalledWith('ai_auth', 'logged out', 3);
    expect(searchRow(s.id).nextRunAt).toEqual(due); // the reschedule restore is unconditional
  });

  it('a scheduled run failing as a pause pauses Claude and stays due; it runs after Resume (I8)', async () => {
    const s = svc.create(input());
    const due = new Date(f.clock.t - H);
    db().update(searches).set({ nextRunAt: due }).run();
    ai.replies.push(new LoadAPIKeyError({ message: 'logged out' }));
    f.clock.t += 60_000;
    svc.tick();
    await settled(allRuns()[0].id);
    expect(pipe.pauseAi).toHaveBeenCalledWith('ai_auth', 'logged out', 3);
    expect(searchRow(s.id).nextRunAt).toEqual(due);
    paused = { kind: 'ai_auth', message: 'logged out' };
    svc.tick();
    expect(allRuns()).toHaveLength(1);
    paused = undefined;
    svc.tick();
    await settled(allRuns()[1].id);
    expect(allRuns()[1]).toMatchObject({ state: 'done' });
  });

  it('a pause failure does not restore when the frequency changed meanwhile, nor for a manual run', async () => {
    const s = svc.create(input());
    const due = new Date(f.clock.t - H);
    db().update(searches).set({ nextRunAt: due }).run();
    ai.replies.push('hold');
    svc.tick();
    svc.update(s.id, input({ everyHours: 168 }));
    const changed = searchRow(s.id).nextRunAt;
    await ai.release(new LoadAPIKeyError({ message: 'x' }));
    await settled(allRuns()[0].id);
    expect(searchRow(s.id).nextRunAt).toEqual(changed);

    const m = svc.create(input());
    f.clock.t += H; // the manual start's next_run_at differs from the one create set
    ai.replies.push(new LoadAPIKeyError({ message: 'x' }));
    const { runId } = svc.start(m.id, 'manual');
    await settled(runId);
    expect(searchRow(m.id).nextRunAt!.getTime()).toBe(f.clock.t + 24 * H);
  });

  it('a pause failure does not restore once the search was turned off', async () => {
    const s = svc.create(input());
    db().update(searches).set({ nextRunAt: new Date(f.clock.t - H) }).run();
    ai.replies.push('hold');
    svc.tick();
    svc.update(s.id, input({ everyHours: null }));
    await ai.release(new LoadAPIKeyError({ message: 'x' }));
    await settled(allRuns()[0].id);
    expect(searchRow(s.id).nextRunAt).toBeNull();
  });

  it('a new daily search is not due a minute later; off is never due (I14)', () => {
    const s = svc.create(input());
    expect(s.nextRunAt).toBe(new Date(f.clock.t + 24 * H).toISOString());
    expect(svc.create(input({ everyHours: null })).nextRunAt).toBeNull();
    f.clock.t += 60_000;
    svc.tick();
    expect(allRuns()).toHaveLength(0);
  });

  it('a deleted search that is due first never blocks the live one behind it', async () => {
    const gone = svc.create(input({ everyHours: 24 }));
    const live = svc.create(input({ everyHours: 24 }));
    svc.remove(gone.id);
    db().update(searches).set({ nextRunAt: new Date(f.clock.t - 2 * H) }).where(eq(searches.id, gone.id)).run();
    db().update(searches).set({ nextRunAt: new Date(f.clock.t - H) }).where(eq(searches.id, live.id)).run();
    ai.replies.push([]);
    svc.tick();
    expect(allRuns().map((r) => r.searchId)).toEqual([live.id]);
    await settled(allRuns()[0].id);
  });

  it('update: turning on is now + every; another frequency is last start + every; off is null; same frequency keeps it', async () => {
    const s = svc.create(input({ everyHours: null }));
    const runId = (ai.replies.push([]), svc.start(s.id, 'manual')).runId;
    await settled(runId);
    const start = runRow(runId).startedAt.getTime();
    f.clock.t += 5 * H;
    expect(svc.update(s.id, input({ everyHours: 24 })).nextRunAt).toBe(new Date(f.clock.t + 24 * H).toISOString());
    expect(svc.update(s.id, input({ everyHours: 24, name: 'same' })).nextRunAt).toBe(new Date(f.clock.t + 24 * H).toISOString());
    expect(svc.update(s.id, input({ everyHours: 12, name: 'renamed' })).nextRunAt).toBe(new Date(start + 12 * H).toISOString());
    expect(svc.update(s.id, input({ everyHours: 12, cap: 3 }))).toMatchObject({ nextRunAt: new Date(start + 12 * H).toISOString(), cap: 3 });
    expect(svc.update(s.id, input({ everyHours: null })).nextRunAt).toBeNull();
    const fresh = svc.create(input({ everyHours: 24 }));
    expect(svc.update(fresh.id, input({ everyHours: 72 })).nextRunAt).toBe(new Date(f.clock.t + 72 * H).toISOString());
  });
});

describe('remove (I13)', () => {
  it('refused while its run runs; afterwards the search is gone from every route, its runs and hits stay (the reader guard\'s marker)', async () => {
    const other = svc.create(input());
    const otherRun = await run([hit(9)]);
    const s = svc.create(input({ everyHours: 24 }));
    ai.replies.push('hold');
    const { runId } = svc.start(s.id, 'manual');
    expect(() => svc.remove(s.id)).toThrow(new ConflictException(copy.search.running));
    expect(svc.list().searches.find((x) => x.id === s.id)?.running).toBe(true);
    await ai.release([hit(1), hit(2)]);
    await settled(runId);
    const hits = hitRows(runId);
    svc.remove(s.id);
    expect(svc.list().searches.map((x) => x.id)).toEqual([other.id, other.id + 1]);
    for (const call of [() => svc.runs(s.id), () => svc.runHits(s.id, runId), () => svc.update(s.id, input()), () => svc.start(s.id, 'manual'), () => svc.remove(s.id)]) {
      expect(call).toThrow(new NotFoundException(copy.search.notFound('Search', s.id)));
    }
    await expect(svc.addAnyway(hits[0].id)).rejects.toThrow(new NotFoundException(copy.search.notFound('Link', hits[0].id)));
    expect(allRuns().map((r) => r.id)).toEqual([otherRun, runId]);
    // Due long ago, and the only search: the tick never starts it.
    svc.remove(other.id);
    svc.remove(runRow(otherRun).searchId);
    db().update(searches).set({ nextRunAt: new Date(0) }).where(eq(searches.id, s.id)).run();
    svc.tick();
    expect(allRuns().map((r) => r.id)).toEqual([otherRun, runId]);
    expect(hitRows(runId)).toEqual(hits);
    expect(jobCount()).toBe(3); // the jobs a run added stay
  });

  // Real Chrome: the job a deleted search added is still read public-only, so a 302 to a private address is still refused.
  it('a job a deleted search added still refuses a redirect to a private address on a re-read', { timeout: 30_000 }, async () => {
    const routes: Record<string, Route> = { '/302-ip': { location: 'http://127.0.0.1:PORT/secret' }, '/secret': { html: `<p>${'PRIVATE PAGE TEXT. '.repeat(40)}</p>` } };
    const srv = await startFixtureServer(routes);
    routes['/302-ip'].location = `http://127.0.0.1:${srv.port}/secret`;
    const reader = new PlaywrightReader({
      linkedin: {} as LinkedinBrowser,
      idleCapMs: 500,
      launchHeadless: (o) => chromium.launch({ ...o, args: ['--host-resolver-rules=MAP jobs.example.com 127.0.0.1'] }),
      lookup: async () => [{ address: '93.184.216.34' }],
    });
    try {
      const url = `http://jobs.example.com:${srv.port}/302-ip`;
      const runId = await run([hit(1, { url })]);
      const jobId = hitRows(runId)[0].jobId!;
      svc.remove(runRow(runId).searchId);
      const read = db().insert(runs).values({ jobId, kind: 'read', state: 'running', attempts: 1, createdAt: new Date() }).returning().get();
      await expect(handlers({ handle: f.handle, reader, models: ai.models, now: Date.now }).read(read, { signal: new AbortController().signal }))
        .rejects.toMatchObject({ kind: 'removed', message: copy.search.privateLink });
      expect(srv.hits.filter((h) => h === '/secret')).toEqual([]);
    } finally {
      await reader.close();
      await srv.close();
    }
  });
});

describe('add anyway', () => {
  it('a gone link becomes a job once; in_app, not_a_post and repeated are refused; over_cap adds', async () => {
    job('https://jobs.lever.co/x/in-app');
    statuses.set(hit(1).url, 410);
    const runId = await run([hit(1), { ...hit(2), url: 'https://jobs.lever.co/x/in-app' }, { ...hit(3), url: 'http://10.0.0.1/' }, hit(4), hit(4), hit(5)], { cap: 1 });
    const [gone, inApp, unsafe, added, repeated, over] = hitRows(runId);
    const view = svc.runHits(searchRow(1).id, runId);
    expect(view.map((h) => h.canAdd)).toEqual([true, false, false, false, false, true]);
    expect(view.map((h) => h.text)).toEqual([copy.search.reason('gone', 'HTTP 410'), inApp.detail && copy.search.reason('in_app', inApp.detail), copy.search.reason('not_a_post', null), copy.search.added, copy.search.reason('repeated', null), copy.search.overCap]);
    const { jobId } = await svc.addAnyway(gone.id);
    expect(db().select().from(jobs).where(eq(jobs.id, jobId)).get()!.url).toBe(hit(1).url);
    expect(hitRows(runId)[0].addedAnywayJobId).toBe(jobId);
    expect(svc.runHits(searchRow(1).id, runId)[0]).toMatchObject({ canAdd: false, jobId });
    await expect(svc.addAnyway(gone.id)).rejects.toThrow(BadRequestException);
    for (const h of [inApp, unsafe, added, repeated]) await expect(svc.addAnyway(h.id)).rejects.toThrow(BadRequestException);
    expect((await svc.addAnyway(over.id)).jobId).toBeGreaterThan(jobId);
    await expect(svc.addAnyway(12345)).rejects.toThrow('Link 12345 not found');
  });

  // pay, not_remote and seen drop before the host check, so Add anyway runs it (I10): a web link never reaches the reader unchecked.
  it('a dropped link whose name resolves to a private address is refused, and creates nothing; a public one in the same run adds', async () => {
    setPrefs({ minSalary: '$200k', workMode: 'remote-only' });
    svc.lookup = async (h) => [{ address: h.startsWith('intranet') ? '10.0.0.5' : '93.184.216.34' }];
    const runId = await run([
      hit(1, { url: 'https://intranet1.corp.example/jobs/1', salary: '$100k' }),
      hit(2, { url: 'https://intranet2.corp.example/jobs/2', workMode: 'On-site' }),
      hit(3, { salary: '$100k' }),
    ]);
    const [pay, onSite, pub] = hitRows(runId);
    expect([pay.reason, onSite.reason, pub.reason]).toEqual(['pay', 'not_remote', 'pay']);
    for (const h of [pay, onSite]) await expect(svc.addAnyway(h.id)).rejects.toThrow(copy.search.cantAddPrivate);
    expect(jobCount()).toBe(0);
    expect(hitRows(runId).map((h) => h.addedAnywayJobId)).toEqual([null, null, null]);
    expect((await svc.addAnyway(pub.id)).jobId).toBeGreaterThan(0);
    expect(jobCount()).toBe(1);
  });

  it.each(['during', 'after'] as const)('shutdown %s the host check refuses Add anyway and creates nothing', async (when) => {
    setPrefs({ minSalary: '$200k' });
    const runId = await run([hit(1, { url: 'https://intranet1.corp.example/jobs/1', salary: '$100k' })]);
    let reached = false;
    svc.lookup = () => ((reached = true), new Promise(() => undefined));
    if (when === 'after') svc.onModuleDestroy();
    const p = svc.addAnyway(hitRows(runId)[0].id);
    if (when === 'during') {
      await vi.waitFor(() => expect(reached).toBe(true));
      svc.onModuleDestroy();
    }
    await expect(p).rejects.toThrow(copy.search.restarted);
    expect(jobCount()).toBe(0);
  });

  it('a link that became a job since the run returns that job', async () => {
    const runId = await run([hit(1), hit(2)], { cap: 1 });
    const over = hitRows(runId)[1];
    const id = job(hit(2).url);
    expect(await svc.addAnyway(over.id)).toEqual({ jobId: id });
    expect(hitRows(runId)[1].addedAnywayJobId).toBe(id);
    expect(svc.runHits(searchRow(1).id, runId)[1]).toMatchObject({ canAdd: false, jobId: id });
  });
});

describe('pass', () => {
  /** A search of cap 1: its first hit is added, its second is over the cap. `over` is that row. */
  const overTheCap = async () => {
    const runId = await run([hit(1), hit(2)], { cap: 1 });
    return { runId, over: hitRows(runId)[1] };
  };

  it('an over-the-cap link is passed once: it leaves the group, no job is made, and a second press is refused', async () => {
    const { runId, over } = await overTheCap();
    expect(svc.runHits(1, runId).map((h) => h.canPass)).toEqual([false, true]);
    expect(svc.runHits(1, runId)[1]).toMatchObject({ verdict: 'over_cap', text: copy.search.overCap, canAdd: true });
    svc.pass(over.id);
    expect(hitRows(runId)[1]).toMatchObject({ verdict: 'dropped', reason: 'passed', detail: null, addedAnywayJobId: null, jobId: null });
    expect(jobCount()).toBe(1); // only the hit the run added: passing makes nothing
    // The row reads as passed, keeps its Add anyway (the way back once the message is gone), and can no longer be passed
    expect(svc.runHits(1, runId)[1]).toMatchObject({ verdict: 'dropped', reason: 'passed', text: 'Passed', canAdd: true, canPass: false });
    expect(svc.runs(1).runs[0].counts).toEqual({ added: 1, dropped: 1, overCap: 0 });
    expect(() => svc.pass(over.id)).toThrow(new BadRequestException(copy.search.cantPass));
    expect(hitRows(runId)[1]).toMatchObject({ verdict: 'dropped', reason: 'passed' });
  });

  it('a link already added anyway cannot be passed', async () => {
    const { runId, over } = await overTheCap();
    const { jobId } = await svc.addAnyway(over.id);
    expect(hitRows(runId)[1]).toMatchObject({ verdict: 'over_cap', addedAnywayJobId: jobId });
    expect(svc.runHits(1, runId)[1]).toMatchObject({ canPass: false, canAdd: false });
    expect(() => svc.pass(over.id)).toThrow(new BadRequestException(copy.search.cantPass));
    expect(hitRows(runId)[1].verdict).toBe('over_cap'); // nothing was written
  });

  it('a passed link can still be added anyway, and its Undo is then refused', async () => {
    const { runId, over } = await overTheCap();
    svc.pass(over.id);
    const { jobId } = await svc.addAnyway(over.id);
    expect(jobCount()).toBe(2);
    expect(hitRows(runId)[1]).toMatchObject({ verdict: 'dropped', reason: 'passed', addedAnywayJobId: jobId });
    expect(svc.runHits(1, runId)[1]).toMatchObject({ canAdd: false, canPass: false, jobId });
    expect(() => svc.unpass(over.id)).toThrow(new BadRequestException(copy.search.cantPass));
    expect(hitRows(runId)[1]).toMatchObject({ verdict: 'dropped', reason: 'passed' });
  });

  it('Undo puts the link back over the cap, and a second Undo is refused', async () => {
    const { runId, over } = await overTheCap();
    svc.pass(over.id);
    svc.unpass(over.id);
    expect(hitRows(runId)[1]).toMatchObject({ verdict: 'over_cap', reason: null, detail: null, addedAnywayJobId: null });
    expect(svc.runHits(1, runId)[1]).toMatchObject({ text: copy.search.overCap, canAdd: true, canPass: true });
    expect(() => svc.unpass(over.id)).toThrow(new BadRequestException(copy.search.cantPass));
    expect(hitRows(runId)[1].verdict).toBe('over_cap');
  });

  it('a row that is not over the cap is neither passed nor undone', async () => {
    statuses.set(hit(1).url, 410);
    const runId = await run([hit(1), hit(2), hit(3)], { cap: 1 });
    const [gone, added] = hitRows(runId);
    expect(hitRows(runId).map((r) => r.verdict)).toEqual(['dropped', 'added', 'over_cap']);
    expect(() => svc.pass(gone.id)).toThrow(new BadRequestException(copy.search.cantPass));
    expect(() => svc.pass(added.id)).toThrow(new BadRequestException(copy.search.cantPass));
    expect(() => svc.unpass(gone.id)).toThrow(new BadRequestException(copy.search.cantPass));
    expect(hitRows(runId).map((r) => [r.verdict, r.reason])).toEqual([['dropped', 'gone'], ['added', null], ['over_cap', null]]);
    expect(jobCount()).toBe(1);
    expect(svc.runHits(1, runId).map((h) => h.canPass)).toEqual([false, false, true]);
  });

  it('a link of a deleted search is 404, and its row is untouched', async () => {
    const { runId, over } = await overTheCap();
    svc.remove(1);
    expect(() => svc.pass(over.id)).toThrow(new NotFoundException(copy.search.notFound('Link', over.id)));
    expect(() => svc.unpass(over.id)).toThrow(new NotFoundException(copy.search.notFound('Link', over.id)));
    expect(hitRows(runId)[1]).toMatchObject({ verdict: 'over_cap', reason: null });
    expect(() => svc.pass(12345)).toThrow('Link 12345 not found');
  });

  it('another row with the same link, in another run, stays as it is', async () => {
    const first = await run([hit(1), hit(2)], { cap: 1 });
    const over = hitRows(first)[1];
    const second = svc.create(input({ cap: 1 }));
    ai.replies.push([hit(3), hit(2)]);
    const { runId: r2 } = svc.start(second.id, 'manual');
    await settled(r2);
    const twin = hitRows(r2)[1];
    expect(twin.url).toBe(over.url); // the same link, its own row
    expect(twin.verdict).toBe('over_cap');
    svc.pass(over.id);
    expect(hitRows(first)[1].reason).toBe('passed');
    expect(hitRows(r2)[1]).toMatchObject({ verdict: 'over_cap', reason: null });
    expect(jobCount()).toBe(2); // hit(1) and hit(3)
  });

  it('the next run drops a passed link as seen, in this search and in another; after Undo it can come again', async () => {
    const { over } = await overTheCap();
    svc.pass(over.id);
    // This search again: the link is dropped as seen, and the next one takes its place
    const again = svc.create(input({ cap: 1 }));
    ai.replies.push([hit(2), hit(3)]);
    const { runId: r2 } = svc.start(again.id, 'manual');
    await settled(r2);
    expect(hitRows(r2).map((r) => [r.verdict, r.reason, r.detail])).toEqual([['dropped', 'seen', 'Passed'], ['added', null, null]]);
    expect(svc.runs(again.id).runs[0].counts).toEqual({ added: 1, dropped: 1, overCap: 0 });
    // Another search: the same link, dropped the same way
    const other = svc.create(input({ cap: 1 }));
    ai.replies.push([hit(2), hit(4)]);
    const { runId: r3 } = svc.start(other.id, 'manual');
    await settled(r3);
    expect(hitRows(r3).map((r) => [r.verdict, r.reason])).toEqual([['dropped', 'seen'], ['added', null]]);
    // After Undo it can come again
    svc.unpass(over.id);
    const back = svc.create(input({ cap: 1 }));
    ai.replies.push([hit(2), hit(5)]); // hit(4) is a job by now, so it would be in_app
    const { runId: r4 } = svc.start(back.id, 'manual');
    await settled(r4);
    expect(hitRows(r4).map((r) => [r.verdict, r.reason])).toEqual([['added', null], ['over_cap', null]]);
  });

  // The sticky links are read before the run's work, so a pass made during it is not in that map: the run reads them again inside its
  // transaction, before the cap is counted. The gate holds the run after that read (the host check), which is the only way in.
  it('a link passed while a search runs is dropped as seen before the cap is counted', async () => {
    const s = svc.create(input({ cap: 1 }));
    ai.replies.push([hit(1), hit(2)]);
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    const over = hitRows(runId)[1];
    expect(over.verdict).toBe('over_cap');
    let reached = false;
    let go!: () => void;
    const gate = new Promise<void>((r) => { go = r; });
    svc.lookup = async () => { reached = true; await gate; return [{ address: '93.184.216.34' }]; };
    ai.replies.push([hit(2), hit(3)]); // the next run brings that link back
    const { runId: second } = svc.start(s.id, 'manual');
    await vi.waitFor(() => expect(reached).toBe(true));
    expect(svc.runs(s.id).runs[0].counts).toEqual({ added: 0, dropped: 0, overCap: 0 }); // its rows are written only at the end
    svc.pass(over.id);
    go();
    await settled(second);
    expect(hitRows(second).map((r) => [r.verdict, r.reason, r.detail])).toEqual([['dropped', 'seen', 'Passed'], ['added', null, null]]);
    // The passed link took no place under the cap: hit(3) is the one added. Both runs now count one dropped link each - the second is
    // the one just passed, the first is the row the Pass moved out of "Over the cap".
    expect(svc.runs(s.id).runs.map((r) => r.counts)).toEqual([{ added: 1, dropped: 1, overCap: 0 }, { added: 1, dropped: 1, overCap: 0 }]);
    expect(jobCount()).toBe(2); // hit(1) and hit(3)
  });
});

describe('list', () => {
  it('shows each search with its last run', async () => {
    const runId = await run([hit(1)]);
    expect(svc.list()).toEqual({
      searches: [{ id: 1, name: 'S', queries: 'q', sites: '', everyHours: 24, cap: 10, nextRunAt: new Date(f.clock.t + 24 * H).toISOString(), running: false, last: { at: runRow(runId).startedAt.toISOString(), state: 'done', added: 1 }, adapters: [] }],
    });
    expect(svc.runs(1).runs).toMatchObject([{ id: runId, trigger: 'manual', state: 'done', found: 1, added: 1, costUsd: 0.5, adapters: [], aiSkipped: false, counts: { added: 1, dropped: 0, overCap: 0 } }]);
    expect(svc.runHits(1, runId)).toMatchObject([{ verdict: 'added', canAdd: false }]);
  });

  it("a run's time is its start, not its finish (the run card shows the start)", async () => {
    const runId = await run([hit(1)]);
    db().update(searchRuns).set({ finishedAt: new Date(runRow(runId).startedAt.getTime() + 61_000) }).where(eq(searchRuns.id, runId)).run();
    expect(svc.list().searches[0].last?.at).toBe(runRow(runId).startedAt.toISOString());
    expect(runRow(runId).finishedAt!.getTime()).toBeGreaterThan(runRow(runId).startedAt.getTime());
  });

  it('sends the split queries, sites and profile to the prompt', async () => {
    setPrefs({ titles: 'Staff', locations: ['NYC'], workMode: 'remote-only' });
    await run([], { queries: ' a \n\n b ', sites: 'lever.co\n' });
    expect(ai.prompts[0]).toContain('Query: a; b\nPrefer posts on: lever.co.');
    await run([], { queries: '\n' });
    expect(ai.prompts[1]).toContain('Query: Staff remote-only NYC\n');
  });
});

describe('runHits', () => {
  it('one run\'s rows in search order; another search\'s run, an unknown run and a gone search are all 404', async () => {
    const runId = await run([hit(1), hit(2)], { cap: 1 });
    const s = searchRow(1);
    expect(svc.runHits(s.id, runId).map((h) => h.id)).toEqual(hitRows(runId).map((r) => r.id));
    expect(svc.runHits(s.id, runId).map((h) => h.verdict)).toEqual(['added', 'over_cap']);
    const other = svc.create(input());
    const otherRun = await run([hit(3)]);
    // A run id from another search is not this search's run: the id alone must never leak its rows.
    expect(() => svc.runHits(s.id, otherRun)).toThrow(new NotFoundException(copy.search.notFound('Run', otherRun)));
    expect(() => svc.runHits(s.id, 999)).toThrow(new NotFoundException(copy.search.notFound('Run', 999)));
    expect(() => svc.runHits(999, runId)).toThrow(new NotFoundException(copy.search.notFound('Search', 999)));
    svc.remove(other.id);
    expect(() => svc.runHits(other.id, otherRun)).toThrow(new NotFoundException(copy.search.notFound('Search', other.id)));
  });

  it('an in_app hit carries the id of the job it is already in, archived included; another reason on the same url key keeps jobId null', async () => {
    const live = job('https://jobs.lever.co/a/1', 'Live', 'One');
    const archived = job('https://jobs.lever.co/a/2', 'Arch', 'Two');
    f.svc.patch(archived, { archived: true });
    const runId = await run([hit(1, { url: 'https://jobs.lever.co/a/1' }), hit(2, { url: 'https://jobs.lever.co/a/2' }), hit(3), hit(3)]);
    const view = svc.runHits(searchRow(1).id, runId);
    // The added row keeps the job id the run stored; the repeated row's url key belongs to that job, but its reason is not in_app.
    expect(view[0]).toMatchObject({ reason: 'in_app', jobId: live });
    expect(view[1]).toMatchObject({ reason: 'in_app', jobId: archived });
    expect(view[2]).toMatchObject({ verdict: 'added', jobId: hitRows(runId)[2].jobId });
    expect(view[3]).toMatchObject({ reason: 'repeated', jobId: null });
  });
});

describe('idea 15: window wiring', () => {
  it('a first run windows 48h back: the prompt carries that date and the run records the window', async () => {
    const s = svc.create(input());
    ai.replies.push([]);
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    expect(ai.prompts[0]).toContain(`only posts dated ${localDay(new Date(f.clock.t - 48 * H))} or later`);
    expect(ai.prompts[0]).not.toContain('last 14 days');
    expect(windowOf(runId)).toEqual({ windowStart: new Date(f.clock.t - 48 * H).toISOString(), entries: [] });
  });

  it('a scheduled run anchors on the last done run: done 30h ago on a 24h schedule windows 54h back', async () => {
    const s = svc.create(input());
    ai.replies.push([]);
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    f.clock.t += 30 * H;
    ai.replies.push([]);
    const { runId: second } = svc.start(s.id, 'manual');
    await settled(second);
    expect(ai.prompts[1]).toContain(`only posts dated ${localDay(new Date(f.clock.t - 54 * H))} or later`);
    expect(windowOf(second).windowStart).toBe(new Date(f.clock.t - 54 * H).toISOString());
  });

  it('a failed run is not an anchor: the window comes from the last DONE run', async () => {
    const s = svc.create(input());
    ai.replies.push([]);
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId); // done at t0
    db().insert(searchRuns).values({ searchId: s.id, trigger: 'manual', state: 'failed', error: 'x', startedAt: new Date(f.clock.t + 5 * H), finishedAt: new Date(f.clock.t + 6 * H) }).run();
    f.clock.t += 30 * H;
    ai.replies.push([]);
    const { runId: second } = svc.start(s.id, 'manual');
    await settled(second);
    // The failed run started at t0+5h; anchoring on it would window at t0+5h-24h = now-49h, not now-54h.
    expect(windowOf(second).windowStart).toBe(new Date(f.clock.t - 54 * H).toISOString());
  });

  // m11: the two remaining computeWindow classes, pinned through the service's pass-through (the pure layer
  // pins them in window.spec.ts; these prove the service actually feeds the clock and the column in).
  it('manual-only (everyHours null): zero overlap - the window starts at the last done run exactly, and nextRunAt stays null', async () => {
    const s = svc.create(input({ everyHours: null }));
    ai.replies.push([]);
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId); // first run at t0: windowStart t0 - 48h
    f.clock.t += 30 * H;
    ai.replies.push([]);
    const { runId: second } = svc.start(s.id, 'manual');
    await settled(second);
    expect(windowOf(second).windowStart).toBe(new Date(f.clock.t - 30 * H).toISOString()); // == the anchor (t0), zero overlap
    expect(searchRow(s.id).nextRunAt).toBeNull(); // a manual-only search never becomes due
  });

  it('clock stepped back 60h after a done run: the future anchor is ignored, the window falls back to first-run now-48h', async () => {
    const s = svc.create(input());
    ai.replies.push([]);
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId); // done at t0
    f.clock.t -= 60 * H; // the clock jumps back: the t0 anchor is now 60h in the future
    ai.replies.push([]);
    const { runId: second } = svc.start(s.id, 'manual');
    await settled(second);
    expect(windowOf(second).windowStart).toBe(new Date(f.clock.t - 48 * H).toISOString());
  });

  it('adapterResults is set by start() itself: non-null for an empty-sites search even when the AI call fails', async () => {
    const s = svc.create(input({ sites: '' }));
    ai.replies.push(new Error('boom'));
    const { runId } = svc.start(s.id, 'manual');
    expect(runRow(runId).adapterResults).not.toBeNull(); // the insert set it; the call has not even run
    await settled(runId);
    expect(runRow(runId).state).toBe('failed');
    expect(windowOf(runId).entries).toEqual([]); // the failure kept the diagnostics
  });

  it('the search-start log carries windowStart', async () => {
    const logs = vi.spyOn(Logger.prototype, 'log');
    const s = svc.create(input());
    ai.replies.push([]);
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    expect(logs).toHaveBeenCalledWith(expect.objectContaining({ event: 'search-start', runId, searchId: s.id, trigger: 'manual', windowStart: new Date(f.clock.t - 48 * H).toISOString() }));
  });
});

describe('idea 15: adapter phase wiring', () => {
  const ares = (hits: AdapterHit[], o: Partial<AdapterResult> = {}): AdapterResult => ({ hits, observed: hits.length, raw: hits.length, validated: false, staleNewest: null, error: null, ...o });
  const ah = (i: number, o: Partial<AdapterHit> = {}): AdapterHit => ({ url: `https://remoteok.com/j/${i}`, title: `Role ${i}`, company: `Co ${i}`, location: null, workMode: null, salary: null, snippet: 's', postedAt: null, ...o });
  /** Rebuilds the service with these adapters injected (the constructor takes them; there is no setter). */
  const useAdapters = (adapters: SearchAdapter[], deps: Partial<AdapterDeps> = {}) => {
    svc.onModuleDestroy();
    svc = make(fetcher, adapters, { fetch: globalThis.fetch, lane: null, now: () => f.clock.t, ...deps });
    svc.onModuleInit();
  };

  it('adapter hits enter the pipeline at the same point AI hits do: one added, one dropped-seen, found = 2 adapter + 1 AI', async () => {
    const urlA = 'https://remoteok.com/j/1';
    statuses.set(urlA, 404); // run 1: the AI hit at this url is liveness-gone; run 2 sees it as a repeated link
    ai.replies.push([{ ...hit(1), url: urlA }]);
    // lever.co has no adapter: it keeps the AI in the loop for both runs (an all-covered site list would skip it).
    const s = svc.create(input({ sites: 'remoteok.com\nlever.co' }));
    const { runId: first } = svc.start(s.id, 'manual');
    await settled(first);
    expect(hitRows(first)[0]).toMatchObject({ verdict: 'dropped', reason: 'gone' });
    statuses.clear();
    useAdapters([{ domain: 'remoteok.com', run: async () => ares([ah(1), ah(2)]) }]);
    ai.replies.push([hit(9, { url: 'https://boards.greenhouse.io/ai/j/9' })]);
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    expect(runRow(runId)).toMatchObject({ state: 'done', found: 3, added: 2 });
    expect(hitRows(runId).map((r) => [r.url, r.verdict, r.reason])).toEqual([
      [urlA, 'dropped', 'seen'],
      ['https://remoteok.com/j/2', 'added', null],
      ['https://boards.greenhouse.io/ai/j/9', 'added', null],
    ]);
    expect(jobCount()).toBe(2);
  });

  it('ctx.ownQuery is the search\'s own first trimmed query, and absent when it has none (the profile queries are not its own)', async () => {
    const seen: (string | undefined)[] = [];
    useAdapters([{ domain: 'remoteok.com', run: async (c) => { seen.push(c.ownQuery); return ares([ah(1)]); } }]);
    setPrefs({ titles: 'Staff Engineer', workMode: 'remote-only', locations: ['US'] });
    const a = svc.create(input({ queries: '\n  first one  \nsecond', sites: 'remoteok.com' }));
    await settled(svc.start(a.id, 'manual').runId);
    const b = svc.create(input({ queries: '', sites: 'remoteok.com' }));
    await settled(svc.start(b.id, 'manual').runId);
    expect(seen).toEqual(['first one', undefined]);
  });

  // The fan-out makes the hit count unbounded (I3: one row per hit). 3100 rows over 97 links - the repeats
  // are the query-page shape (the same card returned on several query pages) - emit a 12/11/10-key mix
  // totalling 37,016 parameters, past SQLite's 32766-per-statement cap: ONE insert fails the run on every
  // retry. Chunked 500-row batches inside the transaction: same rows, same order, same atomicity.
  // The modulus is 97, not 100: 500 % 97 != 0, so every batch carries a different URL slice and a mutant
  // that reorders whole batches moves the URL vector. With period 100 (500 % 100 == 0) every batch repeats
  // the same 100-URL pattern and batch swaps past the first were invisible to both order assertions.
  it('3100 adapter hits past the variable cap: the run completes, every row lands in search order, the cap hand-off is unchanged', async () => {
    const hits = Array.from({ length: 3100 }, (_, i) => ah(i % 97));
    useAdapters([{ domain: 'remoteok.com', run: async () => ares(hits) }]);
    const create = vi.spyOn(f.svc, 'create');
    const s = svc.create(input({ sites: 'remoteok.com' }));
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    expect(runRow(runId)).toMatchObject({ state: 'done', error: null, found: 3100, added: 10, costUsd: null });
    const rows = hitRows(runId);
    expect(rows).toHaveLength(3100);
    expect(rows.map((r) => r.url)).toEqual(hits.map((h) => h.url)); // search order preserved across the 500-row batch boundaries
    expect(rows.map((r) => r.verdict)).toEqual([...Array(10).fill('added'), ...Array(87).fill('over_cap'), ...Array(3003).fill('dropped')]);
    const real = create.mock.calls.filter(([, dry]) => !dry);
    expect(real).toHaveLength(1);
    expect(real[0][0]).toEqual(hits.slice(0, 10).map((h) => h.url)); // the cap hand-off, unchanged by the chunking
    expect(jobCount()).toBe(10);
  });

  // The exact-multiple shape the 3100 arm cannot pin: 3000 % 500 == 0, so the batch boundary lands exactly
  // on the last row. A mutant that fires one extra empty batch here (<=, +1) throws "values() must be called
  // with at least one value" and fails the run - invisible at 3100 rows. Also past-cap on its own: 35,816 params.
  it('an exact multiple of the chunk size (3000 hits = 6 batches): the run completes and every row lands in order', async () => {
    const hits = Array.from({ length: 3000 }, (_, i) => ah(i % 97)); // 97 links: coprime with the 500-row chunk (see the arm above)
    useAdapters([{ domain: 'remoteok.com', run: async () => ares(hits) }]);
    const create = vi.spyOn(f.svc, 'create');
    const s = svc.create(input({ sites: 'remoteok.com' }));
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    expect(runRow(runId)).toMatchObject({ state: 'done', error: null, found: 3000, added: 10, costUsd: null });
    const rows = hitRows(runId);
    expect(rows).toHaveLength(3000);
    expect(rows.map((r) => r.url)).toEqual(hits.map((h) => h.url)); // no empty trailing slice, order preserved across all 6 batch boundaries
    expect(rows.map((r) => r.verdict)).toEqual([...Array(10).fill('added'), ...Array(87).fill('over_cap'), ...Array(2903).fill('dropped')]);
    const real = create.mock.calls.filter(([, dry]) => !dry);
    expect(real).toHaveLength(1);
    expect(real[0][0]).toEqual(hits.slice(0, 10).map((h) => h.url)); // the cap hand-off, unchanged by the chunking
    expect(jobCount()).toBe(10);
  });

  // The multi-batch arm of the same property: a failure INSIDE the third 500-row batch (a trigger on
  // search_hits aborts at row 1201). Batches that escaped the transaction would leave their 1000
  // committed rows - and the cap hand-off's 10 jobs - behind a failed run.
  it('a failure inside the third 500-row batch rolls back every earlier batch and the jobs: one transaction across all batches', async () => {
    f.handle.sqlite.exec(`CREATE TRIGGER abort_third_batch BEFORE INSERT ON search_hits FOR EACH ROW WHEN (SELECT COUNT(*) FROM search_hits) >= 1200 BEGIN SELECT RAISE(ABORT, 'mid-batch failure'); END;`);
    const hits = Array.from({ length: 3100 }, (_, i) => ah(i % 100));
    useAdapters([{ domain: 'remoteok.com', run: async () => ares(hits) }]);
    const s = svc.create(input({ sites: 'remoteok.com' }));
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    expect(runRow(runId)).toMatchObject({ state: 'failed', error: 'mid-batch failure' });
    expect(hitRows(runId)).toHaveLength(0); // batches 1-2 would leave 1000 rows if any batch ran outside the transaction
    expect(jobCount()).toBe(0); // the 10 jobs the hand-off created roll back with them
  });

  it('a throwing adapter fails only itself: the run completes, the domain is back in the AI prompt, consecutive_failures incremented', async () => {
    useAdapters([{ domain: 'remoteok.com', run: async () => { throw new Error('HTTP 500'); } }]);
    ai.replies.push([hit(1)]);
    const s = svc.create(input({ sites: 'remoteok.com' }));
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    expect(runRow(runId)).toMatchObject({ state: 'done', found: 1, added: 1, costUsd: 0.5 });
    expect(ai.prompts[0]).toContain('Prefer posts on: remoteok.com.');
    expect(db().select().from(searchAdapterState).where(eq(searchAdapterState.searchId, s.id)).get()).toMatchObject({ domain: 'remoteok.com', consecutiveFailures: 1, lastError: 'HTTP 500' });
    expect(windowOf(runId).entries).toEqual([expect.objectContaining({ domain: 'remoteok.com', outcome: 'error', error: 'HTTP 500' })]);
  });

  // Design D100's ordering clause (mutation walk U2): entries are written as each adapter completes, BEFORE the
  // AI call, so a compound failure (adapter error, then the AI fails or pauses) keeps the adapter diagnostics on
  // the run row. The arms above and below all end in AI success, so they cannot see the ORDERING: a mutant that
  // moved the onEntry persistence after the AI call would leave entries [] here while every other arm stayed green.
  it('compound failure: adapter error then the AI call fails - the run fails, the adapter entry survives on the run row', async () => {
    useAdapters([{ domain: 'remoteok.com', run: async () => { throw new Error('HTTP 500'); } }]);
    ai.replies.push(new Error('boom'));
    const s = svc.create(input({ sites: 'remoteok.com' }));
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    expect(runRow(runId)).toMatchObject({ state: 'failed' });
    expect(windowOf(runId).entries).toEqual([expect.objectContaining({ domain: 'remoteok.com', outcome: 'error', error: 'HTTP 500' })]);
  });

  it('compound failure: adapter error then the AI call pauses - the pipeline pauses, the adapter entry survives on the run row', async () => {
    useAdapters([{ domain: 'remoteok.com', run: async () => { throw new Error('HTTP 500'); } }]);
    ai.replies.push(new LoadAPIKeyError({ message: 'logged out' }));
    const s = svc.create(input({ sites: 'remoteok.com' }));
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    expect(runRow(runId)).toMatchObject({ state: 'failed' });
    expect(pipe.pauseAi).toHaveBeenCalledWith('ai_auth', 'logged out', 3);
    expect(windowOf(runId).entries).toEqual([expect.objectContaining({ domain: 'remoteok.com', outcome: 'error', error: 'HTTP 500' })]);
  });

  // An adapter failure never CAUSES an AI pause: an adapter whose error classifies as an AI_PAUSE kind must still leave
  // the pipeline running and the ok adapter's hit stored (adapter hits first, then the AI hit). Both producers of a
  // pause kind are covered: LoadAPIKeyError (ai_auth) and APICallError (rate_limit -> ai_quota). The arms above all
  // throw a plain Error, which classify() maps to no pause kind, so they cannot see this.
  it.each([
    ['LoadAPIKeyError (ai_auth)', 'x', () => new LoadAPIKeyError({ message: 'x' })],
    ['APICallError rate_limit (ai_quota)', 'limit hit', () =>
      new APICallError({ message: 'limit hit', url: 'u', requestBodyValues: {}, data: { errorKind: 'rate_limit' } })],
  ])('an adapter throwing an AI-pause-kind error does not pause the pipeline, %s: the run completes, the other lands',
  async (_label, msg, mk) => {
    useAdapters([
      { domain: 'remoteok.com', run: async () => { throw mk(); } },
      { domain: 'dice.com', run: async () => ares([ah(2, { url: 'https://www.dice.com/job-detail/2' })]) },
    ]);
    ai.replies.push([hit(1)]);
    const s = svc.create(input({ sites: 'remoteok.com\ndice.com' }));
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    expect(pipe.pauseAi).not.toHaveBeenCalled();
    expect(runRow(runId)).toMatchObject({ state: 'done', error: null, found: 2, added: 2 });
    expect(windowOf(runId).entries.map((e) => [e.domain, e.outcome, e.error]))
      .toEqual([['remoteok.com', 'error', msg], ['dice.com', 'ok', null]]);
    expect(hitRows(runId).map((r) => r.url)).toEqual(['https://www.dice.com/job-detail/2', 'https://boards.greenhouse.io/co1/jobs/1']);
  });

  it('empty sites: the adapter phase never runs and the AI always does', async () => {
    let ran = false;
    useAdapters([{ domain: 'remoteok.com', run: async () => { ran = true; return ares([ah(1)]); } }]);
    const runId = await run([hit(1)], { sites: '' });
    expect(ran).toBe(false);
    expect(ai.prompts[0]).not.toContain('Prefer posts on');
    expect(windowOf(runId)).toEqual({ windowStart: new Date(f.clock.t - 48 * H).toISOString(), entries: [] });
  });

  it('every site matched by an ok adapter (normalized): the AI is not called, costUsd stays null, found is the adapter hits only', async () => {
    useAdapters([
      { domain: 'remoteok.com', run: async () => ares([ah(1)]) },
      { domain: 'dice.com', run: async () => ares([ah(2)]) },
    ]);
    // 'RemoteOK.com' and the dice URL normalize to adapter domains; 'https://www.' normalizes to empty and is dropped (never reaches the prompt).
    const s = svc.create(input({ sites: 'RemoteOK.com\nhttps://www.dice.com/jobs\nhttps://www.' }));
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    expect(ai.calls()).toBe(0);
    expect(runRow(runId)).toMatchObject({ state: 'done', found: 2, added: 2, costUsd: null });
    expect(windowOf(runId).entries.map((e) => [e.domain, e.outcome])).toEqual([['remoteok.com', 'ok'], ['dice.com', 'ok']]);
    // Sorted: row order in the state table is not a specified property, only the counts per domain are.
    expect(db().select().from(searchAdapterState).where(eq(searchAdapterState.searchId, s.id)).all().map((r) => [r.domain, r.consecutiveFailures]).sort()).toEqual([['dice.com', 0], ['remoteok.com', 0]]);
  });

  it('a window past the board filter max: the adapter is not invoked, the site is back in the AI prompt, the outcome is recorded', async () => {
    let ran = false;
    useAdapters([{ domain: 'dice.com', filterOptions: [24 * H], run: async () => { ran = true; return ares([ah(1)]); } }]);
    const s = svc.create(input({ sites: 'dice.com', everyHours: null }));
    // A done run 168h ago with no schedule: the window anchors exactly on it (zero overlap) -> a 168h window vs a 24h filter max.
    db().insert(searchRuns).values({ searchId: s.id, trigger: 'manual', state: 'done', startedAt: new Date(f.clock.t - 168 * H), finishedAt: new Date(f.clock.t - 168 * H) }).run();
    ai.replies.push([hit(1)]);
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    expect(ran).toBe(false);
    expect(ai.prompts[0]).toContain('Prefer posts on: dice.com.');
    expect(windowOf(runId).entries).toEqual([expect.objectContaining({ domain: 'dice.com', outcome: 'window-overflow', error: 'window past board filter max' })]);
    // window-overflow is neutral: the failure count and lastError are untouched.
    expect(db().select().from(searchAdapterState).where(eq(searchAdapterState.searchId, s.id)).get()).toMatchObject({ domain: 'dice.com', consecutiveFailures: 0, lastError: null });
  });

  it('an adapter hit with postedAt null survives the pipeline: nothing downstream drops it for age', async () => {
    useAdapters([{ domain: 'remoteok.com', run: async () => ares([ah(1), ah(2, { postedAt: '2020-01-01T00:00:00.000Z' })]) }]);
    const s = svc.create(input({ sites: 'remoteok.com' }));
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    // The ok adapter covers the only site, so the AI is not called; the null postedAt (and the old one) pass through untouched.
    expect(ai.calls()).toBe(0);
    expect(hitRows(runId).map((r) => [r.url, r.verdict])).toEqual([['https://remoteok.com/j/1', 'added'], ['https://remoteok.com/j/2', 'added']]);
    expect(runRow(runId)).toMatchObject({ state: 'done', found: 2, added: 2 });
  });

  it('adapters run against the same effective queries the prompt falls back to (one normalizer, no second fallback)', async () => {
    setPrefs({ titles: 'Staff', workMode: 'remote-only', locations: ['NYC'] });
    let captured: AdapterCtx | undefined;
    useAdapters([{ domain: 'remoteok.com', run: async (c) => { captured = c; return ares([ah(1)]); } }]);
    ai.replies.push([hit(9)]);
    const s = svc.create(input({ queries: '\n', sites: 'remoteok.com\nlever.co' }));
    const { runId } = svc.start(s.id, 'manual');
    await settled(runId);
    expect(captured).toMatchObject({ queries: ['Staff', 'remote-only', 'NYC'], titles: 'Staff', locations: ['NYC'], workMode: 'remote-only', windowStart: new Date(f.clock.t - 48 * H) });
    expect(captured!.now).toEqual(new Date(f.clock.t));
    // lever.co has no adapter: it stays in the prompt, and the prompt's own query fallback renders the same list.
    expect(ai.prompts[0]).toContain('Query: Staff remote-only NYC');
    expect(ai.prompts[0]).toContain('Prefer posts on: lever.co.');
    expect(runRow(runId)).toMatchObject({ state: 'done', found: 2, added: 2 });
  });

  // Backlog 266: greenhouse.io has no adapter of its own, so the AI searches it and the run stores no entry for it.
  // The adapter list below is the one search.module registers. Red when an adapter and its place in ADAPTER_ORDER come back.
  it('a site with no adapter (greenhouse.io) is searched by the AI and stores no entry: the run has nothing to warn about', async () => {
    const providers = Reflect.getMetadata('providers', SearchModule) as { provide: unknown; useFactory?: (d: AdapterDeps) => SearchAdapter[] }[];
    const lane = { read: async () => ({ text: '' }) }; // a lane adapter probes here: the registered greenhouse one answers no-session
    useAdapters(providers.find((p) => p.provide === ADAPTERS)!.useFactory!({ fetch: null, lane, now: () => f.clock.t }), { fetch: null, lane });
    ai.replies.push([]);
    const runId = await run([], { sites: 'greenhouse.io\ndice.com' });
    expect(runRow(runId)).toMatchObject({ state: 'done' });
    // dice.com runs and fails offline (fetch null), so its entry stays; greenhouse.io has none.
    expect(windowOf(runId).entries.map((e) => [e.domain, e.outcome])).toEqual([['dice.com', 'error']]);
    expect(ai.prompts[0]).toMatch(/Prefer posts on: .*greenhouse\.io/);
  });
});

describe('idea 15: views (task 10)', () => {
  const stateRow = (searchId: number, domain: string, failures: number) => db().insert(searchAdapterState).values({ searchId, domain, consecutiveFailures: failures, updatedAt: new Date(f.clock.t) }).run();
  const entry = (domain: string, o: Partial<AdapterEntry> = {}): AdapterEntry => ({ domain, outcome: 'ok', observed: 1, raw: 1, found: 1, durationMs: 5, error: null, ...o });
  /** Rebuilds the service with these adapters registered: the view's aiSkipped needs the domains; the adapters never run here. */
  const useAdapters = (adapters: SearchAdapter[]) => {
    svc.onModuleDestroy();
    svc = make(fetcher, adapters);
    svc.onModuleInit();
  };
  /** A done run row with these stored entries - or null: a pre-feature run whose adapterResults column is null. */
  const doneRun = (searchId: number, entries: AdapterEntry[] | null, found = 3) => db().insert(searchRuns).values({
    searchId, trigger: 'manual', state: 'done', startedAt: new Date(f.clock.t), finishedAt: new Date(f.clock.t), found, added: 1,
    adapterResults: entries === null ? null : JSON.stringify({ windowStart: new Date(f.clock.t - 48 * H).toISOString(), entries }),
  }).returning().get();

  it('the view\'s adapters: the search\'s own state rows, warning at 3+ consecutive failures, ADAPTER_ORDER first, unknown domains last', () => {
    const s = svc.create(input({ sites: 'dice.com\nlinkedin.com\nremoteok.com\nsimplify.jobs' })); // every seeded row is in sites: the view filters to the current sites
    stateRow(s.id, 'dice.com', 5); // above threshold
    stateRow(s.id, 'linkedin.com', 3); // exactly at threshold
    stateRow(s.id, 'remoteok.com', 2); // below
    stateRow(s.id, 'simplify.jobs', 9); // not in ADAPTER_ORDER: last, warning and all
    const other = svc.create(input({ sites: 'dice.com' }));
    stateRow(other.id, 'dice.com', 4); // another search's rows never leak into this view
    const adaptersOf = (id: number) => svc.list().searches.find((x) => x.id === id)!.adapters;
    expect(adaptersOf(s.id)).toEqual([
      { domain: 'linkedin.com', warning: true },
      { domain: 'remoteok.com', warning: false },
      { domain: 'dice.com', warning: true },
      { domain: 'simplify.jobs', warning: true },
    ]);
    expect(adaptersOf(other.id)).toEqual([{ domain: 'dice.com', warning: true }]);
    expect(svc.create(input()).adapters).toEqual([]); // no state rows: an empty array, not null
  });

  it('a board removed from the search\'s sites drops out of the view\'s adapters; its state row stays stored, hidden', () => {
    const s = svc.create(input({ sites: 'Dice.com\nremoteok.com' })); // variant form: the view's siteList normalizes it to dice.com; a raw-lines filter would miss the row
    stateRow(s.id, 'dice.com', 5);
    stateRow(s.id, 'remoteok.com', 2); // deliberately BELOW the threshold: a filter that keeps !warning rows would leave the removed board visible here
    svc.update(s.id, input({ sites: 'Dice.com' })); // variant form again: the surviving dice.com row must match the NORMALIZED site
    expect(svc.list().searches.find((x) => x.id === s.id)!.adapters).toEqual([{ domain: 'dice.com', warning: true }]);
    // Hidden, not deleted: the removed board's row survives the sites edit (the deleted-search arm's philosophy).
    expect(db().select().from(searchAdapterState).where(eq(searchAdapterState.searchId, s.id)).all().map((r) => [r.domain, r.consecutiveFailures]).sort()).toEqual([['dice.com', 5], ['remoteok.com', 2]]);
  });

  const cases: [string, string, AdapterEntry[] | null, boolean][] = [
    ['every site covered by an ok entry', 'remoteok.com', [entry('remoteok.com')], true],
    ['a mixed site list', 'remoteok.com\nlever.co', [entry('remoteok.com')], false],
    ['a matched site whose entry failed', 'remoteok.com', [entry('remoteok.com', { outcome: 'error', error: 'HTTP 500' })], false],
    ['a matched site the adapter never ran', 'remoteok.com', [], false],
    ['empty sites', '', [], false],
  ];
  it.each(cases)('aiSkipped: %s', (_label, sites, entries, skipped) => {
    useAdapters([{ domain: 'remoteok.com', run: async () => { throw new Error('the view never runs an adapter'); } }]);
    const s = svc.create(input({ sites }));
    const { id } = doneRun(s.id, entries);
    expect(svc.runs(s.id).runs[0]).toMatchObject({ id, adapters: entries, aiSkipped: skipped });
  });

  it('a legacy run (adapterResults null) reads adapters: null and aiSkipped: false, distinct from an empty-sites run\'s []', () => {
    const s = svc.create(input({ sites: 'remoteok.com' }));
    const legacy = doneRun(s.id, null); // inserted first, so the "older" of the two (runs order by id desc)
    const modern = doneRun(s.id, []);
    const views = svc.runs(s.id).runs;
    expect(views[0]).toMatchObject({ id: modern.id, adapters: [], aiSkipped: false });
    expect(views[1]).toMatchObject({ id: legacy.id, adapters: null, aiSkipped: false });
    expect(views[1].adapters).toBeNull();
  });

  it('two runs of one search each carry their own counts, not the newest run\'s; the truth is tallied independently from the raw rows', () => {
    const s = svc.create(input());
    const older = doneRun(s.id, []).id;
    const newer = doneRun(s.id, []).id;
    // Distinct verdict mixes per run: a mis-attribution cannot hide behind equal buckets.
    const seed = (runId: number, verdicts: ('added' | 'dropped' | 'over_cap')[]) => verdicts.forEach((v, i) =>
      db().insert(searchHits).values({ runId, url: `https://x.test/${runId}/${i}`, urlKey: `${runId}-${i}`, title: `T${runId}-${i}`, company: 'C', snippet: 's', verdict: v, reason: v === 'dropped' ? 'pay' : null }).run());
    seed(older, ['added', 'dropped', 'dropped', 'over_cap']);
    seed(newer, ['added', 'added', 'over_cap']);
    // The truth: raw rows counted in JS, a different code path from the service's grouped query.
    const tally = (runId: number) => {
      const rows = hitRows(runId);
      return { added: rows.filter((r) => r.verdict === 'added').length, dropped: rows.filter((r) => r.verdict === 'dropped').length, overCap: rows.filter((r) => r.verdict === 'over_cap').length };
    };
    const views = svc.runs(s.id).runs; // runs order by id desc: the newer run first
    expect(views.map((v) => v.id)).toEqual([newer, older]);
    expect(views[0].counts).toEqual(tally(newer));
    expect(views[1].counts).toEqual(tally(older));
  });

  it('three identical hits count as three ROWS in their bucket, not one distinct url', () => {
    const s = svc.create(input());
    const runId = doneRun(s.id, []).id;
    // The pipeline's own duplicate shape (search.ts:66 `seen.has(k.key)` -> reason 'repeated'): the AI returns the same link three times.
    const verdicts: ('added' | 'dropped' | 'over_cap')[] = ['added', 'dropped', 'dropped'];
    for (const verdict of verdicts)
      db().insert(searchHits).values({ runId, url: 'https://x.test/same', urlKey: 'same-key', title: 'T', company: 'C', snippet: 's', verdict, reason: verdict === 'dropped' ? 'repeated' : null }).run();
    const rows = hitRows(runId);
    expect(rows).toHaveLength(3); // three rows stored
    expect(new Set(rows.map((r) => r.urlKey)).size).toBe(1); // all on one url key, so a DISTINCT count would read 1 where the bucket must read 3
    const views = svc.runs(s.id).runs;
    expect(views).toHaveLength(1);
    expect(views[0].counts).toEqual({ added: 1, dropped: 2, overCap: 0 });
  });

  it('one search_hits read per runs() call, whatever the run count', () => {
    const s = svc.create(input());
    const runIds = [1, 2, 3, 4, 5].map(() => doneRun(s.id, []).id);
    for (const runId of runIds) db().insert(searchHits).values({ runId, url: `https://x.test/${runId}`, urlKey: `k-${runId}`, title: 'T', company: 'C', snippet: 's', verdict: 'added' }).run();
    // The driver's prepare hook is where a per-run loop shows up: drizzle prepares every statement through it, so N reads are N prepares.
    const prep = f.handle.sqlite.prepare.bind(f.handle.sqlite);
    const sqls: string[] = [];
    const spy = vi.spyOn(f.handle.sqlite, 'prepare').mockImplementation((q: string) => { sqls.push(q); return prep(q); });
    const views = svc.runs(s.id).runs;
    spy.mockRestore();
    expect(views).toHaveLength(5); // fixture guard: five runs really exist, so the count below cannot pass vacuously
    const hitReads = sqls.filter((q) => /from "search_hits"/.test(q));
    expect(hitReads, 'one search_hits read per runs() call').toHaveLength(1);
    // One bind in all, and it is the search id: the runs are a scoped subquery, so a dropped `where search_id = ?` leaves no bind (a per-run IN list leaves five).
    expect(hitReads[0], 'the subquery is scoped to this search').toMatch(/"search_id"\s*=\s*\?/);
    expect(hitReads[0].match(/\?/g), 'one bind, however many runs').toHaveLength(1);
  });

  it('a search with 32,767 runs still lists them all with their counts (no bind per run)', () => {
    const s = svc.create(input());
    const at = new Date(f.clock.t);
    const ids: number[] = [];
    for (let i = 0; i < 32_767; i += 500) {
      const rows = Array.from({ length: Math.min(500, 32_767 - i) }, () => ({ searchId: s.id, trigger: 'manual' as const, state: 'done' as const, startedAt: at }));
      for (const r of db().insert(searchRuns).values(rows).returning({ id: searchRuns.id }).all()) ids.push(r.id);
    }
    const hit = (runId: number, verdict: 'added' | 'over_cap') => ({ runId, url: `https://x.test/${runId}`, urlKey: `k-${runId}`, title: 'T', snippet: 's', verdict });
    db().insert(searchHits).values([hit(ids[0], 'added'), hit(ids[32_766], 'over_cap')]).run();
    const views = svc.runs(s.id).runs;
    expect(views).toHaveLength(32_767);
    expect(views.find((v) => v.id === ids[0])!.counts).toEqual({ added: 1, dropped: 0, overCap: 0 });
    expect(views.find((v) => v.id === ids[32_766])!.counts).toEqual({ added: 0, dropped: 0, overCap: 1 });
  }, 20_000);

  it('a search that has never run answers an empty list, and another search\'s run never leaks in', () => {
    const runless = svc.create(input());
    const sibling = svc.create(input());
    doneRun(sibling.id, []); // the fixture check: the sibling really has a run, so the empty answer below is scoping, not an empty table
    expect(svc.runs(sibling.id).runs).toHaveLength(1);
    expect(svc.runs(runless.id).runs).toEqual([]);
  });

  describe('runs window (days) and olderCount', () => {
    const D = 24 * H;
    const at = (daysAgo: number, state: 'done' | 'failed' | 'running', searchId: number) =>
      db().insert(searchRuns).values({ searchId, trigger: 'manual', state, startedAt: new Date(f.clock.t - daysAgo * D) }).returning({ id: searchRuns.id }).get().id;
    function fixture() {
      const s = svc.create(input());
      const sib = svc.create(input());
      const ids = { d1: at(1, 'done', s.id), d6: at(6, 'done', s.id), d8: at(8, 'done', s.id), d20: at(20, 'done', s.id), d40: at(40, 'done', s.id), failed30: at(30, 'failed', s.id), running50: at(50, 'running', s.id) };
      at(2, 'done', sib.id); at(60, 'done', sib.id);
      db().insert(searchHits).values({ runId: ids.d1, url: 'https://x.test/a', urlKey: 'a', title: 'T', snippet: 's', verdict: 'added' }).run();
      return { s, ids };
    }
    const byId = (...k: number[]) => k.sort((a, b) => b - a); // runs come newest id first, and ids rise with insert order
    it.each([
      [7, ['d1', 'd6', 'failed30', 'running50'], 3],
      [14, ['d1', 'd6', 'd8', 'failed30', 'running50'], 2],
      [21, ['d1', 'd6', 'd8', 'd20', 'failed30', 'running50'], 1],
      [42, ['d1', 'd6', 'd8', 'd20', 'd40', 'failed30', 'running50'], 0],
    ] as const)('days=%i shows %j and counts %i older done runs; a sibling search never leaks', (days, keep, older) => {
      const { s, ids } = fixture();
      const r = svc.runs(s.id, days);
      expect(r.runs.map((v) => v.id)).toEqual(byId(...keep.map((k) => ids[k])));
      expect(r.olderCount).toBe(older);
      expect(r.runs.find((v) => v.id === ids.d1)!.counts).toEqual({ added: 1, dropped: 0, overCap: 0 });
    });
    it('no days: all 7 runs, olderCount 0', () => {
      const { s } = fixture();
      const r = svc.runs(s.id);
      expect(r.runs).toHaveLength(7);
      expect(r.olderCount).toBe(0);
    });
    it('a done run exactly at the cutoff is inside, one millisecond older is out', () => {
      const s = svc.create(input());
      const edge = db().insert(searchRuns).values({ searchId: s.id, trigger: 'manual', state: 'done', startedAt: new Date(f.clock.t - 7 * D) }).returning({ id: searchRuns.id }).get().id;
      db().insert(searchRuns).values({ searchId: s.id, trigger: 'manual', state: 'done', startedAt: new Date(f.clock.t - 7 * D - 1) }).run();
      const r = svc.runs(s.id, 7);
      expect(r.runs.map((v) => v.id)).toEqual([edge]);
      expect(r.olderCount).toBe(1);
    });
  });

  it('a deleted search\'s state rows and runs never surface in any view; a live search still does', () => {
    const gone = svc.create(input({ sites: 'dice.com' })); // the row is in sites: the arm stays blind-spot-free (a leak would surface it)
    stateRow(gone.id, 'dice.com', 4);
    doneRun(gone.id, [entry('dice.com', { outcome: 'error', error: 'HTTP 500' })]);
    const live = svc.create(input({ sites: 'remoteok.com' }));
    stateRow(live.id, 'remoteok.com', 3);
    svc.remove(gone.id);
    expect(db().select().from(searchAdapterState).all()).toHaveLength(2); // the rows stay stored, hidden
    expect(svc.list().searches.map((s) => [s.id, s.adapters])).toEqual([[live.id, [{ domain: 'remoteok.com', warning: true }]]]);
    expect(() => svc.runs(gone.id)).toThrow(new NotFoundException(copy.search.notFound('Search', gone.id)));
  });
});
