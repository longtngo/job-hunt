import { expect, test, type Page } from '@playwright/test';
import { contrast, detail, jobBox, job, noOverflow } from './support';

// The API is answered here (see mark-viewed.spec.ts), so the layout is measured on known jobs.
async function serve(page: Page, jobs: object[], apply: object = {}) {
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0, ...apply } });
    if (path === '/api/jobs' && route.request().method() === 'GET') return route.fulfill({ json: { jobs, noProfile: false, rejected: [], line: 5 } });
    return route.fulfill({ json: [] });
  });
}
// ponytail: the grey badge's background is translucent (oklab, alpha .1) and contrast() refuses those; this paints each colour on a
// canvas to get sRGB, laying the badge over the tab list's solid colour. Ceiling: one tab list backdrop; upgrade path: teach support.ts
// contrast() to composite translucent backgrounds if a second spec needs it.
const greyContrast = (loc: ReturnType<Page['locator']>) => loc.evaluate((el) => {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const px = (c: string, under?: number[]) => {
    ctx.clearRect(0, 0, 1, 1);
    if (under) { ctx.fillStyle = `rgb(${under})`; ctx.fillRect(0, 0, 1, 1); }
    ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const lum = (v: number[]) => { const [r, g, b] = v.map((x) => { const s = x / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  let under: number[] | undefined;
  for (let e = el.parentElement; e && !under; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; const v = px(c); if (c !== 'rgba(0, 0, 0, 0)' && px(c, [1, 2, 3]).join() === v.join()) under = v; }
  const bg = px(getComputedStyle(el).backgroundColor, under ?? [255, 255, 255]);
  const [a, b] = [lum(px(getComputedStyle(el).color, bg)), lum(bg)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
});
const box = async (l: ReturnType<Page['locator']>) => (await l.boundingBox())!;

test.describe('Inbox row', () => {
  const long = 'A very long job title that will not fit on one line of a narrow list, '.repeat(3);
  for (const [width, height, icon] of [[1440, 900, 36], [340, 800, 44]]) {
    test(`three one-line lines, and two ${icon}px icons at the end, at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await serve(page, [job(1, 'Acme', { title: long })]);
      await page.goto('/');
      const row = page.locator('article[data-job-id="1"]');
      const title = row.getByText('A very long');
      expect((await box(title)).height).toBeLessThanOrEqual(21);
      await expect(title).toHaveAttribute('title', long);
      const [r, pass, chat] = [await box(row), await box(row.getByRole('button', { name: /^Pass/ })), await box(row.getByRole('button', { name: /^Side chat/ }))];
      expect([pass.height, chat.height]).toEqual([icon, icon]);
      expect(pass.x).toBe(chat.x);
      expect(r.x + r.width - pass.x - pass.width).toBeLessThanOrEqual(16);
      expect(await noOverflow(page)).toBe(true);
    });
  }
});

test('Board: empty columns start open; a column title folds it to a strip, remembered after reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serve(page, [job(1, 'Acme', { status: 'applied' })]);
  await page.goto('/?tab=board');
  const applied = page.getByRole('region', { name: 'Applied' });
  const screening = page.getByRole('region', { name: 'Screening' });
  await expect(screening.getByText('Nothing here.')).toBeVisible();
  // The column with cards takes the width the empty ones leave.
  expect((await box(applied)).width).toBeGreaterThan(3 * (await box(screening)).width);
  const fold = applied.getByRole('button', { name: /^Applied\s*\d/ });
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  await fold.click();
  await expect(applied).toHaveAttribute('data-collapsed', 'true');
  expect((await box(applied)).width).toBeLessThanOrEqual(48);
  await page.reload();
  await expect(applied).toHaveAttribute('data-collapsed', 'true');
  await page.getByRole('button', { name: /^Open Applied/ }).click();
  await expect(applied).not.toHaveAttribute('data-collapsed');
  expect(await noOverflow(page)).toBe(true);
});

test.describe('Board on a phone, by finger', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('one list at a time, chosen by stage buttons with counts; a job opens over it and Back returns to that list', async ({ page }) => {
    const acme = job(1, 'Acme', { status: 'applied' });
    const beta = job(2, 'Beta', { status: 'screening' });
    await serve(page, [acme, beta, job(3, 'Gone', { status: 'done', outcome: 'Rejected', ended: 'rejected' }), job(4, 'Fresh')]);
    await page.route('**/api/jobs/2', (route) => route.fulfill({ json: detail(beta) }));
    await page.goto('/?tab=board');
    const stages = page.getByRole('group', { name: 'Stage' });
    const button = (name: RegExp) => stages.getByRole('button', { name });
    await expect(button(/^Applied 1$/)).toHaveAttribute('aria-pressed', 'true');
    await expect(button(/^Finished 1$/)).toBeVisible();
    for (const b of await stages.getByRole('button').all()) expect((await box(b)).height).toBeGreaterThanOrEqual(44);
    await expect(page.getByRole('article')).toHaveCount(1); // the undecided job is not on the Board

    await button(/^Screening 1$/).tap();
    const row = page.getByRole('article').filter({ hasText: 'Beta' });
    await expect(row).toBeVisible();
    await expect(page).toHaveURL(/stage=screening/);
    await page.reload();
    await expect(button(/^Screening 1$/)).toHaveAttribute('aria-pressed', 'true');

    await row.tap({ position: { x: 8, y: 8 } });
    await expect(jobBox(page).getByRole('tablist', { name: 'About this job' })).toBeVisible();
    await page.locator('[data-job-view]').getByRole('button', { name: 'Board' }).tap();
    await expect(button(/^Screening 1$/)).toHaveAttribute('aria-pressed', 'true');
    await expect(row).toBeVisible();

    await button(/^Finished 1$/).tap();
    await expect(page.getByRole('article').filter({ hasText: 'Gone' })).toContainText('Rejected');
    await button(/^Offered 0$/).tap();
    await expect(page.getByRole('heading', { name: 'Nothing in Offered' })).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
  });
});

test('Tabs: the Inbox says its new jobs in blue, legible light and dark; Applying is amber when a run needs you', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serve(page, [job(1, 'Acme', { isNew: true }), job(2, 'Beta')], { queue: [{ jobId: 1 }], needsYou: 1 });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto('/');
    const inbox = page.getByRole('tab', { name: /^Inbox/ });
    await expect(inbox).toHaveAccessibleName(/^Inbox 2 1 new$/);
    const pill = inbox.getByText('1 new');
    const [bg, token] = await pill.evaluate((el) => {
      const p = document.createElement('i');
      p.style.background = 'var(--new-soft)';
      document.body.append(p);
      const t = getComputedStyle(p).backgroundColor;
      p.remove();
      return [getComputedStyle(el).backgroundColor, t];
    });
    expect(bg, colorScheme).toBe(token);
    expect(await contrast(pill), colorScheme).toBeGreaterThanOrEqual(4.5);
    const applying = page.getByRole('tab', { name: /^Applying/ });
    await expect(applying).toHaveAccessibleName(/^Applying 1 ?, 1 needs you$/);
    expect(await contrast(applying.locator('[class*="bg-mid-soft"]')), colorScheme).toBeGreaterThanOrEqual(4.5);
  }
});

// Applying's grey badge sits on the active tab (background) and on an inactive one (the list's muted colour): both must read.
test('Tabs: the grey count badge reaches 4.5 contrast on an active and an inactive tab', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serve(page, [job(1, 'Acme'), job(2, 'Beta')], { queue: [{ jobId: 1 }] }); // Applying's badge is grey too (nothing needs you)
  await page.goto('/');
  const applying = page.getByRole('tab', { name: /^Applying/ });
  const grey = applying.locator('[class*="bg-foreground/10"]');
  await expect(grey).toHaveText('1');
  expect(await greyContrast(grey)).toBeGreaterThanOrEqual(4.5); // inactive
  await applying.click();
  await expect(applying).toHaveAttribute('aria-selected', 'true');
  expect(await greyContrast(grey)).toBeGreaterThanOrEqual(4.5); // active
});
