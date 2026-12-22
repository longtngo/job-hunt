import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { frames } from './support';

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

const row = (page: Page, section: string, company: string) => page.locator(`[aria-labelledby="${section}"] article`).filter({ hasText: company });
const fold = (page: Page, title: string) => page.getByRole('heading', { name: title, exact: true }).getByRole('button');
// Opens the status menu and scrolls to the option, leaving it unclicked.
const openAt = async (page: Page, option: string | RegExp) => {
  await page.getByRole('combobox', { name: 'Status' }).click();
  // The menu opens scrolled down; scrolling up drops the arrow and shifts the rows 24px, so act only after it is gone.
  const up = page.locator('[data-slot="select-scroll-up-button"]');
  await expect(up).toBeVisible();
  await page.getByRole('option', { name: option }).scrollIntoViewIfNeeded();
  await expect(up).toHaveCount(0);
  return page.getByRole('option', { name: option });
};
const move = async (page: Page, option: string | RegExp) => (await openAt(page, option)).click();
const apiJob = async (request: APIRequestContext, id: number) => (await (await request.get(`/api/jobs/${id}`)).json()) as { status: string; outcome: string | null; snoozeUntil: string | null };
// Snoozes through the API (the status menu no longer offers Snoozed), `hours` from now.
const snoozeVia = async (request: APIRequestContext, id: number, hours = 5) =>
  expect((await request.patch(`/api/jobs/${id}/status`, { headers: H, data: { status: 'snoozed', snoozeUntil: new Date(Date.now() + hours * 3_600_000).toISOString() } })).ok()).toBe(true);
const chooseTime = async (page: Page, item: string) => { await page.getByRole('menuitem', { name: new RegExp(`^${item}`) }).click(); };
const closeDetail = (page: Page) => page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
const WHEN = (time: string) => new RegExp(`Until \\w{3}, \\w{3} \\d+, ${time}`);


test('snooze 1 hour from the split button, Specify a date, Change…, Wake now and Undo', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const a = await add(request);
  const b = await add(request);
  await page.goto('/');

  // 1 hour from the chevron menu: the job leaves To decide; the folded Snoozed section shows it "Until ..." about an hour out.
  await row(page, 'inbox-todecide', a.company).click({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Choose snooze time' }).click();
  await expect(page.getByRole('menu').getByText(`Snooze ${a.company} for`)).toBeVisible();
  await chooseTime(page, '1 hour');
  await expect(page.getByText(new RegExp(`^Snoozed ${a.company} until `))).toBeVisible(WAIT);
  await expect(page.getByRole('button', { name: /^Snooze for / })).toHaveCount(0); // a snoozed job has no split button
  const first = Date.parse((await apiJob(request, a.id)).snoozeUntil!);
  expect(Math.abs(first - (Date.now() + 3_600_000))).toBeLessThan(120_000);
  await closeDetail(page);
  await expect(row(page, 'inbox-todecide', a.company)).toHaveCount(0);
  await expect(fold(page, 'Snoozed')).toHaveAttribute('aria-expanded', 'false');
  await fold(page, 'Snoozed').click();
  const ra = row(page, 'inbox-snoozed', a.company);
  await expect(ra).toContainText(WHEN('\\d+:\\d\\d\\s?[AP]M'));
  await expect(ra).toContainText('· was To decide');

  // Specify a date: three days out at 3:30 PM; the dialog says when it wakes, and the row shows that time.
  await row(page, 'inbox-todecide', b.company).click();
  await page.getByRole('button', { name: 'Choose snooze time' }).click();
  await page.getByRole('menuitem', { name: 'Specify a date…' }).click();
  const d = new Date(Date.now() + 3 * 86_400_000);
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  await page.locator('#snooze-date').fill(ymd);
  await page.locator('#snooze-time').fill('15:30');
  await expect(page.getByText(/^Wakes .*3:30\s?PM \(in \d+ d\)$/)).toBeVisible();
  await page.getByRole('button', { name: 'Snooze', exact: true }).click();
  await expect(page.getByText(/^Snoozed .* until .*3:30\s?PM\.$/)).toBeVisible(WAIT);
  await closeDetail(page);
  const rb = row(page, 'inbox-snoozed', b.company);
  await expect(rb).toContainText(WHEN('3:30\\s?PM'), WAIT);

  // Change… on its strip: 3 hours, a new time on the strip and the server.
  const before = (await rb.textContent())!.match(/Until [^·]*/)![0].trim();
  await rb.click();
  const strip = page.getByText(/^Snoozed until /);
  await expect(strip).toContainText(before.replace('Until ', ''));
  await page.getByRole('button', { name: 'Change…' }).click();
  await chooseTime(page, '3 hours');
  await expect.poll(async () => Math.abs(Date.parse((await apiJob(request, b.id)).snoozeUntil!) - (Date.now() + 3 * 3_600_000)), WAIT).toBeLessThan(120_000);
  await expect(strip).not.toContainText(before.replace('Until ', '')); // the full day and time, so a new time that also ends in 3:30 still differs
  await closeDetail(page);
  await expect(rb).not.toContainText(before);

  // Wake now on the row: back in To decide with a toast; Undo snoozes it again with a time.
  await ra.getByRole('button', { name: 'Wake now, back to To decide' }).click();
  await expect(row(page, 'inbox-todecide', a.company)).toHaveCount(1, WAIT);
  await expect(ra).toHaveCount(0);
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: a.company }).filter({ hasText: 'back to To decide' });
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(ra).toHaveCount(1, WAIT);
  await expect(ra).toContainText(WHEN('\\d+:\\d\\d\\s?[AP]M'));
  expect((await apiJob(request, a.id)).status).toBe('snoozed');
  expect((await apiJob(request, a.id)).snoozeUntil).not.toBeNull();
});

test('snooze with no wake date from the detail, then Wake now', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { id, company } = await add(request);
  await page.goto('/');
  await row(page, 'inbox-todecide', company).click({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Choose snooze time' }).click();
  const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith(`/api/jobs/${id}/status`));
  await page.getByRole('menuitem', { name: 'Until I bring it back' }).click();
  expect((await sent).postDataJSON()).toEqual({ status: 'snoozed', from: 'ingested', snoozeForever: true });
  await expect(page.getByRole('dialog').getByText('Snoozed, no wake date')).toBeVisible(WAIT); // the detail banner
  expect(await apiJob(request, id)).toMatchObject({ status: 'snoozed', snoozeUntil: null });
  await closeDetail(page);
  await fold(page, 'Snoozed').click();
  const r = row(page, 'inbox-snoozed', company);
  await expect(r).toContainText('Snoozed, no wake date');
  await r.getByRole('button', { name: 'Wake now, back to To decide' }).click();
  await expect(row(page, 'inbox-todecide', company)).toHaveCount(1, WAIT);
  await expect(r).toHaveCount(0);
  expect(await apiJob(request, id)).toMatchObject({ status: 'ingested', snoozeUntil: null });
});

test('Wake now on the detail strip puts the job back in its state', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { id, company } = await add(request);
  await snoozeVia(request, id);
  await page.goto('/');
  await fold(page, 'Snoozed').click({ timeout: 60_000 });
  await row(page, 'inbox-snoozed', company).click();
  await page.getByRole('button', { name: 'Wake now' }).click();
  await expect.poll(async () => (await apiJob(request, id)), WAIT).toMatchObject({ status: 'ingested', snoozeUntil: null });
});

test('the detail menu offers the way back first, and moving a Done job to To decide clears the outcome', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { id } = await add(request);
  expect((await request.patch(`/api/jobs/${id}/status`, { headers: H, data: { status: 'done', outcome: 'Rejected' } })).ok()).toBe(true);
  await page.goto('/');
  await page.getByRole('tab', { name: /^Board/ }).click();
  await page.locator(`article[data-job-id="${id}"]`).click({ timeout: 60_000 });
  await move(page, /^To decide.*clears the outcome/);
  await expect(page.getByText(/The outcome \(Rejected\) was cleared\./)).toBeVisible(WAIT);
  await expect.poll(() => apiJob(request, id), WAIT).toMatchObject({ status: 'ingested', outcome: null });

  // Snoozed from To decide by the split button's main part: the status menu leads with "Back to where it was", and does not offer Snoozed to others.
  await page.getByRole('button', { name: /^Snooze for / }).click();
  await expect.poll(async () => (await apiJob(request, id)).status, WAIT).toBe('snoozed');
  await page.getByRole('combobox', { name: 'Status' }).click();
  await expect(page.getByRole('group', { name: 'Back to where it was' }).getByRole('option', { name: /^To decide/ })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('a refetch of the job during a press on an open status menu option does not move the menu', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { id } = await add(request);
  expect((await request.patch(`/api/jobs/${id}/status`, { headers: H, data: { status: 'done', outcome: 'Rejected' } })).ok()).toBe(true);
  let title: string | null = null;
  await page.route((u) => u.pathname === `/api/jobs/${id}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...((await response.json()) as object), ...(title && { title }) } });
  });
  await page.goto(`/?job=${id}`);
  const option = await openAt(page, /^To decide/);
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
  await expect(page.getByText(/The outcome \(Rejected\) was cleared\./)).toBeVisible(WAIT);
  await expect.poll(() => apiJob(request, id), WAIT).toMatchObject({ status: 'ingested', outcome: null });
  await page.unrouteAll({ behavior: 'ignoreErrors' }); // a later refetch may still be in the handler
});

test('folds are remembered across a reload: Snoozed opened, To decide folded', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const a = await add(request);
  const b = await add(request);
  await snoozeVia(request, b.id);
  await page.goto('/');
  await expect(row(page, 'inbox-todecide', a.company)).toHaveCount(1, { timeout: 60_000 });
  await fold(page, 'Snoozed').click();
  await fold(page, 'To decide').click();
  await expect(fold(page, 'To decide')).toHaveAttribute('aria-expanded', 'false');
  await page.reload();
  await expect(fold(page, 'Snoozed')).toHaveAttribute('aria-expanded', 'true', WAIT);
  await expect(fold(page, 'To decide')).toHaveAttribute('aria-expanded', 'false');
  await expect(row(page, 'inbox-snoozed', b.company)).toHaveCount(1);
  await expect(row(page, 'inbox-todecide', a.company)).toHaveCount(0);
});

test('at 390px a folded Snoozed header with a 60-character company fits', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const { id, company } = await add(request, `Snz${'x'.repeat(57)}`);
  expect(company).toHaveLength(60);
  // Ten minutes out sorts first among Snoozed jobs (the header names only the first three), ahead of every other test's snooze (1 hour at the least) however the files interleave.
  await snoozeVia(request, id, 1 / 6);
  await page.goto('/');
  const header = fold(page, 'Snoozed').locator('xpath=ancestor::section[1]/div[1]');
  await expect(header).toContainText('Snz', { timeout: 60_000 });
  await expect(fold(page, 'Snoozed')).toHaveAttribute('aria-expanded', 'false');
  const m = await header.evaluate((e) => ({ scroll: e.scrollWidth, client: e.clientWidth, doc: document.documentElement.scrollWidth, inner: window.innerWidth }));
  expect(m.scroll).toBeLessThanOrEqual(m.client);
  expect(m.doc).toBeLessThanOrEqual(m.inner);
});

// The status Select, the split's main part and its chevron are one height (28 px at 1280, 40 px at 390), measured in the panel of an open job.
for (const [width, h] of [[1280, 28], [390, 40]] as const) {
  test(`the status menu and the split button are ${h}px tall at ${width}px`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 800 });
    const { company } = await add(request);
    await page.goto('/');
    await row(page, 'inbox-todecide', company).click({ timeout: 60_000 });
    const heights = [page.getByRole('combobox', { name: 'Status' }), page.getByRole('button', { name: /^Snooze for / }), page.getByRole('button', { name: 'Choose snooze time' })];
    for (const l of heights) await expect(l).toBeVisible(WAIT);
    const got = await Promise.all(heights.map(async (l) => (await l.boundingBox())!.height));
    expect(got).toEqual([h, h, h]);
  });
}

test('the Woke badge goes when the job is opened or its x is clicked, and comes back on a later wake', async ({ page, request }) => {
  test.setTimeout(120_000);
  const [A, B, C, D] = [await add(request), await add(request), await add(request), await add(request)];
  for (const j of [A, B, C, D]) await snoozeVia(request, j.id, 2 / 3600);
  await page.goto('/'); // the waker lands about a second after the time; a page opened before or after it shows the same badges
  const woke = (j: { company: string }) => row(page, 'inbox-todecide', j.company).getByText('Woke', { exact: true });
  for (const j of [A, B, C, D]) await expect(woke(j)).toBeVisible(WAIT);
  // On a phone the card makes every button 40 px tall; the x must not stretch the badge.
  await page.setViewportSize({ width: 390, height: 800 });
  expect((await woke(A).boundingBox())!.height).toBeLessThan(24);
  await page.setViewportSize({ width: 1280, height: 720 });
  // A: opening the detail dismisses it.
  await row(page, 'inbox-todecide', A.company).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await closeDetail(page);
  await expect(woke(A)).toHaveCount(0, WAIT);
  // B: its x dismisses it and opens nothing.
  await row(page, 'inbox-todecide', B.company).getByRole('button', { name: 'Dismiss woke' }).click();
  await expect(woke(B)).toHaveCount(0, WAIT);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(woke(C)).toBeVisible();
  // D: opened (badge gone), snoozed again and woken again: the badge is back.
  await row(page, 'inbox-todecide', D.company).click();
  await closeDetail(page);
  await expect(woke(D)).toHaveCount(0, WAIT);
  await snoozeVia(request, D.id, 2 / 3600);
  await expect.poll(async () => ((await (await request.get(`/api/jobs/${D.id}`)).json()) as { wokeAt: string | null }).wokeAt, WAIT).not.toBeNull(); // woken again; the reload reads the new list
  await page.reload();
  await expect(woke(D)).toBeVisible(WAIT);
  await expect(woke(A)).toHaveCount(0);
  await expect(woke(B)).toHaveCount(0);
  await expect(woke(C)).toBeVisible();
});
