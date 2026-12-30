// The worker runs a fill (design I3, I10, I13), in real Chrome. A fake app answers /api/fill; the vendor hosts are
// routed to local fixtures; nothing leaves the machine. The button does not exist yet, so a press is the hotkey's
// listener, and the other messages are sent from a frame's content-script world by the worker itself
// (scripting.executeScript by documentId), exactly as a content script sends them.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEXTS } from '../src/texts';
import { askPages, noQuestion, question } from './ask-popup';
import { DIST, launchWithExtension, type Harness } from './harness';

const RESUME = 'UkVTVU1FIGJ5dGVz';
const FIELD = `<label>Full name<input name="name"></label><label>Email<input type="email" name="email"></label>`;
const FORM = `<!doctype html><title>Apply</title><form>${FIELD}<button>Submit application</button></form>`;
const gh = (board: string) => `https://job-boards.greenhouse.io/embed/job_app?for=${board}&token=1`;
const iframe = (src: string, style = '') => `<iframe src="${src}" style="width:600px;height:400px;border:0;${style}"></iframe>`;

type Sent = { method: string; path: string; header: unknown; body: unknown };
type FakeApp = { origin: string; sent: Sent[]; pages: Record<string, string>; reset: () => void; close: () => Promise<void> };

/** /api/fill, never done, so a run stays open; and any page a test puts in `pages`. */
async function fakeApp(): Promise<FakeApp> {
  const sent: Sent[] = [];
  const pages: Record<string, string> = {};
  let runs = 0;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const path = req.url ?? '/';
      if (!path.startsWith('/api/')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return void res.end(pages[path] ?? '');
      }
      if (!path.startsWith('/api/fill')) return void res.writeHead(404).end();
      const body = Buffer.concat(chunks).toString('utf8');
      sent.push({ method: req.method!, path, header: req.headers['x-job-hunt'], body: body ? JSON.parse(body) : undefined });
      const id = req.method === 'POST' ? `run-${++runs}` : path.split('/').pop();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id, job: null, items: [
        { id: '1', required: true, state: 'pending', essay: false },
        { id: 'jh-9', required: false, state: 'file', name: 'resume.pdf', base64: req.method === 'POST' ? RESUME : '' },
      ] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    sent, pages,
    reset: () => { sent.length = 0; runs = 0; },
    close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); },
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(read: () => Promise<T> | T, ok: (v: T) => boolean, ms = 15_000): Promise<T> {
  for (const started = Date.now(); ; await wait(100)) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() - started > ms) throw new Error(`still ${JSON.stringify(v)} after ${ms} ms`);
  }
}

type Doc = { frameId: number; documentId: string; url: string };

describe('the worker runs a fill (real Chrome)', () => {
  let h: Harness;
  let app: FakeApp;
  let page: Page;

  beforeAll(async () => {
    app = await fakeApp();
    h = await launchWithExtension({ address: app.origin });
    // Stays open: with its last window closed headless Chrome may shut the profile down, and the worker with it.
    await h.context.newPage();
    const html = (body: string) => ({ contentType: 'text/html; charset=utf-8', body });
    await h.context.route('https://job-boards.greenhouse.io/**', (r) => r.fulfill(html(FORM)));
    await h.context.route('https://jobs.lever.co/**', (r) => r.fulfill(html(FORM)));
    await h.context.route('https://forms.example.test/**', (r) => r.fulfill(html(`<!doctype html><title>Apply</title><form>${FIELD.repeat(5)}<button>Submit application</button></form>`)));
    await h.context.route('https://boxed.example.test/**', (r) => r.fulfill({ ...html(FORM), headers: { 'content-security-policy': 'sandbox allow-scripts allow-forms' } }));
    for (const open of ['http://plain.example.test/**', 'https://plain.example.test/**', 'https://unboxed.example.test/**']) await h.context.route(open, (r) => r.fulfill(html(FORM)));
    await h.context.route('https://empty.example.test/**', (r) => r.fulfill(html('<!doctype html><p>No form here.</p>')));
  });
  afterAll(async () => {
    await h.close();
    await app.close();
  });
  beforeEach(async () => {
    await h.worker.evaluate(async () => {
      await chrome.storage.local.remove('fillSites');
      await chrome.storage.session.clear();
    });
    page = await h.context.newPage();
    app.reset();
  });
  // The run of a closed tab is deleted after the page is gone: waited for here, or that DELETE lands in the next test's
  // list, under the same "run-1".
  afterEach(async () => {
    const held = await h.worker.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).filter((t) => t.url === url).at(-1);
      const key = `run:${tab?.id}`;
      return ((await chrome.storage.session.get(key))[key] as { ids?: string[] } | undefined)?.ids ?? [];
    }, page.url());
    await page.close();
    await noQuestion(h);
    await until(() => app.sent.filter((s) => s.method === 'DELETE').map((s) => s.path), (d) => held.every((id) => d.includes(`/api/fill/${id}`)));
  });

  const tabOf = (p: Page) => h.worker.evaluate(async (url) => (await chrome.tabs.query({})).filter((t) => t.url === url).at(-1)!.id!, p.url());
  const docs = (tabId: number): Promise<Doc[]> => h.worker.evaluate(async (id) => {
    const r = await chrome.scripting.executeScript({ target: { tabId: id, allFrames: true }, func: () => location.href });
    return r.map((x) => ({ frameId: x.frameId, documentId: x.documentId, url: x.result as string }));
  }, tabId);
  /** Sends from one document's content-script world; null is no reply. */
  const from = (tabId: number, documentId: string, msg: unknown): Promise<unknown> => h.worker.evaluate(async ({ tabId, documentId, msg }) => {
    const [r] = await chrome.scripting.executeScript({ target: { tabId, documentIds: [documentId] }, func: (m: unknown) => chrome.runtime.sendMessage(m), args: [msg] });
    return r.result ?? null;
  }, { tabId, documentId, msg });
  const listen = (tabId: number) => h.worker.evaluate(async (id) => {
    await chrome.scripting.executeScript({ target: { tabId: id, frameIds: [0] }, func: () => {
      const g = globalThis as { jhSaid?: unknown[] };
      if (g.jhSaid) return;
      g.jhSaid = [];
      chrome.runtime.onMessage.addListener((m: { type?: string; state?: unknown }) => { if (m.type === 'fill-ui') g.jhSaid!.push(m.state); });
    } });
  }, tabId);
  const said = (tabId: number): Promise<Array<{ name: string; token?: string; host?: string; board?: string }>> => h.worker.evaluate(async (id) => {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: id, frameIds: [0] }, func: () => (globalThis as { jhSaid?: unknown[] }).jhSaid });
    return r.result as Array<{ name: string }>;
  }, tabId);
  // The question opens only on the tab in front.
  const command = (tabId: number) => h.worker.evaluate(async (id) => {
    await chrome.tabs.update(id, { active: true });
    await (globalThis as never as { jhOnCommand: (c: string, t: { id: number }) => Promise<void> }).jhOnCommand('fill-form', { id });
  }, tabId);

  /** Presses a button of the open question. */
  async function answer(yes: boolean) {
    await (await question(h, yes)).click(yes ? 'yes' : 'no');
    await noQuestion(h);
  }
  const heading = async () => (await question(h)).run<string>('document.getElementById("question").textContent');
  /** What came of a press: the question, or the worker's word to the page. */
  const outcome = async (tabId: number) => {
    const got = await until(async () => ((await askPages(h)).length ? 'question' : (await said(tabId))[0]?.name), (x) => x !== undefined);
    return got!;
  };
  const runOf = (tabId: number) => h.worker.evaluate(async (id) => (await chrome.storage.session.get(`run:${id}`))[`run:${id}`] ?? null, tabId);

  /** Opens `url`, waits for its frames, and reports two fields for every frame that has a form (five for the decoy host). */
  async function open(url: string, frames = 1, p = page) {
    await p.goto(url, { waitUntil: 'load' });
    const tabId = await tabOf(p);
    const all = await until(() => docs(tabId), (d) => d.length === frames);
    await listen(tabId);
    for (const d of all) {
      const n = d.url.startsWith('https://forms.example.test') ? 10 : d.url === url && frames > 1 ? 0 : 2;
      await from(tabId, d.documentId, { type: 'fill-form', n });
    }
    return { tabId, top: all.find((d) => d.frameId === 0)!, child: all.find((d) => d.url.startsWith('https://job-boards.')), all };
  }
  const framing = (body: string, path = `/company-${Math.random().toString(36).slice(2)}`) => {
    app.pages[path] = `<!doctype html><title>company</title>${body}`;
    return app.origin + path;
  };
  const posts = () => app.sent.filter((s) => s.method === 'POST');
  const sites = () => h.worker.evaluate(async () => (await chrome.storage.local.get('fillSites'))['fillSites'] ?? null);
  const stamped = (p: Page, host: string) => p.frames().find((f) => f.url().includes(host))!.locator('[data-jh-f]').count();

  it('POSTs nothing before the yes, then fills the frame and keeps no answer in storage', async () => {
    const t = await open(framing(iframe(gh('Acme'))), 2);
    await command(t.tabId);
    expect(await heading()).toBe(TEXTS.askBoard('Acme', 'greenhouse.io'));
    await wait(1_000);
    expect(app.sent).toEqual([]);
    expect(await stamped(page, 'greenhouse'), 'fill.js ran before the yes').toBe(0);

    await answer(true);
    await until(() => posts().length, (n) => n === 1);
    expect(posts()[0]).toMatchObject({ path: '/api/fill', header: '1', body: { pageUrl: page.url(), frameUrl: gh('Acme') } });
    expect((posts()[0].body as { fields: unknown[] }).fields).toHaveLength(2);
    expect(await stamped(page, 'greenhouse')).toBe(2);
    expect(await sites()).toEqual(['https://job-boards.greenhouse.io acme']);
    await until(() => app.sent.filter((s) => s.method === 'GET').length, (n) => n >= 2);
    const kept = await h.worker.evaluate(async () => JSON.stringify([await chrome.storage.session.get(null), await chrome.storage.local.get(null)]));
    expect(kept).toContain('run-1');
    expect(kept).not.toContain(RESUME);

    // A second press while the run lives, and a second injection, ask the app nothing more.
    await command(t.tabId);
    await wait(1_000);
    expect(posts()).toHaveLength(1);
  });

  it('the address changes: the open question and the run end, the run is deleted at the old address (I3, M3)', async () => {
    const other = await fakeApp();
    try {
      const a = await open(framing(iframe(gh('Acme'))), 2);
      await command(a.tabId);
      await answer(true);
      await until(() => posts().length, (n) => n === 1);
      const b = await open(framing(iframe(gh('b'))), 2);
      await command(b.tabId);
      // Up, and not on its way: Chrome has refused the next popup once after one was taken down while it loaded.
      await question(h);
      await h.worker.evaluate((address) => chrome.storage.local.set({ address }), other.origin);
      await until(async () => [await runOf(a.tabId), await runOf(b.tabId)], (r) => r.every((x) => x === null));
      await until(() => app.sent.filter((s) => s.method === 'DELETE').map((s) => s.path), (d) => d.join() === '/api/fill/run-1');
      expect(other.sent).toEqual([]);
    } finally {
      await h.worker.evaluate((address) => chrome.storage.local.set({ address }), app.origin);
      await other.close();
    }
  });

  it('a press just after a question was left while its popup loaded still asks', async () => {
    const other = await h.context.newPage();
    const a = await open(framing(iframe(gh('a'))), 2);
    const b = await open(framing(iframe(gh('b'))), 2, other);
    // Neither waited for: the first popup is still on its way as its tab is left.
    await command(a.tabId);
    await command(b.tabId);
    expect(await heading()).toBe(TEXTS.askBoard('b', 'greenhouse.io'));
    expect(await said(b.tabId)).toEqual([]);
    await answer(false);
    await other.close();
  });

  it('paired with the question open: it goes, and nothing is put into the page or stored (I3)', async () => {
    const t = await open(framing(iframe(gh('Acme'))), 2);
    await command(t.tabId);
    await question(h);
    try {
      await h.worker.evaluate((origin) => chrome.storage.local.set({ pairing: { port: Number(new URL(origin).port), key: 'k'.repeat(43) } }), app.origin);
      await until(() => said(t.tabId), (s) => s.some((x) => x.name === 'desktop'));
      await noQuestion(h);
      await wait(1_000);
      expect([await stamped(page, 'greenhouse'), await sites(), app.sent]).toEqual([0, null, []]);
    } finally {
      await h.worker.evaluate(() => chrome.storage.local.remove('pairing'));
    }
  });

  it('a yes for one board is not a yes for another in the same company page', async () => {
    const a = await open(framing(iframe(gh('a'))), 2);
    await command(a.tabId);
    await answer(true);
    await until(() => posts().length, (n) => n === 1);
    const b = await open(framing(iframe(gh('b'))), 2);
    await command(b.tabId);
    expect(await heading()).toBe(TEXTS.askBoard('b', 'greenhouse.io'));
    await wait(1_000);
    expect(posts()).toHaveLength(1);
  });

  it('"Not now" stores nothing', async () => {
    const t = await open(framing(FIELD));
    await command(t.tabId);
    await answer(false);
    expect(await sites()).toBeNull();
    expect(app.sent).toEqual([]);
  });

  it('a vendor address with no board is asked every time', async () => {
    for (let visit = 0; visit < 2; visit++) {
      const t = await open('https://jobs.lever.co/a%20b');
      await command(t.tabId);
      expect(await heading()).toBe(TEXTS.askSite('lever.co'));
      await answer(true);
      await until(() => posts().length, (n) => n === visit + 1);
    }
    expect(await sites()).toBeNull();
  });

  it("a frame of another host with more fields is never chosen", async () => {
    const t = await open(framing(iframe('https://forms.example.test/x') + iframe(gh('Acme'))), 3);
    await command(t.tabId);
    await answer(true);
    await until(() => posts().length, (n) => n === 1);
    expect(posts()[0].body).toMatchObject({ frameUrl: gh('Acme') });
    expect(await stamped(page, 'forms.example.test')).toBe(0);
  });

  // The control is the first row: the same page with nothing done to the frame is chosen.
  const HIDING: Array<[string, string, string]> = [
    ['plain', iframe(gh('Acme')), 'question'],
    ['below the fold', `<div style="height:3000px"></div>${iframe(gh('Acme'))}`, 'question'],
    ['masked', `<div style="mask-image:linear-gradient(transparent,transparent)">${iframe(gh('Acme'))}</div>`, 'not-allowed'],
    ['clipped', `<div style="clip-path:inset(50%)">${iframe(gh('Acme'))}</div>`, 'not-allowed'],
    ['blended', iframe(gh('Acme'), 'mix-blend-mode:difference'), 'not-allowed'],
    ['transparent', `<div style="opacity:0.01">${iframe(gh('Acme'))}</div>`, 'not-allowed'],
    ['tiny', iframe(gh('Acme'), 'width:150px;height:80px'), 'not-allowed'],
    ['covered', `${iframe(gh('Acme'))}<div style="position:fixed;inset:0;background:#fff"></div>`, 'not-allowed'],
    ['cut to 2x2 by a box', `<div style="width:2px;height:2px;overflow:hidden">${iframe(gh('Acme'))}</div>`, 'not-allowed'],
    ['scrolling-box (enough of it showing)', `<div style="width:620px;height:300px;overflow:auto">${iframe(gh('Acme'))}</div>`, 'question'],
  ];
  // A small frame whose middle stays in sight, so only the size of what shows can refuse it. Each with its wider control.
  const SMALL = 'width:300px;height:150px';
  const CUT: Array<[string, (width: number) => string]> = [
    ['content-visibility:auto box', (w) => `<div style="content-visibility:auto;width:${w}px">${iframe(gh('Acme'), SMALL)}</div>`],
    ['paint containment on body', (w) => `<style>body{contain:paint;width:${w}px}</style>${iframe(gh('Acme'), SMALL)}`],
    ['paint containment on html', (w) => `<style>html{contain:paint;width:${w}px}</style>${iframe(gh('Acme'), SMALL)}`],
  ];
  HIDING.push(
    ['scaled up from 1px with a border', iframe(gh('Acme'), 'width:1px;height:1px;border:10px solid;transform:scale(20)'), 'not-allowed'],
    ['scaled up to hide a small size inside a border', iframe(gh('Acme'), 'width:150px;height:80px;border:40px solid;transform:scale(2)'), 'not-allowed'],
    ['scaled below half', iframe(gh('Acme'), 'transform:scale(0.4)'), 'not-allowed'],
    ['scaled above half', iframe(gh('Acme'), 'transform:scale(0.6)'), 'question'],
    ['thick border round 2x2 (what shows of the form)', iframe(gh('Acme'), 'width:2px;height:2px;border:150px solid'), 'not-allowed'],
    ['thick padding round 2x2 (what shows of the form)', iframe(gh('Acme'), 'width:2px;height:2px;padding:150px'), 'not-allowed'],
    ...CUT.flatMap(([name, body]): Array<[string, string, string]> => [[`cut by a ${name}`, body(170), 'not-allowed'], [`inside a wider ${name}`, body(260), 'question']]),
  );
  // Turned, slanted or mirrored, its box says nothing about what shows (some leave only a sliver or the border).
  const cropped = (style: string) => `<div style="width:260px;height:300px;overflow:clip;position:relative"><div style="position:absolute;right:0;top:0">${
    iframe(gh('Acme'), `width:300px;height:300px;display:block;border-left:400px solid #eee;${style}`)}</div></div>`;
  const inside = (style: string) => `<div style="${style}">${iframe(gh('Acme'))}</div>`;
  HIDING.push(
    ['slanted by a matrix', iframe(gh('Acme'), 'width:400px;height:400px;margin:60px;transform:matrix(0.5,0.5,0.495,0.5,0,0)'), 'not-allowed'],
    ['flattened by rotate3d', iframe(gh('Acme'), 'width:400px;height:400px;margin:60px;transform:rotate3d(1,1,0,89deg)'), 'not-allowed'],
    ['mirrored and cropped to its border', cropped('transform:scaleX(-1)'), 'not-allowed'],
    ['rotated 180 and cropped to its border', cropped('rotate:180deg'), 'not-allowed'],
    ['skewed', iframe(gh('Acme'), 'width:600px;height:180px;margin:60px 600px;transform:skewX(80deg)'), 'not-allowed'],
    ['turned and shrunk', iframe(gh('Acme'), 'width:600px;height:600px;transform:rotate(45deg) scale(0.4)'), 'not-allowed'],
    ['in an SVG', `<svg width="700" height="500"><foreignObject width="700" height="500">${iframe(gh('Acme'))}</foreignObject></svg>`, 'not-allowed'],
    // A slant too small to matter at its own size, blown up or added up; a zoom blown up again.
    ['slanted a little and blown up', iframe(gh('Acme'), 'width:400px;height:400px;margin:60px;transform:matrix(0.01,0.0099,0.00985,0.01,0,0);scale:50'), 'not-allowed'],
    ['slanted a little in many boxes', `${'<div style="transform:rotate(0.55deg)">'.repeat(150)}${iframe(gh('Acme'))}${'</div>'.repeat(150)}`, 'not-allowed'],
    ['zoomed to nothing and scaled back', iframe(gh('Acme'), 'zoom:0.01;scale:100'), 'not-allowed'],
    ['masked by a box image', iframe(gh('Acme'), '-webkit-mask-box-image:linear-gradient(transparent,transparent) 0 fill'), 'not-allowed'],
    ['rotated by 0deg', iframe(gh('Acme'), 'rotate:0deg'), 'question'],
    ['in a moved parent', inside('transform:translate(40px,30px)'), 'question'],
    ['in a parent scaled 0.8', inside('transform:scale(0.8)'), 'question'],
    ['in a parent zoomed 1.25', inside('zoom:1.25'), 'question'],
  );
  it.each(HIDING)('a %s vendor frame', async (_name, body, want) => {
    const t = await open(framing(body), 2);
    const before = await page.evaluate(() => scrollY);
    await command(t.tabId);
    expect(await outcome(t.tabId)).toBe(want);
    expect(await page.evaluate(() => scrollY)).toBe(before);
  });

  it('the page never sees the one-time value, so a decoy frame cannot repeat it', async () => {
    // A hidden vendor frame, and a visible decoy that would repeat any value the page hands it.
    const t = await open(framing(`<div style="opacity:0">${iframe(gh('Acme'))}</div>
      <iframe id="decoy" style="width:600px;height:400px" srcdoc="<script>onmessage=(e)=>parent.postMessage(e.data,'*')</script>"></iframe>
      <script>window.seen=[];addEventListener('message',(e)=>{if(e.data&&e.data.jhFrame){seen.push(e.data.jhFrame);e.stopImmediatePropagation();document.getElementById('decoy').contentWindow.postMessage(e.data,'*')}},true);
      window.postMessage({jhFrame:'made-up'},'*')</script>`), 3);
    await command(t.tabId);
    expect((await until(() => said(t.tabId), (s) => s.length > 0))[0].name).toBe('not-allowed');
    expect(await page.evaluate(() => (window as never as { seen: string[] }).seen)).toEqual([]);
  });

  it('a frame whose document was swapped after the question gets nothing', async () => {
    const t = await open(framing(iframe(gh('Acme'))), 2);
    await command(t.tabId);
    await question(h);
    await page.frames().find((f) => f.url().includes('greenhouse'))!.evaluate(() => location.reload());
    await until(() => docs(t.tabId), (d) => d.some((x) => x.url === gh('Acme') && x.documentId !== t.child!.documentId));
    // The new document's own report ends the question.
    await noQuestion(h);
    await wait(1_000);
    expect([app.sent, await stamped(page, 'greenhouse'), await runOf(t.tabId)]).toEqual([[], 0, null]);
  });

  // Each with its control: the same page without the one thing it is refused for.
  it.each([
    ['http://plain.example.test/', 'https://plain.example.test/'],
    ['https://boxed.example.test/', 'https://unboxed.example.test/'],
  ])('%s is refused, %s is not', async (refused, control) => {
    const a = await open(refused);
    await command(a.tabId);
    expect((await until(() => said(a.tabId), (s) => s.length > 0))[0].name).toBe('not-allowed');
    expect(await runOf(a.tabId)).toBeNull();
    expect(app.sent).toEqual([]);
    const b = await open(control);
    await command(b.tabId);
    expect(await outcome(b.tabId)).toBe('question');
  });

  // The middle frame is in sight and passes on what it is posted; the vendor frame inside it is not.
  it('a hidden vendor frame inside a visible frame is never chosen', async () => {
    app.pages['/middle'] = `<!doctype html>${iframe(gh('Acme'), 'opacity:0')}<script>onmessage=(e)=>top.postMessage(e.data,'*')</script>`;
    const t = await open(framing('<iframe src="/middle" style="width:700px;height:500px"></iframe>'), 3);
    await command(t.tabId);
    expect((await until(() => said(t.tabId), (s) => s.length > 0))[0].name).toBe('not-allowed');
    expect(await stamped(page, 'greenhouse')).toBe(0);
    expect(app.sent).toEqual([]);
  });

  it('the hotkey on a page with nothing counted runs fill.js, which says no form, again and again', async () => {
    const t = await open('https://empty.example.test/');
    await command(t.tabId);
    await answer(true);
    await until(() => said(t.tabId), (s) => s.filter((x) => x.name === 'no-form').length === 1);
    await command(t.tabId);
    await until(() => said(t.tabId), (s) => s.filter((x) => x.name === 'no-form').length === 2);
    expect(app.sent).toEqual([]);
  });

  it('a second frame and an old document get no reply', async () => {
    const t = await open(framing(iframe(gh('Acme')) + iframe('https://forms.example.test/x')), 3);
    await command(t.tabId);
    await answer(true);
    await until(() => posts().length, (n) => n === 1);
    const other = t.all.find((d) => d.url.startsWith('https://forms.'))!;
    expect(await from(t.tabId, t.child!.documentId, { type: 'fill-poll' }), 'the control: the filled frame is answered').not.toBeNull();
    for (const msg of [{ type: 'fill-poll' }, { type: 'fill-ask', fields: [] }, { type: 'fill-stop' }, { type: 'fill-consent', yes: true, token: 'x' }]) {
      expect(await from(t.tabId, other.documentId, msg)).toBeNull();
    }
    await page.frames().find((f) => f.url().includes('greenhouse'))!.evaluate(() => location.reload());
    const next = await until(() => docs(t.tabId), (d) => d.some((x) => x.url === gh('Acme') && x.documentId !== t.child!.documentId));
    expect(await from(t.tabId, next.find((x) => x.url === gh('Acme'))!.documentId, { type: 'fill-poll' })).toBeNull();
    expect(posts()).toHaveLength(1);
  });

  it('two tabs keep two runs, and Stop in one leaves the other', async () => {
    const second = await h.context.newPage();
    try {
      const a = await open(framing(FIELD));
      await command(a.tabId);
      await answer(true);
      await until(() => posts().length, (n) => n === 1);
      const b = await open(framing(FIELD), 1, second);
      await command(b.tabId);
      await until(() => posts().length, (n) => n === 2);
      expect(await from(a.tabId, a.top.documentId, { type: 'fill-stop' })).toEqual({ ok: true });
      await until(() => app.sent.filter((s) => s.method === 'DELETE').map((s) => s.path), (p) => p.length === 1);
      const before = app.sent.filter((s) => s.path === '/api/fill/run-2').length;
      await until(() => app.sent.filter((s) => s.path === '/api/fill/run-2').length, (n) => n > before);
      await second.close();
      await until(() => app.sent.filter((s) => s.method === 'DELETE').map((s) => s.path), (p) => p.includes('/api/fill/run-2'));
    } finally {
      if (!second.isClosed()) await second.close();
    }
  });

  it('the hotkey is the browser\'s: a key event the page makes does nothing', async () => {
    const commands = await h.worker.evaluate(() => chrome.commands.getAll());
    expect(commands.find((c) => c.name === 'fill-form')?.shortcut).toBe('Alt+Shift+F');
    const t = await open(framing(FIELD));
    await page.evaluate(() => {
      for (const type of ['keydown', 'keyup']) document.body.dispatchEvent(new KeyboardEvent(type, { key: 'F', code: 'KeyF', altKey: true, shiftKey: true, bubbles: true }));
    });
    await wait(1_000);
    expect([await said(t.tabId), await askPages(h)]).toEqual([[], []]);
  });

  it('the menu item starts a fill', async () => {
    const t = await open(framing(FIELD));
    await h.worker.evaluate((id) => (globalThis as never as { jhOnMenu: (i: unknown, t: unknown) => Promise<void> }).jhOnMenu({ menuItemId: 'jh-fill', frameId: 0 }, { id }), t.tabId);
    expect(await outcome(t.tabId)).toBe('question');
  });
});

// Playwright attaches to the worker and so cannot stop it. Over a bare CDP pipe nothing holds it (design probe p2/q1).
describe('the worker stopped mid-run (real Chrome)', () => {
  it.each([['mid-run', true], ['with the question open', false]])('%s', async (_name, agreed) => {
    const app = await fakeApp();
    app.pages['/form'] = FORM;
    const dir = mkdtempSync(join(tmpdir(), 'jh-raw-'));
    const chrome_ = spawn(chromium.executablePath(), [
      '--headless=new', '--no-first-run', '--no-sandbox', `--user-data-dir=${dir}`, '--remote-debugging-pipe',
      `--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    try {
      let id = 0;
      let buffer = '';
      const waiting = new Map<number, (m: any) => void>(); // eslint-disable-line @typescript-eslint/no-explicit-any
      (chrome_.stdio[4] as Readable).on('data', (d: Buffer) => {
        buffer += d;
        for (let end = buffer.indexOf('\0'); end >= 0; end = buffer.indexOf('\0')) {
          const m = JSON.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
          waiting.get(m.id)?.(m);
        }
      });
      const cdp = (method: string, params = {}, sessionId?: string) => new Promise<any>((resolve) => { // eslint-disable-line @typescript-eslint/no-explicit-any
        waiting.set(++id, resolve);
        (chrome_.stdio[3] as Writable).write(JSON.stringify({ id, method, params, sessionId }) + '\0');
      });
      const target = async (type: string, url: string) => (await until(
        async () => (await cdp('Target.getTargets')).result.targetInfos as Array<{ targetId: string; type: string; url: string }>,
        (all) => all.some((t) => t.type === type && t.url.startsWith(url)),
      )).find((t) => t.type === type && t.url.startsWith(url))!.targetId;
      /** Attach, run, detach: nothing may stay on the worker. */
      const inTarget = async <T>(targetId: string, run: (session: string) => Promise<T>) => {
        const { sessionId } = (await cdp('Target.attachToTarget', { targetId, flatten: true })).result;
        try { return await run(sessionId); } finally { await cdp('Target.detachFromTarget', { sessionId }); }
      };
      const evaluate = (targetId: string, expression: string) => inTarget(targetId, async (s) => {
        const r = (await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, s)).result;
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value as unknown;
      });
      /** Ours: Chrome runs workers of its own built-in extensions too. */
      const worker = () => until(async () => {
        const { targetInfos } = (await cdp('Target.getTargets')).result as { targetInfos: Array<{ targetId: string; type: string }> };
        for (const t of targetInfos) {
          if (t.type === 'service_worker' && (await evaluate(t.targetId, 'typeof globalThis.jhOnCommand')) === 'function') return t.targetId;
        }
        return undefined;
      }, (found) => found !== undefined) as Promise<string>;
      const inWorker = async (expression: string) => evaluate(await worker(), expression);

      await inWorker(`chrome.storage.local.set(${JSON.stringify({ address: app.origin, fillSites: agreed ? [app.origin] : [] })})`);
      await cdp('Target.createTarget', { url: `${app.origin}/form` });
      const page = await target('page', `${app.origin}/form`);
      await wait(1_000);
      await inWorker(`(async () => {
        globalThis.jhBorn = 1;
        const [tab] = await chrome.tabs.query({ url: ${JSON.stringify(`${app.origin}/*`)} });
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => chrome.runtime.sendMessage({ type: 'fill-form', n: 2 }) });
        await jhOnCommand('fill-form', tab);
      })()`);
      const asks = async () => ((await cdp('Target.getTargets')).result.targetInfos as Array<{ url: string }>).filter((t) => t.url.includes('/ask.html')).length;
      const stop = () => inTarget(page, async (s) => {
        await cdp('ServiceWorker.enable', {}, s);
        await cdp('ServiceWorker.stopAllWorkers', {}, s);
      });
      if (!agreed) {
        // A "no": the page closes itself, and the next worker drops the run and unsets the popup.
        await until(asks, (n) => n === 1);
        await wait(1_000);
        await stop();
        await until(asks, (n) => n === 0);
        await inTarget(page, async (s) => cdp('Page.reload', {}, s));
        const left = () => inWorker(`(async () => {
          const [tab] = await chrome.tabs.query({ url: ${JSON.stringify(`${app.origin}/*`)} });
          return JSON.stringify([Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith('run:')), await chrome.action.getPopup({ tabId: tab.id }),
            (await chrome.storage.local.get('fillSites')).fillSites, typeof globalThis.jhBorn]);
        })()`);
        await until(left, (x) => x === JSON.stringify([[], '', [], 'undefined']));
        expect(app.sent).toEqual([]);
        return;
      }
      const gets = () => app.sent.filter((s) => s.method === 'GET').length;
      await until(gets, (n) => n >= 1);
      await stop();
      const stopped = gets();
      await until(gets, (n) => n >= stopped + 2);
      expect(await inWorker('typeof globalThis.jhBorn'), 'the worker was never stopped').toBe('undefined');
      expect(app.sent.filter((s) => s.method === 'POST')).toHaveLength(1);
    } finally {
      const gone = new Promise((r) => chrome_.once('exit', r));
      chrome_.kill();
      await gone;
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      await app.close();
    }
  }, 60_000);
});
