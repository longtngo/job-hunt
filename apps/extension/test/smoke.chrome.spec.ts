// Smoke: the extension actually loads in a real Chrome, and the harness's two guarantees hold.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evaluateInContentWorld, launchWithExtension, type Harness } from './harness';

describe('extension smoke (real Chrome)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await launchWithExtension();
  });

  afterAll(async () => {
    await h.close();
  });

  it('loads the extension and the worker logs that it is up', () => {
    expect(h.worker.url().endsWith('/background.js')).toBe(true);
    expect(h.consoleLines.some((l) => l.text === 'jh worker up' && l.location === h.worker.url())).toBe(true);
  });

  it('a content script cannot read storage while the worker can', async () => {
    // The control pair matters: without the worker arm this test would stay green even if storage were blocked
    // in every context, and the TRUSTED_CONTEXTS setting would be untested.
    const origin = await h.serveFixture('<!doctype html><title>fixture</title><p>hi</p>');
    const page = await h.context.newPage();
    await page.goto(origin, { waitUntil: 'domcontentloaded' });

    // The stub content script that logged this line is gone (task 7 replaced it), so the block is probed
    // directly: the same storage call the stub made, run in the content-script world, read the same way. The
    // assertion is the string Chrome actually says, not the design's guess.
    const denied = await evaluateInContentWorld(page, () =>
      new Promise((resolve) => {
        chrome.storage.local.get('address', () => resolve(chrome.runtime.lastError?.message ?? 'readable'));
      }),
    );
    expect(denied).toBe('Access to storage is not allowed from this context.');

    const seeded = await h.worker.evaluate(() => chrome.storage.local.get('address'));
    expect(seeded).toEqual({ address: h.api.origin });
  });

  it('a request to a prod host is aborted, recorded, and makes close() throw', async () => {
    // Invariant 7 control arm: a harness that could not report a hit would pass every other test in this file
    // while still being free to create real jobs. Its own instance, so the shared harness stays usable.
    const guard = await launchWithExtension();
    // One made-up host per rule: the worker arm proves `*.ts.net`, the page arm proves `JH_PROD_HOSTS`.
    const tailnet = 'https://jh-spec-probe.example.ts.net:4200/jh-spec-probe';
    const listed = 'https://prod.jh-spec-probe.invalid/jh-spec-probe';
    const previous = process.env.JH_PROD_HOSTS;
    try {
      process.env.JH_PROD_HOSTS = 'prod.jh-spec-probe.invalid';
      // Worker arm: the worker is the extension's only network caller, so this is the path that matters.
      const outcome = await guard.worker.evaluate(async (url: string) => {
        try {
          const res = await fetch(url);
          return `resolved ${res.status}`;
        } catch (e) {
          return `rejected ${String(e)}`;
        }
      }, tailnet);
      expect(outcome).toMatch(/^rejected /);
      expect(guard.prodHits).toHaveLength(1);

      // Page arm: a navigation to a listed host is aborted too.
      const page = await guard.context.newPage();
      await expect(page.goto(listed, { timeout: 10_000 })).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT/);
      expect(guard.prodHits).toHaveLength(2);

      await expect(guard.close()).rejects.toThrow(/invariant 7/);
    } finally {
      if (previous === undefined) delete process.env.JH_PROD_HOSTS;
      else process.env.JH_PROD_HOSTS = previous;
      // close() throws again on the second call by design; the cleanup is idempotent.
      await guard.close().catch(() => undefined);
    }
  });
});