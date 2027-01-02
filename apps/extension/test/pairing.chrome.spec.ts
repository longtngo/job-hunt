// Desktop pairing driven through the worker: what goes on the wire, and what is stored.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Route } from 'playwright';
import { evaluateInContentWorld, launchWithExtension, type Harness } from './harness';
import { nodeProof } from './proof';
import { PAIRING_PORTS } from '@jh/shared';
import { TEXTS } from '../src/texts';

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
const LINK = 'https://boards.greenhouse.io/acme/jobs/1234567890';
const MOVED = PAIRING_PORTS[0];

describe('desktop pairing in the worker (real Chrome)', () => {
  let h: Harness;
  let port: number;
  beforeAll(async () => {
    h = await launchWithExtension();
    port = Number(new URL(h.api.origin).port);
    // The rules fetch of the install may still be out, unpaired, and a refresh asked for meanwhile is that same fetch: it ends first.
    await h.worker.evaluate(() => (globalThis as unknown as { jhRefreshRules: () => Promise<unknown> }).jhRefreshRules());
  });
  afterAll(async () => { await h.close(); });
  const pair = async (apiKey: string | null) => {
    h.api.pairingKey = apiKey;
    await h.worker.evaluate((v) => chrome.storage.local.set(v), { address: h.api.origin, pairing: { port, key: KEY } });
    await h.worker.evaluate(() => chrome.storage.local.remove(['found', 'rules']));
    h.api.requests.length = 0;
    h.consoleLines.length = 0;
    h.fixedHits.length = 0;
  };
  const keyed = () => h.api.requests.filter((r) => r.headers['x-job-hunt-pairing'] === KEY);
  const click = () => h.worker.evaluate((u) => (globalThis as unknown as { jhMenuClick: (i: { linkUrl: string }) => Promise<void> }).jhMenuClick({ linkUrl: u }), LINK);
  const stored = (k: string) => h.worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key] as unknown, k);
  /** The app moved to a fixed port: a route answers there, so no real port is bound. `onPost` runs while the POST is held. */
  const movedApp = async (onPost: () => Promise<void> = async () => undefined) => {
    const url = `http://127.0.0.1:${MOVED}/**`;
    const handler = async (route: Route) => {
      const nonce = route.request().headers()['x-job-hunt-pairing-challenge'];
      if (nonce) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ proof: nodeProof(KEY, MOVED, nonce) }) });
      await onPost();
      return route.fulfill({ status: 201, contentType: 'application/json', body: '{}' });
    };
    await h.context.route(url, handler);
    return () => h.context.unroute(url, handler);
  };

  it('rules: a challenge without the key, then the rules with it; stored', async () => {
    await pair(KEY);
    await h.worker.evaluate(() => (globalThis as unknown as { jhRefreshRules: () => Promise<unknown> }).jhRefreshRules());
    expect(h.api.requests.map((r) => [r.path, !!r.headers['x-job-hunt-pairing-challenge'], r.headers['x-job-hunt-pairing'] ?? null]))
      .toEqual([['/api/job-link-rules', true, null], ['/api/job-link-rules', false, KEY]]);
    expect(((await h.worker.evaluate(() => chrome.storage.local.get('rules'))) as { rules?: unknown[] }).rules?.length).toBeGreaterThan(0);
  });
  it('send: proved, then posted with the key and the write header', async () => {
    await pair(KEY);
    await click();
    const post = h.api.requests.find((r) => r.method === 'POST');
    expect(post?.headers).toMatchObject({ 'x-job-hunt-pairing': KEY, 'x-job-hunt': '1' });
    await h.waitForConsole((l) => l.text === `[jh] send ${LINK} ok`);
    expect(await stored('found')).toBeUndefined();
  });
  it('a listener that cannot prove the key never receives it; the send says the code was replaced', async () => {
    await pair('B'.repeat(43));
    await click();
    await h.waitForConsole((l) => l.text === `[jh] send ${LINK} ${TEXTS.replacedSend} (proof: mismatch)`);
    expect(keyed()).toEqual([]);
    expect(h.prodHits).toEqual([]);
    // Discovery asked every fixed port, and the harness let none of those requests out of the browser.
    expect(h.fixedHits.map((u) => Number(new URL(u).port)).sort()).toEqual([...PAIRING_PORTS].sort());
  });
  it('a send that finds the app on a fixed port stores where it was', async () => {
    await pair(null);
    const stop = await movedApp();
    try {
      await click();
      await h.waitForConsole((l) => l.text === `[jh] send ${LINK} ok`);
      expect(await stored('found')).toEqual({ key: KEY, port: MOVED });
      expect(h.consoleLines.map((l) => l.text)).toContain(`[jh] found the app on port ${MOVED}`);
      expect(h.consoleLines.filter((l) => l.text.includes(KEY))).toEqual([]);
      // The next send starts there: the old port is not asked again.
      h.api.requests.length = 0;
      h.consoleLines.length = 0;
      await click();
      await h.waitForConsole((l) => l.text === `[jh] send ${LINK} ok`);
      expect(h.api.requests).toEqual([]);
      expect(h.consoleLines.filter((l) => l.text.includes('found the app'))).toEqual([]);
    } finally { await stop(); }
  });
  it('a rules refresh that finds the app on a fixed port says so', async () => {
    await pair(null);
    const stop = await movedApp();
    try {
      await h.worker.evaluate(() => (globalThis as unknown as { jhRefreshRules: () => Promise<unknown> }).jhRefreshRules());
      await h.waitForConsole((l) => l.text === `[jh] found the app on port ${MOVED}`);
    } finally { await stop(); }
  });
  it("a content script's send that needed discovery is answered with no found hint and no key", async () => {
    await pair(null);
    const stop = await movedApp();
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture('<!doctype html><title>t</title>'), { waitUntil: 'load' });
      const reply = await evaluateInContentWorld(page, (url) => chrome.runtime.sendMessage({ type: 'send', url }), LINK);
      // The exact reply: the content script runs in the page's process, so nothing about the pairing may ride along.
      expect(reply).toEqual({ ok: true });
      expect(await stored('found'), 'the send did not go through discovery').toEqual({ key: KEY, port: MOVED });
    } finally {
      await page.close();
      await stop();
    }
  });
  it('a slow send with an old code does not overwrite the hint stored for the new one', async () => {
    await pair(null);
    const newer = { key: 'B'.repeat(43), port: PAIRING_PORTS[1] };
    const stop = await movedApp(async () => {
      await h.worker.evaluate((v) => chrome.storage.local.set(v), { pairing: { port, key: newer.key }, found: newer });
    });
    try {
      await click();
      await h.waitForConsole((l) => l.text === `[jh] send ${LINK} ok`);
      expect(await stored('found')).toEqual(newer);
    } finally { await stop(); }
  });
  it('the fake app refuses a key that is not its own, as the API does', async () => {
    await pair(KEY);
    const reply = await h.worker.evaluate(async (origin) => {
      const res = await fetch(`${origin}/api/job-link-rules`, { headers: { 'x-job-hunt-pairing': 'B'.repeat(43) } });
      return [res.status, ((await res.json()) as { message?: string }).message];
    }, h.api.origin);
    expect(reply).toEqual([403, 'pairing: key']);
  });
});
