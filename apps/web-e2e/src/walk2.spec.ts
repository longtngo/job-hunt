import { expect, test, type Locator, type Page } from '@playwright/test';
import { contrast, detail, frames, job, openSettings, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Defects found walking the app (2026-11-29). Writes are answered here and held open, so a request's pending state lasts as long as
// the test needs; reads the test does not answer reach the shared e2e server, which these tests never write to.

type Held = { hits: number; release: () => void };
/** Answers `method` requests to `path` with `json` (and `status`), each held until `release()`; counts them. */
async function hold(page: Page, path: string | RegExp, method: string, json: object = {}, status = 200): Promise<Held> {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const h: Held = { hits: 0, release: () => open() };
  await page.route((u) => (typeof path === 'string' ? u.pathname === path : path.test(u.pathname)), async (route) => {
    if (route.request().method() !== method) return route.fallback();
    h.hits++;
    await gate;
    await route.fulfill({ status, json });
  });
  return h;
}

/** The jobs list and each job's detail, answered here; PATCH (the job's fields, or its status) changes the job. */
async function serveJobs(page: Page, jobs: ReturnType<typeof job>[], extra: () => object = () => ({})) {
  await page.route((u) => u.pathname === '/api/jobs' || /^\/api\/jobs\/\d+(\/runs|\/status)?$/.test(u.pathname), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const id = Number(path.split('/')[3]);
    if (path === '/api/jobs' && req.method() === 'GET') return route.fulfill({ json: { jobs, noProfile: false, rejected: [], line: 5, ...extra() } });
    if (path.endsWith('/runs')) return route.fulfill({ json: [] });
    if (req.method() === 'PATCH') {
      const i = jobs.findIndex((j) => j.id === id);
      jobs[i] = { ...jobs[i], ...(req.postDataJSON() as object) };
      return route.fulfill({ json: {} });
    }
    if (req.method() === 'GET' && id) return route.fulfill({ json: detail(jobs.find((j) => j.id === id)!) });
    return route.fallback();
  });
}

/** Presses `b` with Enter and waits the two frames Chromium takes to move focus off a disabled element. */
const press = async (page: Page, b: Locator) => { await b.focus(); await page.keyboard.press('Enter'); await frames(page); };
const onBody = (page: Page) => page.evaluate(() => document.activeElement === document.body);

test.beforeEach(({ page }) => page.setViewportSize({ width: 1280, height: 800 }));

test('the Save bar keeps focus while it saves, a second press sends nothing, and focus goes to the title once it leaves', async ({ page }) => {
  const put = await hold(page, '/api/profile', 'PATCH');
  await page.goto('/');
  await openSettings(page);
  const note = page.getByLabel('Anything else');
  await note.fill('walk2 note');
  const save = page.getByRole('region', { name: 'Unsaved changes' }).getByRole('button', { name: /^Sav/ });
  await press(page, save);
  await expect(save).toBeFocused();
  await page.keyboard.press('Enter');
  expect(put.hits).toBe(1);
  expect(await note.getAttribute('readonly')).not.toBeNull();
  put.release();
  await expect(page.locator('[data-message-bar]').getByText('Saved', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Resume and preferences' })).toBeFocused();
  await expect(save).toHaveCount(0);
});

// The three runs are menu items behind ⋯ now. Radix closes the menu on select and gives focus back to the trigger, so a second Enter
// would only reopen the menu; this claims just that selecting an item fires one run.
test.describe('a ⋯ menu item fires one run', () => {
  for (const name of ['Score again', 'Research the company again', 'Read the post again']) {
    test(`${name}`, async ({ page }) => {
      await serveJobs(page, [job(1, 'Acme')]);
      const run = await hold(page, '/api/jobs/1/run', 'POST');
      await page.goto('/');
      await page.getByRole('article').filter({ hasText: 'Acme' }).click();
      await page.getByRole('button', { name: /^More actions/ }).click();
      const b = page.getByRole('menuitem', { name, exact: true });
      await press(page, b);
      await expect.poll(() => run.hits).toBe(1);
      run.release();
    });
  }
});

// Acme (in the Inbox) and two applied jobs, Beta and Gamma, whose follow-up is due today: the Follow up list has Beta then Gamma.
const due = () => { const today = new Date().toLocaleDateString('en-CA'); return [job(1, 'Acme'), job(2, 'Beta', { status: 'applied', followUpOn: today }), job(3, 'Gamma', { status: 'applied', followUpOn: today })]; };

test.describe("the follow-up bell's choice takes the row away: focus goes on, never to the page", () => {
  const row = (page: Page, c: string) => page.getByRole('article').filter({ hasText: c });
  const choose = async (page: Page, company: string, item: RegExp) => {
    await press(page, row(page, company).getByRole('button', { name: `Follow up with ${company}` }));
    await press(page, page.getByRole('menuitem', { name: item }));
  };

  test('to the row now in its place, the row before the last one, then the heading', async ({ page }) => {
    await serveJobs(page, due());
    await page.goto('/?list=follow');
    await choose(page, 'Beta', /^In 1 week/);
    await expect(row(page, 'Beta')).toHaveCount(0);
    await expect(row(page, 'Gamma')).toBeFocused();
    await choose(page, 'Gamma', /^In 1 week/);
    await expect(page.getByRole('heading', { name: 'No follow-ups due' })).toBeFocused();
    expect(await onBody(page)).toBe(false);
  });

  test('the last row: focus goes to the row before it', async ({ page }) => {
    await serveJobs(page, due());
    await page.goto('/?list=follow');
    await choose(page, 'Gamma', /^In 1 week/);
    await expect(row(page, 'Beta')).toBeFocused();
  });

  test('something else the user focused meanwhile keeps it', async ({ page }) => {
    await serveJobs(page, due());
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    await page.route((u) => u.pathname === '/api/jobs/2', async (r) => { if (r.request().method() === 'PATCH') await gate; await r.fallback(); });
    await page.goto('/?list=follow');
    await choose(page, 'Beta', /^In 1 week/);
    const add = page.getByRole('button', { name: 'Add jobs' }).first();
    await add.focus();
    open();
    await expect(row(page, 'Beta')).toHaveCount(0);
    await frames(page);
    await expect(add).toBeFocused();
  });
});

test.describe('Add jobs keeps focus in the dialog through Check', () => {
  test('a new link: focus goes from Check to Add', async ({ page }) => {
    const url = 'https://example.com/walk2/new-1';
    const check = await hold(page, '/api/jobs', 'POST', { created: [], new: [url], duplicates: [], archived: [], invalid: [], repeatedInBatch: [] });
    await page.goto('/');
    await page.getByRole('button', { name: 'Add jobs' }).first().click();
    await page.getByLabel('Job links').fill(url);
    const b = page.getByRole('dialog').getByRole('button', { name: 'Check 1 link' });
    await press(page, b);
    await expect(b).toBeFocused();
    check.release();
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Add 1 new job' })).toBeFocused();
  });

  test('nothing new: the button says so, keeps focus and sends nothing', async ({ page }) => {
    const url = 'https://example.com/walk2/dup-1';
    const check = await hold(page, '/api/jobs', 'POST', { created: [], new: [], duplicates: [{ url, id: 1, status: 'ingested' }], archived: [], invalid: [], repeatedInBatch: [] });
    await page.goto('/');
    await page.getByRole('button', { name: 'Add jobs' }).first().click();
    await page.getByLabel('Job links').fill(url);
    await press(page, page.getByRole('dialog').getByRole('button', { name: 'Check 1 link' }));
    check.release();
    const none = page.getByRole('dialog').getByRole('button', { name: 'Nothing new to add' });
    await expect(none).toBeFocused();
    await expect(none).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Enter');
    await frames(page);
    expect(check.hits).toBe(1);
    await expect(none).toBeFocused();
  });
});

for (const tab of ['Inbox', 'Board']) test(`on the ${tab} tab, the AI paused banner's Resume keeps focus while pending, then hands it on, never to the page`, async ({ page }) => {
  let paused = true;
  await serveJobs(page, [job(1, 'Acme')], () => (paused ? { aiPaused: { kind: 'rate_limited', message: 'Usage limit reached' } } : {}));
  const resume = await hold(page, '/api/ai/resume', 'POST');
  await page.goto('/');
  await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
  const b = page.getByRole('button', { name: 'Resume' });
  await press(page, b);
  await expect(b).toBeFocused();
  paused = false;
  resume.release();
  await expect(b).toHaveCount(0);
  // Each page's resting heading.
  await expect(page.getByRole('heading', { name: tab === 'Inbox' ? 'To decide' : 'Applications' })).toBeFocused();
  expect(await onBody(page)).toBe(false);
});

// The Searches page on answered data: one search and one finished run of 35 s with two links dropped for pay.
const NOW = Date.now();
const SEARCH = { id: 1, name: 'Walk search', queries: 'frontend engineer', sites: '', everyHours: 24, cap: 5, nextRunAt: new Date(NOW + 864e5).toISOString(), running: false, last: { at: new Date(NOW).toISOString(), state: 'done', added: 1 }, adapters: [] };
const hit = (id: number, verdict: string, reason: string | null) => ({ id, url: `https://example.com/walk2/hit/${id}`, title: `Role ${id}`, company: 'Acme', verdict, reason, text: reason ? 'Pay below your minimum ($90k)' : 'Added', jobId: reason ? null : 1, canAdd: false });
const RUN_HITS = [hit(1, 'added', null), hit(2, 'dropped', 'pay'), hit(3, 'dropped', 'pay')]; // served by the run's own hits route; the run itself carries only the counts derived from them
const RUN = { id: 1, trigger: 'manual', state: 'done', phase: null, error: null, note: null, costUsd: 0.7, found: 3, added: 1, startedAt: new Date(NOW - 35_000).toISOString(), finishedAt: new Date(NOW).toISOString(), counts: { added: 1, dropped: 2, overCap: 0 }, adapters: [], aiSkipped: false };

async function searches(page: Page, profile?: object) {
  await page.route((u) => u.pathname === '/api/searches', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: { searches: [SEARCH] } }) : r.fallback()));
  await page.route((u) => u.pathname === '/api/searches/1/runs', (r) => r.fulfill({ json: { runs: [RUN], olderCount: 0 } }));
  await page.route((u) => u.pathname === '/api/searches/1/runs/1/hits', (r) => r.fulfill({ json: RUN_HITS }));
  if (profile) await page.route((u) => u.pathname === '/api/profile', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: profile }) : r.fallback()));
  await page.goto('/');
  await page.getByRole('tab', { name: /^Searches/ }).click();
}

test.describe('Searches', () => {
  test('a run under a minute reads its seconds, and each skipped reason sets its count apart', async ({ page }) => {
    await searches(page);
    const facts = page.getByText(/links found,/);
    await expect(facts).toContainText('35 s');
    await expect(facts).not.toContainText('0 min');
    await expect(page.getByRole('button', { name: 'Pay below your minimum 2' })).toBeVisible();
  });

  test('Delete search: Keep it takes focus, Escape cancels back to Delete search', async ({ page }) => {
    await searches(page);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const del = page.getByRole('button', { name: 'Delete search...' });
    await press(page, del);
    const confirm = page.getByRole('alert').filter({ hasText: 'Delete this search?' });
    await expect(confirm.getByRole('button', { name: 'Keep it' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(del).toBeFocused();
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`${colorScheme}: the Delete button in the delete-search confirm reads at 4.5:1`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await searches(page);
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      await press(page, page.getByRole('button', { name: 'Delete search...' }));
      const sure = page.getByRole('alert').filter({ hasText: 'Delete this search?' }).getByRole('button', { name: 'Delete', exact: true });
      expect(await sure.evaluate((e) => getComputedStyle(e).backgroundColor)).toMatch(/^rgb\(/);
      expect(await contrast(sure)).toBeGreaterThanOrEqual(4.5);
    });
  }

  test("the form's side-by-side fields line up: How often's menu is not pushed below the cap's box", async ({ page }) => {
    await searches(page);
    await page.getByRole('button', { name: 'New search' }).click();
    // Measured before the fix: the menu 11 px lower (its field stretched to the cap's height, which has a hint line).
    const top = (id: string) => page.locator(`#${id}`).evaluate((e) => e.getBoundingClientRect().top);
    expect(Math.abs((await top('search-every')) - (await top('search-cap')))).toBeLessThanOrEqual(1);
  });

  // Real API: this project runs before any spec writes the profile, so its titles and locations are still empty.
  test('Run now with an empty Searches field and a profile with no titles or locations fails in plain words, with nothing spent', async ({ page, request }) => {
    test.setTimeout(60_000);
    const H = { 'x-job-hunt': '1' };
    const { preferences: p } = (await (await request.get('/api/profile')).json()) as { preferences: { titles?: string; locations?: string[] } };
    expect([p.titles?.trim() ?? '', p.locations ?? []]).toEqual(['', []]);
    const made = (await (await request.post('/api/searches', { headers: H, data: { name: 'Walk2 empty query', queries: '', sites: '', everyHours: null, cap: 1 } })).json()) as { id: number };
    try {
      await page.goto('/');
      await page.getByRole('tab', { name: /^Searches/ }).click();
      await page.getByRole('list', { name: 'Saved searches' }).getByRole('button', { name: /Walk2 empty query/ }).click();
      await page.getByRole('button', { name: 'Run now' }).click();
      await expect(page.getByText('Nothing to search for. Add a line under What to search for, or set target titles or locations in Settings.')).toBeVisible({ timeout: 20_000 });
      const { runs: [run] } = (await (await request.get(`/api/searches/${made.id}/runs`)).json()) as { runs: { costUsd: number | null; found: number }[] };
      expect(run).toMatchObject({ costUsd: null, found: 0 });
    } finally {
      await request.delete(`/api/searches/${made.id}`, { headers: H });
    }
  });
});
