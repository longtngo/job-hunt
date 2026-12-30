import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { noOverflow, jobBox, settingsPage, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Settings, Labs: "Apply for me (Beta)" is off on a fresh server. One API and one profile row: this file is in the shared-profile
// project (one worker, after the parallel files) so its on/off flips never reach a spec that needs the switch on.
test.describe.configure({ mode: 'serial' });
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 60_000 };
const OFF = 'Apply for me is off. Turn it on in Settings, Labs.';
const BASICS = { fullName: 'Ada Lovelace', email: 'ada@example.com', phone: '+1 555 0100 200', city: 'London', basicsConfirmed: true };

let server: Server;
let origin = '';
const added: number[] = [];

const enabled = (request: APIRequestContext, on: boolean, stopRuns?: number[]) =>
  request.post('/api/apply/enabled', { headers: H, data: { enabled: on, ...(stopRuns && { stopRuns }) } });
const summary = async (request: APIRequestContext) =>
  (await (await request.get('/api/apply')).json()) as { enabled: boolean; now: { id: number } | null; queue: { id: number }[] };
/** Turns the switch off, stopping whatever run is open (an open run makes the API answer 409); the turn-off must succeed. */
const turnOff = async (request: APIRequestContext) => {
  const s = await summary(request);
  const res = await enabled(request, false, [...(s.now ? [s.now.id] : []), ...s.queue.map((r) => r.id)]);
  expect(res.ok()).toBe(true);
};
const labs = async (page: Page) => {
  await page.goto('/?tab=settings&section=labs');
  await expect(page.getByRole('heading', { name: 'Labs' })).toBeVisible(WAIT);
};
const sw = (page: Page) => page.getByRole('switch', { name: /Apply for me/ });

test.beforeAll(async ({ request }) => {
  server = createServer((_q, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Acme careers</title><h1>Engineer</h1>'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const url = `${origin}/post`;
  expect((await request.post('/api/jobs', { headers: H, data: { urls: [url] } })).ok()).toBe(true);
  const find = async () => ((await (await request.get('/api/jobs')).json()) as { jobs: { id: number; url: string; status: string }[] }).jobs.find((j) => j.url === url);
  await expect.poll(async () => (await find())?.status, WAIT).toBe('ingested');
  added.push((await find())!.id);
});

test.afterAll(async ({ request }) => {
  // Back to a fresh server's state: nothing queued, switch off, not paused, no basics.
  await turnOff(request);
  await request.post('/api/apply/pause', { headers: H, data: { paused: false } });
  await request.put('/api/profile', { headers: H, data: { apply: {} } });
  for (const id of added) await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
});

test('a fresh server has Apply for me off: it is hidden and the API refuses to start a run', async ({ page, request }) => {
  await turnOff(request); // the starting state this test is about, whichever spec ran before
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await expect(page.getByRole('tab', { name: /^Inbox/ })).toBeVisible(WAIT);
  await expect(page.locator(`article[data-job-id="${added[0]}"]`)).toBeVisible(WAIT);
  await expect(page.getByRole('tab', { name: /^Applying/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Apply for me' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Select' })).toHaveCount(0);

  const r = await request.post('/api/apply', { headers: H, data: { ids: added } });
  expect(r.status()).toBe(409);
  expect(((await r.json()) as { message: string }).message).toBe(OFF);

  await labs(page);
  await expect(sw(page)).not.toBeChecked();
  await expect(page.locator('label').filter({ has: sw(page) })).toHaveText('Off');
  // Application answers keeps the saved answers, without anything of Apply for me.
  await settingsPage(page, 'Application answers').click();
  await expect(page.getByRole('heading', { name: 'Saved answers' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Apply for me' })).toHaveCount(0);
});

test('turning it on in Labs shows the Applying tab, Select on the Inbox and Apply for me on a job', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await labs(page);
  await sw(page).click();
  await expect(sw(page)).toBeChecked(WAIT);
  await expect(page.locator('label').filter({ has: sw(page) })).toHaveText('On');
  await settingsPage(page, 'Application answers').click();
  await expect(page.getByRole('heading', { name: 'Apply for me' })).toBeVisible();
  await expect(page.getByRole('tab', { name: /^Applying/ })).toBeVisible();
  await page.getByRole('tab', { name: /^Inbox/ }).click();
  await expect(page.getByRole('button', { name: 'Select' })).toBeVisible(WAIT);
  await page.locator(`article[data-job-id="${added[0]}"]`).click();
  await expect(jobBox(page).getByRole('button', { name: 'Apply for me' })).toBeVisible(WAIT);
});

test('turning it off with a queued run asks first; Stop removes the run and hides everything', async ({ page, request }) => {
  await enabled(request, true);
  expect((await request.put('/api/profile', { headers: H, data: { apply: BASICS } })).ok()).toBe(true);
  // Paused, so the queued run stays queued while the test looks at it.
  await request.post('/api/apply/pause', { headers: H, data: { paused: true } });
  const q = await request.post('/api/apply', { headers: H, data: { ids: added } });
  expect(q.ok()).toBe(true);
  expect((await summary(request)).queue).toHaveLength(1);

  await page.setViewportSize({ width: 1280, height: 800 });
  await labs(page);
  await expect(page.getByText('Right now: 1 queued.')).toBeVisible(WAIT);
  await sw(page).click();
  const dialog = page.getByRole('dialog', { name: 'Turn off Apply for me?' });
  await expect(dialog).toContainText('1 queued will stop');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect((await summary(request)).enabled).toBe(true); // Cancel changed nothing
  expect((await summary(request)).queue).toHaveLength(1);

  await sw(page).click();
  await dialog.getByRole('button', { name: 'Stop them and turn off' }).click();
  await expect(dialog).toHaveCount(0, WAIT);
  await expect(sw(page)).not.toBeChecked();
  const s = await summary(request);
  expect(s.enabled).toBe(false);
  expect(s.queue).toHaveLength(0);
  await expect(page.getByRole('tab', { name: /^Applying/ })).toHaveCount(0);
  const r = await request.post('/api/apply', { headers: H, data: { ids: added } });
  expect(r.status()).toBe(409);
});

test('at 360 px the Labs card fits with no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await labs(page);
  await expect(page.getByRole('heading', { name: /^Apply for me/ })).toBeVisible();
  await expect(sw(page)).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
});
