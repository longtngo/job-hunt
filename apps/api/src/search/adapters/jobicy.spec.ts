import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createJobicyAdapter } from './jobicy';
import { aiSitesAndSkip } from './registry';
import { runAdapterPhase } from './runner';
import type { AdapterResult, AdapterRunCtx, AdapterStateStore, SearchAdapter } from './types';

const HOUR = 3_600_000;
const MIN = 60_000;
const LAG = 7 * HOUR;
const PASS = 60 * MIN;
const NOW = new Date('2026-12-26T14:00:00.000Z');
// Lookback = 2026-12-23T17:00Z, older than every fixture job.
const WIDE_START = new Date('2026-12-24T00:00:00.000Z');
/** The windowStart whose lookback (windowStart - lag) is exactly `iso`. */
const startFor = (iso: string) => new Date(Date.parse(iso) + LAG);

const state: AdapterStateStore = { get: () => undefined, setProbe: () => undefined, record: () => undefined, warnings: () => [] };
function ctx(over: Partial<AdapterRunCtx> = {}): AdapterRunCtx {
  return { queries: ['engineer'], ownQuery: 'engineer', titles: 'engineer', locations: ['US'], windowStart: WIDE_START, now: NOW, searchId: 1, state, deadlineAt: Infinity, nowMs: () => 0, ...over };
}

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');

/** Serves responses by call order (the last one repeats) and records every URL. */
function recordingFetch(...responses: (string | (() => Response))[]): typeof fetch & { urls: string[] } {
  const urls: string[] = [];
  const f = (async (url: unknown) => {
    const r = responses[Math.min(urls.push(String(url)), responses.length) - 1]!;
    return typeof r === 'string' ? new Response(r) : r();
  }) as unknown as typeof fetch & { urls: string[] };
  f.urls = urls;
  return f;
}

const job = (over: Record<string, unknown> = {}) => ({
  url: 'https://jobicy.com/jobs/1-x', jobTitle: 'Engineer', companyName: 'C', jobGeo: 'USA', jobExcerpt: 'd', pubDate: '2026-12-26T10:00:00+00:00', ...over,
});
/** The whole result of a run that serves nothing. */
const refusal = (error: string) => ({ hits: [], observed: 0, raw: 0, validated: false, staleNewest: null, error });
const page = (jobs: unknown[], nextCursor: string | null = null) => JSON.stringify({ jobs, hasMore: nextCursor !== null, nextCursor });
const run = (a: SearchAdapter, over: Partial<AdapterRunCtx> = {}) => a.run(ctx(over)) as Promise<AdapterResult>;
const adapter = (fetch: typeof globalThis.fetch | null) => createJobicyAdapter({ fetch });
const live = () => recordingFetch(fixture('jobicy-p1.json'), fixture('jobicy-p2.json'));
const P1_CURSOR = JSON.parse(fixture('jobicy-p1.json')).nextCursor as string;

describe('jobicy adapter', () => {
  it('parses a live page: two requests, jobs mapped and decoded', async () => {
    const f = live();
    const r = await run(adapter(f), { queries: [], ownQuery: undefined, titles: '' });
    expect(f.urls).toEqual([
      'https://jobicy.com/api/jobs?count=100&geo=usa',
      `https://jobicy.com/api/jobs?count=100&geo=usa&cursor=${encodeURIComponent(P1_CURSOR)}`,
    ]);
    expect(r).toMatchObject({ observed: 43, raw: 43, validated: true, zeroCard: true, staleNewest: null, error: null });
    expect(r.hits).toHaveLength(43);
    expect(r.hits[0]).toEqual({
      url: 'https://jobicy.com/jobs/171813-engineering-intern-gen-ai-for-fp-a-platform',
      title: 'Engineering Intern – Gen AI for FP&A Platform',
      company: 'Drivetrain',
      location: 'USA',
      workMode: 'remote',
      salary: null,
      snippet: expect.stringContaining('financial planning & decision-making platform'),
      postedAt: '2026-12-26T10:26:30.000Z',
    });
    expect(r.hits[0]!.snippet.endsWith('…')).toBe(true);
    expect(r.hits.map((h) => h.company)).toContain('Zone & Co');
    expect(r.hits.every((h) => h.url.startsWith('https://jobicy.com/jobs/'))).toBe(true);
  });

  it('filters titles by the query words', async () => {
    const r = await run(adapter(live()));
    expect(r.hits.length).toBeGreaterThan(0);
    expect(r.hits.length).toBeLessThan(43);
    expect(r.hits.every((h) => /\bengineer\b/i.test(h.title))).toBe(true);
    expect(r.observed).toBe(43);
  });

  it('window boundary: exactly windowStart - 7h kept, 1 ms older dropped, undated kept', async () => {
    const body = page([
      job({ jobTitle: 'Engineer at', pubDate: '2026-12-25T00:00:00.000+00:00' }),
      job({ jobTitle: 'Engineer before', pubDate: '2026-12-24T23:59:59.999+00:00' }),
      job({ jobTitle: 'Engineer null', pubDate: null }),
      job({ jobTitle: 'Engineer junk', pubDate: 'soon' }),
      job({ jobTitle: 'Engineer number', pubDate: 1 }),
    ]);
    const r = await run(adapter(recordingFetch(body)), { windowStart: startFor('2026-12-25T00:00:00.000Z') });
    expect(r.hits.map((h) => [h.title, h.postedAt])).toEqual([
      ['Engineer at', '2026-12-25T00:00:00.000Z'], ['Engineer null', null], ['Engineer junk', null], ['Engineer number', null],
    ]);
  });

  const shape = (n: number) => `page ${n}: unexpected response shape`;
  const fairUse = (min: number, why: string) => `fair-use: last Jobicy pass ${min} min ago (${why})`;
  const renamed = (from: string) => fixture('jobicy-p1.json').split(`"${from}":`).join(`"${from}X":`);

  it.each(['jobTitle', 'url', 'pubDate'])('%s renamed board-wide is a shape error, not a zero', async (field) => {
    const f = recordingFetch(renamed(field));
    expect(await run(adapter(f))).toEqual(refusal(shape(1)));
    expect(f.urls).toHaveLength(1);
  });

  it('a page with no usable job is refused, on any page', async () => {
    for (const jobs of [[null], ['x'], [job({ url: 7 }), job({ jobTitle: 5 })]]) {
      expect(await run(adapter(recordingFetch(page(jobs)))), JSON.stringify(jobs)).toEqual(refusal(shape(1)));
      expect(await run(adapter(recordingFetch(page([job()], 'c'), page(jobs)))), JSON.stringify(jobs)).toEqual(refusal(shape(2)));
    }
  });

  it.each([
    ['every url on www.jobicy.com', (j: Record<string, string>) => ({ ...j, url: j['url']!.replace('//jobicy.com', '//www.jobicy.com') })],
    ['every title empty', (j: Record<string, string>) => ({ ...j, jobTitle: '' })],
  ])('%s is a shape error, not a zero', async (_name, change) => {
    const body = JSON.parse(fixture('jobicy-p1.json'));
    body.jobs = body.jobs.map(change);
    expect(await run(adapter(recordingFetch(JSON.stringify(body))))).toEqual(refusal(shape(1)));
  });

  it('one readable job among unreadable ones is not refused', async () => {
    const r = await run(adapter(recordingFetch(page([null, job({ url: 7 }), job({ jobTitle: 5 }), job()]))));
    expect(r).toMatchObject({ validated: true, error: null, observed: 4 });
    expect(r.hits).toHaveLength(1);
  });

  it('a page of only undated jobs is refused, on any page; one dated job is enough', async () => {
    const undated = [job({ pubDate: null }), job({ pubDate: 'soon' }), job({ pubDate: 1 })];
    expect(await run(adapter(recordingFetch(page(undated, 'c'), page([job()]))))).toEqual(refusal(shape(1)));
    expect(await run(adapter(recordingFetch(page(undated))))).toEqual(refusal(shape(1)));
    expect(await run(adapter(recordingFetch(page([job()], 'c'), page(undated))))).toEqual(refusal(shape(2)));
    const r = await run(adapter(recordingFetch(page([...undated, job()]))));
    expect(r).toMatchObject({ validated: true, error: null, observed: 4 });
    expect(r.hits).toHaveLength(4);
  });

  it('a refusal mid-pass is not reused: a rerun within the hour names it and makes no request', async () => {
    for (const bad of [page([job({ pubDate: null })]), page([job({ url: null })])]) {
      const f = recordingFetch(page([job()], 'c'), bad);
      const a = adapter(f);
      expect(await run(a)).toEqual(refusal(shape(2)));
      expect(await run(a, { windowStart: new Date(NOW.getTime()) })).toEqual(refusal(fairUse(0, 'it failed: page 2: unexpected response shape')));
      expect(f.urls).toHaveLength(2);
    }
  });

  it('paging fields it does not recognise: validated false, and the pass serves nothing', async () => {
    const bad = [
      {}, { nextCursor: 'c' }, { hasMore: true }, { hasMore: true, nextCursor: 5 }, { hasMore: true, nextCursor: '' },
      { hasMore: 'true', nextCursor: 'c' }, { hasMore: 1, nextCursor: 'c' }, { hasMore: 0, nextCursor: 'c' },
    ];
    for (const paging of bad) {
      const f = recordingFetch(JSON.stringify({ jobs: [job()], ...paging }));
      const a = adapter(f);
      expect(await run(a), JSON.stringify(paging)).toEqual(refusal(shape(1)));
      expect(await run(a)).toEqual(refusal(fairUse(0, 'it failed: page 1: unexpected response shape')));
      expect(f.urls).toHaveLength(1);
    }
  });

  it('stops at a null cursor and at hasMore false', async () => {
    for (const paging of [{ hasMore: true, nextCursor: null }, { nextCursor: null }, { hasMore: false, nextCursor: 'c' }, { hasMore: false }]) {
      const body = { jobs: [job()], ...paging };
      const f = recordingFetch(JSON.stringify(body));
      expect(await run(adapter(f)), JSON.stringify(paging)).toMatchObject({ validated: true, error: null, observed: 1 });
      expect(f.urls).toHaveLength(1);
    }
  });

  it('page cap: 25 requests, then the cut is reported (hits) or signalled (none)', async () => {
    const f = recordingFetch(page([job()], 'c'));
    const a = adapter(f);
    const r = await run(a);
    expect(f.urls).toHaveLength(25);
    expect(r).toMatchObject({ validated: true, error: 'page cap reached', observed: 25, raw: 25 });
    expect(r.zeroCard).toBeFalsy();
    expect(r.hits).toHaveLength(25);
    // a cut pass is not reused
    expect(await run(a)).toEqual(refusal(fairUse(0, 'it was cut: page cap reached')));
    expect(f.urls).toHaveLength(25);
    const none = recordingFetch(page([job({ jobTitle: 'Cook' })], 'c'));
    expect(await adapter(none).run(ctx())).toEqual({ outcome: 'budget-exhausted' });
    expect(none.urls).toHaveLength(25);
  });

  it('a feed that ends on page 25 is not a cut', async () => {
    const f = recordingFetch(...Array<string>(24).fill(page([job()], 'c')), page([job()]));
    const r = await run(adapter(f));
    expect(f.urls).toHaveLength(25);
    expect(r.error).toBeNull();
  });

  it('deadline: no request after page 1 once nowMs reaches deadlineAt', async () => {
    const clocked = (title: string) => {
      let now = 0;
      const f = recordingFetch(() => { now = 500; return new Response(page([job({ jobTitle: title })], 'c')); });
      return { f, over: { deadlineAt: 500, nowMs: () => now } };
    };
    const hit = clocked('Engineer');
    const a = adapter(hit.f);
    const r = await run(a, hit.over);
    expect(hit.f.urls).toHaveLength(1);
    expect(r).toMatchObject({ validated: true, error: 'adapter budget exhausted' });
    expect(r.zeroCard).toBeFalsy();
    expect(r.hits).toHaveLength(1);
    expect(await run(a, hit.over)).toEqual(refusal(fairUse(0, 'it was cut: adapter budget exhausted')));
    const none = clocked('Cook');
    expect(await adapter(none.f).run(ctx(none.over))).toEqual({ outcome: 'budget-exhausted' });
    expect(none.f.urls).toHaveLength(1);
    // page 1 is requested even when the deadline has already passed
    const late = recordingFetch(page([job()]));
    await run(adapter(late), { deadlineAt: 0, nowMs: () => 1 });
    expect(late.urls).toHaveLength(1);
  });

  it('hostile URLs and unusable jobs are dropped, the rest of the page survives', async () => {
    const bad = [
      'javascript:alert(1)', 'https://evil.example/apply', 'http://jobicy.com.evil.example/x', 'https://jobicy.com.evil.example/x',
      'http://jobicy.com/jobs/1', 'https://u@jobicy.com:8443/x', 'https://u@jobicy.com/x', 'https://:p@jobicy.com/x',
      'https://jobicy.com:8443/x', '/jobs/1', '', 7,
    ].map((url) => job({ url }));
    const body = page([...bad, null, 'x', job({ jobTitle: '' }), job({ jobTitle: 5 }), job({ url: 'https://jobicy.com/jobs/ok $|[*\n-x' })]);
    const r = await run(adapter(recordingFetch(body)), { queries: [], ownQuery: undefined, titles: '' });
    expect(r.hits.map((h) => h.url)).toEqual(['https://jobicy.com/jobs/ok%20$|[*-x']);
    expect(r).toMatchObject({ observed: 17, raw: 17, validated: true });
  });

  it('hostile names and missing fields: text decoded and cleaned, empties become null', async () => {
    const body = page([
      job({ jobTitle: '-Lead $ [x] *\nEngineer | &#038; &lt;b&gt;', companyName: '‎A &amp; B', jobGeo: ' Canada,  \n USA ', jobExcerpt: '<p>x&hellip;</p>' }),
      job({ companyName: 3, jobGeo: '  ', jobExcerpt: undefined }),
      job({ companyName: '', jobGeo: null, jobExcerpt: {} }),
    ]);
    const r = await run(adapter(recordingFetch(body)));
    expect(r.hits[0]).toMatchObject({ title: '-Lead $ [x] * Engineer | &', company: 'A & B', location: 'Canada, USA', snippet: 'x…' });
    expect(r.hits.slice(1).map((h) => [h.company, h.location, h.snippet])).toEqual([[null, null, ''], [null, null, '']]);
  });

  it('the cursor is sent as one encoded parameter', async () => {
    const cursor = 'Aw+/x=&geo=gbr#frag';
    const f = recordingFetch(page([job()], cursor), page([job()]));
    await run(adapter(f));
    const u = new URL(f.urls[1]!);
    expect(u.searchParams.get('cursor')).toBe(cursor);
    expect(u.searchParams.getAll('geo')).toEqual(['usa']);
    expect(u.hash).toBe('');
  });

  it('broken JSON or a wrong shape on any page: validated false, no hits', async () => {
    for (const bad of ['<!DOCTYPE html>', '{"jobs":{},"hasMore":false}', '{"hasMore":false}', 'null', '[]']) {
      const r = await run(adapter(recordingFetch(bad)));
      expect(r).toEqual(refusal(shape(1)));
      const r2 = await run(adapter(recordingFetch(page([job()], 'c'), bad)));
      expect(r2).toMatchObject({ hits: [], validated: false, error: 'page 2: unexpected response shape' });
    }
  });

  it('a page 1 request error throws with the page and the status only; offline never fetches', async () => {
    const f = recordingFetch(() => new Response('secret body', { status: 503 }));
    await expect(run(adapter(f))).rejects.toThrow(/^page 1: HTTP 503$/);
    await expect(run(adapter(null))).rejects.toThrow('page 1: offline mode: fetch unavailable');
  });

  it.each([
    ['HTTP status', () => new Response('secret body', { status: 503 }), 'page 2: HTTP 503'],
    ['timeout', () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }, 'page 2: request timeout'],
    ['body cap', () => new Response('x'.repeat(2_000_001)), 'page 2: response body exceeds cap'],
  ])('a later page failing (%s) fails the run: the earlier pages are not returned', async (_name, second, error) => {
    const f = recordingFetch(page([job()], 'c'), second);
    const a = adapter(f);
    await expect(run(a)).rejects.toThrow(new RegExp(`^${error}$`));
    expect(await run(a)).toEqual(refusal(fairUse(0, `it failed: ${error}`)));
    expect(f.urls).toHaveLength(2);
  });

  it('a pass ended by an unexpected throw is not reused', async () => {
    let broken = false;
    const f = recordingFetch(() => { broken = true; return new Response(page([job()], 'c')); });
    const a = adapter(f);
    // the deadline check before page 2 throws
    await expect(run(a, { nowMs: () => { if (broken) throw new Error('boom'); return 0; } })).rejects.toThrow('boom');
    expect(await run(a)).toEqual(refusal(fairUse(0, 'it did not finish')));
    expect(f.urls).toHaveLength(1);
  });

  it('a page of very many dated jobs does not overflow the stack', async () => {
    const body = page([job(), ...Array<object>(124_000).fill({ pubDate: '1' })]);
    expect(body.length).toBeLessThan(2_000_000);
    expect(await run(adapter(recordingFetch(body)))).toMatchObject({ validated: true, error: null, observed: 124_001 });
  });

  it('a feed whose newest job is over 48 h old is stale, also from the cached pass', async () => {
    const at = (ms: number) => job({ pubDate: new Date(NOW.getTime() - ms).toISOString() });
    const over = { windowStart: new Date(NOW.getTime() - 96 * HOUR) };
    // the newest date is on page 2: every page counts
    const fresh = await run(adapter(recordingFetch(page([at(60 * HOUR)], 'c'), page([at(48 * HOUR)]))), over);
    expect(fresh).toMatchObject({ validated: true, error: null });
    expect(fresh.hits).toHaveLength(2);
    const f = recordingFetch(page([at(48 * HOUR + 1), job({ pubDate: null })]));
    const a = adapter(f);
    const stale = refusal('stale feed: newest job 2026-12-24T13:59:59.999Z');
    expect(await run(a, over)).toEqual(stale);
    expect(await run(a, over)).toEqual(stale);
    expect(f.urls).toHaveLength(1);
    // the rule judges complete passes only: a cut keeps what it has
    const cut = recordingFetch(page([at(60 * HOUR), job({ pubDate: null })], 'c'));
    expect(await run(adapter(cut), { ...over, deadlineAt: 0 })).toMatchObject({ validated: true, error: 'adapter budget exhausted' });
  });

  it('a date more than 1 h ahead does not make a feed fresh', async () => {
    const at = (ms: number) => job({ pubDate: new Date(NOW.getTime() + ms).toISOString() });
    const over = { windowStart: new Date(NOW.getTime() - 96 * HOUR) };
    expect(await run(adapter(recordingFetch(page([at(24 * HOUR), at(-72 * HOUR)]))), over)).toEqual(refusal('stale feed: newest job 2026-12-23T14:00:00.000Z'));
    expect(await run(adapter(recordingFetch(page([at(HOUR + 1), at(-72 * HOUR)]))), over)).toEqual(refusal('stale feed: newest job 2026-12-23T14:00:00.000Z'));
    expect(await run(adapter(recordingFetch(page([at(HOUR), at(-72 * HOUR)]))), over)).toMatchObject({ validated: true, error: null });
    expect(await run(adapter(recordingFetch(page([at(24 * HOUR)]))), over)).toEqual(refusal('stale feed: no job dated up to now'));
  });

  it('an empty feed is an outage, not a zero', async () => {
    const r = await run(adapter(recordingFetch(fixture('jobicy-empty.json'))));
    expect(r).toEqual(refusal('stale feed: no jobs'));
  });

  it('jobs present but none matching the title words is a genuine zero', async () => {
    const r = await run(adapter(recordingFetch(page([job({ jobTitle: 'Cook' })]))));
    expect(r).toEqual({ hits: [], observed: 1, raw: 1, validated: true, zeroCard: true, staleNewest: null, error: null });
  });

  describe('fair use: one pass per hour', () => {
    it('one complete pass serves narrow and wider windows; a new pass starts after 60 minutes', async () => {
      let now = 1_000;
      const f = live();
      const a = adapter(f);
      const narrow = { windowStart: startFor('2026-12-26T00:00:00.000Z'), nowMs: () => now };
      const first = await run(a, narrow);
      expect(f.urls).toHaveLength(2);
      now += 5 * MIN;
      const wide = await run(a, { nowMs: () => now });
      expect(wide).toMatchObject({ validated: true, error: null, observed: first.observed });
      expect(wide.hits.length).toBeGreaterThan(first.hits.length);
      expect(await run(a, narrow)).toEqual(first);
      // the cached pass is filtered by the asking run's own words
      expect((await run(a, { ...narrow, queries: ['cook'] })).hits).toEqual([]);
      now = 1_000 + PASS - 1;
      await run(a, narrow);
      expect(f.urls).toHaveLength(2);
      now = 1_000 + PASS;
      await run(a, narrow);
      expect(f.urls).toHaveLength(3);
    });

    it('a clock stepped back expires the pass', async () => {
      let now = 10 * MIN;
      const f = recordingFetch(page([job()]));
      const a = adapter(f);
      await run(a, { nowMs: () => now });
      now -= 1;
      await run(a, { nowMs: () => now });
      expect(f.urls).toHaveLength(2);
    });

    it('the clock starts when the pass starts, not when a slow pass ends', async () => {
      let now = 0;
      const f = recordingFetch(() => { now += 20 * MIN; return new Response(page([job()])); });
      const a = adapter(f);
      await run(a, { nowMs: () => now });
      now = PASS;
      await run(a, { nowMs: () => now });
      expect(f.urls).toHaveLength(2);
    });

    it('a failed pass after a good one does not serve the old jobs', async () => {
      let now = 0;
      const f = recordingFetch(page([job()]), () => new Response('', { status: 500 }));
      const a = adapter(f);
      await run(a, { nowMs: () => now });
      now = PASS;
      await expect(run(a, { nowMs: () => now })).rejects.toThrow('page 1: HTTP 500');
      now += 10 * MIN;
      expect(await run(a, { nowMs: () => now })).toEqual(refusal(fairUse(10, 'it failed: page 1: HTTP 500')));
      expect(f.urls).toHaveLength(2);
    });
  });

  it('through the runner: a readable feed is ok, a page 1 503 is an error that leaves the site to the AI', async () => {
    const sites = ['jobicy.com'];
    const phase = async (f: typeof fetch) => {
      const c = ctx();
      const { entries } = await runAdapterPhase({
        searchId: c.searchId, windowStart: c.windowStart, sites, ctx: c, adapters: [adapter(f)], state,
        deps: { fetch: f, lane: null, now: c.nowMs, deadlineAt: c.deadlineAt }, onEntry: () => undefined,
      });
      return { entries, ai: aiSitesAndSkip(sites, entries, sites) };
    };
    const ok = await phase(live());
    expect(ok.entries).toMatchObject([{ domain: 'jobicy.com', outcome: 'ok', error: null }]);
    expect(ok.entries[0]!.found).toBeGreaterThan(0);
    expect(ok.ai).toEqual({ sites: [], skipAi: true });
    const down = await phase(recordingFetch(() => new Response('', { status: 503 })));
    expect(down.entries).toMatchObject([{ domain: 'jobicy.com', outcome: 'error', found: 0, error: 'page 1: HTTP 503' }]);
    expect(down.ai).toEqual({ sites, skipAi: false });
  });

  it('declares the 7-day-minus-lag filter and is not a feed', () => {
    const a = adapter(null);
    expect(a.domain).toBe('jobicy.com');
    expect(a.filterOptions).toEqual([7 * 24 * HOUR - 7 * HOUR]);
    expect(a.feed).toBeUndefined();
  });
});
