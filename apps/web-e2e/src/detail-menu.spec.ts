import { expect, test, type Locator, type Page } from '@playwright/test';
import { detail, job } from './support';

// The job's less frequent actions are behind ⋯, and Radix portals the menu outside the panel, so the items are only reachable from
// the page. Only a real browser shows whether they are at a phone width, and whether the sheet still declares the right side
// rather than the bottom one: the declared side, not the rendered position (see below). The API is answered here (see
// board-polish.spec.ts), so the job is a known one with a link and the menu offers all of them.
async function serve(page: Page) {
  const j = job(1, 'Acme');
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs' && route.request().method() === 'GET') return route.fulfill({ json: { jobs: [j], noProfile: false, rejected: [], line: 5 } });
    if (/^\/api\/jobs\/\d+$/.test(path)) return route.fulfill({ json: detail(j) });
    if (/^\/api\/jobs\/\d+\/runs$/.test(path)) return route.fulfill({ json: [] });
    return route.fulfill({ json: [] });
  });
}

for (const width of [360, 390]) {
  test(`at ${width}px the ⋯ menu opens from the panel and offers every action its bar does not have`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await serve(page);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Acme' }).click();
    await page.getByRole('button', { name: /^More actions/ }).click();
    for (const item of ['Ask about this job', 'Change stage or finish', 'Read the post again', 'Research the company again', 'Score again', 'Archive']) await expect(page.getByRole('menuitem', { name: item, exact: true })).toBeVisible();
    // These pin the declared side, not the rendered position: DetailSheet never passes a side, so data-side is SheetContent's
    // 'right' default echoed on the element (sheet.tsx:51,63), and role is Radix dialog's own default. A phone layout that
    // switched to side="bottom" as SnoozeMenu does (SnoozeMenu.tsx:47) would redden both, so the property is real, just
    // narrower than "not a bottom sheet". Where the panel renders is CSS-driven; tracker.spec.ts measures its box at 360 px.
    const sheet = page.locator('[data-slot="sheet-content"]');
    await expect(sheet).toHaveAttribute('role', 'dialog');
    await expect(sheet).toHaveAttribute('data-side', 'right');
  });
}

// The widest labels at the narrowest phone, measured by the layout engine: nothing in the bottom bar or the tab row is cut off.
test('at 360px the bar with "Move back to Interviewing" and five tabs fit', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const j = job(1, 'Acme', { status: 'snoozed', snoozedFrom: 'interviewing', snoozeUntil: '2030-01-01T09:00:00.000Z' });
  const other = { id: 2, company: 'Acme', companySource: 'post', via: [], title: 'Engineer II', url: 'https://example.com/2', status: 'ingested', archived: false, same: false, history: [{ kind: 'inbox', at: '2026-11-01T10:00:00.000Z' }] };
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: false, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs') return route.fulfill({ json: { jobs: [j], noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/jobs/1') return route.fulfill({ json: { ...detail(j), companyJobs: [other] } });
    return route.fulfill({ json: [] });
  });
  await page.goto('/?job=1');
  const over = (l: Locator) => l.evaluate((e) => e.scrollWidth - e.clientWidth);
  await expect(page.getByRole('button', { name: 'Move back to Interviewing' })).toBeVisible();
  await expect(page.getByRole('tab', { name: /^History/ })).toBeVisible();
  expect(await over(page.getByRole('toolbar'))).toBeLessThanOrEqual(0);
  expect(await over(page.getByRole('tablist', { name: 'About this job' }))).toBeLessThanOrEqual(0);
});
