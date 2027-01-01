// Shared by test/fill-run*.chrome.spec.ts: the fake app or fixtures, the helpers and the hooks.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest';
import { iife } from './fixtures/forms/iife';
import { launchWithExtension, type Harness } from './harness';

export const RESUME = Buffer.from('%PDF-1').toString('base64');
export const UUID = '0b6c9a1e-1111-4222-8333-94445555666';
export const LEVER = (n: number) => `https://jobs.lever.co/acme/${UUID}${n}/apply`;
export const GH = (n: number) => `https://job-boards.greenhouse.io/embed/job_app?for=acme&token=${n}`;
export const SITES = ['https://jobs.lever.co acme', 'https://job-boards.greenhouse.io acme'];

export const SUBMITS = `<script>window.__submits = 0; addEventListener('submit', (e) => { e.preventDefault(); window.__submits++ })</script>`;
export const DOC = `<!doctype html><meta charset="utf-8"><title>Apply</title>${SUBMITS}`;
/** An optional file input: the reader takes a short form for an application only with one. It is never answered. */
export const CV = '<label>CV<input type="file" name="cv"></label>';
export const form = (inner: string, extra = '') => `${DOC}<form id="f">${inner}${CV}<button>Submit application</button></form>${extra}`;
export const input = (label: string, name: string, more = 'required') => `<label>${label}<input name="${name}" ${more}></label>`;
export const NAME = input('Full name', 'name');
export const EMAIL = input('Email', 'email', 'type="email" required');
export const PHONE = input('Phone', 'phone', 'type="tel" required');
export const WHY = '<label>Why us<textarea name="why" required></textarea></label>';

/** A string is a detail, `ai` an AI answer, `wait` one still pending; a label not named is left. */
export type Answer = string | { ai: string } | 'wait' | { file: string };
export type Field = { id: string; label: string; required: boolean; value: string; cut?: true; options: string[]; kind: string; noCountry?: boolean };

export async function fakeApp() {
  const state = {
    origin: '',
    pages: {} as Record<string, string>,
    answers: {} as Record<string, Answer>,
    /** GET: the app restarted, or fails. */
    gone: false,
    broken: false,
    posts: [] as Field[][],
    gets: 0,
    deletes: [] as string[],
    /** Forms told as submitted (backlog 287). */
    sent: [] as { confirmed: string | null; pageUrl: string; frameUrl?: string; selfId: number; answers: { label: string; value: string }[]; file?: object }[],
  };
  const runs = new Map<string, Field[]>();
  const item = (f: Field) => {
    const a = state.answers[f.label];
    const base = { id: f.id, required: f.required };
    if (a === undefined) return { ...base, state: 'left', why: 'no-answer' };
    if (a === 'wait') return { ...base, state: 'pending', essay: false };
    if (typeof a === 'string') return { ...base, state: 'fill', value: a, from: 'details' };
    if ('ai' in a) return { ...base, state: 'fill', value: a.ai, from: 'ai' };
    return { ...base, state: 'file', name: a.file, base64: RESUME };
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const path = req.url ?? '/';
      if (!path.startsWith('/api/fill')) {
        const html = state.pages[path];
        res.writeHead(html === undefined ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' });
        return void res.end(html ?? '');
      }
      if (path === '/api/fill/sent') {
        state.sent.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        res.writeHead(200, { 'content-type': 'application/json' });
        return void res.end(JSON.stringify({ id: 1, state: 'moved', job: { id: 3, title: 'Engineer', company: 'Acme' }, answers: 1, stage: 'Applied' }));
      }
      // No reading by the AI here: fill-read.chrome.spec.ts has those.
      if (path.startsWith('/api/fill/read')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return void res.end(JSON.stringify({ refused: 'page' }));
      }
      let id = path.split('/').pop()!;
      if (req.method === 'DELETE') state.deletes.push(id);
      if (req.method === 'GET') state.gets++;
      if (req.method === 'POST') {
        id = `run-${state.posts.length + 1}`;
        const { fields } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { fields: Field[] };
        state.posts.push(fields);
        runs.set(id, fields);
      }
      const status = req.method === 'GET' && state.gone ? 404 : req.method === 'GET' && state.broken ? 500 : 200;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id, job: null, items: (runs.get(id) ?? []).map(item) }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  state.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    state,
    reset: () => {
      Object.assign(state, { answers: {}, gone: false, broken: false, posts: [], gets: 0, deletes: [], sent: [] });
      runs.clear();
    },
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

export type Doc = { frameId: number; documentId: string; url: string };
export type Entry = { id: string; label: string; required: boolean; state: string; why?: string };
export type State = { name: string; counts: { check: number; left: number; optional: number; writing: number }; more: number; entries: Entry[] };
export type Run = { tabId: number; docs: Doc[]; top: Doc; filled: Doc };

export let h: Harness;
export let app: Awaited<ReturnType<typeof fakeApp>>;
export let page: Page;
export let react: string;
export const vendor: Record<string, string> = {};

export const tabOf = () => h.worker.evaluate(async (url) => (await chrome.tabs.query({})).filter((t) => t.url === url).at(-1)!.id!, page.url());
export const docsOf = (tabId: number): Promise<Doc[]> =>
  h.worker.evaluate(async (id) => {
    const r = await chrome.scripting.executeScript({ target: { tabId: id, allFrames: true }, func: () => location.href });
    return r.map((x) => ({ frameId: x.frameId, documentId: x.documentId, url: x.result as string }));
  }, tabId);
/** In a document's content-script world, where fill.js runs. */
export const inDoc = <T>(run: Run, doc: Doc, code: string, arg: unknown = null): Promise<T> =>
  h.worker.evaluate(
    async ({ tabId, documentId, code, arg }) => {
      const [r] = await chrome.scripting.executeScript({
        target: { tabId, documentIds: [documentId] },
        func: async (what: string, a: unknown) => {
          type Engine = { clear: (id: string) => unknown; check: (id: string) => unknown; entries: () => unknown };
          const engine = (globalThis as { jhFill?: { engine: () => Engine } }).jhFill?.engine();
          if (what === 'clear') void engine!.clear(a as string);
          else if (what === 'check') engine!.check(a as string);
          else if (what === 'send') return chrome.runtime.sendMessage(a);
          else if (what === 'counted') return (globalThis as { jhSearches?: number }).jhSearches;
          else if (what === 'count') {
            const real = document.querySelectorAll.bind(document);
            const g = globalThis as { jhSearches?: number };
            g.jhSearches = 0;
            document.querySelectorAll = ((selector: string) => {
              if (selector.startsWith('[data-jh-f]')) g.jhSearches!++;
              return real(selector);
            }) as typeof document.querySelectorAll;
          }
          else if (what === 'later') {
            const real = Date.now.bind(Date);
            Date.now = () => real() + (a as number);
          }
          return null;
        },
        args: [code, arg],
      });
      return r.result as never;
    },
    { tabId: run.tabId, documentId: doc.documentId, code, arg },
  ) as Promise<T>;
/** As the bar does, from the top document. */
export const tell = (run: Run, what: string, id?: string) => inDoc(run, run.top, 'send', { type: 'fill-do', what, ...(id && { id }) });
export const said = (tabId: number): Promise<State[]> =>
  h.worker.evaluate(async (id) => {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: id, frameIds: [0] }, func: () => (globalThis as { jhSaid?: unknown[] }).jhSaid });
    return (r.result ?? []) as never;
  }, tabId);
export const last = async (run: Run) => (await said(run.tabId)).at(-1)!;
export const when = (run: Run, ok: (s: State) => boolean, ms?: number) => until(() => last(run), (s) => !!s?.entries && ok(s), ms);
export const named = (run: Run, name: string, ms?: number) => when(run, (s) => s.name === name, ms);
export const entry = (s: State, label: string) => s.entries.find((e) => e.label === label)!;
export const labels = (post: Field[]) => post.map((f) => f.label).filter((l) => l !== 'CV');

export const command = (tabId: number) =>
  h.worker.evaluate((id) => (globalThis as never as { jhOnCommand: (c: string, t: { id: number }) => Promise<void> }).jhOnCommand('fill-form', { id }), tabId);
export async function press(tabId: number, frames = 1): Promise<Run> {
  const docs = await until(() => docsOf(tabId), (d) => d.length === frames);
  await h.worker.evaluate(async (id) => {
    await chrome.scripting.executeScript({
      target: { tabId: id, frameIds: [0] },
      func: () => {
        const g = globalThis as { jhSaid?: unknown[] };
        if (g.jhSaid) return;
        g.jhSaid = [];
        chrome.runtime.onMessage.addListener((m: { type?: string; state?: unknown }) => {
          if (m.type === 'fill-ui') g.jhSaid!.push(m.state);
        });
      },
    });
  }, tabId);
  await command(tabId);
  const top = docs.find((d) => d.frameId === 0)!;
  return { tabId, docs, top, filled: docs.find((d) => d.frameId !== 0) ?? top };
}
export let paths = 0;
/** A page of the app's own origin, loaded and not yet pressed. */
export async function load(html: string, path = `/apply-${++paths}`): Promise<void> {
  app.state.pages[path] = html;
  await page.goto(app.state.origin + path, { waitUntil: 'load' });
}
export async function start(html: string, path?: string): Promise<Run> {
  await load(html, path);
  return press(await tabOf());
}
export const values = (frame: Page | ReturnType<Page['frames']>[number] = page) =>
  frame.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLInputElement>('#f input:not([type=file]), #f textarea, #f select')].map((e) => [e.name, e.value])));

export const ADD = `<script>window.add = (label) => { const l = document.createElement('label'); l.textContent = label; const i = document.createElement('input'); i.required = true; l.append(i); document.getElementById('f').prepend(l); return i }</script>`;

export const reactState = () =>
  page.evaluate(async () => {
    (window as unknown as { jhRerender: () => void }).jhRerender();
    await new Promise((r) => setTimeout(r, 50));
    return (window as unknown as { __state: Record<string, unknown> }).__state;
  });

export const AI_RUN = { 'Full name': 'Ada', 'Why us': { ai: 'Because.' } };
export const marks = (s: State) => [entry(s, 'Full name').state, entry(s, 'Why us').state, s.counts.check];
export const reports = async (run: Run) => (await said(run.tabId)).length;
/** A press, and the first report after it that says done. */
export async function pressAgain(run: Run): Promise<State> {
  const before = await reports(run);
  await command(run.tabId);
  await until(() => reports(run), (n) => n > before);
  return named(run, 'done');
}

/** Away and Back, the page out of the browser's cache. */
export async function awayAndBack(): Promise<void> {
  app.state.pages['/else'] = '<!doctype html><p>else</p>';
  await page.evaluate(() => addEventListener('pageshow', (e) => ((window as unknown as { __cached: boolean }).__cached = e.persisted)));
  await page.goto(app.state.origin + '/else');
  await wait(500);
  await page.goBack({ waitUntil: 'commit' });
  await until(() => page.evaluate(() => (window as unknown as { __cached?: boolean }).__cached), (c) => c === true);
}

/** The form drawn anew by the page, with its values. */
export const redraw = () =>
  page.evaluate(() => {
    const f = document.getElementById('f')!;
    const values = [...f.querySelectorAll<HTMLInputElement>('input, textarea')].map((i) => i.value);
    const next = f.cloneNode(true) as HTMLElement;
    next.querySelectorAll<HTMLInputElement>('input, textarea').forEach((i, n) => i.type !== 'file' && (i.value = values[n]));
    f.replaceWith(next);
  });


/** The hooks of each file's own `describe`. */
export function setup(): void {
  beforeAll(async () => {
    react = await iife('fixtures/forms/app.ts', 'App');
    app = await fakeApp();
    h = await launchWithExtension({ address: app.state.origin, bfcache: true });
    for (const host of ['jobs.lever.co', 'job-boards.greenhouse.io']) {
      await h.context.route(`https://${host}/**`, (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: vendor[host] }));
    }
  });
  afterAll(async () => {
    await h.close();
    await app.close();
  });
  beforeEach(async () => {
    app.reset();
    await h.worker.evaluate(async (sites) => {
      await chrome.storage.session.clear();
      await chrome.storage.local.set({ fillSites: sites });
    }, [app.state.origin, ...SITES]);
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
}
