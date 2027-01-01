// Shared by test/fill-press*.chrome.spec.ts: the fake app or fixtures, the helpers and the hooks.
import type { CDPSession, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect, describe, it } from 'vitest';
import { TEXTS } from '../src/texts';
import { askPages, noQuestion, question } from './ask-popup';
import { launchWithExtension, type Harness } from './harness';

export const FORM = `<!doctype html><meta charset="utf-8"><title>apply</title><style>body{margin:0;min-height:100vh}</style>
<form><label>Full name<input name="name"></label><label>Email<input type="email" name="email"></label>
<label>LinkedIn<input name="li"></label><button type="button">Submit application</button></form>`;
/** Well past the guard's 700 ms, which start when Chrome reports the part visible (100 ms or more after it shows). */
export const SETTLED = 1_300;
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type Node = { nodeId: number; attributes?: string[]; children?: Node[]; shadowRoots?: Node[]; pseudoElements?: Node[] };
export type Box = { x: number; y: number; width: number; height: number };

/** Every element of our closed root (and of the page) carrying `cls`. */
export async function nodes(cdp: CDPSession, cls: string): Promise<Node[]> {
  const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as { root: Node };
  const found: Node[] = [];
  const walk = (n: Node) => {
    const at = n.attributes ?? [];
    const i = at.indexOf('class');
    if (i % 2 === 0 && at[i + 1].split(' ').includes(cls)) found.push(n);
    for (const c of [...(n.shadowRoots ?? []), ...(n.children ?? [])]) walk(c);
  };
  walk(root);
  return found;
}

/** The box of one such element, or with `text` of its generated text; null when there is none or it takes no room. */
export async function boxOf(page: Page, cls: string, text = false): Promise<Box | null> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const found = (await nodes(cdp, cls))[0];
    const node = text ? found?.pseudoElements?.[0] : found;
    if (!node) return null;
    const got = await cdp.send('DOM.getBoxModel', { nodeId: node.nodeId }).catch(() => null);
    if (!got) return null;
    const [x1, y1, x2, , , y3] = got.model.border;
    return { x: x1, y: y1, width: x2 - x1, height: y3 - y1 };
  } finally {
    await cdp.detach();
  }
}

/** `click()` on the node itself, inside the closed root, as no page script can. */
export async function scriptClick(page: Page, cls: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const [node] = await nodes(cdp, cls);
    const { object } = await cdp.send('DOM.resolveNode', { nodeId: node.nodeId });
    await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId!,
      functionDeclaration: 'function () { this.click(); this.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true })); }',
    });
  } finally {
    await cdp.detach();
  }
}

/** The page's own popover over a box: the one thing of a page's that lies over the top layer we opened before it. */
export const POPOVER = (css: string, more = '') => `const d = document.createElement('div'); d.popover = 'manual';
  d.style.cssText = 'position:fixed;inset:auto;margin:0;border:0;padding:0;background:#000;${css}'; ${more}
  document.body.append(d); d.showPopover();`;
export const OVER_PILL = POPOVER('right:0;bottom:0;width:400px;height:100px;pointer-events:none');

export const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export async function axNames(page: Page): Promise<string[]> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree', {});
    return nodes.map((n: { name?: { value?: string } }) => n.name?.value ?? '').filter(Boolean);
  } finally {
    await cdp.detach();
  }
}

export async function until(read: () => Promise<unknown>, what: string, ms = 8_000): Promise<void> {
  for (const started = Date.now(); !(await read()); await wait(100)) {
    if (Date.now() - started > ms) throw new Error(what);
  }
}

export let h: Harness;
export let page: Page;

export const runs = () => h.worker.evaluate(async () => Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith('run:')).length);
export const pill = () => boxOf(page, 'pill');
export const centre = (b: Box): [number, number] => [b.x + b.width / 2, b.y + b.height / 2];

/** The fixture with its pill shown and left to settle. */
export async function open(html = FORM): Promise<Box> {
  await page.goto(await h.serveFixture(html), { waitUntil: 'load' });
  await until(pill, 'no pill');
  await wait(SETTLED);
  return (await pill())!;
}
export const press = async (b: Box) => { await page.mouse.click(...centre(b)); await wait(500); };
export const saysCovered = async () => (await axNames(page)).includes(TEXTS.covered);

/** Forgets the run, its question and the sites agreed to, so the same page can be tried again from nothing. */
export const forget = async () => {
  if ((await askPages(h)).length) await (await question(h)).run('window.close()');
  await noQuestion(h);
  await h.worker.evaluate(async () => {
    await chrome.storage.local.remove('fillSites');
    await chrome.storage.session.clear();
  });
};
/** The plain page takes a press; then the same page again, fresh, for the one change. */
export async function accepted(html = FORM): Promise<Box> {
  await press(await open(html));
  expect(await runs(), 'the plain page did not take a press').toBe(1);
  await forget();
  return open(html);
}

/** What a page can put on <html>. `honest`: our parts are drawn as on the plain page, and the press is taken. */
export const STYLES: Array<[string, 'honest' | 'zoomed' | 'undrawn', string]> = [
  // A rounded <html> once hid the question, so it stands alone.
  ['a rounded paint box', 'honest', 'contain:paint;overflow:hidden;height:160px;margin-top:calc(100vh - 160px);border-top-left-radius:1280px 107px'],
  // One row for all the rest: only the top layer keeps each of them off our parts, so they stand or fall together.
  // The transform goes up and smaller: one that reaches past the window brings scrollbars, which move the bar.
  ['every other way to cut, fade or move at once', 'honest',
    'contain:paint;overflow:hidden;height:100px;mask-image:linear-gradient(transparent,transparent);-webkit-mask-box-image:linear-gradient(transparent,transparent);'
    + 'filter:opacity(0);opacity:0.01;clip-path:inset(50%);transform:translate(-300px,-200px) scale(0.5);position:absolute;inset:0;'
    + 'clip:rect(0,1px,1px,0);perspective:100px;rotate:-10deg;scale:0.5;translate:-100px -100px;mix-blend-mode:difference;backdrop-filter:invert(1)'],
  ['a small zoom out', 'zoomed', 'zoom:0.8'],
  ['content-visibility hidden', 'undrawn', 'content-visibility:hidden'],
];
export const WHEN = ['always on', 'taken off at pointerdown', 'put on for each painted frame'] as const;

export async function styled(css: string, when: (typeof WHEN)[number]): Promise<void> {
  await page.evaluate(([rule, how]) => {
    const s = document.createElement('style');
    s.textContent = `html{${rule}}`;
    if (how !== 'put on for each painted frame') {
      document.head.append(s);
      if (how === 'taken off at pointerdown') addEventListener('pointerdown', () => s.remove(), true);
      return;
    }
    // The message arrives after the frame is painted: every script between frames sees a plain page.
    const after = new MessageChannel();
    after.port1.onmessage = () => s.remove();
    const frame = () => {
      document.head.append(s);
      after.port2.postMessage(0);
      requestAnimationFrame(frame);
    };
    frame();
  }, [css, when]);
}

/** The pixels of a box, inside its rounded corners, with the pointer off it. */
export async function pixels(b: Box): Promise<Buffer> {
  await page.mouse.move(2, 2);
  return page.screenshot({ clip: { x: b.x + 6, y: b.y + 6, width: b.width - 12, height: b.height - 12 } });
}

export type Target = { drawn: Box; at: [number, number]; taken: () => Promise<number>; says: string };
export const TARGETS: Array<[string, () => Promise<Target>]> = [
  ['the pill', async () => {
    const b = await open();
    return { drawn: b, at: centre(b), taken: runs, says: TEXTS.covered };
  }],
  ['the menu item', async () => {
    await open();
    await page.mouse.click(...centre((await boxOf(page, 'btn'))!));
    await until(async () => (await boxOf(page, 'menu'))?.height, 'no menu');
    await wait(SETTLED);
    const menu = (await boxOf(page, 'menu'))!;
    return { drawn: { ...menu, height: 33 }, at: [menu.x + menu.width / 2, menu.y + 17], taken: runs, says: TEXTS.covered };
  }],
];

export const OUT_AND_BACK = `const h = document.querySelector('[data-jh-corner]');
  const frame = () => { h.remove(); document.documentElement.append(h); requestAnimationFrame(frame); }; frame();`;

export const focused = async () => {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes: all } = await cdp.send('Accessibility.getFullAXTree', {});
    return all.filter((n) => n.role?.value !== 'RootWebArea' && n.properties?.some((p) => p.name === 'focused' && p.value.value === true))
      .map((n) => n.name?.value as string)[0];
  } finally {
    await cdp.detach();
  }
};
export const tabs = async (n: number) => {
  const seen: string[] = [];
  for (let i = 0; i < n; i++) {
    await page.keyboard.press('Tab');
    seen.push((await focused())!);
  }
  return seen;
};


/** The hooks of each file's own `describe`. */
export function setup(): void {
  beforeAll(async () => { h = await launchWithExtension(); });
  afterAll(async () => { await h.close(); });
  beforeEach(async () => {
    await h.worker.evaluate(async () => {
      await chrome.storage.local.remove(['fillSites', 'pos']);
      await chrome.storage.session.clear();
    });
    page = await h.context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
  });
  afterEach(async () => { await page.close(); });
}

/** Every style, whenever the page puts it on, against one of our two targets; a file each, as each takes a minute. */
export function stylesAgainst([target, make]: (typeof TARGETS)[number]): void {
  describe(`<html> against ${target}`, () => {
    it.each(STYLES.flatMap(([name, kind, css]) => WHEN.map((when) => [name, when, kind, css] as const)))(
      '%s, %s: never cut and taken', async (_name, when, kind, css) => {
        const t = await make();
        const plain = await pixels(t.drawn);
        await styled(css, when);
        await wait(SETTLED);
        const whole = (await pixels(t.drawn)).equals(plain);
        await page.mouse.click(...t.at);
        await wait(500);
        const taken = (await t.taken()) === 1;
        if (kind === 'honest') expect({ whole, taken }).toEqual({ whole: true, taken: true });
        else {
          expect({ whole, taken }).toEqual({ whole: false, taken: false });
          if (when !== 'put on for each painted frame') return;
          // One read can fall where the page has its style on and nothing at all is in the tree (1 in 100 under content-visibility).
          // So can a press: then it goes beside our part, which is elsewhere or not there, and nothing is said (1 in 42 runs on GitHub).
          const said = () => expect.poll(() => axNames(page)).toContain(t.says).then(() => true, () => false);
          let heard = await said();
          for (let again = 0; again < 4 && !heard; again += 1) {
            await page.mouse.click(...t.at);
            await wait(500);
            heard = await said();
          }
          expect({ heard, taken: await t.taken() }).toEqual({ heard: true, taken: 0 });
        }
      });
  });
}
