import { describe, expect, it, vi } from 'vitest';
import { fetchRules, SEND_TIMEOUT_MS, sendLink, testApp } from './send';
import type { FetchLike } from './send';
import { TEXTS } from './texts';

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
type Reply = { status: number; body?: unknown } | Error;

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

const ORIGIN = 'https://a.b:4200';
const JOB = 'https://boards.greenhouse.io/acme/jobs/1';

describe('sendLink', () => {
  it('sends exactly the documented request', async () => {
    const { f, calls } = fakeFetch([{ status: 201, body: { created: [JOB] } }]);
    await sendLink(ORIGIN, JOB, f);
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
    expect(await sendLink(ORIGIN, JOB, ok201.f)).toEqual({ ok: true });
    const ok200 = fakeFetch([{ status: 200, body: { created: [], invalid: [JOB] } }]);
    expect(await sendLink(ORIGIN, JOB, ok200.f)).toEqual({ ok: true });
  });

  it('reports a non-2xx with its status code', async () => {
    const refused = fakeFetch([{ status: 403, body: { error: 'nope' } }]);
    expect(await sendLink(ORIGIN, JOB, refused.f)).toEqual({ ok: false, reason: TEXTS.refused(403) });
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
      sendLink(ORIGIN, JOB, hang),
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
      await sendLink(ORIGIN, JOB, fakeFetch([{ status: 201 }]).f);
      expect(spy.mock.calls, 'the POST must arm exactly one signal, bounded by SEND_TIMEOUT_MS').toEqual([[SEND_TIMEOUT_MS]]);
    } finally {
      spy.mockRestore();
    }
  });

  it('reports a network error as unreachable', async () => {
    const down = fakeFetch([new Error('connection refused')]);
    expect(await sendLink(ORIGIN, JOB, down.f)).toEqual({ ok: false, reason: TEXTS.unreachable });
  });

  it('does not call fetch at all when the address is not set', async () => {
    const { f, calls } = fakeFetch([{ status: 201 }]);
    expect(await sendLink('', JOB, f)).toEqual({ ok: false, reason: TEXTS.setAddress });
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
    const result = await testApp(ORIGIN, f);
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
    expect(await testApp(ORIGIN, f)).toEqual({
      ok: false,
      reason: TEXTS.refused(403),
      rules: [{ id: 'greenhouse', pattern: {} }],
    });
  });

  it('does nothing when the address is not set', async () => {
    const { f, calls } = fakeFetch([{ status: 201 }]);
    expect(await testApp('', f)).toEqual({ ok: false, reason: TEXTS.setAddress, rules: null });
    expect(calls).toHaveLength(0);
  });
});