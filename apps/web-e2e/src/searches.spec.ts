import { expect, test } from '@playwright/test';
import { jobBox } from './support';

const FOUND = ['https://boards.greenhouse.io/acme/jobs/1', 'https://jobs.lever.co/beta/2'];

// Scheduled search end to end on the fake AI (two hits: Acme, Beta) and the fake reader. A new search is not due yet, so Run now.
test('a run with a cap of 1 adds one job, and Add anyway adds the one over the cap', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('tab', { name: /^Searches/ }).click();
  await page.getByRole('button', { name: 'New search' }).click();
  await page.getByLabel('Name').fill('Remote roles');
  await page.locator('#search-queries').fill('remote typescript roles'); // an empty line needs profile titles, which this project does not own
  await page.getByRole('complementary', { name: 'Where to look' }).getByRole('button', { name: 'Add jobs.lever.co' }).click();
  await expect(page.locator('#search-sites')).toHaveValue(/jobs\.lever\.co/);
  await expect(page.getByRole('group', { name: 'Suggested sites' })).toBeHidden(); // wide: the panel, not the chips
  await page.getByLabel('How often').selectOption({ label: 'Daily' });
  await page.getByLabel('Up to this many new jobs per run').fill('1');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('list', { name: 'Saved searches' }).getByText('Remote roles')).toBeVisible();

  await page.getByRole('button', { name: 'Run now' }).click();
  // The rows below rely on the newest run opening by itself (nothing here clicks its card).
  await expect(page.getByRole('button', { name: /2 links found/ })).toHaveAttribute('aria-expanded', 'true', { timeout: 60_000 });
  const row = (company: string) => page.getByRole('listitem').filter({ hasText: `${company} - ` });
  await expect(row('Acme')).toContainText('Senior Engineer', { timeout: 60_000 });
  await expect(page.getByText('2 links found, 1 added, 0 dropped.', { exact: false })).toBeVisible();
  await expect(row('Acme').getByRole('button', { name: 'Open' })).toBeVisible();
  await expect(row('Acme').getByRole('button', { name: 'Add anyway' })).toHaveCount(0);
  await row('Acme').getByRole('button', { name: 'Open' }).click(); // opens the job it added
  // Other specs' jobs are Acme too: the search's own job is the one whose original post is the link found.
  await expect(jobBox(page).getByRole('link', { name: 'Open post' })).toHaveAttribute('href', FOUND[0]);
  await page.goBack(); // the job opened in the Inbox; Back is the way to the search again
  await expect(row('Beta').getByRole('button', { name: 'Open' })).toHaveCount(0);

  await row('Beta').getByRole('button', { name: 'Add anyway' }).click();
  await expect(row('Beta').getByRole('button', { name: 'Open' })).toBeVisible();
  await expect(row('Beta').getByRole('button', { name: 'Add anyway' })).toHaveCount(0);

  // The Inbox is shared with the other specs (other Acme jobs), so the two jobs are told apart by their links.
  await page.getByRole('tab', { name: /^Inbox/ }).click();
  await expect.poll(async () => {
    const { jobs } = (await (await page.request.get('/api/jobs')).json()) as { jobs: { url: string }[] };
    return jobs.map((j) => j.url).filter((u) => FOUND.includes(u)).sort();
  }, { timeout: 30_000 }).toEqual(FOUND);
});

test('a narrow new-search form shows the chips, not the panel', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 800 });
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Searches/ }).click();
  await page.getByRole('button', { name: 'New search' }).click();
  await page.locator('#search-queries').fill('remote typescript roles');
  await expect(page.getByRole('group', { name: 'Suggested sites' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Where to look' })).toBeHidden();
});
