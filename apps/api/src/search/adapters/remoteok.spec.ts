import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AdapterEntry, AdapterOutcome } from '@jh/shared';
import { describe, expect, it, vi } from 'vitest';
import { ADAPTER_BUDGET_MS, HTTP_CAP_MS, runAdapterPhase } from './runner';
import { createRemoteokAdapter } from './remoteok';
import type { AdapterCtx, AdapterHit, AdapterResult, AdapterRunCtx, AdapterStateStore, SearchAdapter } from './types';

// A 48h window, same fixed clock convention as runner.spec: two fixture jobs land inside, two outside.
const WINDOW_START = new Date('2026-12-05T00:00:00.000Z'); // == epoch 1796428800s, the boundary arm's job date
const NOW = new Date('2026-12-07T00:00:00.000Z');
const T0 = 1_000;

function ctx(over: Partial<AdapterRunCtx> = {}): AdapterRunCtx {
  return { queries: ['engineer'], ownQuery: 'engineer', titles: 'engineer', locations: ['US'], windowStart: WINDOW_START, now: NOW, searchId: 1, state: fakeState(), deadlineAt: Number.MAX_SAFE_INTEGER, nowMs: () => 0, ...over };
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
    // must stay null, or an arm would silently hit the network instead of the offline path.
    deps: { fetch: 'fetch' in args ? (args.fetch ?? null) : globalThis.fetch, lane: null, now: () => T0, deadlineAt: T0 + ADAPTER_BUDGET_MS },
    onEntry: () => undefined,
  });
}

// The feed adapters never report no-session (no lane); narrow the contract's union for the assert arms.
const runFeed = (a: SearchAdapter, c: AdapterRunCtx = ctx()): Promise<AdapterResult> => a.run(c) as Promise<AdapterResult>;

// A minimal job shape for the inline arms; the live fixture pins the real mapping.
const meta = { last_updated: 1_796_641_205, legal: 'API Terms of Service' };
const job = (over: Record<string, unknown>) => ({
  position: 'P', url: 'https://remoteOK.com/remote-jobs/x', company: 'C', location: 'US', description: '<p>d</p>', ...over,
});

describe('remoteok adapter', () => {
  it('parses the live fixture: element 0 metadata skipped, jobs mapped, windowed on the fixed clock', async () => {
    const r = await runFeed(createRemoteokAdapter({ fetch: fetchReturning(fixture('remoteok.json')) }));
    expect(r.validated).toBe(true);
    expect(r.error).toBeNull();
    expect(r.observed).toBe(4); // 5 array elements minus the {last_updated, legal} metadata element
    expect(r.raw).toBe(4);
    expect(r.hits).toHaveLength(2); // Intermedia + AECOM inside the window; Foodsmart + J.S. Held outside
    // staleNewest is the newest JOB epoch (2026-12-06T12:40:08Z), not element 0's last_updated (2026-12-07T11:00:05Z)
    expect(r.staleNewest).toEqual(new Date('2026-12-06T12:40:08.000Z'));
    expect(r.hits[0]).toEqual({
      url: 'https://remoteOK.com/remote-jobs/remote-implementation-engineer-contract-intermedia-1138670',
      title: 'Implementation Engineer - Contract',
      company: 'Intermedia',
      location: 'US Only',
      workMode: null,
      salary: null,
      snippet: expect.stringContaining('Are you looking for a company where YOUR VOICE is heard?'),
      postedAt: '2026-12-06T12:40:08.000Z',
    });
    expect(r.hits[0].snippet).not.toContain('<'); // description tags are stripped into the snippet
    expect(r.hits[1]).toMatchObject({ title: 'Staff Software Engineer', company: 'AECOM', postedAt: '2026-12-06T08:00:05.000Z' });
  });

  it('windowing boundary: a job whose postedAt equals windowStart exactly is kept (>=)', async () => {
    const body = JSON.stringify([meta, job({ epoch: 1_796_428_800 })]); // exactly 2026-12-05T00:00:00.000Z
    const r = await runFeed(createRemoteokAdapter({ fetch: fetchReturning(body) }), ctx({ queries: ['p'] }));
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0].postedAt).toBe('2026-12-05T00:00:00.000Z');
  });

  it('postedAt null passes through: a missing, non-numeric or non-positive epoch never drops the job', async () => {
    const body = JSON.stringify([
      meta, job({}), job({ epoch: null }), job({ epoch: 'abc' }), job({ epoch: -5 }), job({ epoch: 1_796_312_404 }),
    ]);
    const r = await runFeed(createRemoteokAdapter({ fetch: fetchReturning(body) }), ctx({ queries: ['p'] }));
    expect(r.observed).toBe(5);
    expect(r.hits).toHaveLength(4); // the four undated jobs pass through; the one old dated job (2026-12-03) is windowed out
    expect(r.hits.map((h) => h.postedAt)).toEqual([null, null, null, null]);
    // the old dated job is the only parseable epoch, so it is the staleness signal even though windowing dropped it
    expect(r.staleNewest).toEqual(new Date('2026-12-03T15:40:04.000Z'));
  });

  it('overflow epoch falls to null, never a throw: a finite epoch past the Date range is unusable, not a RangeError', async () => {
    // Untrusted board value: an epoch can be finite yet past the Date range (|ms| > 8.64e15 - both jobs below
    // are; the seconds path scales by 1e3 and cannot reach it, the ms path can), and `.toISOString()` on an
    // Invalid Date throws RangeError - which would fail the WHOLE board. The contract is null -> the job
    // passes windowing (the safe side), never a guessed date, never a throw.
    const body = JSON.stringify([meta, job({ epoch: 1e18 }), job({ epoch: Number.MAX_SAFE_INTEGER })]);
    const r = await runFeed(createRemoteokAdapter({ fetch: fetchReturning(body) }), ctx({ queries: ['p'] }));
    expect(r.hits).toHaveLength(2); // both overflow jobs pass windowing undated
    expect(r.hits.map((h) => h.postedAt)).toEqual([null, null]);
  });

  it('epoch units: seconds and milliseconds both map to the same ISO (the live API sends seconds; the brief said ms)', async () => {
    const body = JSON.stringify([meta, job({ epoch: 1_796_560_808 }), job({ epoch: 1_796_560_808_000 })]);
    const r = await runFeed(createRemoteokAdapter({ fetch: fetchReturning(body) }), ctx({ queries: ['p'] }));
    expect(r.hits.map((h) => h.postedAt)).toEqual(['2026-12-06T12:40:08.000Z', '2026-12-06T12:40:08.000Z']);
  });

  it('hostile names pass through untouched; the snippet entity-decodes once and strips tags', async () => {
    const body = JSON.stringify([meta, {
      position: 'Senior $dev | [remote] *staff*\nEngineer -x',
      url: 'https://remoteOK.com/remote-jobs/$|[]*',
      company: '-Lead & Co',
      location: 'US $Only|*',
      description: '<p>A &amp; D &lt;b&gt; &amp;lt;tag&amp;gt; &lt;script&gt;bad()</script> C &lt; 6</p>',
      epoch: 1_796_560_808,
    }]);
    const r = await runFeed(createRemoteokAdapter({ fetch: fetchReturning(body) }));
    expect(r.hits[0].title).toBe('Senior $dev | [remote] *staff*\nEngineer -x');
    expect(r.hits[0].url).toBe('https://remoteOK.com/remote-jobs/$|[]*');
    expect(r.hits[0].company).toBe('-Lead & Co');
    expect(r.hits[0].location).toBe('US $Only|*');
    // single-pass decode: "&amp;lt;tag&amp;gt;" stays the literal text "&lt;tag&gt;" (a second decode pass would
    // turn it into a tag and eat it), and the decoded comparison text "C < 6" survives the tag strip
    expect(r.hits[0].snippet).toBe('A & D &lt;tag&gt; bad() C < 6');
  });

  it('stale arm: newest job 24h before windowStart -> the runner yields stale with the decided error text', async () => {
    const st = fakeState();
    const windowStart = new Date('2026-12-07T12:40:08.000Z'); // newest job + exactly 24h
    const res = await phase({
      adapters: [createRemoteokAdapter({ fetch: fetchReturning(fixture('remoteok.json')) })],
      windowStart,
      ctx: ctx({ windowStart }),
      state: st,
    });
    // the stale entry reports zero counts: the runner's stale row never carries the result through (runner.ts entry('stale', ...) omits r)
    expect(res.entries[0]).toMatchObject({ domain: 'remoteok.com', outcome: 'stale', observed: 0, raw: 0, found: 0 });
    expect(res.entries[0].error).toBe('stale feed: newest 2026-12-06T12:40:08.000Z, window 2026-12-07T12:40:08.000Z');
    expect(res.hits).toEqual([]);
    expect(st.calls[0]).toMatchObject({ outcome: 'stale', error: 'stale feed: newest 2026-12-06T12:40:08.000Z, window 2026-12-07T12:40:08.000Z' });
  });

  it('broken JSON -> validated false with a shape-only error that never quotes the body; the runner yields error', async () => {
    const a = createRemoteokAdapter({ fetch: fetchReturning('<!DOCTYPE html><html><body>blocked</body></html>') });
    const r = await runFeed(a);
    expect(r.validated).toBe(false);
    expect(r.hits).toEqual([]);
    expect(r.observed).toBe(0);
    expect(r.error).toBe('unexpected response shape');
    expect(r.error).not.toContain('DOCTYPE'); // a JSON parse message would quote the body; it never propagates
    const r2 = await runFeed(createRemoteokAdapter({ fetch: fetchReturning('{"error":"rate limited"}') }));
    expect(r2.validated).toBe(false);
    expect(r2.error).toBe('unexpected response shape');
    const res = await phase({ adapters: [a] });
    expect(res.entries[0]).toMatchObject({ outcome: 'error', error: 'unexpected response shape' });
  });

  it('body cap: a read beyond 2 MB aborts with status-only text; exactly 2 MB still parses', async () => {
    const base = fixture('remoteok.json');
    const pad = (bytes: number) => base + ' '.repeat(bytes - Buffer.byteLength(base));
    const atCap = await runFeed(createRemoteokAdapter({ fetch: fetchReturning(pad(2_000_000)) }));
    expect(atCap.hits).toHaveLength(2); // trailing whitespace is JSON-legal, so the at-cap body parses
    const err = await createRemoteokAdapter({ fetch: fetchReturning(pad(2_000_001)) }).run(ctx()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('response body exceeds cap');
  });

  it('HTTP cap: a hung request is aborted at HTTP_CAP_MS and the throw names the timeout, not the body', async () => {
    vi.useFakeTimers();
    try {
      const hungFetch = ((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        if (!init?.signal) { reject(new Error('no AbortSignal passed to fetch')); return; } // fast red if the cap is ever removed
        init.signal.addEventListener('abort', () => { const e = new Error('The operation was aborted.'); e.name = 'AbortError'; reject(e); });
      })) as unknown as typeof fetch;
      const p = createRemoteokAdapter({ fetch: hungFetch }).run(ctx());
      const rejected = expect(p).rejects.toThrow('request timeout'); // handler attached before the timer fires: no unhandled-rejection window
      await vi.advanceTimersByTimeAsync(HTTP_CAP_MS);
      await rejected;
    } finally {
      vi.useRealTimers();
    }
  });

  it('HTTP error: a non-2xx response rejects with the status text only, never the body', async () => {
    const err = await createRemoteokAdapter({ fetch: fetchReturning('rate limited by upstream', { status: 429 }) }).run(ctx()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('HTTP 429');
  });

  it('offline mode (deps.fetch null, what the module gate provides under fakeReader): an offline error, zero network, the runner records the error entry', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    try {
      const a = createRemoteokAdapter({ fetch: null });
      // the throw is a classified Error with stable text, not a TypeError from calling a null fetch
      await expect(runFeed(a)).rejects.toThrow('offline mode: fetch unavailable');
      const st = fakeState();
      const res = await phase({ adapters: [a], state: st, fetch: null });
      expect(res.entries[0]).toMatchObject({ domain: 'remoteok.com', outcome: 'error', observed: 0, raw: 0, found: 0, error: 'offline mode: fetch unavailable' });
      expect(res.hits).toEqual([]);
      expect(st.calls[0]).toMatchObject({ outcome: 'error', error: 'offline mode: fetch unavailable' });
      expect(spy).not.toHaveBeenCalled(); // zero real network: the offline path never touches the global fetch
    } finally {
      spy.mockRestore();
    }
  });

  describe('query-word filter', () => {
    const titles = async (body: unknown[], queries: string[]) =>
      (await runFeed(createRemoteokAdapter({ fetch: fetchReturning(JSON.stringify([meta, ...body])) }), ctx({ queries }))).hits.map((h) => h.title);
    const dated = (position: string, epoch = 1_796_560_808) => job({ position, epoch });

    it('keeps titles sharing a query word; "remote" and "us" alone keep nothing', async () => {
      const queries = ['Staff Software Engineer TypeScript NestJS React remote US', 'Staff Engineer AI agents LLM platform remote US'];
      const kept = await titles([
        dated('Staff Software Engineer, Full Stack'), dated('Staff Engineer AI Native Commerce'),
        dated('Enterprise Account Executive - US'), dated('Senior Product Marketing Manager'), dated('Remote Sales Representative'),
      ], queries);
      expect(kept).toEqual(['Staff Software Engineer, Full Stack', 'Staff Engineer AI Native Commerce']);
    });

    it('whole words, case-insensitive', async () => {
      expect(await titles([dated('Reactor Operator'), dated('React Developer')], ['react'])).toEqual(['React Developer']);
      expect(await titles([dated('staff engineer'), dated('Cook')], ['STAFF'])).toEqual(['staff engineer']);
    });

    it('no usable words keeps every windowed job', async () => {
      const body = [dated('Cook'), dated('Welder'), dated('Old', 1_796_312_404)]; // last one is outside the window
      expect(await titles(body, [])).toEqual(['Cook', 'Welder']);
      expect(await titles(body, ['remote US'])).toEqual(['Cook', 'Welder']);
    });

    it('matches across a hyphen, both ways round, and keeps the parts', async () => {
      for (const [q, title] of [['Frontend', 'Front-end Engineer'], ['Front-end', 'Frontend Engineer'], ['Fullstack', 'Full-Stack Developer'], ['Full-Stack', 'Fullstack Developer'],
        ['fullstack', 'full-stack-engineer'], ['front', 'Front-end Engineer'], ['end', 'Front-end Engineer']]) {
        expect(await titles([dated(title!), dated('Cook')], [q!]), `${q} -> ${title}`).toEqual([title]);
      }
      expect(await titles([dated('Front-end Lead'), dated('Cook')], ['Backend'])).toEqual([]);
    });

    it('a joined STOP word never becomes a query word', async () => {
      const body = [dated('Cook'), dated('Onsite Welder'), dated('Remoteus Lead')];
      expect(await titles(body, ['remote-US'])).toEqual(['Cook', 'Onsite Welder', 'Remoteus Lead']);
      expect(await titles(body, ['on-site'])).toEqual([]); // as before: "on" and "site" are the words
    });

    it('no own query: filters on titles, not the fallback queries; no titles keeps all', async () => {
      const body = [dated('Staff Engineer, Platform'), dated('New York Sales Lead')];
      const fallback = ['Staff Engineer', 'hybrid', 'New York, NY'];
      const run = async (titlesStr: string) =>
        (await runFeed(createRemoteokAdapter({ fetch: fetchReturning(JSON.stringify([meta, ...body])) }), ctx({ queries: fallback, ownQuery: undefined, titles: titlesStr }))).hits.map((h) => h.title);
      expect(await run('Staff Engineer')).toEqual(['Staff Engineer, Platform']);
      expect(await run('')).toEqual(['Staff Engineer, Platform', 'New York Sales Lead']);
    });

    it('keeps + and # inside words', async () => {
      expect(await titles([dated('Senior C# Developer'), dated('Senior C Developer')], ['C#'])).toEqual(['Senior C# Developer']);
    });

    it('observed, raw and staleNewest count all jobs even when the filter drops the newest', async () => {
      const body = JSON.stringify([meta, dated('Engineer', 1_796_428_900), dated('Cook', 1_796_560_808)]);
      const r = await runFeed(createRemoteokAdapter({ fetch: fetchReturning(body) }), ctx({ queries: ['engineer'] }));
      expect(r.hits.map((h) => h.title)).toEqual(['Engineer']);
      expect(r.observed).toBe(2);
      expect(r.raw).toBe(2);
      expect(r.staleNewest).toEqual(new Date('2026-12-06T12:40:08.000Z'));
    });
  });
});
