import { expect, test, type Locator, type Page } from '@playwright/test';
import { contrast, detail, frames, job, openSettings } from './support';

// Defects found walking the app (2026-11-29). Writes are answered here and held open, so a request's pending state lasts as long as
// the test needs; reads the test does not answer reach the shared e2e server, which these tests never write to.

type Held = { hits: number; release: () => void };
/** Answers `method` requests to `path` with `json`, each held until `release()`; counts them. */
async function hold(page: Page, path: string | RegExp, method: string, json: object = {}): Promise<Held> {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const h: Held = { hits: 0, release: () => open() };
  await page.route((u) => (typeof path === 'string' ? u.pathname === path : path.test(u.pathname)), async (route) => {
    if (route.request().method() !== method) return route.fallback();
    h.hits++;
    await gate;
    await route.fulfill({ json });
  });
  return h;
}

/** The jobs list and each job's detail, answered here; PATCH changes the job. */
async function serveJobs(page: Page, jobs: ReturnType<typeof job>[], extra: () => object = () => ({})) {
  await page.route((u) => u.pathname === '/api/jobs' || /^\/api\/jobs\/\d+(\/runs)?$/.test(u.pathname), async (route) => {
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

test('Save preferences keeps focus while it saves, and a second press sends nothing', async ({ page }) => {
  const put = await hold(page, '/api/profile', 'PUT');
  await page.goto('/');
  await openSettings(page);
  const save = page.getByRole('button', { name: 'Save preferences' });
  await press(page, save);
  await expect(save).toBeFocused();
  await page.keyboard.press('Enter');
  expect(put.hits).toBe(1);
  put.release();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await expect(save).toBeFocused();
});

test.describe('the detail panel keeps focus on a run button while its run starts', () => {
  for (const name of ['Re-score', 'Re-run research', 'Re-read the post']) {
    test(`${name}`, async ({ page }) => {
      await serveJobs(page, [job(1, 'Acme')]);
      const run = await hold(page, '/api/jobs/1/run', 'POST');
      await page.goto('/');
      await page.getByRole('article').filter({ hasText: 'Acme' }).click();
      const b = page.getByRole('dialog').getByRole('button', { name, exact: true });
      await press(page, b);
      await expect(b).toBeFocused();
      await page.keyboard.press('Enter');
      expect(run.hits).toBe(1);
      run.release();
    });
  }
});

test.describe('a card button whose request is pending does not open the card when pressed again', () => {
  const cases = [
    { name: 'Score it', row: job(1, 'Acme', { byHand: true, score: null, why: null }) },
    { name: 'Retry', row: job(1, 'Acme', { error: { run: 'score', message: 'boom', kind: 'other' } }) },
  ];
  for (const { name, row } of cases) {
    test(`${name}`, async ({ page }) => {
      await serveJobs(page, [row]);
      const run = await hold(page, '/api/jobs/1/run', 'POST');
      await page.goto('/');
      const b = page.getByRole('article').filter({ hasText: 'Acme' }).getByRole('button', { name, exact: true });
      await b.click();
      await expect.poll(() => run.hits).toBe(1);
      // A real mouse press at the button's centre, and Enter on it: neither reaches the card underneath.
      const box = (await b.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await b.focus();
      await page.keyboard.press('Enter');
      await frames(page);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(run.hits).toBe(1);
      run.release();
    });
  }
});

test.describe("Up next's row buttons hand focus on when the row leaves", () => {
  for (const name of ['Done for now', '+1 week']) {
    test(`${name}`, async ({ page }) => {
      const today = new Date().toLocaleDateString('en-CA');
      await serveJobs(page, [job(1, 'Acme'), job(2, 'Beta', { status: 'applied', followUpOn: today }), job(3, 'Gamma', { status: 'applied', followUpOn: today })]);
      await page.goto('/');
      const region = page.getByRole('region', { name: /Up next/ });
      const row = (c: string) => region.getByRole('listitem').filter({ hasText: c });
      await press(page, row('Beta').getByRole('button', { name }));
      await expect(row('Beta')).toHaveCount(0);
      await expect(row('Gamma').getByRole('button', { name })).toBeFocused();
      await press(page, row('Gamma').getByRole('button', { name }));
      await expect(region).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'To decide' })).toBeFocused();
    });
  }
});

test.describe("Up next's row buttons: when focus is not handed on", () => {
  const due = () => { const today = new Date().toLocaleDateString('en-CA'); return [job(1, 'Acme'), job(2, 'Beta', { status: 'applied', followUpOn: today }), job(3, 'Gamma', { status: 'applied', followUpOn: today })]; };
  const patch = (u: URL) => u.pathname === '/api/jobs/2';

  test('the user moved focus during the request: nothing is moved', async ({ page }) => {
    await serveJobs(page, due());
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    await page.route(patch, async (r) => { if (r.request().method() === 'PATCH') await gate; await r.fallback(); });
    await page.goto('/');
    const region = page.getByRole('region', { name: /Up next/ });
    await press(page, region.getByRole('listitem').filter({ hasText: 'Beta' }).getByRole('button', { name: '+1 week' }));
    await page.getByRole('heading', { name: 'Up next (2)' }).click(); // the user's own move: click focuses the heading (tabindex -1)
    await expect(page.getByRole('heading', { name: 'Up next (2)' })).toBeFocused();
    open();
    await expect(region.getByRole('listitem').filter({ hasText: 'Beta' })).toHaveCount(0);
    await frames(page);
    await expect(page.getByRole('heading', { name: /^Up next/ })).toBeFocused();
  });

  test('the user clicked blank page during the request: focus stays on the page', async ({ page }) => {
    await serveJobs(page, due());
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    await page.route(patch, async (r) => { if (r.request().method() === 'PATCH') await gate; await r.fallback(); });
    await page.goto('/');
    const region = page.getByRole('region', { name: /Up next/ });
    await press(page, region.getByRole('listitem').filter({ hasText: 'Beta' }).getByRole('button', { name: '+1 week' }));
    await page.evaluate(() => (document.activeElement as HTMLElement).blur()); // what a click on blank page does to focus
    expect(await onBody(page)).toBe(true);
    open();
    await expect(region.getByRole('listitem').filter({ hasText: 'Beta' })).toHaveCount(0);
    await frames(page);
    expect(await onBody(page)).toBe(true);
  });

  test('something else took focus when the row went: it keeps it', async ({ page }) => {
    await serveJobs(page, due());
    await page.goto('/');
    const region = page.getByRole('region', { name: /Up next/ });
    const beta = region.getByRole('listitem').filter({ hasText: 'Beta' });
    await page.evaluate(() => new MutationObserver((_, o) => {
      if (document.querySelector('li[data-job-id="2"]')) return;
      o.disconnect();
      document.getElementById('inbox-upnext')?.focus();
    }).observe(document.body, { childList: true, subtree: true }));
    await press(page, beta.getByRole('button', { name: '+1 week' }));
    await expect(beta).toHaveCount(0);
    await frames(page);
    await expect(page.getByRole('heading', { name: /^Up next/ })).toBeFocused();
  });

  test('the last row: focus goes to the row before it', async ({ page }) => {
    await serveJobs(page, due());
    await page.goto('/');
    const region = page.getByRole('region', { name: /Up next/ });
    await press(page, region.getByRole('listitem').filter({ hasText: 'Gamma' }).getByRole('button', { name: '+1 week' }));
    await expect(region.getByRole('listitem').filter({ hasText: 'Beta' }).getByRole('button', { name: '+1 week' })).toBeFocused();
  });

  test('the request fails: the row stays and focus stays on the pressed button', async ({ page }) => {
    await serveJobs(page, due());
    await page.route(patch, (r) => (r.request().method() === 'PATCH' ? r.fulfill({ status: 500, json: { error: 'no' } }) : r.fallback()));
    await page.goto('/');
    const row = page.getByRole('region', { name: /Up next/ }).getByRole('listitem').filter({ hasText: 'Beta' });
    const b = row.getByRole('button', { name: '+1 week' });
    await press(page, b);
    await frames(page);
    await frames(page);
    await expect(row).toHaveCount(1);
    await expect(b).toBeFocused();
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
  // The Inbox has a resting heading; the 1280 Board has none, so the tab itself.
  await expect(tab === 'Inbox' ? page.getByRole('heading', { name: 'To decide' }) : page.getByRole('tab', { name: 'Board' })).toBeFocused();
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
  await page.route((u) => u.pathname === '/api/searches/1/runs', (r) => r.fulfill({ json: [RUN] }));
  await page.route((u) => u.pathname === '/api/searches/1/runs/1/hits', (r) => r.fulfill({ json: RUN_HITS }));
  if (profile) await page.route((u) => u.pathname === '/api/profile', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: profile }) : r.fallback()));
  await page.goto('/');
  await page.getByRole('tab', { name: /^Searches/ }).click();
}

test.describe('Searches', () => {
  test('a run under a minute reads its seconds, and each reason chip sets its count apart', async ({ page }) => {
    await searches(page);
    const card = page.getByRole('button', { name: /links found/ });
    await expect(card).toContainText('35 s');
    await expect(card).not.toContainText('0 min');
    await expect(page.getByRole('list', { name: 'Reasons' }).getByRole('listitem')).toHaveText('Pay below your minimum · 2');
  });

  test('Delete search: Keep it takes focus, Escape cancels back to Delete search', async ({ page }) => {
    await searches(page);
    await page.getByRole('button', { name: 'Edit setup' }).click();
    const del = page.getByRole('button', { name: 'Delete search' });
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
      await page.getByRole('button', { name: 'Edit setup' }).click();
      await press(page, page.getByRole('button', { name: 'Delete search' }));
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
      await expect(page.getByText('Search failed: Nothing to search for. Add a line under Searches, or set target titles or locations in Profile & settings.')).toBeVisible({ timeout: 20_000 });
      const [run] = (await (await request.get(`/api/searches/${made.id}/runs`)).json()) as { costUsd: number | null; found: number }[];
      expect(run).toMatchObject({ costUsd: null, found: 0 });
    } finally {
      await request.delete(`/api/searches/${made.id}`, { headers: H });
    }
  });
});
