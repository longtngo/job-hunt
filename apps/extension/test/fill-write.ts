// Shared by test/fill-write*.chrome.spec.ts: the fake app or fixtures, the helpers and the hooks.
import type { CDPSession, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import { ghPage, rsBox, type RsBox } from './fixtures/forms/api-fixtures';
import { iife } from './fixtures/forms/iife';
import { launchWithExtension, type Harness } from './harness';

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const NAME_EMAIL = '<label>Full name<input name="name"></label><label>Email<input type="email" name="email"></label>';
export const DOC = '<!doctype html><meta charset="utf-8"><title>apply</title>';

export type World = { run: <T>(expression: string) => Promise<T>; close: () => Promise<void> };

/** The content script's world of the top frame, or with `child` of the first frame in it, with the writer in it. */
export async function world(page: Page, writer: string, child = false): Promise<World> {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const { frameTree } = await cdp.send('Page.getFrameTree');
  const frameId = (child ? frameTree.childFrames![0] : frameTree).frame.id;
  const contexts: { id: number; origin?: string; auxData?: { isDefault?: boolean; frameId?: string } }[] = [];
  cdp.on('Runtime.executionContextCreated', (e) => contexts.push(e.context));
  await cdp.send('Runtime.enable');
  let id: number | undefined;
  for (let i = 0; i < 100 && id === undefined; i++, await wait(50)) {
    id = contexts.find((c) => c.auxData?.frameId === frameId && c.auxData.isDefault === false && c.origin?.startsWith('chrome-extension://'))?.id;
  }
  if (id === undefined) throw new Error('no content-script world');
  const run = async <T>(expression: string): Promise<T> => {
    const r = await cdp.send('Runtime.evaluate', { expression, contextId: id, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value as T;
  };
  await run(`${writer}
    globalThis.at = (label) => {
      const field = jhW.readFields().find((f) => f.label === label);
      if (!field) throw new Error('no field ' + label);
      return { el: document.querySelector('[data-jh-f="' + field.id + '"]'), field };
    };
    globalThis.put = (label, value) => jhW.writeField(at(label), { id: 'x', required: false, state: 'fill', value, from: 'details' });
    globalThis.file = (label) => jhW.writeField(at(label), { id: 'x', required: false, state: 'file', name: 'cv.pdf', base64: btoa('%PDF-1') });
    0`);
  return { run, close: () => cdp.detach() };
}

export const q = (s: string) => JSON.stringify(s);

export let h: Harness;
export let page: Page;
export let writer: string;
export let app: string;

export async function open(html: string): Promise<World> {
  await page.goto(await h.serveFixture(DOC + html), { waitUntil: 'load' });
  return world(page, writer);
}

export const REACT = () =>
  `<div id="root"></div><script>${app.replace(/<\/script/g, '<\\/script')}</script>` +
  `<script>App.mount(document.getElementById('root'), (s) => (window.__state = s))</script>`;
export const state = <T>(key: string) =>
  page.evaluate(async (k) => {
    (window as unknown as { jhRerender: () => void }).jhRerender();
    await new Promise((r) => setTimeout(r, 50));
    return (window as unknown as { __state: Record<string, unknown> }).__state[k];
  }, key) as Promise<T>;

export const boxes = (...bs: RsBox[]) => ghPage(`${NAME_EMAIL}${bs.map((b) => rsBox(b)).join('')}`);
export const shows = (id: string) => page.locator(`#${id}`).locator('xpath=ancestor::div[contains(@class,"select__control")]').locator('.select__single-value').allInnerTexts();

export const TEXT32 = 'abcdefghijklmnopqrstuvwxyz012345';
export const CANADA: RsBox = { id: 'c', label: 'Country', options: ['Canada', 'Chile'], clearable: true };
/** react-select 5's menu placement, which the mimic lacks: the window scrolls to the menu, a step a frame. */
export const PLACEMENT = `<div style="height:1500px"></div><script>document.getElementById('c').addEventListener('keydown', () => {
  const from = scrollY; let n = 0; const step = () => { scrollTo(0, from + 30 * ++n); if (n < 16) requestAnimationFrame(step) }; step() })</script>
  <script>window.__at = new Set(); (function look() { __at.add(Math.round(scrollY)); requestAnimationFrame(look) })()</script>`;
export const painted = () => page.evaluate(() => [...(window as unknown as { __at: Set<number> }).__at]);
export const active = () => page.evaluate(() => (document.activeElement as HTMLInputElement).name ?? '');

export const SENDS = (html: string) =>
  `<form action="/sent">${NAME_EMAIL}${html}</form><button id="other" style="margin-top:20px">other</button>` +
  `<script>window.__submits = 0; addEventListener('submit', (e) => { e.preventDefault(); __submits++ }); document.getElementById('p').onchange = (e) => e.target.form.requestSubmit()</script>`;
export const submits = () => page.evaluate(() => (window as unknown as { __submits: number }).__submits);

/** The corner's own button, inside its closed shadow root. */
export async function clickPill(): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  type Node = { nodeId: number; attributes?: string[]; children?: Node[]; shadowRoots?: Node[] };
  const find = (n: Node): number | undefined => {
    const i = n.attributes?.indexOf('class') ?? -1;
    if (i >= 0 && n.attributes![i + 1].split(' ').includes('pill')) return n.nodeId;
    for (const c of [...(n.shadowRoots ?? []), ...(n.children ?? [])]) {
      const hit = find(c);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as unknown as { root: Node };
  const { model } = await cdp.send('DOM.getBoxModel', { nodeId: find(root)! });
  await page.mouse.click((model.border[0] + model.border[2]) / 2, (model.border[1] + model.border[5]) / 2);
  await cdp.detach();
}

export const LOGGED = (send: string) =>
  `<form action="/sent">${NAME_EMAIL}<label>Pick<input id="p"></label><button type="button" id="send">Submit application</button></form>` +
  `<script>window.__log = []; addEventListener('submit', (e) => { e.preventDefault(); __log.push('submit') }, true);
  document.getElementById('p').addEventListener('input', () => __log.push('write'));
  document.getElementById('p').onchange = (e) => e.target.form.requestSubmit();
  document.getElementById('send').onclick = (e) => { __log.push('press'); ${send} }</script>`;
export const log = () => page.evaluate(() => (window as unknown as { __log: string[] }).__log);
// One write at a time: a value wiped under a write still reading back would be put back, which logs as a write.
export const FILLING = `globalThis.go = true; (async () => { while (go) { await put("Pick", "a"); await new Promise((r) => setTimeout(r, 60)); document.getElementById('p').value = ''; } })(); 0`;

export const PRESS = '<button type="button" id="yes">Yes</button>';
export const SEND = '<button type="button" id="send">Submit application</button>';
/** What each submit that reached the page would have sent. */
export const SENT = `<script>window.__sent = []; addEventListener('submit', (e) => { e.preventDefault(); __sent.push(Object.fromEntries([...new FormData(e.target)].map(([k, v]) => [k, v instanceof File ? v.name : v]))) })</script>`;
export const sent = () => page.evaluate(() => (window as unknown as { __sent: Record<string, string>[] }).__sent);
export const SLOW_SEND = `<script>document.getElementById('send').onclick = (e) => setTimeout(() => e.target.form.requestSubmit(), 1500)</script>`;
/** A typeahead that lists `opts` this long after the last key; `on` runs on each input. */
export const TA = (opts: string[], delay: number, on = '') =>
  `<div data-field-path="c"><label for="c">City</label><input id="c" name="city" role="combobox" aria-autocomplete="list" aria-expanded="false" autocomplete="off"><ul role="listbox"></ul></div>
  <script>{ const c = document.getElementById('c'), ul = c.nextElementSibling; let t; const shut = () => { ul.innerHTML = ''; c.setAttribute('aria-expanded', 'false') };
  c.addEventListener('input', () => { const f = c.form; ${on}; clearTimeout(t); shut(); if (!c.value) return; t = setTimeout(() => { for (const o of ${JSON.stringify(opts)}) { const li = document.createElement('li'); li.setAttribute('role', 'option'); li.textContent = o; li.onclick = () => { c.value = o; shut() }; ul.append(li) } c.setAttribute('aria-expanded', 'true') }, ${delay}) }) }</script>`;
export const LATER = { microtask: 'Promise.resolve().then(() => f.requestSubmit())', timer: 'setTimeout(() => f.requestSubmit(), 0)' };

export const MICROTASK = 'queueMicrotask(() => o.focus())';
export const TIMER = 'setTimeout(() => o.focus(), 0)';
/** A page that sends itself from a 0 ms timer on change, and takes `busy` ms to hear our input. */
export const SELF = (busy: number, btn: string) =>
  `<form>${NAME_EMAIL}<label>Pick<input id="p" name="p"></label>${btn}</form>${SENT}<script>window.__auto = true; { const p = document.getElementById('p');
  p.addEventListener('input', () => { for (const end = performance.now() + ${busy}; performance.now() < end; ); });
  p.addEventListener('change', () => { const f = p.form; if (__auto) setTimeout(() => f.requestSubmit(), 0) }) }</script>`;
/** One write, and one real click sent `lead` ms after it starts: Chrome takes it up before a timer already due. */
export async function clickDuringWrite(w: World, sel: string, lead: number): Promise<number> {
  const b = (await page.locator(sel).boundingBox())!;
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2, button: 'left' as const, clickCount: 1 };
  const cdp = await page.context().newCDPSession(page);
  await page.evaluate(() => {
    (window as unknown as { __sent: unknown[] }).__sent = [];
    (document.getElementById('p') as HTMLInputElement).value = '';
  });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
  await w.run('delete globalThis.jhPressed; globalThis.x = new Promise((r) => setTimeout(r, 100)).then(() => put("Pick", "a")); 0');
  await wait(100 + lead);
  // Not awaited one by one: both wait for the page to be free.
  await Promise.all([cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at }), cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at })]);
  await w.run('x');
  await wait(100);
  await cdp.detach();
  return (await sent()).length;
}


/** The hooks of each file's own `describe`. */
export function setup(): void {
  beforeAll(async () => {
    writer = await iife('fixtures/forms/writer.ts', 'jhW');
    app = await iife('fixtures/forms/app.ts', 'App');
    h = await launchWithExtension();
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(async () => {
    page = await h.context.newPage();
    await page.setViewportSize({ width: 1000, height: 700 });
  });
  afterEach(async () => {
    await page.close();
  });
}
