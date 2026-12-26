import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AdapterEntry, AdapterOutcome } from '@jh/shared';
import { describe, expect, it, vi } from 'vitest';
import { ADAPTER_BUDGET_MS, runAdapterPhase } from './runner';
import { createRemoteokAdapter } from './remoteok';
import { createWwrAdapter } from './wwr';
import type { AdapterCtx, AdapterHit, AdapterResult, AdapterRunCtx, AdapterStateStore, SearchAdapter } from './types';

// The fixture's newest pubDate is 2026-11-18 (the feed is frozen since then - Task 0 verdict); the window straddles it.
const WINDOW_START = new Date('2026-11-15T00:00:00.000Z');
const NOW = new Date('2026-11-19T00:00:00.000Z');
const T0 = 1_000;

function ctx(over: Partial<AdapterRunCtx> = {}): AdapterRunCtx {
  return { queries: ['engineer'], titles: 'engineer', locations: ['US'], windowStart: WINDOW_START, now: NOW, searchId: 1, state: fakeState(), deadlineAt: Number.MAX_SAFE_INTEGER, nowMs: () => 0, ...over };
}

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');

function fetchReturning(body: string, init?: ResponseInit): typeof fetch {
  return (async () => new Response(body, init)) as unknown as typeof fetch;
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

function phase(args: {
  adapters: SearchAdapter[]; windowStart?: Date; ctx?: AdapterCtx; state?: AdapterStateStore; fetch?: typeof fetch | null;
}): Promise<{ entries: AdapterEntry[]; hits: AdapterHit[] }> {
  const windowStart = args.windowStart ?? WINDOW_START;
  return runAdapterPhase({
    searchId: 1,
    windowStart,
    sites: args.adapters.map((a) => a.domain),
    ctx: args.ctx ?? ctx({ windowStart }),
    adapters: args.adapters,
    state: args.state ?? fakeState(),
    // m23: only an ABSENT fetch key falls back to the real global fetch - an explicit `fetch: null` (offline)
    // must stay null, or the arm below would silently hit the network instead of the offline path.
    deps: { fetch: 'fetch' in args ? (args.fetch ?? null) : globalThis.fetch, lane: null, now: () => T0, deadlineAt: T0 + ADAPTER_BUDGET_MS },
    onEntry: () => undefined,
  });
}

// Inline RSS builder for the edge arms: same document shape the live fixture has, minus the fluff.
const rss = (items: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>WWR</title>${items}</channel></rss>`;
const item = (fields: Record<string, string | undefined>) =>
  `<item>${Object.entries(fields).map(([k, v]) => (v !== undefined ? `<${k}>${v}</${k}>` : '')).join('')}</item>`;
const FRESH = 'Wed, 18 Nov 2026 00:12:31 +0000'; // the live fixture's newest pubDate, inside every arm's window

// The feed adapters never report no-session (no lane); narrow the contract's union for the assert arms.
const runFeed = (a: SearchAdapter, c: AdapterRunCtx = ctx()): Promise<AdapterResult> => a.run(c) as Promise<AdapterResult>;

describe('wwr adapter', () => {
  it('parses the live fixture: items mapped, windowed on the fixed clock, staleNewest = newest pubDate', async () => {
    const r = await runFeed(createWwrAdapter({ fetch: fetchReturning(fixture('wwr.rss')) }));
    expect(r.validated).toBe(true);
    expect(r.error).toBeNull();
    expect(r.observed).toBe(4);
    expect(r.raw).toBe(4);
    expect(r.hits).toHaveLength(3); // Nov 18 + Nov 17 + Nov 15 inside the window; Life360 (Nov 14) outside
    expect(r.staleNewest).toEqual(new Date('2026-11-18T00:12:31.000Z'));
    expect(r.hits[0]).toEqual({
      // the link text is entity-escaped in the feed (&amp;); the parsed url carries the decoded separators
      url: 'https://weworkremotely.com/remote-jobs/elvoro-ai-creative-engineer-social-media?utm_source=rss&utm_medium=feed&utm_campaign=remote-back-end-programming-jobs',
      title: 'Elvoro: AI Creative Engineer (Social Media)',
      company: null,
      location: null,
      workMode: null,
      salary: null,
      snippet: expect.stringContaining('Headquarters: Elvoro'),
      postedAt: '2026-11-18T00:12:31.000Z',
    });
    expect(r.hits[0].snippet).not.toContain('<');
    expect(r.hits.map((h) => h.postedAt)).toEqual(['2026-11-18T00:12:31.000Z', '2026-11-17T18:01:44.000Z', '2026-11-15T17:00:43.000Z']);
  });

  it("strips only the exact leading 'Category:' prefix; hostile names pass through untouched", async () => {
    const body = rss([
      item({ title: 'Category: Senior Developer', link: 'https://w.example.com/1', pubDate: FRESH }),
      item({ title: 'Category:  Extra   spaces', link: 'https://w.example.com/2', pubDate: FRESH }),
      item({ title: 'Categorying: x', link: 'https://w.example.com/3', pubDate: FRESH }),
      item({ title: 'category: lowercase', link: 'https://w.example.com/4', pubDate: FRESH }),
      item({ title: 'Category:', link: 'https://w.example.com/5', pubDate: FRESH }), // nothing left after the strip -> unusable
      item({ title: 'Senior $dev | [x] *y*\n-Category: z', link: 'https://w.example.com/$|[]*', pubDate: FRESH, description: '<p>A &amp; B</p>' }),
    ].join(''));
    const r = await runFeed(createWwrAdapter({ fetch: fetchReturning(body) }));
    expect(r.hits.map((h) => h.title)).toEqual([
      'Senior Developer', 'Extra   spaces', 'Categorying: x', 'category: lowercase', 'Senior $dev | [x] *y*\n-Category: z',
    ]);
    expect(r.observed).toBe(6); // the empty-after-strip item counts as observed but yields no hit
    expect(r.hits.find((h) => h.title.startsWith('Senior $'))?.url).toBe('https://w.example.com/$|[]*');
    expect(r.hits.find((h) => h.title.startsWith('Senior $'))?.snippet).toBe('A & B');
  });

  it('windowing boundary: an item whose pubDate equals windowStart exactly is kept (>=)', async () => {
    const body = rss(item({ title: 'Edge', link: 'https://w.example.com/e', pubDate: 'Sun, 15 Nov 2026 00:00:00 +0000' }));
    const r = await runFeed(createWwrAdapter({ fetch: fetchReturning(body) }));
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0].postedAt).toBe('2026-11-15T00:00:00.000Z');
  });

  it('postedAt null passes through: a missing, empty or unparseable pubDate never drops the item', async () => {
    const body = rss([
      item({ title: 'No date', link: 'https://w.example.com/1' }),
      item({ title: 'Empty date', link: 'https://w.example.com/2', pubDate: '' }),
      item({ title: 'Garbage date', link: 'https://w.example.com/3', pubDate: 'not a date' }),
    ].join(''));
    const r = await runFeed(createWwrAdapter({ fetch: fetchReturning(body) }));
    expect(r.hits).toHaveLength(3);
    expect(r.hits.map((h) => h.postedAt)).toEqual([null, null, null]);
    expect(r.observed).toBe(3);
    expect(r.staleNewest).toBeNull(); // nothing parseable to judge staleness with
  });

  it('stale arm: newest pubDate exactly 18 days before windowStart -> the runner yields stale with the decided error text', async () => {
    const st = fakeState();
    const windowStart = new Date('2026-12-06T00:12:31.000Z'); // newest pubDate + exactly 18 days
    const res = await phase({
      adapters: [createWwrAdapter({ fetch: fetchReturning(fixture('wwr.rss')) })],
      windowStart,
      ctx: ctx({ windowStart }),
      state: st,
    });
    // the stale entry reports zero counts: the runner's stale row never carries the result through (runner.ts entry('stale', ...) omits r)
    expect(res.entries[0]).toMatchObject({ domain: 'weworkremotely.com', outcome: 'stale', observed: 0, raw: 0, found: 0 });
    expect(res.entries[0].error).toBe('stale feed: newest 2026-11-18T00:12:31.000Z, window 2026-12-06T00:12:31.000Z');
    expect(res.hits).toEqual([]);
    expect(st.calls[0]).toMatchObject({ outcome: 'stale', error: 'stale feed: newest 2026-11-18T00:12:31.000Z, window 2026-12-06T00:12:31.000Z' });
  });

  it('live-zero arm: feed fresh but no usable item within the window -> ok zero-success, not stale, not error', async () => {
    // The only shape that reaches it: staleNewest spans ALL items while hits need a usable shape, so a fresh
    // item without <link> keeps the feed non-stale and contributes no hit; the complete item is older than the window.
    const body = rss([
      item({ title: 'Fresh, linkless', pubDate: FRESH, description: '<p>d</p>' }),
      item({ title: 'Old but complete', link: 'https://w.example.com/old', pubDate: 'Sat, 14 Nov 2026 17:00:42 +0000' }),
    ].join(''));
    const a = createWwrAdapter({ fetch: fetchReturning(body) });
    const r = await runFeed(a);
    expect(r.validated).toBe(true);
    expect(r.hits).toEqual([]);
    expect(r.observed).toBe(2);
    expect(r.staleNewest).toEqual(new Date('2026-11-18T00:12:31.000Z'));
    const res = await phase({ adapters: [a] });
    expect(res.entries[0]).toMatchObject({ domain: 'weworkremotely.com', outcome: 'ok', observed: 2, raw: 2, found: 0 });
    expect(res.entries[0].error).toBeNull();
    expect(res.hits).toEqual([]);
  });

  it('broken XML -> validated false with a shape-only error that never quotes the body; the runner yields error', async () => {
    for (const payload of ['<!DOCTYPE html><html><body>access denied</body></html>', 'not xml at all', '']) {
      const r = await runFeed(createWwrAdapter({ fetch: fetchReturning(payload) }));
      expect(r.validated).toBe(false);
      expect(r.hits).toEqual([]);
      expect(r.observed).toBe(0);
      expect(r.error).toBe('unexpected feed shape');
      expect(r.error).not.toContain('<');
    }
    const res = await phase({ adapters: [createWwrAdapter({ fetch: fetchReturning('<!DOCTYPE html><html>denied</html>') })] });
    expect(res.entries[0]).toMatchObject({ outcome: 'error', error: 'unexpected feed shape' });
  });

  it('a well-formed feed with zero items is a validated zero -> the runner yields error, not ok', async () => {
    const body = '<?xml version="1.0"?><rss version="2.0"><channel><title>WWR</title></channel></rss>';
    const r = await runFeed(createWwrAdapter({ fetch: fetchReturning(body) }));
    expect(r.validated).toBe(true); // the document IS a feed; it genuinely has no items
    expect(r.observed).toBe(0);
    expect(r.staleNewest).toBeNull();
    const res = await phase({ adapters: [createWwrAdapter({ fetch: fetchReturning(body) })] });
    expect(res.entries[0]).toMatchObject({ outcome: 'error', error: 'zero results without validation evidence' });
  });

  it('body cap: a read beyond 2 MB aborts with status-only text', async () => {
    const base = fixture('wwr.rss');
    const over = base + 'x'.repeat(2_000_001 - Buffer.byteLength(base));
    const err = await createWwrAdapter({ fetch: fetchReturning(over) }).run(ctx()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('response body exceeds cap');
  });

  // m22: the under-cap side of the same cap - it rejects > cap, not >= cap, so exactly 2 MB still parses.
  // The padding is trailing whitespace, outside every <item> block: the same three windowed items as the
  // unpadded fixture arm (RemoteOK's cap arm pins this boundary for the JSON side).
  it('body cap boundary: exactly 2 MB still parses into the same hits', async () => {
    const base = fixture('wwr.rss');
    const atCap = base + ' '.repeat(2_000_000 - Buffer.byteLength(base));
    const r = await runFeed(createWwrAdapter({ fetch: fetchReturning(atCap) }));
    expect(r.validated).toBe(true);
    expect(r.hits).toHaveLength(3);
    expect(r.hits.map((h) => h.postedAt)).toEqual(['2026-11-18T00:12:31.000Z', '2026-11-17T18:01:44.000Z', '2026-11-15T17:00:43.000Z']);
  });

  it('multi-unit failure isolation: one adapter failing on HTTP 500 never loses the other adapter entry or hits', async () => {
    const st = fakeState();
    const res = await phase({
      adapters: [
        createRemoteokAdapter({ fetch: fetchReturning('upstream exploded', { status: 500 }) }),
        createWwrAdapter({ fetch: fetchReturning(fixture('wwr.rss')) }),
      ],
      state: st,
    });
    // ADAPTER_ORDER puts remoteok.com before weworkremotely.com regardless of the given order
    expect(res.entries.map((e) => [e.domain, e.outcome])).toEqual([['remoteok.com', 'error'], ['weworkremotely.com', 'ok']]);
    expect(res.entries[0].error).toBe('HTTP 500');
    expect(res.entries[1]).toMatchObject({ outcome: 'ok', found: 3 });
    expect(res.hits).toHaveLength(3); // only the ok adapter's hits survive
    expect(res.hits.every((h) => h.url.startsWith('https://weworkremotely.com/'))).toBe(true);
    expect(st.calls.map((c) => [c.domain, c.outcome])).toEqual([['remoteok.com', 'error'], ['weworkremotely.com', 'ok']]);
  });

  it('offline mode (deps.fetch null, what the module gate provides under fakeReader): an offline error, zero network, the runner records the error entry', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    try {
      const a = createWwrAdapter({ fetch: null });
      // the throw is a classified Error with stable text, not a TypeError from calling a null fetch
      await expect(runFeed(a)).rejects.toThrow('offline mode: fetch unavailable');
      const st = fakeState();
      const res = await phase({ adapters: [a], state: st, fetch: null });
      expect(res.entries[0]).toMatchObject({ domain: 'weworkremotely.com', outcome: 'error', observed: 0, raw: 0, found: 0, error: 'offline mode: fetch unavailable' });
      expect(res.hits).toEqual([]);
      expect(st.calls[0]).toMatchObject({ outcome: 'error', error: 'offline mode: fetch unavailable' });
      expect(spy).not.toHaveBeenCalled(); // zero real network: the offline path never touches the global fetch
    } finally {
      spy.mockRestore();
    }
  });
});

// The feed is untrusted and capped at 2 MB: a broken one must not block the event loop.
// Some old regexes only hurt near the 2 MB response cap (V8 scans fast), so those arms use NEAR_CAP; the cubic ones
// use less than 200k so that they fail in seconds, not minutes.
const NEAR_CAP = 1_900_000;
describe('wwr adapter on a broken feed', () => {
  const flood = (unit: string, size = 200_000) => unit.repeat(Math.ceil(size / unit.length));
  const run = (xml: string) => createWwrAdapter({ fetch: fetchReturning(`<rss version="2.0">${xml}`) }).run(ctx()) as Promise<AdapterResult>;

  it.each([
    ['item, open tag', flood('<item ')],
    ['item, no closing </item>', flood('<item>', 600_000)],
    ['title, no closing tag', `<item>${flood('<title>', 600_000)}</item>`],
    ['link, no closing tag', `<item>${flood('<link>', 600_000)}</item>`],
    ['pubDate, no closing tag', `<item>${flood('<pubDate>', NEAR_CAP)}</item>`],
    ['description, no closing tag', `<item>${flood('<description>', NEAR_CAP)}</item>`],
  ])('stays fast: %s', async (_name, xml) => {
    const start = performance.now();
    await run(xml);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('keeps reading items whose attributes hold "<" or that span lines, and ignores an unclosed item at the end', async () => {
    const r = await run(
      '<item\n  data-x="a<b"\n  data-y="c"><title>Acme: <b\nx>Engineer</title><link>https://x.test/1</link></item>' +
      '<items></items><item><item><title>Two</title><link>https://x.test/2</link></item><item><title>Three</title><link>https://x.test/3</link>',
    );
    expect(r.observed).toBe(2);
    expect(r.hits.map((h) => h.url)).toEqual(['https://x.test/1', 'https://x.test/2']);
  });

  it('takes the first of a duplicated field in an item', async () => {
    const two = (name: string, a: string, b: string) => `<${name}>${a}</${name}><${name}>${b}</${name}>`;
    const r = await run(`<item>${two('title', 'First', 'Second')}${two('link', 'https://x.test/1', 'https://x.test/2')}${two('pubDate', 'Wed, 18 Nov 2026 10:00:00 +0000', 'Tue, 17 Nov 2026 10:00:00 +0000')}${two('description', 'one', 'two')}</item>`);
    expect(r.hits).toEqual([expect.objectContaining({ title: 'First', url: 'https://x.test/1', postedAt: '2026-11-18T10:00:00.000Z', snippet: 'one' })]);
  });
});
