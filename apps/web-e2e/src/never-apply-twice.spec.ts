import { expect, test, type Page } from '@playwright/test';
import { detail, job, noOverflow, jobBox, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

const other = { id: 85, company: 'CircleCI', companySource: 'post', via: [], url: 'https://x/85', status: 'done', archived: false, title: 'Staff Software Engineer, Delivery Engineering',
  history: [{ kind: 'applied', at: '2026-12-04T12:00:00.000Z' }, { kind: 'done', outcome: 'Rejected', at: '2026-12-06T12:00:00.000Z' }] };
const copyJob = job(202, 'CircleCI', { status: 'initialized', score: null, title: other.title, duplicateOf: other, blockedBy: other, copyBlock: true, matchedBy: 'title' });

async function serve(page: Page) {
  const posts: { path: string; body: unknown }[] = [];
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (req.method() === 'POST') posts.push({ path, body: req.postDataJSON() });
    if (path === '/api/jobs' && req.method() === 'GET') return route.fulfill({ json: { jobs: [job(1, 'Acme'), copyJob], noProfile: false, rejected: [], line: 5 } });
    if (req.method() === 'GET' && path === '/api/jobs/202') return route.fulfill({ json: detail(copyJob) });
    return route.fulfill({ status: 202, json: {} });
  });
  return posts;
}

for (const width of [1280, 360]) {
  test(`at ${width}px a copy of a rejected job shows the note, no Apply for me, and Apply anyway asks for a second press`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const posts = await serve(page);
    await page.goto('/');
    await page.locator('article[data-job-id="202"]').click();
    const card = jobBox(page);
    await expect(card).toContainText('Looks like the same role as CircleCI - Staff Software Engineer, Delivery Engineering.');
    await expect(card).toContainText('Apply for me is off for this job.');
    await expect(card.getByRole('button', { name: 'Apply for me' })).toHaveCount(0);
    await card.getByRole('button', { name: 'Apply anyway?' }).click();
    await expect(card.getByRole('button', { name: 'Confirm?' })).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    await page.waitForTimeout(850); // a double tap is not an answer
    await card.getByRole('button', { name: 'Confirm?' }).click();
    await expect.poll(() => posts).toContainEqual({ path: '/api/jobs/202/apply-again', body: { on: true } });
  });
}

test('the armed button reverts after five seconds and a later press re-arms', async ({ page }) => {
  await page.clock.install();
  const posts = await serve(page);
  await page.goto('/');
  await page.locator('article[data-job-id="202"]').click();
  const card = jobBox(page);
  await card.getByRole('button', { name: 'Apply anyway?' }).click();
  await page.clock.fastForward(5000);
  await expect(card.getByRole('button', { name: 'Apply anyway?' })).toBeVisible();
  await card.getByRole('button', { name: 'Apply anyway?' }).click();
  await expect(card.getByRole('button', { name: 'Confirm?' })).toBeVisible();
  expect(posts.filter((p) => p.path.endsWith('apply-again'))).toEqual([]);
});
