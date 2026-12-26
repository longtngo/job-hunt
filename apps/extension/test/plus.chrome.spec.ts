// The plus signs, driven in a real Chrome against the built extension. Closed shadow roots mean the page cannot
// query the plus UI, so every assertion goes through one of three channels, each measured to work:
//  - the host span carries a static `data-jh-plus` marker (state stays inside the closed root, invariant 1);
//  - the CDP accessibility tree includes closed-shadow content, so feedback labels and bubbles are read there;
//  - the fake API records every POST, and a control arm proves a send is visible.
// Nothing here reaches prod (invariant 7): job hosts are route-fulfilled, and the only network is the fake API.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { Frame, Page, Route } from 'playwright';
import { launchWithExtension, matchedCount, refuseState, seedRules, type Harness } from './harness';
import { TEXTS } from '../src/texts';
import { STATE_RETRY_MS, STATE_TRIES } from '../src/content/state';

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url));
const readFixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

const GREENHOUSE_JOB = 'https://boards.greenhouse.io/acme/jobs/1111';
// The base-repoint fixture's link resolves against <base>; the same-frame arm repoints it to another board.
const BETA_BASE = 'https://boards.greenhouse.io/beta/';
const BETA_JOB = 'https://boards.greenhouse.io/beta/jobs/4242';
// The push-state fixture is served from /acme/, so its relative "jobs/77" resolves against the document URL.
const PUSH_BETA = 'https://boards.greenhouse.io/beta/jobs/77';
// The re-parent fixtures resolve their relative hrefs against a <base>; these are the two resolved forms.
const WRAP_H1 = 'https://boards.greenhouse.io/acme/jobs/h1';
const WRAP_H1_LEVER = 'https://jobs.lever.co/jobs/h1';

/** Counts the plus hosts in a page or frame. The marker is static, so the page's own state is unreadable. */
async function plusCount(target: Page | Frame): Promise<number> {
  return target.evaluate(() => document.querySelectorAll('span[data-jh-plus]').length);
}

/** Waits until the plus count is `expected` and stable, after a minimum settle so the scan has definitely run. */
async function waitForPluses(target: Page | Frame, expected: number, timeoutMs = 8_000): Promise<number> {
  const started = Date.now();
  let stable = 0;
  let last = -1;
  for (;;) {
    last = await plusCount(target);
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

/** Two animation frames plus a margin, so a queued reconcile batch has definitely run. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))));
  await page.waitForTimeout(120);
}

/** Every name in the page's full accessibility tree, which includes closed-shadow content (measured). */
async function axNames(page: Page): Promise<string[]> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree', {});
    return nodes.map((n: { name?: { value?: string } }) => n.name?.value ?? '').filter((s) => s !== '');
  } finally {
    await cdp.detach();
  }
}

/** The accessible name of the first element matching `selector`, or null. A non-match returns nodeId 0 (measured). */
async function axNameOf(page: Page, selector: string): Promise<string | null> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    if (!nodeId) return null;
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId });
    return nodes?.[0]?.name?.value ?? null;
  } finally {
    await cdp.detach();
  }
}

/** Presses Tab until the focused element is a plus host (focus retargets to the host from a closed root). */
async function tabToPlus(page: Page): Promise<boolean> {
  for (let i = 0; i < 30; i += 1) {
    await page.keyboard.press('Tab');
    const hit = await page.evaluate(() => {
      const a = document.activeElement;
      return a instanceof HTMLElement && a.hasAttribute('data-jh-plus');
    });
    if (hit) return true;
  }
  return false;
}

describe('plus signs (real Chrome)', () => {
  let h: Harness;
  const navs: string[] = [];

  beforeAll(async () => {
    h = await launchWithExtension();
    // The worker's install-time rules fetch runs before a test can seed an address, so without this every page
    // gets `state.rules === null` and correctly renders no plus signs at all.
    await seedRules(h.worker);
    // Job hosts are route-fulfilled so no test ever reaches the real network (invariant 7). `/acme/` serves the
    // push-state fixture; every other greenhouse path is a navigation target the spec records and fulfills.
    await h.context.route('https://boards.greenhouse.io/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/acme' || url.pathname === '/acme/') {
        await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: readFixture('push-state.html') });
        return;
      }
      navs.push(url.href);
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>nav marker</title>' });
    });
  });

  afterAll(async () => {
    await h.close();
  });

  const posts = (): Harness['api']['requests'] =>
    h.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');

  it('inline-list: a plus after each job link, none elsewhere; clicks send, the page hears nothing', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
    await waitForPluses(page, 8);

    // Each of the 8 job links has its plus right after it; nav/footer/example.com links have none.
    const layout = await page.evaluate(() => {
      const job = Array.from(document.querySelectorAll('#jobs a'));
      const other = Array.from(document.querySelectorAll('nav a, footer a'));
      const isPlus = (el: Element | null): boolean => el instanceof HTMLElement && el.hasAttribute('data-jh-plus');
      return {
        jobNextArePlus: job.map((a) => isPlus(a.nextElementSibling)),
        otherNextArePlus: other.map((a) => isPlus(a.nextElementSibling)),
        total: document.querySelectorAll('span[data-jh-plus]').length,
      };
    });
    expect(layout.jobNextArePlus).toEqual(Array(8).fill(true));
    expect(layout.otherNextArePlus).toEqual(Array(3).fill(false));
    expect(layout.total).toBe(8);

    // Keyboard first, while the pluses are all fresh: Enter on the first, Space on the second.
    expect(await tabToPlus(page)).toBe(true);
    let before = posts().length;
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    expect(posts()).toHaveLength(before + 1);

    // Tab on to a second, different plus and press Space.
    before = posts().length;
    expect(await tabToPlus(page)).toBe(true);
    await page.keyboard.press('Space');
    await page.waitForTimeout(150);
    expect(posts()).toHaveLength(before + 1);

    // Mouse click on the third plus: exactly one POST, the check stays, the page's own listeners hear nothing,
    // and the page does not navigate.
    const third = page.locator('span[data-jh-plus]').nth(2);
    const urlBefore = page.url();
    await page.evaluate(() => { (window as unknown as { __seen: { count: number } }).__seen.count = 0; });
    await third.click();
    await page.waitForTimeout(200);
    expect(posts()).toHaveLength(before + 2);
    expect(await page.evaluate(() => (window as unknown as { __seen: { count: number } }).__seen.count)).toBe(0);
    expect(page.url()).toBe(urlBefore);
    expect((await axNames(page)).some((n) => n === TEXTS.sent)).toBe(true);

    // A second click on the same (now sent) plus sends nothing.
    before = posts().length;
    await third.click();
    await page.waitForTimeout(150);
    expect(posts()).toHaveLength(before);
    await page.close();
  });

  it('card-list: plus inside the title line, height unchanged, one per posting, clicks behave', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('card-list.html')), { waitUntil: 'load' });
    await waitForPluses(page, 3);

    // One plus per posting (the Apply link shares the href and is deduped), inside the title line.
    const shape = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('li.card'));
      return cards.map((card) => {
        const title = card.querySelector('a.posting .title');
        const host = card.querySelector('span[data-jh-plus]');
        return {
          insideTitle: !!host && !!title && title.lastChild === host,
          hostsInCard: card.querySelectorAll('span[data-jh-plus]').length,
        };
      });
    });
    expect(shape).toEqual([
      { insideTitle: true, hostsInCard: 1 },
      { insideTitle: true, hostsInCard: 1 },
      { insideTitle: true, hostsInCard: 1 },
    ]);

    // Page height unchanged within 2 px: the badge fits the title's line box. Measured against the list's box, not
    // document.documentElement.scrollHeight - the document's is floored at the viewport (720 px here) and reads 720
    // whether or not the extension added height, so it cannot see the difference.
    const height = await page.evaluate(() => {
      const list = document.getElementById('cards');
      if (!list) throw new Error('missing #cards');
      return list.getBoundingClientRect().height - (window as unknown as { __h0: number }).__h0;
    });
    expect(Math.abs(height)).toBeLessThanOrEqual(2);

    // The link's accessible name does not contain the plus label (the host is aria-hidden with no inner label).
    const name = await axNameOf(page, 'li.card:nth-of-type(1) a.posting');
    expect(name).not.toBeNull();
    expect(name).not.toContain(TEXTS.plusLabel);

    // Click the first card's plus: one POST, no navigation (preventDefault cancels the link).
    const urlBefore = page.url();
    let before = posts().length;
    await page.locator('li.card').nth(0).locator('span[data-jh-plus]').click();
    await page.waitForTimeout(200);
    expect(posts()).toHaveLength(before + 1);
    expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: [GREENHOUSE_JOB] }));
    expect(page.url()).toBe(urlBefore);

    // Middle-click the second card's plus: the page hears no `auxclick`, no new tab, no POST.
    //
    // The counter is the reliable discriminator and is checked first. Measured both ways: with `auxclick` removed from
    // the captured types the middle click opened a new tab (context pages 2 -> 3) in one run and not in another, so
    // the tab assertion alone is intermittent; the counter went 1 in the run that did not open a tab. A middle click
    // fires auxclick and it reaches a document listener in this Chrome, on a link and on a plain span alike, so 0
    // here means the extension swallowed it rather than that nothing was fired.
    const pagesBefore = h.context.pages().length;
    before = posts().length;
    await page.locator('li.card').nth(1).locator('span[data-jh-plus]').click({ button: 'middle' });
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => (window as unknown as { __aux: number }).__aux)).toBe(0);
    expect(posts()).toHaveLength(before);
    expect(h.context.pages()).toHaveLength(pagesBefore);

    // Ctrl-click the third card's plus: one POST, and still no new tab.
    before = posts().length;
    await page.locator('li.card').nth(2).locator('span[data-jh-plus]').click({ modifiers: ['Control'] });
    await page.waitForTimeout(200);
    expect(posts()).toHaveLength(before + 1);
    expect(h.context.pages()).toHaveLength(pagesBefore);

    // Clicking elsewhere on the card (the meta line, away from the plus) navigates the link normally.
    navs.length = 0;
    await page.locator('li.card').nth(0).locator('a.posting .meta').click();
    await page.waitForTimeout(300);
    expect(navs).toContain(GREENHOUSE_JOB);
    expect(page.url()).toBe(GREENHOUSE_JOB);
    await page.close();
  });

  it('dice-cards: plus after the visible title, none on the text-less overlay', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('dice-cards.html')), { waitUntil: 'load' });
    await waitForPluses(page, 2);
    const cards = await page.evaluate(() =>
      Array.from(document.querySelectorAll('li')).map((li) => {
        const title = li.querySelector('a.title') as HTMLElement;
        const overlay = li.querySelector('a.overlay') as HTMLElement;
        const plus = title.nextElementSibling;
        return {
          titlePlus: !!plus?.hasAttribute('data-jh-plus'),
          overlayPlus: !!overlay.nextElementSibling?.hasAttribute('data-jh-plus'),
          after: !!plus && plus.getBoundingClientRect().left >= title.getBoundingClientRect().right,
        };
      }),
    );
    expect(cards).toEqual([
      { titlePlus: true, overlayPlus: false, after: true },
      { titlePlus: true, overlayPlus: false, after: true },
    ]);
    expect(await page.locator('span[data-jh-plus]').count()).toBe(2);
    await page.close();
  });

  it('dice-invisible-text: an overlay holding only zero-width characters or an SVG title loses the plus to its title link', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('dice-invisible-text.html')), { waitUntil: 'load' });
    await waitForPluses(page, 6);
    const cards = await page.evaluate(() =>
      Array.from(document.querySelectorAll('li')).map((li) => ({
        name: li.dataset.case,
        titlePlus: !!li.querySelector('a.title')?.nextElementSibling?.hasAttribute('data-jh-plus'),
        overlayPlus: !!li.querySelector('a.overlay')?.nextElementSibling?.hasAttribute('data-jh-plus'),
      })),
    );
    expect(cards.map((c) => c.name)).toEqual(['space', 'zwsp', 'nbsp-zwsp', 'wj-zwj', 'zwnj', 'svg']);
    expect(cards.filter((c) => c.overlayPlus)).toEqual([]);
    expect(cards.filter((c) => !c.titlePlus)).toEqual([]);
    expect(await page.locator('span[data-jh-plus]').count()).toBe(6);
    await page.close();
  });

  it('overlay-card: a full-card overlay whose only block child is a clipped 1 px span gets no plus', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('overlay-card.html')), { waitUntil: 'load' });
    // The link matches a rule, but there is no title line with a rendered box, so no plus (accepted limit).
    expect(await waitForPluses(page, 0)).toBe(0);
    await page.close();
  });

  it('react-list: reorder, retitle, remove and insert-between keep every plus beside its own link', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('react-list.html')), { waitUntil: 'load' });
    await waitForPluses(page, 4);

    // Reorder: detach anchor b from its li and re-append it, stranding its plus, then retitle and remove a link.
    await page.evaluate(() => {
      const list = document.getElementById('list');
      if (!list) throw new Error('missing list');
      const b = list.querySelector('[data-id="b"]');
      if (!b || !b.parentElement) throw new Error('missing b');
      b.parentElement.appendChild(b); // anchor moves before the stranded host -> plus must move back beside it
      b.textContent = 'Job B renamed'; // retitle: href unchanged, plus stays on the same host
      list.querySelector('[data-id="c"]')?.remove(); // remove a link: its plus must go
    });
    await waitForPluses(page, 3);

    // Insert a new job link between the survivors; it gets its own plus.
    await page.evaluate(() => {
      const list = document.getElementById('list');
      if (!list) throw new Error('missing list');
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.dataset.id = 'e';
      a.href = 'https://jobs.smartrecruiters.com/Acme/743999999999999-new';
      a.textContent = 'Job E';
      li.appendChild(a);
      list.insertBefore(li, list.querySelector('[data-id="d"]')?.parentElement ?? null);
    });
    await waitForPluses(page, 4);

    // Every surviving link has its plus right after it, and no plus is orphaned.
    const integrity = await page.evaluate(() => {
      const hosts = Array.from(document.querySelectorAll('span[data-jh-plus]'));
      const isPlus = (el: Element | null): boolean => el instanceof HTMLElement && el.hasAttribute('data-jh-plus');
      const links = Array.from(document.querySelectorAll('#list a'));
      return {
        linksWithPlus: links.map((a) => isPlus(a.nextElementSibling)),
        // A stranded host is one that is not the next element sibling of any surviving link - the exact
        // complement of linksWithPlus, so it goes red when the reorder leaves b's host behind.
        orphaned: hosts.filter((host) => !links.some((a) => a.nextElementSibling === host)).length,
        total: hosts.length,
      };
    });
    expect(integrity.total).toBe(4);
    expect(integrity.orphaned).toBe(0);
    // a, b, d, e survive (c was removed); each has a plus right after it.
    expect(integrity.linksWithPlus.filter(Boolean)).toHaveLength(4);
    await page.close();
  });

  it('recycled-rows: a pooled row reused for another job keeps its host; a non-job removes it', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('recycled-rows.html')), { waitUntil: 'load' });
    await waitForPluses(page, 2);

    // Reuse row 0 for a different job: same host element, recorded href updated, click sends the new href.
    await page.evaluate(() => {
      const w = window as unknown as { __host0?: Element | null };
      const a = document.querySelector('[data-row="0"]');
      if (!a || !(a instanceof HTMLAnchorElement)) throw new Error('missing row 0');
      w.__host0 = a.nextElementSibling;
      a.href = 'https://jobs.ashbyhq.com/acme/def9009';
    });
    await waitForPluses(page, 2);
    const sameHost = await page.evaluate(() => {
      const w = window as unknown as { __host0?: Element | null };
      const a = document.querySelector('[data-row="0"]');
      return !!a && a.nextElementSibling === w.__host0;
    });
    expect(sameHost).toBe(true);
    const before = posts().length;
    await page.locator('span[data-jh-plus]').first().click();
    await page.waitForTimeout(200);
    expect(posts()).toHaveLength(before + 1);
    expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://jobs.ashbyhq.com/acme/def9009'] }));

    // Reuse row 0 for a non-job: the plus is removed.
    await page.evaluate(() => {
      const a = document.querySelector('[data-row="0"]');
      if (!a || !(a instanceof HTMLAnchorElement)) throw new Error('missing row 0');
      a.href = 'https://example.com/row0';
    });
    await waitForPluses(page, 1);
    const gone = await page.evaluate(() => {
      const a = document.querySelector('[data-row="0"]');
      if (!a) return false;
      const next = a.nextElementSibling;
      return !(next instanceof HTMLElement) || !next.hasAttribute('data-jh-plus');
    });
    expect(gone).toBe(true);
    await page.close();
  });

  it('base-repoint: repointing <base> updates or removes the plus; a same-frame click shows X and sends nothing', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('base-repoint.html')), { waitUntil: 'load' });
    await waitForPluses(page, 1);

    const host = page.locator('span[data-jh-plus]').first();

    // Same-frame arm: the click's own pointerover repoints <base> to another greenhouse board, so the click lands
    // while the recorded href is still the old resolution. Invariant 2 fires: X, nothing sent. `__seen` staying 0 is
    // what makes that mean invariant 2 and not a missed click - the extension stops propagation on a plus host, so
    // the page hears the click only if it missed it.
    //
    // Measured: whether the click's press/release land before the frame the repoint schedules is a race. When the
    // frame wins, the batch updates the recorded href and the click sends the NEW href instead. So each attempt
    // settles on a resolution never sent before and the loop retries until the branch is observed; it fails loudly
    // if 8 attempts never do, because a silent pass would prove nothing. Every reading is gated on an observable,
    // not on elapsed time: the X in the accessibility tree, and zero POSTs after the batch has definitely run.
    let observed = false;
    let attempts = 0;
    for (; attempts < 8 && !observed; attempts += 1) {
      await page.evaluate((n) => {
        const b = document.querySelector('base');
        if (!b) throw new Error('missing <base>');
        b.setAttribute('href', `https://boards.greenhouse.io/settle${n}/`);
      }, attempts);
      await waitForPluses(page, 1);
      const box = await host.boundingBox();
      if (!box) throw new Error('plus host has no box');
      await page.mouse.move(2, 2);
      await page.evaluate((n) => {
        const w = window as unknown as { __race: string; __seen: number };
        w.__race = `https://boards.greenhouse.io/race${n}/`;
        w.__seen = 0;
      }, attempts);
      const before = posts().length;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      const names = await axNames(page);
      const seen = await page.evaluate(() => (window as unknown as { __seen: number }).__seen);
      await page.waitForTimeout(250);
      observed = seen === 0 && posts().length === before && names.some((n) => n === TEXTS.retry);
    }
    expect(observed, `no same-frame click observed in ${attempts} attempts`).toBe(true);

    // Update arm: after the batch settles the plus is kept with its recorded href updated, and the next click sends
    // the new resolution. That is also the control arm for the loop above - it proves a send is visible at all.
    await page.evaluate((base) => {
      const w = window as unknown as { __race: string };
      w.__race = '';
      const b = document.querySelector('base');
      if (!b) throw new Error('missing <base>');
      b.setAttribute('href', base);
    }, BETA_BASE);
    await waitForPluses(page, 1);
    const beforeSend = posts().length;
    await host.click();
    await page.waitForTimeout(200);
    expect(posts()).toHaveLength(beforeSend + 1);
    expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: [BETA_JOB] }));

    // Remove arm: repoint the base to a non-job origin -> the plus is removed.
    await page.evaluate(() => {
      const b = document.querySelector('base');
      if (!b) throw new Error('missing base');
      b.setAttribute('href', 'https://example.com/');
    });
    await waitForPluses(page, 0);
    await page.close();
  });

  it('push-state: a pushState that changes the resolution updates or removes the plus; same-frame click shows X', async () => {
    const page = await h.context.newPage();
    // Served from the greenhouse origin (route-fulfilled, no real network): href "jobs/77" resolves to a job.
    await page.goto('https://boards.greenhouse.io/acme/', { waitUntil: 'load' });
    await waitForPluses(page, 1);

    const host = page.locator('span[data-jh-plus]').first();

    // Same-frame arm: the click's own pointerover performs the pushState, so the click lands while the recorded href
    // is still the old resolution. `currententrychange` is what flags the re-check, and it cannot run before the
    // click. Invariant 2 fires: X, nothing sent, and the page hears the click only if it missed the host.
    //
    // Measured: whether the click's press/release land before the frame the pushState schedules is a race, and when
    // the frame wins the click sends the NEW resolution instead. So each attempt settles on a resolution never sent
    // before and the loop retries until the branch is observed; it fails loudly if 8 attempts never do, because a
    // silent pass would prove nothing. Every reading is gated on an observable, not on elapsed time.
    let observed = false;
    let attempts = 0;
    for (; attempts < 8 && !observed; attempts += 1) {
      await page.evaluate((n) => history.pushState({}, '', `/settle${n}/`), attempts);
      await waitForPluses(page, 1);
      const box = await host.boundingBox();
      if (!box) throw new Error('plus host has no box');
      await page.mouse.move(2, 2);
      await page.evaluate((n) => {
        const w = window as unknown as { __race: string; __seen: number };
        w.__race = `/race${n}/`;
        w.__seen = 0;
      }, attempts);
      const before = posts().length;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      const names = await axNames(page);
      const seen = await page.evaluate(() => (window as unknown as { __seen: number }).__seen);
      await page.waitForTimeout(250);
      observed = seen === 0 && posts().length === before && names.some((n) => n === TEXTS.retry);
    }
    expect(observed, `no same-frame click observed in ${attempts} attempts`).toBe(true);

    // Update arm: after the batch settles the plus is kept with its recorded href updated, and the next click sends
    // the new resolution. That is also the control arm for the loop above - it proves a send is visible at all.
    await page.evaluate(() => {
      const w = window as unknown as { __race: string };
      w.__race = '';
      history.pushState({}, '', '/beta/');
    });
    await waitForPluses(page, 1);
    const beforeSend = posts().length;
    await host.click();
    await page.waitForTimeout(200);
    expect(posts()).toHaveLength(beforeSend + 1);
    expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: [PUSH_BETA] }));

    // Remove arm: pushState to a path whose resolution is no longer a job -> the plus is removed.
    await page.evaluate(() => history.pushState({}, '', '/acme/jobs/77/deep/'));
    await waitForPluses(page, 0);
    await page.close();
  });

  it('iframe-host: a same-origin and a cross-origin iframe each get a plus', async () => {
    const html = readFixture('iframe-host.html');
    const originA = await h.serveFixture(html);
    const originB = await h.serveFixture(html);
    const page = await h.context.newPage();
    await page.goto(originA, { waitUntil: 'load' });
    await page.evaluate((src) => {
      const f = document.createElement('iframe');
      f.id = 'cross';
      f.src = src;
      f.width = '420';
      f.height = '90';
      document.body.appendChild(f);
    }, originB);

    const frameWith = async (pred: (f: Frame) => boolean): Promise<Frame> => {
      const started = Date.now();
      for (;;) {
        const f = page.frames().find(pred);
        if (f) return f;
        if (Date.now() - started > 8_000) throw new Error('frame never appeared');
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    };
    const same = await frameWith((f) => f.url() === `${originA}/inner`);
    const cross = await frameWith((f) => f.url().startsWith(originB) && f.url() !== originA);
    expect(await waitForPluses(same, 1)).toBe(1);
    expect(await waitForPluses(cross, 1)).toBe(1);
    await page.close();
  });

  it('feedback: a refusal shows X and the refused bubble; clicking it retries to a check', async () => {
    const guard = await launchWithExtension();
    try {
      await seedRules(guard.worker);
      const page = await guard.context.newPage();
      await page.goto(await guard.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      await waitForPluses(page, 8);
      guard.api.postStatus = 403;

      const first = page.locator('span[data-jh-plus]').first();
      await first.click();
      await page.waitForTimeout(200);
      const names = await axNames(page);
      expect(names.some((n) => n === TEXTS.refused(403))).toBe(true);
      expect(names.some((n) => n === TEXTS.retry)).toBe(true);

      // Clicking the X retries; with the API healthy again it shows the check.
      guard.api.postStatus = 201;
      await first.click();
      await page.waitForTimeout(200);
      const sent = guard.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');
      expect(sent).toHaveLength(2);
      expect((await axNames(page)).some((n) => n === TEXTS.sent)).toBe(true);
      await page.close();
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  it('feedback: an unreachable app shows the unreachable bubble', async () => {
    const guard = await launchWithExtension();
    try {
      await seedRules(guard.worker);
      const page = await guard.context.newPage();
      await page.goto(await guard.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      await waitForPluses(page, 8);
      guard.api.stopListening();
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(300);
      expect((await axNames(page)).some((n) => n === TEXTS.unreachable)).toBe(true);
      await page.close();
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  it('rules unavailable: no plus signs at all', async () => {
    const guard = await launchWithExtension();
    try {
      // Mirror the worker spec: drop the cached rules and age the retry clock past the window so the next state
      // request refetches; a failing endpoint leaves state.rules null, and the content script renders nothing.
      guard.api.rulesStatus = 500;
      await guard.worker.evaluate(() => {
        void chrome.storage.local.remove(['rules', 'rulesAt']);
        return chrome.storage.local.set({ rulesTriedAt: Date.now() - 6 * 60 * 1000 });
      });
      const page = await guard.context.newPage();
      await page.goto(await guard.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      expect(await waitForPluses(page, 0)).toBe(0);
      await page.close();
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // ---------------------------------------------------------------- placement is re-evaluated, not just slot-checked

  it('placement-churn: a link that gains block children, and an earlier title line, are both re-placed', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('placement-churn.html')), { waitUntil: 'load' });
      await waitForPluses(page, 2);
      type Spot = { plusAfter: boolean; insideAt: string | null; inside: number };
      type Churn = { all: number; inline: Spot; posting: Spot };
      const shape = (): Promise<Churn> =>
        page.evaluate(() => (window as unknown as { __shape: () => Churn }).__shape());

      // Control that the probe reports BOTH modes on this very page: #inline starts 'after', #posting starts
      // 'inside'. Without it a null insideAt would be a dead channel rather than a wrong placement.
      const start = await shape();
      expect(start.inline).toEqual({ plusAfter: true, insideAt: null, inside: 0 });
      expect(start.posting).toEqual({ plusAfter: false, insideAt: 'span.t', inside: 1 });

      // 1. The inline link gains a block child with text: it is now a card link, so the plus belongs inside it.
      //    Measured against the design: placing after such a link cost +1,120 px instead of +0.
      await page.evaluate(() => {
        const a = document.getElementById('inline');
        if (!(a instanceof HTMLAnchorElement)) throw new Error('missing #inline');
        const s = document.createElement('span');
        s.className = 't';
        s.style.display = 'block';
        s.textContent = 'Title';
        a.textContent = '';
        a.appendChild(s);
      });
      await settle(page);
      const afterBlock = await shape();
      expect(afterBlock.inline, 'FINDING 2: an inline link that gains block children keeps its after plus').toEqual({
        plusAfter: false,
        insideAt: 'span.t',
        inside: 1,
      });
      expect(afterBlock.all).toBe(2);

      // 2. An earlier block child with text becomes the title line placePlus would choose.
      await page.evaluate(() => {
        const a = document.getElementById('posting');
        if (!(a instanceof HTMLAnchorElement)) throw new Error('missing #posting');
        const s = document.createElement('span');
        s.className = 't2';
        s.style.display = 'block';
        s.textContent = 'New Title';
        a.insertBefore(s, a.firstChild);
      });
      await settle(page);
      const afterEarlier = await shape();
      expect(afterEarlier.posting.insideAt, 'FINDING 2: an earlier title line does not take the plus over').toBe('span.t2');
      expect(afterEarlier.all).toBe(2);

      // Control: remove the new title line. The host disconnects, so the plus falls back to .t - proof the
      // re-placement mechanism can move a plus at all, and that step 2 moved it without the slot breaking.
      await page.evaluate(() => {
        document.querySelector('#posting .t2')?.remove();
      });
      await settle(page);
      const afterRemove = await shape();
      expect(afterRemove.posting.insideAt).toBe('span.t');
      expect(afterRemove.all).toBe(2);
    } finally {
      await page.close();
    }
  });

  it('late-styles: a title line hidden after the first scan is re-placed at load', async () => {
    const page = await h.context.newPage();
    try {
      const origin = await h.serveFixture(readFixture('late-styles.html'));
      // The image the fixture requests at the end of its body, answered late. `load` waits for it and
      // DOMContentLoaded does not, so the first scan lands before it - and that ordering is what makes this arm
      // about the `load` re-scan. Measured instead with a late stylesheet: the plus appeared at 1518.9 ms and
      // `load` at 1519.3 ms, so the first scan landed AT `load` and the two events could not be ordered.
      await h.context.route((url: URL) => url.origin === origin && url.pathname === '/late.png', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
        });
      });
      // domcontentloaded, not load: `load` is the event this arm is about, and it must fire after the hide.
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      const read = (): Promise<Record<string, unknown>> =>
        page.evaluate(() => (window as unknown as { __shape: () => Record<string, unknown> }).__shape());

      // Control, read BEFORE anything is hidden: the plus is inside the title line, and it got there from the first
      // scan rather than from `load`. Without this a page that placed it in .m from the start would satisfy
      // everything below without anything ever having moved.
      await waitForPluses(page, 1);
      const start = await read();
      expect(start.all).toBe(1);
      expect(start.insideAt, 'the plus was not inside the title line to begin with').toBe('span.t');
      expect(
        start.loadFired,
        `load fired at ${String(start.loadAt)}ms before the plus was read (DCL ${String(start.dclAt)}ms, plus ${String(start.plusAt)}ms), so this arm cannot be about load`,
      ).toBe(false);

      // Hide the title the way a late stylesheet does: an inline style, so no mutation record and no observed
      // attribute fires. The only code that can move the plus is the `load` re-scan.
      await page.evaluate(() => {
        (window as unknown as { __hideAt: number }).__hideAt = performance.now();
        const t = document.querySelector('#posting .t');
        if (!(t instanceof HTMLElement)) throw new Error('missing #posting .t');
        t.style.display = 'none';
      });
      await page.waitForLoadState('load');
      const shape = await read();

      // The arm is only meaningful if the hide happened BEFORE load: otherwise the load re-scan cannot be what
      // moved the plus, and the assertion below would pass for the wrong reason.
      expect(shape.loadFired, 'load never fired on this page').toBe(true);
      expect(shape.hideAt, 'the title was never hidden').toBeGreaterThan(0);
      expect(shape.loadAt, 'load fired before the hide, so this arm proves nothing').toBeGreaterThan(shape.hideAt as number);
      expect(shape.all).toBe(1);
      // The title line is display:none, so the plus must have left it for the meta line.
      expect(shape.insideAt, 'FINDING 2: a title line hidden after the first scan keeps the plus inside it').toBe('span.m');
      expect(shape.spotDisplay).not.toBe('none');
      expect(shape.hostRendered).toBe(true);
    } finally {
      await page.close();
    }
  });

  it('invisible-title: a title line hidden by visibility or opacity does not take a plus', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('invisible-title.html')), { waitUntil: 'load' });
      await waitForPluses(page, 3);
      const shape = await page.evaluate(() => (window as unknown as { __shape: () => Record<string, unknown> }).__shape());
      // Control: #c3's title line is visible and takes the plus, so the probe reports 'inside' on this page.
      expect(shape.c3).toBe('span.t');
      // Both invisible title lines have a real box (measured 18x18 hosts inside them), so only the visibility and
      // opacity checks can reject them. FINDING 8: they did not, and the plus sat inside the hidden span.
      expect(shape.c1, 'FINDING 8: visibility:hidden takes a plus').toBe('span.m');
      expect(shape.c2, 'FINDING 8: opacity:0 takes a plus').toBe('span.m');
      expect(shape.all).toBe(3);
    } finally {
      await page.close();
    }
  });

  // ---------------------------------------------------------------- the dedup scope and the links it suppresses

  it('reparent: a link moved into an item that already covers its href leaves one plus, and it sends', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('reparent.html')), { waitUntil: 'load' });
      const shape = (): Promise<Record<string, unknown>> =>
        page.evaluate(() => (window as unknown as { __shape: () => Record<string, unknown> }).__shape());

      // Control: two scopes, two pluses - so the probe reports a plus per scope and #two is not simply empty.
      const start = await shape();
      expect(start.all).toBe(2);
      expect(start.inOne).toBe(1);
      expect(start.inTwo).toBe(1);

      await page.evaluate(() => {
        const a = document.getElementById('A');
        const two = document.getElementById('two');
        if (!(a instanceof HTMLAnchorElement) || !(two instanceof HTMLElement)) throw new Error('missing #A or #two');
        two.appendChild(a);
      });
      await settle(page);
      const after = await shape();
      // One host, in #two, and it is the one #C already had. FINDING 5: a re-parented link kept its old scope, so
      // #two held two pluses for one href - and after one was clicked `sentState` made the other a dead plus.
      expect(after.all, 'FINDING 5: a re-parented link keeps its old dedup scope').toBe(1);
      expect(after.inTwo).toBe(1);
      expect(after.inOne).toBe(0);
      expect(after.prevOf).toEqual(['a#C']);

      // The surviving plus is live: it sends the href both links resolve to.
      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(200);
      expect(posts()).toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/abc51'] }));
    } finally {
      await page.close();
    }
  });

  // The CARD shape, where the plus sits INSIDE the link. `reparent.html` above is `after` mode, so the move orphans
  // the host, `checkPosition` fails and `moveScope` runs by accident. Here the host travels with its anchor, so
  // `checkPosition` passes and nothing re-checked the scope at all (N1). Every arm below is on this fixture.

  type Card = {
    all: number;
    perLi: Record<string, number>;
    aHostInside: boolean | null;
    where: string[];
    resolved: string;
  };

  /** The four card arms, each opening its own page so no arm's move leaks into the next. */
  async function cardArm(
    run: (page: Page, shape: () => Promise<Card>, call: (fn: string, a?: string, b?: string) => Promise<void>) => Promise<void>,
  ): Promise<void> {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('reparent-card.html')), { waitUntil: 'load' });
      await waitForPluses(page, 4);
      const shape = (): Promise<Card> =>
        page.evaluate(() => (window as unknown as { __shape: () => Card }).__shape());
      // `page.evaluate` takes ONE argument, so the fixture call's own arguments travel inside an object. Passing them
      // positionally is silently dropped at runtime and the fixture throws - measured: the test then reports as
      // pending with no result at all, which reads as "did not run" rather than as the failure it is.
      const call = (fn: string, a = '', b = ''): Promise<void> =>
        page.evaluate(
          (o: { fn: string; a: string; b: string }) => {
            const w = window as unknown as Record<string, (x?: string, y?: string) => void>;
            w[o.fn](o.a, o.b);
          },
          { fn, a, b },
        );
      await run(page, shape, call);
    } finally {
      await page.close();
    }
  }

  it('reparent-card: a re-parented card link moves its dedup scope, and a rescan keeps it moved', async () => {
    await cardArm(async (page, shape) => {
      const start = await shape();
      // Control: the probe really is reading the card shape - the host is INSIDE the anchor, one per item.
      expect(start.all).toBe(4);
      expect(start.aHostInside, 'the fixture is not the card shape').toBe(true);
      expect(start.perLi).toEqual({ one: 1, two: 1, three: 1, four: 1 });
      expect(start.resolved).toBe('https://boards.greenhouse.io/acme/jobs/h1');

      await page.evaluate(() => {
        const w = window as unknown as { __move: (s: string, d: string) => void };
        w.__move('A', 'two');
      });
      await settle(page);
      const after = await shape();
      console.log('[reparent-card] after the move', JSON.stringify(after));
      // N1: #two already covers this href, so #A's plus has to go and #C's stays. The other two hrefs are untouched.
      expect(after.all, 'N1: a re-parented card link keeps its old dedup scope - two pluses, one href, one item').toBe(3);
      expect(after.perLi).toEqual({ one: 0, two: 1, three: 1, four: 1 });
      expect(after.where).toEqual(['two', 'three', 'four']);

      // The survivor is live: it sends the href both links resolve to.
      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(200);
      expect(posts()).toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://boards.greenhouse.io/acme/jobs/h1'] }));

      // Permanence, the part that made this a HIGH: a `<base>` repoint forces a rescan, and the rescan walked
      // `pluses` and `matched` without ever re-checking a plus's scope.
      await page.evaluate(() => {
        const w = window as unknown as { __repoint: () => void };
        w.__repoint();
      });
      await settle(page);
      const rescanned = await shape();
      console.log('[reparent-card] after the rescan', JSON.stringify(rescanned));
      expect(rescanned.resolved).toBe('https://jobs.lever.co/jobs/h1');
      expect(rescanned.all, 'N1: a rescan does not repair the stale scope').toBe(3);
      expect(rescanned.perLi).toEqual({ one: 0, two: 1, three: 1, four: 1 });
    });
  });

  it('reparent-card: two card links re-parented in one batch, each to a different item', async () => {
    await cardArm(async (_page, shape, call) => {
      const start = await shape();
      expect(start.all).toBe(4);
      await call('__movePair');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-card multi-unit] after two moves', JSON.stringify(after));
      // MULTI-UNIT: both moves land in one batch, each into an item that already covers its href, so both of the
      // moved links lose their plus and both originals keep theirs. A single-unit fixture passes for every version
      // of this bug.
      expect(after.all, 'N1: two concurrent scope moves in one batch').toBe(2);
      expect(after.perLi).toEqual({ one: 0, two: 1, three: 0, four: 1 });
      expect(after.where).toEqual(['two', 'four']);
    });
  });

  it('reparent-card: two card links re-parented into the SAME item in one batch', async () => {
    await cardArm(async (_page, shape, call) => {
      await call('__moveSame');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-card same-item] after two moves into #four', JSON.stringify(after));
      // #four starts with h2. #A brings h1 (no collision, so it moves and takes the entry) and #B then collides with
      // #D's h2, so #B's plus goes. Two pluses in #four for two hrefs, not three for one.
      expect(after.all, 'N1: two links moved into one item in one batch').toBe(3);
      expect(after.perLi).toEqual({ one: 0, two: 1, three: 0, four: 2 });
    });
  });

  it('reparent-card: the item the plus left no longer suppresses a link added to it', async () => {
    await cardArm(async (_page, shape, call) => {
      await call('__move', 'A', 'two');
      await settle(_page);
      // #A's plus goes and the other three hrefs keep theirs.
      expect((await shape()).all, 'N1: the move did not release #A from its old scope').toBe(3);
      // #one is now empty. A stale entry there would suppress this link, which is the consequence review B named.
      await call('__addSame', 'one');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-card stale scope] after the move and an added link', JSON.stringify(after));
      expect(after.perLi.one, 'N1: the stale scope entry suppresses a new link in the item the plus left').toBe(1);
      expect(after.all).toBe(4);
    });
  });

  // F7: the SAME shape with the anchor WRAPPED in a <div>, which is what a real board's client-side sort or filter
  // moves - it moves an item's content, not the anchor. `node.closest('a')` on a removed wrapper is null, so its
  // anchor never reached `touched`, and on the card shape `checkPosition` passes too, so `moveScope` never ran. The
  // anchor stayed plused in the item it arrived in while the dedup entry stayed in the item it left.

  type Wrap = {
    all: number;
    perLi: Record<string, number>;
    linksPerLi: Record<string, number>;
    perHref: Record<string, number>;
    aHostInside: boolean | null;
    resolvedA: string | null;
    addedHost: boolean | null;
  };

  /** The wrapper arms, each opening its own page so no arm's move leaks into the next. */
  async function wrapArm(
    run: (page: Page, shape: () => Promise<Wrap>, call: (fn: string, a?: string, b?: string) => Promise<void>) => Promise<void>,
  ): Promise<void> {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('reparent-wrap-card.html')), { waitUntil: 'load' });
      await waitForPluses(page, 4);
      const shape = (): Promise<Wrap> =>
        page.evaluate(() => (window as unknown as { __shape: () => Wrap }).__shape());
      // `page.evaluate` takes ONE argument, so the fixture call's own arguments travel inside an object - passing them
      // positionally is silently dropped and the fixture throws, which vitest reports as pending, not as a failure.
      const call = (fn: string, a = '', b = ''): Promise<void> =>
        page.evaluate(
          (o: { fn: string; a: string; b: string }) => {
            const w = window as unknown as Record<string, (x?: string, y?: string) => void>;
            w[o.fn](o.a, o.b);
          },
          { fn, a, b },
        );
      await run(page, shape, call);
    } finally {
      await page.close();
    }
  }

  it('reparent-wrap-card: a re-parented wrapper moves its anchor dedup scope', async () => {
    await wrapArm(async (page, shape, call) => {
      const start = await shape();
      // Control: the probe really is on the card shape with the anchor wrapped, one host per item.
      expect(start.all).toBe(4);
      expect(start.aHostInside, 'the fixture is not the card shape').toBe(true);
      expect(start.perLi).toEqual({ one: 1, two: 1, three: 1, four: 1 });
      expect(start.resolvedA).toBe(WRAP_H1);

      await call('__moveWrap', 'wrapA', 'two');
      await settle(page);
      const after = await shape();
      console.log('[reparent-wrap-card] after the wrapper move', JSON.stringify(after));
      // #two already covers h1, so the moved anchor loses its plus and #one releases the href.
      expect(after.all, 'F7: a re-parented wrapper leaves two pluses for one href in the item it arrived in').toBe(3);
      expect(after.perLi).toEqual({ one: 0, two: 1, three: 1, four: 1 });
      expect(after.perHref[WRAP_H1], 'F7: one href carries two pluses in one item').toBe(1);

      // The survivor is live: it sends the href both links resolve to.
      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(200);
      expect(posts()).toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: [WRAP_H1] }));
    });
  });

  it('reparent-wrap-card: the item a wrapper arrived in holds one plus for that href', async () => {
    await wrapArm(async (_page, shape, call) => {
      await call('__moveWrap', 'wrapA', 'two');
      await settle(_page);
      // A second link to the same href, added inside the item the wrapper arrived in: it is deduped against the
      // survivor, once. Without the fix that item already holds two pluses for this href and this link is a third.
      await call('__addSame', 'two', 'jobs/h1');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-wrap-card duplicate] after the move and a same-href link in #two', JSON.stringify(after));
      expect(after.addedHost, 'F7: the added link got a plus, so the item holds more than one for this href').toBe(false);
      expect(after.perLi.two, 'F7: a re-parented wrapper leaves two pluses for one href in the item it arrived in').toBe(1);
      expect(after.perHref[WRAP_H1], 'F7: one href carries two pluses in one item').toBe(1);
      expect(after.all).toBe(3);
    });
  });

  it('reparent-wrap-card: the item a wrapper left no longer suppresses a link added to it', async () => {
    await wrapArm(async (_page, shape, call) => {
      await call('__moveWrap', 'wrapA', 'two');
      await settle(_page);
      // The stale entry: #one still holds h1, so a fresh link there is suppressed and the item holds a link, no plus.
      await call('__addSame', 'one', 'jobs/h1');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-wrap-card stale scope] after the move and a same-href link in #one', JSON.stringify(after));
      expect(after.addedHost, 'F7: the stale dedup entry suppresses a link added to the item the wrapper left').toBe(true);
      expect(after.all).toBe(4);
      expect(after.perLi.one).toBe(1);
      expect(after.linksPerLi.one).toBe(1);
    });
  });

  it('reparent-wrap-card: a rescan keeps the wrapper move and the released scope', async () => {
    await wrapArm(async (page, shape, call) => {
      await call('__moveWrap', 'wrapA', 'two');
      await settle(page);
      expect((await shape()).all, 'F7: a re-parented wrapper leaves two pluses for one href').toBe(3);
      await call('__repoint');
      await settle(page);
      const rescanned = await shape();
      console.log('[reparent-wrap-card rescan] after a base repoint', JSON.stringify(rescanned));
      expect(rescanned.resolvedA).toBe(WRAP_H1_LEVER);
      expect(rescanned.all, 'F7: a rescan does not repair the stale scope').toBe(3);
      expect(rescanned.perLi).toEqual({ one: 0, two: 1, three: 1, four: 1 });
      // The released scope survives the rescan: a link added to #one still gets a plus.
      await call('__addSame', 'one', 'jobs/h1');
      await settle(page);
      const after = await shape();
      console.log('[reparent-wrap-card rescan then added]', JSON.stringify(after));
      expect(after.addedHost, 'F7: the rescan re-keyed the stale scope and suppressed this link').toBe(true);
    });
  });

  it('reparent-wrap-card: two wrappers re-parented in one batch, both into one item', async () => {
    await wrapArm(async (_page, shape, call) => {
      expect((await shape()).all).toBe(4);
      await call('__moveWrapSame');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-wrap-card multi-unit same item] after two wrapper moves into #two', JSON.stringify(after));
      // MULTI-UNIT: both wrappers land in one batch, each carrying a different href, into ONE item. #two already
      // covers h1, so the h1 wrapper's plus goes and the h2 wrapper's stays and re-keys - measured red before the fix
      // as THREE pluses in #two for two hrefs and four on the page, green after as two and three. A single-wrapper
      // fixture passes for every version of this bug. `linksPerLi.two` is 3 before AND after: it is the DOM control
      // saying the anchors really are in one item, which is what makes the plus count meaningful.
      expect(after.all, 'F7: two re-parented wrappers in one batch leave three pluses for two hrefs in one item').toBe(3);
      expect(after.perLi).toEqual({ one: 0, two: 2, three: 0, four: 1 });
      expect(after.perHref[WRAP_H1], 'F7: one href carries two pluses in one item').toBe(1);
      expect(after.linksPerLi.two, 'the two wrappers did not both land in #two, so this is not a multi-unit batch').toBe(3);
    });
  });

  it('reparent-wrap-card: two wrappers re-parented in one batch, each to a different item', async () => {
    await wrapArm(async (_page, shape, call) => {
      expect((await shape()).all).toBe(4);
      await call('__moveWrapPair');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-wrap-card multi-unit pair] after two wrapper moves, one per item', JSON.stringify(after));
      // The other multi-unit direction: one wrapper per item, both colliding with the href already there.
      expect(after.all, 'F7: two re-parented wrappers in one batch leave four pluses for two hrefs').toBe(2);
      expect(after.perLi).toEqual({ one: 0, two: 1, three: 0, four: 1 });
    });
  });

  it('reparent-wrap-card: a base repoint after the wrapper move does not re-key the stale scope', async () => {
    await wrapArm(async (_page, shape, call) => {
      await call('__moveWrap', 'wrapA', 'two');
      await settle(_page);
      // The corruption channel: a repoint forces a rescan, and `refresh` re-keys whatever scope the plus still points
      // at. With a stale scope that is the item the wrapper LEFT, so the old item suppresses the NEW href and the new
      // item keeps its duplicate. It needs a resolution change that never touches the anchor, because an href
      // attribute change on the anchor would put it in `touched` and repair via `rePlace`.
      await call('__repoint');
      await settle(_page);
      const rescanned = await shape();
      console.log('[reparent-wrap-card repoint channel] after the move and a base repoint', JSON.stringify(rescanned));
      expect(rescanned.resolvedA).toBe(WRAP_H1_LEVER);
      expect(rescanned.perLi.two, 'F7: the base repoint re-keyed the stale scope and left a duplicate in the new item').toBe(1);
      expect(rescanned.perLi.one, 'F7: the stale scope still suppresses the item the wrapper left').toBe(0);
      await call('__addSame', 'one', 'jobs/h1');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-wrap-card repoint channel then added]', JSON.stringify(after));
      expect(after.addedHost, 'F7: the base repoint re-keyed the stale scope with the new href and suppressed this link').toBe(true);
    });
  });

  it('reparent-wrap-card: detaching a wrapper still prunes its link, so the move fix does not leak', async () => {
    // A CONTROL, green before and after: the fix adds a `touched` branch for a CONNECTED removed subtree, and this is
    // the disconnected one. It proves the two branches did not swap - the prune still runs and `matched` still empties.
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('reparent-wrap-card.html')), { waitUntil: 'load' });
      await waitForPluses(page, 4);
      expect(await matchedCount(page)).toBe(4);
      await page.evaluate(() => {
        (window as unknown as { __detachWrap: (s: string) => void }).__detachWrap('wrapA');
      });
      await settle(page);
      expect(await plusCount(page), 'F4: detaching the wrapper left its plus behind').toBe(3);
      expect(await matchedCount(page), 'F4: a detached wrapper link stayed in matched').toBe(3);
    } finally {
      await page.close();
    }
  });

  // F8 and F9 both turn on one thing: the href ATTRIBUTE removed from an anchor that already carries a plus.
  // `isJobLink` is `instanceof HTMLAnchorElement && typeof getAttribute('href') === 'string'`, so it is FALSE once
  // the attribute is gone, while `link.href` reads as the empty string. Round 1's attribute branch was
  // `else if (record.target instanceof HTMLAnchorElement) consider(record.target)`, so a removal reached
  // `consider` -> `refresh` -> `removePlus`; round 2 gated the whole branch with `isJobLink(inside)` and dropped it.
  // No shipped test removed an href attribute before this one, which is why it survived a mutation-proven round.

  type HrefShape = {
    small: Record<string, { hasHref: boolean; resolved: string; hosts: number; after: boolean } | null>;
    bigHosts: number;
    bigLinks: number;
    bigWithHref: number;
    bigConnected: number;
    total: number;
  };

  /** One page per arm: the 300 generated links make the fixture heavy, and no arm may leak into the next. */
  async function hrefArm(run: (page: Page, shape: () => Promise<HrefShape>) => Promise<void>): Promise<void> {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('href-removed.html')), { waitUntil: 'load' });
      // 300 generated card links (one per <li>, so one dedup scope and one href each) plus #A and #B. #C has no href
      // attribute, so it has no plus: 302.
      await waitForPluses(page, 302);
      const shape = (): Promise<HrefShape> =>
        page.evaluate(() => (window as unknown as { __shape: () => HrefShape }).__shape());
      await run(page, shape);
    } finally {
      await page.close();
    }
  }

  // `page.evaluate` takes ONE argument, so both of the fixture call's own travel inside an object. Passing them
  // positionally is silently dropped and the fixture runs with `undefined` - measured: `__addHref('C')` set the
  // attribute to the string "undefined", which resolved to a non-job URL and the arm failed for that reason instead.
  const fixtureCall = (page: Page, fn: string, a = '', b = ''): Promise<void> =>
    page.evaluate(
      (o: { fn: string; a: string; b: string }) => {
        (window as unknown as Record<string, (x?: string, y?: string) => void>)[o.fn](o.a, o.b);
      },
      { fn, a, b },
    );

  it('href removed: a card link whose href attribute is removed loses its plus', async () => {
    await hrefArm(async (page, shape) => {
      const start = await shape();
      console.log('[href removed] start', JSON.stringify(start.small), 'total', start.total);
      // Control: the card shape really is inside mode, and #C has no href attribute so it has no plus.
      expect(start.small.A?.hosts, 'the fixture is not the card shape').toBe(1);
      expect(start.small.A?.after).toBe(false);
      expect(start.small.C?.hasHref).toBe(false);
      expect(start.small.C?.hosts).toBe(0);
      expect(start.total).toBe(302);

      await fixtureCall(page, '__removeHref', 'A');
      await settle(page);
      const after = await shape();
      console.log('[href removed] after removing the href attribute from #A', JSON.stringify(after.small), 'total', after.total);
      expect(after.small.A?.hasHref).toBe(false);
      expect(
        (after.small.A?.hosts ?? 0) + (after.small.A?.after ? 1 : 0),
        'F8: an anchor whose href attribute was removed kept its plus',
      ).toBe(0);
      expect(after.total, 'F8: an anchor whose href attribute was removed kept its plus').toBe(301);
      // Only THIS anchor: the neighbour and all 300 generated links are untouched.
      expect(after.small.B?.hosts).toBe(1);
      expect(after.bigHosts).toBe(300);
    });
  });

  it('href added: a link with no href attribute takes one and gets a plus', async () => {
    // The MIRROR the round-3 brief asks to check. It is a CONTROL, green before and after: an added href makes
    // `isJobLink` true, so round 2's gate already let it through. Written down because the asymmetry is the finding -
    // removal was the only direction the gate closed.
    await hrefArm(async (page, shape) => {
      const start = await shape();
      expect(start.small.C?.hasHref).toBe(false);
      expect(start.small.C?.hosts).toBe(0);

      await fixtureCall(page, '__addHref', 'C', 'jobs/h3');
      await settle(page);
      const after = await shape();
      console.log('[href added] after giving #C an href attribute', JSON.stringify(after.small), 'total', after.total);
      expect(after.small.C?.hasHref).toBe(true);
      expect(
        (after.small.C?.hosts ?? 0) + (after.small.C?.after ? 1 : 0),
        'F8 mirror: an href attribute ADDED to a href-less anchor did not reach consider',
      ).toBe(1);
      expect(after.total, 'the added link did not get a plus').toBe(303);
    });
  });

  it('href removed from a link with no plus: nothing to drop, and nothing breaks', async () => {
    // Control for the other half of the gate: #C has no plus, so `isJobLink || pluses.has` is false and the record
    // falls through to the ancestor walk, which finds no link under it. Giving it an href afterwards must still work.
    await hrefArm(async (page, shape) => {
      await fixtureCall(page, '__removeHref', 'C');
      await settle(page);
      const afterRemove = await shape();
      console.log('[href removed, no plus] after removing an href attribute from a link that had none', JSON.stringify(afterRemove.small));
      expect(afterRemove.small.C?.hasHref).toBe(false);
      expect(afterRemove.total, 'a href removal on a link with no plus changed the plus count').toBe(302);

      await fixtureCall(page, '__addHref', 'C', 'jobs/h3');
      await settle(page);
      const afterAdd = await shape();
      console.log('[href removed, no plus] then giving it an href back', JSON.stringify(afterAdd.small));
      expect(
        (afterAdd.small.C?.hosts ?? 0) + (afterAdd.small.C?.after ? 1 : 0),
        'F8: a link that lost and regained its href attribute never came back',
      ).toBe(1);
      expect(afterAdd.total).toBe(303);
    });
  });

  it('matched prune: an anchor with no href attribute and no plus is pruned when it is detached', async () => {
    // F9, the residual hole in F4's bound. Shape, as measured by the re-review: hrefs removed from linked-plus
    // anchors, a rescan that drops the pluses, then the anchors detached. `reconcile` cannot reach them because
    // `pluses` no longer holds them, and the prune's `isJobLink` gate is false for all 300.
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('href-removed.html')), { waitUntil: 'load' });
      await waitForPluses(page, 302);
      const shape = (): Promise<HrefShape> =>
        page.evaluate(() => (window as unknown as { __shape: () => HrefShape }).__shape());
      expect(await matchedCount(page), 'the fixture did not start with 302 matched links').toBe(302);

      // Step 1: the href attribute goes from all 300, in one synchronous loop so it is one batch.
      await fixtureCall(page, '__clearHrefAll');
      await settle(page);
      const cleared = await shape();
      console.log('[matched prune] after clearing 300 href attributes', cleared.bigHosts, cleared.bigWithHref, await matchedCount(page));
      expect(cleared.bigWithHref, 'the href attributes were not all removed').toBe(0);
      // `bigHosts` is deliberately NOT asserted here: with F8 fixed the pluses come off in this step, and with F8
      // unfixed they come off in the next. Asserting it here would make this arm red for F8's reason, not F9's.

      // Step 2: a rescan. `refresh` reads `link.href`, which is now the empty string, the matcher refuses it and
      // `removePlus` runs - leaving 300 anchors in `matched` with no plus and no href attribute.
      await fixtureCall(page, '__repoint');
      await settle(page);
      const rescanned = await shape();
      const afterRescan = await matchedCount(page);
      console.log('[matched prune] after the rescan', rescanned.bigHosts, afterRescan);
      expect(rescanned.bigHosts, 'the rescan did not drop the pluses, so this arm is not in the state F9 describes').toBe(0);
      expect(afterRescan, 'the rescan pruned links it should only have re-keyed').toBe(302);

      // Step 3: detach the container. One removedNodes record whose target is the parent.
      await fixtureCall(page, '__detachBig');
      await settle(page);
      const detached = await shape();
      const afterDetach = await matchedCount(page);
      console.log('[matched prune] after detaching the container', detached.bigConnected, detached.bigLinks, afterDetach);
      expect(detached.bigConnected, 'the container was not detached, so the prune was never exercised').toBe(0);
      // #A and #B are still in the document, so 2 is the whole correct answer.
      expect(afterDetach, 'F9: 300 detached anchors with no href attribute stayed in matched for the life of the page').toBe(2);
    } finally {
      await page.close();
    }
  });

  it('matched prune, node site: one anchor whose href was removed and then detached also leaves matched', async () => {
    // F9's SECOND site. The arm above detaches a subtree, so the prune walks descendants; here the removed node IS
    // the anchor, which takes the `node` branch. Same gate, same hole, and reachable on its own: #A earns a plus,
    // loses its href attribute (F8's fix drops the plus, but `removePlus` deliberately leaves `matched` alone so
    // `reMakeLost` can re-make it), and is then detached - so nothing but the prune can reach it.
    await hrefArm(async (page, shape) => {
      // `small.A` is typed `| null`, so the reads are optional-chained: a null reads as `undefined` and the arm is
      // red for the same reason, which is the safe side.
      expect((await shape()).small.A?.hosts, 'the control anchor did not start with a plus').toBe(1);

      await fixtureCall(page, '__removeHref', 'A');
      await settle(page);
      const dropped = await shape();
      console.log('[matched prune, node site] after removing the href attribute', JSON.stringify(dropped.small.A), await matchedCount(page));
      expect(dropped.small.A?.hosts, 'F8: the plus did not come off the anchor').toBe(0);
      // The control that this arm is in F9's state: the plus is gone but the link is still remembered.
      expect(await matchedCount(page), 'dropping the plus also pruned matched, so this arm never reaches F9').toBe(302);

      await fixtureCall(page, '__detach', 'A');
      await settle(page);
      const afterDetach = await matchedCount(page);
      console.log('[matched prune, node site] after detaching the anchor', afterDetach);
      // #B and the 300 generated links are still in the document, so 301 is the whole correct answer.
      expect(afterDetach, 'F9: a detached anchor with no href attribute stayed in matched for the life of the page').toBe(301);
    });
  });

  // N2: `applyPlacement`'s mode-change branch rebuilds the plus and never rendered it, so a href that had already
  // been sent came back as a plain unlabelled badge. Both arms below change the mode and then read the rebuilt plus.

  it('mode change: a rebuilt plus keeps the check its href already earned', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('mode-change.html')), { waitUntil: 'load' });
      await waitForPluses(page, 1);
      const shape = (): Promise<Record<string, unknown>> =>
        page.evaluate(() => (window as unknown as { __shape: () => Record<string, unknown> }).__shape());
      // Control: the plus really starts inside the title line, so the mode change below is a real mode change.
      expect((await shape()).insideAt).toBe('span.t');

      // A DELTA, not an absolute count: `posts()` reads the describe's SHARED fake API, which earlier arms have
      // already written to. Measured - the full suite reached this arm with 10 POSTs already recorded, so an absolute
      // `toHaveLength(1)` failed here while passing under `-t "mode change"`.
      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(300);
      expect(posts(), 'the click posted nothing').toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/mc'] }));

      // Both block descendants go, so placePlus now says 'after' and the plus is rebuilt.
      await page.evaluate(() => {
        const w = window as unknown as { __dropBlocks: () => void };
        w.__dropBlocks();
      });
      await settle(page);
      const after = await shape();
      console.log('[mode change] after', JSON.stringify(after));
      expect(after.plusAfter, 'N2: the mode-change branch did not run').toBe(true);
      const names = await axNames(page);
      console.log('[mode change] ax names', JSON.stringify(names));
      // The rebuilt badge must carry the state the href earned, not build()'s default.
      expect(names, 'N2: the rebuilt plus lost the check the href earned').toContain(TEXTS.sent);
      expect(names, 'N2: the rebuilt plus is back to the unsent label').not.toContain(TEXTS.plusLabel);

      // A check ignores further clicks, so this click sends nothing - that half is correct by design. What was wrong
      // was the badge: the user was shown an unsent plus that did nothing when clicked.
      const sent = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(300);
      expect(posts(), 'a check accepted a second click and posted again').toHaveLength(sent);
    } finally {
      await page.close();
    }
  });

  it('mode change: a rebuilt plus whose send failed still retries', async () => {
    const guard = await launchWithExtension();
    try {
      await seedRules(guard.worker);
      const page = await guard.context.newPage();
      try {
        await page.goto(await guard.serveFixture(readFixture('mode-change.html')), { waitUntil: 'load' });
        await waitForPluses(page, 1);
        guard.api.postStatus = 403;
        await page.locator('span[data-jh-plus]').first().click();
        await page.waitForTimeout(300);
        const sent = (): Harness['api']['requests'] =>
          guard.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');
        // The refusal bubble is NOT asserted here: this plus is inside-mode, so its host is aria-hidden and nothing
        // inside its closed root reaches the accessibility tree (measured). The POST and the stored state are the
        // evidence that the send failed; the label below is what the rebuild has to carry.
        expect(sent(), 'the refused click did not post').toHaveLength(1);
        expect(sent()[0]?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/mc'] }));

        await page.evaluate(() => {
          const w = window as unknown as { __dropBlocks: () => void };
          w.__dropBlocks();
        });
        await settle(page);
        const shape = (): Promise<Record<string, unknown>> =>
          page.evaluate(() => (window as unknown as { __shape: () => Record<string, unknown> }).__shape());
        expect((await shape()).plusAfter, 'N2: the mode-change branch did not run').toBe(true);
        const names = await axNames(page);
        console.log('[mode change retry] ax names', JSON.stringify(names));
        // The X and the retry label survive the rebuild, so the click is live again.
        expect(names, 'N2: the rebuilt plus lost the retry state').toContain(TEXTS.retry);
        expect(names).not.toContain(TEXTS.plusLabel);

        guard.api.postStatus = 201;
        await page.locator('span[data-jh-plus]').first().click();
        await page.waitForTimeout(300);
        expect(sent(), 'N2: the rebuilt plus is a dead click - it sends nothing').toHaveLength(2);
        expect(sent().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/mc'] }));
      } finally {
        await page.close();
      }
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // N3: the observer watched `href` only, so a style or class change produced no record at all and `placePlus` was
  // never re-run. The sharp form is a card hidden at load: it gets no plus, and revealing it never produces one.

  it('reveal-card: a card hidden at load gets a plus when it is revealed', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('reveal-card.html')), { waitUntil: 'load' });
      await waitForPluses(page, 2);
      type Revealed = { all: number; per: Record<string, number>; where: string[] };
      const shape = (): Promise<Revealed> =>
        page.evaluate(() => (window as unknown as { __shape: () => Revealed }).__shape());
      const call = (fn: string): Promise<void> =>
        page.evaluate((f: string) => {
          const w = window as unknown as Record<string, () => void>;
          w[f]();
        }, fn);

      const start = await shape();
      console.log('[reveal-card] at load', JSON.stringify(start));
      // Control: the two visible cards each have a plus, so the page is not simply empty, and the hidden one has none.
      expect(start.per).toEqual({ acc: 0, shown: 1, keep: 1 });

      await call('__reveal');
      await settle(page);
      const after = await shape();
      console.log('[reveal-card] after the reveal', JSON.stringify(after));
      expect(after.per.acc, 'N3: a card hidden at load and revealed later never gets a plus').toBe(1);
      expect(after.all).toBe(3);
      expect(after.where).toEqual(['acc', 'shown', 'keep']);

      // The plus is live: it sends its own href.
      const before = posts().length;
      await page.locator('#acc span[data-jh-plus]').first().click();
      await page.waitForTimeout(200);
      expect(posts()).toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/r1'] }));
    } finally {
      await page.close();
    }
  });

  it('reveal-card: hiding an ancestor drops the plus, and showing it again brings it back', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('reveal-card.html')), { waitUntil: 'load' });
      await waitForPluses(page, 2);
      type Revealed = { all: number; per: Record<string, number>; where: string[] };
      const shape = (): Promise<Revealed> =>
        page.evaluate(() => (window as unknown as { __shape: () => Revealed }).__shape());
      const call = (fn: string): Promise<void> =>
        page.evaluate((f: string) => {
          const w = window as unknown as Record<string, () => void>;
          w[f]();
        }, fn);

      const start = await shape();
      expect(start.per).toEqual({ acc: 0, shown: 1, keep: 1 });

      await call('__hideShown');
      await settle(page);
      const hidden = await shape();
      console.log('[reveal-card] after hiding #shown', JSON.stringify(hidden));
      // `placePlus` rejects a title line whose box is 0x0 inside a `display:none` ancestor; the record was the gap.
      expect(hidden.per.shown, 'N3: hiding an ancestor left the plus behind').toBe(0);
      expect(hidden.per.keep, 'N3: hiding one card took another card\'s plus').toBe(1);
      expect(hidden.all).toBe(1);

      await call('__showShown');
      await settle(page);
      const shown = await shape();
      console.log('[reveal-card] after showing #shown again', JSON.stringify(shown));
      expect(shown.per.shown, 'N3: showing an ancestor again did not bring the plus back').toBe(1);
      expect(shown.all).toBe(2);
    } finally {
      await page.close();
    }
  });

  // N4: `matched` remembers every link that has had a plus, and only a rescan pruned it - so 1,000 detached anchors
  // were retained, and every rescan then walked the whole set. The count is read through the content script's own
  // test-only hook, because no DOM-visible channel reports it.

  it('churn: a detached link leaves the matched set, and the control proves the read', async () => {
    const N = 1_000;
    type Read = { matched: number; hosts: number; links: number };
    const read = async (page: Page): Promise<Read> => {
      const dom = await page.evaluate(() => (window as unknown as { __shape: () => { hosts: number; links: number } }).__shape());
      return { matched: await matchedCount(page), hosts: dom.hosts, links: dom.links };
    };
    const call = (page: Page, fn: string, arg?: number): Promise<void> =>
      page.evaluate((o: { fn: string; n?: number }) => {
        const w = window as unknown as Record<string, (n?: number) => void>;
        w[o.fn](o.n);
      }, { fn, n: arg });
    // Every arm runs and reports; the assertions are last, so one arm's leak cannot hide the others.
    const R: Record<string, Read> = {};
    const put = async (page: Page, key: string): Promise<void> => {
      R[key] = await read(page);
      console.log(`[churn ${key}] ${JSON.stringify(R[key])}`);
    };

    // Arm A: plus, then lose it, then detach.
    const a = await h.context.newPage();
    try {
      await a.goto(await h.serveFixture(readFixture('churn.html')), { waitUntil: 'load' });
      await a.waitForTimeout(600);
      await call(a, '__churn', N);
      await a.waitForTimeout(1_200);
      await put(a, 'A.churned');
      await call(a, '__breakAll');
      await a.waitForTimeout(1_200);
      await put(a, 'A.broken');
      await call(a, '__detachAll');
      await a.waitForTimeout(1_200);
      await put(a, 'A.detached');
    } finally {
      await a.close();
    }

    // Arm B, the control that makes A mean something: the SAME detach on links that never lost their plus.
    const b = await h.context.newPage();
    try {
      await b.goto(await h.serveFixture(readFixture('churn.html')), { waitUntil: 'load' });
      await b.waitForTimeout(600);
      await call(b, '__churn', N);
      await b.waitForTimeout(1_200);
      await put(b, 'B.churned');
      await call(b, '__detachAll');
      await b.waitForTimeout(1_200);
      await put(b, 'B.detached');
    } finally {
      await b.close();
    }

    // Arm C: two churn rounds on links that stay connected. Nothing prunes those, and finding 3 requires them to
    // stay: a link whose plus was removed by a non-job resolution has to come back when it is one again.
    const c = await h.context.newPage();
    try {
      await c.goto(await h.serveFixture(readFixture('churn.html')), { waitUntil: 'load' });
      await c.waitForTimeout(600);
      await call(c, '__churn', N);
      await c.waitForTimeout(1_200);
      await call(c, '__breakAll');
      await c.waitForTimeout(1_200);
      await call(c, '__churn', N);
      await c.waitForTimeout(1_200);
      await call(c, '__breakAll');
      await c.waitForTimeout(1_200);
      await put(c, 'C.broken2');
    } finally {
      await c.close();
    }

    expect(R['A.churned'].matched, 'A: the churned links never entered matched').toBe(N);
    expect(R['A.broken'].matched, 'A: losing the plus removed the link from matched').toBe(N);
    expect(R['A.detached'].matched, 'N4: 1,000 anchors detached from the document stayed in matched').toBe(0);
    expect(R['A.detached'].hosts).toBe(0);
    // The control: the same detach on links that still had their plus DOES prune, by walking `pluses`. Without it,
    // arm A reading 0 would not show that the prune is what did it.
    expect(R['B.churned'].matched).toBe(N);
    expect(R['B.detached'].matched, 'B: the control did not prune, so arm A is not measuring what I think').toBe(0);
    // Arm C is the ceiling, not the fix: a connected link that lost its plus stays by design.
    expect(R['C.broken2'].matched, 'C: two rounds did not accumulate as measured').toBe(2 * N);
    expect(R['C.broken2'].hosts).toBe(0);
  });

  it('dedup-survivor: removing the link that holds a suppressed plus gives the survivor its own', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('dedup-survivor.html')), { waitUntil: 'load' });
      type At = { present: boolean; plusAfter: boolean };
      type Dup = { all: number; title: At; apply: At; solo: At };
      const shape = (): Promise<Dup> =>
        page.evaluate(() => (window as unknown as { __shape: () => Dup }).__shape());

      // Control: #title holds the plus, #apply is deduped against it, and #solo (its own scope) has one.
      const start = await shape();
      expect(start.all).toBe(2);
      expect(start.title).toEqual({ present: true, plusAfter: true });
      expect(start.apply).toEqual({ present: true, plusAfter: false });
      expect(start.solo).toEqual({ present: true, plusAfter: true });

      await page.evaluate(() => {
        const t = document.getElementById('title');
        if (!t) throw new Error('missing #title');
        t.remove();
      });
      await settle(page);
      const after = await shape();
      // FINDING 6: releasing the href left the survivor plus-less until its own href changed. Asserted before the
      // count so a red names the finding: two hosts either way, but a different link holding one of them.
      expect(after.apply, 'FINDING 6: the survivor is left plus-less').toEqual({ present: true, plusAfter: true });
      expect(after.all).toBe(2);
      expect(after.title.present).toBe(false);
      expect(after.solo).toEqual({ present: true, plusAfter: true });

      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(200);
      expect(posts()).toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/abc61'] }));
    } finally {
      await page.close();
    }
  });

  it('lever: one plus per posting when the title and Apply links sit in different parents', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('lever-postings.html')), { waitUntil: 'load' });
      await settle(page);
      const perPosting = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.posting')).map((p) => p.querySelectorAll('span[data-jh-plus]').length),
      );
      expect(await page.locator('span[data-jh-plus]').count(), 'two pluses per posting').toBe(5);
      expect(perPosting).toEqual([1, 1, 1, 1, 1]);

      const before = posts().length;
      await page.locator('.posting').nth(2).locator('span[data-jh-plus]').click();
      await page.waitForTimeout(200);
      expect(posts()).toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/lv3'] }));
    } finally {
      await page.close();
    }
  });

  it('lever: a div.posting inside a list item does not split the item\'s dedup scope', async () => {
    const page = await h.context.newPage();
    try {
      const href = 'https://jobs.lever.co/acme/lidiv1';
      await page.goto(
        await h.serveFixture(
          `<!doctype html><html><body><ul><li id="item"><div class="posting"><a href="${href}">Title</a></div>` +
            `<div class="apply"><a href="${href}">Apply</a></div></li></ul></body></html>`,
        ),
        { waitUntil: 'load' },
      );
      await settle(page);
      expect(await page.locator('#item span[data-jh-plus]').count()).toBe(1);
    } finally {
      await page.close();
    }
  });

  it('dedup-survivor: removing the whole item does not hang, and leaves no plus inside it (Dice hang)', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('dedup-survivor.html')), { waitUntil: 'load' });
      await page.evaluate(() => {
        const dup = document.getElementById('dup');
        if (!dup) throw new Error('missing #dup');
        (window as unknown as { __dup: HTMLElement }).__dup = dup;
        dup.remove();
      });
      type Counts = { doc: number; inside: number };
      // A hung page hangs Playwright calls too, so every call after the removal races a timer.
      const counts = async (): Promise<Counts | 'hung'> => {
        let timer: NodeJS.Timeout | undefined;
        const hung = new Promise<'hung'>((resolve) => {
          timer = setTimeout(() => resolve('hung'), 5000);
        });
        const work = (async (): Promise<Counts> => {
          await settle(page);
          return page.evaluate(() => ({
            doc: document.querySelectorAll('span[data-jh-plus]').length,
            inside: (window as unknown as { __dup: HTMLElement }).__dup.querySelectorAll('span[data-jh-plus]').length,
          }));
        })();
        work.catch(() => undefined);
        try {
          return await Promise.race([work, hung]);
        } finally {
          clearTimeout(timer);
        }
      };
      expect(await counts()).toEqual({ doc: 1, inside: 0 });
      await page.evaluate(() => document.body.appendChild(document.createElement('div')));
      expect(await counts()).toEqual({ doc: 1, inside: 0 });
    } finally {
      await page.close({ runBeforeUnload: false });
    }
  });

  it('moved href: the old href goes to a same-href sibling in the item', async () => {
    const page = await h.context.newPage();
    try {
      const html =
        '<!doctype html><meta charset="utf-8"><ul><li id="i">' +
        '<a id="A" href="https://jobs.lever.co/acme/x1">A</a> <a id="B" href="https://jobs.lever.co/acme/x1">B</a></li></ul>';
      await page.goto(await h.serveFixture(html), { waitUntil: 'load' });
      await settle(page);
      const shape = (): Promise<{ a: boolean; b: boolean; hosts: number }> =>
        page.evaluate(() => ({
          a: !!document.getElementById('A')?.nextElementSibling?.hasAttribute('data-jh-plus'),
          b: !!document.getElementById('B')?.nextElementSibling?.hasAttribute('data-jh-plus'),
          hosts: document.querySelectorAll('#i span[data-jh-plus]').length,
        }));
      expect(await shape()).toEqual({ a: true, b: false, hosts: 1 });
      await page.evaluate(() => {
        (document.getElementById('A') as HTMLAnchorElement).href = 'https://jobs.lever.co/acme/y2';
      });
      await settle(page);
      expect(await shape()).toEqual({ a: true, b: true, hosts: 2 });
    } finally {
      await page.close({ runBeforeUnload: false });
    }
  });

  it('a release at load with no DOM write still hands off', async () => {
    const page = await h.context.newPage();
    try {
      // The rules reach the content script after DOMContentLoaded, so a plus only exists once the page has been
      // parsed. A held image keeps `load` away until A has its plus; then the page makes A its own scope through an
      // attribute the observer does not watch, so only onLoad -> rePlaceAll -> moveScope sees it, and that path
      // writes nothing to the DOM.
      let held: Route | undefined;
      await page.route('**/hold.png', (route) => {
        held = route;
      });
      const html =
        '<!doctype html><meta charset="utf-8"><div id="d">' +
        '<a id="A" href="https://jobs.lever.co/acme/x1">A</a> <a id="B" href="https://jobs.lever.co/acme/x1">B</a></div>' +
        '<img src="/hold.png">';
      await page.goto(await h.serveFixture(html), { waitUntil: 'commit' });
      expect(await waitForPluses(page, 1)).toBe(1);
      expect(held, 'the image request is held, so load has not fired').toBeDefined();
      await page.evaluate(() => document.getElementById('A')?.setAttribute('role', 'listitem'));
      await held?.abort();
      await page.waitForLoadState('load');
      await settle(page);
      const bPlus = await page.evaluate(() => !!document.getElementById('B')?.nextElementSibling?.hasAttribute('data-jh-plus'));
      expect(bPlus, 'B has no plus after A became its own scope').toBe(true);
    } finally {
      await page.close({ runBeforeUnload: false });
    }
  });

  // ---------------------------------------------------------------- a removed plus comes back, and a removed <base> counts

  it('base round trip: a plus removed by a non-job resolution comes back when it changes back', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('base-repoint.html')), { waitUntil: 'load' });
      // Control: the probe can see a plus, and can see it removed.
      expect(await waitForPluses(page, 1)).toBe(1);

      await page.evaluate(() => {
        const b = document.querySelector('base');
        if (!b) throw new Error('missing <base>');
        b.setAttribute('href', 'https://example.com/');
      });
      expect(await waitForPluses(page, 0)).toBe(0);

      // Back to a job board. The anchor's own href attribute never changed, so only a rescan that re-consideres
      // links WITHOUT a plus can bring it back. FINDING 3: nothing did.
      await page.evaluate(() => {
        const b = document.querySelector('base');
        if (!b) throw new Error('missing <base>');
        b.setAttribute('href', 'https://boards.greenhouse.io/acme/');
      });
      expect(await waitForPluses(page, 1), 'FINDING 3: a removed plus is not re-made when the resolution changes back').toBe(1);
      const resolved = await page.evaluate(() => (document.querySelector('#list a') as HTMLAnchorElement | null)?.href ?? '');
      expect(resolved).toBe('https://boards.greenhouse.io/acme/jobs/4242');

      // And the re-made plus is live, on a href never sent before.
      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(200);
      expect(posts()).toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://boards.greenhouse.io/acme/jobs/4242'] }));
    } finally {
      await page.close();
    }
  });

  it('pushState back: a plus removed by a deeper path comes back when the resolution is the job again', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto('https://boards.greenhouse.io/acme/', { waitUntil: 'load' });
      expect(await waitForPluses(page, 1)).toBe(1);

      await page.evaluate(() => history.pushState({}, '', '/acme/jobs/77/deep/'));
      expect(await waitForPluses(page, 0)).toBe(0);

      await page.evaluate(() => history.pushState({}, '', '/acme/'));
      expect(await waitForPluses(page, 1), 'FINDING 3: pushState back does not re-make a removed plus').toBe(1);
      const resolved = await page.evaluate(() => (document.querySelector('#list a') as HTMLAnchorElement | null)?.href ?? '');
      expect(resolved).toBe('https://boards.greenhouse.io/acme/jobs/77');
    } finally {
      await page.close();
    }
  });

  it('a removed <base> element removes the plus instead of leaving it stale', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('base-repoint.html')), { waitUntil: 'load' });
      expect(await waitForPluses(page, 1)).toBe(1);
      const recorded = await page.evaluate(() => (document.querySelector('#list a') as HTMLAnchorElement | null)?.href ?? '');
      expect(recorded).toBe('https://boards.greenhouse.io/acme/jobs/4242');

      // Removing the element changes every relative resolution, with no attribute mutation on the anchor and no
      // added node. FINDING 4: runBatch read addedNodes only, so the plus stayed beside a link that had moved.
      await page.evaluate(() => {
        const b = document.querySelector('base');
        if (!b) throw new Error('missing <base>');
        b.remove();
      });
      expect(await waitForPluses(page, 0), 'FINDING 4: a removed <base> leaves a stale plus').toBe(0);
      const now = await page.evaluate(() => (document.querySelector('#list a') as HTMLAnchorElement | null)?.href ?? '');
      expect(now).not.toBe(recorded);
    } finally {
      await page.close();
    }
  });

  // ---------------------------------------------------------------- the send round trip

  it('a reply that lands after the batch does not mark the href it moved to as sent', async () => {
    // A server whose POST answers late, so the reconcile batch definitely runs before the reply. Reachable without
    // a hostile page: any re-render during the round trip.
    const slow = await launchWithExtension();
    try {
      await seedRules(slow.worker);
      slow.api.postDelayMs = 1_500;
      const page = await slow.context.newPage();
      await page.goto(await slow.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      await waitForPluses(page, 8);

      const OLD = 'https://boards.greenhouse.io/acme/jobs/LATE1';
      const NEW = 'https://jobs.lever.co/acme/latenew';
      const setFirst = (href: string): Promise<unknown> =>
        page.evaluate((h) => {
          const a = document.querySelectorAll('#jobs a')[0];
          if (!(a instanceof HTMLAnchorElement)) throw new Error('missing the first job link');
          a.href = h;
        }, href);
      await setFirst(OLD);
      await waitForPluses(page, 8);

      const host = page.locator('span[data-jh-plus]').first();
      await host.click();
      await page.waitForTimeout(300); // inside the 1.5 s window
      await setFirst(NEW);
      await settle(page); // the batch runs: the recorded href moves to NEW
      await page.waitForTimeout(2_000); // the late reply lands

      const sent = (): Harness['api']['requests'] => slow.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');
      expect(sent()).toHaveLength(1);
      // OLD is what was actually sent, so OLD keeps its state and is never sent twice.
      expect(sent()[0]?.body).toBe(JSON.stringify({ urls: [OLD] }));

      // The plus now belongs to NEW, which was never sent: no check it did not earn. FINDING 1: the reply re-read
      // the live href, so NEW showed a check and a second click returned early and could never be sent.
      expect((await axNames(page)).some((n) => n === TEXTS.sent), 'FINDING 1: the moved-to href shows a check it never earned').toBe(false);

      const before = sent().length;
      await host.click();
      await page.waitForTimeout(300);
      expect(sent(), 'FINDING 1: the new href is never sent').toHaveLength(before + 1);
      expect(sent()[sent().length - 1]?.body).toBe(JSON.stringify({ urls: [NEW] }));
    } finally {
      await slow.close().catch(() => undefined);
    }
  });

  it('a second failure inside the bubble window does not let the first timer hide it early', async () => {
    const guard = await launchWithExtension();
    try {
      await seedRules(guard.worker);
      const page = await guard.context.newPage();
      await page.goto(await guard.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      await waitForPluses(page, 8);
      const shown = async (text: string): Promise<boolean> => (await axNames(page)).some((n) => n === text);
      const host = page.locator('span[data-jh-plus]').first();

      guard.api.postStatus = 403;
      await host.click();
      await page.waitForTimeout(300);
      expect(await shown(TEXTS.refused(403))).toBe(true);

      // A second failure about a second later. The first bubble's hide timer fires inside the second bubble's own
      // window, so without the cancel the second bubble is already gone at the reading below (FINDING 11).
      await page.waitForTimeout(1_000);
      guard.api.postStatus = 500;
      await host.click();
      await page.waitForTimeout(300);
      expect(await shown(TEXTS.refused(500))).toBe(true);

      await page.waitForTimeout(1_000); // ~1.3 s after the second reply, inside its 2 s window
      expect(await shown(TEXTS.refused(500)), 'FINDING 11: the first failure\'s timer hid the second bubble').toBe(true);

      await page.waitForTimeout(1_000); // ~2.3 s after it: the bubble is still bounded
      expect(await shown(TEXTS.refused(500))).toBe(false);
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // ---------------------------------------------------------------- rules that arrive after the page loaded

  it('rules that arrive after the page loaded still produce plus signs, without a reload', async () => {
    const late = await launchWithExtension();
    try {
      // The first-run shape: no cached rules and a fresh retry clock, so a `state` request reports none. The rules
      // endpoint must refuse FIRST: the worker's install-time fetch is still in flight, and measured it can land
      // after the clear below and store the repo list, which would make this arm pass for the wrong reason.
      late.api.rulesStatus = 500;
      await late.worker.evaluate(() => {
        void chrome.storage.local.remove(['rules', 'rulesAt']);
        return chrome.storage.local.set({ rulesTriedAt: Date.now() });
      });
      const page = await late.context.newPage();
      await page.goto(await late.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      expect(await waitForPluses(page, 0)).toBe(0); // operator-path table: rules unavailable -> no plus signs

      // The options Test path: the worker fetches and stores the rules while the page is already open.
      late.api.rulesStatus = 200;
      await seedRules(late.worker);
      expect(await waitForPluses(page, 8, 15_000), 'FINDING 7: a page loaded before the rules never gets plus signs').toBe(8);
      await page.close();
    } finally {
      await late.close().catch(() => undefined);
    }
  });

  it('the state retry stops: past its window a late rules arrival does not restart it', async () => {
    const stop = await launchWithExtension();
    try {
      // As above: the endpoint refuses first, so an in-flight install-time fetch cannot refill the cache.
      stop.api.rulesStatus = 500;
      await stop.worker.evaluate(() => {
        void chrome.storage.local.remove(['rules', 'rulesAt']);
        return chrome.storage.local.set({ rulesTriedAt: Date.now() });
      });
      const page = await stop.context.newPage();
      await page.goto(await stop.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      expect(await waitForPluses(page, 0)).toBe(0);

      // Past the retry window - (STATE_TRIES - 1) x STATE_RETRY_MS from the page's first ask - plus two retries of
      // margin, so every remaining ask has been spent.
      await new Promise((resolve) => setTimeout(resolve, (STATE_TRIES - 1) * STATE_RETRY_MS + 2 * STATE_RETRY_MS));
      stop.api.rulesStatus = 200;
      await seedRules(stop.worker);
      await page.waitForTimeout(1_500);
      expect(await plusCount(page), 'the retry polls forever').toBe(0);

      // Control: a page opened AFTER the rules exist gets them, so the seed worked and this page is not simply dead.
      const ctl = await stop.context.newPage();
      await ctl.goto(await stop.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      expect(await waitForPluses(ctl, 8)).toBe(8);
      await ctl.close();
      await page.close();
    } finally {
      await stop.close().catch(() => undefined);
    }
  });

  it('a worker that answers no state is reported once, not silently', async () => {
    // A-Q2: `askState` reads `chrome.runtime.lastError` and warns once, so a worker that never answers is not
    // silent. No real worker state produces that branch - three harness mechanisms were tried and none does - so the
    // worker's test-only export refuses to answer `state` (see `setRefuseState` in background.ts). Without the
    // export the guard ships dead and this arm has nothing to read.
    const guard = await launchWithExtension();
    try {
      await seedRules(guard.worker);
      await refuseState(guard.worker);
      const page = await guard.context.newPage();
      try {
        await page.goto(await guard.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
        // Polled rather than `waitForConsole`, so the red message names the guard instead of listing every line seen.
        const PREFIX = '[jh] the worker answered no state:';
        let warned = false;
        const started = Date.now();
        while (!warned && Date.now() - started < 12_000) {
          warned = guard.consoleLines.some((l) => l.text.startsWith(PREFIX));
          if (!warned) await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(warned, 'A-F6: a worker that answers no state is silent, so the lastError guard never ran').toBe(true);
        // And the page really is in the state the guard exists for: rules unavailable means no plus signs at all.
        expect(await plusCount(page), 'a page whose worker never answered got plus signs').toBe(0);
      } finally {
        await page.close();
      }
    } finally {
      await guard.close().catch(() => undefined);
    }
  });
});

/** Every plus badge's class, in document order, read through CDP's piercing DOM (closed roots included). The AX tree
 *  cannot tell a busy plus from a fresh one - both are labelled "Send to Job hunt" - so the spinner is read here. */
async function badgeClasses(page: Page): Promise<string[]> {
  type N = { attributes?: string[]; children?: N[]; shadowRoots?: N[]; contentDocument?: N };
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as { root: N };
    const attr = (n: N, k: string): string | null => {
      const a = n.attributes ?? [];
      const i = a.indexOf(k);
      return i >= 0 && i % 2 === 0 ? (a[i + 1] ?? null) : null;
    };
    const out: string[] = [];
    const walk = (n: N): void => {
      if (attr(n, 'data-jh-plus') !== null && n.shadowRoots?.length) {
        const badge = (n.shadowRoots[0]?.children ?? []).find((c) => /\bbadge\b/.test(attr(c, 'class') ?? ''));
        out.push(badge ? (attr(badge, 'class') ?? '?') : '?');
      }
      for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? [])]) walk(c);
      // A same-process iframe (another port is cross-origin but the same site) hangs off its element.
      if (n.contentDocument) walk(n.contentDocument);
    };
    walk(root);
    return out;
  } finally {
    await cdp.detach();
  }
}

// Design: "Sent state is keyed by URL for the page visit (sending / check / X), so a re-rendered link shows its state
// again." A plus must therefore show every state its href has, whichever plus made it: one built after the send, and
// every other plus on the same href when the state changes. Measured before the fix: the sibling stayed grey and its
// click did nothing (no request, no check, no X), which breaks invariant 6
// (~/reports/job-hunt/2026-12/2026-12-17/b45-final-review/fr-probe-1.log, fr-probe-4.log).
describe('sent state is shared by every plus on one href (real Chrome)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await launchWithExtension();
    await seedRules(h.worker);
  });
  afterAll(async () => {
    await h.close();
  });

  const posts = (): Harness['api']['requests'] => h.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');
  const count = (names: string[], name: string): number => names.filter((n) => n === name).length;
  const twoItems = (job: string): string =>
    `<!doctype html><html><body><ul><li><a href="${job}">Engineer (featured)</a></li><li><a href="${job}">Engineer</a></li></ul></body></html>`;
  const oneRow = (job: string): string => `<!doctype html><html><body><ul><li id="row"><a href="${job}">Engineer</a></li></ul></body></html>`;
  const reRender = (page: Page, job: string): Promise<void> =>
    page.evaluate((u) => {
      const row = document.getElementById('row');
      if (!row) throw new Error('no row');
      row.innerHTML = `<a href="${u}">Engineer</a>`;
    }, job);

  it('two list items on one href: sending one shows the spinner and then the check on both', async () => {
    const job = 'https://jobs.lever.co/acme/shared-ok';
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(twoItems(job)), { waitUntil: 'load' });
      await waitForPluses(page, 2);
      h.api.postDelayMs = 1_500;
      const before = posts().length;
      await page.locator('span[data-jh-plus]').nth(0).click();
      await page.waitForTimeout(300);
      expect(await badgeClasses(page), 'the sibling plus did not show the send in flight').toEqual(['badge busy', 'badge busy']);
      // A click on the sibling while the send is in flight is the same send: not posted twice.
      await page.locator('span[data-jh-plus]').nth(1).click();
      await page.waitForTimeout(1_800);
      expect(posts(), 'one href was posted twice, or not at all').toHaveLength(before + 1);
      expect(count(await axNames(page), TEXTS.sent), 'the sibling plus did not show the check its href earned').toBe(2);
      // A check ignores clicks, on either plus.
      await page.locator('span[data-jh-plus]').nth(1).click();
      await page.waitForTimeout(300);
      expect(posts()).toHaveLength(before + 1);
    } finally {
      h.api.postDelayMs = 0;
      await page.close();
    }
  });

  // E8, and invariant 2: the worker strips tracking parameters, but the plus compares and keys its sent state by the
  // live href, so the click must still be accepted and the check must still land on the plus that was clicked.
  it('a link with tracking parameters posts without them, and its plus still shows the check', async () => {
    const live = 'https://jobs.lever.co/acme/strip-1?utm_source=li&gh_src=abc&keep=1';
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(oneRow(live)), { waitUntil: 'load' });
      await waitForPluses(page, 1);
      const before = posts().length;
      await page.locator('span[data-jh-plus]').nth(0).click();
      await page.waitForTimeout(500);
      expect(posts(), 'the click did not post').toHaveLength(before + 1);
      expect(posts().at(-1)?.body, 'the tracking parameters were sent').toBe(
        JSON.stringify({ urls: ['https://jobs.lever.co/acme/strip-1?keep=1'] }),
      );
      expect(count(await axNames(page), TEXTS.sent), 'the clicked plus did not show the check for its own href').toBe(1);
    } finally {
      await page.close();
    }
  });

  it('two list items on one href: a failure on one shows the X on both, and the sibling retries', async () => {
    const job = 'https://jobs.lever.co/acme/shared-err';
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(twoItems(job)), { waitUntil: 'load' });
      await waitForPluses(page, 2);
      h.api.postStatus = 500;
      const before = posts().length;
      await page.locator('span[data-jh-plus]').nth(0).click();
      await page.waitForTimeout(400);
      expect(posts()).toHaveLength(before + 1);
      expect(await badgeClasses(page), 'the sibling plus was left on the spinner or grey after the failure').toEqual(['badge err', 'badge err']);
      expect(count(await axNames(page), TEXTS.retry), 'the sibling plus did not offer the retry').toBe(2);
      h.api.postStatus = null;
      await page.locator('span[data-jh-plus]').nth(1).click();
      await page.waitForTimeout(400);
      expect(posts(), 'the retry on the sibling posted nothing').toHaveLength(before + 2);
      expect(count(await axNames(page), TEXTS.sent), 'the retry did not show the check on both').toBe(2);
    } finally {
      h.api.postStatus = null;
      await page.close();
    }
  });

  it('a link re-created after its send shows the check, and its click posts nothing', async () => {
    const job = 'https://jobs.lever.co/acme/rerender-ok';
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(oneRow(job)), { waitUntil: 'load' });
      await waitForPluses(page, 1);
      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(400);
      expect(posts()).toHaveLength(before + 1);
      await reRender(page, job);
      await settle(page);
      await waitForPluses(page, 1);
      expect(await badgeClasses(page), 'the re-created plus came back grey').toEqual(['badge ok']);
      expect(count(await axNames(page), TEXTS.sent), 'the re-created plus lost the check').toBe(1);
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(300);
      expect(posts(), 'a re-created checked plus posted again').toHaveLength(before + 1);
    } finally {
      await page.close();
    }
  });

  it('a link re-created after a failed send shows the X, and its click retries', async () => {
    const job = 'https://jobs.lever.co/acme/rerender-err';
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(oneRow(job)), { waitUntil: 'load' });
      await waitForPluses(page, 1);
      h.api.postStatus = 500;
      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(400);
      expect(posts()).toHaveLength(before + 1);
      h.api.postStatus = null;
      await reRender(page, job);
      await settle(page);
      await waitForPluses(page, 1);
      expect(await badgeClasses(page), 'the re-created plus came back grey after a failure').toEqual(['badge err']);
      expect(count(await axNames(page), TEXTS.retry), 'the re-created plus lost the retry').toBe(1);
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(400);
      expect(posts(), 'the retry on the re-created plus posted nothing').toHaveLength(before + 2);
      expect(count(await axNames(page), TEXTS.sent)).toBe(1);
    } finally {
      h.api.postStatus = null;
      await page.close();
    }
  });

  it('linkedin-search: no plus on links to the current page; navigation re-evaluates', async () => {
    const start = 'https://www.linkedin.com/jobs/search-results/?currentJobId=4497567806&keywords=staff%20software%20engineer';
    const ids = ['promo', 'ai', 'feedback', 'remote', 'fulltime', 'interested', 'title', 'other'];
    const withPlus = (page: Page): Promise<string[]> =>
      page.evaluate((all) => all.filter((id) => document.getElementById(id)?.nextElementSibling?.hasAttribute('data-jh-plus')), ids);
    // Served at its real URL (never the network, invariant 7), so a link to the page itself equals `location.href`.
    await h.context.route('https://www.linkedin.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: readFixture('linkedin-search.html') }),
    );
    const page = await h.context.newPage();
    try {
      // (a) a link to the page itself, with or without a bare `#`, gets no plus; the job links do.
      await page.goto(start, { waitUntil: 'load' });
      await waitForPluses(page, 2);
      expect(await withPlus(page)).toEqual(['title', 'other']);

      // (b) the page moves on (no href changes): the same links now point at another page, so they get pluses.
      await page.evaluate(() => history.pushState({}, '', '/jobs/search-results/?currentJobId=999&keywords=x'));
      await waitForPluses(page, 8);
      expect(await withPlus(page)).toEqual(ids);

      // (c) the href moves onto the page's future URL, then the page moves there: plus first, then none.
      const page2 = await h.context.newPage();
      await page2.goto(start, { waitUntil: 'load' });
      await waitForPluses(page2, 2);
      const next = 'https://www.linkedin.com/jobs/search-results/?currentJobId=555&keywords=x';
      await page2.evaluate(([n, all]) => all.forEach((id) => ((document.getElementById(id) as HTMLAnchorElement).href = n)), [next, ['feedback', 'remote', 'fulltime', 'interested']] as const);
      await waitForPluses(page2, 6);
      expect(await withPlus(page2)).toEqual(['feedback', 'remote', 'fulltime', 'interested', 'title', 'other']);
      await page2.evaluate(() => history.pushState({}, '', '/jobs/search-results/?currentJobId=555&keywords=x'));
      await waitForPluses(page2, 4);
      // The four are now self; promo and ai (their href minus `#` is no longer the page) take their place.
      expect(await withPlus(page2)).toEqual(['promo', 'ai', 'title', 'other']);
      await page2.close();
    } finally {
      await page.close();
    }
  });
});

// The content script runs in every frame, each with its own sent state, so the worker tells every frame of the
// sender's tab about a send that succeeded.
describe('a sent link shows as sent in every frame of the tab (real Chrome)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await launchWithExtension();
    await seedRules(h.worker);
  });
  afterAll(async () => {
    await h.close();
  });

  const posts = (): Harness['api']['requests'] => h.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');
  const list = (jobs: string[]): string => `<ul>${jobs.map((j) => `<li><a href="${j}">Engineer</a></li>`).join('')}</ul>`;

  /** A page holding `jobs`, and under them a cross-origin iframe holding the same ones. */
  const openFramed = async (jobs: string[]): Promise<{ url: string; page: Page }> => {
    const inner = await h.serveFixture(`<!doctype html><html><body>${list(jobs)}</body></html>`);
    const url = await h.serveFixture(`<!doctype html><html><body>${list(jobs)}<iframe src="${inner}"></iframe></body></html>`);
    return { url, page: await openAt(url, jobs.length) };
  };
  const openAt = async (url: string, each: number): Promise<Page> => {
    const page = await h.context.newPage();
    await page.goto(url, { waitUntil: 'load' });
    await waitForPluses(page, each);
    const frame = page.frames()[1];
    if (!frame) throw new Error('no iframe');
    await waitForPluses(frame, each);
    return page;
  };
  const top = (page: Page, i: number) => page.locator('span[data-jh-plus]').nth(i);
  const framed = (page: Page, i: number) => page.frameLocator('iframe').locator('span[data-jh-plus]').nth(i);

  it('sending in one frame checks the same link in the other, both ways, and in no other tab', async () => {
    // The first link carries a tracking parameter: the other frame keys on the live href, not the stripped one sent.
    const { url, page } = await openFramed([
      'https://jobs.lever.co/acme/frames-a?utm_source=li',
      'https://jobs.lever.co/acme/frames-b',
    ]);
    const other = await openAt(url, 2);
    try {
      const before = posts().length;
      await top(page, 0).click();
      await page.waitForTimeout(400);
      // Badges in document order: the page's two, then the iframe's two.
      expect(await badgeClasses(page), 'sent in the page').toEqual(['badge ok', 'badge', 'badge ok', 'badge']);
      await framed(page, 0).click();
      await page.waitForTimeout(400);
      expect(posts(), 'the checked plus in the iframe posted again').toHaveLength(before + 1);

      await framed(page, 1).click();
      await page.waitForTimeout(400);
      expect(await badgeClasses(page), 'sent in the iframe').toEqual(Array(4).fill('badge ok'));
      await top(page, 1).click();
      await page.waitForTimeout(400);
      expect(posts(), 'the checked plus in the page posted again').toHaveLength(before + 2);

      expect(await badgeClasses(other), 'another tab was marked').toEqual(Array(4).fill('badge'));
    } finally {
      await page.close();
      await other.close();
    }
  });

  it('a refused send leaves the other frame as it was, and it can still be sent', async () => {
    const { page } = await openFramed(['https://jobs.lever.co/acme/frames-refused']);
    try {
      const before = posts().length;
      h.api.postStatus = 403;
      await top(page, 0).click();
      await page.waitForTimeout(400);
      expect(await badgeClasses(page)).toEqual(['badge err', 'badge']);
      h.api.postStatus = null;
      await framed(page, 0).click();
      await page.waitForTimeout(400);
      expect(posts(), 'the iframe could not send after the refusal').toHaveLength(before + 2);
      expect(await badgeClasses(page)).toEqual(['badge ok', 'badge ok']);
    } finally {
      h.api.postStatus = null;
      await page.close();
    }
  });
});
