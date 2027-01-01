import { expect, test } from '@playwright/test';
import { noOverflow, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

test('at 360 px the Labs card fits with no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/?tab=settings&section=labs');
  await expect(page.getByRole('heading', { name: /^Optimized resumes/ })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('switch')).toHaveCount(1);
  expect(await noOverflow(page)).toBe(true);
});
