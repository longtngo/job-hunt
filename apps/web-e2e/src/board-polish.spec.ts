import { expect, test, type Page } from '@playwright/test';
import { contrast, detail, frames, jobBox, job, noOverflow, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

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
      const [r, pass, chat] = [await box(row), await box(row.getByRole('button', { name: /^Pass/ })), await box(row.getByRole('button', { name: /^Ask about/ }))];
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

// A phone's Board list draws the Inbox's rows: their `sr-only` age words must not stretch the page (see rejected.spec.ts).
test('at 360x740: a long Board list does not make the page scroll', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await serve(page, Array.from({ length: 24 }, (_, i) => job(i + 1, `Co${i + 1}`, { status: 'applied' })));
  await page.goto('/?tab=board&stage=applied');
  await expect(page.getByRole('article').getByText(/added \d+ days ago/)).toHaveCount(24);
  expect(await page.evaluate(() => document.scrollingElement!.scrollHeight)).toBeLessThanOrEqual(740);
});

test('Board: a card dropped on a folded column moves there', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const jobs = [job(1, 'Acme', { status: 'applied' })];
  const sent: string[] = [];
  await serve(page, jobs);
  await page.route('**/api/jobs/1/status', (route) => {
    sent.push(route.request().postDataJSON().status);
    jobs[0].status = sent[0];
    return route.fulfill({ json: { eventId: 1 } });
  });
  await page.goto('/?tab=board');
  const screening = page.getByRole('region', { name: 'Screening' });
  await screening.getByRole('button', { name: /^Screening/ }).click();
  await expect(screening).toHaveAttribute('data-collapsed', 'true');
  const [a, b] = [await box(page.locator('article[data-job-id="1"]')), await box(screening)];
  await page.mouse.move(a.x + 40, a.y + 20);
  await page.mouse.down();
  await page.mouse.move(a.x + 60, a.y + 40, { steps: 5 });
  await page.mouse.move(b.x + b.width / 2, b.y + 60, { steps: 15 });
  await page.mouse.up();
  await expect.poll(() => sent).toEqual(['screening']);
  await expect(page.getByRole('button', { name: /^Open Screening, 1 job/ })).toBeVisible();
});

test('Board: the open card\'s grey text reads at 4.5 or more', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const acme = job(1, 'Acme', { status: 'applied' });
  await serve(page, [acme]);
  await page.route('**/api/jobs/1', (route) => route.fulfill({ json: detail(acme) }));
  await page.goto('/?tab=board&job=1');
  const card = page.locator('article[data-job-id="1"]');
  await expect(card).toHaveAttribute('aria-current', 'true');
  expect(await contrast(card.getByText('Berlin'))).toBeGreaterThanOrEqual(4.5);
});

test.describe('Board on a phone, the follow-up bell by finger', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('moving an overdue follow-up leaves focus on its row, not on nothing', async ({ page }) => {
    const acme = job(1, 'Acme', { status: 'applied', followUpOn: '2026-01-01' });
    await serve(page, [acme]);
    await page.route('**/api/jobs/1', (route) => {
      Object.assign(acme, route.request().postDataJSON());
      return route.fulfill({ json: detail(acme) });
    });
    await page.goto('/?tab=board');
    await page.getByRole('button', { name: /^Follow up with Acme/ }).tap();
    await page.getByRole('menuitem', { name: /^In 1 week/ }).tap();
    await expect(page.getByRole('button', { name: /^Follow up with Acme/ })).toHaveCount(0);
    await expect(page.locator('article[data-job-id="1"]')).toBeFocused();
  });
});

test.describe('Board on a tablet, by finger', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });

  test('a swipe on the cards scrolls the column; press and hold, then move, drags', async ({ page }) => {
    const jobs = Array.from({ length: 25 }, (_, i) => job(i + 1, `Co${i + 1}`, { status: 'applied', score: 9 - i / 10 }));
    const sent: string[] = [];
    await serve(page, jobs);
    await page.route('**/api/jobs/*/status', (route) => { sent.push(route.request().postDataJSON().status); return route.fulfill({ json: { eventId: 1 } }); });
    await page.goto('/?tab=board');
    const list = page.getByRole('region', { name: 'Applied' }).getByRole('list');
    const first = page.locator('article[data-job-id="1"]');
    await expect(first).toBeVisible();
    const cdp = await page.context().newCDPSession(page);
    const finger = async (from: { x: number; y: number }, to: { x: number; y: number }, hold: number) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
      if (hold) await page.waitForTimeout(hold);
      for (let i = 1; i <= 12; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * i) / 12, y: from.y + ((to.y - from.y) * i) / 12 }] });
        await frames(page);
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const l = await box(list);
    await finger({ x: l.x + 60, y: l.y + l.height - 60 }, { x: l.x + 60, y: l.y + 40 }, 0);
    await expect.poll(() => list.evaluate((e) => e.scrollTop)).toBeGreaterThan(100);
    expect(sent).toEqual([]);

    await list.evaluate((e) => e.scrollTo(0, 0));
    await page.waitForTimeout(500); // the swipe's own momentum
    await list.evaluate((e) => e.scrollTo(0, 0));
    const [a, b] = [await box(first), await box(page.getByRole('region', { name: 'Screening' }))];
    await finger({ x: a.x + 40, y: a.y + 20 }, { x: b.x + b.width / 2, y: b.y + 60 }, 400);
    await expect.poll(() => sent).toEqual(['screening']);
  });
});

test('Tabs: the Inbox marks new jobs with a blue dot, its count legible light and dark; Applying is amber when a run needs you', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serve(page, [job(1, 'Acme', { isNew: true }), job(2, 'Beta')], { queue: [{ jobId: 1 }], needsYou: 1 });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto('/');
    const inbox = page.getByRole('tab', { name: /^Inbox/ });
    await expect(inbox).toHaveAccessibleName(/^Inbox 2 ?1 new$/);
    const [bg, token] = await inbox.getByTitle('1 new').evaluate((el) => {
      const p = document.createElement('i');
      p.style.background = 'var(--new)';
      document.body.append(p);
      const t = getComputedStyle(p).backgroundColor;
      p.remove();
      return [getComputedStyle(el).backgroundColor, t];
    });
    expect(bg, colorScheme).toBe(token);
    expect(await contrast(inbox.locator('[data-slot="count-bubble"]')), colorScheme).toBeGreaterThanOrEqual(4.5);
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
