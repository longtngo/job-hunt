import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AdapterEntry, AdapterOutcome } from '@jh/shared';
import { describe, expect, it, vi } from 'vitest';
import { ADAPTER_BUDGET_MS, runAdapterPhase } from './runner';
import { createDiceAdapter, diceDateToIso } from './dice';
import type { AdapterCtx, AdapterHit, AdapterResult, AdapterRunCtx, AdapterStateStore, SearchAdapter } from './types';

// The 48h window convention from runner.spec. Arms that need EVERY card to survive windowing use the 7-day
// window - Dice's widest legal filter (SEVEN); a wider window is past the board's filter max and the runner
// skips the adapter (window-overflow), so the full date vocabulary is pinned on the pure mapping instead.
const WINDOW_START = new Date('2026-12-05T00:00:00.000Z');
const NOW = new Date('2026-12-07T00:00:00.000Z');
const WEEK_START = new Date('2026-11-30T00:00:00.000Z');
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

/** m23: `fetch` is a REQUIRED parameter. remoteok.spec's phase() falls back to globalThis.fetch when the
 * caller omits it (task-7 hazard); this helper must never reach the network on an omitted/null fetch. */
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
const runDice = (a: SearchAdapter, c: AdapterRunCtx = ctx()): Promise<AdapterResult> => a.run(c) as Promise<AdapterResult>;

describe('dice adapter', () => {
  it('parses the live fixture: cards mapped, relative dates windowed on the fixed clock, absolutized hrefs', async () => {
    const r = await runDice(createDiceAdapter({ fetch: fetchReturning(fixture('dice.html')) }));
    expect(r.validated).toBe(true);
    expect(r.error).toBeNull();
    expect(r.observed).toBe(4); // four card containers, counted pre-window
    expect(r.raw).toBe(4); // all four parse into candidates pre-window
    expect(r.staleNewest).toBeNull(); // query pages are never stale
    // Cards 0, 2, 3 are "4d ago" (2026-12-03, outside the 48h window); only card 1 ("Today") survives.
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0]).toEqual({
      url: 'https://www.dice.com/job-detail/f748bf30-6bd4-400c-b696-f39d3152e2c5', // relative /job-detail/ href absolutized
      title: 'Materials Coordinator - Los Angeles (Graneville)/M-F, Moonlight Shift, 9PM-6AM.',
      company: 'Yoh - A Day & Zimmerman Company', // &amp; entity-decoded once
      location: 'Los Angeles, California', // the "•" separator and whitespace collapse away
      workMode: null, // the brief pins title/company/location/snippet only
      salary: null,
      snippet: '', // standard cards carry no line-clamp snippet paragraph
      postedAt: '2026-12-07T00:00:00.000Z', // "Today" maps to now (the newest end of its bucket)
    });
  });

  it('entity titles decode once on the 7-day window (the &amp; card is windowed out at 48h)', async () => {
    const r = await runDice(createDiceAdapter({ fetch: fetchReturning(fixture('dice.html')) }), ctx({ windowStart: WEEK_START }));
    expect(r.hits.map((h) => h.title)).toEqual([
      'Vehicle Line Owner',
      'Materials Coordinator - Los Angeles (Graneville)/M-F, Moonlight Shift, 9PM-6AM.',
      'Materials Coordinator / Order & Emerging Markets Specialist Services - San Francisco', // &amp; -> & (single pass)
      'Supplier Quality Engineer (2:30PM-10:30PM)',
    ]);
  });

  it('variant (promoted) cards: company from the title-attribute paragraph, split location/date paragraphs, snippet kept', async () => {
    const r = await runDice(createDiceAdapter({ fetch: fetchReturning(fixture('dice-variant.html')) }));
    expect(r.observed).toBe(2);
    expect(r.hits).toHaveLength(2); // both "Today"
    expect(r.hits[0]).toEqual({
      url: 'https://www.dice.com/job-detail/c2ad9d56-2bda-43aa-bc39-e786c8475a45',
      title: 'Lead Industrial Engineer',
      company: 'Jabil Circuit Inc', // the variant card has no job-card-company-name testid; the <p title="..."> rule covers both layouts
      location: 'Memphis, Tennessee', // the variant splits location, "•" and date into separate paragraphs
      workMode: null,
      salary: null,
      snippet: expect.stringContaining('At Jabil (NYSE: JBL), we are proud to be a trusted partner'),
      postedAt: '2026-12-07T00:00:00.000Z',
    });
    // Numeric entities are decoded by decodeEntities (feed.ts): the card's &#x27; arrives as an apostrophe.
    expect(r.hits[0].snippet).toContain("world's");
  });

  it('windowing boundary: a card whose mapped date equals windowStart exactly is kept (>=)', async () => {
    // "4d ago" -> "2d ago" on the first card: 2026-12-05T00:00:00.000Z == windowStart.
    const body = fixture('dice.html').replace('4d ago', '2d ago');
    const r = await runDice(createDiceAdapter({ fetch: fetchReturning(body) }));
    expect(r.hits).toHaveLength(2); // the boundary card + the "Today" card
    expect(r.hits[0].postedAt).toBe('2026-12-05T00:00:00.000Z');
  });

  it('unrecognised date -> postedAt null, which passes through windowing (never dropped); location also null', async () => {
    const body = fixture('dice.html').replace('4d ago', 'whenever');
    const r = await runDice(createDiceAdapter({ fetch: fetchReturning(body) }));
    expect(r.hits).toHaveLength(2); // the undated card passes through + the "Today" card
    expect(r.hits[0].postedAt).toBeNull();
    expect(r.hits[0].location).toBeNull(); // no date token -> the location paragraph carries no usable text
  });

  it('DATE_TOKEN wiring: Yesterday maps in-window; 30+d ago is RECOGNISED (mapped old -> dropped, not passed through)', async () => {
    // The pure-mapping arm pins the tokens; this arm pins the regex that feeds them. A DATE_TOKEN branch
    // that missed a token would leave postedAt null -> pass-through -> the drop assertion below goes red.
    const y = await runDice(createDiceAdapter({ fetch: fetchReturning(fixture('dice.html').replace('4d ago', 'Yesterday')) }));
    expect(y.hits[0].postedAt).toBe('2026-12-06T00:00:00.000Z'); // card 0 inside the 48h window
    expect(y.hits).toHaveLength(2); // card 0 + the "Today" card
    const old = await runDice(createDiceAdapter({ fetch: fetchReturning(fixture('dice.html').replace('4d ago', '30+d ago')) }));
    expect(old.hits.map((h) => h.title)).not.toContain('Vehicle Line Owner'); // recognised -> 30d old -> dropped
    expect(old.hits).toHaveLength(1); // an UNRECOGNISED token would pass through here (the miss direction)
  });

  it('date vocabulary maps to the newest end of each bucket (pure mapping; the old buckets are past any legal window)', () => {
    const t = NOW.getTime();
    const cases: [string, string | null][] = [
      ['Today', '2026-12-07T00:00:00.000Z'],
      ['Yesterday', '2026-12-06T00:00:00.000Z'],
      ['1d ago', '2026-12-06T00:00:00.000Z'],
      ['4d ago', '2026-12-03T00:00:00.000Z'],
      ['30+d ago', '2026-11-07T00:00:00.000Z'],
      ['60+d ago', '2026-10-08T00:00:00.000Z'],
      ['90+d ago', '2026-09-08T00:00:00.000Z'],
      ['whenever', null], // positive classification: unrecognised -> null -> passes windowing
    ];
    for (const [token, iso] of cases) {
      expect(diceDateToIso(token, t), token).toBe(iso);
    }
  });

  it('overflow date tokens fall to null, never a throw: an unbounded \\d+ day token overflows the Date range', () => {
    const t = NOW.getTime();
    // Untrusted board text: a \\d+ token of unbounded length overflows Number*DAY_MS past the Date range,
    // and `.toISOString()` on an Invalid Date throws RangeError - which would fail the WHOLE board. The
    // contract is "an unrecognised/overflow token yields null, which passes windowing - never a guessed date".
    expect(diceDateToIso('99999999999999999999d ago', t)).toBeNull(); // 20 digits * DAY_MS is out of Date range
    expect(diceDateToIso('9'.repeat(400) + 'd ago', t)).toBeNull(); // 400 digits -> Infinity age -> Invalid Date
  });

  it('real-zero arm: the pinned "No results found" marker -> validated zero with positive evidence; the runner yields ok', async () => {
    const a = createDiceAdapter({ fetch: fetchReturning(fixture('dice-zero.html')) });
    const r = await runDice(a);
    expect(r).toMatchObject({ validated: true, observed: 0, raw: 0, zeroCard: true, error: null, hits: [] });
    const st = fakeState();
    const res = await phase({ adapters: [a], state: st, fetch: fetchReturning(fixture('dice-zero.html')) });
    expect(res.entries[0]).toMatchObject({ domain: 'dice.com', outcome: 'ok', observed: 0, raw: 0, found: 0, error: null });
    expect(st.calls[0]).toMatchObject({ outcome: 'ok', error: null }); // ok resets the failure counter
  });

  it('broken-page arm: card containers stripped, no zero marker -> validated false, shape-only error; the runner records error', async () => {
    const broken = fixture('dice.html').split('data-testid="job-card"').join('data-testid="job-card-x"');
    const a = createDiceAdapter({ fetch: fetchReturning(broken) });
    const r = await runDice(a);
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
    const a = createDiceAdapter({ fetch: fetchReturning(fixture('authwall.html')) });
    const r = await runDice(a);
    // Positive classification: no card container AND no zero marker -> the safe side, whatever the markup says.
    expect(r.validated).toBe(false);
    expect(r.error).toBe('unexpected page shape');
    const res = await phase({ adapters: [a], fetch: fetchReturning(fixture('authwall.html')) });
    expect(res.entries[0]).toMatchObject({ outcome: 'error' });
    expect(res.hits).toEqual([]);
  });

  it('URL construction: encoded query + the live server-side filters; the span picks ONE/THREE/SEVEN', async () => {
    const f = recordingFetch(fixture('dice.html'));
    await runDice(createDiceAdapter({ fetch: f }));
    expect(f.urls).toEqual(['https://www.dice.com/jobs?q=engineer&filters.workplaceTypes=Remote&filters.postedDate=THREE']); // 48h span -> THREE days
    const one = recordingFetch(fixture('dice.html'));
    await runDice(createDiceAdapter({ fetch: one }), ctx({ windowStart: new Date(NOW.getTime() - 86_400_000) }));
    expect(one.urls[0]).toContain('filters.postedDate=ONE');
    const seven = recordingFetch(fixture('dice.html'));
    await runDice(createDiceAdapter({ fetch: seven }), ctx({ windowStart: new Date(NOW.getTime() - 604_800_000) }));
    expect(seven.urls[0]).toContain('filters.postedDate=SEVEN');
    // Hostile query characters are percent-encoded, never interpolated raw.
    const hostile = recordingFetch(fixture('dice.html'));
    await runDice(createDiceAdapter({ fetch: hostile }), ctx({ queries: ['a b&c=d'] }));
    expect(hostile.urls[0]).toBe('https://www.dice.com/jobs?q=a%20b%26c%3Dd&filters.workplaceTypes=Remote&filters.postedDate=THREE');
  });

  it('query fan-out: EVERY effective query, first results page only', async () => {
    const f = recordingFetch(fixture('dice.html'));
    await runDice(createDiceAdapter({ fetch: f }), ctx({ queries: ['q one', 'q two'] }));
    expect(f.urls).toHaveLength(2); // one fetch per query, no pagination
    expect(f.urls[0]).toContain('q=q%20one');
    expect(f.urls[1]).toContain('q=q%20two');
  });

  it('fan-out respects the shared deadline: cut BEFORE any query -> budget-exhausted signal, zero fetches (no network)', async () => {
    // The deadline is already past on arrival: the fan-out must cut before urlFor/fetch, not run K sequential
    // capped requests. Zero pages fetched -> no aggregation -> the budget-exhausted signal (runner maps it).
    const f = recordingFetch(fixture('dice.html'));
    const a = createDiceAdapter({ fetch: f });
    const r = await a.run(ctx({ queries: ['q one', 'q two'], nowMs: () => 5_000, deadlineAt: 1_000 }));
    expect(r).toEqual({ outcome: 'budget-exhausted' });
    expect(f.urls).toEqual([]); // the cut precedes urlFor/fetch: the network is never touched
  });

  it('fan-out respects the shared deadline: the cut is INCLUSIVE - nowMs() === deadlineAt cuts before any query', async () => {
    // Boundary pin: the budget end is INCLUSIVE (design: `>=` at the loop top). The clock EQUALS the deadline
    // and never advances, so the very first check hits the boundary exactly. Mutating `>=` to `>` must turn
    // this arm RED: query 1 would be fetched and the signal would not be returned.
    const f = recordingFetch(fixture('dice.html'));
    const a = createDiceAdapter({ fetch: f });
    const r = await a.run(ctx({ queries: ['q one', 'q two'], nowMs: () => 1_000, deadlineAt: 1_000 }));
    expect(r).toEqual({ outcome: 'budget-exhausted' }); // the signal, never a result
    expect(f.urls).toEqual([]); // the cut precedes urlFor/fetch, same as the cut-before arm
  });

  it('fan-out respects the shared deadline: cut AFTER the first query keeps its hits, zeroCard false, exactly one fetch (multi-unit)', async () => {
    // Multi-unit failure arm: 2 queries, the clock crosses the deadline only inside the first fetch. Query 2 must
    // never be fetched; query 1's in-window card must survive; a partial fan-out is never a validated zero.
    let t = 0;
    const f = recordingFetch(() => { t = 2_000; return new Response(fixture('dice.html')); }); // query 1's fetch advances the clock past the deadline
    const a = createDiceAdapter({ fetch: f });
    const r = await a.run(ctx({ queries: ['q one', 'q two'], nowMs: () => t, deadlineAt: 1_000 }));
    expect(r).not.toEqual({ outcome: 'budget-exhausted' }); // a cut WITH hits is a partial result, not the signal
    const res = r as AdapterResult;
    expect(f.urls).toHaveLength(1); // query 2 was cut before urlFor/fetch
    expect(res.hits.length).toBeGreaterThan(0); // query 1's "Today" card is inside the 48h window
    expect(res.zeroCard).toBe(false); // a partial fan-out is never a validated zero
    expect(res.error).toBe('adapter budget exhausted');
  });

  it('fan-out respects the shared deadline: cut AFTER a page whose cards are ALL out-of-window -> budget-exhausted signal, exactly one fetch (multi-unit)', async () => {
    // The runner decides ok-vs-error on the POST-window hits (matrix row 7), so the cut signal must be decided
    // on them too: a truncated fan-out whose only cards fall outside the window is a truncation, never a silent
    // complete success (F-R2C1). 2 queries, the clock crosses the deadline inside the first fetch, and every
    // card of page 1 is "4d ago" (2026-12-03, outside the 48h window) - pre-window candidates exist, in-window
    // hits do not.
    let t = 0;
    const body = fixture('dice.html').split('Today').join('4d ago'); // every card out of window
    const f = recordingFetch(() => { t = 2_000; return new Response(body); });
    const a = createDiceAdapter({ fetch: f });
    const r = await a.run(ctx({ queries: ['q one', 'q two'], nowMs: () => t, deadlineAt: 1_000 }));
    expect(r).toEqual({ outcome: 'budget-exhausted' }); // the signal, never a result with hits: []
    expect(f.urls).toHaveLength(1); // query 2 was cut before urlFor/fetch
  });

  it('fan-out respects the shared deadline: cut AFTER a page whose cards are ALL undated -> result with hits, not the signal (undated passes windowing)', async () => {
    // The mirror of the all-out-of-window arm: an unrecognised date token yields postedAt null (dice.ts
    // locationAndDate/diceDateToIso, the same 'whenever' path the pass-through arm above pins), and null
    // PASSES windowByPostedAt (feed.ts:86) - so kept > 0 even with zero in-window DATES, and the cut signal
    // (query-page.ts:93, kept.length === 0) must NOT fire. A truncated fan-out of undated cards returns an
    // honest partial result carrying the cut error (query-page.ts:106), never the signal: dropping undated
    // cards would be data loss and the signal would discard a usable partial page. Mutating windowByPostedAt
    // to drop null-postedAt cards must turn this arm RED while the dated cut arms stay green.
    let t = 0;
    const body = fixture('dice.html').split('Today').join('whenever').split('4d ago').join('whenever'); // every card undated
    const f = recordingFetch(() => { t = 2_000; return new Response(body); });
    const a = createDiceAdapter({ fetch: f });
    const r = await a.run(ctx({ queries: ['q one', 'q two'], nowMs: () => t, deadlineAt: 1_000 }));
    expect(r).not.toEqual({ outcome: 'budget-exhausted' }); // undated cards pass windowing: kept > 0, so a result
    const res = r as AdapterResult;
    expect(f.urls).toHaveLength(1); // query 2 was cut before urlFor/fetch
    expect(res.hits).toHaveLength(4); // every card of the page survives windowing with postedAt null
    expect(res.hits.every((h) => h.postedAt === null)).toBe(true);
    expect(res.zeroCard).toBe(false); // a cut fan-out is never a validated zero
    expect(res.error).toBe('adapter budget exhausted'); // the cut error rides the partial result (query-page.ts:106)
  });

  it('a failing query page fails the whole adapter (safe side: the site returns to the AI prompt)', async () => {
    const f = recordingFetch((url) => (url.includes('q=bad') ? new Response('rate limited by upstream', { status: 429 }) : new Response(fixture('dice.html'))));
    const a = createDiceAdapter({ fetch: f });
    await expect(runDice(a, ctx({ queries: ['good', 'bad'] }))).rejects.toThrow('HTTP 429'); // status text only
    const st = fakeState();
    const res = await phase({ adapters: [a], state: st, fetch: f, ctx: ctx({ queries: ['good', 'bad'] }) });
    expect(res.entries[0]).toMatchObject({ outcome: 'error', error: 'HTTP 429', found: 0 });
  });

  it('multi-unit failure: one genuine-zero page + one broken page -> validated false (a zero needs EVERY page accounted)', async () => {
    // m27: ONE router shared by the direct run and the phase call - the two arms answer the same pages, so a
    // routing change cannot make them disagree silently (the sibling arm below already pins this shape).
    const router = (url: string) => (url.includes('q=zero') ? new Response(fixture('dice-zero.html')) : new Response('<html><body><div>layout changed</div></body></html>'));
    const a = createDiceAdapter({ fetch: recordingFetch(router) });
    const r = await runDice(a, ctx({ queries: ['zero', 'broken'] }));
    expect(r.validated).toBe(false);
    expect(r.error).toBe('unexpected page shape');
    expect(r.zeroCard).toBeFalsy(); // not every page carried the marker
    const res = await phase({ adapters: [a], fetch: recordingFetch(router), ctx: ctx({ queries: ['zero', 'broken'] }) });
    expect(res.entries[0]).toMatchObject({ outcome: 'error' });
  });

  it('partial-page pin: hits from a valid page reach the pipeline even when a sibling page is broken (runner matrix row 6 precedes validation)', async () => {
    // The runner decides ok on hits.length > 0 BEFORE looking at validated; the result stays honest (validated
    // false) so the state store still records whatever a future matrix puts first. Pinned deliberately.
    const router = (url: string) => (url.includes('q=bad') ? new Response('<html><body>layout</body></html>') : new Response(fixture('dice.html')));
    const a = createDiceAdapter({ fetch: recordingFetch(router) });
    const res = await phase({ adapters: [a], fetch: recordingFetch(router), ctx: ctx({ queries: ['good', 'bad'] }) });
    expect(res.entries[0]).toMatchObject({ outcome: 'ok', found: 1 });
    expect(res.hits).toHaveLength(1);
  });

  it('malformed card (href outside the pinned /job-detail/ shape): skipped from hits but still counted in observed', async () => {
    const body = fixture('dice.html').split('/job-detail/f748bf30-6bd4-400c-b696-f39d3152e2c5').join('/company/not-a-job');
    const r = await runDice(createDiceAdapter({ fetch: fetchReturning(body) }), ctx({ windowStart: WEEK_START }));
    expect(r.observed).toBe(4);
    expect(r.raw).toBe(3); // the malformed card yields no candidate
    expect(r.validated).toBe(true); // the page shape held; three well-formed cards parsed
    expect(r.hits.map((h) => h.title)).toEqual(['Vehicle Line Owner', 'Materials Coordinator / Order & Emerging Markets Specialist Services - San Francisco', 'Supplier Quality Engineer (2:30PM-10:30PM)']);
  });

  it('hostile names pass through the HTML pipeline: $ | [ ] * - survive; whitespace collapses (htmlToText)', async () => {
    const hostile = 'Senior $dev | [remote] *staff*\n-x';
    const body = fixture('dice.html').split('Materials Coordinator - Los Angeles (Graneville)/M-F, Moonlight Shift, 9PM-6AM.').join(hostile);
    const r = await runDice(createDiceAdapter({ fetch: fetchReturning(body) }), ctx({ windowStart: WEEK_START }));
    expect(r.hits[1].title).toBe('Senior $dev | [remote] *staff* -x'); // the newline collapses: the HTML text pipeline, not JSON verbatim
  });

  it('filter overflow: an 8-day window is past every Dice filter -> the runner skips the adapter (window-overflow, no fetch)', async () => {
    const f = recordingFetch(fixture('dice.html'));
    const a = createDiceAdapter({ fetch: f });
    expect(a.filterOptions).toEqual([86_400_000, 259_200_000, 604_800_000]);
    expect(a.feed).toBeUndefined(); // query page: the stale guard never applies
    expect(a.lane).toBeUndefined();
    const windowStart = new Date(NOW.getTime() - 8 * 86_400_000);
    const res = await phase({ adapters: [a], windowStart, ctx: ctx({ windowStart }), fetch: f });
    expect(res.entries[0]).toMatchObject({ outcome: 'window-overflow', error: 'window past board filter max' });
    expect(f.urls).toEqual([]); // the adapter was never invoked
  });

  it('direct run past the filter max throws the same status text (the runner normally guards first)', async () => {
    const a = createDiceAdapter({ fetch: fetchReturning(fixture('dice.html')) });
    await expect(runDice(a, ctx({ windowStart: new Date(NOW.getTime() - 8 * 86_400_000) }))).rejects.toThrow('window past board filter max');
  });

  it('offline mode (deps.fetch null, what the module gate provides under fakeReader): an offline error, zero network', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    try {
      const a = createDiceAdapter({ fetch: null });
      await expect(runDice(a)).rejects.toThrow('offline mode: fetch unavailable');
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
describe('dice adapter on broken pages', () => {
  const LINK = 'data-testid="job-search-job-detail-link"';
  const CARD = `<div data-testid="job-card"><a ${LINK} href="/job-detail/a">Engineer</a>`;
  const flood = (unit: string, size = 200_000) => unit.repeat(Math.ceil(size / unit.length));
  const run = (html: string) => runDice(createDiceAdapter({ fetch: fetchReturning(html) }), ctx({ windowStart: WEEK_START }));

  it.each([
    ['title link, no href', `<div data-testid="job-card">${flood(`${LINK} `, NEAR_CAP)}`],
    ['title link, repeated href in one open tag', `<div data-testid="job-card">${LINK} ${flood('href="x" ')}`],
    ['title link, no closing </a>', `<div data-testid="job-card">${flood(`${LINK} href="x">`, NEAR_CAP)}`],
    ['title link, many open tags with an href', `<div data-testid="job-card">${flood(`${LINK} href="x" `, NEAR_CAP)}`],
    ['company paragraph', CARD + flood('<p ')],
    // the old regex was cubic here: 20k already took seconds, 200k never finished
    ['meta paragraph, open tag', CARD + flood('<p text-foreground-light ', 20_000)],
    ['meta paragraph, many open tags', CARD + flood('<p text-foreground-light ')],
    ['meta paragraph, repeated class in one open tag', `${CARD}<p ${flood('text-foreground-light ')}`],
    ['meta paragraph, no closing </p>', CARD + flood('<p text-foreground-light>', NEAR_CAP)],
    ['snippet, open tag', CARD + flood('<p class="line-clamp-2 h-10" ')],
    ['snippet, no closing </p>', CARD + flood('<p class="line-clamp-2 h-10">', NEAR_CAP)],
    ['unclosed comments in a meta paragraph', `${CARD}<p text-foreground-light>${flood('<!--', 600_000)} Today</p>`],
  ])('stays fast: %s', async (_name, html) => {
    const start = performance.now();
    await run(html);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('keeps reading tags whose attributes hold "<" or that span lines, and ignores unclosed tags at the end', async () => {
    const r = await run(
      `<div data-testid="job-card"><a ${LINK}\n  aria-label="C<D"\n  href="/job-detail/a"\n  title="x<y">Engineer</a>` +
      '<p data-x="a<b"\n title="Acme <Labs">Acme</p>' +
      '<p data-x="a<b"\n class="text-foreground-light" data-y="c<d">Remote<!-- --> • <!--\nx -->Today</p>' +
      '<p class="line-clamp-2 h-10 x"\n data-x="a<b">Snippet</p><p text-foreground-light <p class="line-clamp-2 h-10">',
    );
    expect(r.hits).toEqual([expect.objectContaining({
      url: 'https://www.dice.com/job-detail/a', title: 'Engineer', company: 'Acme <Labs', location: 'Remote', snippet: 'Snippet', postedAt: NOW.toISOString(),
    })]);
  });

  it('leaves an unclosed comment in place rather than cutting the rest of the paragraph', async () => {
    const r = await run(`${CARD}<p text-foreground-light>Austin <!--> • Today</p>`);
    expect(r.hits[0]).toMatchObject({ location: 'Austin <!-->', postedAt: NOW.toISOString() });
  });

  it("takes the title link tag's last href", async () => {
    const r = await run(`<div data-testid="job-card"><a ${LINK} data-href="/job-detail/first" href="/job-detail/last">Engineer</a>`);
    expect(r.hits.map((h) => h.url)).toEqual(['https://www.dice.com/job-detail/last']);
  });
});
