// Shared by test/fill-bar*.chrome.spec.ts: the fake app or fixtures, the helpers and the hooks.
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { JobPicks } from '@jh/shared';
import type { Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest';
import { launchWithExtension, type Harness } from './harness';

/** Pictures for a person to look at, written only when asked for. */
export const SHOTS = process.env.JH_SHOTS;

export type Answer = string | { ai: string; quote?: string; /** A long answer: pending in the ask's own reply, as the app's are. */ draft?: true } | 'pending' | { left: string }
  /** An essay that used the context folders: pending, then a draft. `plain`: what it comes to without them. */
  | { files: { title: string; folder: string; day?: string }[]; text: string; plain: string }
  /** A file of a resume: written into the box as the app's, by its name and its bytes. */
  | { file: string; base64?: string };
export type Job = { id: number; title: string; company: string; read: 'ready' | 'reading' | 'failed'; standing?: string; other?: true; line?: string };

export async function fakeApp() {
  const state = {
    origin: '',
    pages: {} as Record<string, string>,
    answers: {} as Record<string, Answer>,
    /** What POST and GET /api/fill answer with instead: 0 drops the connection. */
    status: undefined as number | undefined,
    job: null as Job | null,
    maybe: undefined as { id: number; title: string; company: string; link?: string } | undefined,
    /** Which resume the app says it used, or what it asks; by the `resume` an ask carried. */
    resume: undefined as ((sent: string | undefined) => unknown) | undefined,
    /** The job the page goes to has its own resume, and what it is: the link says so, and the app answers the file box with it. */
    own: undefined as { name: string; base64?: string } | undefined,
    sentResume: [] as (string | undefined)[],
    /** Each reading of the job (an ask of no fields) takes the next; the last one stays. */
    reads: [] as Job['read'][],
    added: [] as unknown[],
    /** How long POST /api/jobs takes. */
    slow: 0,
    asked: [] as number[],
    /** The picker's list, and the links sent: each answers with the next change and makes the pick the page's job. */
    picks: { company: null, near: [], rest: [] } as JobPicks,
    linked: [] as { path: string; body: Record<string, unknown> }[],
    /** What each ask said it can show, and the essays asked again without the context folders. */
    drafts: [] as unknown[],
    plain: [] as string[],
    /** The fields of each ask. */
    fields: [] as Record<string, unknown>[][],
    /** The AI's readings (backlog 5): what was sent, and what it says by then ('wait': nothing yet). Without one a reading is refused. */
    readings: [] as { outline: string; wrote: string[]; one?: true; page: string; tab: string }[],
    onRead: undefined as ((outline: string, nth: number) => object | 'wait' | 'fail') | undefined,
    stopped: [] as string[],
  };
  const runs = new Map<string, { id: string; label: string; required: boolean }[]>();
  const item = (f: { id: string; label: string; required: boolean }, asked: boolean) => {
    const a = state.answers[f.label];
    const base = { id: f.id, required: f.required };
    if (a === undefined) return { ...base, state: 'left', why: 'no-answer' };
    if (a === 'pending') return { ...base, state: 'pending' };
    if (typeof a === 'string') return { ...base, state: 'fill', value: a, from: 'details' };
    if ('ai' in a && a.draft && asked) return { ...base, state: 'pending', essay: true };
    if ('files' in a) {
      if (asked) return { ...base, state: 'pending', essay: true };
      return state.plain.includes(f.id) ? { ...base, state: 'fill', value: a.plain, from: 'ai' } : { ...base, state: 'draft', value: a.text, files: a.files };
    }
    if ('left' in a) return { ...base, state: 'left', why: a.left };
    // Linked to a job that has its own resume: the app answers the file box with that one, not the answer's own.
    if ('file' in a) {
      const use = state.job && state.own ? { name: state.own.name, base64: state.own.base64 } : { name: a.file, base64: a.base64 };
      return { ...base, state: 'file', name: use.name, base64: use.base64 ?? '' };
    }
    return { ...base, state: 'fill', value: a.ai, from: 'ai', quote: a.quote };
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const path = req.url ?? '/';
      const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { fields?: never[]; urls?: string[]; resume?: string }) : {};
      const json = (status: number, v: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(v));
      };
      if (path === '/api/jobs') {
        state.added.push(body.urls);
        return void setTimeout(() => json(200, {}), state.slow);
      }
      if (!path.startsWith('/api/fill')) {
        const html = state.pages[path.split('?')[0]];
        res.writeHead(html === undefined ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' });
        return void res.end(html ?? '');
      }
      if (path.startsWith('/api/fill/read')) {
        if (req.method === 'DELETE') return state.stopped.push(path.split('/').pop()!), void res.writeHead(204).end();
        if (req.method === 'POST') state.readings.push(body as never);
        const n = req.method === 'POST' ? state.readings.length : Number(path.split('-').pop());
        const out = state.onRead?.(state.readings[n - 1]?.outline ?? '', n) ?? { refused: 'page' };
        return json(200, out === 'wait' ? { id: `read-${n}`, state: 'reading' } : out === 'fail' ? { id: `read-${n}`, state: 'failed' }
          : 'refused' in out ? out : { id: `read-${n}`, state: 'done', questions: [], aimedAtAi: [], ...out });
      }
      if (req.method === 'DELETE') return void res.writeHead(204).end();
      if (state.status === 0) return void res.socket?.destroy();
      if (state.status !== undefined) return json(state.status, { message: 'no' });
      const what = /^\/api\/fill\/(jobs|link|unlink|link\/undo)$/.exec(path)?.[1];
      if (what) {
        state.linked.push({ path: what, body });
        if (what === 'jobs') return json(200, state.picks);
        const pick = [...state.picks.near, ...state.picks.rest].find((j) => j.id === (body as { jobId?: number }).jobId);
        state.job = pick ? { ...pick, read: 'ready', other: true } : null;
        return json(200, { change: state.linked.length, off: !pick, ...(state.own && { own: true }) });
      }
      if (path.startsWith('/api/fill/sent')) return json(200, path.endsWith('/undo') ? {} : { none: true });
      const again = /^\/api\/fill\/(run-\d+)\/plain$/.exec(path)?.[1];
      if (again) {
        state.plain.push((body as { field?: string }).field!);
        return json(200, { id: again, job: state.job, items: (runs.get(again) ?? []).map((f) => item(f, f.id === state.plain.at(-1))) });
      }
      let id = path.split('/').pop()!;
      const resume = req.method === 'POST' ? state.resume?.(body.resume) : undefined;
      if (req.method === 'POST') {
        id = `run-${runs.size + 1}`;
        runs.set(id, body.fields!);
        state.asked.push(body.fields!.length);
        state.fields.push(body.fields!);
        state.drafts.push((body as { drafts?: unknown }).drafts);
        state.sentResume.push(body.resume);
        if (!body.fields!.length && state.reads.length) state.job = { id: 3, title: 'Engineer', company: 'Acme', read: state.reads.length > 1 ? state.reads.shift()! : state.reads[0] };
      }
      json(200, { id, job: state.job, ...(resume ? { resume } : {}), ...(state.maybe && { maybe: state.maybe }), items: (runs.get(id) ?? []).map((f) => item(f, req.method === 'POST')) });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  state.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    state,
    reset: () => Object.assign(state, { status: undefined, job: null, maybe: undefined, resume: undefined, own: undefined, sentResume: [], drafts: [], plain: [], reads: [], added: [], asked: [], slow: 0, picks: { company: null, near: [], rest: [] }, linked: [], fields: [], readings: [], onRead: undefined, stopped: [] }),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until<T>(read: () => Promise<T> | T, ok: (v: T) => boolean, ms = 20_000): Promise<T> {
  for (const started = Date.now(); ; await wait(100)) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() - started > ms) throw new Error(`still ${JSON.stringify(v)} after ${ms} ms`);
  }
}

export const SUBMITS = `<script>window.__submits = 0; addEventListener('submit', (e) => { e.preventDefault(); window.__submits++ })</script>`;
export const CSS = `<style>:root{color-scheme:light dark}body{font:15px/1.45 Arial,sans-serif;margin:0}
  form{max-width:620px;margin:0 auto;padding:20px 24px 40px}label{display:block;margin:0 0 34px;font-weight:bold}
  input,select,textarea{display:block;box-sizing:border-box;width:100%;font:inherit;padding:9px 10px;margin-top:8px}textarea{height:110px}
  button{font:inherit;padding:10px 20px;width:100%}</style>`;
// With a CV box, as an application has: the reader takes a page without one for no form.
export const doc = (inner: string) =>
  `<!doctype html><meta charset="utf-8"><title>Apply</title>${CSS}${SUBMITS}<form id="f">${inner}<label>CV<input type="file" name="cv"></label><button type="submit" id="send">Submit application</button></form>`;
export const input = (label: string, name: string, more = 'required') => `<label>${label}<input name="${name}" ${more}></label>`;
export const FORM = [
  input('Full name', 'name'),
  input('Years of TypeScript', 'years'),
  '<label>Why us<textarea name="why" required></textarea></label>',
  input('Salary expectations', 'pay'),
  input('A very long label that goes on and on about what the company would like to hear from you, at length', 'long'),
  input('Nickname', 'nick', ''),
].join('');
export const ANSWERS: Record<string, Answer> = {
  'Full name': 'Ada Lovelace',
  'Years of TypeScript': { ai: '7', quote: 'seven years of TypeScript' },
  'Why us': { ai: 'Because of the engines.' },
  'Salary expectations': { left: 'pay' },
};
export const SIZES = [[1440, 900], [1280, 800], [1024, 768], [800, 700], [375, 700], [720, 450]] as const;

/** One thing the bar draws. */
export type Drawn = { cls: unknown; k: string; tag: string; data: string; text: string; label: string; focused: boolean; hidden: boolean; x: number; y: number; w: number; h: number };

export let h: Harness;
export let app: Awaited<ReturnType<typeof fakeApp>>;
export let page: Page;
export let tabId: number;
export let paths = 0;

export async function load(html: string, path = `/apply-${++paths}`): Promise<void> {
  app.state.pages[path] = html;
  await page.goto(app.state.origin + path, { waitUntil: 'load' });
  tabId = await h.worker.evaluate(async (url) => (await chrome.tabs.query({})).filter((t) => t.url === url).at(-1)!.id!, page.url());
}
export const press = () =>
  h.worker.evaluate((id) => (globalThis as never as { jhOnCommand: (c: string, t: { id: number }) => Promise<void> }).jhOnCommand('fill-form', { id }), tabId);
export const tell = (state: Record<string, unknown>) =>
  h.worker.evaluate(async ({ id, state }) => { await chrome.tabs.sendMessage(id, { type: 'fill-ui', state }, { frameId: 0 }); }, { id: tabId, state });

/** The bar's elements, read in the content scripts' world. */
export const drawn = () =>
  h.worker.evaluate(async (id) => {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId: id },
      func: () => {
        const host = document.querySelector<HTMLElement>('[data-jh-corner]');
        if (!host) return [];
        const root = (chrome as unknown as { dom: { openOrClosedShadowRoot: (el: Element) => ShadowRoot } }).dom.openOrClosedShadowRoot(host);
        const bar = root.querySelector<HTMLElement>('.jh-bar');
        if (!bar) return [];
        return [bar, ...bar.querySelectorAll<HTMLElement>('*')].map((el) => {
          const b = el.getBoundingClientRect();
          return {
            cls: el.className, k: el === bar ? 'bar' : (el.dataset['k'] ?? ''), tag: el.localName, data: el.dataset['t'] ?? '', text: el.textContent ?? '',
            label: el.getAttribute('aria-label') ?? '', focused: root.activeElement === el, hidden: !el.checkVisibility(),
            x: b.x, y: b.y, w: b.width, h: b.height,
          };
        });
      },
    });
    return r.result as Drawn[];
  }, tabId);
/** The words the tags have on the fields. */
export const onFields = () =>
  h.worker.evaluate(async (id) => {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId: id },
      func: () => {
        const dom = (chrome as unknown as { dom: { openOrClosedShadowRoot: (el: Element) => ShadowRoot } }).dom;
        return [...document.querySelectorAll<HTMLElement>('[data-jh-tags]')].flatMap((host) =>
          [...dom.openOrClosedShadowRoot(host).querySelectorAll('.kind, .why')].map((el) => el.getAttribute('aria-label') ?? ''));
      },
    });
    return r.result as string[];
  }, tabId);
export const find = async (ok: (d: Drawn) => boolean, ms?: number) => (await until(drawn, (all) => all.some(ok), ms)).find(ok)!;
export const by = (k: string, ms?: number) => find((d) => d.k === k && !d.hidden, ms);
export const words = async () => (await drawn()).filter((d) => !d.hidden).map((d) => d.data).filter(Boolean);
export const sum = (text: string) => find((d) => d.k === 'sum' && d.data === text);
/** A real click, after the 700 ms a control has to have stood there. */
export async function click(k: string): Promise<void> {
  await by(k);
  await wait(900);
  const d = await by(k);
  await page.mouse.click(d.x + d.w / 2, d.y + d.h / 2);
}
export const focused = () => page.evaluate(() => (document.activeElement === document.body ? 'body' : ((document.activeElement as HTMLInputElement).name ?? document.activeElement!.localName)));
export const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
export const notOnBody = async () => expect(await focused()).not.toBe('body');

export async function filled(html = doc(FORM)): Promise<void> {
  await load(html);
  await press();
  await find((d) => d.k === 'sum' && d.data.includes('to check'));
}

export const overlaps = (a: { x: number; y: number; width: number; height: number }, b: Drawn) =>
  a.x < b.x + b.w && b.x < a.x + a.width && a.y < b.y + b.h && b.y < a.y + a.height;

/** The bar at every size: inside the window, off the submit button, and a picture of it. */
export async function everywhere(name: string): Promise<void> {
  for (const [w, ht] of SIZES) {
    // The dark rules only paint, so dark is for the pictures.
    for (const scheme of SHOTS ? (['light', 'dark'] as const) : (['light'] as const)) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width: w, height: ht });
      await wait(250);
      const bar = await by('bar');
      expect([bar.x >= 0, bar.y >= 0, bar.x + bar.w <= w, bar.y + bar.h <= ht], `${name} ${w} ${JSON.stringify(bar)}`).toEqual([true, true, true, true]);
      const submit = await (await page.$('#send'))?.boundingBox();
      if (submit && submit.y < ht && submit.y + submit.height > 0 && w >= 800) expect(overlaps(submit, bar), `${name} ${w} covers Submit`).toBe(false);
      await shot(`${name}-${w}x${ht}-${scheme}`);
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1440, height: 900 });
}

/* ---------- Task 11a review ---------- */

export const GH = 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=1';
/** A careers page framing Acme's form, the frame as wide and tall as `style` says, then a press. */
export async function framedForm(form: string, style = 'width:100%;height:600px', around = ['', '']): Promise<void> {
  await h.context.route('https://job-boards.greenhouse.io/**', (r) =>
    r.fulfill({ contentType: 'text/html; charset=utf-8', body: r.request().url().includes('thanks') ? '<!doctype html><title>x</title><h1>Thank you for applying</h1>' : form }));
  await h.worker.evaluate(async (s) => chrome.storage.local.set({ fillSites: ['https://job-boards.greenhouse.io acme', s] }), app.state.origin);
  await load(`<!doctype html><title>Careers</title><style>body{margin:0;font:16px Arial}</style>${around[0]}<iframe src="${GH}" style="border:0;display:block;margin:0 auto;${style}"></iframe>${around[1]}`);
  await page.frameLocator('iframe').locator('[name=name], [name=q0]').first().waitFor();
  await wait(1_200);
  await press();
  await find((d) => d.k === 'sum' && d.data.includes('to check'));
}
/** A form was sent: that is what the bar is about, until the site says more (backlog 287). */
export const waits = () => sum('Waiting for the site to confirm...');
export const gone = () => until(drawn, (all) => all.length === 0);
export const vals = (names: string[]) => Promise.all(names.map((n) => page.inputValue(`[name=${n}]`)));

/** Sends by script: the browser's send is stopped, then `then` runs in the page. */
export const sends = (then: string) => `<script>document.querySelector('form').addEventListener('submit', () => { const form = document.querySelector('form'); ${then} })</script>`;
export const answers = () => onFields().then((all) => all.filter((x) => x.startsWith('Written by AI')).length);
export const send = async () => {
  await page.fill('[name=pay]', '1');
  await page.fill('[name=long]', '1');
  await page.click('#send');
};
export const sentOnce = () => page.evaluate(() => ((window as unknown as { __submits: number }).__submits = 0));

export const sticky = (button: string) =>
  doc(FORM).replace(/<button type="submit" id="send">.*?<\/button>/, '') +
  `<div style="position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #aaa;padding:12px">${button}</div>`;
export const LONG = ['First name', 'Last name', 'Email', 'Phone', 'Location', 'LinkedIn', 'Website', 'Work permit', 'Notice', 'Salary', 'Start date', 'How did you hear', 'Pronouns'];
export const longForm = `<!doctype html><meta charset="utf-8"><title>Apply</title><style>body{font:16px/1.5 Arial;margin:0}form{padding:24px}label{display:block;margin:0 0 24px}input,textarea{display:block;box-sizing:border-box;width:100%;height:44px;font:inherit;margin-top:6px}textarea{height:140px}#send{padding:14px 28px}</style>${SUBMITS}<form id="f"><h1>Senior engineer</h1>${LONG.map((q, i) => input(q, `q${i}`)).join('')}<label>Why us<textarea name="why" required></textarea></label><label>CV<input type="file" name="cv"></label><button type="submit" id="send">Submit application</button></form>`;

/** The hooks of each file's own `describe`. */
export function setup(): void {
  beforeAll(async () => {
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
    app = await fakeApp();
    h = await launchWithExtension({ address: app.state.origin });
  });
  afterAll(async () => {
    await h.close();
    await app.close();
  });
  beforeEach(async () => {
    app.reset();
    app.state.answers = { ...ANSWERS };
    await h.worker.evaluate(async (site) => {
      await chrome.storage.session.clear();
      await chrome.storage.local.set({ fillSites: [site] });
    }, app.state.origin);
    page = await h.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
  });
  afterEach(async () => {
    try {
      expect(await page.evaluate(() => (window as { __submits?: number }).__submits ?? 0)).toBe(0);
    } finally {
      await page.close();
    }
  });
}
