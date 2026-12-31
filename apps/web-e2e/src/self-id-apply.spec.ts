import { expect, test, type APIRequestContext } from '@playwright/test';
import { patientMenus } from './support';

// Settings, Application answers, "Voluntary questions": what only a layout engine can answer. It writes the profile, so it is in the
// shared-profile project by its name.
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 60_000 };
const SW = 'Fill these questions for me';
const stored = async (request: APIRequestContext) => ((await (await request.get('/api/profile')).json()) as { apply: { fillSelfId?: boolean } }).apply.fillSelfId;

test.beforeEach(async ({ page, request }) => {
  await patientMenus(page);
  expect((await request.post('/api/apply/enabled', { headers: H, data: { enabled: true } })).ok()).toBe(true);
});
test.afterEach(async ({ request }) => {
  expect((await request.patch('/api/profile', { headers: H, data: { apply: { fillSelfId: null, transgender: null } } })).ok()).toBe(true);
  expect((await request.post('/api/apply/enabled', { headers: H, data: { enabled: false } })).ok()).toBe(true);
});

test('a focused last row is never under the Save bar, and the switch saves', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/?tab=settings&section=apply');
  const select = page.getByRole('combobox', { name: 'Transgender' });
  await select.selectOption('No', WAIT);
  const bar = page.getByRole('region', { name: 'Unsaved changes' });
  await expect(bar).toBeVisible();
  // Put the row behind the bar, as scrolling leaves it, then give it the keyboard.
  await select.evaluate((el: HTMLSelectElement) => {
    el.blur();
    let pane = el.parentElement!;
    while (!/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement!;
    pane.scrollTop += el.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom;
  });
  const bottom = async () => { const b = (await select.boundingBox())!; return b.y + b.height; };
  expect(await bottom()).toBeGreaterThan((await bar.boundingBox())!.y);
  await select.focus();
  expect(await bottom()).toBeLessThanOrEqual((await bar.boundingBox())!.y);

  const sw = page.getByRole('switch', { name: SW });
  await sw.click();
  await expect.poll(() => stored(request), WAIT).toBe(true);
  await expect(sw).toBeChecked();
});

test('below 480 px each list takes the line under its name, and the switch stays beside its own', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/?tab=settings&section=apply');
  const select = page.getByRole('combobox', { name: 'Transgender' });
  await expect(select).toBeVisible(WAIT);
  const box = async (l: ReturnType<typeof page.locator>) => (await l.boundingBox())!;
  const name = await box(page.locator('label[for="apply-transgender"]'));
  const list = await box(select);
  expect(list.y).toBeGreaterThanOrEqual(name.y + name.height);
  expect(list.x).toBeCloseTo(name.x, 0);
  const sw = page.getByRole('switch', { name: SW });
  const label = await box(page.locator('label[for="apply-fillSelfId"]'));
  expect((await box(sw)).x).toBeGreaterThan(label.x + label.width);
  // The row's height is the same off and on.
  const row = sw.locator('xpath=ancestor::div[contains(@class,"border-b")][1]');
  const off = (await box(row)).height;
  await sw.click();
  await expect(sw).toBeChecked();
  await expect(page.getByText('Fills them in Apply for me and the extension.')).toBeVisible();
  expect((await box(row)).height).toBe(off);
});

// Compact layout: the settings pane does not scroll itself, so the padding has to land on whatever does.
test('at 390 px no list reached by Tab is under the Save bar, with and without its error', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.route('**/api/profile', (r) => (r.request().method() === 'PATCH' ? r.fulfill({ status: 500, json: { message: 'Nothing was saved.' } }) : r.fallback()));
  await page.goto('/?tab=settings&section=apply');
  await page.getByRole('combobox', { name: 'Gender', exact: true }).selectOption('Male', WAIT);
  const bar = page.getByRole('region', { name: 'Unsaved changes' });
  await expect(bar).toBeVisible();

  const tabThrough = async () => {
    // From the switch with the section's top at the top, so each later list arrives from below, where the bar is.
    await page.getByRole('switch', { name: SW }).evaluate((el: HTMLElement) => { el.scrollIntoView({ block: 'start' }); el.focus({ preventScroll: true }); });
    for (const name of ['Gender', 'Race / ethnicity', 'Veteran status', 'Disability status', 'Hispanic or Latino', 'Pronouns', 'Sexual orientation', 'Transgender']) {
      await page.keyboard.press('Tab');
      const list = page.getByRole('combobox', { name, exact: true });
      await expect(list).toBeFocused();
      const b = (await list.boundingBox())!;
      expect(b.y + b.height, name).toBeLessThanOrEqual((await bar.boundingBox())!.y);
    }
  };
  await tabThrough();
  const short = (await bar.boundingBox())!.height;
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(bar.getByRole('alert')).toBeVisible();
  await tabThrough();
  // Tab may centre a list, clear of any padding. So also leave one just above where the bar WITHOUT its error began, then focus it.
  const list = page.getByRole('combobox', { name: 'Pronouns', exact: true });
  await list.evaluate((el: HTMLSelectElement, above) => {
    el.blur();
    let pane = el.parentElement!;
    while (!/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement!;
    pane.scrollTop += el.getBoundingClientRect().bottom - (pane.getBoundingClientRect().bottom - above);
  }, short + 8);
  const bottom = async () => { const b = (await list.boundingBox())!; return b.y + b.height; };
  expect(await bottom()).toBeGreaterThan((await bar.boundingBox())!.y);
  await list.focus();
  expect(await bottom()).toBeLessThanOrEqual((await bar.boundingBox())!.y);
});
