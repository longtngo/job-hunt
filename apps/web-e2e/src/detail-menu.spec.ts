import { expect, test, type Page } from '@playwright/test';
import { detail, job } from './support';

// The row's four job actions are behind ⋯, and Radix portals the menu outside the panel, so the items are only reachable from
// the page. Only a real browser shows whether they are at a phone width, and whether the sheet still declares the right side
// rather than the bottom one: the declared side, not the rendered position (see below). The API is answered here (see
// board-polish.spec.ts), so the job is a known one with a link and the menu offers all four actions.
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
  test(`at ${width}px the ⋯ menu opens from the panel and offers all four actions`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await serve(page);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Acme' }).click();
    await page.getByRole('button', { name: 'More actions' }).click();
    for (const item of ['Re-read the post', 'Re-run research', 'Re-score', 'Archive']) await expect(page.getByRole('menuitem', { name: item, exact: true })).toBeVisible();
    // These pin the declared side, not the rendered position: DetailSheet never passes a side, so data-side is SheetContent's
    // 'right' default echoed on the element (sheet.tsx:51,63), and role is Radix dialog's own default. A phone layout that
    // switched to side="bottom" as SnoozeMenu does (SnoozeMenu.tsx:47) would redden both, so the property is real, just
    // narrower than "not a bottom sheet". Where the panel renders is CSS-driven; tracker.spec.ts measures its box at 360 px.
    const sheet = page.locator('[data-slot="sheet-content"]');
    await expect(sheet).toHaveAttribute('role', 'dialog');
    await expect(sheet).toHaveAttribute('data-side', 'right');
  });
}
