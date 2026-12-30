import { expect, test, type Page } from '@playwright/test';
import { detail, frames, job, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// A post with several look-alikes, answered once, in a real browser: focus, the sticky bars, Compare's widths and sideways scroll need a layout engine.
const LONG = `Staff${'Platform'.repeat(14)}Engineer`;
const NASTY = 'Engineer $ | [ * (contract)';
// The listed look-alikes (asked about), then the quiet ones (checked, not alike).
const LISTED = [{ id: 807, title: 'Senior Engineer' }, { id: 949, title: LONG }, { id: 131, title: NASTY }, { id: 220, title: 'Platform Engineer' }];
const QUIET = [{ id: 301, title: 'Data Engineer' }, { id: 302, title: 'Web Engineer' }];
// Listed, open, and its post closed: the server takes no Different on it, so no answer names it.
const CLOSED = { id: 414, title: 'Cloud Engineer' };
const CHANGED = "Couldn't save the answer. The list changed.";

/** Job 977 as the API serves a copy waiting for an answer, with `dismissed` kept here; every POST is recorded. */
async function copyJob(page: Page, { refuse = false, at = '/?job=977', listed = [...LISTED, CLOSED], quiet = QUIET } = {}) {
  const state = { dismissed: new Set<number>(), posts: [] as { path: string; body: unknown }[], lists: 0, details: 0 };
  const other = (l: { id: number; title: string }) => ({ id: l.id, company: 'Acme', companySource: 'post', via: [], url: `https://example.com/j/${l.id}`, status: 'done', archived: false, title: l.title,
    history: [l === CLOSED ? { kind: 'done', outcome: 'Abandoned', closed: true, at: '2026-12-10T12:00:00.000Z' } : { kind: 'applied', at: '2026-12-04T12:00:00.000Z' }] });
  const look = (l: (typeof LISTED)[number], quiet: boolean) => {
    const dismissed = state.dismissed.has(l.id);
    return {
      job: other(l), exact: !quiet, via: quiet ? 'ai' : 'title', verdict: quiet ? 'different' : 'same', reason: 'Same team and stack, posted by the same recruiter two weeks apart.', confidence: quiet ? 70 : l.id === 807 ? 88 : 80,
      dismissed, skills: { shared: 2, total: 3 },
      ...(dismissed ? { undoUntil: new Date(Date.now() + 600_000).toISOString() } : l !== CLOSED && { ...(!quiet && { canSame: true }), canDifferent: true }),
    };
  };
  const current = () => {
    const flag = listed.find((l) => l !== CLOSED && !state.dismissed.has(l.id));
    return job(977, 'Acme', {
      title: 'Senior Engineer', status: 'initialized', score: null, techs: ['Go', 'Kubernetes', 'PostgreSQL'], copyBlock: false, blockedBy: null, matchFailed: false,
      duplicateOf: flag ? other(flag) : null, stopped: !!flag,
      ...(flag && { matchConfidence: 88, matchedBy: 'title', looks: [...listed.map((l) => look(l, false)), ...quiet.map((l) => look(l, true))] }),
    });
  };
  const others = [...listed, ...quiet].map((l) => job(l.id, 'Acme', { title: l.title, status: 'done', techs: ['Go', 'Kubernetes', 'Terraform'], salaryShort: '€90k-€110k' }));
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'POST') {
      const body = req.postDataJSON() as { others?: number[] } | null;
      state.posts.push({ path, body });
      if (path === '/api/jobs/977/not-duplicate') {
        if (refuse) {
          state.dismissed.add(807); // answered in another tab: what is read after the refusal differs
          return route.fulfill({ status: 409, json: { statusCode: 409, message: CHANGED, error: 'Conflict' } });
        }
        for (const id of body?.others ?? []) state.dismissed.add(id);
      }
      return route.fulfill({ status: 202, json: {} });
    }
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: false, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs') { state.lists++; return route.fulfill({ json: { jobs: [current(), ...others], noProfile: false, rejected: [], line: 5 } }); }
    if (path === '/api/jobs/977') { state.details++; return route.fulfill({ json: detail(current()) }); }
    return route.fulfill({ json: [] });
  });
  await page.goto(at);
  return state;
}

const different = (page: Page, id: number) => page.locator(`li[data-id="${id}"]`).getByRole('button', { name: /^Different job from/ });
const columns = (page: Page) => page.locator('thead th[scope="col"]');
const scroller = (page: Page) => page.locator('[data-job-scroll]:visible');
// Neither the page nor the open job scrolls sideways. Not support's `noOverflow`: it reads the first active tab panel only, which on a job is not Compare's.
const noSideways = (page: Page) => page.evaluate(() => {
  const s = [...document.querySelectorAll('[data-job-scroll]')].find((e) => e.getClientRects().length);
  return document.documentElement.scrollWidth <= innerWidth && (!s || s.scrollWidth <= s.clientWidth);
});

test('answers each look-alike once, then Different from all, and never asks again', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await copyJob(page);
  await different(page, 807).click();
  const next = page.locator('li[data-id="949"] [role="button"]');
  await expect(next).toBeFocused();
  // Inside the window and the job's own scroller, and nothing (a sticky bar) drawn over its corners.
  await expect.poll(() => next.evaluate((e) => {
    const r = e.getClientRects()[0];
    const box = e.closest('[data-job-scroll]')!.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + 2, r.top + r.height / 2);
    return r.top >= Math.max(box.top, 0) && r.bottom <= Math.min(box.bottom, innerHeight) && r.left >= 0 && r.right <= innerWidth && e.contains(hit);
  })).toBe(true);
  await expect(different(page, CLOSED.id)).toHaveCount(0);
  const all = page.getByRole('button', { name: 'Different from other 3' });
  await all.click();
  await expect(page.locator('[data-answered]')).toHaveText('Different from all 4 jobs. Now being scored. · Undo');
  await expect(page.getByRole('button', { name: /^(Same|Different) (job )?(as|from)/ })).toHaveCount(0);
  await expect(all).toHaveCount(0);
  await expect(page.locator('[data-message-bar]')).toContainText('Different from all 4, and 2 others.');
  expect(state.posts).toEqual([
    { path: '/api/jobs/977/not-duplicate', body: { others: [807] } },
    { path: '/api/jobs/977/not-duplicate', body: { others: [949, 131, 220, 301, 302] } },
  ]);
});

// The real run's job 977: one listed look and six judged different. The bar's one "Different job" names all seven, or the server cannot tell which.
test('one look beside six quiet ones: Different job names every job compared', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const quiet = [301, 302, 303, 304, 305, 306].map((id) => ({ id, title: `Engineer ${id}` }));
  const state = await copyJob(page, { listed: [LISTED[0]], quiet });
  await page.getByRole('button', { name: 'Different job', exact: true }).click();
  await expect(page.locator('[data-message-bar]')).toContainText('is being scored.');
  expect(state.posts).toEqual([{ path: '/api/jobs/977/not-duplicate', body: { others: [807, 301, 302, 303, 304, 305, 306] } }]);
});

test('Compare shows 2 look-alike columns below 1366 px and 3 from 1366 px', async ({ page }) => {
  await page.setViewportSize({ width: 1365, height: 900 });
  await copyJob(page);
  await expect(columns(page)).toHaveCount(3); // This post and two look-alikes
  for (const [width, count] of [[1366, 4], [1440, 4], [1200, 3], [1365, 3]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await expect(columns(page)).toHaveCount(count);
    // Every column inside the table's box, and that box inside the job's pane: the wide break-out never leaves the sheet.
    await expect.poll(() => page.locator('[data-scroll]').evaluate((box) => {
      const b = box.getBoundingClientRect();
      const pane = box.closest('[data-job-scroll]')!.getBoundingClientRect();
      return b.left >= pane.left && b.right <= pane.right + 1 && [...box.querySelectorAll('thead th')].every((th) => th.getBoundingClientRect().right <= b.right + 1);
    }), `${width} px`).toBe(true);
  }
});

test('on a phone Compare opens with two look-alikes, the next column peeks, and This post stays put', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await copyJob(page);
  // Two look-alikes in the table as it opens, so there is something to scroll to.
  await expect(columns(page)).toHaveCount(3);
  await expect(page.getByRole('heading', { name: 'Compare the posts' })).toBeVisible();
  await expect(page.getByText('2 of 2 in table.', { exact: true })).toBeVisible();
  const box = page.locator('[data-scroll]');
  expect(await box.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
  const at = () => box.evaluate((e) => {
    const b = e.getBoundingClientRect();
    const [, mine, , next] = [null, ...e.querySelectorAll('thead th')].map((th) => th?.getBoundingClientRect());
    return { mine: mine!.left, peek: b.right - next!.left, width: next!.width };
  });
  await box.evaluate((e) => { e.scrollLeft = 0; });
  const start = await at();
  expect(start.peek, 'part of the next column shows').toBeGreaterThan(8);
  expect(start.peek).toBeLessThan(start.width);
  await box.evaluate((e) => { e.scrollLeft = e.scrollWidth; });
  expect((await at()).mine, '"This post" is pinned').toBeCloseTo(start.mine, 0);
  expect(await noSideways(page)).toBe(true);
});

for (const text of [100, 200]) {
  test(`no tab scrolls the page or the job sideways at any width, text ${text}%`, async ({ page }) => {
    await copyJob(page, { at: '/' });
    for (const [width, height] of [[360, 640], [375, 812], [1200, 900], [1365, 900], [1366, 900], [1440, 900]] as const) {
      await page.setViewportSize({ width, height });
      const check = async (where: string) => {
        await expect.poll(() => noSideways(page), `${where} at ${width}`).toBe(true);
      };
      await page.goto('/');
      await page.evaluate((t) => { document.documentElement.style.fontSize = `${t}%`; }, text);
      await expect(page.locator('article[data-job-id="977"]')).toBeVisible();
      await check('the Inbox');
      await page.locator('article[data-job-id="977"]').click();
      await expect(different(page, 807)).toBeVisible();
      const tabs = scroller(page).getByRole('tab');
      await expect(tabs.first()).toBeVisible();
      expect(await tabs.count()).toBeGreaterThanOrEqual(4); // Compare, Job post, Company, Progress
      for (const tab of await tabs.all()) {
        await tab.click();
        await check(`tab ${await tab.textContent()}`);
      }
    }
  });
}

// Twice the text size: the cases a phone, or a narrow pane, cannot fit.
const bigText = (page: Page) => page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
/** The job at 200% text with two look-alikes in Compare's table. */
async function bigCompare(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await copyJob(page);
  await bigText(page);
  await expect(different(page, 807)).toBeVisible();
  await expect(page.locator('td[data-col]').nth(1)).toBeAttached();
}

for (const [width, height] of [[360, 640], [375, 812], [1200, 900], [1366, 900], [1440, 900]] as const) {
  test(`at 200% text Compare's answers stay inside their column at ${width} px`, async ({ page }) => {
    await bigCompare(page, width, height);
    await expect.poll(() => page.locator('td[data-col] button').evaluateAll((bs) => bs.filter((b) => {
      const r = b.getBoundingClientRect(), c = b.closest('td')!.getBoundingClientRect();
      return r.left < c.left - 1 || r.right > c.right + 1;
    }).map((b) => b.textContent))).toEqual([]);
  });
}

for (const [width, height] of [[360, 640], [375, 812]] as const) {
  test(`at 200% text every Tab stop in Compare is clear of the pinned columns at ${width} px`, async ({ page }) => {
    await bigCompare(page, width, height);
    await page.locator('[data-compare]').focus();
    let stops = 0;
    const hidden: string[] = [];
    // Through the chips and the picker, into the table, and out of it.
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      await frames(page);
      const at = await page.evaluate(() => {
        const e = document.activeElement!;
        const box = e.closest('[data-scroll]');
        if (!box) return null;
        const r = e.getBoundingClientRect(), b = box.getBoundingClientRect(), own = e.closest('td, th')!;
        const pins = [...own.parentElement!.children].filter((c) => c !== own && getComputedStyle(c).position === 'sticky').map((c) => c.getBoundingClientRect());
        const under = pins.some((p) => r.left < p.right - 1 && r.right > p.left + 1);
        return { name: e.getAttribute('aria-label') ?? e.textContent!, clear: !under && r.left >= b.left - 1 && r.right <= b.right + 1 };
      });
      if (at) { stops++; if (!at.clear) hidden.push(at.name.slice(0, 40)); }
    }
    expect(stops).toBeGreaterThanOrEqual(10);
    expect(hidden).toEqual([]);
  });
}

test("at 200% text on a small phone, the next job's title starts below the header after Different", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await copyJob(page);
  await bigText(page);
  await different(page, 807).click();
  const next = page.locator('li[data-id="949"] [role="button"]');
  await expect(next).toBeFocused();
  await expect.poll(() => next.evaluate((e) => e.getBoundingClientRect().top - e.closest('[data-job-scroll]')!.getBoundingClientRect().top)).toBeGreaterThanOrEqual(0);
});

test('a 409 reloads the card and says so', async ({ page }) => {
  const state = await copyJob(page, { refuse: true });
  await expect(different(page, 807)).toBeVisible();
  const before = { lists: state.lists, details: state.details };
  await different(page, 807).click();
  await expect(page.locator('[data-message-bar]')).toContainText(CHANGED);
  await expect.poll(() => state.lists).toBeGreaterThan(before.lists);
  await expect.poll(() => state.details).toBeGreaterThan(before.details);
  await expect(different(page, 807)).toHaveCount(0);
  for (const { id } of LISTED.slice(1)) await expect(different(page, id)).toBeEnabled();
});
