import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { barReady, detail, job, jobBox, openSettings, patientMenus, settingsPage } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Closed posts in the Inbox, in a real browser: what moves under a press needs a layout engine. Most tests answer the API here (as in
// rejected.spec.ts); the first goes through the real one, where the fake reader closes a `?closes` link at its second read. That test
// writes the profile's check setting and reads every eligible job, so this file is in the shared-profile project.
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
const made: number[] = [];
let every: number | null | undefined;

const jobsNow = async (request: APIRequestContext) => ((await (await request.get('/api/jobs')).json()) as { jobs: { id: number; url: string; status: string }[] }).jobs;
const storedEvery = async (request: APIRequestContext) => ((await (await request.get('/api/profile')).json()) as { closedEveryHours: number | null }).closedEveryHours;

// Archived jobs leave every list, and the setting goes back.
test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
  if (every !== undefined) await request.patch('/api/profile', { headers: H, data: { closedEveryHours: every } });
  every = undefined;
});

test('a closed post leaves To decide, can be kept out or moved back, and is not checked again', async ({ page, request }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  every = await storedEvery(request);
  const base = `https://example.com/stillopen/${Date.now().toString(36)}-${test.info().repeatEachIndex}`;
  const urls = [`${base}/a`, `${base}/b`, `${base}/c?closes`];
  expect((await request.post('/api/jobs', { headers: H, data: { urls } })).ok()).toBe(true);
  await expect.poll(async () => (await jobsNow(request)).filter((j) => urls.includes(j.url) && j.status === 'ingested').length, WAIT).toBe(3);
  const listed = await jobsNow(request);
  const ids = urls.map((u) => listed.find((j) => j.url === u)!.id);
  made.push(...ids);
  const [a, b, closed] = ids;
  const row = (id: number) => page.locator(`article[data-job-id="${id}"]`);
  const show = (name: 'To decide' | 'Filtered') => page.getByRole('group', { name: 'Show' }).getByRole('button', { name: new RegExp(`^${name}`) });
  const scoring = async () => {
    await openSettings(page);
    await settingsPage(page, 'Scoring').click();
  };
  const status = page.locator('[data-still-open] [data-status]');
  const checkNow = page.getByRole('button', { name: 'Check now' });
  const inbox = () => page.getByRole('tab', { name: /^Inbox/ }).click();

  await page.goto('/');
  for (const id of ids) await expect(row(id)).toBeVisible(WAIT);
  await scoring();
  await checkNow.click();
  await expect(status).toHaveText(/^Last check today at .+: 1 closed\.$/, WAIT);

  await inbox();
  await expect(page.getByText('1 post closed.')).toBeVisible();
  await expect(row(closed)).toHaveCount(0);
  await expect(row(a)).toBeVisible();
  await expect(row(b)).toBeVisible();
  await page.getByRole('button', { name: 'See it' }).click();
  await expect(row(closed)).toContainText(/page not found \(404\)/i);
  await row(closed).click();
  const note = jobBox(page).locator('[data-closed-note]');
  await expect(note).toContainText('Post closed.');
  await expect(note).toContainText('page not found (404).');
  await expect(note).toContainText(/Checked today at/);
  const bar = page.getByRole('toolbar', { name: /^Actions for / });
  await expect(bar.getByRole('link', { name: /Open post/ })).toBeVisible();

  await bar.getByRole('button', { name: 'Keep out' }).click();
  await expect(page.locator('[data-message-bar]')).toContainText('kept out. It stays in Finished.', WAIT);
  await expect(row(closed)).toHaveCount(0);
  await barReady(page);
  await page.locator('[data-message-bar]').getByRole('button', { name: 'Undo' }).click();
  await expect(row(closed)).toBeVisible(WAIT);
  await row(closed).click();
  await bar.getByRole('button', { name: 'Move to Inbox' }).click();
  await expect(row(closed)).toHaveCount(0, WAIT);
  await show('To decide').click();
  await row(closed).click();
  const back = jobBox(page).locator('[data-moved-back-note]');
  await expect(back).toContainText(/said it closed on/);
  await expect(back).toContainText('You moved it back. Not checked again.');

  // The link is gone for good now, so a check that took it again would close it again: "1 closed".
  await scoring();
  await checkNow.click();
  await expect(status).toContainText('none closed.', WAIT);
  expect((await jobsNow(request)).find((j) => j.id === closed)!.status).toBe('ingested');

  const select = page.getByRole('combobox', { name: 'Filter out jobs whose post has closed' });
  await select.selectOption('off');
  await expect(status).toContainText('Off. Closed posts stay in To decide.');
  await expect(checkNow).toHaveCount(0);
  await expect.poll(() => storedEvery(request)).toBeNull();
  await select.selectOption('24');
  await expect(status).toContainText('Last check today at', WAIT);
  await expect(checkNow).toBeVisible();
  await expect.poll(() => storedEvery(request)).toBe(24);
});
const at = '2026-11-02T10:00:00.000Z';
const closedJob = (id: number, company: string) => job(id, company, { status: 'done', outcome: 'Abandoned' });
const decide = [job(1, 'Acme', { isNew: true }), job(2, 'Bolt'), job(3, 'Crux'), job(4, 'Dune')];
const unread = job(5, 'Unread', { status: 'initialized', score: null, title: null, company: null, error: { run: 'read', kind: 'unknown', message: 'No posting.' } });

const all = [...decide, unread, closedJob(11, 'Ember'), closedJob(12, 'Flint'), closedJob(21, 'Gale'), closedJob(22, 'Hale')];
/** `jobs`: in place of `all`. A marking of jobs as seen is kept. */
async function serve(page: Page, { jobs = all, ...over }: { jobs?: typeof all; closed?: []; linkedinUnchecked?: number } = {}) {
  const sent: string[] = [];
  let viewed = false;
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() !== 'GET') sent.push(`${req.method()} ${path}`);
    if (path === '/api/jobs/viewed') viewed = true;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs' && req.method() === 'GET') {
      return route.fulfill({ json: {
        jobs: viewed ? jobs.map((j) => ({ ...j, isNew: false })) : jobs, noProfile: false, line: 5,
        rejected: [21, 22].map((jobId) => ({ jobId, eventId: jobId * 10, score: 3, below: 5, refresh: false, at })),
        closed: [11, 12].map((jobId) => ({ jobId, eventId: jobId * 10, at, reason: { code: 'gone', status: 404 }, unseen: true })), ...over,
      } });
    }
    return route.fulfill({ json: req.method() === 'GET' ? [] : {} });
  });
  return { passes: () => sent.filter((s) => s.startsWith('PATCH')) };
}

/** The hold after a redraw counts by the page's Date: it stands still until `later`, so no load moves a second press past it. */
async function stillClock(page: Page) {
  let now = Date.now();
  const later = () => page.clock.setFixedTime((now += 1000));
  await later();
  return later;
}
const select = (page: Page) => page.getByRole('button', { name: 'Select', exact: true });
const middle = async (page: Page, name: string) => {
  const b = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
/** The bar above the rows: how tall it is, and whether its X and Select end the first row together. */
const bar = (page: Page) => page.getByRole('button', { name: 'Dismiss notice' }).evaluate((x) => {
  const b = x.parentElement!, s = x.nextElementSibling!.getBoundingClientRect(), r = x.getBoundingClientRect(), box = b.getBoundingClientRect();
  const second = b.querySelector(':scope > div');
  return {
    xThenSelect: x.nextElementSibling!.textContent === 'Select' && Math.abs((r.top + r.bottom) - (s.top + s.bottom)) < 2, atRight: box.right - s.right,
    secondBelow: !!second && second.getBoundingClientRect().top >= s.bottom - 1,
    wide: [...b.querySelectorAll('*')].every((e) => e.getBoundingClientRect().right <= box.right + 1),
    secondOneRow: !!second && new Set([...second.querySelectorAll('button')].map((e) => Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2))).size === 1,
  };
});

for (const width of [320, 390, 1280]) {
  test.describe(`at ${width}px`, () => {
    test.beforeEach(({ page }) => page.setViewportSize({ width, height: 800 }));

    test('the bar is two rows: the notice with X and Select at its right end, then the other links', async ({ page }) => {
      await serve(page);
      await page.goto('/');
      await expect(page.getByText('2 posts closed.')).toBeVisible();
      expect(await bar(page)).toEqual({ xThenSelect: true, atRight: 16, secondBelow: true, wide: true, secondOneRow: true });
    });

    test('signed out, the notice stays one row of the bar, and its link takes a finger', async ({ page }) => {
      await serve(page, { closed: [], linkedinUnchecked: 9 });
      await page.goto('/');
      const link = page.getByRole('button', { name: 'Sign in to LinkedIn' });
      // Two lines of text at most, so the first row is no taller than a button's and a half.
      expect(await link.evaluate((l) => l.parentElement!.getBoundingClientRect().height)).toBeLessThanOrEqual(44);
      expect(await link.evaluate((l) => { const after = getComputedStyle(l, '::after'); return parseFloat(after.height); })).toBeGreaterThanOrEqual(44);
      // The press area does not take the top of the link under it.
      const under = page.getByRole('button', { name: '1 link could not be read' });
      expect(await under.evaluate((u) => { const r = u.getBoundingClientRect(); return document.elementFromPoint(r.left + 5, r.top + 2) === u; })).toBe(true);
    });

    test('a double press on Select passes no job', async ({ page }) => {
      const api = await serve(page);
      await stillClock(page);
      await page.goto('/');
      await expect(page.getByText('2 posts closed.')).toBeVisible();
      const p = await middle(page, 'Select');
      await page.mouse.click(p.x, p.y);
      await expect(page.getByRole('button', { name: 'Start 0' })).toBeVisible();
      await page.mouse.click(p.x, p.y);
      await page.waitForTimeout(300);
      expect(api.passes()).toEqual([]);
      await expect(page.getByRole('button', { name: 'Start 0' })).toBeVisible();
    });

    test('a double press on "Mark as seen", which leaves the bar and moves the rows up, passes no job', async ({ page }) => {
      // No unread link: the bar's second row holds only that button, so it goes with it.
      const api = await serve(page, { jobs: all.filter((j) => j !== unread).map((j, i) => ({ ...j, isNew: i < 3 })) });
      await stillClock(page);
      await page.goto('/');
      await expect(page.getByText('2 posts closed.')).toBeVisible();
      const first = page.getByRole('button', { name: 'Pass on Acme' });
      const before = (await first.boundingBox())!.y;
      // Near the button's right end, over where the first row's Pass comes to stand.
      const b = (await page.getByRole('button', { name: 'Mark 3 new as seen' }).boundingBox())!;
      const p = { x: b.x + b.width - 12, y: b.y + b.height / 2 };
      await page.mouse.click(p.x, p.y);
      await expect.poll(async () => (await first.boundingBox())!.y).toBeLessThan(before);
      expect(await first.evaluate((e, at) => { const r = e.getBoundingClientRect(); return at.x > r.left && at.x < r.right && at.y > r.top && at.y < r.bottom; }, p)).toBe(true);
      await page.mouse.click(p.x, p.y);
      await page.waitForTimeout(300);
      expect(api.passes()).toEqual([]);
    });

    test('a double press on Cancel does not start selecting again', async ({ page }) => {
      await serve(page);
      const later = await stillClock(page);
      await page.goto('/');
      await expect(page.getByText('2 posts closed.')).toBeVisible();
      await select(page).click();
      await later();
      const p = await middle(page, 'Cancel');
      await page.mouse.click(p.x, p.y);
      await expect(select(page)).toBeVisible();
      await page.mouse.click(p.x, p.y);
      await page.waitForTimeout(300);
      await expect(select(page)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
    });

    test('a press on a row just after Select is not taken; a later one is', async ({ page }) => {
      const api = await serve(page);
      const later = await stillClock(page);
      await page.goto('/');
      await expect(page.getByText('2 posts closed.')).toBeVisible();
      await select(page).click();
      await expect(page.getByRole('button', { name: 'Start 0' })).toBeVisible();
      const p = await middle(page, 'Pass on Bolt');
      await page.mouse.click(p.x, p.y);
      await page.waitForTimeout(300);
      expect(api.passes()).toEqual([]);
      await later();
      await page.mouse.click(p.x, p.y);
      await expect.poll(api.passes).toEqual(['PATCH /api/jobs/2/status']);
    });

    test('an open group header has no fill until the pointer is on it', async ({ page }) => {
      await serve(page);
      await page.goto('/?list=filtered');
      const head = page.getByRole('button', { name: /^Post closed/ });
      await page.mouse.move(0, 0);
      const fill = () => head.evaluate((e) => getComputedStyle(e).backgroundColor);
      await expect.poll(fill).toBe('rgba(0, 0, 0, 0)');
      await head.hover();
      await expect.poll(fill).not.toBe('rgba(0, 0, 0, 0)');
    });
  });
}

/**
 * One open job (Acme) whose post closes when `shut()` is called, as the server would list it from then on; `sent` is what was written.
 * The page hears of it on its next read of the jobs: a return to the tab does one.
 */
async function serveOpen(page: Page, start: { closed?: boolean } = {}) {
  let isClosed = !!start.closed;
  let answered = false; // Keep out or Move to Inbox took it out of the closings
  let moved: string | null = null;
  let list: Promise<void> | null = null; // the list's answer is held back while this is out
  let listFails = false;
  const failed: number[] = []; // when each of the list's refused answers went out
  const sent: string[] = [];
  const now = () => [
    { ...decide[0], url: 'https://example.com/focus/1', isNew: false, ...(isClosed && { status: 'done', outcome: 'Abandoned' }), ...(moved && { status: moved, outcome: null }) },
    decide[1], decide[2],
  ];
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const is = `${req.method()} ${path}`;
    if (req.method() !== 'GET') sent.push(req.postData() ? `${is} ${req.postData()}` : is);
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/profile') return route.fulfill({ json: { apply: { basicsConfirmed: true }, closedEveryHours: 24 } });
    if (is === 'GET /api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (is === 'POST /api/apply') return route.fulfill({ json: { queued: [], skipped: [{ id: 1, why: 'open' }] } });
    if (is === 'GET /api/jobs') {
      await list;
      if (listFails) {
        await route.fulfill({ status: 500, json: { message: 'No.' } });
        failed.push(Date.now());
        return;
      }
      const closed = isClosed && !answered && !moved ? [{ jobId: 1, eventId: 10, at: new Date().toISOString(), reason: { code: 'gone', status: 404 }, unseen: true }] : [];
      return route.fulfill({ json: { jobs: now(), noProfile: false, line: 5, rejected: [], closed } });
    }
    if (is === 'GET /api/jobs/1') return route.fulfill({ json: detail(now()[0]) });
    if (is === 'POST /api/jobs/rejected/ok') answered = true;
    if (is === 'POST /api/jobs/rejected/ok/undo') answered = false;
    if (is === 'POST /api/jobs/1/move-back') { moved = 'ingested'; return route.fulfill({ json: { eventId: 11 } }); }
    if (is === 'POST /api/jobs/1/move-back/undo') moved = null;
    if (is === 'PATCH /api/jobs/1/status') { moved = (req.postDataJSON() as { status: string }).status; return route.fulfill({ json: { eventId: 12 } }); }
    if (is === 'POST /api/jobs/1/status/undo') { moved = null; return route.fulfill({ json: detail(now()[0]) }); }
    return route.fulfill({ json: req.method() === 'GET' ? [] : {} });
  });
  const read = async () => { await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))); };
  const shut = async () => { isClosed = true; await read(); };
  return {
    sent, shut, read,
    pass: () => { moved = 'done'; },
    /** Holds the list's answer back; the returned call lets it go. */
    slow: () => { let go!: () => void; list = new Promise<void>((r) => { go = r; }); return go; },
    failList: () => { listFails = true; },
    /** A refused read came a retry's wait (1 s) after the one before it: the retry has been made, and refused. */
    retried: () => failed.some((t, i) => i > 0 && t - failed[i - 1] >= 900),
  };
}

const buttons = (bar: Locator) => bar.locator('button, a').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? e.textContent));
const openBar = (page: Page) => page.getByRole('toolbar', { name: 'Actions for Acme' });
const rowsShown = (page: Page) => page.locator('article[data-job-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-job-id')));

const PRESSES: { name: RegExp; said: string; sent: RegExp[]; undo?: RegExp }[] = [
  { name: /^Pass/, said: 'Acme kept out. It stays in Finished.', sent: [/^POST \/api\/jobs\/rejected\/ok \{.*"jobId":1,"eventId":10/], undo: /^POST \/api\/jobs\/rejected\/ok\/undo / },
  { name: /^Snooze( for |$)/, said: 'Acme snoozed until ', sent: [/^PATCH \/api\/jobs\/1\/status \{"status":"snoozed"/], undo: /^POST \/api\/jobs\/1\/status\/undo / },
  { name: /^I applied/, said: 'Acme marked applied.', sent: [/^PATCH \/api\/jobs\/1\/status \{"status":"applied"/], undo: /^POST \/api\/jobs\/1\/status\/undo / },
  { name: /^Apply for me/, said: 'Acme is back in To decide, but did not start', sent: [/^POST \/api\/jobs\/1\/move-back \{"eventId":10/, /^POST \/api\/apply \{"ids":\[1\]/] },
];

for (const width of [390, 1280]) {
  test.describe(`a check ends on the open job at ${width}px`, () => {
    test.beforeEach(({ page }) => page.setViewportSize({ width, height: 800 }));

    for (const press of PRESSES) {
      test(`${String(press.name)} still works, and the buttons did not change`, async ({ page }) => {
        const api = await serveOpen(page);
        await page.goto('/?job=1');
        const bar = openBar(page);
        await expect(bar.getByRole('button', { name: press.name })).toBeVisible();
        if (width === 1280) await expect(page.locator('article[data-job-id]')).toHaveCount(3);
        const before = await buttons(bar);
        await api.shut();
        await expect(jobBox(page).locator('[data-closed-note]')).toContainText('Post closed.');
        await expect(page.getByRole('status').filter({ hasText: 'Check done. This post closed.' })).toHaveCount(1);
        expect(await buttons(bar)).toEqual(before);
        // The row goes from To decide; the other two stay where they are.
        if (width === 1280) await expect.poll(() => rowsShown(page)).toEqual(['2', '3']);

        await bar.getByRole('button', { name: press.name }).click();
        // On a phone Snooze is one button that asks for how long.
        if (String(press.name).includes('Snooze') && width === 390) await page.getByRole('dialog').getByRole('button', { name: /^1 hour/ }).click();
        const messages = page.locator('[data-message-bar]');
        await expect(messages).toContainText(press.said);
        for (const [i, want] of press.sent.entries()) expect(api.sent[i]).toMatch(want);
        expect(api.sent).toHaveLength(press.sent.length);
        if (press.undo) {
          await barReady(page);
          await messages.getByRole('button', { name: 'Undo' }).click();
          // Not the last request: the job is back in Filtered as a closed one, and showing it there sends its "seen" soon after.
          await expect.poll(() => api.sent.filter((s) => press.undo!.test(s)).length).toBe(1);
        }
      });
    }

    test('left alone, the job is only in Filtered afterwards', async ({ page }) => {
      const api = await serveOpen(page);
      await page.goto('/?job=1');
      await expect(openBar(page)).toBeVisible();
      await api.shut();
      await expect(jobBox(page).locator('[data-closed-note]')).toBeVisible();
      if (width === 390) await page.getByRole('region', { name: 'Open job' }).getByRole('button', { name: 'Inbox', exact: true }).click();
      else await page.locator('article[data-job-id="2"]').click();
      await expect.poll(() => rowsShown(page)).toEqual(['2', '3']);
      await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^Filtered/ }).click();
      await expect.poll(() => rowsShown(page)).toEqual(['1']);
    });

    test('by keyboard: See it, the job, Keep out, Undo, Move to Inbox', async ({ page }) => {
      const api = await serveOpen(page, { closed: true });
      await page.goto('/');
      await expect(page.getByText('1 post closed.')).toBeVisible();
      await tabTo(page, page.getByRole('button', { name: 'See it' }));
      await page.keyboard.press('Enter');
      const row = page.locator('article[data-job-id="1"]');
      await expect(row).toBeFocused();
      await page.keyboard.press('Enter');
      const bar = openBar(page);
      await expect(jobBox(page).locator('[data-closed-note]')).toBeVisible();
      await toolbarTo(page, bar.getByRole('button', { name: 'Keep out' }));
      await page.keyboard.press('Enter');
      const messages = page.locator('[data-message-bar]');
      await expect(messages).toContainText('Acme kept out.');
      await barReady(page);
      await tabTo(page, messages.getByRole('button', { name: 'Undo' }));
      await page.keyboard.press('Enter');
      await expect.poll(() => api.sent).toContainEqual(expect.stringMatching(/^POST \/api\/jobs\/rejected\/ok\/undo /));
      await expect(row).toBeVisible();
      // Beside the list the job closed with Keep out; a phone's page stays on it.
      if (width === 1280) {
        await tabTo(page, row);
        await page.keyboard.press('Enter');
      }
      await toolbarTo(page, bar.getByRole('button', { name: 'Move to Inbox' }));
      await page.keyboard.press('Enter');
      await expect.poll(() => api.sent).toContainEqual(expect.stringMatching(/^POST \/api\/jobs\/1\/move-back \{"eventId":10/));
    });
  });
}

const focused = (loc: Locator) => loc.evaluate((e) => e === document.activeElement, undefined, { timeout: 200 }).catch(() => false);

/** Tab, forwards, until `loc` has focus. */
async function tabTo(page: Page, loc: Locator) {
  for (let i = 0; i < 60; i++) {
    if (await focused(loc)) return;
    await page.keyboard.press('Tab');
  }
  await expect(loc).toBeFocused();
}

/** Tab into the toolbar (one stop), then its arrows. */
async function toolbarTo(page: Page, loc: Locator) {
  const bar = loc.locator('xpath=ancestor::*[@role="toolbar"][1]');
  await expect(loc).toBeVisible();
  for (let i = 0; i < 60; i++) {
    if (await bar.evaluate((b) => b.contains(document.activeElement))) break;
    await page.keyboard.press('Tab');
  }
  await page.keyboard.press('Home');
  for (let i = 0; i < 8 && !(await focused(loc)); i++) await page.keyboard.press('ArrowRight');
  await expect(loc).toBeFocused();
}

for (const width of [390, 1280]) {
  test.describe(`the job answers before the list, at ${width}px`, () => {
    test.beforeEach(({ page }) => page.setViewportSize({ width, height: 800 }));
    const WAITING = /^Pass|Snooze|follow-up|I applied|Apply for me/;
    const opened = async (page: Page) => {
      const api = await serveOpen(page);
      await page.goto('/?job=1');
      const bar = openBar(page);
      await expect(bar.getByRole('button', { name: /^I applied/ })).toBeVisible();
      return { api, bar, before: await buttons(bar) };
    };
    /** The job's own answer is in and drawn; the list's is not. */
    const jobRead = async (page: Page, read: () => Promise<void>) => {
      const answered = page.waitForResponse((r) => r.url().endsWith('/api/jobs/1'));
      await read();
      await answered;
      await page.waitForTimeout(500);
    };

    test('a closing: the buttons stay, and the list brings the note', async ({ page }) => {
      const { api, bar, before } = await opened(page);
      const go = api.slow();
      await jobRead(page, api.shut);
      expect(await buttons(bar)).toEqual(before);
      await expect(jobBox(page).locator('[data-facts]')).not.toContainText('Filtered');
      go();
      await expect(jobBox(page).locator('[data-closed-note]')).toContainText('Post closed.');
      expect(await buttons(bar)).toEqual(before);
    });

    test('passed in another tab: it settles as soon as the list is in', async ({ page }) => {
      const { api, bar, before } = await opened(page);
      const go = api.slow();
      api.pass();
      await jobRead(page, api.read);
      expect(await buttons(bar)).toEqual(before);
      go();
      await expect(bar.getByRole('button', { name: WAITING })).toHaveCount(0, { timeout: 3000 });
    });

    test('the list cannot be read: the buttons stay', async ({ page }) => {
      const { api, bar, before } = await opened(page);
      api.failList();
      await jobRead(page, api.shut);
      await expect.poll(api.retried).toBe(true);
      await page.waitForTimeout(500);
      expect(await buttons(bar)).toEqual(before);
    });
  });
}

for (const width of [320, 390, 1280]) {
  test.describe(`what comes by itself holds no press, at ${width}px`, () => {
    test.beforeEach(({ page }) => page.setViewportSize({ width, height: 800 }));

    test('on a fresh load, Select takes its first press', async ({ page }) => {
      await serve(page);
      await page.goto('/');
      await select(page).click();
      await expect(page.getByRole('button', { name: 'Start 0' })).toBeVisible({ timeout: 500 });
    });

    test('on a fresh load, the unread link takes its first press', async ({ page }) => {
      await serve(page);
      await page.goto('/');
      await page.getByRole('button', { name: '1 link could not be read' }).click();
      await expect(page.getByText('No posting.')).toBeVisible({ timeout: 500 });
    });

    test('the rows that "Reading" unfolds take a press at once', async ({ page }) => {
      const beingRead = job(6, 'Read', { status: 'initialized', score: null, title: null, company: null, progress: { step: 2, label: 'Reading the post' } });
      await serve(page, { jobs: [...all, beingRead] });
      await page.goto('/');
      await expect(page.getByText('2 posts closed.')).toBeVisible();
      await page.getByRole('button', { name: 'Reading 1 new job' }).click();
      await page.locator('article[data-job-id="6"]').click();
      await expect(page).toHaveURL(/job=6/, { timeout: 500 });
    });
  });
}

/** The real API, but To decide's check as `every` and LinkedIn signed out say it. */
async function signedOut(page: Page, every: number | null = 24) {
  await page.route((u) => ['/api/jobs', '/api/profile', '/api/post-check'].includes(u.pathname), async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') return route.continue();
    if (path === '/api/post-check') return route.fulfill({ json: { last: null, running: null, blocked: [{ site: 'Dice', n: 1 }], eligible: 10 } });
    if (path === '/api/profile') return route.fulfill({ json: { ...(await (await route.fetch()).json()), closedEveryHours: every } });
    return route.fulfill({ json: { jobs: decide, noProfile: false, line: 5, rejected: [], closed: [], linkedinUnchecked: 9 } });
  });
}

for (const width of [1024, 1280]) {
  test(`a double press on "Sign in to LinkedIn" stays on Accounts at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await signedOut(page);
    await page.clock.install();
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Sign in to LinkedIn' })).toBeVisible();
    // The list's own hold counts by performance.now: the whole page clock stands still from before the first press.
    await page.clock.pauseAt(Date.now() + 60_000);
    const b = (await page.getByRole('button', { name: 'Sign in to LinkedIn' }).boundingBox())!;
    const p = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    await page.mouse.click(p.x, p.y);
    await expect(settingsPage(page, 'Accounts')).toHaveAttribute('aria-current', 'page');
    // The list is under the pointer now.
    await expect.poll(() => page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[data-page]'), p)).toBe(true);
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(300);
    await expect(settingsPage(page, 'Accounts')).toHaveAttribute('aria-current', 'page');
  });
}

for (const width of [320, 390]) {
  test(`the closed-post setting at ${width}px: its control goes under the text, the warning is plain`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    for (const every of [24, null]) {
      await signedOut(page, every);
      await page.goto('/?tab=settings&section=scoring');
      const row = page.locator('[data-still-open]');
      const select = row.getByRole('combobox');
      await expect(select).toHaveValue(every ? String(every) : 'off');
      const text = (await row.getByText('They move to Filtered in your Inbox').boundingBox())!;
      expect((await select.boundingBox())!.y).toBeGreaterThanOrEqual(text.y + text.height);
      if (every) expect(await row.getByRole('alert').evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    }
  });
}
