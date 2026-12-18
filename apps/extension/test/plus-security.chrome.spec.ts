// Invariants 1-2 of the plus signs, attacked from a hostile page in a real Chrome. Every forgery channel the page
// has - a pre-registered custom element, synthetic events, a forged click, a drop, postMessage, an href repointed
// under the pointer - must produce zero POSTs, while a control arm on an untouched plus proves the spec can see a
// real send. A catch-all route aborts and records any request that leaves loopback, so a stray send is caught even
// if it would not match the prod guard. Nothing here reaches prod (invariant 7).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { launchWithExtension, seedRules, type Harness } from './harness';

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url));
const readFixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

const CONTROL_JOB = 'https://jobs.lever.co/acme/abc4002';

async function waitForPluses(page: Page, expected: number, timeoutMs = 8_000): Promise<number> {
  const started = Date.now();
  let stable = 0;
  let last = -1;
  for (;;) {
    last = await page.evaluate(() => document.querySelectorAll('span[data-jh-plus]').length);
    if (last === expected) {
      stable += 1;
      if (stable >= 2 && Date.now() - started >= 250) return last;
    } else {
      stable = 0;
    }
    if (Date.now() - started > timeoutMs) throw new Error(`expected ${expected} plus hosts, saw ${last}`);
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

describe('plus security (real Chrome)', () => {
  let h: Harness;
  let page: Page;
  const stray: string[] = [];

  beforeAll(async () => {
    h = await launchWithExtension();
    // The worker's install-time rules fetch runs before a test can seed an address, so without this the page gets
    // `state.rules === null` and correctly renders no plus signs at all.
    await seedRules(h.worker);
    // Catch-all: any http(s) request that is not loopback is recorded and aborted. The fixture and the fake API
    // are loopback and proceed; a send to a repointed evil.example (or any other host) would land here.
    await h.context.route(
      (url: URL) => (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost',
      async (route) => {
        stray.push(route.request().url());
        await route.abort('blockedbyclient');
      },
    );
    page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('forgery.html')), { waitUntil: 'load' });
    await waitForPluses(page, 2);
  });

  afterAll(async () => {
    await h.close();
  });

  const posts = (): Harness['api']['requests'] =>
    h.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');

  it('pluses appear despite a pre-registered custom element, and every root is closed', async () => {
    // The page called customElements.define('jh-plus', ...) before the content script ran. Our hosts are plain
    // spans, so attachShadow is unaffected; both links still get a plus, and each root is closed (shadowRoot null).
    expect(await waitForPluses(page, 2)).toBe(2);
    const closed = await page.evaluate(() =>
      Array.from(document.querySelectorAll('span[data-jh-plus]')).map((host) => (host as HTMLElement).shadowRoot === null),
    );
    expect(closed).toEqual([true, true]);
  });

  it('a forged click, synthetic events, a drop and postMessage send nothing', async () => {
    const before = posts().length;
    await page.evaluate(() => {
      const host = document.querySelector('span[data-jh-plus]') as HTMLElement | null;
      if (!host) throw new Error('no plus host');
      host.click(); // untrusted (isTrusted false): the capture listener ignores it
      host.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      host.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      host.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      host.dispatchEvent(new DragEvent('drop', { bubbles: true }));
      window.postMessage({ type: 'send', url: 'https://boards.greenhouse.io/acme/jobs/4001' }, '*');
    });
    await page.waitForTimeout(150);
    expect(posts()).toHaveLength(before);
  });

  it('a real click on an href repointed under the pointer sends nothing; an untouched plus sends one', async () => {
    // The click's OWN pointerover repoints its link to a non-job URL, so the click lands while the recorded href is
    // still the job one. Invariant 2 fires: nothing sent. `__seen` staying 0 is what makes that mean invariant 2 and
    // not a missed click - the extension stops propagation on a plus host, so the page hears the click only if it
    // missed it.
    //
    // Measured: whether the click's press/release land before the frame the repoint schedules is a race, and when the
    // frame wins the batch removes the plus (its href no longer matches) so the click misses the host entirely. Each
    // attempt therefore re-points the link and retries until the branch is observed; the loop fails loudly if 8
    // attempts never do, because a silent pass would prove nothing. The control arm below proves a send is visible.
    //
    // Every attempt uses a job URL never sent before. Measured the hard way: with the href re-check mutated away, a
    // loop that reused one URL passed vacuously - the first lost attempt sent it and marked it sent, so every later
    // attempt refused on state and the arm read "nothing sent" without invariant 2 ever running.
    const EVIL = 'https://evil.example/careers/x';
    let observed = false;
    let attempts = 0;
    for (; attempts < 8 && !observed; attempts += 1) {
      const job = `https://boards.greenhouse.io/acme/jobs/40${100 + attempts}`;
      await page.evaluate((href) => {
        const w = window as unknown as { __race: string };
        w.__race = '';
        const t = document.getElementById('target');
        if (!(t instanceof HTMLAnchorElement)) throw new Error('missing #target');
        t.href = href;
      }, job);
      await waitForPluses(page, 2);
      // Park the pointer away first, so the click's move re-enters the plus and fires pointerover.
      await page.mouse.move(2, 2);
      await page.evaluate((evil) => {
        const w = window as unknown as { __race: string; __seen: number };
        w.__race = evil;
        w.__seen = 0;
      }, EVIL);
      const box = await page.locator('span[data-jh-plus]').first().boundingBox();
      if (!box) throw new Error('plus host has no box');
      const before = posts().length;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      const seen = await page.evaluate(() => (window as unknown as { __seen: number }).__seen);
      // Wait, then count: the send is async (content script -> worker -> fake API), so reading it straight after the
      // click reports 0 whether or not one happened.
      await page.waitForTimeout(250);
      const href = await page.evaluate(() => document.getElementById('target')?.getAttribute('href'));
      observed = seen === 0 && posts().length === before && href === EVIL;
    }
    expect(observed, `no same-frame click observed in ${attempts} attempts`).toBe(true);

    // Control arm: the same real click on the untouched control plus sends exactly one, proving the spec can see a
    // send. It is the LAST host: the repointed target's plus is gone by now (its href no longer matches), and in DOM
    // order the control's is last either way.
    const beforeControl = posts().length;
    await page.locator('span[data-jh-plus]').last().click();
    await page.waitForTimeout(200);
    expect(posts()).toHaveLength(beforeControl + 1);
    expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: [CONTROL_JOB] }));
  });

  it('no request left loopback during the run', () => {
    expect(stray).toEqual([]);
  });
});
