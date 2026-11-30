import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkGone, privateUrls, type Fetcher } from './liveness';

type Resp = { status: number; location?: string };
const resp = (r: Resp) => ({
  status: r.status,
  headers: { get: (n: string) => (n.toLowerCase() === 'location' ? (r.location ?? null) : null) },
  body: { cancel: vi.fn(async () => undefined) },
});
const pub = async () => [{ address: '93.184.216.34' }];
/** A stub fetcher over a url -> response map; records every url it saw. */
const stub = (map: Record<string, Resp>) => {
  const seen: string[] = [];
  const fetch: Fetcher = async (url) => {
    seen.push(url);
    return resp(map[url] ?? { status: 200 });
  };
  return { fetch, seen };
};

describe('checkGone', () => {
  it.each([
    [404, 'HTTP 404'],
    [410, 'HTTP 410'],
  ])('%s is gone', async (status, detail) => {
    const { fetch } = stub({ 'https://a.com/j': { status } });
    expect((await checkGone(['https://a.com/j'], { fetch, lookup: pub })).get('https://a.com/j')).toEqual({ gone: detail });
  });

  it.each([200, 403, 429, 500])('%s is not gone', async (status) => {
    const { fetch } = stub({ 'https://a.com/j': { status } });
    expect((await checkGone(['https://a.com/j'], { fetch, lookup: pub })).get('https://a.com/j')).toBeNull();
  });

  it('cancels the body and never reads it (I5)', async () => {
    const r = resp({ status: 200 });
    const fetch: Fetcher = async () => r;
    await checkGone(['https://a.com/j'], { fetch, lookup: pub });
    expect(r.body.cancel).toHaveBeenCalled();
  });

  it('302 to greenhouse ?error=true is gone, closed on Greenhouse (a readable reason, not the redirect URL)', async () => {
    const final = 'https://boards.greenhouse.io/acme?error=true';
    const { fetch } = stub({ 'https://a.com/j': { status: 302, location: final }, [final]: { status: 200 } });
    expect((await checkGone(['https://a.com/j'], { fetch, lookup: pub })).get('https://a.com/j')).toEqual({ gone: 'closed on Greenhouse' });
  });

  it('a relative Location resolves against the current URL', async () => {
    const { fetch, seen } = stub({ 'https://a.com/x/j': { status: 301, location: '../k' }, 'https://a.com/k': { status: 404 } });
    expect((await checkGone(['https://a.com/x/j'], { fetch, lookup: pub })).get('https://a.com/x/j')).toEqual({ gone: 'HTTP 404' });
    expect(seen).toEqual(['https://a.com/x/j', 'https://a.com/k']);
  });

  it('greenhouse without error=true, and a lookalike host, are not gone', async () => {
    const { fetch } = stub({});
    const urls = ['https://boards.greenhouse.io/acme/jobs/1', 'https://evilgreenhouse.io/?error=true', 'https://greenhouse.io.evil.com/?error=true'];
    const out = await checkGone(urls, { fetch, lookup: pub });
    for (const u of urls) expect(out.get(u)).toBeNull();
  });

  it('stops after 5 redirects: a chain it never finished is unchecked', async () => {
    const fetch: Fetcher = async () => resp({ status: 302, location: 'https://a.com/loop' });
    const seen: string[] = [];
    const counted: Fetcher = (u, i) => (seen.push(u), fetch(u, i));
    expect((await checkGone(['https://a.com/loop'], { fetch: counted, lookup: pub })).get('https://a.com/loop')).toEqual({ unchecked: true });
    expect(seen.length).toBe(6);
  });

  it('a fetch that throws after a redirect is unchecked; one that throws on the first hop stays null', async () => {
    const fetch: Fetcher = async (url) => {
      if (url.includes('next')) throw new Error('boom');
      return url.includes('hop') ? resp({ status: 302, location: 'https://next.com/j' }) : resp({ status: 200 });
    };
    const out = await checkGone(['https://hop.com/j', 'https://next.com/x', 'https://ok.com/j'], { fetch, lookup: pub });
    expect([...out]).toEqual([['https://hop.com/j', { unchecked: true }], ['https://next.com/x', null], ['https://ok.com/j', null]]);
  });

  it('a redirect to 127.0.0.1 is unsafe and never fetched', async () => {
    const { fetch, seen } = stub({ 'https://a.com/j': { status: 302, location: 'http://127.0.0.1/' } });
    expect((await checkGone(['https://a.com/j'], { fetch, lookup: pub })).get('https://a.com/j')).toEqual({ unsafe: true });
    expect(seen).toEqual(['https://a.com/j']);
  });

  it('a first URL on a bare name is unsafe without a fetch', async () => {
    const { fetch, seen } = stub({});
    expect((await checkGone(['http://intranet/j'], { fetch, lookup: pub })).get('http://intranet/j')).toEqual({ unsafe: true });
    expect(seen).toEqual([]);
  });

  it.each(['127.0.0.1', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fc00::1', 'fd12::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.5',
    '::127.0.0.1', '::a9fe:a9fe', '64:ff9b::a9fe:a9fe', '64:ff9b::10.0.0.5', '2002:7f00:1::1', '2002:c0a8:101::', '::1%lo', '2001:db8::1%eth0'])(
    'a name resolving to %s is unsafe without a fetch (I10)',
    async (address) => {
      const { fetch, seen } = stub({});
      const out = await checkGone(['https://rebind.example.com/j'], { fetch, lookup: async () => [{ address }] });
      expect(out.get('https://rebind.example.com/j')).toEqual({ unsafe: true });
      expect(seen).toEqual([]);
    },
  );

  it.each(['172.15.0.1', '172.32.0.1', '100.128.0.1', '169.253.0.1', '2606:4700::1', '::ffff:8.8.8.8', '64:ff9b::808:808', '2002:808:808::1', '2001:db8::a9fe:a9fe'])('%s is public', async (address) => {
    const { fetch } = stub({ 'https://a.com/j': { status: 404 } });
    expect((await checkGone(['https://a.com/j'], { fetch, lookup: async () => [{ address }] })).get('https://a.com/j')).toEqual({ gone: 'HTTP 404' });
  });

  it('an address that is not an IP is unsafe', async () => {
    const { fetch, seen } = stub({});
    expect((await checkGone(['https://a.com/j'], { fetch, lookup: async () => [{ address: 'oops' }] })).get('https://a.com/j')).toEqual({ unsafe: true });
    expect(seen).toEqual([]);
  });

  it('one private address among several is unsafe', async () => {
    const { fetch, seen } = stub({});
    const lookup = async () => [{ address: '93.184.216.34' }, { address: '10.0.0.5' }];
    expect((await checkGone(['https://a.com/j'], { fetch, lookup })).get('https://a.com/j')).toEqual({ unsafe: true });
    expect(seen).toEqual([]);
  });

  it('a lookup error is not unsafe', async () => {
    const { fetch } = stub({ 'https://a.com/j': { status: 404 } });
    const lookup = async () => {
      throw new Error('ENOTFOUND');
    };
    expect((await checkGone(['https://a.com/j'], { fetch, lookup })).get('https://a.com/j')).toEqual({ gone: 'HTTP 404' });
  });

  it('a redirect hop whose name resolves privately is unsafe', async () => {
    const { fetch, seen } = stub({ 'https://a.com/j': { status: 302, location: 'https://internal.example.com/' } });
    const lookup = async (h: string) => [{ address: h === 'internal.example.com' ? '10.0.0.5' : '93.184.216.34' }];
    expect((await checkGone(['https://a.com/j'], { fetch, lookup })).get('https://a.com/j')).toEqual({ unsafe: true });
    expect(seen).toEqual(['https://a.com/j']);
  });

  it.each([
    [404, { gone: 'HTTP 404' }],
    [429, null],
    [200, null],
  ])('a LinkedIn url answering %s is checked like any other', async (status, want) => {
    const u = 'https://www.linkedin.com/jobs/view/123';
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fetch: Fetcher = async (url, init) => {
      seen.push({ url, headers: init.headers });
      return resp({ status });
    };
    const lookup = vi.fn(pub);
    expect((await checkGone([u], { fetch, lookup })).get(u)).toEqual(want);
    expect(seen).toEqual([{ url: u, headers: {} }]);
    expect(lookup).toHaveBeenCalledWith('www.linkedin.com');
  });

  it('a LinkedIn redirect hop to a private host is unsafe', async () => {
    const u = 'https://www.linkedin.com/jobs/view/123';
    const { fetch } = stub({ [u]: { status: 302, location: 'https://internal.example.com/' } });
    const lookup = async (h: string) => [{ address: h === 'internal.example.com' ? '10.0.0.5' : '93.184.216.34' }];
    expect((await checkGone([u], { fetch, lookup })).get(u)).toEqual({ unsafe: true });
  });

  it('a throwing fetch for one URL does not affect the others', async () => {
    const fetch: Fetcher = async (url) => {
      if (url.includes('bad')) throw new Error('boom');
      return resp({ status: 404 });
    };
    const out = await checkGone(['https://bad.com/j', 'https://ok.com/j'], { fetch, lookup: pub });
    expect(out.get('https://bad.com/j')).toBeNull();
    expect(out.get('https://ok.com/j')).toEqual({ gone: 'HTTP 404' });
  });

  it('an unparseable URL is null', async () => {
    const { fetch } = stub({});
    expect((await checkGone(['not a url'], { fetch, lookup: pub })).get('not a url')).toBeNull();
  });

  describe('time (I11)', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('25 never-resolving fetches resolve at 30 s, all null, at most 5 in flight', async () => {
      let inFlight = 0;
      let max = 0;
      const fetch: Fetcher = (_u, init) => {
        max = Math.max(max, ++inFlight);
        init.signal.addEventListener('abort', () => inFlight--); // a real fetch is released by its abort
        return new Promise(() => undefined);
      };
      const urls = Array.from({ length: 25 }, (_, i) => `https://h${i}.com/j`);
      let done = false;
      const p = checkGone(urls, { fetch, lookup: pub }).then((m) => ((done = true), m));
      await vi.advanceTimersByTimeAsync(29_999);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const out = await p;
      expect(done).toBe(true);
      expect(max).toBe(5);
      expect(out.size).toBe(25);
      expect([...out.values()].every((v) => v === null)).toBe(true);
    });

    it('a hung URL times out at 10 s and the next one proceeds', async () => {
      const fetch: Fetcher = (url, init) =>
        url.includes('hang')
          ? new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))))
          : Promise.resolve(resp({ status: 404 }));
      const p = checkGone(['https://hang.com/j', 'https://ok.com/j'], { fetch, lookup: pub, parallel: 1 });
      await vi.advanceTimersByTimeAsync(10_000);
      const out = await p;
      expect(out.get('https://hang.com/j')).toBeNull();
      expect(out.get('https://ok.com/j')).toEqual({ gone: 'HTTP 404' });
    });

    // A hop the walk was cut short at: its host was never checked, so the chain is not live (sanitize round-2 ruling, sibling site).
    const slowHop: Fetcher = (url, init) =>
      url.includes('start')
        ? Promise.resolve(resp({ status: 302, location: 'https://slow.com/next' }))
        : url.includes('slow') ? new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))) : Promise.resolve(resp({ status: 200 }));

    it('a redirect whose next hop outlasts the per-URL bound is unchecked; a plain hang stays null', async () => {
      const p = checkGone(['https://start.com/j', 'https://slow.com/j', 'https://ok.com/j'], { fetch: slowHop, lookup: pub, parallel: 1 });
      await vi.advanceTimersByTimeAsync(20_000);
      expect([...(await p)]).toEqual([['https://start.com/j', { unchecked: true }], ['https://slow.com/j', null], ['https://ok.com/j', null]]);
    });

    it('a redirect chain the 30 s step budget cuts short is unchecked; one never started stays null', async () => {
      const urls = ['https://start.com/a', 'https://ok.com/b', 'https://start.com/c', 'https://ok.com/d'];
      const p = checkGone(urls, { fetch: slowHop, lookup: pub, parallel: 2, perUrlMs: 60_000 });
      await vi.advanceTimersByTimeAsync(30_000);
      expect([...(await p)]).toEqual([[urls[0], { unchecked: true }], [urls[1], null], [urls[2], { unchecked: true }], [urls[3], null]]);
    });

    it('the caller signal cutting a redirect chain short makes it unchecked', async () => {
      const ac = new AbortController();
      const p = checkGone(['https://start.com/j'], { fetch: slowHop, lookup: pub, signal: ac.signal });
      await vi.advanceTimersByTimeAsync(10);
      ac.abort();
      expect((await p).get('https://start.com/j')).toEqual({ unchecked: true });
    });

    it('a hung lookup is bounded by the per-URL timeout', async () => {
      const lookup = () => new Promise<{ address: string }[]>(() => undefined);
      const { fetch, seen } = stub({});
      const p = checkGone(['https://a.com/j'], { fetch, lookup, perUrlMs: 100 });
      await vi.advanceTimersByTimeAsync(100);
      expect((await p).get('https://a.com/j')).toBeNull();
      expect(seen).toEqual([]);
    });

    it('the caller signal aborts early', async () => {
      const ac = new AbortController();
      const fetch: Fetcher = () => new Promise(() => undefined);
      const p = checkGone(['https://a.com/j'], { fetch, lookup: pub, signal: ac.signal });
      await vi.advanceTimersByTimeAsync(10);
      ac.abort();
      expect((await p).get('https://a.com/j')).toBeNull();
    });
  });
});

describe('privateUrls', () => {
  const lookupOf = (m: Record<string, string>) => vi.fn(async (h: string) => [{ address: m[h] ?? '93.184.216.34' }]);

  it('a bare name or a name resolving privately is private; a public one, a lookup error and an unparseable url pass', async () => {
    const lookup = vi.fn(async (h: string) => {
      if (h === 'err.com') throw new Error('ENOTFOUND');
      return [{ address: h === 'rebind.com' ? '10.0.0.5' : '93.184.216.34' }];
    });
    const urls = ['http://intranet/j', 'https://rebind.com/j', 'https://pub.com/j', 'https://err.com/j', 'not a url'];
    expect(await privateUrls(urls, { lookup })).toEqual({ priv: new Set(['http://intranet/j', 'https://rebind.com/j']), unchecked: new Set() });
  });

  it('LinkedIn is never looked up', async () => {
    const lookup = lookupOf({});
    expect(await privateUrls(['https://www.linkedin.com/jobs/view/1'], { lookup })).toEqual({ priv: new Set(), unchecked: new Set() });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('several units: one private url among public ones drops only itself', async () => {
    const urls = Array.from({ length: 12 }, (_, i) => `https://h${i}.com/j`);
    expect([...(await privateUrls(urls, { lookup: lookupOf({ 'h7.com': 'fd12::1' }) })).priv]).toEqual(['https://h7.com/j']);
  });

  describe('time', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());
    const hang = () => new Promise<{ address: string }[]>(() => undefined);

    it('a lookup hung past 5 s passes, and frees its slot: 10 hung lookups do not keep the 11th from being checked', async () => {
      let inFlight = 0;
      let max = 0;
      const lookup = (h: string) => {
        max = Math.max(max, ++inFlight);
        return h === 'h10.com' ? Promise.resolve([{ address: '10.0.0.5' }]) : hang();
      };
      const urls = Array.from({ length: 11 }, (_, i) => `https://h${i}.com/j`);
      let done = false;
      const p = privateUrls(urls, { lookup }).then((s) => ((done = true), s));
      await vi.advanceTimersByTimeAsync(4_999);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await p).toEqual({ priv: new Set(['https://h10.com/j']), unchecked: new Set() });
      expect(max).toBe(11); // 10 at a time, then the 11th once a slot freed
    });

    it('at most 10 lookups at a time', async () => {
      let inFlight = 0;
      let max = 0;
      const lookup = async () => {
        max = Math.max(max, ++inFlight);
        await new Promise((r) => setTimeout(r, 100));
        inFlight--;
        return [{ address: '93.184.216.34' }];
      };
      const p = privateUrls(Array.from({ length: 25 }, (_, i) => `https://h${i}.com/j`), { lookup });
      await vi.advanceTimersByTimeAsync(300);
      await p;
      expect(max).toBe(10);
    });

    it('the step ends at 15 s: urls never reached are unchecked, a private one found before stays', async () => {
      const lookup = (h: string) => (h === 'h0.com' ? Promise.resolve([{ address: '127.0.0.1' }]) : hang());
      const urls = Array.from({ length: 40 }, (_, i) => `https://h${i}.com/j`);
      let done = false;
      const p = privateUrls([...urls, 'https://late.com/j'], { lookup: (h) => (h === 'late.com' ? Promise.resolve([{ address: '10.0.0.1' }]) : lookup(h)) })
        .then((s) => ((done = true), s));
      await vi.advanceTimersByTimeAsync(14_999);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const out = await p;
      expect([...out.priv]).toEqual(['https://h0.com/j']);
      // 10 at a time, 5 s each: h0 and 20 hung lookups end before 15 s; the 10 still in flight then, and the rest (late.com too), are unchecked.
      expect([...out.unchecked]).toEqual([...urls.slice(21), 'https://late.com/j']);
      await vi.advanceTimersByTimeAsync(30_000); // no worker starts a url after the end
      expect([...out.priv]).toEqual(['https://h0.com/j']);
    });

    it('a lookup that answers private after the 15 s end changes neither set', async () => {
      // h0-h19 hang (two rounds of 5 s), h20-h29 take 3 s (to 13 s), h30-h39 then answer private at 15.5 s.
      const delay = (h: string) => Number(h.slice(1, -4));
      const lookup = (h: string) => {
        const n = delay(h);
        if (n < 20) return hang();
        return new Promise<{ address: string }[]>((r) => setTimeout(r, n < 30 ? 3_000 : 2_500, [{ address: n < 30 ? '93.184.216.34' : '127.0.0.1' }]));
      };
      const urls = Array.from({ length: 40 }, (_, i) => `https://h${i}.com/j`);
      const p = privateUrls(urls, { lookup });
      await vi.advanceTimersByTimeAsync(15_000);
      const out = await p;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(out.priv.size).toBe(0);
      expect([...out.unchecked]).toEqual(urls.slice(30));
    });

    it('an already-aborted signal looks nothing up', async () => {
      const lookup = vi.fn(hang);
      let done = false;
      const p = privateUrls(['https://a.com/j'], { lookup, signal: AbortSignal.abort() }).then((s) => ((done = true), s));
      await vi.advanceTimersByTimeAsync(0);
      expect(done).toBe(true);
      expect(await p).toEqual({ priv: new Set(), unchecked: new Set(['https://a.com/j']) });
    });

    it('the caller signal ends the step early', async () => {
      const ac = new AbortController();
      let done = false;
      const p = privateUrls(['https://a.com/j'], { lookup: hang, signal: ac.signal }).then((s) => ((done = true), s));
      await vi.advanceTimersByTimeAsync(10);
      expect(done).toBe(false);
      ac.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(done).toBe(true);
      expect((await p).priv.size).toBe(0);
    });
  });
});
