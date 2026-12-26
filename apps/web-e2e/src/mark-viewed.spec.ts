import { expect, test, type Page } from '@playwright/test';
import { frames, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Mark all viewed keeps keyboard focus: a browser drops focus to <body> when the focused button turns `disabled`, which jsdom does not model.
// The API is answered here (see focus.spec.ts), so the POST can fail or be held open.
const job = (id: number, o: object = {}) => ({
  id, url: `https://example.com/mark/${id}`, status: 'ingested', outcome: null, company: `Co${id}`, companySource: 'post', via: [], title: 'Engineer',
  workMode: 'Remote', location: 'Berlin', salary: null, salaryShort: null, techs: ['Go'], score: 9 - id / 10, stale: false, unscored: false, dealbreakerHit: false,
  statusChangedAt: '2026-11-01T10:00:00.000Z', roundCount: 0, why: 'Fits.', archived: false, isNew: true, byHand: false, ratedByYou: 0, scoreYours: false, researchSkipped: null, duplicateOf: null,
  followUpOn: null, followUpReason: null, ...o,
});

type Post = { status: number; hold?: Promise<void>; /** holds every GET of the list after the POST */ refetch?: Promise<void> };
async function serve(page: Page, post: Post) {
  let viewed = false;
  const posts: unknown[] = [];
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } }); // the shell polls it
    // The Applying tab's summary: nothing applying (the top bar reads its queue).
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs' && req.method() === 'GET') {
      if (viewed) await post.refetch;
      return route.fulfill({ json: { jobs: [1, 2, 3].map((i) => job(i, { isNew: !viewed })), noProfile: false, rejected: [], line: 5 } });
    }
    if (path === '/api/jobs/viewed') {
      posts.push(req.postDataJSON());
      await post.hold;
      if (post.status < 300) { viewed = true; return route.fulfill({ status: post.status, json: { marked: 3 } }); }
      return route.fulfill({ status: post.status, json: { message: 'boom' } });
    }
    return route.fulfill({ json: [] });
  });
  return posts;
}
const button = (page: Page) => page.getByRole('button', { name: 'Mark 3 new as seen' });

test.describe('Mark all viewed keeps focus', () => {
  test.beforeEach(({ page }) => page.setViewportSize({ width: 1280, height: 800 }));

  test('a failed POST leaves focus on the button and toasts', async ({ page }) => {
    let release!: () => void;
    await serve(page, { status: 500, hold: new Promise<void>((r) => { release = r; }) });
    await page.goto('/');
    await button(page).focus();
    await page.keyboard.press('Enter');
    await expect(button(page)).toBeDisabled();
    await frames(page);
    release();
    await expect(page.locator('[data-message-bar]')).toBeVisible();
    await expect(button(page)).not.toHaveAttribute('aria-disabled', 'true');
    await expect(button(page)).toBeFocused();
  });

  test('while the POST is pending focus stays on the button, and a second Enter posts nothing', async ({ page }) => {
    let release!: () => void;
    const posts = await serve(page, { status: 201, hold: new Promise<void>((r) => { release = r; }) });
    await page.goto('/');
    await button(page).focus();
    await page.keyboard.press('Enter');
    await expect(button(page)).toBeDisabled();
    await frames(page);
    await expect(button(page)).toBeFocused();
    await expect(button(page)).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Enter');
    release();
    await expect(button(page)).toHaveCount(0);
    expect(posts).toHaveLength(1);
  });

  test('between the POST landing and the list refetch, the button stays inert and a second Enter posts nothing', async ({ page }) => {
    let release!: () => void;
    const posts = await serve(page, { status: 201, refetch: new Promise<void>((r) => { release = r; }) });
    await page.goto('/');
    await button(page).focus();
    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/jobs/viewed');
    const refetching = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/jobs' && r.method() === 'GET');
    await page.keyboard.press('Enter');
    await answered;
    await refetching; // the POST has landed and the list is refetching (held)
    await frames(page);
    await expect(button(page)).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Enter');
    await frames(page);
    release();
    await expect(button(page)).toHaveCount(0);
    expect(posts).toHaveLength(1);
  });

  test('at 360px the button is a 40 px touch target', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await serve(page, { status: 201 });
    await page.goto('/');
    expect((await button(page).boundingBox())!.height).toBeGreaterThanOrEqual(40);
  });

  test('once the marks land the button goes and focus is on the To decide heading', async ({ page }) => {
    await serve(page, { status: 201 });
    await page.goto('/');
    await button(page).focus();
    await page.keyboard.press('Enter');
    await expect(button(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'To decide' })).toBeFocused();
  });
});
