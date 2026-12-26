import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AdapterEntry, AdapterOutcome } from '@jh/shared';
import { describe, expect, it, vi } from 'vitest';
import { ADAPTER_BUDGET_MS, runAdapterPhase } from './runner';
import { createBuiltinAdapter, builtinDateToIso } from './builtin';
import type { AdapterCtx, AdapterHit, AdapterResult, AdapterRunCtx, AdapterStateStore, SearchAdapter } from './types';

// The 48h window convention from runner.spec; the full date vocabulary is pinned on the pure mapping (a
// window old enough for the far buckets is past the board's 30-day filter max and never reaches run()).
const WINDOW_START = new Date('2026-12-05T00:00:00.000Z');
const NOW = new Date('2026-12-07T00:00:00.000Z');
const T0 = 1_000;

function ctx(over: Partial<AdapterRunCtx> = {}): AdapterRunCtx {
  return { queries: ['engineer'], titles: 'engineer', locations: ['US'], windowStart: WINDOW_START, now: NOW, searchId: 1, state: fakeState(), deadlineAt: Number.MAX_SAFE_INTEGER, nowMs: () => 0, ...over };
}

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');

function fetchReturning(body: string, init?: ResponseInit): typeof fetch {
  return (async () => new Response(body, init)) as unknown as typeof fetch;
}

/** A fetch that records every URL it is called with (the URL-construction and fan-out arms assert on these). */
function recordingFetch(body: string | ((url: string) => Response)): typeof fetch & { urls: string[] } {
  const urls: string[] = [];
  const f = (async (url: unknown) => {
    const u = String(url);
    urls.push(u);
    return typeof body === 'string' ? new Response(body) : body(u);
  }) as unknown as typeof fetch & { urls: string[] };
  f.urls = urls;
  return f;
}

interface RecordCall { searchId: number; domain: string; outcome: AdapterOutcome; error: string | null }

function fakeState(): AdapterStateStore & { calls: RecordCall[] } {
  const calls: RecordCall[] = [];
  return {
    calls,
    get: () => undefined,
    setProbe: () => undefined,
    record: (searchId, domain, outcome, error) => { calls.push({ searchId, domain, outcome, error }); },
    warnings: () => [],
  };
}

/** m23: `fetch` is a REQUIRED parameter - this helper must never fall back to globalThis.fetch (the task-7
 * remoteok.spec hazard) and never reach the network on an omitted/null fetch. */
function phase(args: {
  adapters: SearchAdapter[]; windowStart?: Date; ctx?: AdapterCtx; state?: AdapterStateStore; fetch: typeof fetch | null;
}): Promise<{ entries: AdapterEntry[]; hits: AdapterHit[] }> {
  const windowStart = args.windowStart ?? WINDOW_START;
  return runAdapterPhase({
    searchId: 1,
    windowStart,
    sites: args.adapters.map((a) => a.domain),
    ctx: args.ctx ?? ctx({ windowStart }),
    adapters: args.adapters,
    state: args.state ?? fakeState(),
    deps: { fetch: args.fetch, lane: null, now: () => T0, deadlineAt: T0 + ADAPTER_BUDGET_MS },
    onEntry: () => undefined,
  });
}

// A query-page adapter never reports no-session; narrow the contract's union for the assert arms.
const runBuiltin = (a: SearchAdapter, c: AdapterRunCtx = ctx()): Promise<AdapterResult> => a.run(c) as Promise<AdapterResult>;

describe('builtin adapter', () => {
  it('parses the live fixture: cards mapped, relative dates windowed, absolutized hrefs, whitespace collapsed', async () => {
    const r = await runBuiltin(createBuiltinAdapter({ fetch: fetchReturning(fixture('builtin.html')) }));
    expect(r.validated).toBe(true);
    expect(r.error).toBeNull();
    expect(r.observed).toBe(5); // five card containers, counted pre-window
    expect(r.raw).toBe(5);
    expect(r.staleNewest).toBeNull(); // query pages are never stale
    // Every live date is 7-8h old: all five cards are inside the 48h window.
    expect(r.hits).toHaveLength(5);
    expect(r.hits[0]).toEqual({
      url: 'https://builtin.com/job/senior-lead-software-engineer-java-aws-ai-platform-services/11286568',
      title: 'Lead Software Developer - Python, AWS & AI Platform', // &amp; decoded once
      company: 'JPMorganChase',
      location: '2 Locations', // the visible text; the trailing whitespace of the live markup collapses away
      workMode: null, // the brief pins title/company/location/snippet only
      salary: null,
      snippet: expect.stringContaining('Designs and operates production-grade Python services'),
      postedAt: '2026-12-06T17:00:00.000Z', // "Reposted 7 Hours Ago": the Reposted prefix strips, 7h maps to the bucket's newest end
    });
    expect(r.hits[1]).toMatchObject({ title: 'Infrastructure Engineer II - MDS', location: 'Jersey City, NJ, USA', postedAt: '2026-12-06T17:00:00.000Z' });
    expect(r.hits[3]).toMatchObject({ title: 'Lead Security Engineer - Cloud, Governance & Controls', location: '3 Locations' });
    expect(r.hits[4]).toMatchObject({ title: 'Engineer I, Software Integration - New Grad - 6214', company: 'Shield', postedAt: '2026-12-06T16:00:00.000Z' }); // trailing space trimmed
  });

  it('multi-location cards: the visible "N Locations" text is the location (tooltip city lists are not parsed)', async () => {
    // ponytail ceiling pinned by the parse arm above: a multi-location card shows "N Locations"; the per-city
    // tooltip markup is deliberately not parsed (YAGNI - the location narrows nothing the brief consumes).
    const r = await runBuiltin(createBuiltinAdapter({ fetch: fetchReturning(fixture('builtin.html')) }));
    expect(r.hits.map((h) => h.location)).toEqual(['2 Locations', 'Jersey City, NJ, USA', 'Chicago, IL, USA', '3 Locations', '2 Locations']);
  });

  it('windowing boundary: a card whose mapped date equals windowStart exactly is kept (>=)', async () => {
    // "8 Hours Ago" -> "2 Days Ago" on card 4: 2026-12-05T00:00:00.000Z == windowStart.
    const body = fixture('builtin.html').replace('8 Hours Ago', '2 Days Ago');
    const r = await runBuiltin(createBuiltinAdapter({ fetch: fetchReturning(body) }));
    expect(r.hits).toHaveLength(5);
    expect(r.hits[4].postedAt).toBe('2026-12-05T00:00:00.000Z');
  });

  it('a card just outside the window is dropped (the boundary arm is not vacuous)', async () => {
    // "Reposted 7 Hours Ago" -> "Reposted 3 Days Ago" (the first "7 Hours Ago" occurrence lives inside card 0's
    // Reposted string): 2026-12-04, one day outside the window. The Reposted prefix still strips first.
    const body = fixture('builtin.html').replace('7 Hours Ago', '3 Days Ago');
    const r = await runBuiltin(createBuiltinAdapter({ fetch: fetchReturning(body) }));
    expect(r.hits).toHaveLength(4);
    expect(r.hits.map((h) => h.title)).not.toContain('Lead Software Developer - Python, AWS & AI Platform');
  });

  it('unrecognised date -> postedAt null, which passes through windowing (never dropped)', async () => {
    const body = fixture('builtin.html').replace('7 Hours Ago', 'whenever'); // card 0: "Reposted whenever"
    const r = await runBuiltin(createBuiltinAdapter({ fetch: fetchReturning(body) }));
    expect(r.hits).toHaveLength(5);
    expect(r.hits[0].postedAt).toBeNull();
  });

  it('date vocabulary maps to the newest end of each bucket, Reposted prefix stripped (pure mapping)', () => {
    const t = NOW.getTime();
    const cases: [string, string | null][] = [
      ['15 Minutes Ago', '2026-12-06T23:45:00.000Z'],
      ['1 Minute Ago', '2026-12-06T23:59:00.000Z'], // singular unit spellings parse too
      ['1 Hour Ago', '2026-12-06T23:00:00.000Z'],
      ['7 Hours Ago', '2026-12-06T17:00:00.000Z'],
      ['Reposted 7 Hours Ago', '2026-12-06T17:00:00.000Z'], // the repost date is the displayed date
      ['Yesterday', '2026-12-06T00:00:00.000Z'],
      ['Reposted yesterday', '2026-12-06T00:00:00.000Z'],
      ['1 Day Ago', '2026-12-06T00:00:00.000Z'],
      ['2 Days Ago', '2026-12-05T00:00:00.000Z'],
      ['5 Days Ago', '2026-12-02T00:00:00.000Z'],
      ['whenever', null], // positive classification: unrecognised -> null -> passes windowing
    ];
    for (const [text, iso] of cases) {
      expect(builtinDateToIso(text, t), text).toBe(iso);
    }
  });

  it('overflow date tokens fall to null, never a throw: an unbounded \\d+ token overflows the Date range', () => {
    const t = NOW.getTime();
    // Untrusted board text: a \\d+ token of unbounded length overflows Number*unit past the Date range, and
    // `.toISOString()` on an Invalid Date throws RangeError - which would fail the WHOLE board. The contract
    // is "an unrecognised/overflow token yields null, which passes windowing - never a guessed date".
    expect(builtinDateToIso('999999999999999999999 Days Ago', t)).toBeNull(); // 21 digits * DAY_MS out of range
    expect(builtinDateToIso('9'.repeat(400) + ' Days Ago', t)).toBeNull(); // 400 digits -> Infinity -> Invalid Date
    expect(builtinDateToIso('9'.repeat(400) + ' Hours Ago', t)).toBeNull();
    expect(builtinDateToIso('9'.repeat(400) + ' Minutes Ago', t)).toBeNull();
  });

  it('real-zero arm: the pinned "No job results." marker -> validated zero with positive evidence; the runner yields ok', async () => {
    const a = createBuiltinAdapter({ fetch: fetchReturning(fixture('builtin-zero.html')) });
    const r = await runBuiltin(a);
    expect(r).toMatchObject({ validated: true, observed: 0, raw: 0, zeroCard: true, error: null, hits: [] });
    const st = fakeState();
    const res = await phase({ adapters: [a], state: st, fetch: fetchReturning(fixture('builtin-zero.html')) });
    expect(res.entries[0]).toMatchObject({ domain: 'builtin.com', outcome: 'ok', observed: 0, raw: 0, found: 0, error: null });
    expect(st.calls[0]).toMatchObject({ outcome: 'ok', error: null });
  });

  it('broken-page arm: card containers stripped, no zero marker -> validated false, shape-only error; the runner records error', async () => {
    const broken = fixture('builtin.html').split('data-id="job-card"').join('data-id="job-card-x"');
    const a = createBuiltinAdapter({ fetch: fetchReturning(broken) });
    const r = await runBuiltin(a);
    expect(r.validated).toBe(false);
    expect(r.error).toBe('unexpected page shape');
    expect(r.observed).toBe(0);
    expect(r.hits).toEqual([]);
    const st = fakeState();
    const res = await phase({ adapters: [a], state: st, fetch: fetchReturning(broken) });
    expect(res.entries[0]).toMatchObject({ outcome: 'error', error: 'unexpected page shape', observed: 0, found: 0 });
    expect(st.calls[0]).toMatchObject({ outcome: 'error' }); // the increment rule lives in the store; the runner calls record
  });

  it('login-wall arm: authwall-shaped markup (synthetic fixture - neither board walls live at probe time) -> error, never ok', async () => {
    const a = createBuiltinAdapter({ fetch: fetchReturning(fixture('authwall.html')) });
    const r = await runBuiltin(a);
    expect(r.validated).toBe(false);
    expect(r.error).toBe('unexpected page shape');
    const res = await phase({ adapters: [a], fetch: fetchReturning(fixture('authwall.html')) });
    expect(res.entries[0]).toMatchObject({ outcome: 'error' });
    expect(res.hits).toEqual([]);
  });

  it('URL construction: encoded query + the live daysSinceUpdated filter; the span picks 1/3/7/30', async () => {
    const f = recordingFetch(fixture('builtin.html'));
    await runBuiltin(createBuiltinAdapter({ fetch: f }));
    expect(f.urls).toEqual(['https://builtin.com/jobs?search=engineer&daysSinceUpdated=3']); // 48h span -> 3 days
    const one = recordingFetch(fixture('builtin.html'));
    await runBuiltin(createBuiltinAdapter({ fetch: one }), ctx({ windowStart: new Date(NOW.getTime() - 86_400_000) }));
    expect(one.urls[0]).toContain('daysSinceUpdated=1');
    const thirty = recordingFetch(fixture('builtin.html'));
    await runBuiltin(createBuiltinAdapter({ fetch: thirty }), ctx({ windowStart: new Date(NOW.getTime() - 2_592_000_000) }));
    expect(thirty.urls[0]).toContain('daysSinceUpdated=30');
    // Hostile query characters are percent-encoded, never interpolated raw.
    const hostile = recordingFetch(fixture('builtin.html'));
    await runBuiltin(createBuiltinAdapter({ fetch: hostile }), ctx({ queries: ['a b&c=d'] }));
    expect(hostile.urls[0]).toBe('https://builtin.com/jobs?search=a%20b%26c%3Dd&daysSinceUpdated=3');
  });

  it('query fan-out: EVERY effective query, first results page only', async () => {
    const f = recordingFetch(fixture('builtin.html'));
    await runBuiltin(createBuiltinAdapter({ fetch: f }), ctx({ queries: ['q one', 'q two'] }));
    expect(f.urls).toHaveLength(2);
    expect(f.urls[0]).toContain('search=q%20one');
    expect(f.urls[1]).toContain('search=q%20two');
  });

  it('fan-out respects the shared deadline: cut AFTER a page whose cards are ALL out-of-window -> budget-exhausted signal, exactly one fetch (multi-unit)', async () => {
    // The runner decides ok-vs-error on the POST-window hits (matrix row 7), so the cut signal must be decided
    // on them too: a truncated fan-out whose only cards fall outside the window is a truncation, never a silent
    // complete success (F-R2C1). 2 queries, the clock crosses the deadline inside the first fetch, and every
    // card of page 1 becomes "7/8 Days Ago" (2026-11-30/29, outside the 48h window) - pre-window candidates
    // exist, in-window hits do not.
    let t = 0;
    const body = fixture('builtin.html').split('Hours Ago').join('Days Ago'); // every card out of window
    const f = recordingFetch(() => { t = 2_000; return new Response(body); });
    const a = createBuiltinAdapter({ fetch: f });
    const r = await a.run(ctx({ queries: ['q one', 'q two'], nowMs: () => t, deadlineAt: 1_000 }));
    expect(r).toEqual({ outcome: 'budget-exhausted' }); // the signal, never a result with hits: []
    expect(f.urls).toHaveLength(1); // query 2 was cut before urlFor/fetch
  });

  it('fan-out respects the shared deadline: cut AFTER a page whose cards are ALL undated -> result with hits, not the signal (undated passes windowing)', async () => {
    // The mirror of the all-out-of-window arm: an unrecognised date text yields postedAt null (builtin.ts
    // builtinDateToIso/toCard, the same 'whenever' path the pass-through arm above pins), and null PASSES
    // windowByPostedAt (feed.ts:86) - so kept > 0 even with zero in-window DATES, and the cut signal
    // (query-page.ts:93, kept.length === 0) must NOT fire. A truncated fan-out of undated cards returns an
    // honest partial result carrying the cut error (query-page.ts:106), never the signal: dropping undated
    // cards would be data loss and the signal would discard a usable partial page. Mutating windowByPostedAt
    // to drop null-postedAt cards must turn this arm RED while the dated cut arms stay green.
    let t = 0;
    const body = fixture('builtin.html').split('Hours Ago').join('whenever'); // every card undated
    const f = recordingFetch(() => { t = 2_000; return new Response(body); });
    const a = createBuiltinAdapter({ fetch: f });
    const r = await a.run(ctx({ queries: ['q one', 'q two'], nowMs: () => t, deadlineAt: 1_000 }));
    expect(r).not.toEqual({ outcome: 'budget-exhausted' }); // undated cards pass windowing: kept > 0, so a result
    const res = r as AdapterResult;
    expect(f.urls).toHaveLength(1); // query 2 was cut before urlFor/fetch
    expect(res.hits).toHaveLength(5); // every card of the page survives windowing with postedAt null
    expect(res.hits.every((h) => h.postedAt === null)).toBe(true);
    expect(res.zeroCard).toBe(false); // a cut fan-out is never a validated zero
    expect(res.error).toBe('adapter budget exhausted'); // the cut error rides the partial result (query-page.ts:106)
  });

  it('a failing query page fails the whole adapter (safe side: the site returns to the AI prompt)', async () => {
    const f = recordingFetch((url) => (url.includes('search=bad') ? new Response('rate limited by upstream', { status: 429 }) : new Response(fixture('builtin.html'))));
    const a = createBuiltinAdapter({ fetch: f });
    await expect(runBuiltin(a, ctx({ queries: ['good', 'bad'] }))).rejects.toThrow('HTTP 429'); // status text only
    const st = fakeState();
    const res = await phase({ adapters: [a], state: st, fetch: f, ctx: ctx({ queries: ['good', 'bad'] }) });
    expect(res.entries[0]).toMatchObject({ outcome: 'error', error: 'HTTP 429', found: 0 });
  });

  it('multi-unit failure: one genuine-zero page + one broken page -> validated false (a zero needs EVERY page accounted)', async () => {
    const router = (url: string) => (url.includes('search=zero') ? new Response(fixture('builtin-zero.html')) : new Response('<html><body><div>layout changed</div></body></html>'));
    const a = createBuiltinAdapter({ fetch: recordingFetch(router) });
    const r = await runBuiltin(a, ctx({ queries: ['zero', 'broken'] }));
    expect(r.validated).toBe(false);
    expect(r.error).toBe('unexpected page shape');
    expect(r.zeroCard).toBeFalsy(); // not every page carried the marker
    const res = await phase({ adapters: [a], fetch: recordingFetch(router), ctx: ctx({ queries: ['zero', 'broken'] }) });
    expect(res.entries[0]).toMatchObject({ outcome: 'error' });
  });

  it('malformed card (href outside the pinned /job/ shape): skipped from hits but still counted in observed', async () => {
    const body = fixture('builtin.html').replace('href="/job/infrastructure-engineer-ii-mds/12932120"', 'href="/company/not-a-job"');
    const r = await runBuiltin(createBuiltinAdapter({ fetch: fetchReturning(body) }));
    expect(r.observed).toBe(5);
    expect(r.raw).toBe(4); // the malformed card yields no candidate
    expect(r.validated).toBe(true); // the page shape held; four well-formed cards parsed
    expect(r.hits.map((h) => h.title)).not.toContain('Infrastructure Engineer II - MDS');
    expect(r.hits).toHaveLength(4);
  });

  it('hostile names pass through the HTML pipeline: $ | [ ] * - survive; whitespace collapses (htmlToText)', async () => {
    const hostile = 'Senior $dev | [remote] *staff*\n-x';
    const body = fixture('builtin.html').split('Infrastructure Engineer II - MDS').join(hostile);
    const r = await runBuiltin(createBuiltinAdapter({ fetch: fetchReturning(body) }));
    expect(r.hits[1].title).toBe('Senior $dev | [remote] *staff* -x'); // the newline collapses: the HTML text pipeline, not JSON verbatim
  });

  it('filter overflow: a 31-day window is past every Built In filter -> the runner skips the adapter (window-overflow, no fetch)', async () => {
    const f = recordingFetch(fixture('builtin.html'));
    const a = createBuiltinAdapter({ fetch: f });
    expect(a.filterOptions).toEqual([86_400_000, 259_200_000, 604_800_000, 2_592_000_000]);
    expect(a.feed).toBeUndefined(); // query page: the stale guard never applies
    expect(a.lane).toBeUndefined();
    const windowStart = new Date(NOW.getTime() - 31 * 86_400_000);
    const res = await phase({ adapters: [a], windowStart, ctx: ctx({ windowStart }), fetch: f });
    expect(res.entries[0]).toMatchObject({ outcome: 'window-overflow', error: 'window past board filter max' });
    expect(f.urls).toEqual([]); // the adapter was never invoked
  });

  it('direct run past the filter max throws the same status text (the runner normally guards first)', async () => {
    const a = createBuiltinAdapter({ fetch: fetchReturning(fixture('builtin.html')) });
    await expect(runBuiltin(a, ctx({ windowStart: new Date(NOW.getTime() - 31 * 86_400_000) }))).rejects.toThrow('window past board filter max');
  });

  it('offline mode (deps.fetch null, what the module gate provides under fakeReader): an offline error, zero network', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    try {
      const a = createBuiltinAdapter({ fetch: null });
      await expect(runBuiltin(a)).rejects.toThrow('offline mode: fetch unavailable');
      const st = fakeState();
      const res = await phase({ adapters: [a], state: st, fetch: null });
      expect(res.entries[0]).toMatchObject({ outcome: 'error', error: 'offline mode: fetch unavailable' });
      expect(st.calls[0]).toMatchObject({ outcome: 'error' });
      expect(spy).not.toHaveBeenCalled(); // zero real network: the offline path never touches the global fetch
    } finally {
      spy.mockRestore();
    }
  });
});

// Board pages are untrusted and capped at 2 MB: a broken one must not block the event loop. Each arm floods one
// unclosed construct; linear code takes milliseconds, the quadratic regexes took seconds.
// Some old regexes only hurt near the 2 MB response cap (V8 scans fast), so those arms use NEAR_CAP; the cubic ones
// use less than 200k so that they fail in seconds, not minutes.
const NEAR_CAP = 1_900_000;
describe('builtin adapter on broken pages', () => {
  const WIDE = new Date('2026-11-30T00:00:00.000Z');
  const CARD = '<div data-id="job-card"><a href="/job/engineer/1" data-id="job-card-title">Engineer</a>';
  const flood = (unit: string, size = 200_000) => unit.repeat(Math.ceil(size / unit.length));
  const run = (html: string) => createBuiltinAdapter({ fetch: fetchReturning(html) }).run(ctx({ windowStart: WIDE })) as Promise<AdapterResult>;

  it.each([
    ['title anchor, open tag', `<div data-id="job-card">${flood('<a ')}`],
    ['title anchor, repeated data-id in one open tag', `<div data-id="job-card"><a ${flood('data-id="job-card-title" ', 600_000)}`],
    ['title anchor, many open tags with the data-id', `<div data-id="job-card">${flood('<a data-id="job-card-title" ')}`],
    ['title anchor, no closing </a>', `<div data-id="job-card">${flood('<a data-id="job-card-title">', NEAR_CAP)}`],
    ['company, open tag', CARD + flood('data-id="company-title" ', NEAR_CAP)],
    ['company, no span', CARD + flood('data-id="company-title">', NEAR_CAP)],
    ['company, no closing </span>', CARD + flood('data-id="company-title"><span>', 60_000)],
    ['date, no </i>', CARD + flood('fa-clock ', NEAR_CAP)],
    ['date, no closing </span>', CARD + flood('fa-clock</i>', 40_000)],
    ['location, icon only', CARD + flood('fa-location-dot ', 1_000_000)],
    ['location, open span', CARD + flood('fa-location-dot</i></div><div><span class="font-barlow text-gray-04" ', 150_000)],
    ['location, no closing </span>', CARD + flood('fa-location-dot</i></div><div><span class="font-barlow text-gray-04">', 150_000)],
    ['snippet, no closing </div>', CARD + flood('class="fs-sm fw-regular mb-md text-gray-04">', NEAR_CAP)],
  ])('stays fast: %s', async (_name, html) => {
    const start = performance.now();
    await run(html);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('keeps reading tags whose attributes hold "<" or that span lines, and ignores unclosed tags at the end', async () => {
    const r = await run(
      '<div data-id="job-card"><a\n  title="x<y"\n  href="/job/engineer/1"\n  data-id="job-card-title"\n  aria-label="C<D">Engineer</a>' +
      '<div data-id="company-title"\n title="a<b"><span>Acme</span></div>' +
      '<i class="fa-clock"></i><span>1 Day\nAgo</span>' +
      '<i class="fa-location-dot"></i></div>\n<div><span class="font-barlow text-gray-04 x"\n title="a<b">Berlin</span></div>' +
      '<div class="fs-sm fw-regular mb-md text-gray-04">Snippet</div><a data-id="job-card-title" <span',
    );
    expect(r.hits).toEqual([expect.objectContaining({
      url: 'https://builtin.com/job/engineer/1', title: 'Engineer', company: 'Acme', location: 'Berlin', snippet: 'Snippet', postedAt: '2026-12-06T00:00:00.000Z',
    })]);
  });

  it('reads nothing for a field whose marker is absent from the card', async () => {
    const r = await run(`${CARD}<p>x</i>1 Day Ago</span></i></div><div><span class="font-barlow text-gray-04">Berlin</span><span>Acme</span>`);
    expect(r.hits[0]).toMatchObject({ company: null, location: null, postedAt: null });
  });
});
