import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { jobBox, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Backlog 187, the agreed run panel measured in real Chrome at five widths: one Close per screen, no blank bar row, focus never on
// the body, and Add to chat's block in the chat box. One run, stopped at a waiting essay card (the box takes 5 characters, so the
// draft does not fit and is asked), read again at each width.
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 60_000 };
const ASK = '<how do you want to change this?>';
// Long enough that the chat box cannot show the whole block: the height cap is what is measured.
const LONG = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
const ROUTES: Record<string, string> = {
  '/j/post': '<h1>Engineer</h1><a href=/j/form>Apply for this job</a>',
  '/j/form': '<form method=post action=/j/step2><label for=fn>Full name</label><input id=fn name=fn><label for=em>Email</label><input id=em name=em type=email><label for=yrs>Years of Zig experience</label><input id=yrs name=yrs required><button type=submit>Next</button></form>',
  '/j/step2': '<form method=post action=/j/done><label for=why>Why do you want to work here?</label><textarea id=why name=why maxlength=5></textarea><button type=submit>Submit application</button></form>',
};

let server: Server;
let origin = '';
let jobId = 0;

test.beforeAll(async ({ request }) => {
  expect((await request.post('/api/apply/enabled', { headers: H, data: { enabled: true } })).ok()).toBe(true);
  server = createServer((req, res) => {
    const html = ROUTES[new URL(req.url ?? '/', 'http://x').pathname];
    req.resume();
    req.on('end', () => res.writeHead(html ? 200 : 404, { 'content-type': 'text/html' }).end(`<!doctype html><title>Acme careers</title>${html ?? 'not found'}`));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async ({ request }) => {
  const s = (await (await request.get('/api/apply')).json()) as { now: { id: number } | null; queue: { id: number }[] };
  const off = await request.post('/api/apply/enabled', { headers: H, data: { enabled: false, stopRuns: [...(s.now ? [s.now.id] : []), ...s.queue.map((r) => r.id)] } });
  expect(off.ok()).toBe(true);
  if (jobId) await request.patch(`/api/jobs/${jobId}`, { headers: H, data: { archived: true } });
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
});

/** A button that acts takes a press once it has stood still, and none just after another press. */
async function press(b: Locator) {
  await b.waitFor(WAIT);
  await b.scrollIntoViewIfNeeded();
  await b.page().waitForTimeout(100);
  await expect(b).toHaveAttribute('data-armed', '', WAIT);
  await b.page().waitForTimeout(550);
  await b.click();
}

/** The names of the elements that take up room on screen, in DOM order. */
const names = (l: Locator) => l.evaluateAll((els) => els.filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; })
  .map((e) => (e.getAttribute('aria-label') ?? e.textContent ?? '').trim()));
/** What holds focus; a failure names the action that lost it. */
async function focused(page: Page, after: string) {
  const f = await page.evaluate(() => { const e = document.activeElement; return !e || e === document.body ? 'BODY' : `${e.tagName} ${e.getAttribute('aria-label') ?? e.textContent?.trim().slice(0, 40) ?? ''}`; });
  expect(f, `focus after ${after}`).not.toBe('BODY');
  return f;
}

test('the run panel at 320, 390, 768, 1280 and 1440 px', async ({ page, request }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const url = `${origin}/j/post`;
  expect((await request.post('/api/jobs', { headers: H, data: { urls: [url] } })).ok()).toBe(true);
  const find = async () => ((await (await request.get('/api/jobs')).json()) as { jobs: { id: number; url: string; status: string }[] }).jobs.find((j) => j.url === url);
  await expect.poll(async () => (await find())?.status, WAIT).toBe('ingested');
  jobId = (await find())!.id;

  await page.goto('/');
  await page.getByRole('tab', { name: /^Inbox/ }).click();
  await page.locator(`article[data-job-id="${jobId}"]`).click();
  await jobBox(page).getByRole('button', { name: 'Apply for me' }).click();
  const panel = page.getByRole('complementary', { name: 'Apply for me', exact: true });
  // A server no other file has used has no application details yet.
  const basics = page.locator('[data-basics]');
  const answer = panel.getByRole('textbox', { name: 'Your answer' });
  await expect(basics.getByText('Your application details are not set up yet.').or(answer)).toBeVisible(WAIT);
  if (await basics.isVisible()) {
    for (const [name, v] of [['Full name', 'Ada Lovelace'], ['Email', 'ada@example.com'], ['Phone', '+1 555 0100 200'], ['City', 'London']]) await basics.getByLabel(name).fill(v);
    await basics.getByRole('button', { name: 'Save and start' }).click();
  }
  await answer.fill('3', WAIT);
  await press(panel.getByRole('button', { name: 'Use this answer' }));
  await press(panel.getByRole('button', { name: 'Send this page…' }));
  await press(page.getByRole('dialog').getByRole('button', { name: 'Send this page', exact: true }));
  await expect(panel.getByRole('textbox', { name: 'Draft answer' })).toBeVisible(WAIT);
  const runUrl = page.url();

  // The fake model reads no report, so its draft has no "Used N report lookups" button. The API's answer is given two, to measure it.
  await page.route(/\/api\/apply\/runs\/\d+$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    const run = (await res.json()) as { questions?: object[] };
    run.questions = run.questions?.map((q) => ({ ...q, lookups: 2, folders: ['reports/atlas'] }));
    await route.fulfill({ response: res, json: run });
  });

  for (const width of [320, 390, 768, 1280, 1440]) {
    await test.step(`${width}px`, async () => {
      const at = `${width}px`;
      const phone = width < 840;
      await page.setViewportSize({ width, height: 800 });
      await page.goto(runUrl);
      await expect(panel.getByRole('textbox', { name: 'Draft answer' })).toBeVisible(WAIT);
      const m: Record<string, unknown> = { width };

      // 1. One way to close the run.
      const close = (await names(page.getByRole('button', { name: 'Close', exact: true }))).length;
      const back = (await names(page.getByRole('button', { name: 'Back to Applying', exact: true }))).length;
      Object.assign(m, { close, back });
      expect(close, `${at}: visible Close buttons`).toBe(phone ? 0 : 1);
      if (phone) expect(back, `${at}: visible Back to Applying`).toBe(1);

      // 2. No blank bar row.
      const rows: string[][] = [];
      for (const row of await page.locator('[data-actions]').all()) if (await row.isVisible()) rows.push(await names(row.locator('button')));
      m.rows = rows;
      expect(rows.length, `${at}: visible bar rows`).toBeGreaterThan(0);
      for (const r of rows) expect(r.length, `${at}: buttons in a bar row`).toBeGreaterThan(0);
      const ask = panel.locator('[data-run-chat]');
      if (phone) {
        const header = await names(panel.getByRole('button', { name: 'Back to Applying' }).locator('..').locator('button'));
        m.header = header;
        expect(header, `${at}: header`).toEqual(['Back to Applying', 'Ask chat', 'Expand']);
        expect(rows.at(-1), `${at}: bottom bar`).toContain('Stop');
      } else {
        expect(rows[0][0], `${at}: first in the top bar`).toBe('Stop');
        expect(rows[0].slice(-3), `${at}: last three in the top bar`).toEqual(['Ask chat', 'Expand', 'Close']);
      }

      // 3 and 4. Add to chat, twice.
      const box = page.getByRole('textbox', { name: 'Message' });
      const add = panel.getByRole('button', { name: 'Add to chat' });
      const hide = page.getByRole('button', { name: 'Hide chat' });
      const toRun = page.getByRole('button', { name: 'Back to the application' });
      const leave = async () => {
        await page.waitForTimeout(400);
        const covers = await toRun.isVisible();
        await (covers ? toRun : hide).click();
        await expect(box).toBeHidden();
        return covers;
      };
      const addToChat = async () => {
        await press(add);
        await expect(box).toBeFocused();
        await expect.poll(() => box.evaluate((e: HTMLTextAreaElement) => e.value.slice(e.selectionStart, e.selectionEnd)), { message: `${at}: selection` }).toBe(ASK);
        await focused(page, `${at}: Add to chat`);
      };
      await panel.getByRole('textbox', { name: 'Draft answer' }).fill(LONG);
      await addToChat();
      const size = await box.evaluate((e: HTMLTextAreaElement) => ({ scroll: e.scrollHeight, client: e.clientHeight, height: e.getBoundingClientRect().height, top: e.scrollTop }));
      m.box = size;
      expect(size.scroll <= size.client + 1 || Math.abs(size.height - 440) <= 1, `${at}: the whole block shows, or the box is at its cap ${JSON.stringify(size)}`).toBe(true);
      expect(size.top, `${at}: scrolled to the top`).toBe(0);
      const covers = await toRun.isVisible();
      m.chat = covers ? 'full page' : 'beside';
      if (covers) await leave();
      await addToChat();
      const questions = (await box.inputValue()).split('\n').filter((l) => l.startsWith('Question:')).length;
      m.questionLines = questions;
      expect(questions, `${at}: Question lines after two presses`).toBe(1);

      await leave();
      // Hiding the chat beside the run goes back to Ask chat; a full page's way back only has to leave focus somewhere.
      if (!covers) await expect(ask).toBeFocused();
      m.afterLeave = await focused(page, `${at}: leaving the chat`);
      await page.waitForTimeout(400);
      await ask.click();
      await expect(box).toBeFocused();
      m.afterAsk = await focused(page, `${at}: Ask chat`);
      await leave();

      const lookups = panel.getByRole('button', { name: 'Used 2 report lookups' });
      await press(lookups);
      await expect(lookups).toHaveAttribute('aria-expanded', 'true');
      await expect(lookups).toBeFocused();
      m.afterLookups = await focused(page, `${at}: report lookups`);

      const expand = panel.getByRole('button', { name: 'Expand', exact: true });
      await expand.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await expand.click();
      const showList = page.getByRole('button', { name: '⤡ Show the list' });
      await expect(showList).toBeFocused();
      m.afterExpand = await focused(page, `${at}: Expand`);
      m.expandedClose = (await names(page.getByRole('button', { name: 'Close', exact: true }))).length;
      await page.waitForTimeout(400);
      await showList.click();
      await expect(expand).toBeFocused();
      m.afterShowList = await focused(page, `${at}: Show the list`);

      console.log('B187 ' + JSON.stringify(m));
    });
  }
  // A short window: the box is capped by it, so the chat's header and Send stay on screen.
  await test.step('1280x600', async () => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.goto(runUrl);
    await panel.getByRole('textbox', { name: 'Draft answer' }).fill(LONG, WAIT);
    await press(panel.getByRole('button', { name: 'Add to chat' }));
    const box = page.getByRole('textbox', { name: 'Message' });
    await expect(box).toBeFocused();
    const send = page.getByRole('button', { name: 'Send', exact: true });
    await expect(send).toBeEnabled(WAIT);
    /** Whole inside the window, and nothing drawn over its middle. */
    const onScreen = (l: Locator) => l.evaluate((e) => { const b = e.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight && e.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)); });
    console.log('B187 600 ' + JSON.stringify(await box.boundingBox()));
    expect(await onScreen(page.getByRole('button', { name: 'Hide chat' })), '1280x600: Hide chat on screen').toBe(true);
    expect(await onScreen(send), '1280x600: Send on screen').toBe(true);
  });
  // The panel still polls the run: a poll in flight at the end is not the test's failure.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
