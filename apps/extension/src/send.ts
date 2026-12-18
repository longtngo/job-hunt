// The only network calls the extension makes, and they only ever happen in the service worker: a
// content-script fetch preflights and fails (design "API"). `f` is injectable so the unit specs drive these
// without a browser; production passes the global fetch.
import { TEXTS } from './texts';

export type SendResult = { ok: true } | { ok: false; reason: string };
export type TestResult = { ok: true; rules: unknown[] | null } | { ok: false; reason: string; rules: unknown[] | null };

/** Narrower than `typeof fetch`: every call site here passes a string URL, and the global fetch satisfies it. */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * How long a POST may take before it ends in the unreachable X (invariant 6: an app that accepts the connection and
 * never answers otherwise spins forever). The clock starts when the worker calls fetch and runs until the response
 * headers arrive (sendLink reads only the status).
 * It bounds this POST only (sendLink, and testApp's dry run); fetchRules has no bound, so the options page's Test can
 * still wait on an app that never answers its rules GET (deferred, A-Q3).
 * Measured 2026-12-17 on an isolated API built from this branch (loopback, own home; prod's logs carry no request
 * timings). Latency grows with the queued-run backlog, because each POST's enqueue ticks over every queued run before
 * the reply: ~0 queued p50 1.7-5.3 ms, max 53 ms; ~360 queued p50 31 ms, max 445 ms; ~1,400 queued p50 190 ms, max
 * 544 ms (~/reports/job-hunt/2026-12/2026-12-17/b45-final-fix/ff-latency.log, .../b45-ff-review/ffB-latency.log).
 * 10 s is ~18x the worst of those, with room for the tailnet hop. A false timeout is cheap: the retry posts again and
 * the app answers a duplicate with 2xx, a check (ffB-latency.log).
 */
export const SEND_TIMEOUT_MS = 10_000;

const JSON_HEADERS: Record<string, string> = { 'content-type': 'application/json', 'x-job-hunt': '1' };

async function post(origin: string, body: unknown, f: FetchLike): Promise<Response | null> {
  try {
    return await f(`${origin}/api/jobs`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch {
    return null; // the network-error and timeout arm; a rejected fetch must never throw at the caller
  }
}

export async function sendLink(origin: string, url: string, f: FetchLike = fetch): Promise<SendResult> {
  if (origin === '') return { ok: false, reason: TEXTS.setAddress };
  const res = await post(origin, { urls: [url] }, f);
  if (res === null) return { ok: false, reason: TEXTS.unreachable };
  // Any 2xx is a check, including one that lists the url in `invalid` (user decision, Review Focus 3).
  if (!res.ok) return { ok: false, reason: TEXTS.refused(res.status) };
  return { ok: true };
}

export async function fetchRules(origin: string, f: FetchLike = fetch): Promise<unknown[] | null> {
  if (origin === '') return null;
  try {
    const res = await f(`${origin}/api/job-link-rules`);
    if (!res.ok) return null;
    const body: unknown = await res.json();
    return Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

// The rules come back with the result so the options page can store them from this one GET (Task 6).
export async function testApp(origin: string, f: FetchLike = fetch): Promise<TestResult> {
  if (origin === '') return { ok: false, reason: TEXTS.setAddress, rules: null };
  const rules = await fetchRules(origin, f);
  const res = await post(origin, { urls: [], dryRun: true }, f);
  if (res === null) return { ok: false, reason: TEXTS.unreachable, rules };
  if (!res.ok) return { ok: false, reason: TEXTS.refused(res.status), rules };
  return { ok: true, rules };
}