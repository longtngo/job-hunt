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
  ...Object.fromEntries(['b', 'c'].flatMap((p) => [
    [`/${p}/post`, `<h1>Engineer</h1><a href=/${p}/form>Apply for this job</a>`],
    [`/${p}/form`, page1(p)],
    [`/${p}/step2`, page2(p)],
    [`/${p}/done`, p === 'b' ? '<p>Got it.</p>' : OK_PAGE],
  ])),
};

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
const startFromInbox = async (page: Page, id: number) => {
  await page.getByRole('tab', { name: /^Inbox/ }).click();
  await page.locator(`article[data-job-id="${id}"]`).getByRole('button', { name: 'Apply for me' }).click();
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
  await expect(detail.getByText('Application sent by the agent')).toBeVisible(WAIT);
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
