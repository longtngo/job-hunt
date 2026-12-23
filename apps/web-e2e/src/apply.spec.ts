import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { openSettings } from './support';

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

// A run opens as a side panel tab: a region inside the side panel's own aside.
const panelOf = (page: Page) => page.getByRole('region', { name: 'Apply for me', exact: true });
/** Picks each Settings, Apply for me choice and waits until the profile has it (the run reads the saved profile). */
const settings = async (page: Page, request: APIRequestContext, choices: [label: string, key: string, value: string][]) => {
  await openSettings(page);
  await page.getByRole('tab', { name: 'Apply for me' }).click();
  for (const [label, key, value] of choices) {
    // A click, not check(): the radio is controlled, so its checked state follows the save a render later.
    await page.getByRole('radio', { name: label }).click();
    await expect(page.getByRole('radio', { name: label })).toBeChecked();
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
// With the basics card still to fill (the first start) the sheet stays open for it; afterwards it is closed, since it hides the run panel.
const startFromInbox = async (page: Page, id: number, asksBasics = false) => {
  await page.getByRole('tab', { name: /^Inbox/ }).click();
  await page.locator(`article[data-job-id="${id}"]`).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Apply for me' }).click();
  if (!asksBasics) await page.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
};

test('Apply for me fills, reviews and submits a local form', async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = await addJob(request, '/post');
  await page.goto('/');

  // First start: the basics card, then the run panel.
  await startFromInbox(page, id, true);
  const basics = page.locator('[data-basics]');
  await expect(basics.getByText('Your application details are not set up yet.')).toBeVisible(WAIT);
  for (const [name, v] of [['Full name', 'Ada Lovelace'], ['Email', 'ada@example.com'], ['Phone', '+1 555 0100 200'], ['City', 'London']]) await basics.getByLabel(name).fill(v);
  await basics.getByRole('button', { name: 'Save and start' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click(); // the job's sheet hides the run panel behind it
  const panel = panelOf(page);
  await expect(panel.getByText('Applying: Acme')).toBeVisible(WAIT);

  // The Applying tab has it as Now.
  await page.getByRole('tab', { name: /^Applying/ }).click();
  await expect(page.getByRole('heading', { name: 'Now' })).toBeVisible();
  await expect(page.getByRole('tabpanel').getByRole('article').filter({ hasText: 'Acme' })).toHaveCount(1);

  // The essay is drafted into the form, never asked; the page waits for the OK, and nothing is sent until then.
  await expect(panel.getByText('Check this page before it goes to Acme')).toBeVisible(WAIT);
  await expect(panel.getByRole('textbox', { name: 'Draft answer' })).toHaveCount(0);
  await expectDrafted(panel);
  expect(sent('/done')).toEqual([]);
  await panel.getByRole('button', { name: 'Submit application' }).click();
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
  const detail = page.getByRole('dialog');
  await detail.getByRole('tab', { name: /^Progress/ }).click(WAIT);
  await expect(detail.getByText('Application sent by the app')).toBeVisible(WAIT);
  await expect(detail.getByText(ESSAY)).toBeVisible();
  await detail.getByRole('button', { name: 'Close' }).first().click();
  expect(posts.map((p) => p.path)).toEqual(['/done']);
});

test('review once before Submit: a question remembered, take control and hand back, confirm Yes', async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = await addJob(request, '/b/post');
  await page.goto('/');
  await settings(page, request, [['Check once, before Submit', 'applyReviewAt', 'end']]);

  await startFromInbox(page, id);
  const panel = panelOf(page);
  // Page 1 asks for the years; the answer is remembered (the box is ticked by default).
  await expect(panel.locator('b', { hasText: YEARS })).toBeVisible(WAIT);
  await expect(panel.getByRole('checkbox', { name: /Remember for next time/ })).toBeChecked();
  await panel.getByRole('textbox', { name: 'Your answer' }).fill('6');
  await panel.getByRole('button', { name: 'Use this answer' }).click();

  // Under "once, before Submit" page 1's Next goes without review; page 2's essay is drafted, then the one review, with page 1 as already sent.
  await expect(panel.getByText('Check this page before it goes to Acme')).toBeVisible(WAIT);
  await expectDrafted(panel);
  expect(sent('/b/step2')).toHaveLength(1);
  expect(sent('/b/step2')[0].body).toContain('yrs=6');
  await expect(panel.getByText(/^Already sent \(\d+ fields?\)$/)).toBeVisible();

  // Take control, then hand back: the agent reads the page again and comes back to the same review.
  await panel.getByRole('button', { name: 'Take control to change something' }).click();
  await expect(panel.locator('[data-pill="you"]')).toHaveText('You have control', WAIT);
  await panel.getByRole('button', { name: 'Hand back to the agent' }).click();
  await expect(panel.getByText('Check this page before it goes to Acme')).toBeVisible(WAIT);
  expect(sent('/b/done')).toEqual([]);

  // The site answers with no confirmation: the run asks, and Yes moves the job to Applied.
  await panel.getByRole('button', { name: 'Submit application' }).click();
  await expect(panel.getByText('Did it go through?')).toBeVisible(WAIT);
  expect(sent('/b/done')).toHaveLength(1);
  expect(sent('/b/done')[0].body).toContain(`why=${ESSAY}`);
  await panel.getByRole('button', { name: 'Yes, it was sent' }).click();
  await expect.poll(async () => ((await (await request.get(`/api/jobs/${id}`)).json()) as { status: string }).status, WAIT).toBe('applied');
});

test('review each page under Always stop: the remembered answer fills page 1, both pages are checked', async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = await addJob(request, '/c/post');
  await page.goto('/');
  await settings(page, request, [['Check each page', 'applyReviewAt', 'page'], ['Always stop and let me check', 'applyStop', 'always']]);

  await startFromInbox(page, id);
  const panel = panelOf(page);
  // Page 1: no question (the saved answer filled it), and its own review with Send this page.
  await expect(panel.getByText('Check this page before it goes to Acme')).toBeVisible(WAIT);
  await expect(panel.getByRole('button', { name: 'Send this page' })).toBeVisible();
  const row = panel.getByRole('row').filter({ hasText: YEARS });
  await expect(row).toContainText('6');
  await expect(row).toContainText('saved answer');
  expect(sent('/c/step2')).toEqual([]);
  await panel.getByRole('button', { name: 'Send this page' }).click();

  // Page 2: the essay is drafted, then its own review (nothing already sent under per-page review), then Submit.
  await expect(panel.getByRole('button', { name: 'Submit application' })).toBeVisible(WAIT);
  await expectDrafted(panel);
  expect(sent('/c/step2')[0].body).toContain('yrs=6');
  await expect(panel.getByText(/^Already sent/)).toHaveCount(0);
  expect(sent('/c/done')).toEqual([]);
  await panel.getByRole('button', { name: 'Submit application' }).click();
  await expect(panel.getByText(/^Submitted at /)).toBeVisible(WAIT);
  expect(sent('/c/done')).toHaveLength(1);
  expect(sent('/c/done')[0].body).toContain(`why=${ESSAY}`);

  // The Applying tab lists all three as finished and now in Applied; Saved answers keeps the years, used once (run B's own answer is asked, not saved).
  await panel.getByRole('button', { name: 'Close' }).first().click();
  await page.getByRole('tab', { name: /^Applying/ }).click();
  await expect(page.getByRole('tabpanel').getByText(/now in Applied/)).toHaveCount(3, WAIT);
  await openSettings(page);
  await page.getByRole('tab', { name: 'Profile' }).click();
  const saved = page.getByRole('listitem').filter({ hasText: YEARS });
  await expect(saved).toContainText('Used 1 time · last Acme', WAIT);
});

test('the run view and its agent column scroll on their own, the live view stays in sight', async ({ page, request }) => {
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

  // a) side panel at 1280x600: the panel overflows; at its bottom the live view still sits at its top, fully visible.
  const dims = () => panel.evaluate((e) => ({ sh: e.scrollHeight, ch: e.clientHeight }));
  const pd = await dims();
  m.panel = pd;
  expect(pd.sh).toBeGreaterThan(pd.ch);
  await panel.evaluate((e) => { e.scrollTop = e.scrollHeight; });
  await expect.poll(async () => (await scrollTop(panel)) > 0).toBe(true);
  const pb = await box(panel);
  const fb = await box(frame);
  m.a = { panelTop: pb.y, frameTop: fb.y, frameBottom: fb.y + fb.height, panelBottom: pb.y + pb.height, scrollTop: await scrollTop(panel) };
  expect(Math.abs(fb.y - pb.y)).toBeLessThanOrEqual(1);
  expect(fb.y + fb.height).toBeLessThanOrEqual(pb.y + pb.height);

  // a2) Shift+Tab from the last button: no control the browser scrolls to lands under the pinned live view (the cards' scroll-margin).
  const send = panel.getByRole('button', { name: 'Send this page' });
  await send.focus();
  const clear: string[] = [];
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Shift+Tab');
    const hit = await page.evaluate(() => {
      const a = document.activeElement as HTMLElement;
      const f = document.querySelector('textarea[aria-label="Application page: click and type here"]')!.closest('.overflow-hidden')!.getBoundingClientRect();
      const r = a.getBoundingClientRect();
      return { tag: a.tagName, name: a.getAttribute('aria-label') ?? a.textContent?.slice(0, 30) ?? '', top: r.top, bottom: r.bottom, frameTop: f.top, frameBottom: f.bottom };
    });
    if (hit.tag === 'TEXTAREA') continue;
    clear.push(`${hit.name}:${Math.round(hit.top)}/${Math.round(hit.frameBottom)}`);
    expect(hit.bottom <= hit.frameTop + 1 || hit.top >= hit.frameBottom - 1, `${hit.name} is under the pinned live view`).toBe(true);
  }
  m.focus = clear;

  // a3) short windows: the pinned view leaves the last button room below it (the pin is capped to ~40% of the window).
  m.pin = {};
  for (const h of [800, 450]) {
    await page.setViewportSize({ width: 1280, height: h });
    await panel.evaluate((e) => { e.scrollTop = e.scrollHeight; }); // down, so the button has to come up from below
    await send.evaluate((e) => e.scrollIntoView({ block: 'start' })); // honours the cards' scroll-margin
    const [p3, f3, b3] = [await box(panel), await box(frame), await box(send)];
    (m.pin as Record<number, unknown>)[h] = { pin: f3.height, left: p3.y + p3.height - (f3.y + f3.height), buttonTop: b3.y, frameBottom: f3.y + f3.height };
    expect(b3.y).toBeGreaterThanOrEqual(f3.y + f3.height - 1);
    expect(b3.y + b3.height).toBeLessThanOrEqual(p3.y + p3.height + 1);
  }
  await page.setViewportSize({ width: 1280, height: 600 });

  // b) with control, a wheel over the live view goes to the page only; a wheel over the cards scrolls the panel.
  await panel.evaluate((e) => { e.scrollTop = 0; });
  await panel.getByRole('button', { name: 'Take control to change something' }).click();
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
  const below = { x: live.x + live.width / 2, y: Math.min(live.y + live.height + 20, pb.y + pb.height - 5) }; // the cards under the live view
  await page.mouse.move(below.x, below.y);
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => (await log()).filter((x) => x === 'wheel:false').length).toBe(1);
  await expect.poll(() => scrollTop(panel)).toBeGreaterThan(0);
  const events = await log();
  m.b = { events, liveCentre: live.y + live.height / 2, belowY: below.y, scrollTop: await scrollTop(panel) };
  expect(events[0]).toBe('wheel:true');
  expect(events.indexOf('scroll')).toBeGreaterThan(events.indexOf('wheel:false')); // nothing scrolled before the cards wheel
  // Typing into the pinned live view must not move the panel (the keystroke reaches the page; gate on that request).
  const before = await scrollTop(panel);
  await page.mouse.click(live.x + live.width / 2, live.y + live.height / 2);
  const typed = page.waitForRequest((q) => q.url().includes('/input') && (q.postData() ?? '').includes('"text":"q"'));
  await page.keyboard.type('q');
  await typed;
  m.typing = { before, after: await scrollTop(panel) };
  expect(await scrollTop(panel)).toBe(before);
  await panel.evaluate((e) => { e.scrollTop = 0; });
  await panel.getByRole('button', { name: 'Hand back to the agent' }).click();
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
  const colY = await exFrame.evaluate((e) => { const c = e.parentElement!.parentElement!; return { oy: getComputedStyle(c).overflowY, over: c.scrollHeight > c.clientHeight }; });
  expect(colY).toEqual({ oy: 'auto', over: true });
  expect(m.at900).toMatchObject({ asideOverflow: 'auto' });
  await page.setViewportSize({ width: 1280, height: 600 });
  await section.getByRole('button', { name: '⤡ Back to side panel' }).click();

  // d) phone widths: no sideways overflow, and the live view scrolls away with the panel (no sticky).
  m.d = {};
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(panel.getByText('Check this page before it goes to Acme')).toBeVisible();
    await panel.evaluate((e) => { e.scrollTop = 0; });
    const y0 = (await box(frame)).y;
    const d = await panel.evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth, sh: e.scrollHeight, ch: e.clientHeight }));
    expect(d.sw).toBeLessThanOrEqual(d.cw);
    expect(d.sh).toBeGreaterThan(d.ch);
    expect(await frame.evaluate((e) => getComputedStyle(e.parentElement!).position)).toBe('static');
    await panel.evaluate((e) => { e.scrollTop = e.scrollHeight; });
    await expect.poll(async () => (await box(frame)).y).toBeLessThan((await box(panel)).y); // scrolled out of view, not pinned
    (m.d as Record<number, unknown>)[width] = { ...d, frameTop0: y0, frameTop1: (await box(frame)).y };
  }
  console.log(`B29 ${JSON.stringify(m)}`);
  // Free the single run slot for the next test.
  await panel.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect.poll(async () => ((await (await request.get('/api/apply')).json()) as { now: { state: string } | null }).now?.state ?? 'none', WAIT).toMatch(/stopped|none/);
  const stopped = ((await (await request.get('/api/apply')).json()) as { now: { id: number } | null }).now;
  if (stopped) expect((await request.delete(`/api/apply/runs/${stopped.id}?action=close`, { headers: H })).ok()).toBe(true);
  await expect.poll(async () => ((await (await request.get('/api/apply')).json()) as { now: unknown }).now, WAIT).toBeNull();
});

test('keyboard focus on the Draft answer box lands below the pinned live view', async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 600 });
  const id = await addJob(request, '/e/post');
  await page.goto('/');
  await startFromInbox(page, id);
  const panel = panelOf(page);
  await panel.getByRole('textbox', { name: 'Your answer' }).fill('3', WAIT);
  await panel.getByRole('button', { name: 'Use this answer' }).click();
  await panel.getByRole('button', { name: 'Send this page' }).click(WAIT);
  const draft = panel.getByRole('textbox', { name: 'Draft answer' });
  await expect(draft).toBeVisible(WAIT);
  const frame = panel.getByAltText('Live view of the application page').locator('xpath=../..');
  const use = panel.getByRole('button', { name: 'Use this answer' });
  await panel.evaluate((e) => { e.scrollTop = e.scrollHeight; });
  await use.focus(); // lands just under the pin (scroll-margin); the box above it is then behind the pin
  await page.keyboard.press('Shift+Tab');
  await expect(draft).toBeFocused();
  const f = (await frame.boundingBox())!;
  const d = (await draft.boundingBox())!;
  console.log(`B29 draft ${JSON.stringify({ draftTop: d.y, pinBottom: f.y + f.height })}`);
  expect(d.y).toBeGreaterThanOrEqual(f.y + f.height - 1); // Chrome ignores scroll-margin on a textarea; the panel's focus handler scrolls it in
  // Phone width: nothing is pinned, no margin; focusing a textarea that is already in view must not move the panel.
  await page.setViewportSize({ width: 390, height: 800 });
  await draft.scrollIntoViewIfNeeded();
  const st = await panel.evaluate((e) => e.scrollTop);
  await use.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(draft).toBeFocused();
  expect(await panel.evaluate((e) => e.scrollTop)).toBe(st);

  // The draft card replaced by the review card: the panel keeps its place (no scroll anchoring below the pinned view).
  await page.setViewportSize({ width: 1280, height: 600 });
  await draft.fill('Yes');
  await panel.evaluate((e) => { e.scrollTop = 150; });
  expect(await panel.evaluate((e) => e.scrollTop)).toBe(150);
  await use.dispatchEvent('click'); // a real click would scroll the button into view first
  await expect(panel.getByRole('button', { name: 'Submit application' })).toBeVisible(WAIT);
  const after = await panel.evaluate((e) => e.scrollTop);
  console.log(`B29 swap ${JSON.stringify({ before: 150, after })}`);
  expect(Math.abs(after - 150), 'the panel kept its place when the card was swapped').toBeLessThanOrEqual(5);
});
