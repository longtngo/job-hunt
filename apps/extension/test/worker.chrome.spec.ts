// The service worker, driven through the real message path: a page's content-script world sends the message,
// the worker answers, and the fake API records what it received. Nothing here talks to prod (invariant 7).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { evaluateInContentWorld, launchWithExtension, type Harness } from './harness';
import { TEXTS } from '../src/texts';

const JOB = 'https://boards.greenhouse.io/acme/jobs/1234567890';
const FIXTURE = `<!doctype html><title>fixture</title><p><a href="${JOB}">Job</a></p>`;
const SIX_MINUTES = 6 * 60 * 1000;

type Reply = { answered: boolean; value?: unknown; error?: string };

/** Sends a message from the page's content-script world and reports whether the worker answered. */
async function fromPage(page: Page, msg: unknown): Promise<Reply> {
  const reply = await evaluateInContentWorld(
    page,
    (m) =>
      chrome.runtime
        .sendMessage(m)
        .then((v) => ({ answered: true, value: v }), (e: unknown) => ({ answered: false, error: String(e) })),
    msg,
  );
  return reply as Reply;
}

/** Reads a storage key from the worker, the only context allowed to. */
async function readStore(worker: Harness['worker'], key: string): Promise<unknown> {
  const all = await worker.evaluate((k) => chrome.storage.local.get(k), key);
  return (all as Record<string, unknown>)[key];
}

/** Calls one of the worker's exposed entry points (see the comment at the bottom of background.ts). */
async function callWorker(worker: Harness['worker'], name: string, ...args: unknown[]): Promise<unknown> {
  // Playwright allows one argument per evaluate, so the call is wrapped.
  return worker.evaluate(
    async ({ n, a }) => {
      const g = globalThis as Record<string, unknown>;
      const fn = g[n] as ((...x: unknown[]) => Promise<unknown>) | undefined;
      if (!fn) throw new Error(`${n} is not exposed on the worker`);
      return fn(...(a as unknown[]));
    },
    { n: name, a: args },
  );
}

/** Waits for a page whose url starts with `prefix`, and returns every page url when it does not appear. */
async function urlsStartingWith(context: BrowserContext, prefix: string, timeoutMs = 10_000): Promise<string[]> {
  const started = Date.now();
  for (;;) {
    const urls = context.pages().map((p) => p.url());
    if (urls.some((u) => u.startsWith(prefix))) return urls;
    if (Date.now() - started > timeoutMs) return urls;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe('service worker (real Chrome)', () => {
  let h: Harness;
  let page: Page;

  beforeAll(async () => {
    h = await launchWithExtension();
    const origin = await h.serveFixture(FIXTURE);
    page = await h.context.newPage();
    await page.goto(origin, { waitUntil: 'load' });
  });

  afterAll(async () => {
    await h.close();
  });

  const posts = (): Harness['api']['requests'] =>
    h.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');
  const ruleGets = (): number => h.api.requests.filter((r) => r.method === 'GET' && r.path === '/api/job-link-rules').length;

  it('a send from the content-script world posts exactly one job', async () => {
    const before = posts().length;
    const reply = await fromPage(page, { type: 'send', url: JOB });
    expect(reply).toEqual({ answered: true, value: { ok: true } });
    const sent = posts();
    expect(sent).toHaveLength(before + 1);
    expect(sent.at(-1)?.headers['x-job-hunt']).toBe('1');
    expect(sent.at(-1)?.headers['content-type']).toBe('application/json');
    expect(sent.at(-1)?.body).toBe(JSON.stringify({ urls: [JOB] }));
  });

  // Measured: Chrome resolves runtime.sendMessage with `undefined` when a listener exists but does not answer,
  // and rejects only when no listener exists at all ("Receiving end does not exist"). So "no reply" is
  // `value === undefined` with `answered === true`; the send and state tests above prove a real answer is an
  // object, and `answered` proves the worker is listening at all.
  it('a send whose url is not http(s) makes no request and gets no answer', async () => {
    const before = h.api.requests.length;
    const reply = await fromPage(page, { type: 'send', url: 'javascript:alert(1)' });
    expect(reply.answered).toBe(true);
    expect(reply.value).toBeUndefined();
    expect(h.api.requests).toHaveLength(before);
  });

  it('a send posts the link without its tracking parameters, keeping the rest', async () => {
    const before = posts().length;
    const raw = `${JOB}?utm_source=li&gh_src=abc&keep=1#apply`;
    expect(await fromPage(page, { type: 'send', url: raw })).toEqual({ answered: true, value: { ok: true } });
    expect(posts()).toHaveLength(before + 1);
    expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: [`${JOB}?keep=1#apply`] }));
  });

  it('an unknown message type is ignored and the worker stays usable', async () => {
    const before = h.api.requests.length;
    const reply = await fromPage(page, { type: 'fetch', url: JOB });
    expect(reply.answered).toBe(true);
    expect(reply.value).toBeUndefined();
    expect(h.api.requests).toHaveLength(before);
    // The worker is still answering afterwards, so ignoring it did not take the listener down.
    expect((await fromPage(page, { type: 'send', url: JOB })).value).toEqual({ ok: true });
  });

  it('hide records the sender site and pos records the position', async () => {
    expect((await fromPage(page, { type: 'hide' })).value).toEqual({ ok: true });
    expect(await readStore(h.worker, 'hidden')).toEqual(['127.0.0.1']);
    expect((await fromPage(page, { type: 'state' })).value).toMatchObject({ hidden: true });

    await fromPage(page, { type: 'pos', x: 10, y: 20 });
    expect(await readStore(h.worker, 'pos')).toEqual({ x: 10, y: 20 });

    await h.worker.evaluate(() => chrome.storage.local.remove('hidden'));
  });

  it('a state request fetches rules only past the retry window, and drops unsafe ones', async () => {
    // One good rule and one the shared grammar rejects: three tokens, measured exponential in Node.
    h.api.rulesBody = [
      { id: 'greenhouse', pattern: { protocol: 'https', hostname: 'boards.greenhouse.io', pathname: '/:board/jobs/:id' } },
      { id: 'unsafe', pattern: { protocol: 'https', hostname: 'a.b', pathname: '/*-*-*-*/job/*' } },
    ];
    // Playwright passes one argument, so the age travels inside an object.
    const seed = (ageMs: number): Promise<unknown> =>
      h.worker.evaluate(
        ({ back }) => {
          void chrome.storage.local.remove(['rules', 'rulesAt']);
          return chrome.storage.local.set({ rulesTriedAt: Date.now() - back });
        },
        { back: ageMs },
      );

    // A DELTA, not an absolute count. `ruleGets()` reads this harness's request log, which already holds whatever
    // launch-time traffic produced: the content script's `askState(0)` at `document_start` and the worker's
    // install-time `refreshRules()` race for `rulesTriedAt`, so sometimes the content script fetches first and the
    // log holds one rule GET before this test starts. Measured - this test ALONE, with the other ten skipped, failed
    // 3 of 8 runs on `expect(ruleGets()).toBe(1)`; putting HEAD's `content.ts` and `background.ts` back gave the
    // same 3 of 8, so the race is pre-existing and not from the plus-sign round. Every other count site in the repo
    // already takes a delta; this was the only absolute one.
    //
    // The delta stays: concurrent callers now share one fetch (see the in-flight arm below), but the launch-time
    // traffic is still in the log before this test starts.
    const before = ruleGets();
    console.log('[worker retry window] rule GETs already in the log before this test:', before);
    await seed(SIX_MINUTES);
    const first = await fromPage(page, { type: 'state' });
    expect((first.value as { rules: Array<{ id: string }> }).rules?.map((r) => r.id)).toEqual(['greenhouse']);
    expect(await readStore(h.worker, 'rules')).toEqual([
      { id: 'greenhouse', pattern: { protocol: 'https', hostname: 'boards.greenhouse.io', pathname: '/:board/jobs/:id' } },
    ]);
    expect(ruleGets(), 'the state request past the retry window did not fetch rules exactly once').toBe(before + 1);

    // Inside the window: no request at all, and no rules to report.
    await seed(0);
    const inside = await fromPage(page, { type: 'state' });
    expect((inside.value as { rules: unknown }).rules).toBeNull();
    expect(ruleGets(), 'the state request inside the retry window fetched rules anyway').toBe(before + 1);

    // Past it again: one more request.
    await seed(SIX_MINUTES);
    await fromPage(page, { type: 'state' });
    expect(ruleGets(), 'the second trip past the retry window did not fetch again').toBe(before + 2);

    h.api.rulesBody = null;
  });

  it('concurrent state requests past the retry window share one rules fetch', async () => {
    h.api.rulesBody = null;
    // A slow answer, so the second request arrives while the first fetch is still on the wire.
    h.api.rulesDelayMs = 600;
    try {
      await h.worker.evaluate(() => {
        void chrome.storage.local.remove(['rules', 'rulesAt']);
        return chrome.storage.local.set({ rulesTriedAt: Date.now() - 6 * 60 * 1000 });
      });
      const before = ruleGets();
      const replies = await Promise.all([1, 2, 3].map(() => fromPage(page, { type: 'state' })));
      for (const r of replies) {
        expect(Array.isArray((r.value as { rules: unknown }).rules), 'a concurrent state request got no rules').toBe(true);
      }
      expect(ruleGets() - before, 'three concurrent state requests each fetched the rules').toBe(1);
    } finally {
      h.api.rulesDelayMs = 0;
    }
  });

  it('a second tab asking while the first fetch is on the wire waits for it instead of getting null', async () => {
    // Staggered, not simultaneous: the second request reads storage AFTER the first has stamped `rulesTriedAt`, so it
    // is inside the retry window with no cached rules. Only the `rulesInFlight` branch in `stateFor` gives it the list.
    h.api.rulesBody = null;
    h.api.rulesDelayMs = 800;
    const second = await h.context.newPage();
    try {
      await second.goto(page.url(), { waitUntil: 'load' });
      await h.worker.evaluate(() => {
        void chrome.storage.local.remove(['rules', 'rulesAt']);
        return chrome.storage.local.set({ rulesTriedAt: Date.now() - 6 * 60 * 1000 });
      });
      const before = ruleGets();
      const a = fromPage(page, { type: 'state' });
      await new Promise((resolve) => setTimeout(resolve, 300));
      const b = fromPage(second, { type: 'state' });
      const [ra, rb] = await Promise.all([a, b]);
      expect(Array.isArray((ra.value as { rules: unknown }).rules), 'the first tab got no rules').toBe(true);
      expect(Array.isArray((rb.value as { rules: unknown }).rules), 'the staggered second tab got null').toBe(true);
      expect(ruleGets() - before, 'the staggered second tab fetched again').toBe(1);
    } finally {
      h.api.rulesDelayMs = 0;
      await second.close();
    }
  });

  it('two overlapping refreshRules calls (a startup event during a state fetch) share one fetch', async () => {
    // The guard in `refreshRules` is reached by the second of two callers that overlap. `stateFor` cannot be that
    // caller (it checks `rulesInFlight` and calls `refreshRules` with no await between), but the install and startup
    // listeners and the Test hook call it unconditionally, so a startup event can land while a `state` fetch is open.
    h.api.rulesBody = null;
    h.api.rulesDelayMs = 600;
    try {
      await h.worker.evaluate(() => chrome.storage.local.remove(['rules', 'rulesAt']));
      const before = ruleGets();
      const both = (await h.worker.evaluate(async () => {
        const fn = (globalThis as Record<string, unknown>).jhRefreshRules as () => Promise<unknown[] | null>;
        const first = fn();
        await new Promise((resolve) => setTimeout(resolve, 200));
        return Promise.all([first, fn()]);
      })) as Array<unknown[] | null>;
      expect(Array.isArray(both[0]) && Array.isArray(both[1]), 'an overlapping caller got no rules').toBe(true);
      expect(ruleGets() - before, 'two overlapping refreshRules calls each fetched').toBe(1);
    } finally {
      h.api.rulesDelayMs = 0;
    }
  });

  it('a worker rules fetch that outlives an address change does not store the old address rules', async () => {
    h.api.rulesBody = null;
    h.api.rulesDelayMs = 800;
    try {
      await h.worker.evaluate(() => chrome.storage.local.remove(['rules', 'rulesAt']));
      const pending = callWorker(h.worker, 'jhRefreshRules');
      await new Promise((resolve) => setTimeout(resolve, 300));
      // What an options save does while the fetch is on the wire.
      await h.worker.evaluate(() => chrome.storage.local.set({ address: 'http://127.0.0.1:1' }));
      expect(await pending, 'the stale fetch reported rules').toBeNull();
      expect(await readStore(h.worker, 'rules'), "the old address's rules were stored").toBeUndefined();
    } finally {
      h.api.rulesDelayMs = 0;
      await h.worker.evaluate((address) => chrome.storage.local.set({ address }), h.api.origin);
    }
  });

  it('a failing rules endpoint leaves state.rules null', async () => {
    h.api.rulesStatus = 500;
    await h.worker.evaluate(
      ({ back }) => {
        void chrome.storage.local.remove(['rules', 'rulesAt']);
        return chrome.storage.local.set({ rulesTriedAt: Date.now() - back });
      },
      { back: SIX_MINUTES },
    );
    const reply = await fromPage(page, { type: 'state' });
    expect((reply.value as { rules: unknown }).rules).toBeNull();
    h.api.rulesStatus = 200;
  });

  it('refreshRules keeps the cached list when nothing passes, and does nothing when the address is unset', async () => {
    h.api.rulesBody = [{ id: 'unsafe', pattern: { protocol: 'https', hostname: 'a.b', pathname: '/*-*-*-*/job/*' } }];
    await h.worker.evaluate(() =>
      chrome.storage.local.set({ rules: [{ id: 'kept', pattern: { protocol: 'https', hostname: 'a.b', pathname: '/jobs/:id' } }] }),
    );
    expect(await callWorker(h.worker, 'jhRefreshRules')).toBeNull();
    // The design keeps the cached list rather than storing an empty one, which would hide every plus sign.
    expect((await readStore(h.worker, 'rules') as Array<{ id: string }>).map((r) => r.id)).toEqual(['kept']);
    h.api.rulesBody = null;

    await h.worker.evaluate(() => chrome.storage.local.set({ address: '' }));
    const before = ruleGets();
    expect(await callWorker(h.worker, 'jhRefreshRules')).toBeNull();
    expect(ruleGets()).toBe(before);
    await h.worker.evaluate((address) => chrome.storage.local.set({ address }), h.api.origin);
  });

  it('open creates a tab at the stored address only, and is a no-op when the address is unset', async () => {
    const before = h.context.pages().length;
    await h.worker.evaluate(() => chrome.storage.local.set({ address: '' }));
    expect((await fromPage(page, { type: 'open' })).value).toEqual({ ok: false });
    expect(h.context.pages()).toHaveLength(before);

    await h.worker.evaluate((address) => chrome.storage.local.set({ address }), h.api.origin);
    // The reply says whether chrome.tabs.create ran at all; the page list says where it landed.
    expect((await fromPage(page, { type: 'open' })).value).toEqual({ ok: true });
    expect(await urlsStartingWith(h.context, h.api.origin)).toHaveLength(before + 1);

    // The options page is the extension's own, not the app's.
    expect((await fromPage(page, { type: 'open', page: 'options' })).value).toEqual({ ok: true });
    expect((await urlsStartingWith(h.context, 'chrome-extension://')).some((u) => u.endsWith('/options.html'))).toBe(true);
  });

  it('open in desktop mode opens no tab and says to open the desktop app', async () => {
    const port = Number(new URL(h.api.origin).port);
    await h.worker.evaluate((v) => chrome.storage.local.set(v), { address: h.api.origin, pairing: { port, key: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8' } });
    const before = h.context.pages().length;
    try {
      expect((await fromPage(page, { type: 'open' })).value).toEqual({ ok: false, reason: TEXTS.openDesktop });
      expect(h.context.pages()).toHaveLength(before);
    } finally {
      await h.worker.evaluate(() => chrome.storage.local.remove('pairing'));
    }
  });

  // A real click on the browser's own menu cannot be produced: this proves the registration, and the next test calls
  // the registered function by hand.
  it('a click on the menu item is listened for', async () => {
    expect(await h.worker.evaluate(() => chrome.contextMenus.onClicked.hasListeners())).toBe(true);
    // The one the next test calls by hand, not just any listener.
    expect(await h.worker.evaluate(() => chrome.contextMenus.onClicked.hasListener((globalThis as never as { jhOnMenu: () => void }).jhOnMenu))).toBe(true);
  });

  it('the item sends its link, and an unknown item sends nothing', async () => {
    const tabId = await h.worker.evaluate(async () => (await chrome.tabs.query({})).find((t) => t.id !== undefined)?.id);
    const before = posts().length;
    await callWorker(h.worker, 'jhOnMenu', { menuItemId: 'jh-send', linkUrl: JOB }, { id: tabId });
    expect(posts()).toHaveLength(before + 1);
    expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: [JOB] }));

    await callWorker(h.worker, 'jhOnMenu', { menuItemId: 'jh-other', linkUrl: JOB }, { id: tabId });
    expect(posts(), 'an unknown menu item sent its link').toHaveLength(before + 1);
  });

  it('a context-menu send on a tab with no content script falls back to a notification', async () => {
    // Its own harness: the spy replaces chrome.notifications.create for the whole worker.
    const guard = await launchWithExtension();
    try {
      const blank = await guard.context.newPage();
      await blank.goto('about:blank');
      const tabId = await guard.worker.evaluate(async () => {
        const tabs = await chrome.tabs.query({});
        return tabs.find((t) => typeof t.id === 'number')?.id ?? null;
      });
      expect(tabId).not.toBeNull();

      await guard.worker.evaluate(() => {
        const g = globalThis as Record<string, unknown>;
        g.jhNotes = [];
        const n = chrome.notifications as unknown as Record<string, unknown>;
        n.create = (...args: unknown[]) => {
          (g.jhNotes as unknown[]).push(args);
          return Promise.resolve('jh-test');
        };
      });

      await callWorker(guard.worker, 'jhMenuClick', { linkUrl: JOB }, { id: tabId });

      const notes = (await guard.worker.evaluate(() => (globalThis as Record<string, unknown>).jhNotes)) as unknown[][];
      expect(notes).toHaveLength(1);
      // notes[0] is the argument list: [id, options].
      expect(notes[0]?.[1]).toMatchObject({ type: 'basic', title: 'Job hunt', message: 'Sent to Job hunt' });

      const sent = guard.api.requests.filter((r) => r.method === 'POST');
      expect(sent).toHaveLength(1);
      expect(sent[0]?.body).toBe(JSON.stringify({ urls: [JOB] }));
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  it('a context-menu click on a non-http link posts nothing and says Not a link', async () => {
    // Invariant 3: one http(s) URL per user action. The menu's linkUrl is whatever the link's href resolved to.
    const guard = await launchWithExtension();
    try {
      const blank = await guard.context.newPage();
      await blank.goto('about:blank');
      const tabId = await guard.worker.evaluate(async () => {
        const tabs = await chrome.tabs.query({});
        return tabs.find((t) => typeof t.id === 'number')?.id ?? null;
      });
      await guard.worker.evaluate(() => {
        const g = globalThis as Record<string, unknown>;
        g.jhNotes = [];
        const n = chrome.notifications as unknown as Record<string, unknown>;
        n.create = (...args: unknown[]) => {
          (g.jhNotes as unknown[]).push(args);
          return Promise.resolve('jh-test');
        };
      });
      const bad = ['javascript:alert(1)', 'file:///etc/passwd', 'mailto:a@b.c', 'not a url'];
      for (const linkUrl of bad) await callWorker(guard.worker, 'jhMenuClick', { linkUrl }, { id: tabId });
      // Control: an http link through the same path does post, so the count below is not a dead path.
      await callWorker(guard.worker, 'jhMenuClick', { linkUrl: JOB }, { id: tabId });
      // The right-click path strips tracking parameters too, and still sends the link (a second http control).
      await callWorker(guard.worker, 'jhMenuClick', { linkUrl: `${JOB}?utm_medium=x&trk=y` }, { id: tabId });

      const sent = guard.api.requests.filter((r) => r.method === 'POST');
      expect(sent.map((r) => r.body), 'a non-http link was sent, or the right-click link kept its tracking').toEqual([
        JSON.stringify({ urls: [JOB] }),
        JSON.stringify({ urls: [JOB] }),
      ]);
      const notes = (await guard.worker.evaluate(() => (globalThis as Record<string, unknown>).jhNotes)) as unknown[][];
      expect(
        notes.map((n) => (n[1] as { message?: string }).message),
        'a non-http link did not end in the Not a link X',
      ).toEqual([...bad.map(() => TEXTS.notALink), TEXTS.sent, TEXTS.sent]);
    } finally {
      await guard.close();
    }
  });

  it('a refusal comes back with its code, and a dead app with the unreachable text', async () => {
    // Its own harness: stopping the fake API would break every other test in this file.
    const guard = await launchWithExtension();
    try {
      const origin = await guard.serveFixture(FIXTURE);
      const page2 = await guard.context.newPage();
      await page2.goto(origin, { waitUntil: 'load' });

      guard.api.postStatus = 403;
      expect((await fromPage(page2, { type: 'send', url: JOB })).value).toEqual({
        ok: false,
        reason: 'Job hunt refused the link (HTTP 403)',
      });

      guard.api.postStatus = null;
      guard.api.stopListening();
      expect((await fromPage(page2, { type: 'send', url: JOB })).value).toEqual({
        ok: false,
        reason: "Couldn't reach Job hunt - is it running?",
      });
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  it('every request in the run went to the fake API and carried one http url', () => {
    // The harness aborts and records any prod-host request, and close() throws on a non-empty record.
    expect(h.prodHits).toHaveLength(0);
    // sec-fetch-dest separates the worker's fetch() calls from the tab the open test navigates. The
    // toBeGreaterThan proves the filter sees something, so an empty match cannot pass silently.
    const fetches = h.api.requests.filter((r) => r.headers['sec-fetch-dest'] === 'empty');
    expect(fetches.length).toBeGreaterThan(0);
    expect(fetches.every((r) => r.path === '/api/jobs' || r.path === '/api/job-link-rules')).toBe(true);
    for (const r of posts()) {
      const body = JSON.parse(r.body) as { urls?: string[] };
      expect(body.urls).toHaveLength(1);
      expect(body.urls?.[0]).toMatch(/^https?:\/\//);
    }
  });
});