// The options page, driven in real Chrome. It is a trusted context, so it reads and writes storage and calls the
// fake API itself - the same path a real user takes. Nothing here talks to prod (invariant 7): the seeded address
// is the fake API's own origin, and the harness aborts and fails on any request to a prod host.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { JOB_LINK_RULES, PAIRING_CHALLENGE_HEADER, PAIRING_PORTS } from '@jh/shared';
import { launchWithExtension, matchedCount, startFakeApi, type Harness } from './harness';
import { nodeProof } from './proof';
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
    h.api.rulesDelayMs = 0;
    h.api.rulesBody = null;
    h.api.pairingKey = null;
    await page.goto(optionsUrl, { waitUntil: 'load' });
    await ready(page);
  }

  /** The page reads storage after load; `data-ready` says the view is placed and the handlers are attached. */
  const ready = (p: Page) => p.locator('body[data-ready]').waitFor({ state: 'attached' });

  /** Makes the address field reachable: the empty view keeps it in a closed fold, the web view has it on top. */
  async function openWebFold(p: Page = page): Promise<void> {
    await ready(p);
    if (!(await p.locator('#address').isVisible())) await p.locator('#web-fold > summary').click();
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
    await expect.poll(() => page.locator('#say-status').textContent()).toBe(`${TEXTS.answered}. ${TEXTS.reloadAppTab}`);
    expect(await page.locator('#say-alert').textContent()).toBe('');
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
    await expect.poll(() => page.locator('#say-alert').textContent()).toBe('Job hunt refused the link (HTTP 403)');
    expect(await page.locator('#say-status').textContent()).toBe('');
    // A later success empties the alert, so a stale error is never read again.
    h.api.postStatus = null;
    await page.locator('#test').click();
    await expect.poll(() => page.locator('#say-status').textContent()).toContain(TEXTS.answered);
    expect(await page.locator('#say-alert').textContent()).toBe('');
    // The same message again is emptied first, so the region changes and it is read again.
    await page.evaluate(() => {
      const w = window as unknown as { said: string[] };
      w.said = [];
      const region = document.getElementById('say-status') as HTMLElement;
      new MutationObserver(() => w.said.push(region.textContent ?? '')).observe(region, { childList: true });
    });
    await page.locator('#test').click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual(['', `${TEXTS.answered}. ${TEXTS.reloadAppTab}`]);
    // And the other way: a later refusal empties the status.
    h.api.postStatus = 403;
    await page.locator('#test').click();
    await expect.poll(() => page.locator('#say-alert').textContent()).toContain('403');
    expect(await page.locator('#say-status').textContent()).toBe('');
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
    await openWebFold();
    await page.locator('#address').fill(`${h.api.origin}/x`);
    await page.locator('#address').blur();
    await expect.poll(() => stored('address')).toBe(h.api.origin); // the save is async
    // The rules GET goes to the stored origin, never to the typed value with its path.
    await expect.poll(() => h.api.requests.map((r) => `${r.method} ${r.path}`)).toContain('GET /api/job-link-rules');
    expect(h.api.requests.map((r) => r.path).filter((p) => p.startsWith('/x'))).toEqual([]);
  });

  it('saving an empty field stores the empty address', async () => {
    await seed({ address: h.api.origin, hidden: [] });
    await page.locator('#address').fill('');
    await page.locator('#address').blur();
    // The page saves after the event: on a loaded machine the default second is not always enough.
    await expect.poll(() => stored('address'), { timeout: 10_000 }).toBe('');
  });

  it('lists every hidden site and shows one again', async () => {
    await seed({ address: h.api.origin, hidden: ['a.example', 'b.example'] });
    const items = page.locator('#hidden li');
    expect(await items.count()).toBe(2);
    expect(await items.nth(0).innerText()).toContain('a.example');
    expect(await items.nth(1).innerText()).toContain('b.example');

    await page.locator('#hidden li').filter({ hasText: 'a.example' }).locator('button').click();
    await expect.poll(() => stored('hidden')).toEqual(['b.example']); // the save is async
    await expect.poll(() => items.count()).toBe(1);
    expect(await items.nth(0).innerText()).toContain('b.example');
  });

  it('says so when no site is hidden', async () => {
    await seed({ address: h.api.origin, hidden: [] });
    const text = await nonEmpty(() => page.locator('#hidden').textContent(), '#hidden');
    expect(text).toContain('No hidden sites');
    expect(text).toContain('Use Hide on this site in the Job hunt button\'s menu to add one.');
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
      await openWebFold(options);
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
    await openWebFold(options);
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
      await openWebFold(options);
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

  const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
  const apiPort = () => Number(new URL(h.api.origin).port);
  const unpair = () => h.worker.evaluate(() => chrome.storage.local.remove(['pairing', 'found']));
  const foldOpen = (id: string) => page.locator(id).evaluate((d: HTMLDetailsElement) => d.open);

  it('a web user opens the web view: address on top, desktop fold closed, nothing fetched (I19)', async () => {
    await seed({ address: h.api.origin, hidden: [] });
    expect(await page.locator('#address').isVisible()).toBe(true);
    expect(await foldOpen('#desk-fold')).toBe(false);
    expect(await page.locator('#desk-fold > summary').innerText()).toBe(TEXTS.useDesktop);
    expect(await page.locator('#web-fold').isVisible()).toBe(false);
    expect(await page.locator('#pairing').isVisible()).toBe(false);
    expect(await page.locator('#pairing').inputValue()).toBe('');
    expect(await page.locator('#connection-heading').innerText()).toBe(TEXTS.connectionHeading);
    expect(h.api.requests).toEqual([]);
  });

  it('an empty address opens the empty pairing view with the web fold closed', async () => {
    await seed({ address: '', hidden: [] });
    expect(await page.locator('#pairing').isVisible()).toBe(true);
    expect(await page.locator('#pairing-label').innerText()).toBe(TEXTS.pairingLabel);
    expect(await page.locator('#pairing').getAttribute('placeholder')).toBe('jh1-...');
    expect(await page.locator('#pairing-help').innerText()).toBe(TEXTS.pairingHelp);
    expect(await page.locator('#address').isVisible()).toBe(false);
    expect(await page.locator('#web-fold > summary').innerText()).toBe(TEXTS.useWeb);
    expect(await page.locator('#desk-fold').isVisible()).toBe(false);
    for (const id of ['#pairing-result', '#retry', '#repaste']) expect(await page.locator(id).isVisible(), id).toBe(false);
    await openWebFold();
    expect(await page.locator('#address').isVisible()).toBe(true);
  });

  it('desktop mode opens connected from storage, with no request', async () => {
    await seed({ address: h.api.origin, pairing: { port: apiPort(), key: KEY }, hidden: [] });
    try {
      expect(await page.locator('#pairing-result').innerText()).toBe(
        `✓\n${[TEXTS.connectedTitle(apiPort()), ...TEXTS.connectedLines].join('\n')}`,
      );
      expect(await page.locator('#pairing-result [aria-hidden="true"]').first().textContent()).toBe('✓');
      expect(await page.locator('#repaste').isVisible()).toBe(true);
      expect(await page.locator('#repaste').innerText()).toBe(TEXTS.repaste);
      expect(await page.locator('#pairing-result').getAttribute('class')).toBe('ok');
      for (const id of ['#pairing', '#pairing-label', '#pairing-help', '#retry', '#address', '#desk-fold']) {
        expect(await page.locator(id).isVisible(), id).toBe(false);
      }
      expect(await page.locator('#web-fold > summary').isVisible()).toBe(true);
      expect(h.api.requests).toEqual([]);
    } finally {
      await unpair();
    }
  });

  it('the connected port is where the app was last found, but only for the current key', async () => {
    const at = { address: h.api.origin, pairing: { port: apiPort(), key: KEY }, hidden: [] };
    try {
      await seed({ ...at, found: { key: KEY, port: 5631 } });
      expect(await page.locator('#pairing-result b').innerText()).toBe(TEXTS.connectedTitle(5631));
      await seed({ ...at, found: { key: 'B'.repeat(43), port: 5631 } });
      expect(await page.locator('#pairing-result b').innerText()).toBe(TEXTS.connectedTitle(apiPort()));
    } finally {
      await unpair();
    }
  });

  it('a kept pairing pre-fills the desktop fold in the web view', async () => {
    await seed({ address: 'https://web.example', pairing: { port: 5631, key: KEY }, hidden: [] });
    try {
      expect(await page.locator('#pairing').inputValue()).toBe(`jh1-5631-${KEY}`);
      await page.locator('#desk-fold > summary').click();
      expect(await page.locator('#pairing').isVisible()).toBe(true);
    } finally {
      await unpair();
    }
  });

  it('one status and one alert region exist from load', async () => {
    await seed({ address: '', hidden: [] });
    expect(await page.locator('[role=status]').count()).toBe(1);
    expect(await page.locator('[role=alert]').count()).toBe(1);
  });

  const code = (port = apiPort(), key = KEY) => `jh1-${port}-${key}`;
  const paste = async (text: string) => {
    await page.locator('#pairing').fill(text);
    await page.locator('#pairing').dispatchEvent('paste');
  };
  /** The settled outcome: "Checking..." is not one. */
  const resultText2 = () =>
    nonEmpty(async () => {
      const t = await page.locator('#pairing-result').textContent();
      return t?.includes(TEXTS.checking) ? '' : t;
    }, '#pairing-result');
  const active = () => page.evaluate(() => document.activeElement?.id);
  const selection = () => page.locator('#pairing').evaluate((i: HTMLInputElement) => [i.selectionStart, i.selectionEnd, i.value.length]);
  const forget = async () => {
    h.api.pairingKey = null;
    await h.worker.evaluate(() => chrome.storage.local.remove(['pairing', 'found', 'rules', 'rulesAt', 'rulesTriedAt']));
  };
  const setFound = (found: unknown) => h.worker.evaluate((f) => chrome.storage.local.set({ found: f }), found);
  /** Records every text the pairing result shows, so a wrong render between two right ones is still seen. */
  const record = () =>
    page.evaluate(() => {
      const w = window as unknown as { seen: string[] };
      w.seen = [];
      const node = document.getElementById('pairing-result') as HTMLElement;
      new MutationObserver(() => w.seen.push(node.textContent ?? '')).observe(node, { childList: true, subtree: true, characterData: true });
    });
  const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  /** Lets a resumed handler run to its end before an assertion that something did NOT happen. */
  const settle = () => page.waitForTimeout(400);

  /** Holds the page's storage.local.get number `nth` (1-based) for exactly `keys` until release(). */
  const hold = (keys: string[], nth = 1) =>
    page.evaluate(
      ({ keys, nth }) => {
        const area = chrome.storage.local as unknown as { get: (k: unknown) => Promise<unknown> };
        const real = area.get.bind(area);
        const w = window as unknown as { held: boolean; release: () => void };
        const gate = new Promise<void>((resolve) => (w.release = resolve));
        let count = 0;
        w.held = false;
        area.get = async (k) => {
          const out = await real(k);
          if (JSON.stringify(k) === JSON.stringify(keys) && ++count === nth) {
            w.held = true;
            await gate;
          }
          return out;
        };
      },
      { keys, nth },
    );
  const held = () => expect.poll(() => page.evaluate(() => (window as unknown as { held: boolean }).held)).toBe(true);
  const release = async () => {
    await page.evaluate(() => (window as unknown as { release: () => void }).release());
    await settle();
  };
  const junk = async () => {
    await page.locator('#pairing').fill('junk');
    await page.locator('#pairing').press('Enter');
    await expect.poll(() => page.locator('#pairing-result').textContent()).toContain(TEXTS.notACode);
  };

  it('paste a code: proved, tested, stored with its rules; connected; focus on Paste a new code', async () => {
    await seed({ address: '', hidden: [], found: { key: KEY, port: 5631 }, rulesTriedAt: 1 });
    h.api.pairingKey = KEY;
    try {
      await paste(code());
      expect(await resultText2()).toContain(`Desktop app on this computer, port ${apiPort()}`);
      expect(await stored('address')).toBe(h.api.origin);
      expect(await stored('pairing')).toEqual({ port: apiPort(), key: KEY });
      expect(await stored('found')).toBeUndefined();
      expect(await stored('rulesTriedAt')).toBeUndefined();
      expect((await stored('rules') as unknown[]).length).toBeGreaterThan(0);
      await settle(); // a second check from the field's own `change` would add requests
      expect(h.api.requests.filter((r) => r.headers['x-job-hunt-pairing'] === KEY).map((r) => `${r.method} ${r.path}`)).toEqual(['GET /api/job-link-rules', 'POST /api/jobs']);
      expect(await active()).toBe('repaste');
      expect(await field()).toBe(h.api.origin);
      for (const id of ['#pairing', '#pairing-label', '#pairing-help', '#retry']) expect(await page.locator(id).isVisible(), id).toBe(false);
      expect(await page.locator('#web-fold > summary').isVisible()).toBe(true);
      expect(await foldOpen('#web-fold')).toBe(false);
      await expect.poll(() => page.locator('#say-status').textContent()).toBe([TEXTS.connectedTitle(apiPort()), ...TEXTS.connectedLines].join(' '));
    } finally {
      await forget();
    }
  });

  it('a new address drops the old rules on paste, even with no new list; an empty list never replaces rules', async () => {
    await seed({ address: 'https://web.example', rules: [{ id: 'old', pattern: {} }], rulesAt: 1, hidden: [] });
    h.api.pairingKey = KEY;
    h.api.rulesStatus = 500;
    try {
      await page.locator('#desk-fold > summary').click();
      await paste(code());
      expect(await resultText2()).toContain(TEXTS.connectedTitle(apiPort()));
      expect([await stored('rules'), await stored('rulesAt')]).toEqual([undefined, undefined]);
      await h.worker.evaluate(() => chrome.storage.local.set({ rules: [{ id: 'kept', pattern: {} }] }));
      h.api.rulesStatus = 200;
      h.api.rulesBody = [];
      await page.locator('#repaste').click();
      h.api.requests.length = 0;
      await paste(code());
      await expect.poll(() => h.api.requests.some((r) => r.method === 'POST')).toBe(true);
      await resultText2();
      expect(await stored('rules')).toEqual([{ id: 'kept', pattern: {} }]);
    } finally {
      await forget();
    }
  });

  it('a replaced code: its words, field invalid and selected, nothing stored; a right one then clears the marks', async () => {
    await seed({ address: 'https://web.example', hidden: [] });
    h.api.pairingKey = 'B'.repeat(43);
    try {
      await page.locator('#desk-fold > summary').click();
      await paste(code());
      expect(await resultText2()).toContain(TEXTS.replaced);
      expect(await page.locator('#pairing').getAttribute('aria-invalid')).toBe('true');
      expect(await page.locator('#pairing').getAttribute('aria-describedby')).toBe('pairing-result');
      expect(await active()).toBe('pairing');
      expect(await selection()).toEqual([0, code().length, code().length]);
      expect([await stored('address'), await stored('pairing')]).toEqual(['https://web.example', undefined]);
      await expect.poll(() => page.locator('[role=alert]').textContent()).toBe(`${TEXTS.replaced} ${TEXTS.replacedHow}`);
      expect(await page.locator('#retry').isVisible()).toBe(false);
      expect(await page.locator('#pairing-help').isVisible()).toBe(false);

      // A blur after the check is not a second check.
      const requests = h.api.requests.length;
      await page.locator('#pairing').blur();
      await settle();
      expect(h.api.requests.length).toBe(requests);

      h.api.pairingKey = KEY;
      await page.locator('#pairing').press('Enter'); // Enter checks the same text again
      await expect.poll(() => page.locator('#pairing-result').textContent()).toContain(TEXTS.connectedTitle(apiPort()));
      expect(await page.locator('#pairing').getAttribute('aria-invalid')).toBeNull();
      expect(await page.locator('#pairing').getAttribute('aria-describedby')).toBeNull();
      // Connected from the desktop fold: the box moved to the top and the web fold is there, closed.
      expect(await page.locator('#web-fold > summary').isVisible()).toBe(true);
      expect(await foldOpen('#web-fold')).toBe(false);
      expect(await page.locator('#desk-fold').isVisible()).toBe(false);
    } finally {
      await forget();
    }
  });

  it('not a code: its words and the hint; no request. An emptied field goes back to empty', async () => {
    await seed({ address: '', hidden: [] });
    await page.locator('#pairing').fill('Senior Android Engineer');
    await page.locator('#pairing').press('End'); // only Enter checks
    expect(await page.locator('#pairing-result').isVisible()).toBe(false);
    await page.locator('#pairing').press('Enter');
    expect(await resultText2()).toContain(TEXTS.notACode);
    expect(await resultText2()).toContain(TEXTS.notACodeHint);
    expect(h.api.requests).toEqual([]);
    await page.locator('#pairing').evaluate((i: HTMLInputElement) => (i.blur(), i.setSelectionRange(0, 0)));
    await page.locator('#pairing').focus();
    expect(await selection()).toEqual([0, 23, 23]);
    await page.locator('#pairing').fill('  ');
    await page.locator('#pairing').blur(); // leaving the field checks a changed value
    await expect.poll(() => page.locator('#pairing-result').isVisible()).toBe(false);
    expect(await page.locator('#pairing').getAttribute('aria-invalid')).toBeNull();
    expect(await page.locator('#pairing-help').isVisible()).toBe(true);
    expect(h.api.requests).toEqual([]);
  });

  it('a typed code is checked on leaving the field; a paste is read after the field has the text', async () => {
    await seed({ address: '', hidden: [] });
    h.api.pairingKey = KEY;
    try {
      await page.locator('#pairing').fill(code());
      await page.locator('#pairing').blur();
      await expect.poll(() => stored('pairing')).toEqual({ port: apiPort(), key: KEY });
      await forget();
      await seed({ address: '', hidden: [] });
      h.api.pairingKey = KEY;
      // A real paste fires before the text is in the field.
      await page.locator('#pairing').evaluate((i: HTMLInputElement, text) => {
        i.dispatchEvent(new Event('paste'));
        i.value = text;
      }, code());
      await expect.poll(() => stored('pairing')).toEqual({ port: apiPort(), key: KEY });
    } finally {
      await forget();
    }
  });

  it('while checking: field read-only and busy, no indent mark, a found change is left to the check', async () => {
    await seed({ address: h.api.origin, pairing: { port: apiPort(), key: KEY }, hidden: [] });
    h.api.pairingKey = KEY;
    h.api.rulesDelayMs = 1_200;
    try {
      await page.locator('#repaste').click();
      expect(await page.locator('#repaste').isVisible()).toBe(false);
      expect(await active()).toBe('pairing');
      await record();
      await paste(code());
      await expect.poll(() => page.locator('#pairing-result').textContent()).toBe(TEXTS.checking);
      expect(await page.locator('#pairing-result > *').count()).toBe(1);
      expect(await page.locator('#pairing').getAttribute('readonly')).not.toBeNull();
      expect(await page.locator('#pairing').getAttribute('aria-busy')).toBe('true');
      await expect.poll(() => page.locator('#say-status').textContent()).toBe(TEXTS.checking);
      await setFound({ key: KEY, port: 24719 });
      await expect.poll(() => page.locator('#pairing-result').textContent(), { timeout: 10_000 }).toContain(TEXTS.connectedTitle(apiPort()));
      expect((await seen()).some((t) => t.includes('24719'))).toBe(false);
      expect(await page.locator('#pairing').getAttribute('readonly')).toBeNull();
      expect(await page.locator('#pairing').getAttribute('aria-busy')).toBeNull();
    } finally {
      await forget();
    }
  });

  it('not running: the unreachable words and Try again; nothing stored; Try again checks it again', async () => {
    await seed({ address: '', hidden: [] });
    try {
      await paste(code()); // the app on that port has no pairing: it proves nothing
      expect(await resultText2()).toContain(TEXTS.unreachable);
      expect(await active()).toBe('retry');
      expect(await stored('pairing')).toBeUndefined();
      h.api.pairingKey = KEY;
      h.api.rulesDelayMs = 800;
      await page.locator('#retry').click();
      await expect.poll(() => page.locator('#pairing-result').textContent()).toBe(TEXTS.checking);
      expect(await page.locator('#retry').isVisible()).toBe(false);
      expect(await active()).toBe('pairing'); // never the body
      await expect.poll(() => stored('pairing'), { timeout: 10_000 }).toEqual({ port: apiPort(), key: KEY });
    } finally {
      await forget();
    }
  });

  it('Try again retries the code that failed, never the stored pairing', async () => {
    const gone = await startFakeApi();
    const port = Number(new URL(gone.origin).port);
    await gone.close();
    await seed({ address: h.api.origin, pairing: { port: apiPort(), key: KEY }, hidden: [] });
    h.api.pairingKey = KEY; // the old pairing would connect
    let asked = 0;
    const onRequest = (r: { url: () => string }) => void (asked += r.url().startsWith(gone.origin) ? 1 : 0);
    page.on('request', onRequest);
    try {
      await page.locator('#repaste').click();
      await paste(code(port));
      expect(await resultText2()).toContain(TEXTS.unreachable);
      const before = asked;
      await record();
      await page.locator('#retry').click();
      await expect.poll(seen).toContain(TEXTS.checking);
      expect(await resultText2()).toContain(TEXTS.unreachable);
      expect(asked).toBeGreaterThan(before);
      expect((await seen()).filter((t) => t.includes(TEXTS.connectedTitle(apiPort())))).toEqual([]);
      expect(await stored('pairing')).toEqual({ port: apiPort(), key: KEY });
      expect(h.api.requests).toEqual([]);
    } finally {
      page.off('request', onRequest);
      await forget();
    }
  });

  it('an app found on another port: found is stored and the moved words show', async () => {
    const gone = await startFakeApi();
    const port = Number(new URL(gone.origin).port);
    await gone.close();
    const moved = PAIRING_PORTS[0];
    await page.route(`http://127.0.0.1:${moved}/**`, async (route) => {
      const nonce = route.request().headers()[PAIRING_CHALLENGE_HEADER];
      const json = nonce ? { proof: nodeProof(KEY, moved, nonce) } : [];
      await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, json });
    });
    try {
      await seed({ address: '', hidden: [] });
      await paste(code(port));
      expect(await resultText2()).toContain(TEXTS.connectedTitle(moved));
      expect(await resultText2()).toContain(TEXTS.moved);
      expect(await stored('found')).toEqual({ key: KEY, port: moved });
      expect(await stored('address')).toBe(`http://127.0.0.1:${port}`);
    } finally {
      await page.unroute(`http://127.0.0.1:${moved}/**`);
      await forget();
    }
  });

  async function desktopSeed(more: Record<string, unknown> = {}): Promise<void> {
    await seed({ address: h.api.origin, pairing: { port: apiPort(), key: KEY }, hidden: [], ...more });
  }

  /** Holds the page's first rules answer until release(). */
  const holdRules = () =>
    page.evaluate(() => {
      const real = window.fetch.bind(window);
      const w = window as unknown as { held: boolean; release: () => void };
      const gate = new Promise<void>((resolve) => (w.release = resolve));
      w.held = false;
      window.fetch = async (input, init) => {
        const out = await real(input, init);
        if (String(input).endsWith('/api/job-link-rules')) {
          window.fetch = real;
          w.held = true;
          await gate;
        }
        return out;
      };
    });

  it('desktop mode: editing the address does nothing, not even cancel a running code check (I19)', async () => {
    await desktopSeed();
    h.api.pairingKey = KEY;
    try {
      await openWebFold();
      await holdRules();
      await page.locator('#repaste').click();
      await paste(code());
      await held();
      await page.locator('#address').fill('http://example.com');
      await page.locator('#address').blur(); // `change` handlers run before this returns
      expect(await page.locator('#pairing').evaluate((i: HTMLInputElement) => i.readOnly), 'editing the address in desktop mode cancelled the running code check').toBe(true);
      expect(await page.locator('#result').textContent(), 'desktop mode ran the address save').toBe('');
      await release();
      await expect.poll(() => page.locator('#pairing-result').textContent()).toContain(TEXTS.connectedTitle(apiPort()));
      expect(await stored('address')).toBe(h.api.origin);
    } finally {
      await forget();
    }
  });

  it('desktop mode: a failed web Test keeps the pairing and the connected status (I19)', async () => {
    await desktopSeed();
    const gone = await startFakeApi();
    await gone.close();
    try {
      await openWebFold();
      await page.locator('#address').fill(gone.origin);
      await page.locator('#address').blur(); // no save on change in desktop mode
      await settle();
      expect(await stored('address')).toBe(h.api.origin);
      await page.locator('#test').click();
      expect(await resultText()).toBe(TEXTS.unreachable);
      expect([await stored('address'), await stored('pairing')]).toEqual([h.api.origin, { port: apiPort(), key: KEY }]);
      expect(await page.locator('#pairing-result').innerText()).toContain('Desktop app on this computer');
      await expect.poll(active).toBe('test');
    } finally {
      await forget();
    }
  });

  it('desktop mode: a passing web Test switches to it, keeps the pairing for the fold, drops the old rules', async () => {
    const apiB = await startFakeApi();
    apiB.rulesBody = [];
    try {
      await desktopSeed({ rules: [{ id: 'old', pattern: {} }], rulesAt: 1, found: { key: KEY, port: 5631 } });
      await openWebFold();
      await page.locator('#address').fill(apiB.origin);
      await page.locator('#test').click();
      expect(await resultText()).toContain(TEXTS.answered);
      expect(await stored('address')).toBe(apiB.origin);
      expect(await stored('pairing')).toEqual({ port: apiPort(), key: KEY });
      expect([await stored('rules'), await stored('rulesAt'), await stored('found')]).toEqual([undefined, undefined, undefined]);
      expect(await page.locator('#pairing').inputValue()).toBe(code());
      expect(await page.locator('#address').isVisible()).toBe(true);
      expect(await page.locator('#pairing-result').textContent()).toBe(''); // the closed fold would hide it anyway
      expect(await page.locator('#desk-fold > summary').isVisible()).toBe(true);
      expect(await foldOpen('#desk-fold')).toBe(false);
      await expect.poll(active).toBe('test');
      expect(apiB.requests.every((r) => !r.headers['x-job-hunt-pairing'])).toBe(true);

      // Back to the desktop from that fold, and out again: neither fold comes back open.
      h.api.pairingKey = KEY;
      await page.locator('#desk-fold > summary').click();
      await page.locator('#pairing').press('Enter');
      await expect.poll(() => page.locator('#pairing-result').textContent()).toContain(TEXTS.connectedTitle(apiPort()));
      expect(await foldOpen('#web-fold')).toBe(false);
      expect(await page.locator('#result').textContent()).toBe('');
      await openWebFold();
      await page.locator('#address').fill(apiB.origin);
      await page.locator('#test').click();
      await expect.poll(() => stored('address')).toBe(apiB.origin);
      await expect.poll(() => page.locator('#desk-fold > summary').isVisible()).toBe(true);
      expect(await foldOpen('#desk-fold')).toBe(false);
    } finally {
      await apiB.close();
      await forget();
    }
  });

  it("a web Test of the pairing's own port drops the pairing (it never flips into desktop mode silently)", async () => {
    try {
      await desktopSeed();
      await openWebFold();
      await page.locator('#address').fill(h.api.origin);
      await page.locator('#test').click();
      await expect.poll(() => stored('pairing')).toBeUndefined();
      expect(await resultText()).toContain(TEXTS.answered);
      expect(await page.locator('#pairing').inputValue()).toBe('');
    } finally {
      await forget();
    }
  });

  it('a web Test outside desktop mode changes no view and keeps rules for the same address', async () => {
    await seed({ address: h.api.origin, rules: [{ id: 'kept', pattern: {} }], hidden: [] });
    h.api.rulesBody = [];
    try {
      await page.locator('#test').click();
      expect(await resultText()).toContain(TEXTS.answered);
      expect(await stored('rules')).toEqual([{ id: 'kept', pattern: {} }]);
      await seed({ address: '', hidden: [] });
      await openWebFold();
      await page.locator('#test').click();
      expect(await resultText()).toBe(TEXTS.setAddress);
      await page.locator('#address').fill(h.api.origin);
      await page.locator('#test').click();
      await expect.poll(() => page.locator('#result').textContent()).toContain(TEXTS.answered);
      expect(await page.locator('#pairing').isVisible()).toBe(true); // still the empty view
      expect(await foldOpen('#web-fold')).toBe(true);
    } finally {
      await forget();
    }
  });

  it("outside desktop mode, saving the pairing's port drops the pairing; another address keeps it", async () => {
    try {
      await seed({ address: 'https://web.example', pairing: { port: apiPort(), key: KEY }, hidden: [] });
      await page.locator('#address').fill('https://other.example');
      await page.locator('#address').blur();
      await expect.poll(() => stored('address')).toBe('https://other.example');
      expect(await stored('pairing')).toEqual({ port: apiPort(), key: KEY });
      await page.locator('#address').fill(h.api.origin);
      await page.locator('#address').blur();
      await expect.poll(() => stored('pairing')).toBeUndefined();
      expect(await stored('address')).toBe(h.api.origin);
    } finally {
      await forget();
    }
  });

  it('latest action wins: a slow web Test started before a paste never overwrites it', async () => {
    const slow = await startFakeApi();
    slow.rulesDelayMs = 1500;
    try {
      await seed({ address: '', hidden: [] });
      h.api.pairingKey = KEY;
      await openWebFold();
      await page.locator('#address').fill(slow.origin);
      await page.locator('#test').click();
      await paste(code());
      await expect.poll(() => stored('pairing')).toEqual({ port: apiPort(), key: KEY });
      // The slow Test has landed once its dry-run POST is recorded and runTest's `finally` re-enabled the button.
      await expect.poll(() => slow.requests.some((r) => r.method === 'POST'), { timeout: 10_000 }).toBe(true);
      await expect.poll(() => page.locator('#test').isDisabled()).toBe(false);
      await settle();
      expect(await stored('address')).toBe(h.api.origin);
      expect(await page.locator('#pairing-result').innerText()).toContain('Desktop app on this computer');
      expect(await page.locator('#result').textContent()).not.toContain(TEXTS.answered);
    } finally {
      await slow.close();
      await forget();
    }
  });

  it('a slow check superseded by a web save frees the field and stores nothing', async () => {
    const other = await startFakeApi();
    await seed({ address: '', hidden: [] });
    h.api.pairingKey = KEY;
    h.api.rulesDelayMs = 1_200;
    try {
      await paste(code());
      await expect.poll(() => h.api.requests.some((r) => r.method === 'GET' && r.headers['x-job-hunt-pairing'] === KEY)).toBe(true);
      await openWebFold();
      await page.locator('#address').fill(other.origin);
      await page.locator('#address').blur();
      await expect.poll(() => page.locator('#pairing').getAttribute('readonly')).toBeNull();
      expect(await page.locator('#pairing-result').isVisible()).toBe(false);
      await expect.poll(() => h.api.requests.some((r) => r.method === 'POST'), { timeout: 10_000 }).toBe(true);
      await settle();
      expect([await stored('address'), await stored('pairing')]).toEqual([other.origin, undefined]);
      expect(await page.locator('#pairing-result').isVisible()).toBe(false);
    } finally {
      await other.close();
      await forget();
    }
  });

  it('a Test started while the save reads storage does not cancel the save, even when it fails', async () => {
    const gone = await startFakeApi();
    await gone.close();
    await seed({ address: h.api.origin, rules: [{ id: 'old', pattern: {} }], hidden: [] });
    await hold(['address', 'pairing']);
    await page.locator('#address').fill(gone.origin);
    await page.locator('#address').blur();
    await held();
    await page.locator('#test').click();
    expect(await resultText()).toBe(TEXTS.unreachable);
    await release();
    expect([await stored('address'), await stored('rules')]).toEqual([gone.origin, undefined]);
    expect(await page.locator('#result').textContent()).toBe(TEXTS.unreachable); // the save does not wipe the outcome
  });

  it('a save superseded while it reads storage still saves the address, but stores no rules', async () => {
    await seed({ address: '', hidden: [] });
    await h.worker.evaluate(() => chrome.storage.local.remove('rules'));
    await openWebFold();
    await hold(['address', 'pairing']);
    await page.locator('#address').fill(h.api.origin);
    await page.locator('#address').blur();
    await held();
    await junk();
    await release();
    await expect.poll(() => stored('address')).toBe(h.api.origin);
    await page.waitForTimeout(500);
    expect(await stored('rules')).toBeUndefined();
  });

  it('a save still reading storage when a check connects writes nothing', async () => {
    await seed({ address: '', hidden: [] });
    h.api.pairingKey = KEY;
    try {
      await openWebFold();
      await hold(['address', 'pairing']);
      await page.locator('#address').fill('https://web.example');
      await page.locator('#address').blur();
      await held();
      await paste(code());
      await expect.poll(() => page.locator('#pairing-result').textContent()).toContain(TEXTS.connectedTitle(apiPort()));
      await release();
      expect([await stored('address'), await stored('pairing')]).toEqual([h.api.origin, { port: apiPort(), key: KEY }]);
    } finally {
      await forget();
    }
  });

  it('a save superseded during its rules fetch stores no rules', async () => {
    await seed({ address: '', hidden: [] });
    await h.worker.evaluate(() => chrome.storage.local.remove('rules'));
    h.api.rulesDelayMs = 800;
    await openWebFold();
    await page.locator('#address').fill(h.api.origin);
    await page.locator('#address').blur();
    await expect.poll(() => h.api.requests.length).toBe(1);
    await junk();
    await page.waitForTimeout(1_500);
    expect(await stored('rules')).toBeUndefined();
  });

  it('a check superseded while it stores rules does not announce or move focus', async () => {
    await seed({ address: '', hidden: [] });
    h.api.pairingKey = KEY;
    try {
      await hold(['address', 'pairing']);
      await paste(code());
      await held();
      await openWebFold();
      await page.locator('#address').fill('http://example.com');
      await page.locator('#test').click();
      // The box shows what was committed, and is free again.
      expect(await page.locator('#pairing-result').textContent()).toContain(TEXTS.connectedTitle(apiPort()));
      await release();
      expect(await page.locator('#say-alert').textContent()).toBe(TEXTS.badAddress);
      expect(await active()).not.toBe('repaste');
    } finally {
      await forget();
    }
  });

  it('a web Test superseded while it stores rules says nothing', async () => {
    await seed({ address: 'https://web.example', hidden: [] });
    try {
      await page.locator('#desk-fold > summary').click();
      await hold(['address', 'pairing'], 2);
      await page.locator('#address').evaluate((i: HTMLInputElement, v) => (i.value = v), h.api.origin);
      await page.locator('#test').click();
      await held();
      await junk();
      await release();
      expect(await page.locator('#result').textContent()).toBe('');
    } finally {
      await forget();
    }
  });

  /** Holds the page's next storage.local.set until release(), or until reject() makes it fail. */
  const holdWrite = () =>
    page.evaluate(() => {
      const area = chrome.storage.local as unknown as { set: (v: unknown) => Promise<void> };
      const real = area.set.bind(area);
      const w = window as unknown as { held: boolean; release: () => void; reject: () => void };
      const gate = new Promise<void>((resolve, reject) => {
        w.release = resolve;
        w.reject = () => reject(new Error('write failed'));
      });
      w.held = false;
      area.set = async (v) => {
        area.set = real;
        await real(v);
        w.held = true;
        await gate;
      };
    });
  const reject = async () => {
    await page.evaluate(() => (window as unknown as { reject: () => void }).reject());
    await settle();
  };
  const readOnly = () => page.locator('#pairing').evaluate((i: HTMLInputElement) => i.readOnly);

  it('Enter while a check runs does not start a second one', async () => {
    await seed({ address: '', hidden: [] });
    h.api.pairingKey = KEY;
    h.api.rulesDelayMs = 800;
    try {
      await paste(code());
      await expect.poll(readOnly).toBe(true);
      await page.locator('#pairing').press('Enter');
      await expect.poll(() => page.locator('#pairing-result').textContent(), { timeout: 10_000 }).toContain(TEXTS.connectedTitle(apiPort()));
      await page.waitForTimeout(1_200); // a second check would still be asking
      expect(h.api.requests.filter((r) => r.method === 'POST').length).toBe(1);
    } finally {
      await forget();
    }
  });

  it('connected: an emptied field goes back to the connected status, even after a bad code', async () => {
    await desktopSeed();
    try {
      await page.locator('#repaste').click();
      await junk();
      await page.locator('#pairing').fill('');
      await page.locator('#pairing').blur();
      await expect.poll(() => page.locator('#pairing-result').textContent()).toContain(TEXTS.connectedTitle(apiPort()));
      expect(await page.locator('#pairing-result').getAttribute('class')).toBe('ok');
      expect(await page.locator('#pairing').getAttribute('aria-invalid')).toBeNull();
    } finally {
      await forget();
    }
  });

  it('a failed write does not leave the field locked', async () => {
    await seed({ address: '', hidden: [] });
    h.api.pairingKey = KEY;
    try {
      await holdWrite();
      await paste(code());
      await held();
      await reject();
      expect(await readOnly()).toBe(false);
      expect(await page.locator('#pairing').getAttribute('aria-busy')).toBeNull();
    } finally {
      await forget();
    }
  });

  it('a failed write of a superseded check leaves the newer check locked', async () => {
    await seed({ address: '', hidden: [] });
    h.api.pairingKey = KEY;
    try {
      await holdWrite();
      await paste(code());
      await held();
      await page.evaluate(() => {
        const w = window as unknown as { reject: () => void; rejectFirst: () => void };
        w.rejectFirst = w.reject;
      });
      await hold(['address']); // parks the second check, so it is in flight while the first one fails
      await page.locator('#repaste').click();
      await page.locator('#pairing').dispatchEvent('paste');
      await held();
      // Unhandled rejections are reported after the microtasks, so the first check's `finally` has run.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            window.addEventListener('unhandledrejection', () => resolve(), { once: true });
            (window as unknown as { rejectFirst: () => void }).rejectFirst();
          }),
      );
      expect(await readOnly(), "a superseded check unlocked the newer check's field").toBe(true);
      await release();
      await expect.poll(readOnly).toBe(false);
    } finally {
      await forget();
    }
  });

  // The next three: storage changes under the page (as a second Options tab would), so no newer action supersedes it
  // and only the currency check keeps the old app's rules out.
  it('a code check stores no rules once the pairing changed under it (I22)', async () => {
    await seed({ address: '', hidden: [] });
    await h.worker.evaluate(() => chrome.storage.local.remove('rules'));
    h.api.pairingKey = KEY;
    try {
      await holdWrite();
      await paste(code());
      await held();
      await h.worker.evaluate((v) => chrome.storage.local.set(v), { pairing: { port: apiPort(), key: 'B'.repeat(43) } });
      await release();
      await expect.poll(active).toBe('repaste'); // the check has run to its end
      expect(await stored('rules'), 'the code check stored rules for a pairing no longer in use').toBeUndefined();
    } finally {
      await forget();
    }
  });

  it('an address save stores no rules once the address changed during its rules fetch (I22)', async () => {
    await seed({ address: '', hidden: [] });
    await h.worker.evaluate(() => chrome.storage.local.remove('rules'));
    await openWebFold();
    await holdRules();
    await page.locator('#address').fill(h.api.origin);
    await page.locator('#address').blur();
    await held();
    await h.worker.evaluate(() => chrome.storage.local.set({ address: 'http://127.0.0.1:1' }));
    // The save shows nothing when it ends, so watch for its storage step: the currency read, or a write of rules.
    await page.evaluate(() => {
      const area = chrome.storage.local as unknown as Record<'get' | 'set', (v: unknown) => Promise<unknown>>;
      const w = window as unknown as { stepped: boolean };
      w.stepped = false;
      for (const name of ['get', 'set'] as const) {
        const real = area[name].bind(area);
        area[name] = async (v) => {
          const out = await real(v);
          w.stepped = true;
          return out;
        };
      }
    });
    await release();
    await expect.poll(() => page.evaluate(() => (window as unknown as { stepped: boolean }).stepped)).toBe(true);
    await page.evaluate(() => chrome.storage.local.get(null)); // queued behind any write the step led to
    expect(await stored('rules'), 'the address save stored rules for an address no longer in use').toBeUndefined();
  });

  it('a web Test stores no rules once the address changed under it (I22)', async () => {
    await seed({ address: h.api.origin, hidden: [] });
    await h.worker.evaluate(() => chrome.storage.local.remove('rules'));
    try {
      await page.locator('#desk-fold > summary').click();
      await holdWrite();
      await page.locator('#test').click();
      await held();
      await h.worker.evaluate(() => chrome.storage.local.set({ address: 'http://127.0.0.1:1' }));
      await release();
      await expect.poll(() => page.locator('#result').textContent()).toContain(TEXTS.answered); // the Test has run to its end
      expect(await stored('rules'), 'the web Test stored rules for an address no longer in use').toBeUndefined();
    } finally {
      await forget();
    }
  });

  it('a check superseded while it writes stores no rules', async () => {
    await seed({ address: '', hidden: [] });
    await h.worker.evaluate(() => chrome.storage.local.remove('rules'));
    h.api.pairingKey = KEY;
    try {
      await holdWrite();
      await paste(code());
      await held();
      await openWebFold();
      await page.locator('#address').fill('http://example.com');
      await page.locator('#test').click(); // refused: a newer action that writes nothing
      await release();
      expect(await stored('rules')).toBeUndefined();
    } finally {
      await forget();
    }
  });

  it('a web Test superseded while it writes stores no rules', async () => {
    await seed({ address: h.api.origin, hidden: [] });
    await h.worker.evaluate(() => chrome.storage.local.remove('rules'));
    try {
      await page.locator('#desk-fold > summary').click();
      await holdWrite();
      await page.locator('#test').click();
      await held();
      await junk();
      await release();
      expect(await stored('rules')).toBeUndefined();
    } finally {
      await forget();
    }
  });

  it('re-pasting the same code keeps the rules (Review Focus 2)', async () => {
    const rules = [{ id: 'kept', pattern: { protocol: 'https', hostname: 'a.b', pathname: '/jobs/:id' } }];
    await desktopSeed({ rules });
    h.api.pairingKey = KEY;
    h.api.rulesStatus = 500;
    try {
      await page.locator('#repaste').click();
      await paste(code());
      // Wait for the success path to finish (connected rendered after the storage writes), then read the rules.
      await expect.poll(() => h.api.requests.some((r) => r.method === 'POST')).toBe(true);
      expect(await resultText2()).toContain(`Desktop app on this computer, port ${apiPort()}`);
      expect(await active()).toBe('repaste');
      expect(await stored('rules')).toEqual(rules);
      // Paste a new code empties nothing and selects what the field holds.
      await page.locator('#repaste').click();
      expect(await page.locator('#pairing-label').isVisible()).toBe(true);
      expect(await selection()).toEqual([0, code().length, code().length]);
    } finally {
      await forget();
    }
  });

  it('the app moved while Options is open: a found hint for the current key shows the moved state; one for another key does not', async () => {
    await desktopSeed();
    const errors: string[] = [];
    const onError = (e: Error) => errors.push(e.message);
    page.on('pageerror', onError);
    try {
      await record();
      await setFound({ key: KEY, port: 24719 });
      await expect.poll(() => page.locator('#pairing-result').innerText()).toContain('Desktop app on this computer, port 24719');
      expect(await page.locator('#pairing-result').innerText()).toContain(TEXTS.moved);
      await expect.poll(() => page.locator('#say-status').textContent()).toBe(`${TEXTS.connectedTitle(24719)} ${TEXTS.moved}`);
      expect(await active()).not.toBe('repaste'); // nothing the user did: the focus stays
      await setFound({ key: 'B'.repeat(43), port: 21863 }); // another key: ignored
      await setFound({ key: KEY, port: 'x' }); // not a found hint
      await h.worker.evaluate(() => chrome.storage.local.remove('found'));
      await setFound({ key: KEY, port: 26347 }); // the positive gate: handled in order after the ignored ones
      await expect.poll(() => page.locator('#pairing-result').innerText()).toContain('port 26347');
      expect((await seen()).filter((t) => t.includes('21863') || t.includes('port x'))).toEqual([]);
      expect(errors).toEqual([]);
      expect(h.api.requests).toEqual([]); // a storage change, no request
    } finally {
      page.off('pageerror', onError);
      await forget();
    }
  });

  it('a found change outside desktop mode renders nothing', async () => {
    await seed({ address: 'https://web.example', pairing: { port: apiPort(), key: KEY }, hidden: [] });
    try {
      await setFound({ key: KEY, port: 24719 });
      await settle();
      expect(await page.locator('#pairing-result').textContent()).toBe('');
    } finally {
      await forget();
    }
  });

  it('a replaced code: focusing or clicking the field again selects its text', async () => {
    await seed({ address: '', hidden: [] });
    h.api.pairingKey = 'B'.repeat(43);
    try {
      await paste(code());
      expect(await resultText2()).toContain(TEXTS.replaced);
      const collapse = () => page.locator('#pairing').evaluate((i: HTMLInputElement) => i.setSelectionRange(0, 0));
      await page.locator('#pairing').blur();
      await collapse();
      await page.locator('#pairing').focus();
      expect(await selection()).toEqual([0, code().length, code().length]);
      await collapse();
      await page.locator('#pairing').click(); // already focused: a click still selects
      expect(await selection()).toEqual([0, code().length, code().length]);
      // A refusal selects too.
      h.api.pairingKey = KEY;
      h.api.postStatus = 500;
      await page.locator('#pairing').press('Enter');
      await expect.poll(() => page.locator('#pairing-result').textContent()).toContain(TEXTS.refused(500));
      await collapse();
      await page.locator('#pairing').click();
      expect(await selection()).toEqual([0, code().length, code().length]);
      // Not for an unreachable app.
      h.api.pairingKey = null;
      await page.locator('#pairing').press('Enter');
      await expect.poll(() => page.locator('#pairing-result').textContent()).toContain(TEXTS.unreachable);
      await collapse();
      await page.locator('#pairing').focus();
      expect(await selection()).toEqual([0, 0, code().length]);
    } finally {
      await forget();
    }
  });

  /** A fresh options page whose storage reads of any of `hang` never answer. */
  async function stuckPage(hang: string[]): Promise<Page> {
    const stuck = await h.context.newPage();
    await stuck.addInitScript((hang) => {
      const area = chrome.storage.local as unknown as { get: (k: string[]) => Promise<unknown> };
      const real = area.get.bind(area);
      area.get = (k) => (k.some((x) => hang.includes(x)) ? new Promise(() => undefined) : real(k));
    }, hang);
    await stuck.goto(optionsUrl, { waitUntil: 'load' });
    return stuck;
  }

  it('the view is placed from the first read, and nothing of the connection shows before it', async () => {
    await seed({ address: h.api.origin, hidden: [] });
    const later = await stuckPage(['look', 'showPlus', 'showMenu', 'hidden']);
    const never = await stuckPage(['address']);
    try {
      await expect.poll(() => later.locator('#address').isVisible(), { timeout: 3_000 }).toBe(true);
      expect(await later.locator('#pairing').isVisible()).toBe(false);
      for (const id of ['#pairing', '#web-fold', '#desk-fold']) expect(await never.locator(id).isVisible(), id).toBe(false);
    } finally {
      await later.close();
      await never.close();
    }
  });

  it('44 px targets below 840 px are the Connection controls only', async () => {
    const height = async (selector: string) => (await page.locator(selector).first().boundingBox())?.height ?? NaN;
    const size = page.viewportSize() ?? { width: 1280, height: 720 };
    try {
      await page.setViewportSize({ width: 390, height: 800 });
      await seed({ address: h.api.origin, hidden: ['a.example'] });
      await page.locator('#desk-fold > summary').click();
      for (const id of ['#address', '#test', '#pairing', '#desk-fold > summary']) expect(await height(id), id).toBeGreaterThanOrEqual(44);
      for (const id of ['#look', 'label.check', '#hidden button']) expect(await height(id), id).toBeLessThan(44);
      await page.setViewportSize({ width: 900, height: 800 });
      expect(await height('#test')).toBeLessThan(44);
    } finally {
      await page.setViewportSize(size);
    }
  });
});
