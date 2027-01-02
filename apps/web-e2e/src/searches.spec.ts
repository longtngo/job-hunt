import { expect, test, type Page } from '@playwright/test';
import { frames, jobBox, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

const FOUND = ['https://boards.greenhouse.io/acme/jobs/1', 'https://jobs.lever.co/beta/2'];
const list = (page: Page) => page.getByRole('list', { name: 'Saved searches' });
const runs = (page: Page) => page.getByRole('list', { name: 'Runs' });

// The tests share one database and one run at a time: in file order, one worker.
test.describe.configure({ mode: 'default' });

// Scheduled search end to end on the fake AI (two hits: Acme, Beta) and the fake reader. A new search is not due yet, so Run now.
test('a run with a cap of 1 adds one job, and Add anyway adds the one over the cap', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('tab', { name: /^Searches/ }).click();
  await page.getByRole('button', { name: 'New search' }).click();
  await page.getByLabel('Name').fill('Remote roles');
  await page.locator('#search-queries').fill('remote typescript roles'); // an empty line needs profile titles, which this project does not own
  await page.getByRole('group', { name: 'Suggested sites' }).getByRole('button', { name: 'Add Lever (jobs.lever.co)' }).click();
  await expect(page.locator('#search-sites')).toHaveValue(/jobs\.lever\.co/);
  await page.getByLabel('How often').selectOption({ label: 'Once a day' });
  await page.getByLabel('Most new jobs in one run').fill('1');
  await page.getByRole('button', { name: 'Save search' }).click();
  const saved = list(page).getByRole('button', { name: /^Remote roles/ });
  await expect(saved).toHaveAttribute('aria-current', 'true');
  // the one just made is the one Edit opens
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByLabel('Name')).toHaveValue('Remote roles');
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Run now' }).click();
  // The newest run shows by itself (nothing here presses its row).
  await expect(runs(page).getByRole('button', { name: /1 new job, 2 links found/ })).toHaveAttribute('aria-current', 'true', { timeout: 60_000 });
  await expect(page.locator('[data-message-bar]').getByText(/The search "Remote roles" finished\. 1 new job\./)).toHaveCount(1);
  const added = page.getByRole('region', { name: 'Search details' }).getByRole('button', { name: /Acme/ });
  await expect(added).toContainText('Senior Engineer', { timeout: 60_000 });
  await added.click(); // opens the job it added
  // Other specs' jobs are Acme too: the search's own job is the one whose original post is the link found.
  await expect(jobBox(page).getByRole('link', { name: 'Open post' })).toHaveAttribute('href', FOUND[0]);
  await page.goBack(); // the job opened in the Inbox; Back is the way to the search again

  await page.getByRole('button', { name: /^Over the cap/ }).click();
  await page.getByRole('button', { name: 'Add anyway: Beta' }).click();
  await expect(page.getByRole('button', { name: 'Open Beta' })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Add anyway: Beta' })).toHaveCount(0);

  // The Inbox is shared with the other specs (other Acme jobs), so the two jobs are told apart by their links.
  await page.getByRole('tab', { name: /^Inbox/ }).click();
  await expect.poll(async () => {
    const { jobs } = (await (await page.request.get('/api/jobs')).json()) as { jobs: { url: string }[] };
    return jobs.map((j) => j.url).filter((u) => FOUND.includes(u)).sort();
  }, { timeout: 30_000 }).toEqual(FOUND);
});

// A link over the cap can be passed, and the message's Undo brings it back (backlog 86). The reads are answered here, as the other
// cases in this file do: by now the database holds the fake AI's two links as jobs, so a real run of them finds nothing over the cap.
// The rows move as the API's own rules say; the routes themselves are the API controller spec's.
test('a link over the cap can be passed, and the message\'s Undo brings it back', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const at = new Date().toISOString();
  type Row = { id: number; url: string; title: string; company: string; verdict: 'dropped' | 'over_cap'; reason: string | null; text: string; jobId: number | null; canAdd: boolean; canPass: boolean };
  const PASSED = { verdict: 'dropped' as const, reason: 'passed', text: 'Passed', canPass: false };
  const BACK = { verdict: 'over_cap' as const, reason: null, text: 'Over the cap', canPass: true };
  let rows: Row[] = [
    { id: 9, url: 'https://example.com/9', title: 'Engineer', company: 'Gamma', verdict: 'over_cap', reason: null, text: 'Over the cap', jobId: null, canAdd: true, canPass: true },
    { id: 10, url: 'https://example.com/10', title: 'Engineer', company: 'Delta', verdict: 'over_cap', reason: null, text: 'Over the cap', jobId: null, canAdd: true, canPass: true },
  ];
  await page.route('**/api/searches**', async (route) => {
    const u = new URL(route.request().url());
    if (route.request().method() === 'GET') {
      if (u.pathname === '/api/searches') return route.fulfill({ json: { searches: [{ id: 1, name: 'Links', queries: 'x', sites: '', everyHours: null, cap: 1, nextRunAt: null, running: false, last: null, adapters: [] }] } });
      if (u.pathname.endsWith('/hits')) return route.fulfill({ json: rows });
      return route.fulfill({ json: { runs: [{ id: 1, trigger: 'manual', state: 'done', phase: null, error: null, note: null, costUsd: 0, found: 2, added: 0, startedAt: at, finishedAt: at, adapters: [], aiSkipped: false, counts: { added: 0, dropped: 0, overCap: 2 } }], olderCount: 0 } });
    }
    const id = Number(u.pathname.split('/').at(-2));
    rows = rows.map((r) => (r.id === id ? { ...r, ...(route.request().method() === 'POST' ? PASSED : BACK) } : r));
    return route.fulfill({ status: 204 });
  });
  await page.goto('/?tab=searches');
  await runs(page).getByRole('button').first().click();
  await page.getByRole('button', { name: /^Over the cap/ }).click();
  await page.getByRole('button', { name: 'Pass: Gamma' }).click();
  await expect(page.locator('[data-message-bar]').getByText('Passed.')).toBeVisible();
  await frames(page); // the button that was pressed goes with its row; Chromium takes focus off a removed element at its next update
  await expect(page.getByRole('button', { name: 'Pass: Delta' })).toBeFocused();
  // Gamma left "Over the cap" for "Passed", and its Pass went with it
  await expect(page.getByRole('button', { name: /^Over the cap\s*1$/ })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^Passed\s*1$/ })).toHaveCount(1);
  await page.getByRole('button', { name: /^Passed\s*1$/ }).click();
  await expect(page.getByRole('button', { name: 'Add anyway: Gamma' })).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'Gamma' })).toContainText('Passed'); // the row's own words, not only the group's
  await expect(page.getByRole('button', { name: /^Pass: Gamma/ })).toHaveCount(0); // a passed link has no Pass of its own
  // and the way back, while the message is still there. The bar takes no press for 350 ms after a message appears (APPEARS), so a
  // press sooner is not a refusal of the Undo: it never reaches it.
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('[data-message-bar]').getByText('Pass undone.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Passed/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Over the cap\s*2$/ })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Pass: Gamma' })).toBeVisible();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

// Every write answered late and refused: what was typed stays, and nothing moves.
test('a save, a run and a delete refused late say so where they were pressed', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  expect((await page.request.post('/api/searches', { headers: { 'x-job-hunt': '1' }, data: { name: 'Refused', queries: 'x', sites: '', everyHours: null, cap: 5 } })).ok()).toBe(true);
  await page.route('**/api/searches**', async (route) => {
    if (route.request().method() === 'GET') return route.continue();
    await new Promise((r) => setTimeout(r, 1500));
    await route.fulfill({ status: 500, json: { message: 'The server said no.' } });
  });
  await page.goto('/?tab=searches');
  await list(page).getByRole('button', { name: /^Refused/ }).click();
  // Outline buttons are white, not the page's grey.
  for (const name of ['New search', 'Edit']) await expect(page.getByRole('button', { name, exact: true })).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  const run = page.getByRole('button', { name: /^(Run now|Searching\.\.\.)$/ });
  await run.click();
  await expect(run).toHaveText('Searching...');
  await expect(run).toBeFocused();
  await expect(page.getByRole('alert')).toHaveText('The server said no.');
  await expect(run).toHaveText('Run now');

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Name').fill('Refused, renamed');
  const save = page.getByRole('button', { name: /^(Save search|Saving\.\.\.)$/ });
  await save.click();
  await expect(save).toHaveAttribute('aria-disabled', 'true');
  // While it is out the fields take no typing.
  await expect(save).toHaveText('Saving...');
  await page.getByLabel('Name').press('End');
  await page.keyboard.type(' typed late');
  await expect(page.getByLabel('Name')).toHaveValue('Refused, renamed');
  await expect(page.getByRole('alert')).toHaveText('The server said no.');
  await expect(page.getByLabel('Name')).toHaveValue('Refused, renamed');

  await page.getByRole('button', { name: 'Delete search...' }).click();
  await page.waitForTimeout(850); // a double tap is not an answer
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).not.toHaveAttribute('aria-disabled', 'true');
  await expect(list(page).getByRole('button', { name: /^Refused/ })).toBeVisible();

  // and gone elsewhere meanwhile: the refusal is still said
  await save.click();
  await page.getByRole('tab', { name: /^Inbox/ }).click();
  await expect(page.locator('[data-message-bar]').getByText('The search "Refused, renamed" was not saved. The server said no.')).toBeVisible();
  await page.unroute('**/api/searches**');
});

// Try again and Add anyway on answered data, each answered late and refused.
test('Try again and Add anyway refused late say so, and keep focus', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const at = new Date().toISOString();
  const run = (id: number, o: object) => ({ id, trigger: 'manual', state: 'done', phase: null, error: null, note: null, costUsd: 0.1, found: 1, added: 0, startedAt: at, finishedAt: at, counts: { added: 0, dropped: 0, overCap: 1 }, adapters: [], aiSkipped: false, ...o });
  await page.route('**/api/searches**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') {
      await new Promise((r) => setTimeout(r, 1500));
      return route.fulfill({ status: 500, json: { message: 'The server said no.' } });
    }
    if (path === '/api/searches') return route.fulfill({ json: { searches: [{ id: 1, name: 'Late', queries: 'x', sites: '', everyHours: null, cap: 1, nextRunAt: null, running: false, last: { at, state: 'failed', added: 0 }, adapters: [] }] } });
    if (path.endsWith('/hits')) return route.fulfill({ json: [{ id: 9, url: 'https://example.com/9', title: 'Engineer', company: 'Gamma', verdict: 'over_cap', reason: null, text: 'Over the cap', jobId: null, canAdd: true }] });
    return route.fulfill({ json: { runs: [run(2, { state: 'failed', error: 'boom' }), run(1, {})], olderCount: 0 } });
  });
  await page.goto('/?tab=searches');
  const again = page.getByRole('button', { name: 'Try again' });
  await again.click();
  await expect(again).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByRole('alert')).toHaveText('The server said no.');
  await expect(again).toBeFocused();

  await runs(page).getByRole('button').nth(1).click();
  await page.getByRole('button', { name: /^Over the cap/ }).click();
  const add = page.getByRole('button', { name: 'Add anyway: Gamma' });
  await add.click();
  await expect(add).toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('[data-message-bar]').filter({ hasText: 'The server said no.' })).toBeVisible();
  await expect(add).not.toHaveAttribute('aria-disabled', 'true');
  await expect(add).toBeFocused();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('links in a skipped row and in the sites fold are 44 px tall', async ({ page }) => {
    const LONG = 'Delta - Staff Software Engineer, Agentic Tools and Developer Experience Platform (Finished, Abandoned)';
    const at = new Date().toISOString();
    await page.route('**/api/searches**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/searches') return route.fulfill({ json: { searches: [{ id: 1, name: 'Links', queries: 'x', sites: '', everyHours: null, cap: 1, nextRunAt: null, running: false, last: null, adapters: [] }] } });
      if (path.endsWith('/hits')) return route.fulfill({ json: [{ id: 9, url: 'https://example.com/9', title: 'Engineer', company: 'Gamma', verdict: 'over_cap', reason: null, text: 'Over the cap', jobId: null, canAdd: true }, { id: 8, url: 'https://example.com/8', title: 'Engineer', company: 'Delta', verdict: 'dropped', reason: 'in_app', text: `Already in the app: ${LONG}`, jobId: 7, canAdd: false }] });
      return route.fulfill({ json: { runs: [{ id: 1, trigger: 'manual', state: 'done', phase: null, error: null, note: null, costUsd: 0.1, found: 1, added: 0, startedAt: at, finishedAt: at, counts: { added: 0, dropped: 0, overCap: 1 }, adapters: [], aiSkipped: false }], olderCount: 0 } });
    });
    const tall = async (name: RegExp) => expect((await page.getByRole('link', { name }).first().boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await page.goto('/?tab=searches');
    await runs(page).getByRole('button').tap();
    await page.getByRole('button', { name: /^Over the cap/ }).tap();
    await tall(/Gamma Engineer/);
    // A long job name wraps inside the row (backlog 86).
    await page.getByRole('button', { name: /^Already in the app/ }).tap();
    const name = await page.getByRole('button', { name: LONG }).evaluate((b) => { const r = b.getBoundingClientRect(); return { height: r.height, end: r.left + b.scrollWidth }; }); // scrollWidth: text that runs out of the button counts
    expect(name.height).toBeGreaterThanOrEqual(44);
    expect(name.end).toBeLessThanOrEqual(390 - 16);
    await page.getByRole('button', { name: 'Searches', exact: true }).and(page.getByRole('tabpanel').getByRole('button')).tap();
    await page.getByRole('button', { name: 'Edit', exact: true }).tap();
    await page.getByText('All sites, by group').tap();
    await tall(/linkedin\.com/);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('the list, then a search or run as a page, with Back and the browser Back', async ({ page }) => {
    // Another search first: the one saved below must be shown selected over it.
    expect((await page.request.post('/api/searches', { headers: { 'x-job-hunt': '1' }, data: { name: 'Older', queries: 'x', sites: '', everyHours: null, cap: 5 } })).ok()).toBe(true);
    await page.goto('/?tab=searches');
    await page.getByRole('button', { name: 'New search', exact: true }).tap();
    await page.getByLabel('Name').fill('Phone roles');
    await page.locator('#search-queries').fill('remote typescript roles');
    // The browser's Back leaves the page; what was typed waits.
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Your searches' })).toBeVisible();
    await page.getByRole('button', { name: 'New search, not saved' }).tap();
    await expect(page.getByLabel('Name')).toHaveValue('Phone roles');
    await page.getByRole('button', { name: 'Save search' }).tap();
    const saved = list(page).getByRole('button', { name: /^Phone roles/ });
    await expect(saved).toHaveAttribute('aria-current', 'true');
    await expect(saved).toBeFocused();

    await page.getByRole('button', { name: 'Run now' }).tap();
    const row = runs(page).getByRole('button', { name: /links? found/ });
    await expect(row).toBeVisible({ timeout: 60_000 });
    await row.tap();
    await expect(page.getByRole('heading', { name: 'Where it looked' }).or(page.getByRole('heading', { name: 'Skipped' })).first()).toBeVisible();
    await expect(list(page)).toHaveCount(0);
    await page.getByRole('tabpanel').getByRole('button', { name: 'Searches', exact: true }).tap();
    await expect(list(page)).toBeVisible();
    await expect(row).toBeFocused();
    await row.tap();
    await expect(list(page)).toHaveCount(0);
    await page.goBack();
    await expect(list(page)).toBeVisible();

    await page.getByRole('button', { name: 'Edit', exact: true }).tap();
    await page.getByLabel('Name').fill('Phone roles 2');
    await page.getByRole('button', { name: 'Cancel' }).tap();
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeFocused();
    await page.getByRole('button', { name: 'Edit', exact: true }).tap();
    await expect(page.getByLabel('Name')).toHaveValue('Phone roles');
    await page.getByRole('button', { name: 'Delete search...' }).tap();
    await page.waitForTimeout(850); // a double tap is not an answer
    await page.getByRole('button', { name: 'Delete', exact: true }).tap();
    await expect(page.getByRole('button', { name: /^Phone roles/ })).toHaveCount(0);
  });
});

// Wide, a run is picked in place: Back and the Add jobs box's Escape are the address's business, not the page's.
test('wide: Back leaves Searches at the first press and Forward returns to the older run; Escape in Add jobs keeps it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const H = { 'x-job-hunt': '1' };
  const made = await (await page.request.post('/api/searches', { headers: H, data: { name: 'Two runs', queries: 'x', sites: '', everyHours: null, cap: 1 } })).json();
  const id = (made as { id: number }).id;
  for (let i = 0; i < 2; i++) {
    await expect.poll(async () => (await page.request.post(`/api/searches/${id}/run`, { headers: H })).status(), { timeout: 30_000 }).toBe(202);
  }
  await page.goto('/?tab=board');
  await page.getByRole('tab', { name: /^Searches/ }).click();
  await list(page).getByRole('button', { name: /^Two runs/ }).click();
  const older = runs(page).getByRole('button').nth(1);
  await older.click();
  await expect(older).toHaveAttribute('aria-current', 'true');
  await expect(page).toHaveURL(/srun=\d+/);
  const picked = page.url();

  await page.getByRole('button', { name: 'Add jobs', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(older).toHaveAttribute('aria-current', 'true');
  await expect(page).toHaveURL(picked);

  await page.goBack();
  await expect(page).toHaveURL(/tab=board/);
  await page.goForward();
  await expect(page).toHaveURL(picked);
  await expect(older).toHaveAttribute('aria-current', 'true');
});

// A phone's link to a run older than the days shown: Show all runs, then the browser's Back and a reload say the same as the address.
test('phone: Show all runs keeps the address true through Back and reload', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const run = (id: number, startedAt: string) => ({ id, trigger: 'schedule', state: 'done', phase: null, error: null, note: null, costUsd: 0, found: 0, added: 0, startedAt, finishedAt: startedAt, adapters: [], aiSkipped: false, counts: { added: 0, dropped: 0, overCap: 0 } });
  await page.route((u) => u.pathname.startsWith('/api/searches'), (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/searches') return route.fulfill({ json: { searches: [{ id: 1, name: 'Old', queries: 'x', sites: '', everyHours: null, cap: 5, nextRunAt: null, running: false, last: null, adapters: [] }] } });
    if (u.pathname.endsWith('/runs')) return route.fulfill({ json: u.searchParams.get('days') ? { runs: [run(5, new Date().toISOString())], olderCount: 1 } : { runs: [run(5, new Date().toISOString()), run(2, '2026-10-01T07:00:00.000Z')], olderCount: 0 } });
    return route.fulfill({ json: [] });
  });
  await page.goto('/?tab=searches&search=1&srun=2');
  await page.getByRole('button', { name: 'Show all runs' }).tap();
  const heading = page.getByRole('heading', { name: /^Oct 1,/ });
  await expect(heading).toBeFocused();
  await expect(page).toHaveURL(/srun=2/);
  await page.goBack();
  await expect(list(page)).toBeVisible();
  await expect(page).not.toHaveURL(/srun=/);
  await page.reload();
  await expect(list(page)).toBeVisible();
  await context.close();
});
