import { expect, test } from '@playwright/test';

// One shared server and database: the fake research returns FIXED.research / FIXED.pay for this post's own company.
const WAIT = { timeout: 60_000 };
const COMPANY = 'Insightco';
const TITLES = ['Benefits & compensation', 'About the company', 'Culture & values', 'Career growth & development', 'Work-life balance', 'Leadership & management', 'Company growth, stability & outlook', 'Other'];

test('the Company tab: overview, eight rows, pay sources, dates, and no sideways scroll', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');

  // A login-gated link stops with a reason; the pasted text then becomes the post (the fake parse keeps no salary).
  await page.getByRole('button', { name: 'Add jobs' }).first().click();
  await page.getByLabel('Job links').fill('https://example.com/jobs/insights?login');
  await page.getByRole('button', { name: 'Check 1 link' }).click();
  await page.getByRole('button', { name: 'Add 1 new job' }).click();
  const failed = page.getByRole('article').filter({ hasText: 'The page needs a login' });
  await expect(failed).toHaveCount(1, WAIT);
  await failed.getByRole('button', { name: 'Give PDF or text' }).click();
  await page.getByLabel('Paste the job post text').fill(`Senior Engineer\nCompany: ${COMPANY}\nBuild and run TypeScript services.`);
  await page.getByRole('button', { name: 'Read it' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  const card = page.getByRole('article').filter({ hasText: COMPANY });
  await expect(card).toHaveCount(1, WAIT);
  await card.click();

  const sheet = page.getByRole('dialog');
  await sheet.getByRole('tab', { name: /^Company/ }).click(WAIT);
  await expect(sheet.getByText('Fake overview.')).toBeVisible(WAIT);
  const rows = sheet.locator('button[aria-expanded] > span > b');
  expect(await rows.allTextContents()).toEqual(TITLES);

  // Rows start closed; the pay row opens to its sources and dates.
  const toggle = (name: string) => sheet.getByRole('button', { name });
  await expect(rows.first().locator('xpath=ancestor::button')).toHaveAttribute('aria-expanded', 'false');
  await rows.first().click();
  await expect(sheet.getByText('Pay sources')).toBeVisible();
  await expect(sheet.getByText('Levels.fyi').first()).toBeVisible();
  await expect(sheet.getByText(/This post: not listed/)).toBeVisible();
  await expect(sheet.getByText('as of 2026-01').first()).toBeVisible();
  await expect(sheet.getByText(/checked [A-Z][a-z]{2} \d{4}/).first()).toBeVisible();

  // Expand all opens every row; the sheet never scrolls sideways at a phone or a desktop width.
  await toggle('Expand all insights').click();
  await expect(sheet.locator('button[aria-expanded="true"] > span > b')).toHaveCount(8);
  await expect(toggle('Collapse all insights')).toBeVisible();
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    expect(await sheet.locator('[data-job-scroll]').evaluate((e) => e.scrollWidth <= e.clientWidth), `overflow at ${width}`).toBe(true);
  }
});
