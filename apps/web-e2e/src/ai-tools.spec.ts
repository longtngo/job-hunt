import { expect, test } from '@playwright/test';
import { noOverflow, openSettings } from './support';

test('AI tools: add Reports, tick it for essays, turn it off, remove it', async ({ page }) => {
  await page.goto('/');
  await openSettings(page);
  await page.getByRole('tab', { name: 'AI tools' }).click();
  await expect(page.getByText('No MCP servers yet', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Add server' }).click();
  await expect(page.getByLabel(/^Custom MCP server/)).toBeDisabled();
  await expect(page.getByText('Turned off on this server. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow it.')).toBeVisible();
  await page.getByLabel(/^Reports/).check();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByLabel('atlas')).toBeChecked();
  await expect(page.getByLabel('job-hunt')).toBeChecked();
  await expect(page.getByText('atlas').locator('..').getByText('1 file')).toBeVisible();
  await expect(page.getByText('job-hunt').locator('..').getByText('1 file')).toBeVisible();
  await page.getByRole('button', { name: 'Test and add' }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Connected · 3 tools' })).toBeVisible();
  const essay = page.getByLabel('Essay drafts may use Reports');
  await expect(essay).toBeChecked();

  // 390 px: nothing scrolls sideways. Measured in the browser, the document and the active panel.
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect(await noOverflow(page)).toBe(true);
  // The folder list itself: a long name (a work folder, so it shows its label) wraps; the list does not scroll sideways and the label and count stay inside it.
  await page.getByText(/^Folders it may read/).click();
  const list = page.getByTestId('folder-list');
  await expect(list.getByText('uniuni_api_business_application')).toBeVisible();
  expect(await list.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  const row = list.locator('label', { hasText: 'uniuni_api_business_application' });
  for (const part of [row.getByText('· work'), row.getByText('1 file')]) {
    const [p, l] = await Promise.all([part.boundingBox(), list.boundingBox()]);
    expect(p!.x + p!.width).toBeLessThanOrEqual(l!.x + l!.width);
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.getByRole('switch', { name: 'Reports' }).click();
  await expect(page.getByText('Off: not offered to any feature, nothing is started.')).toBeVisible();
  await expect(essay).toBeDisabled();

  await page.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('No MCP servers yet', { exact: true })).toBeVisible();
});
