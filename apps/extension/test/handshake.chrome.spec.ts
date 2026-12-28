// The handshake between the Job hunt page and the extension, in real Chrome (design section 4 step 3).
// Every page action comes from a fixture <script> or a real page.click, never page.evaluate (which grants user
// activation). Opens are counted by the worker's own `[jh] open options` line, not by tabs. Two app origins are two
// fixture servers on different loopback ports. Nothing here reaches prod: the harness aborts and fails on it.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { launchWithExtension, type Harness } from './harness';
import { DEFAULT_ADDRESS } from '../src/origin';

// The mode is the URL hash, because one served HTML answers every path.
const APP = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>app</title></head><body>
<button id="open" style="width:200px;height:80px">open</button>
<script>
window.__here = [];
// Every jh-ext message that reached this window from another window: proves a foreign post landed.
window.__seen = [];
addEventListener('message', (e) => { if (e.data && e.data.type === 'jh-ext-here') window.__here.push(e.data);
  if (e.source !== window && e.data && typeof e.data.type === 'string' && e.data.type.startsWith('jh-ext-')) window.__seen.push(e.data.type);
});
const mode = location.hash.slice(1);
const post = (m) => window.postMessage(m, '*');
if (mode === 'hello-on-load') post({ type: 'jh-ext-hello' });
if (mode === 'open-on-load') post({ type: 'jh-ext-open' });
// A message the page forges for itself: source is its own window, origin is not.
if (mode === 'spoof-origin') dispatchEvent(new MessageEvent('message', { data: { type: 'jh-ext-hello' }, origin: 'https://evil.example', source: window }));
if (mode.startsWith('iframe:')) {
  const f = document.createElement('iframe');
  f.src = mode.slice(7) + '#frame';
  f.width = 300; f.height = 120;
  document.body.append(f);
}
if (mode === 'frame') {
  // Into its own window and into the top page: neither may be answered or acted on.
  const both = (m) => { post(m); parent.postMessage(m, '*'); };
  both({ type: 'jh-ext-hello' });
  document.getElementById('open').onclick = () => both({ type: 'jh-ext-open' });
}
if (mode.startsWith('popup:')) {
  // Posts into a window it opened, which is not the popup's own window, so its content script must ignore it.
  document.getElementById('open').onclick = () => {
    const w = window.open(mode.slice(6));
    setTimeout(() => { w.postMessage({ type: 'jh-ext-hello' }, '*'); w.postMessage({ type: 'jh-ext-open' }, '*'); }, 1500);
  };
} else if (mode !== 'frame') {
  document.getElementById('open').onclick = () => {
    post({ type: 'jh-ext-open', address: 'https://evil.example' });
    if (mode === 'double') post({ type: 'jh-ext-open' });
    if (mode === 'forge') {
      // A forged pointerdown is not a gesture: isTrusted is false, so the second open stays refused.
      setTimeout(() => { document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); post({ type: 'jh-ext-open' }); }, 500);
    }
    if (mode === 'spam') {
      let n = 0;
      const t = setInterval(() => { post({ type: 'jh-ext-open' }); if (++n >= 20) clearInterval(t); }, 250);
    }
  };
}
</script></body></html>`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('handshake (real Chrome)', () => {
  let h: Harness;
  let a: string; // app origin A
  let b: string; // app origin B
  let page: Page;

  beforeAll(async () => {
    h = await launchWithExtension();
    a = await h.serveFixture(APP);
    b = await h.serveFixture(APP);
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(async () => {
    for (const p of h.context.pages()) await p.close();
    page = await h.context.newPage();
  });

  const setAddress = (v: string): Promise<unknown> =>
    h.worker.evaluate((address: string) => chrome.storage.local.set({ address }), v);
  const opens = (): number => h.consoleLines.filter((l) => l.text === '[jh] open options').length;
  const refusals = (reason: string): number => h.consoleLines.filter((l) => l.text === `[jh] handshake: ${reason}`).length;
  const handshakeLogs = (): number => h.consoleLines.filter((l) => l.text.startsWith('[jh] handshake:')).length;
  const heres = (p: Page): Promise<Array<Record<string, unknown>>> =>
    p.evaluate(() => (window as unknown as { __here: Array<Record<string, unknown>> }).__here);
  const seen = (p: Page): Promise<string[]> =>
    p.evaluate(() => (window as unknown as { __seen: string[] }).__seen).catch((e: unknown) => {
      if (String(e).includes('Execution context was destroyed')) return []; // a page mid-load has none yet
      throw e;
    });
  const subframe = async (p: Page, origin: string) => {
    for (let i = 0; i < 100; i += 1) {
      const f = p.frames().find((x) => x.url().startsWith(origin));
      if (f) return f;
      await sleep(50);
    }
    throw new Error('iframe never loaded');
  };
  const optionsPage = (): Page | undefined => h.context.pages().find((p) => p.url().endsWith('/options.html'));

  it('I1 here carries exactly type, version, hash, connected, and connected is false with no address', async () => {
    await setAddress('');
    await page.goto(`${a}#hello-on-load`);
    await expect.poll(async () => (await heres(page)).length).toBe(1);
    const here = (await heres(page))[0]!;
    expect(Object.keys(here).sort()).toEqual(['connected', 'hash', 'type', 'version']);
    expect(here.type).toBe('jh-ext-here');
    expect(here.connected).toBe(false);
    const manifest = (await h.worker.evaluate(() => chrome.runtime.getManifest())) as { version: string; version_name?: string };
    expect(here.version).toBe(manifest.version);
    expect(here.hash).toBe(manifest.version_name);
    expect(here.hash).toMatch(/^[0-9a-f]{12}$/);
  });

  it('I7 no reply to another origin once an address is stored; the stored origin is connected', async () => {
    await setAddress(a);
    const before = refusals('not this app');
    await page.goto(`${b}#hello-on-load`);
    await expect.poll(() => refusals('not this app')).toBeGreaterThan(before);
    await sleep(2000);
    expect(await heres(page)).toEqual([]);
    await page.goto(`${a}#hello-on-load`);
    await expect.poll(async () => (await heres(page)).length).toBe(1);
    expect((await heres(page))[0]!.connected).toBe(true);
  });

  it('I4 a cross-origin iframe gets no reply and opens nothing', async () => {
    await setAddress('');
    const before = opens();
    const askedWorker = refusals('not this app');
    const logsBefore = handshakeLogs();
    await page.goto(`${a}#iframe:${b}`);
    const frame = await subframe(page, b);
    await frame.waitForSelector('#open');
    await frame.click('#open');
    // The frame's hello (on load) and open (on click) both reached the top window; only then is "ignored" meaningful.
    await expect.poll(() => seen(page)).toEqual(expect.arrayContaining(['jh-ext-hello', 'jh-ext-open']));
    expect(await heres(page)).toEqual([]);
    expect(await frame.evaluate(() => (window as unknown as { __here: unknown[] }).__here)).toEqual([]);
    expect(opens()).toBe(before);
    // handshakeLogs() (the synchronous wrong-origin log) is the tripwire: it fires the moment a foreign post is read.
    // The reply/open checks above and the worker refusal below are secondary.
    // The frame's post into the top window is dropped on its source before anything is read or logged.
    expect(handshakeLogs()).toBe(logsBefore);
    // The frame's content script never listens, so nothing in it asked the worker (a listening one would log this).
    // The worker's refusal is async, so watch a short window instead of reading once.
    for (let i = 0; i < 10; i += 1) {
      expect(refusals('not this app')).toBe(askedWorker);
      await sleep(50);
    }
  });

  it('I3 open without user activation does nothing', async () => {
    await setAddress(a);
    const before = opens();
    const none = refusals('no activation');
    await page.goto(`${a}#open-on-load`);
    await expect.poll(() => refusals('no activation')).toBeGreaterThan(none);
    await sleep(1000);
    expect(opens()).toBe(before);
  });

  it('I13 open from an origin hello would not answer does nothing', async () => {
    await setAddress(a);
    const before = opens();
    const none = refusals('not this app');
    await page.goto(b);
    await page.click('#open');
    await expect.poll(() => refusals('not this app')).toBeGreaterThan(none);
    await sleep(1000);
    expect(opens()).toBe(before);
  });

  it.each([['an address field still shows the stored address', true], ['with no stored address the field shows the default', false]])('I2 open %s', async (_label, stored) => {
    await setAddress(stored ? a : '');
    await page.goto(a);
    const before = opens();
    await page.click('#open');
    await expect.poll(() => opens()).toBe(before + 1);
    await expect.poll(() => optionsPage()).toBeDefined();
    await expect.poll(() => optionsPage()!.locator('#show-plus').isChecked()).toBe(true); // unchecked in the HTML: init() has read storage
    await expect.poll(() => optionsPage()!.locator('#address').inputValue()).toBe(stored ? a : DEFAULT_ADDRESS); // the page fills the field after load
  });

  it('I19 one gesture opens Options once; a second real click opens again', async () => {
    await setAddress(a);
    await page.goto(`${a}#spam`);
    const before = opens();
    await page.click('#open');
    await expect.poll(() => opens()).toBe(before + 1);
    await sleep(5500); // the page keeps re-posting for 5 s, inside the activation window
    expect(opens()).toBe(before + 1);
    await optionsPage()?.close();
    await page.bringToFront();
    await sleep(1000);
    await page.click('#open');
    await expect.poll(() => opens()).toBe(before + 2);
    await sleep(1000);
    expect(opens()).toBe(before + 2);
  });

  it('I5 repeated Connect clicks reuse one Options tab', async () => {
    await setAddress('');
    await page.goto(a);
    const before = opens();
    for (let i = 1; i <= 3; i += 1) {
      await page.bringToFront();
      await sleep(1000); // a new gesture each time, outside the previous one's activation window
      await page.click('#open');
      await expect.poll(() => opens()).toBe(before + i);
      await expect.poll(() => optionsPage()).toBeDefined();
    }
    await sleep(1000);
    expect(h.context.pages().filter((p) => p.url().endsWith('/options.html')).length).toBe(1);
  });

  it('a script-made pointerdown is not a gesture', async () => {
    await setAddress(a);
    await page.goto(`${a}#forge`);
    const before = opens();
    const none = refusals('no new gesture');
    await page.click('#open');
    await expect.poll(() => refusals('no new gesture'), { timeout: 5000 }).toBeGreaterThan(none);
    await sleep(500);
    expect(opens()).toBe(before + 1);
  });

  it('the worker refuses a hello from a subframe even when asked directly', async () => {
    await setAddress('');
    await page.goto(`${a}#iframe:${b}`);
    await subframe(page, b);
    const cdp = await h.context.newCDPSession(page);
    try {
      const contexts: Array<{ id: number; origin?: string; auxData?: { frameId?: string; isDefault?: boolean } }> = [];
      cdp.on('Runtime.executionContextCreated', (e) => contexts.push(e.context));
      await cdp.send('Runtime.enable');
      const tree = (await cdp.send('Page.getFrameTree')) as { frameTree: { frame: { id: string }; childFrames?: Array<{ frame: { id: string } }> } };
      const childId = tree.frameTree.childFrames?.[0]?.frame.id;
      expect(childId).toBeDefined();
      const world = contexts.find((c) => c.auxData?.frameId === childId && c.auxData?.isDefault === false && c.origin?.startsWith('chrome-extension://'));
      expect(world).toBeDefined();
      const r = await cdp.send('Runtime.evaluate', {
        expression: `new Promise((res) => chrome.runtime.sendMessage({ type: 'hello' }, res))`,
        contextId: world!.id,
        awaitPromise: true,
        returnByValue: true,
      });
      expect(r.result.value).toEqual({ show: false, connected: false });
    } finally {
      await cdp.detach();
    }
  });

  it('two opens posted in one gesture open once', async () => {
    await setAddress(a);
    await page.goto(`${a}#double`);
    const before = opens();
    await page.click('#open');
    await expect.poll(() => opens()).toBe(before + 1);
    await sleep(1500);
    expect(opens()).toBe(before + 1);
  });

  it('a message from this window but another origin is refused and unanswered', async () => {
    await setAddress(a);
    const wrong = refusals('wrong origin');
    await page.goto(`${a}#spoof-origin`);
    await expect.poll(() => refusals('wrong origin')).toBeGreaterThan(wrong);
    await sleep(1000);
    expect(await heres(page)).toEqual([]);
  });

  it('ignores jh-ext messages from another window', async () => {
    await setAddress(a);
    const before = opens();
    const logsBefore = handshakeLogs();
    await page.goto(`${b}#popup:${a}`); // B opens the app page A and posts into it
    await page.click('#open');
    await expect.poll(() => h.context.pages().some((p) => p.url().startsWith(a))).toBe(true);
    const popup = h.context.pages().find((p) => p.url().startsWith(a));
    expect(popup).toBeDefined();
    // Wait for the foreign posts to land in the popup (they are sent 1.5 s after the click), then assert nothing happened.
    await expect.poll(() => seen(popup!), { timeout: 10_000 }).toEqual(expect.arrayContaining(['jh-ext-hello', 'jh-ext-open']));
    // Tripwire: handshakeLogs() is the synchronous wrong-origin log; the open/reply checks are secondary.
    expect(handshakeLogs()).toBe(logsBefore); // dropped on its source, not even a refusal line
    expect(opens()).toBe(before);
    expect(await heres(popup!)).toEqual([]);
  });
});
