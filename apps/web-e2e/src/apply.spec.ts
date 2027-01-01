import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { openSettings, jobBox, settingsPage, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Apply for me end to end on the e2e API (fake AI, fake reader): the apply browser is offline except for loopback, so every post and form
// is served here on 127.0.0.1. No path is under /api (the gate blocks a loopback /api path). One server and one database, so the tests
// run in order: the first sets the basics, the second remembers an answer the third fills. After, its jobs are archived (the tracker counts
// every job left to score) and the apply settings put back.
test.describe.configure({ mode: 'serial' });
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 60_000 };
const OK_PAGE = '<p>Thank you! Your application has been received.</p>';
const ESSAY = 'Fake essay draft.'; // the fake applyEssay
const YEARS = 'Years of TypeScript experience';
const WHY = '<label for=why>Why do you want to work here?</label><textarea id=why name=why></textarea>';
const NAME_EMAIL = '<label for=fn>Full name</label><input id=fn name=fn><label for=em>Email</label><input id=em name=em type=email>';

const page1 = (p: string) =>
  `<form method=post action=/${p}/step2>${NAME_EMAIL}<label for=yrs>${YEARS}</label><input id=yrs name=yrs required><button type=submit>Next</button></form>`;
const page2 = (p: string) => `<form method=post action=/${p}/done>${WHY}<button type=submit>Submit application</button></form>`;
/** Path to [html]; a POST to /b/done answers with no confirmation, so the run asks "Did it go through?". */
const ROUTES: Record<string, string> = {
  '/post': '<h1>Engineer</h1><a href=/form>Apply for this job</a>',
  '/form': `<form method=post action=/done>${NAME_EMAIL}<label for=ph>Phone</label><input id=ph name=ph type=tel>${WHY}<button type=submit>Submit application</button></form>`,
  '/done': OK_PAGE,
  ...Object.fromEntries(['b', 'c', 'd'].flatMap((p) => [
    [`/${p}/post`, `<h1>Engineer</h1><a href=/${p}/form>Apply for this job</a>`],
    [`/${p}/form`, page1(p)],
    [`/${p}/step2`, page2(p)],
    [`/${p}/done`, p === 'b' ? '<p>Got it.</p>' : OK_PAGE],
  ])),
};

// Two pages and no question: for two tabs on one run.
Object.assign(ROUTES, {
  '/g/post': '<h1>Engineer</h1><a href=/g/form>Apply for this job</a>',
  '/g/form': `<form method=post action=/g/step2>${NAME_EMAIL}<button type=submit>Next</button></form>`,
  '/g/step2': `<form method=post action=/g/done><label for=city>City</label><input id=city name=city><button type=submit>Submit application</button></form>`,
  '/g/done': OK_PAGE,
});

// A question of its own, so the run of the presses stops on page 1 for an answer.
Object.assign(ROUTES, {
  '/f/post': '<h1>Engineer</h1><a href=/f/form>Apply for this job</a>',
  '/f/form': page1('f').replace('Years of TypeScript experience', 'Years of Rust experience'),
  '/f/step2': page2('f'),
  '/f/done': OK_PAGE,
});

// Its own question, for the run that is taken over and handed back.
Object.assign(ROUTES, {
  '/h/post': '<h1>Engineer</h1><a href=/h/form>Apply for this job</a>',
  '/h/form': page1('h').replace('Years of TypeScript experience', 'Years of Elm experience'),
  '/h/step2': page2('h'),
  '/h/done': OK_PAGE,
});

// And one more for the run that is stopped and then finished by hand.
Object.assign(ROUTES, {
  '/i/post': '<h1>Engineer</h1><a href=/i/form>Apply for this job</a>',
  '/i/form': `<form method=post action=/i/step2>${NAME_EMAIL}<button type=submit>Next</button></form>`,
  '/i/step2': page2('i'),
  '/i/done': OK_PAGE,
});

// And one for the run that is stopped, closed and opened again.
Object.assign(ROUTES, {
  '/r/post': '<h1>Engineer</h1><a href=/r/form>Apply for this job</a>',
  '/r/form': `<form method=post action=/r/done>${NAME_EMAIL}<button type=submit>Submit application</button></form>`,
  '/r/done': OK_PAGE,
});

// Page 2's essay box takes 5 characters, so the agent's draft does not fit and the run asks for a "Draft answer".
Object.assign(ROUTES, {
  '/e/post': '<h1>Engineer</h1><a href=/e/form>Apply for this job</a>',
  '/e/form': page1('e').replace('Years of TypeScript experience', 'Years of Go experience'),
  '/e/step2': `<form method=post action=/e/done><label for=why>Why do you want to work here?</label><textarea id=why name=why maxlength=5></textarea><button type=submit>Submit application</button></form>`,
  '/e/done': OK_PAGE,
});

const posts: { path: string; body: string }[] = [];
let server: Server;
let origin = '';
const added: number[] = [];

test.beforeAll(async ({ request }) => {
  // A fresh server has Apply for me off (Settings, Labs); this file drives it.
  expect((await request.post('/api/apply/enabled', { headers: H, data: { enabled: true } })).ok()).toBe(true);
  server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => (body += c));
    req.on('end', () => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      if (req.method !== 'GET') posts.push({ path, body: decodeURIComponent(body.replace(/\+/g, ' ')) });
      const html = ROUTES[path];
      res.writeHead(html ? 200 : 404, { 'content-type': 'text/html' }).end(html ? `<!doctype html><title>Acme careers</title>${html}` : 'not found');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async ({ request }) => {
  const s = (await (await request.get('/api/apply')).json()) as { now: { id: number } | null; queue: { id: number }[] };
  const off = await request.post('/api/apply/enabled', { headers: H, data: { enabled: false, stopRuns: [...(s.now ? [s.now.id] : []), ...s.queue.map((r) => r.id)] } });
  expect(off.ok()).toBe(true); // back to a fresh server's off (labs.spec starts from it)
  await request.put('/api/profile', { headers: H, data: { applyStop: 'unsure', applyReviewAt: 'page' } });
  for (const id of added) await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
});

const sent = (path: string) => posts.filter((p) => p.path === path);
/** A button that acts takes a press once it has stood still, and none just after another press: wait for both, as a person does. */
async function ready(b: Locator) {
  await b.waitFor(WAIT);
  await b.scrollIntoViewIfNeeded();
  await b.page().waitForTimeout(100); // the watch looks every 50 ms
  await expect(b).toHaveAttribute('data-armed', '', WAIT);
  await b.page().waitForTimeout(550);
}
async function press(b: Locator) {
  await ready(b);
  await b.click();
}
/** Sending asks first: the card's button, then the dialog's. */
async function send(panel: Locator, name: 'Submit application' | 'Send this page') {
  await press(panel.getByRole('button', { name: `${name}…` }));
  await press(panel.page().getByRole('dialog').getByRole('button', { name, exact: true }));
}

/** Adds the job at `path` by the real API and waits until it is in To decide; its id. */
async function addJob(request: APIRequestContext, path: string): Promise<number> {
  const url = `${origin}${path}`;
  expect((await request.post('/api/jobs', { headers: H, data: { urls: [url] } })).ok()).toBe(true);
  const find = async () => ((await (await request.get('/api/jobs')).json()) as { jobs: { id: number; url: string; status: string }[] }).jobs.find((j) => j.url === url);
  await expect.poll(async () => (await find())?.status, WAIT).toBe('ingested');
  const id = (await find())!.id;
  added.push(id);
  return id;
}

// A run opens on the Applying page, beside its list.
const panelOf = (page: Page) => page.getByRole('complementary', { name: 'Apply for me', exact: true });
/** Picks each Settings, Apply for me choice and waits until the profile has it (the run reads the saved profile). */
const settings = async (page: Page, request: APIRequestContext, choices: [label: string, key: string, value: string][]) => {
  await openSettings(page);
  await settingsPage(page, 'Application answers').click();
  for (const [label, key, value] of choices) {
    // Stop so you can check is a drop-down; Stop on every page is a switch, on for 'page'. Each saves at once.
    if (key === 'applyStop') await page.getByLabel(label).selectOption(value);
    else {
      const every = page.getByRole('switch', { name: label });
      await expect(every).toBeVisible();
      if ((await every.getAttribute('aria-checked')) !== String(value === 'page')) await every.click();
    }
    await expect.poll(async () => ((await (await request.get('/api/profile')).json()) as Record<string, unknown>)[key], WAIT).toBe(value);
  }
};
/** The agent drafted the essay into the form itself (no question): the review row has it, marked for a check. */
const expectDrafted = async (panel: Locator) => {
  const row = panel.getByRole('row').filter({ hasText: 'Why do you want to work here?' });
  await expect(row).toBeVisible();
  await expect(row).toContainText(ESSAY);
  await expect(row).toContainText('drafted by the agent');
  await expect(row).toHaveAttribute('data-marked', 'check');
};
// Apply for me goes to the Applying page with the run open.
const startFromInbox = async (page: Page, id: number) => {
  await page.getByRole('tab', { name: /^Inbox/ }).click();
  await page.locator(`article[data-job-id="${id}"]`).click();
  await jobBox(page).getByRole('button', { name: 'Apply for me' }).click();
};

test('Apply for me fills, reviews and submits a local form', async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = await addJob(request, '/post');
  await page.goto('/');

  // First start: the basics card, then the run panel.
  await startFromInbox(page, id);
  const basics = page.locator('[data-basics]');
  await expect(basics.getByText('Your application details are not set up yet.')).toBeVisible(WAIT);
  for (const [name, v] of [['Full name', 'Ada Lovelace'], ['Email', 'ada@example.com'], ['Phone', '+1 555 0100 200'], ['City', 'London']]) await basics.getByLabel(name).fill(v);
  await basics.getByRole('button', { name: 'Save and start' }).click();
  const panel = panelOf(page);
  await expect(panel.locator('[data-run-company]')).toHaveText('Acme', WAIT);

  // The Applying tab has it as Now.
  await page.getByRole('tab', { name: /^Applying/ }).click();
  await expect(page.getByRole('heading', { name: 'Now' })).toBeVisible();
  await expect(page.getByRole('tabpanel').getByRole('article').filter({ hasText: 'Acme' })).toHaveCount(1);

  // The essay is drafted into the form, never asked; the page waits for the OK, and nothing is sent until then.
  await expect(panel.getByText('Check this page before it goes to Acme')).toBeVisible(WAIT);
  await expect(panel.getByRole('textbox', { name: 'Draft answer' })).toHaveCount(0);
  await expectDrafted(panel);
  expect(sent('/done')).toEqual([]);
  await send(panel, 'Submit application');
  await expect(panel.getByText(/^Submitted at /)).toBeVisible(WAIT);
  expect(sent('/done')).toHaveLength(1);
  expect(sent('/done')[0].body).toContain(`why=${ESSAY}`);
  expect(sent('/done')[0].body).toContain('ada@example.com');

  // Board: under Applied; its detail has the record.
  await panel.getByRole('button', { name: 'Close' }).first().click();
  await page.getByRole('tab', { name: 'Board' }).click();
  const card = page.getByRole('region', { name: 'Applied' }).locator(`article[data-job-id="${id}"]`);
  await expect(card).toHaveCount(1, WAIT);
  await card.click();
  const detail = jobBox(page);
  await detail.getByRole('tab', { name: /^Progress/ }).click(WAIT);
  await detail.getByRole('button', { name: /^Show what was sent/ }).click(WAIT);
  await expect(detail.getByRole('region', { name: 'Application sent by the app' })).toBeVisible();
  await expect(detail.getByText(ESSAY)).toBeVisible();
  await detail.getByRole('button', { name: 'Close' }).first().click();
  expect(posts.map((p) => p.path)).toEqual(['/done']);
});

test('review once before Submit: a question remembered, take control and hand back, confirm Yes', async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = await addJob(request, '/b/post');
  await page.goto('/');
  await settings(page, request, [['Stop on every page', 'applyReviewAt', 'end']]);

  await startFromInbox(page, id);
  const panel = panelOf(page);
  // Page 1 asks for the years; the answer is remembered (the box is ticked by default).
  await expect(panel.locator('b', { hasText: YEARS })).toBeVisible(WAIT);
  await expect(panel.getByRole('checkbox', { name: /Remember for next time/ })).toBeChecked();
  await panel.getByRole('textbox', { name: 'Your answer' }).fill('6');
  await press(panel.getByRole('button', { name: 'Use this answer' }));

  // Under "once, before Submit" page 1's Next goes without review; page 2's essay is drafted, then the one review, with page 1 as already sent.
  await expect(panel.getByText('Check this page before it goes to Acme')).toBeVisible(WAIT);
  await expectDrafted(panel);
  expect(sent('/b/step2')).toHaveLength(1);
  expect(sent('/b/step2')[0].body).toContain('yrs=6');
  await expect(panel.getByText(/^Already sent \(\d+ fields?\)$/)).toBeVisible();

  // Take control, then hand back: the agent reads the page again and comes back to the same review.
  await press(panel.getByRole('button', { name: 'Take control to change something' }));
  await expect(panel.locator('[data-pill="you"]')).toHaveText('You have control', WAIT);
  await press(panel.getByRole('button', { name: 'Hand back to the agent' }));
  await expect(panel.getByText('Check this page before it goes to Acme')).toBeVisible(WAIT);
  expect(sent('/b/done')).toEqual([]);

  // The site answers with no confirmation: the run asks, and Yes moves the job to Applied.
  await send(panel, 'Submit application');
  await expect(panel.getByText('Did it go through?')).toBeVisible(WAIT);
  expect(sent('/b/done')).toHaveLength(1);
  expect(sent('/b/done')[0].body).toContain(`why=${ESSAY}`);
  await press(panel.getByRole('button', { name: 'Yes, it was sent' }));
  await expect.poll(async () => ((await (await request.get(`/api/jobs/${id}`)).json()) as { status: string }).status, WAIT).toBe('applied');
});

test('review each page under Always stop: the remembered answer fills page 1, both pages are checked', async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = await addJob(request, '/c/post');
  await page.goto('/');
  await settings(page, request, [['Stop on every page', 'applyReviewAt', 'page'], ['Stop so you can check', 'applyStop', 'always']]);

  await startFromInbox(page, id);
  const panel = panelOf(page);
  // Page 1: no question (the saved answer filled it), and its own review with Send this page.
  await expect(panel.getByText('Check this page before it goes to Acme')).toBeVisible(WAIT);
  await expect(panel.getByRole('button', { name: 'Send this page' })).toBeVisible();
  const row = panel.getByRole('row').filter({ hasText: YEARS });
  await expect(row).toContainText('6');
  await expect(row).toContainText('saved answer');
  expect(sent('/c/step2')).toEqual([]);
  await send(panel, 'Send this page');

  // Page 2: the essay is drafted, then its own review (nothing already sent under per-page review), then Submit.
  await expect(panel.getByRole('button', { name: 'Submit application…' })).toBeVisible(WAIT);
  await expectDrafted(panel);
  expect(sent('/c/step2')[0].body).toContain('yrs=6');
  await expect(panel.getByText(/^Already sent/)).toHaveCount(0);
  expect(sent('/c/done')).toEqual([]);
  await send(panel, 'Submit application');
  await expect(panel.getByText(/^Submitted at /)).toBeVisible(WAIT);
  expect(sent('/c/done')).toHaveLength(1);
  expect(sent('/c/done')[0].body).toContain(`why=${ESSAY}`);

  // The Applying tab lists all three as finished and now in Applied; Saved answers keeps the years, used once (run B's own answer is asked, not saved).
  await panel.getByRole('button', { name: 'Close' }).first().click();
  await page.getByRole('tab', { name: /^Applying/ }).click();
  await expect(page.getByRole('tabpanel').getByText(/now in Applied/)).toHaveCount(3, WAIT);
  await openSettings(page);
  await settingsPage(page, 'Application answers').click();
  const saved = page.getByRole('listitem').filter({ hasText: YEARS });
  await expect(saved).toContainText('Used 1 time · last Acme', WAIT);
});

test('the run view and its agent column scroll on their own, the action bar stays in sight', async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 600 });
  const id = await addJob(request, '/d/post');
  await page.goto('/');
  await startFromInbox(page, id);
  const panel = panelOf(page);
  await expect(panel.getByText('Check this page before it goes to Acme')).toBeVisible(WAIT);
  const frame = panel.getByAltText('Live view of the application page').locator('xpath=../..');
  const scrollTop = (l: Locator) => l.evaluate((e) => e.scrollTop);
  const box = async (l: Locator) => (await l.boundingBox())!;
  const m: Record<string, unknown> = {};

  // a) beside the list at 1280x600: the run overflows; its action bar stays at the top, and the card is above the live form.
  const bar = panel.locator('[data-actions]');
  const dims = () => panel.evaluate((e) => ({ sh: e.scrollHeight, ch: e.clientHeight }));
  const pd = await dims();
  m.panel = pd;
  expect(pd.sh).toBeGreaterThan(pd.ch);
  expect((await box(panel.getByText('Check this page before it goes to Acme'))).y).toBeLessThan((await box(frame)).y);
  await panel.evaluate((e) => { e.scrollTop = e.scrollHeight; });
  await expect.poll(async () => (await scrollTop(panel)) > 0).toBe(true);
  const pb = await box(panel);
  expect(Math.abs((await box(bar)).y - pb.y)).toBeLessThanOrEqual(1);

  // a2) Shift+Tab back up the run: no control the browser scrolls to lands under the bar.
  const last = panel.getByRole('button', { name: 'Draft again' }).or(panel.getByRole('button', { name: 'Take control to change something' }));
  await last.first().focus();
  const clear: string[] = [];
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Shift+Tab');
    const hit = await page.evaluate(() => {
      const a = document.activeElement as HTMLElement;
      const b = document.querySelector('[data-actions]')!.getBoundingClientRect();
      return { in: !!a.closest('[data-actions]') || !a.closest('[aria-label="Apply for me"]'), tag: a.tagName, name: a.getAttribute('aria-label') ?? a.textContent?.slice(0, 30) ?? '', top: a.getBoundingClientRect().top, barBottom: b.bottom };
    });
    if (hit.tag === 'TEXTAREA' || hit.in) continue;
    clear.push(`${hit.name}:${Math.round(hit.top)}/${Math.round(hit.barBottom)}`);
    expect(hit.top, `${hit.name} is under the action bar`).toBeGreaterThanOrEqual(hit.barBottom - 1);
  }
  m.focus = clear;

  // b) with control, a wheel over the live view goes to the page only; a wheel over the cards scrolls the panel.
  await panel.evaluate((e) => { e.scrollTop = 0; });
  await press(panel.getByRole('button', { name: 'Take control to change something' }));
  await expect(panel.getByRole('button', { name: 'Hand back to the agent' })).toBeVisible(WAIT);
  await frame.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const start = await scrollTop(panel);
  // A scroll event is sent on the frame after its scroll: the one above is let go before the listener below is put on.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect(panel.locator('[data-pill="you"]')).toHaveText('You have control', WAIT);
  await panel.evaluate((e) => {
    const w = window as unknown as { __ev: string[] };
    w.__ev = [];
    document.addEventListener('wheel', (ev) => w.__ev.push(`wheel:${ev.defaultPrevented}`));
    e.addEventListener('scroll', () => w.__ev.push('scroll'));
  });
  const log = () => page.evaluate(() => (window as unknown as { __ev: string[] }).__ev);
  const live = await box(frame);
  await page.mouse.move(live.x + live.width / 2, live.y + live.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(log).toEqual(['wheel:true']);
  const below = { x: pb.x + 20, y: live.y + live.height / 2 }; // the panel beside the live view
  await page.mouse.move(below.x, below.y);
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => (await log()).filter((x) => x === 'wheel:false').length).toBe(1);
  await expect.poll(() => scrollTop(panel)).toBeGreaterThan(start);
  const events = await log();
  m.b = { events, beside: below.x, scrollTop: await scrollTop(panel) };
  expect(events[0]).toBe('wheel:true');
  expect(events.indexOf('scroll')).toBeGreaterThan(events.indexOf('wheel:false')); // nothing scrolled before the cards wheel
  await frame.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  // Typing into the live view must not move the panel (the keystroke reaches the page; gate on that request).
  const before = await scrollTop(panel);
  await page.mouse.click(live.x + live.width / 2, live.y + live.height / 2);
  const typed = page.waitForRequest((q) => q.url().includes('/input') && (q.postData() ?? '').includes('"text":"q"'));
  await page.keyboard.type('q');
  await typed;
  m.typing = { before, after: await scrollTop(panel) };
  expect(await scrollTop(panel)).toBe(before);
  await panel.evaluate((e) => { e.scrollTop = 0; });
  await press(panel.getByRole('button', { name: 'Hand back to the agent' }));
  await expect(panel.getByText('Check this page before it goes to Acme')).toBeVisible(WAIT);

  // c) expanded at 1280x600: the agent column scrolls alone; the live view and the section stay put.
  await page.getByRole('button', { name: 'Expand', exact: true }).click();
  const section = page.getByRole('region', { name: 'Run screen' });
  const aside = page.getByRole('complementary', { name: 'What the agent is doing' });
  const exFrame = section.getByAltText('Live view of the application page').locator('xpath=../..');
  await expect(aside).toBeVisible();
  // The live column scrolls too, and its bottom edge is reachable (the frame is never squeezed).
  const col = await exFrame.evaluate((e) => {
    let c = e.parentElement!;
    while (getComputedStyle(c).overflowY !== 'auto') c = c.parentElement!;
    c.scrollTop = c.scrollHeight;
    const img = e.querySelector('img')!.parentElement!.getBoundingClientRect().bottom;
    const cb = c.getBoundingClientRect().bottom;
    return { sh: c.scrollHeight, ch: c.clientHeight, imgBottom: img, frameBottom: e.getBoundingClientRect().bottom, columnBottom: cb, st: c.scrollTop };
  });
  m.col = col;
  expect(col.sh).toBeGreaterThan(col.ch);
  expect(col.frameBottom).toBeGreaterThanOrEqual(col.imgBottom - 1); // not clipped
  expect(col.frameBottom).toBeLessThanOrEqual(col.columnBottom + 1); // reachable
  const ad = await aside.evaluate((e) => ({ sh: e.scrollHeight, ch: e.clientHeight }));
  expect(ad.sh).toBeGreaterThan(ad.ch);
  const top0 = (await box(exFrame)).y;
  await aside.evaluate((e) => { e.scrollTop = e.scrollHeight; });
  await expect.poll(async () => (await scrollTop(aside)) > 0).toBe(true);
  m.c = { aside: ad, frameTop0: top0, frameTop1: (await box(exFrame)).y, asideScrollTop: await scrollTop(aside), sectionScrollTop: await scrollTop(section) };
  expect((await box(exFrame)).y).toBe(top0);
  expect(await scrollTop(section)).toBe(0);
  await page.setViewportSize({ width: 900, height: 400 }); // exactly 900: still two columns, each scrolling
  const cols = await section.evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length);
  m.at900 = { cols, asideOverflow: await aside.evaluate((e) => getComputedStyle(e).overflowY) };
  expect(cols).toBe(2);
  // The column is the nearest ancestor that scrolls, however many boxes the live view puts between.
  const colY = await exFrame.evaluate((e) => { let c = e.parentElement!; while (c.parentElement && getComputedStyle(c).overflowY !== 'auto') c = c.parentElement; return { oy: getComputedStyle(c).overflowY, over: c.scrollHeight > c.clientHeight }; });
  expect(colY).toEqual({ oy: 'auto', over: true });
  expect(m.at900).toMatchObject({ asideOverflow: 'auto' });
  await page.setViewportSize({ width: 1280, height: 600 });
  await section.getByRole('button', { name: 'Show the list' }).click();

  // d) phone widths: no sideways overflow, and the live view scrolls with the panel.
  m.d = {};
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(panel.getByText('Check this page before it goes to Acme')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Back to Applying' })).toBeVisible(); // the phone's layout is drawn
    // Buttons grow to the phone's 44 px by a transition: wait for it, or what is measured next moves under the measurement.
    await page.evaluate(() => Promise.all(document.getAnimations().filter((x) => x instanceof CSSTransition).map((x) => x.finished.catch(() => undefined))));
    await panel.evaluate((e) => { e.scrollTop = 0; });
    const y0 = (await box(frame)).y;
    const d = await panel.evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth, sh: e.scrollHeight, ch: e.clientHeight }));
    expect(d.sw).toBeLessThanOrEqual(d.cw);
    expect(d.sh).toBeGreaterThan(d.ch);
    expect(await frame.evaluate((e) => getComputedStyle(e.parentElement!).position)).toBe('static');
    await panel.evaluate((e) => { e.scrollTop = e.scrollHeight; });
    const moved = await scrollTop(panel);
    expect(moved).toBeGreaterThan(0);
    await expect.poll(async () => y0 - (await box(frame)).y).toBeCloseTo(moved, 0); // it goes with the rest, not pinned
    (m.d as Record<number, unknown>)[width] = { ...d, frameTop0: y0, frameTop1: (await box(frame)).y };
  }
  console.log(`B29 ${JSON.stringify(m)}`);
  // Free the single run slot for the next test.
  await press(panel.getByRole('button', { name: 'Stop', exact: true }));
  await expect.poll(async () => ((await (await request.get('/api/apply')).json()) as { now: { state: string } | null }).now?.state ?? 'none', WAIT).toMatch(/stopped|none/);
  const stopped = ((await (await request.get('/api/apply')).json()) as { now: { id: number } | null }).now;
  if (stopped) expect((await request.delete(`/api/apply/runs/${stopped.id}?action=close`, { headers: H })).ok()).toBe(true);
  await expect.poll(async () => ((await (await request.get('/api/apply')).json()) as { now: unknown }).now, WAIT).toBeNull();
});

test('keyboard focus on the Draft answer box lands below the action bar, and a swapped card keeps the place', async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 600 });
  const id = await addJob(request, '/e/post');
  await page.goto('/');
  await startFromInbox(page, id);
  const panel = panelOf(page);
  await panel.getByRole('textbox', { name: 'Your answer' }).fill('3', WAIT);
  await press(panel.getByRole('button', { name: 'Use this answer' }));
  await send(panel, 'Send this page');
  const draft = panel.getByRole('textbox', { name: 'Draft answer' });
  await expect(draft).toBeVisible(WAIT);
  const use = panel.getByRole('button', { name: 'Use this answer' });
  // Start with the box behind the bar, at the panel's top edge: Chrome counts that as in view and would leave it there.
  await draft.evaluate((e) => { const a = e.closest('aside')!; a.scrollTop += e.getBoundingClientRect().top - a.getBoundingClientRect().top; });
  const bar = (await panel.locator('[data-actions]').boundingBox())!;
  expect((await draft.boundingBox())!.y).toBeLessThan(bar.y + bar.height - 1);
  await use.evaluate((e: HTMLElement) => e.focus({ preventScroll: true }));
  await page.keyboard.press('Shift+Tab');
  await expect(draft).toBeFocused();
  expect((await draft.boundingBox())!.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
  // Focusing a box that is already in view must not move the panel (phone width).
  await page.setViewportSize({ width: 390, height: 800 });
  await draft.scrollIntoViewIfNeeded();
  const st = await panel.evaluate((e) => e.scrollTop);
  await use.evaluate((e: HTMLElement) => e.focus({ preventScroll: true }));
  await page.keyboard.press('Shift+Tab');
  await expect(draft).toBeFocused();
  expect(await panel.evaluate((e) => e.scrollTop)).toBe(st);

  // The draft card replaced by the review card: the panel keeps its place (no scroll anchoring below the pinned view).
  await page.setViewportSize({ width: 1280, height: 600 });
  await draft.fill('Yes');
  await panel.evaluate((e) => { e.scrollTop = 150; });
  expect(await panel.evaluate((e) => e.scrollTop)).toBe(150);
  await expect(use).toHaveAttribute('data-armed', ''); // a dispatched click does not wait
  await page.waitForTimeout(550);
  await use.dispatchEvent('click'); // a real click would scroll the button into view first
  await expect(panel.getByRole('button', { name: 'Submit application…' })).toBeVisible(WAIT);
  const after = await panel.evaluate((e) => e.scrollTop);
  console.log(`B29 swap ${JSON.stringify({ before: 150, after })}`);
  expect(Math.abs(after - 150), 'the panel kept its place when the card was swapped').toBeLessThanOrEqual(5);
});

// What a person's finger or key can do to the send, on the real run: nothing is sent but by a press on the dialog's own button.
test('nothing is sent by a press meant for something else: a double click where a button stood, Enter or Space again, a letter, Escape', async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  // The test before leaves its run at the review, in the one slot.
  const held = ((await (await request.get('/api/apply')).json()) as { now: { id: number } | null }).now;
  if (held) expect((await request.delete(`/api/apply/runs/${held.id}?action=stop`, { headers: H })).ok()).toBe(true);
  await expect.poll(async () => ((await (await request.get('/api/apply')).json()) as { now: { state: string } | null }).now?.state ?? 'none', WAIT).toMatch(/stopped|none/);
  const left = ((await (await request.get('/api/apply')).json()) as { now: { id: number } | null }).now;
  if (left) expect((await request.delete(`/api/apply/runs/${left.id}?action=close`, { headers: H })).ok()).toBe(true);
  const id = await addJob(request, '/f/post');
  await page.goto('/');
  await startFromInbox(page, id);
  const panel = panelOf(page);
  await panel.getByRole('textbox', { name: 'Your answer' }).fill('3', WAIT);
  await ready(panel.getByRole('button', { name: 'Use this answer' })); // a raw mouse press does not wait
  const use = (await panel.getByRole('button', { name: 'Use this answer' }).boundingBox())!;
  const at = { x: use.x + use.width / 2, y: use.y + use.height / 2 };
  await page.mouse.click(at.x, at.y);
  const trigger = panel.getByRole('button', { name: 'Send this page…' });
  const dialog = page.getByRole('dialog');
  // Seen within a frame, not by waitFor's slower retries: the times below count from when the button came.
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Send this page…'), undefined, WAIT);
  // A new button, "Send this page…", comes into the bar. Pressed where it appears at once, and again 150, 500 and 1200 ms later:
  // it asks nothing until it has stood 800 ms, so only the last press opens the question, and none sends.
  const appeared = Date.now();
  const n = (await trigger.boundingBox())!;
  let judged = 0;
  for (const wait of [0, 150, 500, 1200]) {
    await page.waitForTimeout(wait);
    if (await dialog.count()) break; // a late press opened it: the next would land on its overlay and close it
    await page.mouse.click(n.x + n.width / 2, n.y + n.height / 2);
    // A busy machine can push the third press past the 800 ms, where opening is right: it is judged only if it came in time.
    if (wait < 1200 && Date.now() - appeared < 750) { expect(await dialog.count()).toBe(0); judged++; }
    expect(sent('/f/step2')).toEqual([]);
  }
  expect(judged, 'no press came soon enough to test the guard').toBeGreaterThan(0);
  await expect(dialog).toBeVisible(); // the presses were on the button
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // Enter and Space, twice or more: the first asks, the rest answer nothing.
  for (const key of ['Enter', 'Space']) {
    await trigger.focus();
    await page.keyboard.press(key);
    for (const wait of [150, 500, 1200]) { await page.waitForTimeout(wait); await page.keyboard.press(key); }
    await expect(dialog.getByRole('heading', { name: /^Send this page to Acme\?$/ })).toBeFocused();
    expect(sent('/f/step2')).toEqual([]);
    // One Escape, one thing: the question goes, the run stays, focus is back on the button.
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(trigger).toBeFocused();
  }
  // No letter sends or decides.
  await panel.locator('[data-run-title]').evaluate((e: HTMLElement) => e.focus());
  for (const k of 'pasoynzjk') await page.keyboard.press(k);
  await expect(dialog).toHaveCount(0);
  expect(sent('/f/step2')).toEqual([]);

  // The dialog's button, double clicked: one page sent. It does not stand where the button that opened it does.
  await ready(trigger);
  const t = (await trigger.boundingBox())!;
  await trigger.click();
  const yes = dialog.getByRole('button', { name: 'Send this page', exact: true });
  await ready(yes);
  const b = (await yes.boundingBox())!;
  expect(b.x < t.x + t.width && t.x < b.x + b.width && b.y < t.y + t.height && t.y < b.y + b.height, 'the dialog button is not over the card button').toBe(false);
  await yes.dblclick();
  await expect(panel.getByRole('button', { name: 'Submit application…' })).toBeVisible(WAIT);
  expect(sent('/f/step2')).toHaveLength(1);
  expect(sent('/f/done')).toEqual([]);

  // The last page, on a phone by touch.
  const runId = new URL(page.url()).searchParams.get('run')!;
  const phone = await page.context().browser()!.newContext({ baseURL: new URL(page.url()).origin, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const m = await phone.newPage();
  await m.goto(`/?tab=applying&run=${runId}`);
  const small = m.getByRole('complementary', { name: 'Apply for me', exact: true });
  const submit = small.getByRole('button', { name: 'Submit application…' });
  await m.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Submit application…' && b.checkVisibility()), undefined, WAIT);
  const drawn = Date.now();
  const s = (await submit.boundingBox())!;
  const spot = [s.x + s.width / 2, s.y + s.height / 2] as const;
  expect(s.y + s.height).toBeGreaterThan(844 - 80); // the dock, under the thumb
  const ask = m.getByRole('dialog');
  judged = 0;
  for (const wait of [0, 150, 500, 1200]) {
    await m.waitForTimeout(wait);
    if (await ask.count()) break; // as above: a late tap opened it, and the next would land on it as it stands and close it
    await m.touchscreen.tap(...spot);
    if (wait < 1200 && Date.now() - drawn < 750) { expect(await ask.count()).toBe(0); judged++; }
    expect(sent('/f/done')).toEqual([]);
  }
  expect(judged, 'no tap came soon enough to test the guard').toBeGreaterThan(0);
  await expect(ask).toBeVisible(); // the taps were on the button
  await ready(ask.getByRole('button', { name: 'Keep checking' }));
  await ask.getByRole('button', { name: 'Keep checking' }).tap();
  await expect(ask).toHaveCount(0);
  await ready(submit);
  await submit.tap();
  const go = ask.getByRole('button', { name: 'Submit application', exact: true });
  await ready(go);
  const g = (await go.boundingBox())!;
  await m.touchscreen.tap(g.x + g.width / 2, g.y + g.height / 2);
  await m.touchscreen.tap(g.x + g.width / 2, g.y + g.height / 2);
  await expect(small.getByText(/^Submitted at /)).toBeVisible(WAIT);
  expect(sent('/f/done')).toHaveLength(1);
  await phone.close();
});

// Another tab sent the page this one still shows: its OK must not send the next page, which nobody checked here.
test('an OK given in one tab after another sent that page is refused, and the next page is not sent', async ({ page, request, context }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const held = ((await (await request.get('/api/apply')).json()) as { now: { id: number; state: string } | null }).now;
  if (held) await request.delete(`/api/apply/runs/${held.id}?action=${held.state === 'stopped' ? 'close' : 'stop'}`, { headers: H });
  await expect.poll(async () => ((await (await request.get('/api/apply')).json()) as { now: { state: string } | null }).now?.state ?? 'none', WAIT).toMatch(/stopped|none/);
  const left = ((await (await request.get('/api/apply')).json()) as { now: { id: number } | null }).now;
  if (left) await request.delete(`/api/apply/runs/${left.id}?action=close`, { headers: H });
  await request.put('/api/profile', { headers: H, data: { applyStop: 'always', applyReviewAt: 'page' } });
  const id = await addJob(request, '/g/post');
  await page.goto('/');
  await startFromInbox(page, id);
  const panel = panelOf(page);
  await ready(panel.getByRole('button', { name: 'Send this page…' }));
  await panel.getByRole('button', { name: 'Send this page…' }).click();
  const yes = page.getByRole('dialog').getByRole('button', { name: 'Send this page', exact: true });
  await ready(yes);

  const other = await context.newPage();
  await other.goto(page.url());
  // This tab hears no more of the run, as a tab that was asleep would not have yet.
  await page.route('**/api/apply/runs/*', (route) => (route.request().method() === 'GET' ? route.abort() : route.continue()));
  await send(panelOf(other), 'Send this page');
  await expect(panelOf(other).getByRole('button', { name: 'Submit application…' })).toBeVisible(WAIT);
  expect(sent('/g/step2')).toHaveLength(1);

  const answer = page.waitForResponse((r) => r.url().endsWith('/submit'));
  await yes.click();
  expect((await answer).status()).toBe(409);
  await expect(page.locator('[data-message-bar]')).toContainText('The page changed. Check it again.');
  expect(sent('/g/done')).toEqual([]);
  await other.close();
});

test('Hand back is never where control was taken, and on a phone Expand puts "Show the list" under the finger', async ({ page, request }) => {
  test.setTimeout(180_000);
  const free = async () => {
    for (let i = 0; i < 4; i++) {
      const { now } = (await (await request.get('/api/apply')).json()) as { now: { id: number; state: string } | null };
      if (!now) return;
      await request.delete(`/api/apply/runs/${now.id}?action=${now.state === 'stopped' ? 'close' : 'stop'}`, { headers: H });
      await page.waitForTimeout(1000);
    }
  };
  await free();
  await page.goto('/');
  await startFromInbox(page, await addJob(request, '/h/post'));
  await panelOf(page).getByRole('textbox', { name: 'Your answer' }).waitFor(WAIT);
  const url = page.url();
  for (const [width, height] of [[1440, 900], [390, 844], [320, 568], [844, 390]]) {
    await page.setViewportSize({ width, height });
    await page.goto(url);
    const panel = panelOf(page);
    const take = panel.getByRole('button', { name: 'Take control', exact: true });
    await ready(take);
    const was = (await take.boundingBox())!;
    await take.click();
    const back = panel.getByRole('button', { name: 'Hand back to the agent' });
    await expect(back).toBeInViewport({ ratio: 1 });
    // Refused while it is new: an outline on the button says so, with reduced motion too.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await back.click();
    expect(await back.evaluate((e) => e.getAnimations().filter((x) => !(x instanceof CSSTransition)).length), `${width}x${height}`).toBe(1);
    await page.emulateMedia({ reducedMotion: null });
    const is = (await back.boundingBox())!;
    expect(is.x < was.x + was.width && was.x < is.x + is.width && is.y < was.y + was.height && was.y < is.y + is.height, `${width}x${height}`).toBe(false);
    await press(back);
    await expect(back).toHaveCount(0);
    if (width < 840) {
      const expand = panel.getByRole('button', { name: 'Expand', exact: true });
      await expand.scrollIntoViewIfNeeded();
      const at = (await expand.boundingBox())!;
      await expand.click();
      await page.getByRole('region', { name: 'Run screen' }).waitFor();
      expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label'), [at.x + at.width / 2, at.y + at.height / 2]), `${width}x${height}`).toBe('Show the list');
    }
  }
  await free();
});

test('A stopped run\'s "Take control" pressed again 1.5 s later gives nothing back: Hand back has its own place', async ({ page, request }) => {
  test.setTimeout(180_000);
  const now = async () => ((await (await request.get('/api/apply')).json()) as { now: { id: number; state: string; control: string } | null }).now;
  const free = async () => {
    for (let i = 0; i < 4; i++) {
      const n = await now();
      if (!n) return;
      await request.delete(`/api/apply/runs/${n.id}?action=${n.state === 'stopped' ? 'close' : 'stop'}`, { headers: H });
      await page.waitForTimeout(1000);
    }
  };
  await free();
  // Reviewed at the end: the card's one button is then "Submit application…", the longer label.
  await request.put('/api/profile', { headers: H, data: { applyReviewAt: 'end' } });
  await page.goto('/');
  await startFromInbox(page, await addJob(request, '/i/post'));
  await expect.poll(async () => (await now())?.state, WAIT).toBe('review');
  const url = page.url();
  const id = (await now())!.id;
  // A phone's bar is measured once its buttons are up, in the app's own font: 61 px is one row, 113 px two.
  const barHeight = () => page.locator('[data-actions]').evaluate(async (e) => { await document.fonts.ready; return e.getBoundingClientRect().height; });
  // A lone button stays beside Stop's and Hand back's places.
  await page.setViewportSize({ width: 340, height: 800 });
  await page.goto(url);
  await ready(panelOf(page).getByRole('button', { name: 'Submit application…', exact: true }));
  expect.soft(await barHeight(), 'review at 340px').toBeLessThanOrEqual(62);
  await request.put('/api/profile', { headers: H, data: { applyReviewAt: 'page' } });
  expect((await request.delete(`/api/apply/runs/${id}?action=stop`, { headers: H })).ok()).toBe(true);
  const gives: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith(`/runs/${id}/control`)) gives.push(r.postData() ?? ''); });
  for (const [width, height] of [[1440, 900], [390, 844], [320, 640]]) {
    await page.setViewportSize({ width, height });
    await page.goto(url);
    const finish = panelOf(page).getByRole('button', { name: 'Take control' });
    await ready(finish);
    const at = (await finish.boundingBox())!;
    gives.length = 0;
    await finish.click();
    await page.waitForTimeout(1500);
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await page.waitForTimeout(500);
    expect(gives, `${width}x${height}`).toEqual(['{"take":true}']);
    // Back to stopped, as before the press.
    expect((await request.post(`/api/apply/runs/${id}/control`, { headers: H, data: { take: false } })).ok()).toBe(true);
    await expect.poll(async () => (await now())?.control).toBe('agent');
    if ((await now())?.state !== 'stopped') await request.delete(`/api/apply/runs/${id}?action=stop`, { headers: H });
    await expect.poll(async () => (await now())?.state).toBe('stopped');
  }
  // On a phone the card's two buttons stand on one row, whatever Stop's and Hand back's empty places leave beside them.
  for (const width of [320, 340, 360, 375, 390, 414]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(url);
    const both = ['Take control', 'Start over'].map((name) => panelOf(page).getByRole('button', { name, exact: true }));
    for (const b of both) await ready(b);
    await page.evaluate(() => Promise.all(document.getAnimations().filter((x) => x instanceof CSSTransition).map((x) => x.finished.catch(() => undefined))));
    await expect.poll(async () => { const [a, b] = await Promise.all(both.map(async (x) => (await x.boundingBox())!.y)); return b - a; }, { message: `${width}px` }).toBe(0);
  }
  // The last minute's two buttons do not fit on one row at 320 px: the long one wraps its label, the bar gets no third row.
  await page.route(`**/api/apply/runs/${id}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), closeAt: new Date(Date.now() + 30_000).toISOString() } });
  });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(url);
  const last = ['Close now', 'Keep it open and finish myself'].map((name) => panelOf(page).getByRole('button', { name, exact: true }));
  for (const b of last) await ready(b);
  expect.soft(await barHeight(), 'closing at 320px').toBeLessThanOrEqual(114);
  // The two share the whole row, the long one with what the short one leaves.
  expect.soft((await last[0].boundingBox())!.x, 'closing at 320px').toBeLessThanOrEqual(17);
  await page.unroute(`**/api/apply/runs/${id}`);
  // A lone button stays on Stop's row and wraps its label there: the waiting card's at the narrowest width, and in large text too.
  const as = async (patch: object, width: number, zoom = 100) => {
    await page.route(`**/api/apply/runs/${id}`, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), control: 'agent', ...patch } });
    });
    await page.setViewportSize({ width, height: 800 });
    await page.goto(url);
    if (zoom !== 100) await page.addStyleTag({ content: `html { font-size: ${zoom}% !important; }` });
    await ready(panelOf(page).getByRole('button', { name: 'Take control', exact: true }));
    const height = await barHeight();
    await page.unroute(`**/api/apply/runs/${id}`);
    return height;
  };
  const waiting = { state: 'waiting', questions: [], turn: null, review: null };
  expect.soft(await as(waiting, 320), 'waiting at 320px').toBeLessThanOrEqual(62);
  expect.soft(await as(waiting, 600, 200), 'waiting at 600px, 200% text').toBeLessThanOrEqual(122);
  // A wide window's bar keeps the card's buttons their width: in large text "Take control" takes two lines, not three.
  expect.soft(await as({ state: 'closed', reason: 'timed-out', jobBack: true }, 1280, 200), 'timed out at 1280px, 200% text').toBeLessThanOrEqual(195);
  // Beside the list the panel's tools keep the first row in a narrow window: it is the card's buttons that wrap.
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(url);
  const [take, close] = ['Take control', 'Close'].map((name) => panelOf(page).getByRole('button', { name, exact: true }));
  await ready(take);
  await expect.poll(async () => (await close.boundingBox())!.y - (await take.boundingBox())!.y).toBe(0);
  await free();
});

test('Take control reopens a closed run', async ({ page, request }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await request.put('/api/profile', { headers: H, data: { applyStop: 'always', applyReviewAt: 'page' } });
  const id = await addJob(request, '/r/post');
  await page.goto('/');
  await startFromInbox(page, id);
  const panel = panelOf(page);
  await expect(panel.getByRole('button', { name: 'Submit application…' })).toBeVisible(WAIT);
  const first = Number(new URL(page.url()).searchParams.get('run'));
  await press(panel.getByRole('button', { name: 'Stop', exact: true }));
  await press(panel.getByRole('button', { name: 'Close the form' }));
  const take = panel.getByRole('button', { name: 'Take control', exact: true });
  // The stopped card has a Take control too, greyed while the form closes; pressed as the closed card takes its place it is
  // refused (the card just changed), and nothing is sent. Wait for the closed card.
  await expect(panel.getByText('Take control opens it again, empty.')).toBeVisible(WAIT);
  // One press, though the browser may still be resetting after the close: the reopen waits for that.
  const answer = page.waitForResponse((r) => r.url().endsWith(`/api/apply/runs/${first}/reopen`));
  await press(take);
  expect((await answer).status()).toBe(201);

  // A new run is the one on screen, under your control, with the ring round its page.
  await expect.poll(() => Number(new URL(page.url()).searchParams.get('run'))).not.toBe(first);
  const second = Number(new URL(page.url()).searchParams.get('run'));
  await expect(panel.getByRole('region', { name: 'The form, live' }).locator('p', { hasText: 'You have control.' })).toBeVisible(WAIT);
  await expect(panel.getByAltText('Live view of the application page').locator('xpath=../..')).toHaveClass(/(^| )ring-2( |$)/, WAIT);
  expect(await (await request.get(`/api/apply/runs/${second}`)).json()).toMatchObject({ reopenOf: first, control: 'user', state: 'stopped' });
  expect(sent('/r/done')).toEqual([]);
  expect((await request.delete(`/api/apply/runs/${second}?action=close`, { headers: H })).ok()).toBe(true);
});
