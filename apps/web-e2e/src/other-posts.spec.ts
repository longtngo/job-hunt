import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { detail, frames, job, noOverflow, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Other posts of the same opening, in a real browser: the fold's scroll position, the press guards and the widths need a layout engine.
const ADDED = 'https://www.linkedin.com/jobs/view/1';
const ASHBY = { urlKey: 'ashby', url: 'https://jobs.ashbyhq.com/acme/1', site: 'Ashby', title: null, employer: true };
const BOARD = { urlKey: 'board', url: 'https://remoterocketship.example.com/jobs/acme-1', site: 'remoterocketshipworldwidejobsaggregatorboard.example.com', title: 'Senior Staff Software Engineer, Distributed Infrastructure Platform (Remote, Europe and Africa)', employer: false };
const done = (items: object[] = [ASHBY, BOARD]) => ({ state: 'done', searchedAt: '2026-12-20T10:00:00.000Z', items });

/** One job at /?job=1, the API answered here; `cur.otherPosts` is what the detail says now, PATCH answers are held when `hold`. */
async function one(page: Page, otherPosts: object, { hold = false } = {}) {
  const j = job(1, 'Acme', { url: ADDED });
  const state = { otherPosts, patches: [] as object[] };
  // Enough above the section that the page scrolls on every screen; nothing much below it.
  const parse = { technologies: Array.from({ length: 150 }, (_, i) => `Technology ${i}`), benefits: [], description: 'Build things.' };
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/jobs/1/posts') {
      state.patches.push(route.request().postDataJSON());
      return hold ? undefined : route.fulfill({ json: {} });
    }
    if (path === '/api/jobs/1/run') {
      state.otherPosts = { state: 'loading', items: [] };
      return route.fulfill({ status: 202, json: {} });
    }
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: false, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs') return route.fulfill({ json: { jobs: [j], noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/jobs/1') return route.fulfill({ json: { ...detail(j), parse, otherPosts: state.otherPosts } });
    return route.fulfill({ json: [] });
  });
  await page.goto('/?job=1');
  await page.getByRole('tab', { name: /post/i }).click();
  return state;
}
const heading = (page: Page) => page.getByRole('heading', { name: /^Other posts of this job/ });
const fold = (page: Page) => heading(page).getByRole('button');
const notThis = (page: Page, site: string) => page.getByRole('button', { name: `Not this job: ${site}` });
const undo = (page: Page, site: string) => page.getByRole('button', { name: `Undo removing ${site}` });
const centre = async (l: ReturnType<typeof notThis>) => { const b = (await l.boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2] as const; };
/** Focus is somewhere, after Chromium has had its chance to drop it from a removed element. */
const focusKept = async (page: Page) => {
  await frames(page);
  expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
};

for (const [size, width, height] of [['a desktop', 1440, 600], ['a phone', 360, 640]] as const) {
  test(`on ${size}, folding at the end of the page keeps the heading where it is`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await one(page, done(Array.from({ length: 6 }, (_, i) => ({ ...ASHBY, urlKey: `p${i}`, url: `https://board${i}.example.com/jobs/1`, site: `Board ${i}`, employer: false }))));
    const top = () => heading(page).evaluate((e) => e.getBoundingClientRect().top);
    const toEnd = () => page.locator('[data-job-scroll]:visible').evaluate((e) => { e.scrollTop = e.scrollHeight; return e.scrollTop; });
    for (const open of ['true', 'false', 'true', 'false']) {
      expect(await toEnd(), 'the page scrolls').toBeGreaterThan(0);
      const before = await top();
      await page.waitForTimeout(400); // the fold holds a second pointer press
      await fold(page).click();
      await expect(fold(page)).toHaveAttribute('aria-expanded', open);
      expect(Math.abs((await top()) - before), `after ${open === 'true' ? 'opening' : 'folding'}`).toBeLessThanOrEqual(1);
    }
  });
}

test('× then a quick second press, by mouse and by keyboard, does not undo; focus never falls to the body', async ({ page }) => {
  await one(page, done());
  await fold(page).click();
  const x = notThis(page, 'Ashby'), back = undo(page, 'Ashby');
  const removed = page.getByRole('status').filter({ hasText: 'Ashby removed.' });
  // A first round teaches where Undo stands.
  await x.click();
  const spot = await centre(back);
  await page.waitForTimeout(400);
  await back.click();
  await expect(x).toBeFocused();
  await page.waitForTimeout(400);

  // By mouse: ×, then at once on the spot Undo has taken.
  const at = await centre(x);
  await page.mouse.click(...at);
  await focusKept(page);
  await page.mouse.click(...spot);
  await expect(removed).toBeVisible();
  await focusKept(page);
  await page.waitForTimeout(400);
  await page.mouse.click(...spot);
  await focusKept(page);
  await expect(x).toBeFocused();
  await expect(removed).toHaveCount(0);

  // By keyboard: Enter on ×, Enter again at once.
  await page.waitForTimeout(400);
  await x.press('Enter');
  await page.keyboard.press('Enter');
  await expect(removed).toBeVisible();
  await expect(back).toBeFocused();
  await focusKept(page);
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter');
  await expect(x).toBeFocused();
  await expect(removed).toHaveCount(0);
  // And Undo then × at once does not remove again.
  await page.keyboard.press('Enter');
  await focusKept(page);
  await expect(removed).toHaveCount(0);
});

test('Try again keeps focus on the heading', async ({ page }) => {
  const s = await one(page, { state: 'error', items: [] });
  await page.getByRole('button', { name: 'Try again' }).press('Enter');
  await expect(page.getByText('Looking for other posts…')).toBeVisible();
  await expect(heading(page)).toBeFocused();
  await focusKept(page);
  // The search ends: the page asks again by itself, and focus stays where it was.
  s.otherPosts = done();
  await expect(fold(page)).toContainText('2');
  await expect(heading(page)).toBeFocused();
});

test('Open post follows × and Undo without waiting for the server', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const s = await one(page, done(), { hold: true });
  await fold(page).click();
  const open = page.getByRole('toolbar').getByRole('link', { name: /^Open post/ });
  await expect(open).toHaveAccessibleName("Open post on Ashby (employer's site)");
  await expect(open).toHaveAttribute('href', ASHBY.url);
  await notThis(page, 'Ashby').click();
  await expect(open).toHaveAccessibleName('Open post on LinkedIn');
  await expect(open).toHaveAttribute('href', ADDED);
  await page.waitForTimeout(400);
  await undo(page, 'Ashby').click();
  await expect(open).toHaveAttribute('href', ASHBY.url);
  // The × is still unanswered, so the Undo waits behind it: nothing on screen came from the server.
  expect(s.patches).toEqual([{ urlKey: 'ashby', removed: true }]);
});

test.describe('at 360px by touch', () => {
  test.use({ hasTouch: true });
  test('a long site name, the employer tag and a long title do not overflow, and × is 44 px square', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await one(page, done([{ ...BOARD, employer: true }, ASHBY]));
    await fold(page).tap();
    const x = notThis(page, BOARD.site);
    await expect(x).toBeVisible();
    const box = (await x.boundingBox())!;
    expect([box.width, box.height]).toEqual([44, 44]);
    // Text that spills out of its box moves no element's edge, so the panel's own scroll width too.
    const spill = () => page.locator('[data-job-scroll]:visible').evaluate((e) => e.scrollWidth - e.clientWidth);
    expect(await noOverflow(page)).toBe(true);
    expect(await spill()).toBeLessThanOrEqual(0);
    await x.tap();
    await expect(page.getByRole('status').filter({ hasText: `${BOARD.site} removed.` })).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    expect(await spill()).toBeLessThanOrEqual(0);
  });
});

// The real API and the fake AI: the fake posts search lists the `Posts:` line, and the fake judge says they are this opening.
const H = { 'x-job-hunt': '1' };
const made: number[] = [];
const jobsNow = async (request: APIRequestContext) => ((await (await request.get('/api/jobs')).json()) as { jobs: { id: number; url: string; status: string; duplicateOf: { id: number } | null }[] }).jobs;
const add = async (request: APIRequestContext, url: string) => {
  expect((await request.post('/api/jobs', { headers: H, data: { urls: [url] } })).ok()).toBe(true);
  let id = 0;
  await expect.poll(async () => {
    const j = (await jobsNow(request)).find((o) => o.url === url);
    if (j && !id) made.push((id = j.id)); // at once: a failed wait below still archives it
    return j?.status;
  }, { timeout: 60_000 }).toMatch(/^(ingested|done)$/); // a confident copy can be added to its job at once
  return id;
};
// Archived jobs leave every list, so other specs do not count these.
test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
});

test('a job lists its other posts, the employer first, and adding one of them says whose post it is', async ({ page, request }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const n = `${Date.now().toString(36)}-${test.info().repeatEachIndex}`;
  const employer = `https://jobs.ashbyhq.com/acme-${n}/1`, board = `https://board.example/acme-${n}`;
  const id = await add(request, `https://acme.example/jobs/${n}`);
  const text = `Company: Acme ${n}\nTitle: Engineer\nBuild things.\nPosts: ${employer} ${board}`;
  expect((await request.post(`/api/jobs/${id}/source`, { headers: H, data: { text } })).ok()).toBe(true);

  await page.goto(`/?job=${id}`);
  await page.getByRole('tab', { name: /post/i }).click();
  await expect(fold(page)).toContainText('2', { timeout: 60_000 }); // the detail polls while the search runs
  await fold(page).click();
  const rows = page.locator('[data-other-posts] li');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Employer's site");
  await expect(rows.first().getByRole('link')).toHaveAttribute('href', employer);
  await expect(rows.nth(1).getByRole('link')).toHaveAttribute('href', board);

  // Sure enough (90%) that the link is this job's: adding it makes no second job, and says whose post it is.
  await page.goto('/');
  await page.getByRole('button', { name: 'Add jobs' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add jobs' });
  await dialog.getByRole('textbox', { name: 'Job links, one on each line' }).fill(board);
  await dialog.getByRole('button', { name: 'Check 1 link' }).click();
  await expect(dialog.getByRole('listitem')).toContainText(`Already a post of Engineer, Acme ${n} (`);
  expect((await jobsNow(request)).some((j) => j.url === board)).toBe(false);
});
