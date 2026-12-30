// The once-per-site question in Chrome's own popup, the toolbar icon and "Forget them", in real Chrome. A fake app
// answers /api/fill; the vendor hosts are local fixtures; nothing leaves the machine. Headless Chrome has no toolbar to
// click, so the icon's press is its registered listener, and Escape does not close its popup.
import { readFileSync, mkdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEXTS } from '../src/texts';
import { askPages, noQuestion, question } from './ask-popup';
import { launchWithExtension, type Harness } from './harness';

/** Set to keep pictures of the question and the Options line. */
const SHOTS = process.env.JH_SHOTS;
const FORM = `<!doctype html><title>Apply</title><style>body{margin:0;min-height:600px}</style>
<form><label>Full name<input name="name"></label><label>Email<input type="email" name="email"></label><button type="button">Submit application</button></form>`;
const gh = (board: string) => `https://job-boards.greenhouse.io/embed/job_app?for=${board}&token=1`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(read: () => Promise<T> | T, ok: (v: T) => boolean, ms = 15_000): Promise<T> {
  for (const started = Date.now(); ; await wait(100)) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() - started > ms) throw new Error(`still ${JSON.stringify(v)} after ${ms} ms`);
  }
}

describe('the question in Chrome\'s popup (real Chrome)', () => {
  let h: Harness;
  let server: Server;
  let origin: string;
  let page: Page;
  const posts: Array<{ fields: Array<{ id: string }> }> = [];
  const pages: Record<string, string> = {};

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const path = req.url ?? '/';
        if (!path.startsWith('/api/')) {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          return void res.end(pages[path] ?? FORM);
        }
        if (!path.startsWith('/api/fill')) return void res.writeHead(404).end();
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
        if (req.method === 'POST') posts.push(body);
        res.writeHead(200, { 'content-type': 'application/json' });
        const items = (posts.at(-1)?.fields ?? []).map((f) => ({ id: f.id, required: false, state: 'fill', value: 'ann@example.test', from: 'details' }));
        res.end(JSON.stringify({ id: `run-${posts.length}`, job: null, items }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    h = await launchWithExtension({ address: origin });
    const html = { contentType: 'text/html; charset=utf-8', body: FORM };
    for (const host of ['https://job-boards.greenhouse.io/**', 'https://jobs.lever.co/**']) await h.context.route(host, (r) => r.fulfill(html));
  });
  afterAll(async () => {
    await h.close();
    server.closeAllConnections();
    server.close();
  });
  beforeEach(async () => {
    await h.worker.evaluate(async () => {
      await chrome.storage.local.remove('fillSites');
      await chrome.storage.session.clear();
      for (const id of Object.keys(await new Promise<object>((r) => chrome.notifications.getAll(r)))) await chrome.notifications.clear(id);
    });
    posts.length = 0;
    page = await h.context.newPage();
  });
  afterEach(async () => {
    for (const p of h.context.pages()) await p.close();
    await noQuestion(h);
  });

  const tabId = () => h.worker.evaluate(async (url) => (await chrome.tabs.query({})).filter((t) => t.url === url).at(-1)!.id!, page.url());
  /** The toolbar icon's press on the tab. */
  const icon = async () => h.worker.evaluate((id) => (globalThis as never as { jhOnAction: (t: { id: number }) => Promise<void> }).jhOnAction({ id }), await tabId());
  async function open(url: string, p = page) {
    await p.goto(url, { waitUntil: 'load' });
    // The content script's own report of its two fields.
    await wait(800);
  }
  const framing = async (src: string) => {
    const path = `/company-${Math.random().toString(36).slice(2)}`;
    pages[path] = `<!doctype html><title>company</title><iframe src="${src}" style="width:600px;height:400px;border:0"></iframe>`;
    await open(origin + path);
    await wait(500);
  };
  const sites = () => h.worker.evaluate(async () => ((await chrome.storage.local.get('fillSites'))['fillSites'] as string[] | undefined) ?? null);
  const runs = () => h.worker.evaluate(async () => Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith('run:')).length);
  const popupOf = async () => h.worker.evaluate(async (id) => chrome.action.getPopup({ tabId: id }), await tabId());
  const notes = () => h.worker.evaluate(async () => Object.keys(await new Promise<object>((r) => chrome.notifications.getAll(r))).length);
  const value = (p: Page = page) => p.locator('input[name=name]').inputValue();
  const bar = async () => {
    const cdp = await page.context().newCDPSession(page);
    try {
      const { nodes } = await cdp.send('Accessibility.getFullAXTree', {});
      return nodes.map((n: { name?: { value?: string } }) => n.name?.value ?? '');
    } finally {
      await cdp.detach();
    }
  };
  /** Nothing given, nothing stored, no run left, and the icon's click is the icon's again. */
  async function nothing() {
    await noQuestion(h);
    await until(runs, (n) => n === 0);
    expect([await sites(), posts.length, await value(), await popupOf()]).toEqual([null, 0, '', '']);
  }

  it('the first press asks in the popup, yes fills, and the second time there is no question', async () => {
    await open(`${origin}/a`);
    await icon();
    const p = await question(h);
    expect(await p.run('[document.getElementById("question").textContent, document.getElementById("site").textContent]')).toEqual([TEXTS.askSite('127.0.0.1'), '127.0.0.1']);
    expect(await popupOf()).toContain('ask.html');
    expect(await bar()).not.toContain(TEXTS.askSite('127.0.0.1'));
    await wait(500);
    expect(posts).toHaveLength(0);
    await (await question(h, true)).click('yes');
    await until(() => value(), (v) => v === 'ann@example.test');
    expect(await sites()).toEqual([origin]);
    await noQuestion(h);
    expect(await popupOf()).toBe('');

    await open(`${origin}/b`);
    await icon();
    await until(() => value(), (v) => v === 'ann@example.test');
    expect(await askPages(h)).toEqual([]);
  });

  it('a second press shows the same question, not another', async () => {
    await open(`${origin}/a`);
    await icon();
    const first = await question(h);
    await icon();
    await wait(500);
    expect((await askPages(h)).map((t) => t.url)).toEqual([first.url]);
  });

  it('another board asks again, in a vendor\'s frame on a company page', async () => {
    await framing(gh('Acme'));
    await icon();
    const p = await question(h, true);
    expect(await p.run('document.getElementById("question").textContent')).toBe(TEXTS.askBoard('Acme', 'greenhouse.io'));
    expect(await p.run('document.getElementById("site").textContent')).toBe('job-boards.greenhouse.io');
    await p.click('yes');
    const frame = () => page.frames().find((f) => f.url().includes('greenhouse'))!;
    await until(() => frame().locator('input[name=name]').inputValue(), (v) => v === 'ann@example.test');
    await noQuestion(h);
    await framing(gh('Other'));
    await icon();
    expect(await (await question(h)).run('document.getElementById("question").textContent')).toBe(TEXTS.askBoard('Other', 'greenhouse.io'));
    expect(posts).toHaveLength(1);
  });

  it('an address with no board to name asks each time', async () => {
    for (let visit = 1; visit <= 2; visit++) {
      await open('https://jobs.lever.co/a%20b');
      await icon();
      await (await question(h, true)).click('yes');
      await until(() => posts.length, (n) => n === visit);
    }
    expect(await sites()).toBeNull();
  });

  it('a long board name is cut, whole below, and the site is whole on its own line', async () => {
    const board = 'greenhouse.io-Google-official-careers-and-nothing-else-at-all_01';
    await open(`https://job-boards.greenhouse.io/${board}`);
    await icon();
    const p = await question(h);
    expect(await p.run('["question", "board", "site"].map((id) => document.getElementById(id).textContent)')).toEqual(
      [TEXTS.askBoard(`${board.slice(0, 40)}…`, 'greenhouse.io'), board, 'job-boards.greenhouse.io']);
    // Nothing is wider than the popup.
    expect(await p.run('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await p.shot(`${SHOTS}/long-board.png`); }
  });

  it('/evilco/jobs/9?for=acme names neither company', async () => {
    await open('https://job-boards.greenhouse.io/evilco/jobs/9?for=acme');
    await icon();
    const p = await question(h, true);
    expect(await p.run('document.body.innerText')).not.toMatch(/evilco|acme/i);
    await p.click('yes');
    await until(() => posts.length, (n) => n === 1);
    expect(await sites()).toBeNull();
  });

  it.each([150, 400])('a second click %i ms after the question is up does not answer yes', async (after) => {
    await open(`${origin}/a`);
    await icon();
    const p = await question(h);
    const at = await p.centre('yes');
    await wait(after);
    await p.mouse(at);
    await wait(300);
    expect([(await askPages(h)).length, await sites(), posts.length]).toEqual([1, null, 0]);
    // The control: the same place takes a press once it is armed.
    await (await question(h, true)).mouse(at);
    await until(() => posts.length, (n) => n === 1);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['"Not now"', async () => (await question(h)).click('no')],
    ['the popup closing, as Escape does', async () => (await question(h)).run('window.close()')],
    ['a press elsewhere', () => page.mouse.click(400, 500)],
    ['a switch to another tab', async () => { await h.context.newPage(); await wait(300); await page.bringToFront(); }],
    ['an alert of the page', async () => {
      page.once('dialog', (d) => void setTimeout(() => void d.dismiss(), 500));
      await page.evaluate(() => setTimeout(() => alert('x'), 0));
    }],
    ['a window the page opens on a press', async () => {
      await page.evaluate(() => (document.body.onclick = () => window.open('about:blank', 'w', 'width=300,height=200')));
      await page.mouse.click(400, 500);
    }],
    ['the page leaving', () => page.goto(`${origin}/b`)],
  ])('%s gives nothing', async (_name, act) => {
    await open(`${origin}/a`);
    await icon();
    await question(h);
    await act();
    await nothing();
  });

  it('full screen: the same page in a small window, closed by the answer or by leaving the tab, and only ever one', async () => {
    await open(`${origin}/a`);
    const windows = () => h.worker.evaluate(async () => (await chrome.windows.getAll()).map((w) => w.type));
    await h.worker.evaluate(async (id) => chrome.windows.update((await chrome.tabs.get(id)).windowId, { state: 'fullscreen' }), await tabId());
    try {
      await wait(500);
      await icon();
      await question(h);
      await icon();
      await wait(500);
      expect([await windows(), (await askPages(h)).length]).toEqual([['normal', 'popup'], 1]);
      expect(await popupOf()).toBe('');
      const other = await h.context.newPage();
      await nothing();
      await other.close();

      await page.bringToFront();
      await icon();
      await (await question(h, true)).click('yes');
      await until(() => value(), (v) => v === 'ann@example.test');
      await noQuestion(h);
      expect(await windows()).toEqual(['normal']);
    } finally {
      await h.worker.evaluate(async (id) => chrome.windows.update((await chrome.tabs.get(id)).windowId, { state: 'normal' }), await tabId());
    }
  });

  it('Chrome refusing otherwise: the corner says to press again, and no run is left', async () => {
    await open(`${origin}/a`);
    const id = await tabId();
    const front = await h.context.newPage();
    // A tab that is not in front has no popup to open.
    await h.worker.evaluate((id) => (globalThis as never as { jhOnAction: (t: { id: number }) => Promise<void> }).jhOnAction({ id }), id);
    await front.close();
    await page.bringToFront();
    await until(bar, (n) => n.includes(TEXTS.couldNotAsk));
    await nothing();
  });

  it('the icon where nothing can run: a notification, and nothing else', async () => {
    await page.goto('chrome://version');
    await h.worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true });
      await (globalThis as never as { jhOnAction: (t: { id: number }) => Promise<void> }).jhOnAction({ id: tab.id! });
    });
    await until(notes, (n) => n === 1);
    expect([await runs(), await askPages(h)]).toEqual([0, []]);
  });

  it('the icon where the page can show it says it there, and no notification', async () => {
    await open(`${origin}/a`);
    await h.worker.evaluate((o) => chrome.storage.local.set({ pairing: { port: Number(new URL(o).port), key: 'k'.repeat(43) } }), origin);
    try {
      await icon();
      await until(bar, (n) => n.includes(TEXTS.fillDesktop));
      expect([await notes(), await askPages(h), await runs()]).toEqual([0, [], 0]);
    } finally {
      await h.worker.evaluate(() => chrome.storage.local.remove('pairing'));
    }
  });

  it('Options counts the sites and forgets them; a run already open stays, and the next press asks again', async () => {
    await h.worker.evaluate((o) => chrome.storage.local.set({ fillSites: [o, 'https://job-boards.greenhouse.io acme'] }), origin);
    await open(`${origin}/a`);
    await icon();
    await until(() => value(), (v) => v === 'ann@example.test');
    const options = await h.context.newPage();
    await options.goto(await h.worker.evaluate(() => chrome.runtime.getURL('options.html')));
    const line = options.locator('#said-yes');
    await until(() => line.textContent(), (t) => t === TEXTS.saidYes(2));
    const forget = options.getByRole('button', { name: TEXTS.forgetSites });
    expect(await forget.getAttribute('aria-describedby')).toBe('said-yes');
    if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await options.screenshot({ path: `${SHOTS}/options-two.png`, fullPage: true }); }
    const before = await runs();
    await forget.focus();
    await options.keyboard.press('Enter');
    await until(() => line.textContent(), (t) => t === TEXTS.noSites);
    expect([await sites(), await forget.isVisible(), await runs()]).toEqual([null, false, before]);
    expect(await options.evaluate(() => document.activeElement?.id)).toBe('said-yes');
    if (SHOTS) await options.screenshot({ path: `${SHOTS}/options-none.png`, fullPage: true });
    await options.close();
    await open(`${origin}/b`);
    await icon();
    await question(h);
  });

  it.each(['light', 'dark'] as const)('axe finds nothing in the question, and it holds at 200% (%s)', async (scheme) => {
    await open(`https://job-boards.greenhouse.io/${'Acme-Robotics-and-Very-Long-Holdings-Europe'}`);
    await icon();
    const p = await question(h);
    await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
    await p.run(`${axe}; 0`);
    const found = () => p.run<string[]>('axe.run(document, { rules: { region: { enabled: false } } }).then((r) => r.violations.map((v) => v.id))');
    for (const armed of [false, true]) {
      if (armed) await question(h, true);
      expect(await found()).toEqual([]);
      if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await p.shot(`${SHOTS}/ask-${scheme}${armed ? '' : '-unarmed'}.png`); }
    }
    await p.run("document.documentElement.style.zoom = '2'");
    await wait(500);
    expect(await p.run('document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight + 1')).toBe(true);
    if (SHOTS) await p.shot(`${SHOTS}/ask-${scheme}-200.png`);
  });
});
