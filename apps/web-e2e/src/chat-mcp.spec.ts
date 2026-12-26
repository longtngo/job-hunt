import { expect, test, type Locator, type Page } from '@playwright/test';
import { openSettings, settingsPage, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The Side chat with a ticked Reports server, against the real API: the fake chat model answers the FAKE-TOOLS, FAKE-DOWN and FAKE-TOOL-FAIL markers
// with the tool calls a real answer would make, and the stub reports-mcp (first on PATH) stands in for the server.
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
// Serial: one worker runs the whole file, so beforeAll adds the job and the server once (a second run would hit the duplicate-job refusal).
test.describe.configure({ mode: 'serial' });
let jobId = 0;
let serverId = '';

test.beforeAll(async ({ request }) => {
  const made = await request.post('/api/jobs/manual', { headers: H, data: { company: 'Fennel Labs', title: 'Engineer', description: 'Company: Fennel Labs\nBuild services.' } });
  expect(made.ok()).toBe(true);
  jobId = ((await made.json()) as { created: { id: number } }).created.id;
  // The API's HOME is the temp dir the config made, not this process's: ask the API for its reports folder.
  const { reportsRoot } = (await (await request.get('/api/ai-tools', { headers: H })).json()) as { reportsRoot: string };
  const added = await request.post('/api/ai-tools/servers', { headers: H, data: { kind: 'reports', name: 'Reports', root: reportsRoot, include: ['atlas', 'job-hunt'] } });
  expect(added.ok()).toBe(true);
  serverId = ((await added.json()) as { id: string }).id;
  expect((await request.patch(`/api/ai-tools/servers/${serverId}`, { headers: H, data: { features: ['essay', 'chat'] } })).ok()).toBe(true);
});
// The tracker counts every job left to score, and the server is shared by the other files.
test.afterAll(async ({ request }) => {
  await request.patch(`/api/jobs/${jobId}`, { headers: H, data: { archived: true } });
  await request.delete(`/api/ai-tools/servers/${serverId}`, { headers: H });
});

const ask = async (page: Page, text: string) => {
  await page.getByRole('textbox', { name: 'Message' }).fill(text);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled(WAIT);
  await page.getByRole('textbox', { name: 'Message' }).press('Enter');
};
const SUMMARY = 'Searched your reports once, read 1 file, and searched the web once';
const DOWN = 'Your reports were not available (the server did not start), so this answer uses the job post, the research and your resume.';
const FAIL = 'One file in reports/runbooks could not be read (the server gave no answer in 30 s), so this answer may miss what it says.';

test('Side chat with a ticked Reports server: work log, notes on failure, contexts, copy setting, rows kept across a reload', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: /^Ask about Fennel Labs/ }).first().click();

  await ask(page, 'FAKE-TOOLS q');
  const summary = page.getByRole('button', { name: new RegExp(`^${SUMMARY}`) });
  await expect(summary).toBeVisible(WAIT);
  await expect(summary).toContainText(SUMMARY);
  await expect(summary).toContainText('reports/atlas, reports/job-hunt');
  await expect(page.getByRole('region', { name: 'Tool calls' })).toHaveCount(0);
  // Saved, not streaming: the live answer is swapped for the saved row, and a click before that lands on the element that goes away.
  await expect(page.locator('[data-side="assistant"]').getByRole('button', { name: 'Copy message' })).toBeVisible(WAIT);
  await summary.click();
  await expect(page.getByRole('region', { name: 'Tool calls' }).locator('> *')).toHaveCount(3);

  await ask(page, 'FAKE-DOWN q');
  await expect(page.getByText(DOWN, { exact: true })).toBeVisible(WAIT);
  await ask(page, 'FAKE-TOOL-FAIL q');
  await expect(page.getByText(FAIL, { exact: true })).toBeVisible(WAIT);

  // The contexts line: Reports is one of the sources, an MCP server; "Add a source…" opens the add form on AI tools.
  const contexts = page.getByRole('button', { name: /^Uses the post/ });
  // N counts what this job has: the post, the research, Reports and Web search (the brief's 6 also counts a score and a resume this job lacks).
  await expect(contexts).toHaveText('Uses the post and 3 more');
  const meta = page.locator('[data-side="assistant"]').last();
  await expect(meta).toHaveCSS('opacity', '0'); // hover is the default: the same check fails before the setting
  await contexts.click();
  await expect(page.getByText('Reports', { exact: true })).toBeVisible();
  await expect(page.getByText('MCP server', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add a source…' }).click();
  await expect(settingsPage(page, 'Chat and AI tools')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Add a tool: which kind?' })).toBeVisible();

  // Settings, App, Always show: the copy button under a message shows without hover. (Opacity, not visibility: Playwright counts opacity 0 as visible.)
  await openSettings(page);
  await settingsPage(page, 'App Theme').click();
  await page.getByRole('switch', { name: /^Always show the copy button/ }).click();
  await expect(page.getByRole('switch', { name: /^Always show the copy button/ })).toBeChecked();

  // Reload: the three answers keep their rows (the saved trace). Going to Settings closed the chat.
  await page.getByRole('tab', { name: /^Inbox/ }).click();
  await page.getByRole('button', { name: /^Ask about Fennel Labs/ }).first().click();
  await expect(page).toHaveURL(/chat=\d+$/);
  await expect(meta.getByRole('button', { name: 'Copy message' })).toBeVisible(WAIT);
  await expect(meta).toHaveCSS('opacity', '1');
  const place = new URL(page.url()).search;
  await page.reload();
  // The address names the place: the job and its chat come back, with no button to press.
  await expect(page).toHaveURL((u) => u.search === place);
  await expect(page.getByRole('button', { name: new RegExp(`^${SUMMARY}`) })).toBeVisible(WAIT);
  await expect(page.getByText(DOWN, { exact: true })).toBeVisible();
  await expect(page.getByText(FAIL, { exact: true })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: new RegExp(`^${SUMMARY}`) }).click();
  await expect(page.getByRole('region', { name: 'Tool calls' })).toBeVisible();
  expect(await listFits(page)).toEqual({ listShown: true, listScrollsSideways: false });
});

/** The chat is not in the tab panel `noOverflow` measures (hidden below 900 px): the message list is the box to measure, and it must not scroll sideways.
 * With `row`, that element must be visible, sit inside the list, hold its content without clipping or spilling, and (unless `wraps`) stay on one line.
 * A hidden list or element FAILS (zero width, or not visible after the resize), it never passes by default. */
const listFits = async (page: Page, row?: Locator, wraps = false) => {
  const list = page.locator('.overflow-auto.content-start');
  const side = await list.evaluate((el) => ({ box: el.getBoundingClientRect().toJSON(), sideways: el.scrollWidth > el.clientWidth, shown: el.clientWidth > 0 }));
  if (!row) return { listShown: side.shown, listScrollsSideways: side.sideways };
  await expect(row).toBeVisible(WAIT);
  const r = await row.evaluate((el) => el.getBoundingClientRect().toJSON() as { x: number; width: number; height: number }); // viewport coordinates, like the list's box
  const spills = await row.evaluate((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible');
  return {
    listShown: side.shown, listScrollsSideways: side.sideways,
    inside: r.width > 0 && r.x >= side.box.left - 1 && r.x + r.width <= side.box.right + 1,
    oneLine: wraps || r.height < 40, spills,
  };
};
const FITS = { listShown: true, listScrollsSideways: false, inside: true, oneLine: true, spills: false };
// A 500-character argument or a 400-character unbroken error: the row stays one line and truncates inside the chat, the card wraps; the list never scrolls sideways.
// A finger has no hover: with the default "On hover" setting, a touch device (pointer: coarse) still shows Copy message. Opacity, not visibility (Playwright counts opacity 0 as visible).
test('on a touch device the copy button shows without hover under the On hover setting', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    await page.goto('/');
    await page.getByRole('button', { name: /^Ask about Fennel Labs/ }).first().click();
    await ask(page, 'hello');
    const meta = page.locator('[data-side="assistant"]').last();
    await expect(meta.getByRole('button', { name: 'Copy message' })).toBeVisible(WAIT);
    await expect(meta).toHaveCSS('opacity', '1');
  } finally {
    await context.close();
  }
});

test('long words in tool rows, running rows and error cards stay inside the chat', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: /^Ask about Fennel Labs/ }).first().click();
  const long = 'long query words '.repeat(30).slice(0, 500);
  const measure = async (row: Locator, wraps = false) => {
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      // The panel re-lays out after a resize (seen once: the row still at its old width against the new list): wait for it to settle; a real overflow never does.
      await expect.poll(() => listFits(page, row, wraps), { timeout: 5000 }).toEqual(FITS);
    }
  };

  // Saved single call.
  await ask(page, `FAKE-LONGARG ${long}`);
  const row = page.getByRole('button', { name: /^Searched the web for/ }).last();
  await expect(row).toBeVisible(WAIT);
  await expect(page.locator('[data-side="assistant"]').getByRole('button', { name: 'Copy message' }).last()).toBeVisible(WAIT);
  await measure(row);

  // Running call: the answer is still live.
  await ask(page, `FAKE-LONGHANG ${long}`);
  const live = page.getByRole('button').filter({ has: page.locator('.live-tool-shine') });
  await expect(live).toBeVisible(WAIT);
  await measure(live);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, WAIT);

  // Error card with a long unbroken reason.
  await ask(page, 'FAKE-LONGERR q');
  const reason = page.locator('.bg-mid-soft > div').filter({ hasText: 'EEEEEEEEEE' }).last(); // the element holding the long E's
  await expect(reason).toBeVisible(WAIT);
  await measure(reason, true);
});
