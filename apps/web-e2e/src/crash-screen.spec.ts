import { expect, test, type Page } from '@playwright/test';
import { patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Only a real browser shows these two: Chrome blurs the focused button of a screen that a mouse click caused, and a layout engine
// decides whether a long stack fits a phone. The API is answered here: a search without `adapters` is what an old bundle's data looks
// like to the new code, and the Searches tab crashes on it.
// This depends on a real gap (SearchesPage reads `adapters` unguarded): if Searches is hardened against it, this spec needs a new crash trigger.
async function crash(page: Page) {
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/jobs') return route.fulfill({ json: { jobs: [], noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/searches') return route.fulfill({ json: { searches: [{ id: 1, name: 'Old shape', running: false, last: null }] } });
    return route.fulfill({ json: {} });
  });
  await page.goto('/');
  // A tab on a desktop, a button of the bottom bar on a phone.
  await page.getByRole('tab', { name: /^Searches/ }).or(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Searches/ })).click();
  await page.getByRole('alert').waitFor();
}

test.describe('crash screen', () => {
  test('after a click into the crash, Reload keeps focus', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await crash(page);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 300))); // Chrome's blur arrives about 2 ms after the commit; sit past it
    await expect(page.getByRole('button', { name: 'Reload' })).toBeFocused();
  });

  test('at 360 px with Details open nothing is wider than the window', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await crash(page);
    // The card spans the window less 16 px of padding a side, closed or open: w-full and px-4 both show here.
    const card = () => page.getByRole('alert').evaluate((a) => a.parentElement?.getBoundingClientRect().width);
    expect(await card()).toBe(328);
    await page.getByText('Details').click();
    await expect(page.locator('pre')).toBeVisible();
    expect(await page.evaluate(() => ({ s: document.documentElement.scrollWidth, w: window.innerWidth }))).toEqual({ s: 360, w: 360 });
    expect(await card()).toBe(328);
    expect(await page.locator('pre').evaluate((p) => p.scrollWidth <= p.clientWidth)).toBe(true);
  });
});
