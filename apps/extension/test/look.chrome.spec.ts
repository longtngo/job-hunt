// I5: the plus badge and the corner follow the PAGE's background, not the OS, unless the user picked a look.
// Each arm emulates an OS scheme opposite to the page. Colours are read through CDP's piercing DOM (the roots are
// closed) as the browser's own computed style.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { evaluateInContentWorld, launchWithExtension, seedRules, type Harness } from './harness';

const JOB = 'https://boards.greenhouse.io/acme/jobs/1234567890';
const LIGHT_BADGE = 'rgb(230, 234, 232)'; // #e6eae8, styles.ts
const DARK_BADGE = 'rgb(44, 53, 51)'; // #2c3533, styles.ts
const LIGHT_CORNER = 'rgb(255, 255, 255)'; // corner.ts .btn
const DARK_CORNER = 'rgb(26, 32, 31)'; // #1a201f, corner.ts dark .btn

const page = (head: string, body = 'x'): string =>
  `<!doctype html><html><head><style>${head}</style></head><body><ul><li><a href="${JOB}">Engineer</a></li></ul>${body}</body></html>`;

type N = { nodeId: number; attributes?: string[]; children?: N[]; shadowRoots?: N[] };

/** The computed background-color of the first `.cls` inside the shadow root of the host with attribute `marker`. */
async function bg(p: Page, marker: string, cls: string): Promise<string> {
  const cdp = await p.context().newCDPSession(p);
  try {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as { root: N };
    const has = (n: N, k: string, re: RegExp): boolean => {
      const a = n.attributes ?? [];
      for (let i = 0; i < a.length; i += 2) if (a[i] === k && re.test(a[i + 1] ?? '')) return true;
      return false;
    };
    let target: N | null = null;
    const walk = (n: N): void => {
      if (has(n, marker, /.*/) && n.shadowRoots?.[0]) {
        const find = (m: N): void => {
          if (has(m, 'class', new RegExp(`\\b${cls}\\b`)) && target === null) target = m;
          for (const c of m.children ?? []) find(c);
        };
        find(n.shadowRoots[0]);
      }
      for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? [])]) walk(c);
    };
    walk(root);
    if (target === null) return 'missing';
    const { computedStyle } = (await cdp.send('CSS.getComputedStyleForNode', { nodeId: (target as N).nodeId })) as {
      computedStyle: Array<{ name: string; value: string }>;
    };
    return computedStyle.find((c) => c.name === 'background-color')?.value ?? 'none';
  } finally {
    await cdp.detach();
  }
}

describe('plus sign look follows the page (real Chrome)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await launchWithExtension();
    await seedRules(h.worker);
  });
  afterAll(async () => {
    await h.close();
  });

  const setLook = (look: string | null): Promise<unknown> =>
    h.worker.evaluate((v) => (v === null ? chrome.storage.local.remove('look') : chrome.storage.local.set({ look: v })), look);

  async function open(html: string, os: 'light' | 'dark', look: string | null = null): Promise<Page> {
    await setLook(look);
    const p = await h.context.newPage();
    await p.emulateMedia({ colorScheme: os });
    await p.goto(await h.serveFixture(html), { waitUntil: 'load' });
    await p.waitForSelector('span[data-jh-plus]', { state: 'attached' });
    await p.waitForSelector('span[data-jh-corner]', { state: 'attached' });
    return p;
  }

  async function settle(p: Page, want: string, read: () => Promise<string>, what: string): Promise<void> {
    const t0 = Date.now();
    let got = await read();
    while (got !== want && Date.now() - t0 < 1_500) {
      await p.waitForTimeout(50);
      got = await read();
    }
    expect(got, what).toBe(want);
  }
  const badge = (p: Page) => () => bg(p, 'data-jh-plus', 'badge');
  const corner = (p: Page) => () => bg(p, 'data-jh-corner', 'btn');

  it('a light page under a dark OS gets the light badge and the light corner', async () => {
    const p = await open(page('body{background:#fff}'), 'dark');
    await settle(p, LIGHT_BADGE, badge(p), 'badge followed the OS, not the page');
    await settle(p, LIGHT_CORNER, corner(p), 'corner followed the OS, not the page');
    await p.close();
  });

  it('a dark page under a light OS gets the dark badge and the dark corner', async () => {
    const p = await open(page('body{background:#111}'), 'light');
    await settle(p, DARK_BADGE, badge(p), 'badge stayed light on a dark page');
    await settle(p, DARK_CORNER, corner(p), 'corner stayed light on a dark page');
    await p.close();
  });

  it('an oklch() dark body reads as dark', async () => {
    const p = await open(page('body{background:oklch(0.2 0.02 260)}'), 'light');
    await settle(p, DARK_BADGE, badge(p), 'oklch dark body read as light');
    await p.close();
  });

  it('a near-transparent body (rgba(0,0,0,.03)) over the white canvas reads as light', async () => {
    const p = await open(page('body{background:rgba(0,0,0,.03)}'), 'dark');
    await settle(p, LIGHT_BADGE, badge(p), 'a 3% black body read as dark');
    await p.close();
  });

  it('a dark html with a transparent body reads as dark (html is composited first)', async () => {
    const p = await open(page('html{background:#111}'), 'light');
    await settle(p, DARK_BADGE, badge(p), 'the html background was ignored');
    await p.close();
  });

  it('no painted background: a page declaring color-scheme dark follows a dark OS, and stays light under a light OS', async () => {
    const dark = await open(page('html{color-scheme:dark}'), 'dark');
    await settle(dark, DARK_BADGE, badge(dark), 'a declared dark scheme under a dark OS read as light');
    await dark.close();
    const light = await open(page('html{color-scheme:dark}'), 'light');
    await settle(light, LIGHT_BADGE, badge(light), 'a declared dark scheme under a light OS read as dark');
    await light.close();
  });

  it('the stored look wins over the page: dark on a light page, light on a dark page', async () => {
    const a = await open(page('body{background:#fff}'), 'light', 'dark');
    await settle(a, DARK_BADGE, badge(a), 'look dark did not darken a light page');
    await settle(a, DARK_CORNER, corner(a), 'look dark did not darken the corner');
    await a.close();
    const b = await open(page('body{background:#111}'), 'dark', 'light');
    await settle(b, LIGHT_BADGE, badge(b), 'look light did not lighten a dark page');
    await b.close();
    await setLook(null);
  });

  it('an invalid stored look reads as Match page', async () => {
    const p = await open(page('body{background:#111}'), 'light', 'sepia');
    await settle(p, DARK_BADGE, badge(p), 'an unknown look was not treated as page');
    await p.close();
    await setLook(null);
  });

  it('the check of a job already in Job hunt has no fill, on a light and on a dark page', async () => {
    h.api.known.add(JOB);
    await h.context.route('https://boards.greenhouse.io/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: page(route.request().url().endsWith('dark') ? 'body{background:#101418}' : '') }));
    for (const at of ['light', 'dark']) {
      const p = await h.context.newPage();
      await p.goto(`https://boards.greenhouse.io/${at}`);
      await settle(p, 'rgba(0, 0, 0, 0)', () => bg(p, 'data-jh-plus', 'known'), at);
      await p.close();
    }
  });

  it('toggling class="dark" on html flips the badge within a second, and back', async () => {
    const p = await open(page('body{background:#fff}html.dark body{background:#111}'), 'light');
    await settle(p, LIGHT_BADGE, badge(p), 'start was not light');
    await p.evaluate(() => document.documentElement.classList.add('dark'));
    await settle(p, DARK_BADGE, badge(p), 'html class did not flip the badge');
    await settle(p, DARK_CORNER, corner(p), 'html class did not flip the corner');
    await p.evaluate(() => document.documentElement.classList.remove('dark'));
    await settle(p, LIGHT_BADGE, badge(p), 'removing the class did not flip it back');
    await p.close();
  });

  it('toggling a class on body flips the badge too', async () => {
    const p = await open(page('body{background:#fff}body.night{background:#111}'), 'light');
    await p.evaluate(() => document.body.classList.add('night'));
    await settle(p, DARK_BADGE, badge(p), 'body class did not flip the badge');
    await p.close();
  });

  it('an explicit look ignores later page changes', async () => {
    const p = await open(page('body{background:#fff}html.dark body{background:#111}'), 'light', 'light');
    await p.evaluate(() => document.documentElement.classList.add('dark'));
    await p.waitForTimeout(600);
    expect(await bg(p, 'data-jh-plus', 'badge'), 'an explicit look followed the page').toBe(LIGHT_BADGE);
    await p.close();
    await setLook(null);
  });

  it('a transition on the body background still ends on the right look', async () => {
    const p = await open(page('body{background:#fff;transition:background-color .3s}html.dark body{background:#111}'), 'light');
    await settle(p, LIGHT_BADGE, badge(p), 'start was not light');
    await p.evaluate(() => document.documentElement.classList.add('dark'));
    const t0 = Date.now();
    await settle(p, DARK_BADGE, badge(p), 'the transition left the badge light');
    expect(Date.now() - t0).toBeLessThan(1_500);
    await p.evaluate(() => document.documentElement.classList.remove('dark'));
    await settle(p, LIGHT_BADGE, badge(p), 'the transition back left the badge dark');
    await p.close();
  });

  const watching = async (p: Page): Promise<unknown> =>
    evaluateInContentWorld(p, () => (globalThis as Record<string, unknown> & { jhLookWatching?: () => boolean }).jhLookWatching?.());

  it('look observers run on a visible Match page and stop when the site is hidden', async () => {
    const p = await open(page('body{background:#fff}'), 'light');
    expect(await watching(p), 'no observer on a visible Match page').toBe(true);
    await h.worker.evaluate(async () => {
      for (const t of await chrome.tabs.query({})) if (t.id !== undefined) await chrome.tabs.sendMessage(t.id, { type: 'hidden' }).catch(() => undefined);
    });
    const t0 = Date.now();
    while ((await watching(p)) !== false && Date.now() - t0 < 2_000) await p.waitForTimeout(50);
    expect(await watching(p), 'the hide message left the look observers running').toBe(false);
    await p.close();
  });

  it('no look observer runs on a site hidden at load, and none on an explicit look', async () => {
    await h.worker.evaluate(() => chrome.storage.local.set({ hidden: ['127.0.0.1'] }));
    const hidden = await h.context.newPage();
    await hidden.goto(await h.serveFixture(page('body{background:#fff}')), { waitUntil: 'load' });
    await hidden.waitForTimeout(1_500);
    expect(await watching(hidden), 'a hidden page started look observers').toBe(false);
    await hidden.close();
    await h.worker.evaluate(() => chrome.storage.local.remove('hidden'));
    const p = await open(page('body{background:#fff}'), 'light', 'dark');
    expect(await watching(p), 'an explicit look started observers').toBe(false);
    await p.close();
    await setLook(null);
  });
});
