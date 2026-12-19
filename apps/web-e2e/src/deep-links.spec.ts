import { expect, test, type Page } from '@playwright/test';
import { detail, job } from './support';

// The address names the place: tab, open job. A real browser is the only judge of history (Back, reload).
// The API is answered here, not by the shared e2e server: job 404 is a job that is not there.
async function serve(page: Page) {
  const jobs = [job(1, 'Acme'), job(2, 'Beta')];
  // A predicate, not '**/api/**': the dev server serves the app's own src/api/*.ts modules under that glob.
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/profile') return route.fulfill({ json: { apply: { basicsConfirmed: true } } });
    if (path.startsWith('/api/apply/runs/')) return route.fulfill({ status: 404, json: { message: 'Not found' } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs') return route.fulfill({ json: { jobs, noProfile: false, rejected: [], line: 5 } });
    if (/^\/api\/jobs\/\d+\/runs$/.test(path)) return route.fulfill({ json: [] });
    const m = path.match(/^\/api\/jobs\/(\d+)$/);
    if (m) {
      const j = jobs.find((x) => x.id === Number(m[1]));
      // Nest's own shape for a missing row: the page tells it from a server that did not answer by the 404.
      return j ? route.fulfill({ json: detail(j) }) : route.fulfill({ status: 404, json: { message: `Job ${m[1]} not found`, error: 'Not Found', statusCode: 404 } });
    }
    return route.fulfill({ json: {} });
  });
}

const panel = (page: Page) => page.getByRole('dialog');
// includeHidden: an open job panel is modal, so the page behind it is aria-hidden.
const tab = (page: Page, name: RegExp) => page.getByRole('tab', { name, selected: true, includeHidden: true });

test.describe('deep links', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await serve(page);
  });

  test('a job link opens it and Back closes it', async ({ page }) => {
    await page.goto('/?job=1');
    await expect(page).toHaveURL('/?job=1');
    await expect(panel(page).getByText('Engineer')).toBeVisible();
    await panel(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(page).toHaveURL('/');
    await page.goBack(); // the landing entry, /?job=1
    await expect(panel(page).getByText('Engineer')).toBeVisible();
    await expect(page).toHaveURL('/?job=1');
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
    await expect(page).toHaveURL('/');
    await page.getByRole('tab', { name: 'Board', exact: true }).click();
    await expect(tab(page, /^Board/)).toBeVisible();
    await expect(page).toHaveURL('/?tab=board');
    await page.goBack();
    await expect(tab(page, /^Inbox/)).toBeVisible();
    await expect(page).toHaveURL('/');
  });

  test('the whole place survives a reload', async ({ page }) => {
    await page.goto('/?tab=board&job=1');
    await expect(page).toHaveURL('/?tab=board&job=1');
    await expect(panel(page).getByText('Engineer')).toBeVisible();
    await expect(tab(page, /^Board/)).toBeVisible();
    await page.reload();
    await expect(panel(page).getByText('Engineer')).toBeVisible();
    await expect(tab(page, /^Board/)).toBeVisible();
    await expect(page).toHaveURL('/?tab=board&job=1');
  });

  test("a deleted job's link says so", async ({ page }) => {
    await page.goto('/?job=99');
    await expect(page).toHaveURL('/?job=99');
    await expect(panel(page).getByText("This job isn't here any more")).toBeVisible();
    await expect(panel(page).getByText("Couldn't load this job")).toHaveCount(0);
    await panel(page).getByRole('button', { name: 'Back to Inbox' }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(tab(page, /^Inbox/)).toBeVisible();
    await expect(page).toHaveURL('/');
  });
});
