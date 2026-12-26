import { expect, test, type Page } from '@playwright/test';
import { detail, job, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The app's shell, on answers given here: 124 new jobs, a search running, a run queued (so Applying shows) and one that needs you.
async function crowded(page: Page, n = 124) {
  const jobs = Array.from({ length: n }, (_, i) => job(i + 1, `Co${i + 1}`, { isNew: true }));
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/jobs') return route.fulfill({ json: { jobs, noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: Array.from({ length: n > 999 ? n : 1 }, (_, i) => ({ id: i + 1, jobId: 1, company: 'Co1', title: 'Engineer', state: 'queued' })), finished: [], paused: false, needsYou: 1 } });
    if (path === '/api/searches') return route.fulfill({ json: { searches: [{ id: 1, name: 's', running: true, last: null }] } });
    if (path === '/api/jobs/1') return route.fulfill({ json: detail(jobs[0]) });
    if (path === '/api/jobs/1/chat') return route.fulfill({ json: { messages: [], busy: false, sources: [] } });
    return route.fulfill({ json: {} });
  });
}

test('the phone layout starts under 840 px wide or 480 px high', async ({ page }) => {
  await crowded(page);
  await page.goto('/');
  for (const [width, height, phone] of [[840, 480, false], [839, 480, true], [840, 479, true], [1280, 800, false]] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Board/ }), `${width}x${height}`).toHaveCount(phone ? 1 : 0);
    await expect(page.getByRole('tab', { name: 'Board' }), `${width}x${height}`).toHaveCount(phone ? 0 : 1);
  }
});

test('the top bar spans the window over an open chat', async ({ page }) => {
  await crowded(page);
  for (const width of [1280, 1000, 901]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/?chat=1');
    const panel = page.getByRole('region', { name: 'Chat' });
    await expect(panel).toBeVisible();
    for (const control of [page.getByRole('searchbox', { name: 'Find a job' }), page.getByRole('button', { name: 'Add jobs' }), page.getByRole('button', { name: /^Profile menu/ })]) {
      const b = (await control.boundingBox())!;
      expect(b.x + b.width, `${width}`).toBeLessThanOrEqual(width);
      expect(await control.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), `${width}`).toBe(true);
    }
    const header = (await page.locator('header').boundingBox())!;
    expect(header.width, `${width}`).toBe(width);
    expect((await panel.boundingBox())!.y, `${width}`).toBeGreaterThanOrEqual(header.height);
  }
});

test('at 840 px with every count shown, the search box keeps 140 px of text', async ({ page }) => {
  await crowded(page);
  await page.goto('/');
  for (const width of [840, 999, 1000, 1099, 1100, 1280]) {
  await page.setViewportSize({ width, height: 800 });
  await expect(page.getByRole('tab', { name: /^Applying/ })).toBeVisible();
  const box = page.getByRole('searchbox', { name: 'Find a job' });
  await box.fill('Co1'); // the clear button takes its room too
  expect((await box.boundingBox())!.width).toBeGreaterThanOrEqual(140);
  const bar = await page.locator('header').evaluate((h) => ({ over: h.scrollWidth - h.clientWidth, height: h.clientHeight, last: h.lastElementChild!.getBoundingClientRect().right }));
  expect(bar.over, `${width}`).toBeLessThanOrEqual(0);
  expect(bar.height).toBeLessThanOrEqual(56);
  expect(bar.last, `${width}`).toBeLessThanOrEqual(width);
  }
  await expect(page.getByRole('button', { name: 'Add jobs' })).toHaveAttribute('title', 'Add jobs');
});

test('at 840 px three and four digit counts cut nothing', async ({ page }) => {
  test.slow(); // over a thousand cards to draw
  for (const n of [999, 1234]) {
    await page.unrouteAll();
    await crowded(page, n);
    await page.setViewportSize({ width: 840, height: 800 });
    await page.goto('/');
    await expect(page.getByRole('tab', { name: new RegExp(`^Inbox ${n} ${n} new`) })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('searchbox', { name: 'Find a job' }).fill('nothing');
    expect((await page.getByRole('searchbox', { name: 'Find a job' }).boundingBox())!.width, `${n}`).toBeGreaterThanOrEqual(140);
    const bar = await page.locator('header').evaluate((h) => ({ over: h.scrollWidth - h.clientWidth, last: h.lastElementChild!.getBoundingClientRect().right }));
    expect(bar.over, `${n}`).toBeLessThanOrEqual(0);
    expect(bar.last, `${n}`).toBeLessThanOrEqual(840);
  }
});

test('on the bottom bar the new count stays inside its own button', async ({ page }) => {
  await crowded(page);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Main' });
    const inbox = nav.getByRole('button', { name: /^Inbox 124 new/ });
    const badge = (await inbox.getByText('99+').locator('..').boundingBox())!;
    const own = (await inbox.boundingBox())!;
    expect(badge.x + badge.width, `${width}`).toBeLessThanOrEqual(own.x + own.width);
  }
});

// A tab that arrives late pushes the others from under a press: each keeps its place from the first paint of the next visit.
for (const [width, height] of [[1440, 900], [390, 844]]) test(`at ${width}px no tab moves once the reads land`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  let wait = 0;
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { ok: true, version: 't', commit: 't' } });
    await new Promise((r) => setTimeout(r, wait));
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 1 } });
    if (path === '/api/jobs') return route.fulfill({ json: { jobs: [1, 2, 3].map((i) => job(i, `Co${i}`, { isNew: true })), noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/searches') return route.fulfill({ json: { searches: [{ id: 1, name: 'x', queries: 'x', sites: '', everyHours: null, cap: 5, nextRunAt: null, running: true, last: null, adapters: [] }] } });
    return route.fulfill({ json: {} });
  });
  const nav = page.getByRole(width < 840 ? 'navigation' : 'tablist', { name: 'Main' });
  const places = () => nav.locator('[data-nav]').evaluateAll((all) => all.map((e) => `${e.getAttribute('data-nav')} ${Math.round(e.getBoundingClientRect().x)} ${Math.round(e.getBoundingClientRect().width)}`));
  await page.goto('/');
  await expect(nav).toContainText('3 new');
  await expect(nav.getByRole('img', { name: '(a search is running)' })).toBeAttached();
  const settled = await places();
  expect(settled.map((p) => p.split(' ')[0])).toEqual(['inbox', 'applying', 'board', 'searches', 'activity']);
  wait = 4000;
  await page.reload();
  await expect(nav.locator('[data-nav="inbox"]')).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined)); // the fallback font's words are narrower
  expect(await places()).toEqual(settled);
});
