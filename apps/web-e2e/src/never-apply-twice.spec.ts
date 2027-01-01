import { expect, test, type Page } from '@playwright/test';
import { detail, job, noOverflow, jobBox, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

const other = { id: 85, company: 'CircleCI', companySource: 'post', via: [], url: 'https://x/85', status: 'done', archived: false, title: 'Staff Software Engineer, Delivery Engineering',
  history: [{ kind: 'applied', at: '2026-12-04T12:00:00.000Z' }, { kind: 'done', outcome: 'Rejected', at: '2026-12-06T12:00:00.000Z' }] };
const copyJob = job(202, 'CircleCI', { status: 'initialized', score: null, title: other.title, duplicateOf: other, blockedBy: other, copyBlock: true, matchedBy: 'title' });

async function serve(page: Page) {
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/jobs' && req.method() === 'GET') return route.fulfill({ json: { jobs: [job(1, 'Acme'), copyJob], noProfile: false, rejected: [], line: 5 } });
    if (req.method() === 'GET' && path === '/api/jobs/202') return route.fulfill({ json: detail(copyJob) });
    return route.fulfill({ status: 202, json: {} });
  });
}

for (const width of [1280, 360]) {
  test(`at ${width}px a copy of a rejected job says it is one, and that you applied`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await serve(page);
    await page.goto('/');
    await page.locator('article[data-job-id="202"]').click();
    const card = jobBox(page);
    await expect(card).toContainText('Looks like the same role as CircleCI - Staff Software Engineer, Delivery Engineering.');
    await expect(card).toContainText('You applied, or may have applied, to a copy of this job.');
    expect(await noOverflow(page)).toBe(true);
  });
}
