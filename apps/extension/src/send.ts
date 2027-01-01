// The only network calls the extension makes, and they only ever happen in the service worker: a
// content-script fetch preflights and fails (design "API"). `f` is injectable so the unit specs drive these
// without a browser; production passes the global fetch.
import { PAIRING_CHALLENGE_HEADER, PAIRING_CODE_RE, PAIRING_HEADER, PAIRING_KEY_RE, PAIRING_PORTS, JOBS_BATCH_MAX, proofMessage, stripTracking, urlKey } from '@jh/shared';
import type { CreateJobsResult } from '@jh/shared';
import { TEXTS } from './texts';

export type SendResult = { ok: true } | { ok: false; reason: string };
export type TestResult = { ok: true; rules: unknown[] | null } | { ok: false; reason: string; rules: unknown[] | null };

/** Narrower than `typeof fetch`: every call site here passes a string URL, and the global fetch satisfies it. */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * How long a POST may take before it ends in the unreachable X (invariant 6: an app that accepts the connection and
 * never answers otherwise spins forever). The clock starts when the worker calls fetch and runs until the response
 * headers arrive; in desktop mode the proof and discovery before the POST count against it, as does reading a 403's body.
 * It bounds sendLink's and testApp's dry-run POST. The rules GET has no bound of its own, so the options page's Test can
 * still wait on an app that never answers it (deferred, A-Q3); in desktop mode the proof before that GET gets a
 * SEND_TIMEOUT_MS of its own, because the caller gives it no signal.
 * Measured 2026-12-17 on an isolated API built from this branch (loopback, own home; prod's logs carry no request
 * timings). Latency grows with the queued-run backlog, because each POST's enqueue ticks over every queued run before
 * the reply: ~0 queued p50 1.7-5.3 ms, max 53 ms; ~360 queued p50 31 ms, max 445 ms; ~1,400 queued p50 190 ms, max
 * 544 ms (~/reports/job-hunt/2026-12/2026-12-17/b45-final-fix/ff-latency.log, .../b45-ff-review/ffB-latency.log).
 * 10 s is ~18x the worst of those, with room for the tailnet hop. A false timeout is cheap: the retry posts again and
 * the app answers a duplicate with 2xx, a check (ffB-latency.log).
 */
export const SEND_TIMEOUT_MS = 10_000;

const JSON_HEADERS: Record<string, string> = { 'content-type': 'application/json', 'x-job-hunt': '1' };

// Pairing with the desktop app's local API. The values below come from a paste or from chrome.storage, so each is
// checked for shape before use.
export type Pairing = { port: number; key: string };
export type Found = { key: string; port: number };
export type Target = { address: string; pairing?: Pairing; found?: Found };

export function asPairing(v: unknown): Pairing | undefined {
  const { port, key } = (v ?? {}) as { port?: unknown; key?: unknown };
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  return typeof key === 'string' && PAIRING_KEY_RE.test(key) ? { port, key } : undefined;
}

/** Same shape as a pairing: the port the app was last found on, and the key it proved. */
export const asFound: (v: unknown) => Found | undefined = asPairing;

export function parsePairingCode(text: string): Pairing | null {
  const m = PAIRING_CODE_RE.exec(text.trim());
  return (m && asPairing({ port: Number(m[1]), key: m[2] })) ?? null;
}

/** The port of a bare `http://127.0.0.1:<port>` address, else null. */
export function desktopPort(address: string): number | null {
  try {
    const u = new URL(address);
    const bare = u.protocol === 'http:' && u.hostname === '127.0.0.1' && !u.username && !u.password && u.pathname === '/' && !u.search && !u.hash;
    return bare ? Number(u.port) || null : null; // no port reads as '', and port 0 is no port either
  } catch {
    return null;
  }
}

export function isDesktop<T extends { address?: unknown; pairing?: unknown }>(t: T): t is T & { address: string; pairing: Pairing } {
  const pairing = asPairing(t.pairing);
  return pairing !== undefined && typeof t.address === 'string' && desktopPort(t.address) === pairing.port;
}

/** For desktop targets only: a `found` port counts only while it was proved with the current key. */
export function contactPort(t: Target & { pairing: Pairing }): number {
  return t.found?.key === t.pairing.key ? t.found.port : t.pairing.port;
}

const base64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const newNonce = (): string => base64url(crypto.getRandomValues(new Uint8Array(16)));

export async function proofOf(key: string, port: number, nonce: string): Promise<string> {
  const utf8 = new TextEncoder();
  const hmac = await crypto.subtle.importKey('raw', utf8.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', hmac, utf8.encode(proofMessage(port, nonce)));
  return base64url(new Uint8Array(mac));
}

/**
 * How long one discovery probe may take, and how long the stored or found port has before discovery starts beside it.
 * It does not bound the proof on the stored or found port: a busy app may answer that late, so it gets the caller's
 * whole signal (SEND_TIMEOUT_MS when there is none), and the first port to prove wins.
 */
export const PROBE_MS = 2_000;
/** The shape of an HMAC-SHA256 in unpadded base64url. */
const PROOF_RE = /^[A-Za-z0-9_-]{43}$/;

/** Why a proof failed, for the log. 'refused' is every answer that is no proof at all. */
export type ProofFailure = 'refused' | 'timeout' | 'mismatch' | 'unavailable';
type Proved = { ok: true } | { ok: false; why: ProofFailure; refusal?: Response };

const plain = (headers?: HeadersInit): Record<string, string> => Object.fromEntries(new Headers(headers));

/** Asks whatever listens on `port` to prove it holds `key`, without sending the key. */
async function prove(key: string, port: number, signal: AbortSignal, f: FetchLike): Promise<Proved> {
  const nonce = newNonce();
  try {
    const res = await f(`http://127.0.0.1:${port}/api/job-link-rules`, {
      headers: { [PAIRING_CHALLENGE_HEADER]: nonce },
      redirect: 'error',
      signal,
    });
    if (res.status === 200) {
      const { proof } = (await res.json()) as { proof?: unknown };
      if (proof === (await proofOf(key, port, nonce))) return { ok: true };
      return { ok: false, why: typeof proof === 'string' && PROOF_RE.test(proof) ? 'mismatch' : 'refused' };
    }
    if (res.status === 403) {
      // A clone: the caller gets this response with its body still to read.
      const { message } = (await res.clone().json()) as { message?: unknown };
      if (message === 'pairing: unavailable') return { ok: false, why: 'unavailable', refusal: res };
    }
  } catch {
    // nothing listening, too slow, a redirect, or a body that is not a JSON object: all are "not the app"
    if (signal.aborted) return { ok: false, why: 'timeout' };
  }
  return { ok: false, why: 'refused' };
}

/**
 * Challenges every other fixed port at once; the first matching proof wins. Sends no key. `refusal` is the first
 * 'pairing: unavailable' seen: the app may have moved there and be unable to read its key.
 */
async function findApp(key: string, exclude: number, signal: AbortSignal, f: FetchLike): Promise<{ port: number | null; mismatch: boolean; timedOut: boolean; refusal?: Response }> {
  let mismatch = false;
  let timedOut = false;
  let refusal: Response | undefined;
  const probes = PAIRING_PORTS.filter((p) => p !== exclude).map(async (p) => {
    const r = await prove(key, p, AbortSignal.any([signal, AbortSignal.timeout(PROBE_MS)]), f);
    if (r.ok) return p;
    mismatch ||= r.why === 'mismatch';
    timedOut ||= r.why === 'timeout'; // a busy app that moved: not the same as nothing running
    refusal ??= r.refusal;
    throw new Error('not the app');
  });
  // `mismatch`, `timedOut` and `refusal` are complete when nothing matches: Promise.any rejects only after every probe has.
  const port = await Promise.any(probes).catch(() => null);
  return { port, mismatch, timedOut, refusal };
}

/**
 * Where the app is: `tried` if it proves, else a fixed port that does. Discovery starts when `tried` fails, or beside it
 * once it has been silent for PROBE_MS; the first port to prove wins. `port` null means nothing did.
 */
async function locate(key: string, tried: number, signal: AbortSignal, f: FetchLike) {
  const own = prove(key, tried, signal, f);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const early = await Promise.race([own, new Promise<null>((ok) => (timer = setTimeout(ok, PROBE_MS, null)))]);
  clearTimeout(timer);
  if (early?.ok) return { port: tried };
  const search = findApp(key, tried, signal, f);
  const port = await Promise.any([
    own.then((r) => (r.ok ? tried : Promise.reject(r))),
    search.then((hit) => hit.port ?? Promise.reject(hit)),
  ]).catch(() => null);
  if (port !== null) return { port };
  // Both have settled, and neither proved.
  return { port, own: (await own) as Extract<Proved, { ok: false }>, hit: await search };
}

type ApiResult = { res: Response | null; keyUsed: boolean; found?: Found; replaced?: true; proofFailed?: ProofFailure };

/** A desktop request that ends before the key goes out: nothing proved. */
const unproved = (why: ProofFailure, refusal?: Response): ApiResult => ({ res: refusal ?? null, keyUsed: false, proofFailed: why, ...(why === 'mismatch' && { replaced: true as const }) });

/**
 * Every request to the app. In desktop mode the key goes out only after the listener on the port has proved it holds
 * it, on every call; if the port stops proving, or is silent for PROBE_MS, the app is looked for on the fixed ports too
 * and `found` says where it was.
 * `replaced` says something answered with a proof made from another key or port. Writes no storage.
 */
export async function apiFetch(target: Target, path: string, init: RequestInit = {}, f: FetchLike = fetch): Promise<ApiResult> {
  // `request` is built inside the try: a header the platform rejects is no response, in both modes.
  const send = async (url: string, request: () => RequestInit, keyed: boolean): Promise<ApiResult> => {
    let keyUsed = false;
    try {
      const req: RequestInit = { ...request(), redirect: 'error' };
      keyUsed = keyed;
      return { res: await f(url, req), keyUsed };
    } catch {
      return { res: null, keyUsed };
    }
  };
  if (!isDesktop(target)) return send(target.address + path, () => init, false);
  const { key } = target.pairing;
  const bound = init.signal ?? AbortSignal.timeout(SEND_TIMEOUT_MS);
  const tried = contactPort({ ...target, found: asFound(target.found) });
  const at = await locate(key, tried, bound, f);
  // A refusal is searched past too: anything on the port can say 'unavailable'. It stands only if nothing proves.
  if (at.port === null) {
    const { own, hit } = at;
    const refusal = own.refusal ?? hit.refusal;
    return unproved(own.why === 'mismatch' || hit.mismatch ? 'mismatch' : refusal ? 'unavailable' : hit.timedOut ? 'timeout' : own.why, refusal);
  }
  const { port } = at;
  let found: Found | undefined;
  if (port !== tried) {
    found = { key, port };
    const again = await prove(key, port, bound, f);
    if (!again.ok) return unproved(again.why, again.refusal);
  }
  const sent = await send(`http://127.0.0.1:${port}${path}`, () => ({ ...init, headers: { ...plain(init.headers), [PAIRING_HEADER]: key } }), true);
  return { ...sent, ...(found && { found }) };
}

/** Why a request did not succeed, in the words the user sees; null for a 2xx. */
async function reasonOf(r: ApiResult): Promise<string | null> {
  if (r.res === null) return r.replaced ? TEXTS.replacedSend : TEXTS.unreachable;
  if (r.res.ok) return null;
  if (r.res.status === 403 && r.keyUsed) {
    try {
      const { message } = (await r.res.clone().json()) as { message?: unknown };
      if (message === 'pairing: key') return TEXTS.replacedSend; // the code was rotated after the proof
    } catch {
      // not a JSON object: an ordinary refusal
    }
  }
  return TEXTS.refused(r.res.status);
}

const postJobs = (target: Target, body: unknown, f: FetchLike): Promise<ApiResult> =>
  apiFetch(target, '/api/jobs', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body), signal: AbortSignal.timeout(SEND_TIMEOUT_MS) }, f);

/** `created`: the job the app made of it; absent when it had the link already. */
export async function sendLink(target: Target, url: string, f: FetchLike = fetch): Promise<SendResult & { created?: number; found?: Found; proofFailed?: ProofFailure }> {
  if (target.address === '') return { ok: false, reason: TEXTS.setAddress };
  const sent = await postJobs(target, { urls: [url] }, f);
  const found = sent.found && { found: sent.found };
  // Any 2xx is a check, including one that lists the url in `invalid` (user decision, Review Focus 3).
  const reason = await reasonOf(sent);
  const made = reason === null ? ((await sent.res!.clone().json().catch(() => null)) as Partial<CreateJobsResult> | null)?.created?.[0]?.id : undefined;
  return reason === null ? { ok: true, ...(typeof made === 'number' && { created: made }), ...found } : { ok: false, reason, ...found, ...(sent.proofFailed && { proofFailed: sent.proofFailed }) };
}

/**
 * Which of `urls` Job hunt already has, in any state; null when it cannot say, also when only a part failed. Not asked of a
 * desktop app: a paired key may not look up jobs.
 */
export async function lookUp(target: Target, urls: string[], f: FetchLike = fetch): Promise<string[] | null> {
  if (target.address === '' || isDesktop(target)) return null;
  const keyOf = (url: string): string => {
    const k = urlKey(url);
    return 'invalid' in k ? '' : k.key;
  };
  // One link per job: the app answers a second link to it (view and apply) only with `repeatedInBatch`.
  const byKey = new Map<string, string[]>();
  for (const url of urls) {
    const key = keyOf(url);
    if (key !== '') byKey.set(key, [...(byKey.get(key) ?? []), url]);
  }
  const jobs = [...byKey.values()].map(([url]) => stripTracking(url));
  const known: string[] = [];
  for (let i = 0; i < jobs.length; i += JOBS_BATCH_MAX) {
    const { res } = await postJobs(target, { urls: jobs.slice(i, i + JOBS_BATCH_MAX), dryRun: true }, f);
    try {
      if (!res?.ok) return null;
      const { duplicates, archived } = (await res.json()) as CreateJobsResult;
      for (const { url } of [...duplicates, ...archived]) known.push(...(byKey.get(keyOf(url)) ?? []));
    } catch {
      return null; // not the answer this extension knows
    }
  }
  return known;
}

/** The origin and pairing key (null without one) a rules list was fetched with. */
export type RulesSource = { origin: string; key: string | null };

export async function fetchRulesWith(target: Target, f: FetchLike = fetch): Promise<{ rules: unknown[] | null; found?: Found; used: RulesSource }> {
  if (target.address === '') return { rules: null, used: { origin: '', key: null } };
  const { res, keyUsed, found } = await apiFetch(target, '/api/job-link-rules', {}, f);
  let rules: unknown[] | null = null;
  try {
    const body: unknown = res?.ok ? await res.json() : null;
    if (Array.isArray(body)) rules = body;
  } catch {
    // a body that is not JSON is not a rule list
  }
  const used = { origin: target.address, key: keyUsed ? (target.pairing?.key ?? null) : null };
  return { rules, used, ...(found && { found }) };
}

export async function fetchRules(origin: string, f: FetchLike = fetch): Promise<unknown[] | null> {
  return (await fetchRulesWith({ address: origin }, f)).rules;
}

/**
 * The fill's three calls (fill/api.ts, which also says when none may go out); `rest` follows /api/fill. null: the app
 * was not reached.
 */
export async function fillFetch(target: Target, rest: string, init: RequestInit, f?: FetchLike): Promise<Response | null> {
  return (await apiFetch(target, `/api/fill${rest}`, init, f)).res;
}

// The rules come back with the result so the options page can store them from this one GET (Task 6).
export async function testApp(target: Target, f: FetchLike = fetch): Promise<TestResult & { found?: Found }> {
  if (target.address === '') return { ok: false, reason: TEXTS.setAddress, rules: null };
  const got = await fetchRulesWith(target, f);
  // Start where the rules call found the app, so it is not searched for twice.
  const sent = await postJobs(got.found ? { ...target, found: got.found } : target, { urls: [], dryRun: true }, f);
  const at = sent.found ?? got.found;
  const found = at && { found: at };
  const { rules } = got;
  const reason = await reasonOf(sent);
  return reason === null ? { ok: true, rules, ...found } : { ok: false, reason, rules, ...found };
}
