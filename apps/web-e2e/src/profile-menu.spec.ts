import { expect, test, type Page } from '@playwright/test';
import { openSettings, settingsPage, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

const DARK = 'rgb(17, 22, 21)';
const LIGHT = 'rgb(244, 246, 245)';
const bodyBg = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const isDark = (page: Page) => page.evaluate(() => document.documentElement.classList.contains('dark'));
const trigger = (page: Page) => page.getByRole('button', { name: /^Profile menu/ });
const theme = (page: Page, name: string) => page.getByRole('group', { name: 'Theme' }).getByRole('menuitemradio', { name });
const record = (page: Page) => page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { (window as any).__darkAtDcl = document.documentElement.classList.contains('dark'); }));

test('profile menu: dark choice applies at once, keeps the menu open, survives reload', async ({ page }) => {
  await page.goto('/');
  await trigger(page).click();
  await theme(page, 'Dark').click();
  await expect.poll(() => isDark(page)).toBe(true);
  expect(await bodyBg(page)).toBe(DARK);
  await expect(page.getByRole('menuitem', { name: 'Profile & settings' })).toBeVisible();

  await page.reload();
  expect(await isDark(page)).toBe(true);
  await trigger(page).click();
  await expect(theme(page, 'Dark')).toHaveAttribute('aria-checked', 'true');

  await theme(page, 'Light').click();
  await expect.poll(() => isDark(page)).toBe(false);
  expect(await bodyBg(page)).toBe(LIGHT);
});

test('profile menu: a stored dark choice is applied before first paint', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
  await record(page);
  await page.goto('/');
  expect(await page.evaluate(() => (window as any).__darkAtDcl)).toBe(true);
});

test('profile menu: System follows the computer', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await record(page);
  await page.goto('/');
  expect(await page.evaluate(() => (window as any).__darkAtDcl)).toBe(true);
  expect(await isDark(page)).toBe(true);
  await trigger(page).click();
  await expect(theme(page, 'System')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');

  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => isDark(page)).toBe(false);
});

test('profile menu: Profile & settings and Integrations open their Settings pages', async ({ page }) => {
  await page.goto('/');
  await openSettings(page, 'Accounts');
  await expect(settingsPage(page, 'Accounts')).toHaveAttribute('aria-current', 'page');
  await openSettings(page);
  await expect(settingsPage(page, 'Resume and preferences')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByLabel('Home city')).toBeVisible();
});
