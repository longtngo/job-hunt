import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { frames, jobBox, stay, barReady, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Snoozed against the real API (fake AI), one job per test, found by its own company name: the server is shared with other files.
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
const made: number[] = [];
let n = 0;

async function add(request: APIRequestContext, company = `Snooze${Date.now().toString(36)}w${test.info().workerIndex}n${n++}`) {
  const r = await request.post('/api/jobs/manual', { headers: H, data: { company, title: 'Engineer', description: `Company: ${company}\nBuild services.` } });
  expect(r.ok()).toBe(true);
  const { id } = ((await r.json()) as { created: { id: number } }).created;
  made.push(id);
  return { id, company };
}
// Archived jobs leave every list (the tracker counts unscored jobs, and the Done sweep must not see these).
test.afterEach(async ({ request }) => { for (const id of made.splice(0)) await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } }); });

const row = (page: Page, company: string) => page.locator('article').filter({ hasText: company });
// One of the Inbox's four lists.
const list = (page: Page, name: 'To decide' | 'Snoozed') => page.getByRole('group', { name: 'Show' }).getByRole('button', { name: new RegExp(`^${name}( \\d+)?$`) });
// "..." then "Change stage or finish", leaving the option unclicked.
const openAt = async (page: Page, option: string | RegExp) => {
  await page.getByRole('button', { name: /^More actions/ }).click();
  await page.getByRole('menuitem', { name: 'Change stage or finish' }).click();
  return page.getByRole('menuitem', { name: option });
};
const apiJob = async (request: APIRequestContext, id: number) => (await (await request.get(`/api/jobs/${id}`)).json()) as { status: string; outcome: string | null; snoozeUntil: string | null };
// Snoozes through the API (the status menu no longer offers Snoozed), `hours` from now.
const snoozeVia = async (request: APIRequestContext, id: number, hours = 5) =>
  expect((await request.patch(`/api/jobs/${id}/status`, { headers: H, data: { status: 'snoozed', snoozeUntil: new Date(Date.now() + hours * 3_600_000).toISOString() } })).ok()).toBe(true);
const chooseTime = async (page: Page, item: string) => { await page.getByRole('menuitem', { name: new RegExp(`^${item}`) }).click(); };
// A snoozed row's third line, when it is back today or tomorrow, or later.
const BACK = (time: string) => new RegExp(`Back in To decide \\w{3}, \\w{3} \\d+, ${time}`);


test.beforeEach(({ page }) => stay(page));

test('snooze 1 hour from the split button, Pick a date, Change date, Move back and Undo', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const a = await add(request);
  const b = await add(request);
  await page.goto('/');

  // 1 hour from the chevron menu: the job leaves To decide; the Snoozed list says when it is back, about an hour out.
  await row(page, a.company).click({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Choose snooze time' }).click();
  await expect(page.getByRole('menu').getByText(`Snooze ${a.company} for`)).toBeVisible();
  await chooseTime(page, '1 hour');
  await expect(page.locator('[data-message-bar]')).toContainText(new RegExp(`Snoozed ${a.company} until `), WAIT);
  await expect(page.getByRole('button', { name: /^Snooze for / })).toHaveCount(0); // a snoozed job has no split button
  const first = Date.parse((await apiJob(request, a.id)).snoozeUntil!);
  expect(Math.abs(first - (Date.now() + 3_600_000))).toBeLessThan(120_000);
  await expect(row(page, a.company)).toHaveCount(0);
  await list(page, 'Snoozed').click();
  const ra = row(page, a.company);
  await expect(ra).toContainText(BACK('\\d+:\\d\\d\\s?[AP]M'));
  await list(page, 'To decide').click();

  // Specify a date: three days out at 3:30 PM; the dialog says when it wakes, and the row shows that time.
  await row(page, b.company).click();
  await page.getByRole('button', { name: 'Choose snooze time' }).click();
  await page.getByRole('menuitem', { name: 'Pick a date and time…' }).click();
  const d = new Date(Date.now() + 3 * 86_400_000);
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  await page.locator('#snooze-date').fill(ymd);
  await page.locator('#snooze-time').fill('15:30');
  await expect(page.getByText(/^Wakes .*3:30\s?PM \(in \d+ d\)$/)).toBeVisible();
  await page.getByRole('button', { name: 'Snooze', exact: true }).click();
  await expect(page.getByText(/^Snoozed .* until .*3:30\s?PM\.$/)).toBeVisible(WAIT);
  await list(page, 'Snoozed').click();
  const rb = row(page, b.company);
  await expect(rb).toContainText(/Back in To decide \w{3} \d+/, WAIT); // three days out: the day alone
  await expect(rb.locator('[data-line]')).toHaveAttribute('title', /Snoozed until .*3:30\s?PM/);

  // Change date in the bar: 3 hours, a new time in the heading and on the server.
  const before = (await rb.locator('[data-line]').getAttribute('title'))!.match(/Snoozed until (.*), then/)![1];
  await rb.click();
  const strip = jobBox(page).getByText(/^Snoozed until /); // rows beside the job say it too
  await expect(strip).toContainText(before);
  await page.getByRole('button', { name: 'Change date' }).click();
  await chooseTime(page, '3 hours');
  await expect.poll(async () => Math.abs(Date.parse((await apiJob(request, b.id)).snoozeUntil!) - (Date.now() + 3 * 3_600_000)), WAIT).toBeLessThan(120_000);
  await expect(strip).not.toContainText(before); // the full day and time, so a new time that also ends in 3:30 still differs
  await expect(rb.locator('[data-line]')).not.toHaveAttribute('title', new RegExp(before));

  // Move back in the job's bar: back in To decide with a toast; Undo snoozes it again with a time.
  await ra.click();
  await page.waitForTimeout(400); // past the guard against a second press of the bar
  await page.getByRole('button', { name: 'Move back to Inbox' }).click();
  const toast = page.locator('[data-message-bar]').filter({ hasText: a.company }).filter({ hasText: 'back to To decide' });
  await expect(toast).toBeVisible(WAIT);
  await expect(ra).toHaveCount(0, WAIT);
  await barReady(page);
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(ra).toHaveCount(1, WAIT);
  await expect(ra).toContainText(BACK('\\d+:\\d\\d\\s?[AP]M'));
  expect((await apiJob(request, a.id)).status).toBe('snoozed');
  expect((await apiJob(request, a.id)).snoozeUntil).not.toBeNull();
});

test('snooze with no wake date from the detail, then Move back', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { id, company } = await add(request);
  await page.goto('/');
  await row(page, company).click({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Choose snooze time' }).click();
  const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith(`/api/jobs/${id}/status`));
  await page.getByRole('menuitem', { name: 'Until I bring it back' }).click();
  expect((await sent).postDataJSON()).toEqual({ status: 'snoozed', from: 'ingested', snoozeForever: true });
  await expect(jobBox(page).getByText('Snoozed, no wake date')).toBeVisible(WAIT); // the job's heading
  expect(await apiJob(request, id)).toMatchObject({ status: 'snoozed', snoozeUntil: null });
  await list(page, 'Snoozed').click();
  const r = row(page, company);
  await expect(r).toContainText('Snoozed until you bring it back');
  await r.click();
  await page.waitForTimeout(400); // past the guard against a second press of the bar
  await page.getByRole('button', { name: 'Move back to Inbox' }).click();
  await expect(r).toHaveCount(0, WAIT);
  await list(page, 'To decide').click();
  await expect(r).toHaveCount(1, WAIT);
  expect(await apiJob(request, id)).toMatchObject({ status: 'ingested', snoozeUntil: null });
});

test('Move back in the job\'s bar puts the job back in its state', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { id, company } = await add(request);
  await snoozeVia(request, id);
  await page.goto('/');
  await list(page, 'Snoozed').click({ timeout: 60_000 });
  await row(page, company).click();
  await page.getByRole('button', { name: 'Move back to Inbox' }).click();
  await expect.poll(async () => (await apiJob(request, id)), WAIT).toMatchObject({ status: 'ingested', snoozeUntil: null });
});

test('the detail menu offers the way back first, and moving a Finished job to To decide clears the outcome', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { id } = await add(request);
  expect((await request.patch(`/api/jobs/${id}/status`, { headers: H, data: { status: 'done', outcome: 'Rejected' } })).ok()).toBe(true);
  await page.goto('/?tab=board&stage=finished');
  await page.locator(`article[data-job-id="${id}"]`).click({ timeout: 60_000 });
  await (await openAt(page, /^Back to Inbox.*clears the outcome/)).click();
  await expect(page.locator('[data-message-bar]')).toContainText('The outcome (Rejected) was cleared.', WAIT);
  await expect.poll(() => apiJob(request, id), WAIT).toMatchObject({ status: 'ingested', outcome: null });

  // Snoozed from To decide by the split button's main part: the menu marks where it was.
  await page.waitForTimeout(400); // past the guard against a second press of the bar
  await page.getByRole('button', { name: /^Snooze for / }).click();
  // The screen, not the server: a menu opened before the job is drawn snoozed keeps the entries it opened with.
  await expect(page.getByRole('button', { name: 'Change date' })).toBeVisible(WAIT);
  await expect(await openAt(page, /^Back to Inbox.*where it was/)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
});

test('a refetch of the job during a press on an open stage menu item does not move the menu', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { id } = await add(request);
  expect((await request.patch(`/api/jobs/${id}/status`, { headers: H, data: { status: 'done', outcome: 'Rejected' } })).ok()).toBe(true);
  let title: string | null = null;
  await page.route((u) => u.pathname === `/api/jobs/${id}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...((await response.json()) as object), ...(title && { title }) } });
  });
  await page.goto(`/?job=${id}`);
  const option = await openAt(page, /^Back to Inbox/);
  await expect(page.locator('[data-just-opened]')).toHaveCount(0); // a menu just opened takes nothing
  await option.hover();
  // Every height the option is drawn at from here on. A jump lasts a few ms, too short to hit with the release every time.
  const tops = await option.evaluateHandle((el) => {
    const seen = new Set([Math.round(el.getBoundingClientRect().y)]); // the first is where it is pressed
    new MutationObserver(() => seen.add(Math.round(el.getBoundingClientRect().y))).observe(document, { childList: true, subtree: true, attributes: true });
    return seen;
  });
  await page.mouse.down();
  title = 'Retitled while the menu is open';
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))); // refetches, as on returning to the tab
  await expect(page.getByText(title)).toBeVisible(WAIT);
  await frames(page);
  expect(await tops.evaluate((s) => [...s]), 'the option moved under the pointer').toHaveLength(1);
  await page.mouse.up();
  await expect(page.locator('[data-message-bar]')).toContainText('The outcome (Rejected) was cleared.', WAIT);
  await expect.poll(() => apiJob(request, id), WAIT).toMatchObject({ status: 'ingested', outcome: null });
  await page.unrouteAll({ behavior: 'ignoreErrors' }); // a later refetch may still be in the handler
});

test('the list is in the address: a reload stays on Snoozed, and Back returns to To decide', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const a = await add(request);
  const b = await add(request);
  await snoozeVia(request, b.id);
  await page.goto('/');
  await expect(row(page, a.company)).toHaveCount(1, { timeout: 60_000 });
  await list(page, 'Snoozed').click();
  await expect(page).toHaveURL(/\?list=snoozed$/);
  await page.reload();
  await expect(list(page, 'Snoozed')).toHaveAttribute('aria-pressed', 'true', WAIT);
  await expect(row(page, b.company)).toHaveCount(1);
  await expect(row(page, a.company)).toHaveCount(0);
  await page.goBack();
  await expect(row(page, a.company)).toHaveCount(1, WAIT);
});

test('at 390px a snoozed row with a 60-character company fits', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const { id, company } = await add(request, `Snz${'x'.repeat(57)}`);
  expect(company).toHaveLength(60);
  await snoozeVia(request, id);
  await page.goto('/?list=snoozed');
  await expect(row(page, company)).toBeVisible({ timeout: 60_000 });
  const m = await row(page, company).evaluate((e) => ({ scroll: e.scrollWidth, client: e.clientWidth, doc: document.documentElement.scrollWidth, inner: window.innerWidth }));
  expect(m.scroll).toBeLessThanOrEqual(m.client);
  expect(m.doc).toBeLessThanOrEqual(m.inner);
});

// The action bar's targets: 36 px on a desktop, 44 px in the phone layout.
for (const [width, h] of [[1280, 36], [390, 44]] as const) test.describe(`at ${width}px`, () => {
  test.use({ hasTouch: width < 840 });
  test(`the action bar's buttons are ${h}px tall at ${width}px`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 800 });
    const { company } = await add(request);
    await page.goto('/');
    const card = row(page, company);
    await (width < 840 ? card.tap({ timeout: 60_000 }) : card.click({ timeout: 60_000 }));
    const bar = page.getByRole('toolbar', { name: `Actions for ${company}` });
    await expect(bar).toBeVisible(WAIT);
    const got = await Promise.all((await bar.locator('button, a').all()).map(async (l) => (await l.boundingBox())!.height));
    // On a phone the follow-up is in the ⋯ menu, not a button of its own.
    expect(got.length).toBeGreaterThan(width < 840 ? 2 : 3);
    expect([...new Set(got)]).toEqual([h]);
    expect(await bar.evaluate((e) => e.scrollWidth <= e.clientWidth), 'the bar is one line that fits').toBe(true);
  });
});

test('the Woke badge goes when the job is opened or its x is clicked, and comes back on a later wake', async ({ page, request }) => {
  test.setTimeout(120_000);
  const [A, B, C, D] = [await add(request), await add(request), await add(request), await add(request)];
  for (const j of [A, B, C, D]) await snoozeVia(request, j.id, 2 / 3600);
  await page.goto('/'); // the waker lands about a second after the time; a page opened before or after it shows the same badges
  const woke = (j: { company: string }) => row(page, j.company).getByText('Woke', { exact: true });
  for (const j of [A, B, C, D]) await expect(woke(j)).toBeVisible(WAIT);
  // On a phone the card makes every button 40 px tall; the x must not stretch the badge.
  await page.setViewportSize({ width: 390, height: 800 });
  expect((await woke(A).boundingBox())!.height).toBeLessThan(24);
  await page.setViewportSize({ width: 1280, height: 720 });
  // A: opening the detail dismisses it.
  await row(page, A.company).click();
  await expect(jobBox(page)).toBeVisible();
  await expect(woke(A)).toHaveCount(0, WAIT);
  // B: its x dismisses it and opens nothing.
  await row(page, B.company).getByRole('button', { name: 'Dismiss woke' }).click();
  await expect(woke(B)).toHaveCount(0, WAIT);
  await expect(page).toHaveURL(`/?job=${A.id}`); // still A beside the list
  await expect(woke(C)).toBeVisible();
  // D: opened (badge gone), snoozed again and woken again: the badge is back.
  await row(page, D.company).click();
  await expect(woke(D)).toHaveCount(0, WAIT);
  await page.goBack(); // closed: a job left open beside the list is seen as it wakes
  await snoozeVia(request, D.id, 2 / 3600);
  await expect.poll(async () => ((await (await request.get(`/api/jobs/${D.id}`)).json()) as { wokeAt: string | null }).wokeAt, WAIT).not.toBeNull(); // woken again; the reload reads the new list
  await page.reload();
  await expect(woke(D)).toBeVisible(WAIT);
  await expect(woke(A)).toHaveCount(0);
  await expect(woke(B)).toHaveCount(0);
  await expect(woke(C)).toBeVisible();
});
