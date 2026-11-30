import { BlockList, isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isLinkedinUrl, unsafeHost } from '@jh/shared';

export type Fetcher = (
  url: string,
  init: { redirect: 'manual'; signal: AbortSignal; headers: Record<string, string> },
) => Promise<{ status: number; headers: { get(n: string): string | null }; body?: { cancel(): Promise<void> } | null }>;

type Gone = { gone: string } | { unsafe: true } | { unchecked: true } | null;

export const realFetch: Fetcher = (url, init) => fetch(url, { ...init, headers: { ...init.headers, 'User-Agent': 'Mozilla/5.0' } });

// Private address classes (::/96 is loopback, unspecified and IPv4-compatible; fec0::/10 is site-local); BlockList also checks an IPv4-mapped IPv6 address against the IPv4 rules.
const PRIVATE = new BlockList();
for (const [net, bits] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['100.64.0.0', 10], ['0.0.0.0', 8]] as const) PRIVATE.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 96], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10]] as const) PRIVATE.addSubnet(net, bits, 'ipv6');

/** The IPv4 address an IPv6 one carries as IPv4-compatible (::/96), NAT64 (64:ff9b::/96) or 6to4 (2002::/16), else null. */
const carriedV4 = (v6: string): string | null => {
  const hex = new URL(`http://[${v6}]`).hostname.slice(1, -1); // the URL parser folds a dotted tail into hex
  const [head, tail] = hex.split('::').map((p) => (p ? p.split(':') : []));
  const n = (tail ? [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail] : head).map((p) => parseInt(p, 16));
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  if (n[0] === 0x2002) return v4(n[1], n[2]);
  const zeros = (from: number) => n.slice(from, 6).every((x) => x === 0);
  return zeros(0) || (n[0] === 0x64 && n[1] === 0xff9b && zeros(2)) ? v4(n[6], n[7]) : null;
};

/** True when any address is private, or is not a plain IP (not an IP, or one with a zone: unrecognised falls to the safe side). */
export const privateAddress = (address: string): boolean => {
  const family = isIP(address);
  if (family === 4) return PRIVATE.check(address, 'ipv4');
  if (family === 0 || address.includes('%') || PRIVATE.check(address, 'ipv6')) return true;
  const v4 = carriedV4(address);
  return v4 !== null && PRIVATE.check(v4, 'ipv4');
};

export type Lookup = (host: string) => Promise<{ address: string }[]>;
const realLookup: Lookup = (h) => dnsLookup(h, { all: true });

/** A name that cannot be public, or one resolving to any private address; a lookup error is not private (the fetch decides). */
export const privateHost = async (host: string, lookup: Lookup = realLookup) => unsafeHost(host) || (await lookup(host).catch(() => [])).some((a) => privateAddress(a.address));

/** `p`, or `v` once `ms` passes. */
// ponytail: a timed-out lookup is abandoned, not cancelled (dns.lookup takes no signal), so it runs on to the resolver's own timeout.
// Upgrade path: dns.Resolver with cancel() if abandoned lookups ever pile up.
export const within = <T>(p: Promise<T>, ms: number, v: T) => {
  let t: NodeJS.Timeout | undefined;
  return Promise.race([p, new Promise<T>((r) => (t = setTimeout(r, ms, v)))]).finally(() => clearTimeout(t));
};

/** `priv`: the urls whose own host is private, checked apart from the HTTP budget so a slow site never lets one through. A lookup that errors
 * or outlasts `perMs` passes. `unchecked`: the urls the step's budget or the signal stopped before their check ended (never safe to hand off);
 * nothing a lookup answers after that changes either set.
 * LinkedIn is never looked up. */
export async function privateUrls(
  urls: string[],
  opts: { lookup?: Lookup; signal?: AbortSignal },
): Promise<{ priv: Set<string>; unchecked: Set<string> }> {
  const { lookup = realLookup, signal } = opts;
  const perMs = 5_000, budgetMs = 15_000, parallel = 10;
  const out = new Set<string>();
  const checked = new Set<string>();
  let over = !!signal?.aborted;
  const one = async (url: string) => {
    let host;
    try {
      host = new URL(url).hostname;
    } catch {
      return false;
    }
    return !isLinkedinUrl(url) && within(privateHost(host, lookup), perMs, false);
  };
  const queue = [...urls];
  const worker = async () => {
    for (let u = queue.shift(); u !== undefined && !over; u = queue.shift()) {
      const p = await one(u);
      if (over) return;
      checked.add(u);
      if (p) out.add(u);
    }
  };
  let stop!: () => void;
  const end = new Promise<void>((r) => (stop = r));
  signal?.addEventListener('abort', stop, { once: true });
  await within(Promise.race([Promise.all(Array.from({ length: Math.min(parallel, urls.length) }, worker)), end]), budgetMs, undefined);
  over = true;
  signal?.removeEventListener('abort', stop);
  return { priv: out, unchecked: new Set(urls.filter((u) => !checked.has(u))) };
}

const MAX_REDIRECTS = 5;

/** url -> `{gone}` (HTTP 404/410, or a greenhouse `error=true` redirect, named for the reason chip), `{unsafe}` (a hop names a private host), `{unchecked}` (a redirect was
 * followed but the chain never finished its checks: a bound, the signal, an error or too many hops; its next host is unknown), else null.
 * Never reads a body. */
export async function checkGone(
  urls: string[],
  opts: {
    fetch: Fetcher;
    lookup?: Lookup;
    perUrlMs?: number;
    parallel?: number;
    signal?: AbortSignal;
  },
): Promise<Map<string, Gone>> {
  const { fetch: doFetch, perUrlMs = 10_000, parallel = 5 } = opts;
  const budgetMs = 30_000;
  const lookup = opts.lookup ?? realLookup;
  const out = new Map<string, Gone>(urls.map((u) => [u, null]));
  /** Urls that followed a redirect, and those whose walk ended with a result: a redirected url without one is unchecked. */
  const redirected = new Set<string>();
  const settled = new Set<string>();
  const budget = new AbortController();
  const timer = setTimeout(() => budget.abort(), budgetMs);
  const stop = () => budget.abort();
  opts.signal?.addEventListener('abort', stop);
  if (opts.signal?.aborted) stop();

  const one = async (start: string): Promise<Gone> => {
    const ac = new AbortController();
    const kill = setTimeout(() => ac.abort(), perUrlMs);
    // Whole-URL bound that also frees us from a lookup or fetch that ignores the signal.
    const aborted = new Promise<undefined>((r) => ac.signal.addEventListener('abort', () => r(undefined)));
    // undefined: the walk never finished.
    const walk = async (): Promise<Gone | undefined> => {
      let url = start;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const u = new URL(url);
        if (await privateHost(u.hostname, lookup)) return { unsafe: true };
        // A greenhouse error page answers 200: judge the URL itself, no fetch needed.
        if (/(^|\.)greenhouse\.io$/i.test(u.hostname) && u.searchParams.get('error') === 'true') return { gone: 'closed on Greenhouse' };
        const res = await doFetch(url, { redirect: 'manual', signal: ac.signal, headers: {} });
        void res.body?.cancel().catch(() => undefined);
        if (res.status === 404 || res.status === 410) return { gone: `HTTP ${res.status}` };
        const loc = res.headers.get('location');
        if (res.status < 300 || res.status >= 400 || !loc) return null;
        url = new URL(loc, url).href;
        redirected.add(start);
      }
      return undefined;
    };
    try {
      const r = await Promise.race([walk(), aborted]).catch(() => undefined);
      return r !== undefined ? r : redirected.has(start) ? { unchecked: true } : null;
    } finally {
      clearTimeout(kill);
      ac.abort();
    }
  };

  const queue = [...urls];
  const worker = async () => {
    for (let u = queue.shift(); u !== undefined && !budget.signal.aborted; u = queue.shift()) {
      const r = await Promise.race([one(u), new Promise<null>((res) => budget.signal.addEventListener('abort', () => res(null)))]);
      if (budget.signal.aborted) break;
      out.set(u, r);
      settled.add(u);
    }
  };
  try {
    await Promise.race([
      Promise.all(Array.from({ length: Math.min(parallel, urls.length) }, worker)),
      new Promise<void>((res) => budget.signal.addEventListener('abort', () => res())),
    ]);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', stop);
    budget.abort(); // release any worker still waiting
  }
  for (const u of redirected) if (!settled.has(u)) out.set(u, { unchecked: true });
  return out;
}
