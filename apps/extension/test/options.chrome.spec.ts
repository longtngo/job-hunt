// The options page, driven in real Chrome. It is a trusted context, so it reads and writes storage and calls the
// fake API itself - the same path a real user takes. Nothing here talks to prod (invariant 7): the seeded address
// is the fake API's own origin, and the harness aborts and fails on any request to a prod host.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { JOB_LINK_RULES } from '@jh/shared';
import { launchWithExtension, matchedCount, startFakeApi, type Harness } from './harness';
import { TEXTS } from '../src/texts';

const JOB = 'https://boards.greenhouse.io/acme/jobs/1234567890';

describe('options page (real Chrome)', () => {
  let h: Harness;
  let page: Page;
  let optionsUrl: string;

  beforeAll(async () => {
    h = await launchWithExtension();
    // chrome-extension is not a special scheme, so `URL.origin` is the string "null"; host is the extension id.
    const workerUrl = new URL(h.worker.url());
    optionsUrl = `${workerUrl.protocol}//${workerUrl.host}/options.html`;
    page = await h.context.newPage();
  });

  afterAll(async () => {
    await h.close();
  });

  /** Re-seeds storage, clears the recorded requests, and loads the page so it renders the new state. */
  async function seed(values: Record<string, unknown>): Promise<void> {
    await h.worker.evaluate((v) => chrome.storage.local.set(v), values);
    h.api.requests.length = 0;
    h.api.postStatus = null;
    h.api.rulesStatus = 200;
    h.api.rulesBody = null;
    await page.goto(optionsUrl, { waitUntil: 'load' });
  }

  async function stored(key: string): Promise<unknown> {
    const all = await h.worker.evaluate((k) => chrome.storage.local.get(k), key);
    return (all as Record<string, unknown>)[key];
  }

  /** Polls until the read returns a non-empty string, so no test races the page's render. */
  async function nonEmpty(read: () => Promise<string | null>, what: string, timeoutMs = 10_000): Promise<string> {
    const started = Date.now();
    for (;;) {
      const text = ((await read()) ?? '').trim();
      if (text !== '') return text;
      if (Date.now() - started > timeoutMs) throw new Error(`${what} stayed empty after ${timeoutMs}ms`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  const resultText = (): Promise<string> => nonEmpty(() => page.locator('#result').textContent(), '#result');
  const field = (): Promise<string> => page.locator('#address').inputValue();

  it('the tab title comes from TEXTS', async () => {
    await seed({ address: h.api.origin, hidden: [] });
    await expect.poll(() => page.title()).toBe(`${TEXTS.appName} - ${TEXTS.pageName}`);
  });

  it('shows the stored address in the field', async () => {
    await seed({ address: h.api.origin, hidden: [] });
    expect(await field()).toBe(h.api.origin);
  });

  it('Test reads the rules, then goes through the real write path', async () => {
    await seed({ address: h.api.origin, hidden: [] });
    await page.locator('#test').click();

    expect(await resultText()).toBe(`${TEXTS.answered}. ${TEXTS.reloadAppTab}`);
    expect(h.api.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/job-link-rules',
      'POST /api/jobs',
    ]);
    expect(JSON.parse(h.api.requests[1]?.body ?? '{}')).toEqual({ urls: [], dryRun: true });
    expect(await stored('address')).toBe(h.api.origin);
    expect(await stored('rules')).toEqual(JOB_LINK_RULES.map(({ id, pattern }) => ({ id, pattern })));
    expect(typeof (await stored('rulesAt'))).toBe('number');
  });

  it('shows the status code when the app refuses', async () => {
    await seed({ address: h.api.origin, hidden: [] });
    h.api.postStatus = 403;
    await page.locator('#test').click();
    expect(await resultText()).toBe('Job hunt refused the link (HTTP 403)');
  });

  it('refuses a non-https address and saves nothing', async () => {
    await seed({ address: h.api.origin, hidden: [] });
    await page.locator('#address').fill('http://example.com');
    await page.locator('#address').blur();
    expect(await resultText()).toBe('Use an https address, or http on localhost.');
    expect(await stored('address')).toBe(h.api.origin);
    expect(h.api.requests).toHaveLength(0);
  });

  it('saves the origin of an address that carries a path', async () => {
    await seed({ address: '', hidden: [] });
    await page.locator('#address').fill(`${h.api.origin}/x`);
    await page.locator('#address').blur();
    expect(await stored('address')).toBe(h.api.origin);
    // The rules GET goes to the stored origin, never to the typed value with its path.
    await expect.poll(() => h.api.requests.map((r) => `${r.method} ${r.path}`)).toContain('GET /api/job-link-rules');
    expect(h.api.requests.map((r) => r.path).filter((p) => p.startsWith('/x'))).toEqual([]);
  });

  it('saving an empty field stores the empty address', async () => {
    await seed({ address: h.api.origin, hidden: [] });
    await page.locator('#address').fill('');
    await page.locator('#address').blur();
    expect(await stored('address')).toBe('');
  });

  it('lists every hidden site and shows one again', async () => {
    await seed({ address: h.api.origin, hidden: ['a.example', 'b.example'] });
    const items = page.locator('#hidden li');
    expect(await items.count()).toBe(2);
    expect(await items.nth(0).innerText()).toContain('a.example');
    expect(await items.nth(1).innerText()).toContain('b.example');

    await page.locator('#hidden li').filter({ hasText: 'a.example' }).locator('button').click();
    expect(await stored('hidden')).toEqual(['b.example']);
    expect(await items.count()).toBe(1);
    expect(await items.nth(0).innerText()).toContain('b.example');
  });

  it('says so when no site is hidden', async () => {
    await seed({ address: h.api.origin, hidden: [] });
    const text = await nonEmpty(() => page.locator('#hidden').textContent(), '#hidden');
    expect(text).toContain('No hidden sites');
    expect(text).toContain('Use Hide on this site in the drop spot menu to add one.');
  });

  it('saving a valid address fetches the rules, so plus signs appear without pressing Test', async () => {
    // Its own harness: it starts with no address, the first-run shape.
    const first = await launchWithExtension({ address: '' });
    try {
      const jobPage = await first.context.newPage();
      const origin = await first.serveFixture(`<!doctype html><title>t</title><a href="${JOB}">Job</a>`);
      await jobPage.goto(origin, { waitUntil: 'load' });
      // What the install-time refresh leaves when it runs before any address exists: the retry clock is running.
      await first.worker.evaluate(() => chrome.storage.local.set({ rulesTriedAt: Date.now() }));
      first.api.requests.length = 0;

      const workerUrl = new URL(first.worker.url());
      const options = await first.context.newPage();
      await options.goto(`${workerUrl.protocol}//${workerUrl.host}/options.html`, { waitUntil: 'load' });
      await options.locator('#address').fill(first.api.origin);
      await options.locator('#address').blur(); // fires `change`; Test is never pressed

      const started = Date.now();
      let matched = 0;
      while (matched < 1 && Date.now() - started < 5_000) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        matched = await matchedCount(jobPage);
      }
      expect(matched, 'no plus sign appeared after saving the address').toBe(1);
      expect(first.api.requests.some((r) => r.path === '/api/job-link-rules')).toBe(true);
      expect(first.api.requests.some((r) => r.method === 'POST')).toBe(false);
    } finally {
      await first.close().catch(() => undefined);
    }
  });
  // Two fake apps, one options page: A answers slowly with rule `a`, B answers at once with rule `b`.
  const RULE_A = { id: 'a', pattern: { protocol: 'https', hostname: 'a.example.com', pathname: '/jobs/:id' } };
  const RULE_B = { id: 'b', pattern: { protocol: 'https', hostname: 'b.example.com', pathname: '/jobs/:id' } };

  async function saveFrom(options: Page, value: string): Promise<void> {
    await options.locator('#address').fill(value);
    await options.locator('#address').blur(); // fires `change`
  }

  async function waitFor(what: string, ok: () => boolean | Promise<boolean>, timeoutMs = 8_000): Promise<void> {
    const started = Date.now();
    while (!(await ok())) {
      if (Date.now() - started > timeoutMs) throw new Error(`${what} did not happen within ${timeoutMs}ms`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  it('a slow save for address A that finishes after a fast save for B does not overwrite B', async () => {
    const first = await launchWithExtension({ address: '' });
    const apiB = await startFakeApi();
    try {
      first.api.rulesBody = [RULE_A];
      first.api.rulesDelayMs = 1_200;
      apiB.rulesBody = [RULE_B];
      const options = await first.context.newPage();
      const workerUrl = new URL(first.worker.url());
      await options.goto(`${workerUrl.protocol}//${workerUrl.host}/options.html`, { waitUntil: 'load' });
      const gets = (api: typeof apiB): number => api.requests.filter((r) => r.path === '/api/job-link-rules').length;

      await saveFrom(options, first.api.origin);
      await waitFor('the GET to A', () => gets(first.api) === 1);
      await saveFrom(options, apiB.origin);
      await waitFor('the GET to B', () => gets(apiB) === 1);
      // A answers 1.2 s after it was asked; its late rules must find the stored address is no longer A.
      await new Promise((resolve) => setTimeout(resolve, 1_800));

      const read = async (k: string): Promise<unknown> =>
        ((await first.worker.evaluate((key) => chrome.storage.local.get(key), k)) as Record<string, unknown>)[k];
      expect(await read('address')).toBe(apiB.origin);
      expect(await read('rules'), "A's late rules overwrote B's").toEqual([RULE_B]);
    } finally {
      await apiB.close();
      await first.close().catch(() => undefined);
    }
  });
  it('a failed fetch after saving clears the retry clock, so the next page load tries again', async () => {
    const first = await launchWithExtension({ address: '' });
    try {
      const jobPage = await first.context.newPage();
      const origin = await first.serveFixture(`<!doctype html><title>t</title><a href="${JOB}">Job</a>`);
      await jobPage.goto(origin, { waitUntil: 'load' });
      // The install-time refresh ran before any address existed and started the 5-minute clock.
      await first.worker.evaluate(() => chrome.storage.local.set({ rulesTriedAt: Date.now() }));
      first.api.rulesStatus = 500;
      first.api.requests.length = 0;
      const options = await first.context.newPage();
      const workerUrl = new URL(first.worker.url());
      await options.goto(`${workerUrl.protocol}//${workerUrl.host}/options.html`, { waitUntil: 'load' });
      await saveFrom(options, first.api.origin);
      await waitFor('the failing GET', () => first.api.requests.some((r) => r.path === '/api/job-link-rules'));
      await new Promise((resolve) => setTimeout(resolve, 300));

      first.api.rulesStatus = 200; // the app is back; a reload asks the worker again
      await jobPage.reload({ waitUntil: 'load' });
      const started = Date.now();
      let matched = 0;
      while (matched < 1 && Date.now() - started < 4_000) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        matched = await matchedCount(jobPage);
      }
      expect(matched, 'the retry clock from before the address was set still blocked the fetch').toBe(1);
    } finally {
      await first.close().catch(() => undefined);
    }
  });
  it("a new address drops the old address's rules even when its own fetch fails; the same address keeps them", async () => {
    const first = await launchWithExtension({ address: '' });
    const apiB = await startFakeApi();
    try {
      const read = async (k: string): Promise<unknown> =>
        ((await first.worker.evaluate((key) => chrome.storage.local.get(key), k)) as Record<string, unknown>)[k];
      await first.worker.evaluate(
        ({ address, rule }) => chrome.storage.local.set({ address, rules: [rule], rulesAt: 1 }),
        { address: first.api.origin, rule: RULE_A },
      );
      const options = await first.context.newPage();
      const workerUrl = new URL(first.worker.url());
      await options.goto(`${workerUrl.protocol}//${workerUrl.host}/options.html`, { waitUntil: 'load' });

      // Same address, failing app: the rules it gave are still its rules, so they stay.
      first.api.rulesStatus = 500;
      await saveFrom(options, `${first.api.origin}/`);
      await waitFor('the failing GET to A', () => first.api.requests.some((r) => r.path === '/api/job-link-rules'));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await read('rules'), 'a re-save of the same address dropped its rules').toEqual([RULE_A]);

      // A different address, failing app: A's rules say nothing about B, so they go.
      apiB.rulesStatus = 500;
      await saveFrom(options, apiB.origin);
      await waitFor('the failing GET to B', () => apiB.requests.some((r) => r.path === '/api/job-link-rules'));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await read('address')).toBe(apiB.origin);
      expect(await read('rules'), "A's rules survived a save of B").toBeUndefined();
      expect(await read('rulesAt')).toBeUndefined();
    } finally {
      await apiB.close();
      await first.close().catch(() => undefined);
    }
  });

  it('Test of the address already saved clears the retry stamp, so an empty answer does not hold the worker back', async () => {
    // Typing then pressing Test fires `change` first, and the save clears the stamp. This is the other shape: the field
    // already holds the stored address (no `change`), the worker's own failed refresh has stamped `rulesTriedAt`, and
    // the app's list is empty, so Test stores nothing (rvE2's minor: up to 5 minutes with no plus signs).
    const first = await launchWithExtension();
    try {
      const read = async (k: string): Promise<unknown> =>
        ((await first.worker.evaluate((key) => chrome.storage.local.get(key), k)) as Record<string, unknown>)[k];
      first.api.rulesBody = [];
      await first.worker.evaluate(() => chrome.storage.local.remove(['rules', 'rulesAt']));
      await first.worker.evaluate(() => chrome.storage.local.set({ rulesTriedAt: Date.now() }));
      const options = await first.context.newPage();
      const workerUrl = new URL(first.worker.url());
      await options.goto(`${workerUrl.protocol}//${workerUrl.host}/options.html`, { waitUntil: 'load' });
      expect(await options.locator('#address').inputValue()).toBe(first.api.origin);
      await options.locator('#test').click();
      await expect.poll(() => options.locator('#result').textContent()).toContain(TEXTS.answered);
      expect(await read('rulesTriedAt'), 'Test left the retry stamp, so no plus signs for up to 5 minutes').toBeUndefined();
    } finally {
      await first.close().catch(() => undefined);
    }
  });

  it("Test against a different address also drops the old address's rules when the new list is empty", async () => {
    const first = await launchWithExtension({ address: '' });
    const apiB = await startFakeApi();
    try {
      const read = async (k: string): Promise<unknown> =>
        ((await first.worker.evaluate((key) => chrome.storage.local.get(key), k)) as Record<string, unknown>)[k];
      await first.worker.evaluate(
        ({ address, rule }) => chrome.storage.local.set({ address, rules: [rule], rulesAt: 1 }),
        { address: first.api.origin, rule: RULE_A },
      );
      apiB.rulesBody = [];
      const options = await first.context.newPage();
      const workerUrl = new URL(first.worker.url());
      await options.goto(`${workerUrl.protocol}//${workerUrl.host}/options.html`, { waitUntil: 'load' });
      await options.locator('#address').fill(apiB.origin);
      await options.locator('#test').click();
      await expect.poll(() => options.locator('#result').textContent()).toContain(TEXTS.answered);
      expect(await read('address')).toBe(apiB.origin);
      expect(await read('rules'), "A's rules survived a Test of B").toBeUndefined();
    } finally {
      await apiB.close();
      await first.close().catch(() => undefined);
    }
  });

  it('Plus sign look: three options, default Match page, a change persists look', async () => {
    await seed({});
    await h.worker.evaluate(() => chrome.storage.local.remove('look'));
    await page.reload({ waitUntil: 'load' });
    expect(await page.locator('#look-label').textContent()).toBe(TEXTS.lookLabel);
    expect(await page.locator('#look option').allTextContents()).toEqual([TEXTS.lookPage, TEXTS.lookLight, TEXTS.lookDark]);
    expect(await page.locator('#look').inputValue(), 'the default is not Match page').toBe('page');
    await page.locator('#look').selectOption('dark');
    const t0 = Date.now();
    while ((await stored('look')) !== 'dark' && Date.now() - t0 < 3_000) await page.waitForTimeout(100);
    expect(await stored('look')).toBe('dark');
    await page.reload({ waitUntil: 'load' });
    expect(await page.locator('#look').inputValue(), 'the stored look is not shown').toBe('dark');
  });
});
