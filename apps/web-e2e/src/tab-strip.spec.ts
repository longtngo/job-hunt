import { expect, test, type Page } from '@playwright/test';
import { detail, job, noOverflow } from './support';

// 390 px: the Settings tab strip scrolls sideways by design. noOverflow skips what sits in it and nothing else.
test('Settings tab strip: the Extension tab scrolls into view and is not an overflow; a plain wide element still is', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?tab=settings&section=extension');
  const trigger = page.getByRole('tab', { name: 'Extension' });
  await expect(trigger).toHaveAttribute('aria-selected', 'true');
  // Scrolled into view on mount: its right edge is inside the strip's.
  await expect.poll(async () => {
    const [t, l] = await Promise.all([trigger.boundingBox(), page.getByRole('tablist').last().boundingBox()]);
    return t!.x + t!.width <= l!.x + l!.width + 1;
  }).toBe(true);
  expect(await noOverflow(page)).toBe(true);
  // Each case is injected into the active panel inside a plain block (#inj); noOverflow must flag it, and pass again once removed.
  const flagged = async (what: string, html: string) => {
    await page.evaluate((h) => {
      const w = document.createElement('div');
      w.id = 'inj';
      w.innerHTML = h;
      document.querySelector('[role="tabpanel"][data-state="active"] [data-slot="tabs-content"][data-state="active"]')!.appendChild(w);
    }, html);
    expect(await noOverflow(page), what).toBe(false);
    await page.evaluate(() => document.getElementById('inj')!.remove());
    expect(await noOverflow(page), `${what} removed`).toBe(true);
  };
  // A too-wide table inside its own overflow-x-auto wrapper (as FeatureGrid has) is still an overflow.
  await flagged('table in wrapper', '<div class="overflow-x-auto"><table><thead><tr><th style="white-space:nowrap;min-width:700px">A very long feature column header</th></tr></thead></table></div>');
  await flagged('plain wide div', '<div style="width:600px;height:10px"></div>');
  // A tab list that does not scroll sideways is not exempt: a too-wide tab in it is still an overflow.
  await flagged('non-scrolling tablist', '<div role="tablist" style="overflow-x:visible"><button role="tab" style="display:block;width:700px;height:10px"></button></div>');
  // overflow-x: auto alone is not enough: this list has nothing to scroll (its wide tab is absolutely placed, outside its scroll area).
  // The wrapper clips the wide tab so the page itself does not widen; only the per-element check can see it.
  await flagged('idle scroller', '<div style="position:relative;overflow:hidden"><div role="tablist" style="overflow-x:auto"><button role="tab" style="position:absolute;width:700px;height:10px"></button></div></div>');
});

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

test('the top bar spans the window over an open side panel', async ({ page }) => {
  await crowded(page);
  for (const width of [1280, 1000, 901]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/?chat=1');
    const panel = page.getByRole('complementary', { name: 'Side panel' });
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
