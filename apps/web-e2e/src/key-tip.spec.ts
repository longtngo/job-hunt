import { expect, test, type Locator, type Page } from '@playwright/test';
import { detail, job, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The API is answered here (see board-polish.spec.ts), so a real browser measures the tooltip on a known job: two of them, one to
// decide, so the bar's previous and next are there too. The tooltip is portalled to the body, so every check reads it from the page.
const TWO = [job(1, 'Acme', { location: 'Austin, TX' }), job(2, 'Beta', { location: 'Austin, TX' })];
async function serve(page: Page, jobs: ReturnType<typeof job>[] = TWO) {
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/jobs' && route.request().method() === 'GET') return route.fulfill({ json: { jobs, noProfile: false, rejected: [], line: 5 } });
    const one = path.match(/^\/api\/jobs\/(\d+)$/);
    if (one && route.request().method() === 'GET') return route.fulfill({ json: detail(jobs.find((j) => j.id === Number(one[1])) ?? jobs[0]) });
    if (/^\/api\/jobs\/\d+\/chat$/.test(path)) return route.fulfill({ json: { messages: [], busy: false, sources: [], earlier: [] } });
    return route.fulfill({ json: [] });
  });
}

const tip = (page: Page) => page.locator('[role="tooltip"]');
const box = async (l: Locator) => (await l.boundingBox())!;

/** Gone: with the pointer off the button and nothing to take its place. */
async function closed(page: Page) {
  await expect(tip(page)).toHaveCount(0);
}

/**
 * What a person sees: the whole tooltip on the screen, its key chip at least 22 px, and no other button of `of` under it. Measured in
 * the browser, because a width cap and a flip are the layout engine's answer, not arithmetic.
 */
async function fits(page: Page, from: Locator, of: Locator) {
  const t = await box(tip(page));
  const vp = page.viewportSize()!;
  const out: string[] = [];
  if (t.x < 0 || t.y < 0 || t.x + t.width > vp.width + 0.5 || t.y + t.height > vp.height + 0.5) {
    out.push(`off screen ${Math.round(t.x)},${Math.round(t.y)} ${Math.round(t.width)}x${Math.round(t.height)}`);
  }
  if (t.width > 261) out.push(`wider than 260 px: ${Math.round(t.width)}`);
  const kbd = await box(tip(page).locator('kbd'));
  if (kbd.width < 22 || kbd.height < 22) out.push(`key chip ${Math.round(kbd.width)}x${Math.round(kbd.height)}`);
  const me = await box(from);
  for (const o of await of.all()) {
    if (!(await o.isVisible())) continue;
    const b = await box(o);
    if (Math.abs(b.x - me.x) < 0.5 && Math.abs(b.y - me.y) < 0.5 && Math.abs(b.width - me.width) < 0.5) continue; // the button itself
    if (b.x < t.x + t.width - 0.5 && t.x < b.x + b.width - 0.5 && b.y < t.y + t.height - 0.5 && t.y < b.y + b.height - 0.5) {
      out.push(`covers ${(await o.getAttribute('aria-label')) ?? (await o.textContent())?.trim()}`);
    }
  }
  return out;
}

/** The tooltip says what the button does and by which key, in words and not in a `title`. */
const says = async (page: Page, name: string, does: string, key: string) => {
  await expect(tip(page)).toBeVisible();
  await expect(tip(page).locator('kbd')).toHaveText(key);
  await expect(tip(page)).toContainText(name);
  await expect(tip(page)).toContainText(does);
};

for (const [width, height] of [[390, 844], [1280, 800]] as const) {
  test(`at ${width}px the row's Pass and the bar's Pass each say what they do, and cover nothing of their own row`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await serve(page);
    await page.goto('/');
    const row = page.locator('article[data-job-id="1"]');
    await expect(row).toBeVisible();
    const rowPass = row.getByRole('button', { name: /^Pass/ });
    // On a phone no job is open until its row is taken, so P acts on the row only while the row is where the focus is. A wide screen
    // has the pane beside the list already open on this job, so the key is there either way.
    if (width < 840) await rowPass.focus();

    await rowPass.hover();
    await says(page, 'Pass', 'Moves this job to Done.', 'P');
    expect(await fits(page, rowPass, row.locator('button'))).toEqual([]);

    // Escape closes the tooltip and nothing else. It has to go before the row is taken: on a phone the tooltip lies over the middle of
    // the row, and a press there lands on it, not on the row.
    await page.keyboard.press('Escape');
    await closed(page);

    // A phone shows the job as a page of its own once its row is taken.
    if (width < 840) {
      await row.click();
      await expect(page.locator('[data-job-host]')).toBeVisible();
    }
    const barPass = page.getByRole('button', { name: 'Pass', exact: true });
    await expect(barPass).toBeVisible();
    await barPass.hover();
    await says(page, 'Pass', 'Moves this job to Done.', 'P');
    expect(await fits(page, barPass, page.locator('[data-job-host] [role="toolbar"] button, [data-job-host] [role="toolbar"] a'))).toEqual([]);
  });
}

test('the keyboard gets it at once, with no wait under the mouse', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await serve(page);
  await page.goto('/');
  const barPass = page.getByRole('button', { name: 'Pass', exact: true });
  await expect(barPass).toBeVisible();
  // A key first, so the focus that lands is the keyboard's: the page's own focus on load draws nothing.
  await page.keyboard.press('Tab');
  await barPass.focus();
  // Within 200 ms, which is before the mouse's 400 ms wait could have run.
  await expect(tip(page)).toBeVisible({ timeout: 200 });
  await says(page, 'Pass', 'Moves this job to Done.', 'P');
  await page.keyboard.press('Escape');
  await closed(page);
});

for (const [width, height] of [[390, 844], [1280, 800]] as const) {
  test(`at ${width}px and 200% text with a long name, the tooltip is still whole and covers nothing`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const long = 'A very long company name that will not fit';
    await serve(page, [job(1, long, { location: 'Austin, TX' })]);
    await page.addStyleTag({ content: 'html { font-size: 200% }' });
    await page.goto('/');
    const row = page.locator('article[data-job-id="1"]');
    await expect(row).toBeVisible();
    const rowPass = row.getByRole('button', { name: /^Pass/ });
    if (width < 840) await rowPass.focus(); // as above: on a phone the row's own key needs the row focused
    await rowPass.hover();
    await says(page, 'Pass', 'Moves this job to Done.', 'P');
    expect(await fits(page, rowPass, row.locator('button'))).toEqual([]);
  });
}