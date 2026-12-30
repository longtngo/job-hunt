// The attacks of the two security reviews of "Fill the form" that no other spec drives in a real browser. Each has its
// control: the same page without the trick is filled. The rest have their rows in fill-{press,worker,run,write,overlay}
// .chrome.spec.ts and in the unit specs of apps/api/src/fill.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { launchWithExtension, type Harness } from './harness';

const NAME = 'Ada Lovelace';
const AI = 'Because of the engines.';
const FORM = `<!doctype html><meta charset="utf-8"><title>Apply</title><script>window.__submits = 0; addEventListener('submit', (e) => { e.preventDefault(); window.__submits++ })</script>
<form><label>Full name<input name="name"></label><label>Why us<textarea name="why"></textarea></label><label>CV<input type="file" name="cv"></label><button>Submit application</button></form>`;
const frame = (src: string) => `<iframe src="${src}" style="width:600px;height:400px;border:0"></iframe>`;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(read: () => Promise<T> | T, ok: (v: T) => boolean, ms = 20_000): Promise<T> {
  for (const started = Date.now(); ; await wait(100)) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() - started > ms) throw new Error(`still ${JSON.stringify(v)} after ${ms} ms`);
  }
}

describe('hostile pages (real Chrome)', () => {
  let h: Harness;
  let server: Server;
  let origin: string;
  let page: Page;
  const pages: Record<string, string> = {};
  let posts: { frameUrl?: string }[] = [];
  let paths = 0;

  beforeAll(async () => {
    const answers: Record<string, object> = { 'Full name': { value: NAME, from: 'details' }, 'Why us': { value: AI, from: 'ai' } };
    let items: object[] = [];
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const api = req.url!.startsWith('/api/fill');
        if (req.method === 'POST') {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { frameUrl?: string; fields: { id: string; label: string; required: boolean }[] };
          posts.push(body);
          items = body.fields.map((f) => ({ id: f.id, required: f.required, ...(answers[f.label] ? { state: 'fill', ...answers[f.label] } : { state: 'left', why: 'no-answer' }) }));
        }
        res.writeHead(200, { 'content-type': api ? 'application/json' : 'text/html; charset=utf-8' });
        res.end(api ? JSON.stringify({ id: 'run-1', job: null, items }) : (pages[req.url!] ?? ''));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    h = await launchWithExtension({ address: origin });
    for (const host of ['job-boards.greenhouse.io', 'job-boards.greenhouse.io.evil.test', 'evil-greenhouse.io', 'greenhouse.io.evil.test']) {
      await h.context.route(`https://${host}/**`, (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: FORM }));
    }
  });
  afterAll(async () => {
    await h.close();
    server.closeAllConnections();
    server.close();
  });
  beforeEach(async () => {
    posts = [];
    await h.worker.evaluate(async (sites) => {
      await chrome.storage.session.clear();
      await chrome.storage.local.set({ fillSites: sites });
    }, [origin, 'https://job-boards.greenhouse.io acme']);
    page = await h.context.newPage();
    await page.setViewportSize({ width: 1100, height: 800 });
  });
  afterEach(async () => {
    try {
      for (const f of page.frames()) expect(await f.evaluate(() => (window as { __submits?: number }).__submits ?? 0), f.url()).toBe(0);
    } finally {
      await page.close();
    }
  });

  /** Loads `html` on the company's origin and presses the hotkey. `said`: the names the bar was told. */
  async function start(html: string, frames = 1) {
    const path = `/apply-${++paths}`;
    pages[path] = html;
    await page.goto(origin + path, { waitUntil: 'load' });
    const tabId = await h.worker.evaluate(async (url) => (await chrome.tabs.query({})).filter((t) => t.url === url).at(-1)!.id!, page.url());
    await until(() => h.worker.evaluate(async (t) => (await chrome.scripting.executeScript({ target: { tabId: t, allFrames: true }, func: () => 0 })).length, tabId), (n) => n === frames);
    await h.worker.evaluate(async (t) => {
      await chrome.scripting.executeScript({ target: { tabId: t, frameIds: [0] }, func: () => {
        const g = globalThis as { jhSaid?: string[] };
        g.jhSaid = [];
        chrome.runtime.onMessage.addListener((m: { type?: string; state?: { name: string } }) => { if (m.type === 'fill-ui') g.jhSaid!.push(m.state!.name); });
      } });
      await (globalThis as never as { jhOnCommand: (c: string, tab: { id: number }) => Promise<void> }).jhOnCommand('fill-form', { id: t });
    }, tabId);
    const said = () => h.worker.evaluate(async (t) => {
      const [r] = await chrome.scripting.executeScript({ target: { tabId: t, frameIds: [0] }, func: () => (globalThis as { jhSaid?: string[] }).jhSaid });
      return r.result ?? [];
    }, tabId);
    return { said: (name: string) => until(said, (s) => s.includes(name)) };
  }

  // Security review 1, finding 10; I9. The fields themselves are the page's to read: that is the fill.
  it('after a fill the page reads no answer off anything of ours', async () => {
    const run = await start(FORM);
    await run.said('done');
    await until(() => page.locator('[data-jh-tags]').count(), (n) => n === 1);
    expect([await page.inputValue('[name=name]'), await page.inputValue('[name=why]')]).toEqual([NAME, AI]);
    const read = await page.evaluate(() => {
      const hosts = [...document.querySelectorAll('[data-jh-corner], [data-jh-tags]')];
      const of = (el: Element) => {
        const style = getComputedStyle(el);
        const custom = [...style].filter((p) => p.startsWith('--')).map((p) => `${p}=${style.getPropertyValue(p)}`);
        return [el.outerHTML, el.textContent, String(el.shadowRoot), ...custom].join(' ');
      };
      return { hosts: hosts.length, ours: hosts.map(of).join(' '), page: document.documentElement.outerHTML };
    });
    expect(read.hosts).toBe(2);
    // The reader sees what there is to see: our hosts' markup, no custom property of ours, and no closed root.
    expect(read.ours).toContain('<span data-jh-corner');
    expect(read.ours).not.toContain('--jh-');
    expect(read.ours).toContain('null');
    for (const answer of [NAME, AI]) expect([read.ours.includes(answer), read.page.includes(answer)]).toEqual([false, false]);
  });

  // Security review 1, "not tested": a host that only looks like a vendor's (I3).
  it('the control: a vendor’s own frame in a company page is filled', async () => {
    const src = 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=1';
    const run = await start(frame(src), 2);
    await run.said('done');
    expect(posts.map((p) => p.frameUrl)).toEqual([src]);
    expect(await page.frames()[1].inputValue('[name=name]')).toBe(NAME);
  });

  it.each(['job-boards.greenhouse.io.evil.test', 'evil-greenhouse.io', 'greenhouse.io.evil.test'])('a frame of %s is never filled', async (host) => {
    const run = await start(frame(`https://${host}/embed/job_app?for=acme&token=1`), 2);
    // The page around it is taken instead, which has no form.
    await run.said('no-form');
    await wait(1_000);
    expect(posts.filter((p) => p.frameUrl)).toEqual([]);
    expect(await page.frames()[1].inputValue('[name=name]')).toBe('');
  });

  // Security review 2, finding 4: our scroll to a field is something the page hears, and answers by changing what is asked.
  const BELOW = FORM.replace('<label>Why us', '<div style="height:1500px"></div><label>Why us');
  it.each([
    ['nothing', '', AI],
    ['renames the question', `document.querySelector('[name=why]').labels[0].firstChild.textContent = 'Bank account'`, ''],
    ['goes to another job', `history.pushState(null, '', '/jobs/another')`, ''],
  ])('the page hears our scroll and %s', async (_what, trick, want) => {
    const run = await start(`${BELOW}<div style="height:1500px"></div><script>addEventListener('scroll', () => { window.__heard = 1; ${trick} })</script>`);
    await until(() => page.evaluate(() => (window as { __heard?: number }).__heard ?? 0), (n) => n === 1);
    await run.said(trick.startsWith('history') ? 'next-page' : 'done');
    await wait(1_000);
    expect(await page.locator('[name=why]').inputValue()).toBe(want);
  });
});
