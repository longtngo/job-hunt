import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { PAIRING_NONCE_RE, PAIRING_PORTS } from '@jh/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  apiFetch,
  asFound,
  asPairing,
  contactPort,
  desktopPort,
  fetchRules,
  fetchRulesWith,
  isDesktop,
  newNonce,
  parsePairingCode,
  PROBE_MS,
  proofOf,
  SEND_TIMEOUT_MS,
  lookUp, sendLink,
  testApp,
} from './send';
import type { FetchLike, Found, Target } from './send';
import { nodeProof } from '../test/proof';
import { TEXTS } from './texts';

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
type Reply = { status: number; body?: unknown } | Error;

type Req = { url: string; port: number; path: string; method: string; headers: Record<string, string>; redirect?: RequestRedirect; signal?: AbortSignal | null; body?: unknown };
type Answer = { status: number; body?: unknown } | 'hang';
type Listener = (r: Req) => Answer;
/** Ports with no listener refuse the connection; 'hang' never answers until the signal aborts, and, like real fetch,
 * rejects at once when the signal is already aborted (an `abort` event never fires for a signal that is born aborted,
 * e.g. `AbortSignal.any` over an aborted caller signal). */
function net(listeners: Record<number, Listener>) {
  const calls: Req[] = [];
  const f: FetchLike = (url, init) => {
    const u = new URL(url);
    const r: Req = { url, port: Number(u.port), path: u.pathname, method: init?.method ?? 'GET', headers: Object.fromEntries(new Headers(init?.headers)), redirect: init?.redirect, signal: init?.signal, body: init?.body };
    calls.push(r);
    const l = listeners[r.port];
    if (!l) return Promise.reject(new TypeError('Failed to fetch'));
    const a = l(r);
    if (a === 'hang') {
      if (init?.signal?.aborted) return Promise.reject(init.signal.reason);
      return new Promise((_ok, no) => init?.signal?.addEventListener('abort', () => no(init.signal?.reason)));
    }
    return Promise.resolve(new Response(JSON.stringify(a.body ?? {}), { status: a.status }));
  };
  return { f, calls, listeners };
}

/** A fetch stand-in that records every call and answers from a queue. */
function fakeFetch(replies: Reply[]): { f: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  let i = 0;
  const f: FetchLike = async (url, init) => {
    calls.push({
      url,
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? init.body : '',
    });
    const reply = replies[Math.min(i, replies.length - 1)] as Reply;
    i += 1;
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status });
  };
  return { f, calls };
}

/** The i-th recorded call; a missing one throws at the first property read. */
const nth = <T>(list: T[], i: number): T => list[i] as T;

const ORIGIN = 'https://a.b:4200';
const JOB = 'https://boards.greenhouse.io/acme/jobs/1';

describe('sendLink', () => {
  it('sends exactly the documented request', async () => {
    const { f, calls } = fakeFetch([{ status: 201, body: { created: [JOB] } }]);
    await sendLink({ address: ORIGIN }, JOB, f);
    expect(calls).toEqual([
      {
        url: `${ORIGIN}/api/jobs`,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-job-hunt': '1' },
        body: JSON.stringify({ urls: [JOB] }),
      },
    ]);
  });

  it('treats any 2xx as a check, including a 200 that lists the url as invalid', async () => {
    // Review Focus 3: the user sees a check even when the app answers 2xx with the link in `invalid`.
    const ok201 = fakeFetch([{ status: 201, body: { created: [JOB] } }]);
    expect(await sendLink({ address: ORIGIN }, JOB, ok201.f)).toEqual({ ok: true });
    const ok200 = fakeFetch([{ status: 200, body: { created: [], invalid: [JOB] } }]);
    expect(await sendLink({ address: ORIGIN }, JOB, ok200.f)).toEqual({ ok: true });
  });

  it('reports a non-2xx with its status code', async () => {
    const refused = fakeFetch([{ status: 403, body: { error: 'nope' } }]);
    expect(await sendLink({ address: ORIGIN }, JOB, refused.f)).toEqual({ ok: false, reason: TEXTS.refused(403) });
    expect(TEXTS.refused(403)).toBe('Job hunt refused the link (HTTP 403)');
  });

  it('bounds the POST with an abort signal, and a timed-out POST is unreachable', async () => {
    // Invariant 6: an app that accepts the connection and never answers must still end in an X.
    let signal: AbortSignal | null | undefined;
    const hang: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        signal = init?.signal;
        if (!signal) return; // no bound: this promise never settles, and the timeout below is the red
        signal.addEventListener('abort', () => reject(signal?.reason));
      });
    const result = await Promise.race([
      sendLink({ address: ORIGIN }, JOB, hang),
      new Promise((resolve) => setTimeout(() => resolve('still pending'), SEND_TIMEOUT_MS + 2_000)),
    ]);
    expect(signal, 'the POST carries no abort signal, so a hung app spins forever').toBeInstanceOf(AbortSignal);
    expect(result).toEqual({ ok: false, reason: TEXTS.unreachable });
  }, SEND_TIMEOUT_MS + 5_000);

  it('arms the abort signal with exactly SEND_TIMEOUT_MS', async () => {
    // The arm above would stay green with any shorter bound (`AbortSignal.timeout(1_000)` passes it), because it only
    // waits for the abort. This one reads the number handed to the signal.
    const spy = vi.spyOn(AbortSignal, 'timeout');
    try {
      await sendLink({ address: ORIGIN }, JOB, fakeFetch([{ status: 201 }]).f);
      expect(spy.mock.calls, 'the POST must arm exactly one signal, bounded by SEND_TIMEOUT_MS').toEqual([[SEND_TIMEOUT_MS]]);
    } finally {
      spy.mockRestore();
    }
  });

  it('reports a network error as unreachable', async () => {
    const down = fakeFetch([new Error('connection refused')]);
    expect(await sendLink({ address: ORIGIN }, JOB, down.f)).toEqual({ ok: false, reason: TEXTS.unreachable });
  });

  it('does not call fetch at all when the address is not set', async () => {
    const { f, calls } = fakeFetch([{ status: 201 }]);
    expect(await sendLink({ address: '' }, JOB, f)).toEqual({ ok: false, reason: TEXTS.setAddress });
    expect(calls).toHaveLength(0);
  });
});

describe('fetchRules', () => {
  it('returns the list, or null on any failure', async () => {
    const good = fakeFetch([{ status: 200, body: [{ id: 'greenhouse', pattern: {} }] }]);
    expect(await fetchRules(ORIGIN, good.f)).toEqual([{ id: 'greenhouse', pattern: {} }]);
    expect(good.calls[0]?.url).toBe(`${ORIGIN}/api/job-link-rules`);

    expect(await fetchRules(ORIGIN, fakeFetch([{ status: 500 }]).f)).toBeNull();
    expect(await fetchRules(ORIGIN, fakeFetch([new Error('down')]).f)).toBeNull();
    // A 200 whose body is not an array is not a rule list.
    expect(await fetchRules(ORIGIN, fakeFetch([{ status: 200, body: { id: 'x' } }]).f)).toBeNull();
    expect(await fetchRules('', fakeFetch([{ status: 200, body: [] }]).f)).toBeNull();
  });
});

describe('testApp', () => {
  it('makes the two requests in order, the second a dry run', async () => {
    const { f, calls } = fakeFetch([
      { status: 200, body: [{ id: 'greenhouse', pattern: {} }] },
      { status: 201, body: { created: [] } },
    ]);
    const result = await testApp({ address: ORIGIN }, f);
    expect(result.ok).toBe(true);
    expect(result.rules).toEqual([{ id: 'greenhouse', pattern: {} }]);
    expect(calls.map((c) => c.url)).toEqual([`${ORIGIN}/api/job-link-rules`, `${ORIGIN}/api/jobs`]);
    expect(calls[1]?.method).toBe('POST');
    expect(calls[1]?.body).toBe(JSON.stringify({ urls: [], dryRun: true }));
    expect(calls[1]?.headers).toEqual({ 'content-type': 'application/json', 'x-job-hunt': '1' });
  });

  it('reports the refusal and still hands back whatever rules arrived', async () => {
    const { f } = fakeFetch([
      { status: 200, body: [{ id: 'greenhouse', pattern: {} }] },
      { status: 403, body: {} },
    ]);
    expect(await testApp({ address: ORIGIN }, f)).toEqual({
      ok: false,
      reason: TEXTS.refused(403),
      rules: [{ id: 'greenhouse', pattern: {} }],
    });
  });

  it('does nothing when the address is not set', async () => {
    const { f, calls } = fakeFetch([{ status: 201 }]);
    expect(await testApp({ address: '' }, f)).toEqual({ ok: false, reason: TEXTS.setAddress, rules: null });
    expect(calls).toHaveLength(0);
  });
});

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
const KEY2 = 'B'.repeat(43);

describe('lookUp', () => {
  const view = 'https://jobs.lever.co/acme/1?utm_source=x';
  const apply = 'https://jobs.lever.co/acme/1/apply';
  const other = 'https://jobs.lever.co/acme/2';
  const closed = 'https://jobs.lever.co/acme/3';
  const none = { created: [], new: [], duplicates: [], archived: [], invalid: [], repeatedInBatch: [] };

  it('asks once per job, as a dry run without tracking, and answers every link of a known job', async () => {
    const { f, calls } = fakeFetch([{ status: 201, body: { ...none, new: [other], duplicates: [{ url: 'https://jobs.lever.co/acme/1', id: 7, status: 'done' }], archived: [{ url: closed, id: 8, archivedAt: '' }] } }]);
    expect(await lookUp({ address: ORIGIN }, [view, other, apply, closed], f)).toEqual([view, apply, closed]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/1', other, closed], dryRun: true }));
  });

  it('asks 50 jobs at a time, one call after the other, and one failed call makes the whole answer unsure', async () => {
    const urls = Array.from({ length: 120 }, (_, i) => `https://jobs.lever.co/acme/n${i}`);
    const hit = (url: string) => ({ status: 201, body: { ...none, duplicates: [{ url, id: 1, status: 'applied' }] } });
    const { f, calls } = fakeFetch([hit(`${urls[0]}`), hit(`${urls[50]}`), hit(`${urls[119]}`)]);
    expect(await lookUp({ address: ORIGIN }, urls, f)).toEqual([urls[0], urls[50], urls[119]]);
    expect(calls.map((c) => (JSON.parse(c.body) as { urls: string[] }).urls.length)).toEqual([50, 50, 20]);
    expect(await lookUp({ address: ORIGIN }, urls, fakeFetch([hit(`${urls[0]}`), new Error('down')]).f)).toBeNull();
  });

  it('says it cannot tell: app off, refused, or an answer without the lists', async () => {
    for (const reply of [new Error('down'), { status: 500, body: none }, { status: 201, body: {} }]) {
      expect(await lookUp({ address: ORIGIN }, [other], fakeFetch([reply]).f)).toBeNull();
    }
  });

  it('asks nothing without an address, or of a desktop app', async () => {
    const { f, calls } = fakeFetch([{ status: 201, body: none }]);
    expect(await lookUp({ address: '' }, [other], f)).toBeNull();
    expect(await lookUp({ address: 'http://127.0.0.1:27481', pairing: { port: 27481, key: KEY } }, [other], f)).toBeNull();
    expect(await lookUp({ address: ORIGIN }, ['https://www.linkedin.com/feed/'], f)).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe('pairing primitives', () => {
  it('parsePairingCode trims and checks shape and port', () => {
    expect(parsePairingCode(`  jh1-27481-${KEY}\n`)).toEqual({ port: 27481, key: KEY });
    expect(parsePairingCode(`jh1-1-${KEY}`)).toEqual({ port: 1, key: KEY });
    expect(parsePairingCode(`jh1-65535-${KEY}`)).toEqual({ port: 65535, key: KEY });
    for (const t of [`jh1-0-${KEY}`, `jh1-65536-${KEY}`, `jh1-27481-${KEY.slice(1)}`, `jh1-27481-${KEY}A`, `jh1-27481-${KEY} x`, 'Senior Android Engineer', '']) expect(parsePairingCode(t)).toBeNull();
    for (const c of [' ', '\n', '$', '|', '[', '*']) expect(parsePairingCode(`jh1-27481-${KEY.slice(0, 20)}${c}${KEY.slice(21)}`)).toBeNull();
    expect(parsePairingCode(`-jh1-27481-${KEY}`)).toBeNull();
  });
  it('desktopPort: only http://127.0.0.1:<port> with no path or credentials', () => {
    expect(desktopPort('http://127.0.0.1:27481')).toBe(27481);
    expect(desktopPort('http://127.0.0.1:27481/')).toBe(27481);
    for (const a of ['https://127.0.0.1:27481', 'http://localhost:27481', 'http://u:p@127.0.0.1:27481', 'http://u@127.0.0.1:27481', 'http://:p@127.0.0.1:27481', 'http://127.0.0.1:27481/x', 'http://127.0.0.1', 'http://127.0.0.1:0', 'http://0x7f.1:27481x', 'http://127.0.0.1:27481?a=1', 'http://127.0.0.1:27481/#a', '', 'nonsense']) expect(desktopPort(a), a).toBeNull();
  });
  it('asPairing and asFound accept only an integer port 1-65535 and a well-formed key', () => {
    for (const as of [asPairing, asFound]) {
      expect(as({ port: 1, key: KEY, extra: 'x' })).toStrictEqual({ port: 1, key: KEY });
      expect(as({ port: 65535, key: KEY })).toStrictEqual({ port: 65535, key: KEY });
      for (const v of [undefined, null, 'x', 27481, {}, { port: 27481 }, { key: KEY }, { port: 0, key: KEY }, { port: 65536, key: KEY }, { port: 1.5, key: KEY }, { port: '27481', key: KEY }, { port: 27481, key: KEY.slice(1) }, { port: 27481, key: [KEY] }]) expect(as(v), JSON.stringify(v)).toBeUndefined();
    }
  });
  it('desktop mode needs a well-formed pairing on the address port (Review Focus 1)', () => {
    const pairing = { port: 27481, key: KEY };
    expect(isDesktop({ address: 'http://127.0.0.1:27481', pairing })).toBe(true);
    expect(isDesktop({ address: 'http://127.0.0.1:4200', pairing })).toBe(false); // a dev server with a stale pairing stays web
    expect(isDesktop({ address: 'https://a.b', pairing })).toBe(false);
    expect(isDesktop({ address: 'http://127.0.0.1:27481', pairing: `jh1-27481-${KEY}` })).toBe(false); // the old probe's string
    expect(isDesktop({ address: 'http://127.0.0.1:27481', pairing: { port: '27481', key: KEY } })).toBe(false);
    expect(isDesktop({ address: 'http://127.0.0.1:27481', pairing: { port: 27481, key: 'short' } })).toBe(false); // right port, no usable key
    expect(isDesktop({ address: ['http://127.0.0.1:27481'], pairing })).toBe(false); // stored junk that stringifies to a good address
    expect(isDesktop({ pairing })).toBe(false);
  });
  it('contactPort follows found only while its key is the pairing key (I18)', () => {
    const t = { address: 'http://127.0.0.1:27481', pairing: { port: 27481, key: KEY } };
    expect(contactPort(t)).toBe(27481);
    expect(contactPort({ ...t, found: { key: KEY, port: 21863 } })).toBe(21863);
    expect(contactPort({ ...t, found: { key: 'B'.repeat(43), port: 21863 } })).toBe(27481);
  });
  it('contactPort takes only a target that has a pairing (checked by the typecheck target)', () => {
    // @ts-expect-error a Target without a pairing must be narrowed (isDesktop) before contactPort
    const bad = () => contactPort({ address: 'http://127.0.0.1:27481' } as Target);
    const narrowed = (t: Target) => (isDesktop(t) ? contactPort(t) : null);
    expect([typeof bad, narrowed({ address: 'http://127.0.0.1:27481', pairing: { port: 27481, key: KEY } }), narrowed({ address: 'https://a.b' })]).toEqual(['function', 27481, null]);
  });
  it('proofOf matches the shared known-answer vector (I23)', async () => {
    expect(await proofOf(KEY, 27481, '8PHy8_T19vf4-fr7_P3-_w')).toBe('1OBVgODLm7pfTe4rxa32TtZXi9XgRCTBL7DaESvHrf4');
  });
  it('newNonce is 22 unpadded base64url chars the API accepts, fresh each call', () => {
    const a = newNonce();
    expect([a.length, PAIRING_NONCE_RE.test(a)]).toEqual([22, true]);
    expect(newNonce()).not.toBe(a);
  });
  it('newNonce swaps both non-url base64 characters and drops the padding', () => {
    // 0xfb 0xff ... encodes as "+//7//v/..." in plain base64, so every replacement has something to replace.
    const spy = vi.spyOn(crypto, 'getRandomValues').mockImplementation((a) => {
      new Uint8Array((a as ArrayBufferView).buffer).forEach((_, i, b) => (b[i] = i % 2 ? 0xff : 0xfb));
      return a;
    });
    try {
      expect(newNonce()).toBe('-__7__v_-__7__v_-__7_w');
    } finally {
      spy.mockRestore();
    }
  });
  it("the shared port list is the desktop's FIXED_PORTS", () => {
    const src = readFileSync(new URL('../../desktop/src/port-store.ts', import.meta.url), 'utf8');
    const m = /export const FIXED_PORTS: readonly number\[\] = (\[[\d, ]+\]);/.exec(src);
    expect(m, 'FIXED_PORTS line not found in port-store.ts').not.toBeNull();
    expect([...PAIRING_PORTS]).toEqual(JSON.parse(m?.[1] ?? ''));
  });
});

/** The real app on `port`: proves with `key`, accepts only `key`. */
const app = (port: number, key: string): Listener => (r) => {
  const nonce = r.headers['x-job-hunt-pairing-challenge'];
  if (nonce) return { status: 200, body: { proof: nodeProof(key, port, nonce) } };
  if (r.headers['x-job-hunt-pairing'] !== key) return { status: 403, body: { statusCode: 403, message: 'pairing: key' } };
  return r.method === 'GET' ? { status: 200, body: [{ id: 'greenhouse', pattern: {} }] } : { status: 201, body: {} };
};
const squatter: Listener = (r) => ({ status: 200, body: r.method === 'GET' ? [] : {} });
const STORED = 5631; // not a fixed port
const desk = (port = STORED, key = KEY, found?: Found): Target => ({ address: `http://127.0.0.1:${port}`, pairing: { port, key }, ...(found && { found }) });
const withKey = (calls: Req[], key = KEY) => calls.filter((c) => c.headers['x-job-hunt-pairing'] === key);

describe('apiFetch', () => {
  it('desktop: a challenge with a fresh nonce and no key, then the request with the key; redirect error on both (I12, I21)', async () => {
    const n = net({ [STORED]: app(STORED, KEY) });
    const r = await apiFetch(desk(), '/api/jobs', { method: 'POST', headers: { 'x-job-hunt': '1' }, body: '{}' }, n.f);
    expect([r.res?.status, r.keyUsed]).toEqual([201, true]);
    expect(n.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/job-link-rules', 'POST /api/jobs']);
    expect(nth(n.calls, 0).headers['x-job-hunt-pairing']).toBeUndefined();
    expect(Object.keys(nth(n.calls, 0).headers)).toEqual(['x-job-hunt-pairing-challenge']);
    expect(PAIRING_NONCE_RE.test(nth(n.calls, 0).headers['x-job-hunt-pairing-challenge'] ?? '')).toBe(true);
    expect(nth(n.calls, 1).headers).toMatchObject({ 'x-job-hunt': '1', 'x-job-hunt-pairing': KEY });
    expect(nth(n.calls, 1).body).toBe('{}');
    expect(n.calls.every((c) => c.redirect === 'error')).toBe(true);
    await apiFetch(desk(), '/api/jobs', { method: 'POST' }, n.f);
    expect(nth(n.calls, 2).headers['x-job-hunt-pairing-challenge']).not.toBe(nth(n.calls, 0).headers['x-job-hunt-pairing-challenge']);
  });
  it('desktop: caller headers given as a Headers object survive, and cannot override the key or the redirect rule', async () => {
    const n = net({ [STORED]: app(STORED, KEY) });
    await apiFetch(desk(), '/api/jobs', { method: 'POST', headers: new Headers({ 'x-job-hunt': '1', 'X-Job-Hunt-Pairing': KEY2 }), redirect: 'follow' }, n.f);
    expect(nth(n.calls, 1).headers).toEqual({ 'x-job-hunt': '1', 'x-job-hunt-pairing': KEY });
    expect(nth(n.calls, 1).redirect).toBe('error');
  });
  it('web: one plain request, no pairing header - https, localhost, or a 127.0.0.1 port other than the pairing (I9, I19)', async () => {
    for (const address of ['https://a.b:4200', 'http://localhost:5631', 'http://127.0.0.1:4200']) {
      const seen: { url: string; headers: Record<string, string>; redirect?: RequestRedirect }[] = [];
      const f: FetchLike = (url, init) => (seen.push({ url, headers: Object.fromEntries(new Headers(init?.headers)), redirect: init?.redirect }), Promise.resolve(new Response('[]')));
      const r = await apiFetch({ address, pairing: { port: STORED, key: KEY } }, '/api/job-link-rules', {}, f);
      expect([r.res?.status, r.keyUsed]).toEqual([200, false]);
      expect(seen.map((s) => s.url)).toEqual([`${address}/api/job-link-rules`]);
      expect(nth(seen, 0).headers['x-job-hunt-pairing']).toBeUndefined();
      expect(nth(seen, 0).headers['x-job-hunt-pairing-challenge']).toBeUndefined();
      expect(nth(seen, 0).redirect).toBe('error');
    }
  });
  it('web: the init reaches fetch untouched, no probe timer is armed, and a throw is no response', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout');
    try {
      const seen: (RequestInit | undefined)[] = [];
      const headers = { 'x-job-hunt': '1' };
      await apiFetch({ address: ORIGIN }, '/api/jobs', { method: 'POST', headers, body: '{}' }, (_u, i) => (seen.push(i), Promise.resolve(new Response('{}'))));
      expect(seen).toEqual([{ method: 'POST', headers, body: '{}', redirect: 'error' }]);
      expect(nth(seen, 0)?.headers).toBe(headers);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    expect(await apiFetch({ address: ORIGIN }, '/api/jobs', {}, () => Promise.reject(new TypeError('down')))).toStrictEqual({ res: null, keyUsed: false });
  });
  it('a listener that answers 200 to everything never sees the key (I12)', async () => {
    const n = net({ [STORED]: squatter });
    const r = await apiFetch(desk(), '/api/jobs', { method: 'POST' }, n.f);
    expect(r).toStrictEqual({ res: null, keyUsed: false, proofFailed: 'refused' });
    expect(withKey(n.calls)).toEqual([]);
  });
  it('a proof made for another port (a relay to the real app) is rejected (I13)', async () => {
    const relay: Listener = (r) => ({ status: 200, body: { proof: nodeProof(KEY, 27481, r.headers['x-job-hunt-pairing-challenge'] ?? '') } });
    const n = net({ [STORED]: relay });
    expect(await apiFetch(desk(), '/api/jobs', { method: 'POST' }, n.f)).toStrictEqual({ res: null, keyUsed: false, replaced: true, proofFailed: 'mismatch' });
    expect(withKey(n.calls)).toEqual([]);
  });
  it('only a 200 with the right proof passes; only a well-formed wrong proof says replaced', async () => {
    const right = (r: Req) => nodeProof(KEY, STORED, r.headers['x-job-hunt-pairing-challenge'] ?? '');
    const down: [string, Listener][] = [
      ['201 with the right proof', (r) => ({ status: 201, body: { proof: right(r) } })],
      ['500 with a wrong proof', () => ({ status: 500, body: { proof: KEY2 } })],
      ['short proof', () => ({ status: 200, body: { proof: 'B'.repeat(42) } })],
      ['long proof', () => ({ status: 200, body: { proof: 'B'.repeat(44) } })],
      ['proof with a space', () => ({ status: 200, body: { proof: `${'B'.repeat(42)} ` } })],
      ['proof in a list', () => ({ status: 200, body: { proof: [KEY2] } })],
      ['null body', () => ({ status: 200, body: null })],
      ['403 for another reason', () => ({ status: 403, body: { message: 'pairing: key' } })],
      ['500 saying unavailable', () => ({ status: 500, body: { message: 'pairing: unavailable' } })],
    ];
    for (const [name, l] of down) {
      const n = net({ [STORED]: l });
      expect(await apiFetch(desk(), '/api/jobs', { method: 'POST' }, n.f), name).toStrictEqual({ res: null, keyUsed: false, proofFailed: 'refused' });
      expect(n.calls.filter((c) => c.port === STORED), name).toHaveLength(1);
      expect(withKey(n.calls), name).toEqual([]);
    }
  });
  it('proves again on every call: a listener swapped after one good call never gets the key (I12)', async () => {
    const n = net({ [STORED]: app(STORED, KEY) });
    await apiFetch(desk(), '/api/jobs', { method: 'POST' }, n.f);
    n.listeners[STORED] = squatter;
    const before = withKey(n.calls).length;
    await apiFetch(desk(), '/api/jobs', { method: 'POST' }, n.f);
    expect(before).toBe(1);
    expect(withKey(n.calls)).toHaveLength(before);
  });
  it("a 403 'pairing: unavailable' on the challenge comes back as the response, body unread, with no key sent", async () => {
    const n = net({ [STORED]: () => ({ status: 403, body: { statusCode: 403, message: 'pairing: unavailable' } }) });
    const r = await apiFetch(desk(), '/api/jobs', { method: 'POST' }, n.f);
    expect([r.res?.status, r.keyUsed]).toEqual([403, false]);
    expect(await r.res?.json()).toEqual({ statusCode: 403, message: 'pairing: unavailable' });
    expect(n.calls).toHaveLength(1 + PAIRING_PORTS.length); // nothing else proves, so the refusal stands
  });
  it('a refused connection is no response with no key; a key request that fails is keyUsed', async () => {
    expect(await apiFetch(desk(), '/api/jobs', {}, net({}).f)).toStrictEqual({ res: null, keyUsed: false, proofFailed: 'refused' });
    const n = net({ [STORED]: app(STORED, KEY) });
    const f: FetchLike = (url, init) => (new Headers(init?.headers).has('x-job-hunt-pairing') ? Promise.reject(new TypeError('gone')) : n.f(url, init));
    expect(await apiFetch(desk(), '/api/jobs', { method: 'POST' }, f)).toStrictEqual({ res: null, keyUsed: true });
  });
  it('contacts the found port while its key is the pairing key, and ignores a found that is not well formed (I18)', async () => {
    const n = net({ [STORED]: app(STORED, KEY), 21863: app(21863, KEY) });
    expect((await apiFetch(desk(STORED, KEY, { key: KEY, port: 21863 }), '/api/jobs', { method: 'POST' }, n.f)).keyUsed).toBe(true);
    expect(n.calls.map((c) => c.port)).toEqual([21863, 21863]);
    // Stored junk: interpolated into the URL, the first of these would name another host.
    for (const port of ['80@evil.example', '21863', 0, 65536]) {
      n.calls.length = 0;
      await apiFetch(desk(STORED, KEY, { key: KEY, port: port as number }), '/api/jobs', { method: 'POST' }, n.f);
      expect(n.calls.map((c) => c.url), String(port)).toEqual([`http://127.0.0.1:${STORED}/api/job-link-rules`, `http://127.0.0.1:${STORED}/api/jobs`]);
    }
  });
  it('builds desktop URLs from the port, never from the stored string', async () => {
    const n = net({ [STORED]: app(STORED, KEY) });
    await apiFetch({ ...desk(), address: `HTTP://127.1:${STORED}/?` }, '/api/jobs', { method: 'POST' }, n.f);
    expect(n.calls.map((c) => c.url)).toEqual([`http://127.0.0.1:${STORED}/api/job-link-rules`, `http://127.0.0.1:${STORED}/api/jobs`]);
  });
  it('gives the stored-port challenge SEND_TIMEOUT_MS when the caller has no signal, and each discovery probe PROBE_MS', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout');
    try {
      const n = net({ [STORED]: () => 'hang' });
      const started = Date.now();
      const r = await Promise.race([apiFetch(desk(), '/api/jobs', {}, n.f), new Promise((ok) => setTimeout(() => ok('still pending'), SEND_TIMEOUT_MS + 2_000))]);
      expect(r).toStrictEqual({ res: null, keyUsed: false, proofFailed: 'timeout' });
      expect(Date.now() - started).toBeGreaterThanOrEqual(SEND_TIMEOUT_MS - 50);
      expect(spy.mock.calls).toEqual([[SEND_TIMEOUT_MS], ...PAIRING_PORTS.map(() => [PROBE_MS])]); // the stored port, then discovery
      expect(PROBE_MS).toBe(2_000);
    } finally {
      spy.mockRestore();
    }
  }, SEND_TIMEOUT_MS + 5_000);
  it("the caller's signal also ends the challenge, and goes with the key request", async () => {
    const n = net({ [STORED]: () => 'hang' });
    const started = Date.now();
    expect(await apiFetch(desk(), '/api/jobs', { signal: AbortSignal.abort() }, n.f)).toStrictEqual({ res: null, keyUsed: false, proofFailed: 'timeout' });
    expect(Date.now() - started).toBeLessThan(PROBE_MS / 2);
    const ok = net({ [STORED]: app(STORED, KEY) });
    const signal = new AbortController().signal;
    await apiFetch(desk(), '/api/jobs', { method: 'POST', signal }, ok.f);
    expect(nth(ok.calls, 1).signal).toBe(signal);
  });
  it('a real redirect on the key request is refused and the redirect target sees nothing (I21)', async () => {
    const seen: string[] = [];
    const listen = (s: Server) => new Promise<number>((ok) => s.listen(0, '127.0.0.1', () => ok((s.address() as { port: number }).port)));
    const target = createServer((req, res) => { seen.push(JSON.stringify(req.headers)); res.end('{}'); });
    const tport = await listen(target);
    let port = 0;
    let redirected = 0;
    const appSrv = createServer((req, res) => {
      const nonce = req.headers['x-job-hunt-pairing-challenge'];
      if (typeof nonce === 'string') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ proof: nodeProof(KEY, port, nonce) })); return; }
      redirected += 1;
      res.writeHead(307, { location: `http://127.0.0.1:${tport}/api/jobs` }); res.end();
    });
    port = await listen(appSrv);
    try {
      const r = await apiFetch(desk(port), '/api/jobs', { method: 'POST', body: '{}' }, fetch);
      expect(r).toStrictEqual({ res: null, keyUsed: true });
      expect(redirected).toBe(1);
      expect(seen).toEqual([]);
    } finally { appSrv.close(); target.close(); }
  });
});

const [F1, F2, F3] = PAIRING_PORTS as [number, number, number];
const hang: Listener = () => 'hang';
const allHang = () => Object.fromEntries(PAIRING_PORTS.map((p) => [p, hang]));
/** Proves like the real app, then answers every keyed request with `answer`. */
const proves = (port: number, answer: Listener): Listener => (r) => (r.headers['x-job-hunt-pairing-challenge'] ? app(port, KEY)(r) : answer(r));
const URL_OF = (port: number) => `http://127.0.0.1:${port}`;
const RULES = [{ id: 'greenhouse', pattern: {} }];

describe('discovery and outcomes', () => {
  it('stored port refused: finds the app on a fixed port, sends there once, returns found; the stored port saw no key (I9)', async () => {
    const n = net({ [F2]: app(F2, KEY) });
    const r = await sendLink(desk(), JOB, n.f);
    expect(r).toEqual({ ok: true, found: { key: KEY, port: F2 } });
    expect(withKey(n.calls).map((c) => c.port)).toEqual([F2]);
    expect(n.calls.filter((c) => c.port === STORED).every((c) => c.headers['x-job-hunt-pairing'] === undefined)).toBe(true);
  });
  it('a squatter that hangs on the stored port: discovery starts after PROBE_MS, finds the app, and the squatter gets no key (I9)', async () => {
    const n = net({ [STORED]: hang, [F1]: app(F1, KEY) });
    const at: [number, number][] = [];
    const t0 = Date.now();
    const f: FetchLike = (url, init) => (at.push([Number(new URL(url).port), Date.now() - t0]), n.f(url, init));
    expect(await sendLink(desk(), JOB, f)).toEqual({ ok: true, found: { key: KEY, port: F1 } });
    expect(Date.now() - t0).toBeLessThan(4_500);
    expect(at.find(([port]) => port !== STORED)?.[1], 'discovery did not wait for the stored port').toBeGreaterThanOrEqual(PROBE_MS - 50);
    expect(withKey(n.calls).map((c) => c.port)).toEqual([F1]);
  });
  it('a slow but real app on the stored port is sent to, while discovery is still out, with nothing found', async () => {
    const n = net({ [STORED]: app(STORED, KEY), ...allHang() });
    const f: FetchLike = async (url, init) => {
      if (Number(new URL(url).port) === STORED && new Headers(init?.headers).has('x-job-hunt-pairing-challenge')) {
        await new Promise<void>((ok, no) => {
          setTimeout(ok, PROBE_MS + 500);
          init?.signal?.addEventListener('abort', () => no(init.signal?.reason));
        });
      }
      return n.f(url, init);
    };
    const t0 = Date.now();
    expect(await sendLink(desk(), JOB, f)).toStrictEqual({ ok: true });
    expect(Date.now() - t0).toBeLessThan(2 * PROBE_MS - 500); // not held until discovery gives up
    expect(withKey(n.calls).map((c) => `${c.method} ${c.port}`)).toEqual([`POST ${STORED}`]);
  }, 10_000);
  it('nothing listening anywhere fails at once', async () => {
    const t0 = Date.now();
    expect(await sendLink(desk(), JOB, net({}).f)).toEqual({ ok: false, reason: TEXTS.unreachable, proofFailed: 'refused' });
    expect(Date.now() - t0).toBeLessThan(PROBE_MS / 2);
  });
  it('every port hangs: the send ends at SEND_TIMEOUT_MS, unreachable', async () => {
    const n = net({ [STORED]: hang, ...allHang() });
    const t0 = Date.now();
    expect(await sendLink(desk(), JOB, n.f)).toEqual({ ok: false, reason: TEXTS.unreachable, proofFailed: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(SEND_TIMEOUT_MS + 1_500);
  }, SEND_TIMEOUT_MS + 5_000);
  it('one hanging port and one impostor do not delay or block the app on another fixed port', async () => {
    const n = net({ [F1]: hang, [F2]: app(F2, KEY2), [F3]: app(F3, KEY) });
    const t0 = Date.now();
    expect(await sendLink(desk(), JOB, n.f)).toEqual({ ok: true, found: { key: KEY, port: F3 } });
    expect(Date.now() - t0).toBeLessThan(PROBE_MS / 2);
    expect(withKey(n.calls).map((c) => c.port)).toEqual([F3]);
  });
  it('discovery skips the port just tried', async () => {
    const n = net({});
    await sendLink(desk(F1), JOB, n.f);
    expect(n.calls.filter((c) => c.port === F1)).toHaveLength(1);
    expect(new Set(n.calls.map((c) => c.port)).size).toBe(10);
  });
  it('proves again at the found port: a listener swapped after discovery never gets the key', async () => {
    const swaps: [Listener, object][] = [
      [squatter, { res: null, keyUsed: false, proofFailed: 'refused' }],
      [app(F1, KEY2), { res: null, keyUsed: false, replaced: true, proofFailed: 'mismatch' }],
    ];
    for (const [after, expected] of swaps) {
      let asked = 0;
      const n = net({ [F1]: (r) => (asked++ ? after(r) : app(F1, KEY)(r)) });
      expect(await apiFetch(desk(), '/api/jobs', { method: 'POST' }, n.f)).toStrictEqual(expected);
      expect(withKey(n.calls)).toEqual([]);
      expect(n.calls.filter((c) => c.port === F1)).toHaveLength(2);
    }
  });
  it('a send that fails at the found port still reports found', async () => {
    const n = net({ [F1]: app(F1, KEY) });
    const f: FetchLike = (url, init) => (new Headers(init?.headers).has('x-job-hunt-pairing') ? Promise.reject(new TypeError('gone')) : n.f(url, init));
    expect(await apiFetch(desk(), '/api/jobs', { method: 'POST' }, f)).toStrictEqual({ res: null, keyUsed: true, found: { key: KEY, port: F1 } });
  });
  it('a found hint for the current key is the port contacted; one for an old key is ignored (I18)', async () => {
    const n = net({ [F2]: app(F2, KEY) });
    await sendLink(desk(STORED, KEY, { key: KEY, port: F2 }), JOB, n.f);
    expect(nth(n.calls, 0).port).toBe(F2);
    const m = net({ [STORED]: app(STORED, KEY) });
    await sendLink(desk(STORED, KEY, { key: KEY2, port: F2 }), JOB, m.f);
    expect(m.calls.map((c) => c.port)).toEqual([STORED, STORED]);
  });
  it('a proof-shaped answer that does not match (a rotated code) reads as replaced', async () => {
    const n = net({ [STORED]: app(STORED, KEY2) });
    expect(await sendLink(desk(), JOB, n.f)).toEqual({ ok: false, reason: TEXTS.replacedSend, proofFailed: 'mismatch' });
    expect(withKey(n.calls)).toEqual([]);
  });
  it('a mismatch seen only by discovery reads as replaced too', async () => {
    const n = net({ [F2]: app(F2, KEY2) });
    expect(await sendLink(desk(), JOB, n.f)).toEqual({ ok: false, reason: TEXTS.replacedSend, proofFailed: 'mismatch' });
    expect(withKey(n.calls)).toEqual([]);
  });
  it("a rotation between the proof and the request (403 'pairing: key') reads as replaced", async () => {
    const n = net({ [STORED]: proves(STORED, () => ({ status: 403, body: { message: 'pairing: key' } })) });
    expect(await sendLink(desk(), JOB, n.f)).toEqual({ ok: false, reason: TEXTS.replacedSend });
  });
  it("other refusals keep today's text: 'pairing: route', a requestGuard 403, 'pairing: unavailable'", async () => {
    for (const message of ['pairing: route', 'Missing x-job-hunt header']) {
      const n = net({ [STORED]: proves(STORED, () => ({ status: 403, body: { message } })) });
      expect(await sendLink(desk(), JOB, n.f)).toEqual({ ok: false, reason: TEXTS.refused(403) });
    }
    const u = net({ [STORED]: () => ({ status: 403, body: { message: 'pairing: unavailable' } }) });
    expect(await sendLink(desk(), JOB, u.f)).toEqual({ ok: false, reason: TEXTS.refused(403), proofFailed: 'unavailable' });
  });
  it("replaced needs both a 403 and a key request: a 500, a keyless web 403 and a body that is not JSON stay 'refused'", async () => {
    const n = net({ [STORED]: proves(STORED, () => ({ status: 500, body: { message: 'pairing: key' } })) });
    expect(await sendLink(desk(), JOB, n.f)).toEqual({ ok: false, reason: TEXTS.refused(500) });
    const web = fakeFetch([{ status: 403, body: { message: 'pairing: key' } }]);
    expect(await sendLink({ address: ORIGIN }, JOB, web.f)).toEqual({ ok: false, reason: TEXTS.refused(403) });
    const m = net({ [STORED]: app(STORED, KEY) });
    const html: FetchLike = (url, init) => (new Headers(init?.headers).has('x-job-hunt-pairing') ? Promise.resolve(new Response('<html>', { status: 403 })) : m.f(url, init));
    expect(await sendLink(desk(), JOB, html)).toEqual({ ok: false, reason: TEXTS.refused(403) });
  });
  it("an older desktop (challenge 403 'Missing shell token') reads as not running", async () => {
    const n = net({ [STORED]: () => ({ status: 403, body: { message: 'Missing shell token' } }) });
    expect(await sendLink(desk(), JOB, n.f)).toEqual({ ok: false, reason: TEXTS.unreachable, proofFailed: 'refused' });
  });
  it('the caller signal bounds the whole call, discovery included', async () => {
    const n = net({ [STORED]: hang, ...allHang() });
    const t0 = Date.now();
    const r = await apiFetch(desk(), '/api/job-link-rules', { signal: AbortSignal.timeout(300) }, n.f);
    expect(r.res).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1_000);
  });
  it('an invalid caller header is no response in both modes, never a throw, and sends no key', async () => {
    const init = { headers: { 'bad header': 'x' } };
    const n = net({ [STORED]: app(STORED, KEY) });
    expect(await apiFetch(desk(), '/api/jobs', init, n.f)).toStrictEqual({ res: null, keyUsed: false });
    expect(withKey(n.calls)).toEqual([]);
    expect(await apiFetch({ address: URL_OF(STORED) }, '/api/jobs', init, n.f)).toStrictEqual({ res: null, keyUsed: false });
  });
  it('apiFetch writes no storage', async () => {
    const touch = vi.fn(() => { throw new Error('storage written'); });
    vi.stubGlobal('chrome', { storage: { local: { get: touch, set: touch, remove: touch } } });
    try { await apiFetch(desk(), '/api/job-link-rules', {}, net({ [F1]: app(F1, KEY) }).f); expect(touch).not.toHaveBeenCalled(); }
    finally { vi.unstubAllGlobals(); }
  });
  it('testApp after a move: the rules call finds the app, the dry-run POST goes straight there, and found comes back', async () => {
    const n = net({ [F2]: app(F2, KEY) });
    const r = await testApp(desk(), n.f);
    expect([r.ok, r.found]).toEqual([true, { key: KEY, port: F2 }]);
    expect(n.calls.filter((c) => c.port === STORED)).toHaveLength(1); // one challenge at the stored port, not two
    expect(withKey(n.calls).map((c) => `${c.method} ${c.port}`)).toEqual([`GET ${F2}`, `POST ${F2}`]);
  });
  it('testApp reports the found of the POST when the app moved after the rules call', async () => {
    for (const first of [STORED, F1]) {
      const n = net({});
      n.listeners[first] = proves(first, () => {
        delete n.listeners[first];
        n.listeners[F2] = app(F2, KEY);
        return { status: 200, body: RULES };
      });
      if (first === F1) n.listeners[F1] = n.listeners[first] as Listener; // moved twice: the newer port wins
      expect(await testApp(desk(), n.f)).toEqual({ ok: true, rules: RULES, found: { key: KEY, port: F2 } });
    }
  });
  it('testApp maps the reasons like sendLink', async () => {
    expect(await testApp(desk(), net({ [STORED]: app(STORED, KEY2) }).f)).toEqual({ ok: false, reason: TEXTS.replacedSend, rules: null });
  });
  it('an empty address still sends nothing, whatever the target', async () => {
    const n = net({ [STORED]: app(STORED, KEY) });
    expect(await fetchRulesWith({ address: '' }, n.f)).toEqual({ rules: null, used: { origin: '', key: null } });
    expect(n.calls).toEqual([]);
  });
  it('the app moved and cannot read its key: the refusal comes back, with no key sent (design 9)', async () => {
    const unavailable = (at: number): Listener => () => ({ status: 403, body: { message: 'pairing: unavailable', at } });
    // Two refusals and an impostor: the first refusal seen is kept, and the mismatch is still reported.
    const n = net({ [F1]: unavailable(F1), [F2]: unavailable(F2), [F3]: app(F3, KEY2) });
    const r = await apiFetch(desk(), '/api/jobs', { method: 'POST' }, n.f);
    expect([r.res?.status, r.keyUsed, r.replaced, r.found]).toEqual([403, false, true, undefined]);
    expect(await r.res?.json()).toEqual({ message: 'pairing: unavailable', at: F1 });
    expect(withKey(n.calls)).toEqual([]);
    expect(await sendLink(desk(), JOB, n.f)).toEqual({ ok: false, reason: TEXTS.refused(403), proofFailed: 'mismatch' });
    const alone = net({ [F2]: unavailable(F2) });
    const seen = await apiFetch(desk(), '/api/jobs', { method: 'POST' }, alone.f);
    expect(seen).not.toHaveProperty('replaced');
    expect(seen.proofFailed, 'a refusal seen only by discovery').toBe('unavailable');
    // A wrong proof on the tried port outranks a refusal elsewhere.
    const both = net({ [STORED]: app(STORED, KEY2), [F1]: unavailable(F1) });
    const r2 = await apiFetch(desk(), '/api/jobs', { method: 'POST' }, both.f);
    expect([r2.replaced, r2.proofFailed]).toEqual([true, 'mismatch']);
  });
  it('a refusal on one fixed port does not stop the app on another', async () => {
    const n = net({ [F1]: () => ({ status: 403, body: { message: 'pairing: unavailable' } }), [F3]: app(F3, KEY) });
    expect(await sendLink(desk(), JOB, n.f)).toEqual({ ok: true, found: { key: KEY, port: F3 } });
  });
  it('a moved app that is too slow for its probe reads as a timeout, not as the saved port refusing', async () => {
    const slow: Listener = () => 'hang'; // no answer within PROBE_MS
    expect(await sendLink(desk(), JOB, net({ [F1]: slow }).f)).toEqual({ ok: false, reason: TEXTS.unreachable, proofFailed: 'timeout' });
    expect(await sendLink(desk(), JOB, net({}).f)).toEqual({ ok: false, reason: TEXTS.unreachable, proofFailed: 'refused' });
    // A timeout outranks neither a refusal nor a mismatch.
    const unavailable: Listener = () => ({ status: 403, body: { message: 'pairing: unavailable' } });
    const [u, m] = await Promise.all([net({ [F1]: slow, [F2]: unavailable }), net({ [F1]: slow, [F2]: app(F2, KEY2) })].map((n) => sendLink(desk(), JOB, n.f)));
    expect([u?.proofFailed, m?.proofFailed]).toEqual(['unavailable', 'mismatch']);
  }, 3 * PROBE_MS);

  it("a fake 'unavailable' on the stored or found port does not stop the search for the app", async () => {
    const fake: Listener = () => ({ status: 403, body: { message: 'pairing: unavailable' } });
    for (const [at, target] of [[STORED, desk()], [F1, desk(STORED, KEY, { key: KEY, port: F1 })]] as const) {
      // A second squatter answers a wrong proof: it never gets the key.
      const n = net({ [at]: fake, [F2]: app(F2, KEY2), [F3]: app(F3, KEY) });
      expect(await sendLink(target, JOB, n.f), `${at}`).toEqual({ ok: true, found: { key: KEY, port: F3 } });
      expect(withKey(n.calls).map((c) => c.port)).toEqual([F3]);
      expect(n.calls.filter((c) => c.port === F2)).toHaveLength(1);
    }
  });
  it("a refusal on the tried port stands when nothing proves: a fake, or the app itself unable to read its key", async () => {
    const unavailable = (at: number): Listener => () => ({ status: 403, body: { message: 'pairing: unavailable', at } });
    for (const others of [{}, { [F1]: unavailable(F1), [F2]: app(F2, KEY2), [F3]: squatter }]) {
      const n = net({ [STORED]: unavailable(STORED), ...others });
      const r = await apiFetch(desk(), '/api/jobs', { method: 'POST' }, n.f);
      expect([r.res?.status, r.keyUsed, r.found]).toEqual([403, false, undefined]);
      expect(await r.res?.json()).toEqual({ message: 'pairing: unavailable', at: STORED }); // the tried port's own
      expect(withKey(n.calls)).toEqual([]);
      const proofFailed = F2 in others ? 'mismatch' : 'unavailable';
      expect(await sendLink(desk(), JOB, n.f)).toEqual({ ok: false, reason: TEXTS.refused(403), proofFailed });
    }
  });
  it('fetchRulesWith reports the key it used and what discovery found; web mode and a failed proof report no key', async () => {
    expect(await fetchRulesWith(desk(), net({ [STORED]: app(STORED, KEY) }).f)).toStrictEqual({ rules: RULES, used: { origin: URL_OF(STORED), key: KEY } });
    expect(await fetchRulesWith(desk(), net({ [F1]: app(F1, KEY) }).f)).toStrictEqual({ rules: RULES, used: { origin: URL_OF(STORED), key: KEY }, found: { key: KEY, port: F1 } });
    expect((await fetchRulesWith(desk(), net({}).f)).used).toEqual({ origin: URL_OF(STORED), key: null });
    const web = await fetchRulesWith({ address: ORIGIN, pairing: { port: STORED, key: KEY } }, fakeFetch([{ status: 200, body: [] }]).f);
    expect(web.used).toEqual({ origin: ORIGIN, key: null });
  });
  it('a list behind an error status, or a 200 that is not JSON, is not a rule list', async () => {
    expect(await fetchRules(ORIGIN, fakeFetch([{ status: 500, body: RULES }]).f)).toBeNull();
    expect(await fetchRules(ORIGIN, () => Promise.resolve(new Response('<html>')))).toBeNull();
  });
  it("every wrapper's requests refuse redirects", async () => {
    const n = net({ [STORED]: app(STORED, KEY) });
    await sendLink({ address: URL_OF(STORED) }, JOB, n.f);
    await fetchRules(URL_OF(STORED), n.f);
    await testApp({ address: URL_OF(STORED) }, n.f);
    expect(n.calls.map((c) => c.redirect)).toEqual(['error', 'error', 'error', 'error']);
  });
  it('the manifest asks for a Chrome that has AbortSignal.any', () => {
    const manifest = JSON.parse(readFileSync(new URL('../public/manifest.json', import.meta.url), 'utf8')) as Record<string, unknown>;
    expect(Number(manifest['minimum_chrome_version'])).toBeGreaterThanOrEqual(116);
  });
});
