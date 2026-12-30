import { describe, expect, it, vi } from 'vitest';
import { deleteFill, getFill, postFill, POST_TIMEOUT_MS } from './api';

const ORIGIN = 'http://127.0.0.1:9';
const APP = { address: ORIGIN };
/** The same address, paired: the desktop app. */
const DESKTOP = { address: ORIGIN, pairing: { port: 9, key: 'k'.repeat(43) } };
const REPLY = { id: 'r1', job: null, items: [] };
const answer = (status: number, body: unknown = REPLY) => vi.fn(async () => new Response(status === 204 ? null : JSON.stringify(body), { status }));
/** Answers after `after` ms unless the caller gives up first, as a real fetch does. */
const slow = (after: number) => (_url: string, init?: RequestInit) =>
  new Promise<Response>((resolve, reject) => {
    const t = setTimeout(() => resolve(new Response(JSON.stringify(REPLY))), after);
    init?.signal?.addEventListener('abort', () => { clearTimeout(t); reject(init.signal!.reason); });
  });

describe('postFill', () => {
  it('posts the body with the header the app requires', async () => {
    const f = answer(200);
    expect(await postFill(APP, { pageUrl: 'u', fields: [] }, { f })).toEqual({ ok: true, reply: REPLY });
    expect(f).toHaveBeenCalledWith(`${ORIGIN}/api/fill`, expect.objectContaining({
      method: 'POST', body: '{"pageUrl":"u","fields":[]}', headers: { 'content-type': 'application/json', 'x-job-hunt': '1' },
    }));
  });

  it.each([
    [404, {}, { ok: false, why: 'old-app' }],
    [409, { message: 'Too many forms at once.' }, { ok: false, why: 'busy', text: 'Too many forms at once.' }],
    [409, {}, { ok: false, why: 'busy' }],
    [500, REPLY, { ok: false, why: 'failed' }],
    [200, { id: 'r1' }, { ok: false, why: 'failed' }],
    [200, { items: [] }, { ok: false, why: 'failed' }],
    [200, null, { ok: false, why: 'failed' }],
  ])('%i %j', async (status, body, want) => expect(await postFill(APP, {}, { f: answer(status, body) })).toEqual(want));

  it('no address makes no request; a refused connection is offline', async () => {
    const f = answer(200);
    expect(await postFill({ address: '' }, {}, { f })).toEqual({ ok: false, why: 'no-address' });
    expect(f).not.toHaveBeenCalled();
    expect(await postFill(APP, {}, { f: () => Promise.reject(new TypeError('refused')) })).toEqual({ ok: false, why: 'offline' });
  });

  it('gives up on a slow app, and waits for one inside the bound', async () => {
    expect(await postFill(APP, {}, { f: slow(200), ms: 20 })).toEqual({ ok: false, why: 'offline' });
    expect(await postFill(APP, {}, { f: slow(20), ms: 500 })).toEqual({ ok: true, reply: REPLY });
    expect(POST_TIMEOUT_MS).toBeLessThan(30_000);
  });
});

describe('getFill and deleteFill', () => {
  it('reads one run, id encoded, never longer than asked', async () => {
    const f = answer(200);
    expect(await getFill(APP, 'a/b', { f })).toEqual(REPLY);
    expect(f).toHaveBeenCalledWith(`${ORIGIN}/api/fill/a%2Fb`, expect.objectContaining({ method: 'GET' }));
    expect(await getFill(APP, 'a', { f: slow(200), ms: 20 })).toBe('failed');
  });

  it.each([[404, 'gone'], [500, 'failed']])('%i is %s', async (status, want) => expect(await getFill(APP, 'a', { f: answer(status) })).toBe(want));

  it('a reply of another shape is failed', async () => expect(await getFill(APP, 'a', { f: answer(200, {}) })).toBe('failed'));

  it('deletes with the header, and does not throw', async () => {
    const f = answer(204);
    await deleteFill(APP, 'a', { f });
    expect(f).toHaveBeenCalledWith(`${ORIGIN}/api/fill/a`, expect.objectContaining({ method: 'DELETE', headers: expect.objectContaining({ 'x-job-hunt': '1' }) }));
    await expect(deleteFill(APP, 'a', { f: () => Promise.reject(new Error('down')) })).resolves.toBeUndefined();
  });
});

describe('a paired desktop app', () => {
  it('gets no fill request of any of the three', async () => {
    const f = answer(200);
    expect(await postFill(DESKTOP, {}, { f })).toEqual({ ok: false, why: 'desktop' });
    expect(await getFill(DESKTOP, 'a', { f })).toBe('failed');
    await deleteFill(DESKTOP, 'a', { f });
    expect(f).not.toHaveBeenCalled();
  });

  it('a code for another port is not this address: the web app is asked, and no key goes out', async () => {
    const f = answer(200);
    await postFill({ address: ORIGIN, pairing: { port: 10, key: 'k'.repeat(43) } }, {}, { f });
    expect(f).toHaveBeenCalledWith(`${ORIGIN}/api/fill`, expect.objectContaining({ headers: { 'content-type': 'application/json', 'x-job-hunt': '1' }, redirect: 'error' }));
  });
});
