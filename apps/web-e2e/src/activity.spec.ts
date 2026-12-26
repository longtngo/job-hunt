import { expect, test, type Page } from '@playwright/test';
import { noOverflow, jobBox, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

const day = (back: number) => { const d = new Date(); d.setDate(d.getDate() - back); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const event = (back: number, text: string) => ({ at: `${day(back)}T00:0${back % 10}:00`, kind: 'search', who: 'app', jobId: null, failed: false, applied: false, text, detail: null });
const picker = (page: Page, name: string) => page.locator(`button[title="${name}"]`);

// The Activity page on the fake AI and reader. Other specs share this API, so the job is told apart by its unique link:
// the fake reader gives every post the same name, and the row whose job link opens a dialog with our link is ours.
test('a link added shows in Activity: AI work, grouped by job, the job, and the phone width', async ({ page }) => {
  const url = `https://boards.greenhouse.io/activity-e2e/jobs/${Date.now()}`;
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Add jobs' }).first().click();
  await page.getByLabel('Job links').fill(url);
  await page.getByRole('button', { name: 'Check 1 link' }).click();
  await page.getByRole('button', { name: 'Add 1 new job' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('tab', { name: /^Activity/ }).click();
  const today = page.getByRole('region', { name: /^Today, / }); // rows count only inside today
  const rows = (text: string) => today.getByRole('listitem').filter({ has: page.getByText(text, { exact: true }) });
  const original = jobBox(page).getByRole('link', { name: 'Open post' });
  /** Opens each row's job until the job shown has our link: true when one does. */
  const ours = async (text: string) => {
    for (let i = 0, n = await rows(text).count(); i < n; i++) {
      await rows(text).nth(i).getByRole('button').click();
      const href = await original.getAttribute('href', { timeout: 10_000 }).catch(() => null);
      await page.goBack(); // the job opened where it is listed
      await expect(today).toBeVisible();
      if (href === url) return true;
    }
    return false;
  };

  await expect.poll(() => ours('Link added'), { timeout: 60_000 }).toBe(true);
  await expect(rows('Read the post')).toHaveCount(0); // AI work is hidden by default

  await picker(page, 'Kinds of event').click();
  await page.getByRole('menuitemcheckbox', { name: /^AI work/ }).click();
  await page.keyboard.press('Escape');
  await expect(picker(page, 'Kinds of event')).toBeFocused();
  await expect.poll(() => ours('Read the post'), { timeout: 60_000 }).toBe(true);

  // Which job a group is cannot be proven here (the fake reader names every job alike): the unit tests pin job grouping.
  await picker(page, 'Grouping').click();
  await page.getByRole('menuitemradio', { name: 'Grouped by job' }).click();
  await expect(page.getByRole('button').filter({ hasText: 'Last activity' }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Today, / })).toHaveCount(0);
  await picker(page, 'Grouping').click();
  await page.getByRole('menuitemradio', { name: 'Grouped by day' }).click();
  await expect(page.getByRole('heading', { name: /^Today, / })).toBeVisible();

  await page.setViewportSize({ width: 360, height: 800 });
  await expect(page.getByRole('button', { name: 'Filter and totals' })).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
});

// A year of days is 365 bars: on a phone the chart must still fit, with no gaps once there are more than 90 bars.
test('a one-year range of your own draws the per-day chart inside a phone screen, and dates the wrong way round are refused', async ({ page }) => {
  // The shared API holds only a few days, so the report is answered with events a year apart.
  await page.route('**/api/activity', (route) => route.fulfill({ json: { events: [event(0, 'Ran search now'), event(364, 'Ran search a year ago')] } }));
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/?tab=activity');
  await page.getByRole('button', { name: 'Filter and totals' }).click();
  await picker(page, 'Time range').click();
  await page.getByRole('menuitem', { name: 'Pick dates...' }).click();
  const box = page.getByRole('dialog', { name: 'Pick dates' });
  await box.getByLabel('From', { exact: true }).fill(day(1));
  await box.getByLabel('To', { exact: true }).fill(day(3));
  await box.getByRole('button', { name: 'Show' }).click();
  await expect(box.getByRole('alert')).toHaveText('The end date is before the start.');
  await box.getByLabel('From', { exact: true }).fill(day(365));
  await box.getByLabel('To', { exact: true }).fill(day(0));
  await box.getByRole('button', { name: 'Show' }).click();
  await expect(box).toHaveCount(0);
  await expect(picker(page, 'Time range')).toBeFocused();
  const chart = page.getByRole('img', { name: /^Events per day/ });
  expect(await chart.locator('[title]').count()).toBeGreaterThan(90);
  expect(await noOverflow(page)).toBe(true);
});

test.describe('on a phone, by touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('filters open and close, a sheet picks nothing under the finger, and Back closes the sheet, then the filters', async ({ page }) => {
    await page.route('**/api/activity', (route) => route.fulfill({ json: { events: [event(0, 'Ran search now'), event(1, 'Ran search before')] } }));
    await page.goto('/');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Activity/ }).tap();
    const toggle = page.getByRole('button', { name: 'Filter and totals' });
    await toggle.tap();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');

    for (const name of ['Time range', 'Kinds of event', 'Done by', 'Grouping']) {
      const before = await picker(page, name).textContent();
      await picker(page, name).tap();
      await expect(page.getByRole('menu', { name })).toBeVisible();
      await expect(picker(page, name)).toHaveText(before!); // the tap that opened it picked nothing
      await page.goBack();
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expect(toggle).toHaveAttribute('aria-expanded', 'true'); // Back took the sheet only
    }

    await picker(page, 'Done by').tap();
    await page.getByRole('menuitemradio', { name: 'By you' }).tap();
    await expect(page.getByText('Last 7 days, 0 events')).toBeVisible();
    await page.getByRole('button', { name: 'Show everything' }).tap();
    await expect(page.getByText('All time, 2 events')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Activity', level: 2 })).toBeFocused();

    await picker(page, 'Time range').tap();
    await page.getByRole('menuitem', { name: 'Pick dates...' }).tap();
    await expect(page.getByRole('dialog', { name: 'Pick dates' })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');

    await page.goBack();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page).toHaveURL(/tab=activity/);

    // Closed by its button, its history entry goes with it: the next Back leaves the page.
    await toggle.tap();
    await toggle.tap();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await page.goBack();
    await expect(page).not.toHaveURL(/tab=activity/);
  });

  test('a slow refusal is said, and Retry leaves focus on the page', async ({ page }) => {
    let refuse = true;
    await page.route('**/api/activity', async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.fulfill(refuse ? { status: 500, json: { message: 'no' } } : { json: { events: [event(0, 'Ran search now')] } });
    });
    await page.goto('/?tab=activity');
    await expect(page.getByRole('alert')).toContainText('Could not load your activity.', { timeout: 30_000 });
    refuse = false;
    await page.getByRole('button', { name: 'Retry' }).tap();
    await expect(page.getByText('Ran search now')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('heading', { name: 'Activity', level: 2 })).toBeFocused();
  });
});

// Back from a job: what was loaded is loaded, and the row that was opened has the focus and is on screen.
for (const [name, size, touch] of [['desktop', { width: 1280, height: 800 }, false], ['phone', { width: 390, height: 844 }, true]] as const) {
  test.describe(`back from a job, ${name}`, () => {
    test.use({ viewport: size, hasTouch: touch, isMobile: touch });
    test('lands on the row it was opened from', async ({ page }) => {
      const made = await page.request.post('/api/jobs/manual', { headers: { 'x-job-hunt': '1' }, data: { company: `Back ${name} ${Date.now()}`, title: 'Engineer', description: 'Company: Back\nBuild services.' } });
      const { created: { id } } = (await made.json()) as { created: { id: number } };
      const events = Array.from({ length: 130 }, (_, i) => ({ ...event(0, `Ran ${i}`), jobId: id }));
      await page.route('**/api/activity', (route) => route.fulfill({ json: { events } }));
      await page.goto('/?tab=activity');
      const press = (l: ReturnType<Page['locator']>) => (touch ? l.tap() : l.click());
      await press(page.getByRole('button', { name: 'Show 60 more' }));
      const row = page.getByRole('button', { name: /Ran 100 / });
      await press(row);
      await expect(jobBox(page).getByRole('heading').first()).toBeVisible();
      await page.goBack();
      await expect(page.getByRole('listitem')).toHaveCount(120);
      await expect(row).toBeFocused();
      await expect(row).toBeInViewport();
    });
  });
}

for (const scheme of ['light', 'dark'] as const) {
  test(`a pressed total reads at 4.5 to 1 or better, ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.route('**/api/activity', (route) => route.fulfill({ json: { events: [{ ...event(0, 'Ran search now'), failed: true }] } }));
    await page.goto('/?tab=activity');
    const tile = page.getByRole('group', { name: 'Show only' }).getByRole('button', { name: /Failures$/ });
    await tile.click();
    await expect(tile).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(0, 0);
    // The colours as painted, whatever space the tokens are written in; the lowest ratio of the tile's two texts against its fill.
    const lowest = () => tile.evaluate((el) => {
      const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const lum = (colour: string) => {
        c.fillStyle = colour;
        c.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...c.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const fill = lum(getComputedStyle(el).backgroundColor);
      return Math.min(...[...el.children].map((t) => { const x = lum(getComputedStyle(t).color); return (Math.max(x, fill) + 0.05) / (Math.min(x, fill) + 0.05); }));
    });
    await expect.poll(lowest).toBeGreaterThanOrEqual(4.5);
  });
}
