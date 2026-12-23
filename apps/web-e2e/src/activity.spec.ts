import { expect, test } from '@playwright/test';
import { noOverflow } from './support';

// The Activity tab on the fake AI and reader. Other specs share this API, so the job is told apart by its unique link:
// the fake reader gives every post the same name, and the row whose job link opens a dialog with our link is ours.
test('a link added shows in Activity: AI work, Group by Job, the job dialog, and the phone filters', async ({ page }) => {
  const url = `https://boards.greenhouse.io/activity-e2e/jobs/${Date.now()}`;
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Add jobs' }).first().click();
  await page.getByLabel('Job links').fill(url);
  await page.getByRole('button', { name: 'Check 1 link' }).click();
  await page.getByRole('button', { name: 'Add 1 new job' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('tab', { name: /^Activity/ }).click();
  const today = page.getByRole('region', { name: /^Today · / }); // rows count only inside the Today card
  const rows = (text: string) => today.getByRole('listitem').filter({ has: page.getByText(text, { exact: true }) });
  const original = page.getByRole('dialog').getByRole('link', { name: 'Open post' });
  /** Opens each row's job until the dialog shows our link: true when one does. */
  const ours = async (text: string) => {
    for (let i = 0, n = await rows(text).count(); i < n; i++) {
      await rows(text).nth(i).getByRole('button').click();
      const href = await original.getAttribute('href', { timeout: 10_000 }).catch(() => null);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      if (href === url) return true;
    }
    return false;
  };

  await expect.poll(() => ours('Link added'), { timeout: 60_000 }).toBe(true); // the dialog opening and closing is the job-link click
  await expect(rows('Read the post')).toHaveCount(0); // AI work is hidden by default

  await page.getByRole('checkbox', { name: /^AI work/ }).check();
  await expect.poll(() => ours('Read the post'), { timeout: 60_000 }).toBe(true);

  // Which job a card is cannot be proven here (the fake reader names every job alike, a card has no job link): Task 4's unit tests pin job grouping.
  await page.getByRole('radio', { name: 'Job', exact: true }).click(); // Group by Job
  await expect(page.getByRole('button').filter({ hasText: 'Last activity' }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Today · / })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Day', exact: true }).click();
  await expect(page.getByRole('heading', { name: /^Today · / })).toBeVisible();

  await page.setViewportSize({ width: 360, height: 800 });
  await expect(page.getByRole('button', { name: /^Filters/ })).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
});

// A year of days is 365 bars: on a phone the chart must still fit its card, with no gaps once there are more than 90 bars.
test('a one-year custom range draws the per-day chart inside a phone screen', async ({ page }) => {
  const day = (back: number) => { const d = new Date(); d.setDate(d.getDate() - back); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const event = (back: number, text: string) => ({ at: `${day(back)}T10:00:00`, kind: 'search', who: 'app', jobId: null, failed: false, applied: false, text, detail: null });
  // The shared API holds only a few days, so the report is answered with events a year apart.
  await page.route('**/api/activity', (route) => route.fulfill({ json: { events: [event(0, 'Ran search now'), event(364, 'Ran search a year ago')] } }));
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Activity/ }).click();
  await page.getByRole('button', { name: /^Filters/ }).click();
  await page.getByLabel('From').fill(day(365));
  await expect(page.getByRole('img', { name: 'Events per day' })).toBeVisible();
  expect(await page.getByRole('img', { name: 'Events per day' }).locator('span').count()).toBeGreaterThan(90);
  expect(await noOverflow(page)).toBe(true);
});
