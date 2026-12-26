import { expect, test } from '@playwright/test';
import { jobBox, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// One shared server and database: the fake research returns FIXED.research / FIXED.pay for this post's own company.
const WAIT = { timeout: 60_000 };
const COMPANY = 'Insightco';
const TITLES = ['About the company', 'Culture & values', 'Career growth & development', 'Work-life balance', 'Leadership & management', 'Company growth, stability & outlook', 'Other'];

test('the Company tab: overview, pay compared, seven topics, pay sources, dates, and no sideways scroll', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');

  // A login-gated link stops with a reason; the pasted text then becomes the post (the fake parse keeps no salary).
  await page.getByRole('button', { name: 'Add jobs' }).first().click();
  await page.getByLabel('Job links').fill('https://example.com/jobs/insights?login');
  await page.getByRole('button', { name: 'Check 1 link' }).click();
  await page.getByRole('button', { name: 'Add 1 new job' }).click();
  await page.getByRole('button', { name: /could not be read$/ }).click(WAIT);
  const failed = page.getByRole('article').filter({ hasText: 'The page needs a login' });
  await expect(failed).toHaveCount(1, WAIT);
  await failed.getByRole('button', { name: /^Paste text or PDF/ }).click();
  await page.getByLabel('Text of the job post').fill(`Senior Engineer\nCompany: ${COMPANY}\nBuild and run TypeScript services.`);
  await page.getByRole('button', { name: 'Read it' }).click();
  await expect(failed).toHaveCount(0, WAIT);
  await page.getByRole('button', { name: /^To decide/ }).click(); // beside the list, the list is the way out
  const card = page.getByRole('article').filter({ hasText: COMPANY });
  await expect(card).toHaveCount(1, WAIT);
  await card.click();

  const sheet = jobBox(page);
  await sheet.getByRole('tab', { name: /^Company/ }).click(WAIT);
  await expect(sheet.getByText('Fake overview.')).toBeVisible(WAIT);
  const rows = sheet.getByRole('tabpanel').locator('button[aria-expanded] > span > b');
  expect(await rows.allTextContents()).toEqual(TITLES);

  // The pay comparison is open at once: each source with its date.
  const pay = sheet.getByRole('region', { name: 'Pay compared' });
  await expect(pay.getByText('Levels.fyi').first()).toBeVisible();
  await expect(pay.getByTestId('pay-row').first()).toContainText('This post');
  await expect(pay.getByText('as of 2026-01').first()).toBeVisible();
  await expect(pay.getByText(/checked [A-Z][a-z]{2} \d{4}/).first()).toBeVisible();
  // Topics start closed.
  await expect(rows.first().locator('xpath=ancestor::button')).toHaveAttribute('aria-expanded', 'false');

  // Open all opens every topic; the sheet never scrolls sideways at a phone or a desktop width.
  await sheet.getByRole('button', { name: 'Open all' }).click();
  await expect(sheet.getByRole('tabpanel').locator('button[aria-expanded="true"] > span > b')).toHaveCount(7);
  await expect(sheet.getByRole('button', { name: 'Close all' })).toBeVisible();
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    expect(await sheet.locator('[data-job-scroll]').evaluate((e) => e.scrollWidth <= e.clientWidth), `overflow at ${width}`).toBe(true);
  }
});
