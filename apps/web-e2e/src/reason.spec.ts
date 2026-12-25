import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { barReady, jobBox } from './support';

// The reason after a job is finished: the message holds its box. Real API and database; each page lists only its own test's jobs,
// so nothing here passes another spec's job.
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
const added: number[] = [];
test.afterAll(async ({ request }) => { for (const id of added) await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } }); });

async function seed(request: APIRequestContext, company: string, status?: string) {
  // A repeat or a retry must not make a copy of an earlier run's job.
  company = `${company} ${Math.random().toString(36).slice(2, 7)}`;
  const made = await request.post('/api/jobs/manual', { headers: H, data: { company, title: 'Engineer', description: `Company: ${company}\nBuild services.` } });
  expect(made.ok()).toBe(true);
  const { created: { id } } = (await made.json()) as { created: { id: number } };
  added.push(id);
  if (status) expect((await request.patch(`/api/jobs/${id}/status`, { headers: H, data: { status, ...(status === 'done' && { outcome: 'Abandoned' }) } })).ok()).toBe(true);
  return id;
}
type Read = { status: string; doneMove?: { eventId: number; note: string | null } };
const read = async (request: APIRequestContext, id: number) => (await request.get(`/api/jobs/${id}`)).json() as Promise<Read>;
/** What the database holds: the status and the finishing move's note. */
const held = async (request: APIRequestContext, ids: number[]) => Promise.all(ids.map(async (id) => { const d = await read(request, id); return `${d.status}:${d.doneMove?.note ?? ''}`; }));
const only = async (page: Page, ids: number[]) => page.route((u) => u.pathname === '/api/jobs', async (route) => {
  if (route.request().method() !== 'GET') return route.continue();
  // A navigation or the test's end drops a poll in the air: nothing to answer then.
  try {
    const res = await route.fetch();
    const body = (await res.json()) as { jobs: { id: number }[]; rejected: unknown[]; duplicates?: unknown[] };
    await route.fulfill({ response: res, json: { ...body, jobs: body.jobs.filter((j) => ids.includes(j.id)), rejected: [], duplicates: [] } });
  } catch { /* gone */ }
});
const writes = (page: Page) => { const all: string[] = []; page.on('request', (r) => { if (r.method() !== 'GET' && !/viewed|wake-seen|\/run$/.test(r.url())) all.push(`${r.method()} ${new URL(r.url()).pathname}`); }); return all; };
const box = (page: Page, name = 'Reason') => page.locator('[data-message-bar]').getByRole('textbox', { name });
const row = (page: Page, id: number) => page.locator(`article[data-job-id="${id}"]`);
const bar = (page: Page) => page.locator('[data-message-bar]');
const passButton = (page: Page) => jobBox(page).getByRole('button', { name: 'Pass', exact: true });
const pressed = async (page: Page, id: number) => { await expect(jobBox(page).locator(`[data-job-view="${id}"]`)).toBeVisible(WAIT); };
/** Words typed on after Enter decide nothing. */
async function typeOn(page: Page) {
  const after = writes(page);
  await page.keyboard.press('Enter');
  await page.keyboard.type('pay could be better', { delay: 60 });
  await page.waitForTimeout(400);
  expect(after).toEqual([]);
}

const DESK = { width: 1440, height: 900 };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

test.describe('at 1440', () => {
  test.use({ viewport: DESK });

  for (const [how, act] of [
    ['the bar', async (page: Page) => passButton(page).click()],
    ['the P key', async (page: Page) => page.keyboard.press('p')],
    ['the row', async (page: Page, id: number) => row(page, id).getByRole('button', { name: /^Pass/ }).click()],
  ] as [string, (page: Page, id: number) => Promise<void>][]) {
    test(`pass by ${how}: the message holds the box, R, the reason, Enter; then words decide nothing`, async ({ page, request }) => {
      const ids = [await seed(request, `Reason ${how} A`), await seed(request, `Reason ${how} B`)];
      await only(page, ids);
      await page.goto(`/?job=${ids[0]}`);
      await pressed(page, ids[0]);
      await act(page, ids[0]);
      await expect(box(page)).toBeVisible();
      await expect(box(page)).not.toBeFocused();
      await expect(box(page)).toHaveAttribute('placeholder', 'Why? (optional)');
      await expect(bar(page).getByRole('button', { name: 'Save' })).toHaveCount(0);
      await expect.poll(async () => held(request, ids)).toEqual(['done:', 'ingested:']);
      await page.keyboard.press('r');
      await expect(box(page)).toBeFocused();
      await page.keyboard.type('pays too little');
      await expect(bar(page).getByRole('button', { name: 'Save' })).toBeVisible();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await expect(bar(page)).toContainText('Reason saved.');
      expect(await page.evaluate(() => document.activeElement?.tagName)).toMatch(/^H\d$/);
      await typeOn(page);
      expect(await held(request, ids)).toEqual(['done:pays too little', 'ingested:']);
      // Its Undo takes back the reason alone.
      await page.waitForTimeout(1600);
      await page.keyboard.press('z');
      await expect.poll(async () => held(request, ids)).toEqual(['done:', 'ingested:']);
    });
  }

  test('withdrew by the menu and no reply from the bar ask their own way, and save on their own job', async ({ page, request }) => {
    const a = await seed(request, 'Reason menu A', 'applied');
    await only(page, [a]);
    await page.goto(`/?job=${a}`);
    await pressed(page, a);
    await jobBox(page).getByRole('button', { name: /^Stage: / }).click();
    await page.getByRole('menuitem', { name: 'Finish: rejected' }).click();
    await expect(box(page, 'Note')).toHaveAttribute('placeholder', 'Add a note (optional)');
    await barReady(page);
    await box(page, 'Note').click();
    await page.keyboard.type('the team froze hiring');
    await bar(page).getByRole('button', { name: 'Save' }).click();
    await expect(bar(page)).toContainText('Note saved.');
    await expect.poll(async () => held(request, [a])).toEqual(['done:the team froze hiring']);
  });

  test('a drop on Finished on the Board holds the box too', async ({ page, request }) => {
    const a = await seed(request, 'Reason board A', 'applied');
    await only(page, [a]);
    await page.goto('/?tab=board');
    await row(page, a).focus();
    await page.keyboard.press('Space');
    // dnd-kit adds its keydown listener in a zero-delay timer after the drag starts.
    await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
    const target = () => page.evaluate(() => document.querySelector('[data-status].outline-dashed')?.getAttribute('data-status'));
    await page.keyboard.press('ArrowUp');
    await expect.poll(target).toMatch(/^(done|snoozed)$/);
    if (await target() === 'snoozed') await page.keyboard.press('ArrowRight');
    await expect.poll(target).toBe('done');
    await page.keyboard.press('Space');
    await page.getByRole('dialog').getByRole('button', { name: 'I withdrew' }).click();
    await expect(box(page)).toBeVisible(WAIT);
    await expect(box(page)).toHaveAttribute('placeholder', 'Why? (optional)');
    await page.waitForTimeout(1600);
    await page.keyboard.press('r');
    await page.keyboard.type('took another offer');
    await page.keyboard.press('Enter');
    await expect.poll(async () => held(request, [a])).toEqual(['done:took another offer']);
  });

  test('three passes in a row by P, a reason on the second left with Escape, saved by the third', async ({ page, request }) => {
    const ids = [await seed(request, 'Reason three A'), await seed(request, 'Reason three B'), await seed(request, 'Reason three C'), await seed(request, 'Reason three D')];
    await only(page, ids);
    await page.goto(`/?job=${ids[0]}`);
    await pressed(page, ids[0]);
    // The order is the list's: what is open is what is passed.
    const open = () => jobBox(page).locator('[data-job-view]').getAttribute('data-job-view');
    const passed: number[] = [];
    for (const n of [0, 1, 2]) {
      const now = Number(await open());
      passed.push(now);
      await page.keyboard.press('p');
      await expect.poll(open).not.toBe(String(now));
      await expect(box(page)).toHaveValue('');
      await page.waitForTimeout(400); // past a double press
      if (n !== 1) continue;
      await page.keyboard.press('r');
      await page.keyboard.type('wrong stack');
      const before = await open();
      await page.keyboard.press('Escape');
      await expect(box(page)).not.toBeFocused();
      await expect(box(page)).toHaveValue('wrong stack');
      expect(await open()).toBe(before);
      await expect(jobBox(page)).toBeVisible();
    }
    await expect.poll(async () => held(request, passed)).toEqual(['done:', 'done:wrong stack', 'done:']);
  });

  test('words left unsaved go to their own job: another job opened, another page, a reload', async ({ page, request }) => {
    const ids = [await seed(request, 'Reason left A'), await seed(request, 'Reason left B'), await seed(request, 'Reason left C'), await seed(request, 'Reason left D')];
    await only(page, ids);
    const [a, b, c] = ids;
    const passWith = async (id: number, words: string) => {
      await page.goto(`/?job=${id}`);
      await pressed(page, id);
      await passButton(page).click();
      await expect(box(page)).toBeVisible();
      await barReady(page);
      await box(page).click();
      await page.keyboard.type(words);
      expect(await held(request, [id])).toEqual(['done:']);
    };
    await passWith(a, 'another job');
    await row(page, ids[3]).click();
    await expect.poll(async () => held(request, [a])).toEqual(['done:another job']);
    await passWith(b, 'another page');
    await page.getByRole('tab', { name: 'Board' }).click();
    await expect.poll(async () => held(request, [b])).toEqual(['done:another page']);
    await passWith(c, 'reloaded');
    await page.reload();
    await expect.poll(async () => held(request, [c])).toEqual(['done:reloaded']);
  });

  test('R pressed while the next job is still loading keeps the cursor in the box as it arrives', async ({ page, request }) => {
    const ids = [await seed(request, 'Reason loading A'), await seed(request, 'Reason loading B')];
    await only(page, ids);
    await page.route(`**/api/jobs/${ids[1]}`, async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
    await page.goto(`/?job=${ids[0]}`);
    await pressed(page, ids[0]);
    await page.keyboard.press('p');
    await expect(box(page)).toBeVisible();
    await page.keyboard.press('r');
    await page.keyboard.type('typed all through the arrival of the next job', { delay: 60 });
    await pressed(page, ids[1]);
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveValue('typed all through the arrival of the next job');
    expect(await held(request, ids)).toEqual(['done:', 'ingested:']);
  });

  test('words stay past the time a message has, while they are there', async ({ page, request }) => {
    test.setTimeout(90_000);
    const a = await seed(request, 'Reason slow reader');
    await only(page, [a]);
    await page.clock.install();
    await page.goto(`/?job=${a}`);
    await pressed(page, a);
    await passButton(page).click();
    await expect(box(page)).toBeVisible();
    await page.keyboard.press('r');
    await page.waitForTimeout(100);
    await box(page).fill('thinking');
    await page.keyboard.press('Escape');
    await page.clock.fastForward(120_000);
    await page.clock.runFor(2_000);
    await expect(box(page)).toHaveValue('thinking');
    await box(page).fill('');
    await page.keyboard.press('Escape');
    await page.clock.runFor(21_000);
    await expect(bar(page)).toHaveCount(0);
  });

  test('a save answered 3 s late says so once, and a refused one keeps the words to send again', async ({ page, request }) => {
    const ids = [await seed(request, 'Reason late A'), await seed(request, 'Reason late B')];
    await only(page, ids);
    let mode: 'slow' | 'fail' | 'fine' = 'slow';
    let sent = 0;
    await page.route('**/status/note', async (route) => {
      sent++;
      if (mode === 'fail') return route.fulfill({ status: 500, json: { message: 'No room on the disk.' } });
      if (mode === 'slow') await new Promise((r) => setTimeout(r, 3000));
      return route.continue();
    });
    await page.goto(`/?job=${ids[0]}`);
    await pressed(page, ids[0]);
    await page.keyboard.press('p');
    await expect(box(page)).toBeVisible();
    await page.waitForTimeout(400);
    await page.keyboard.press('r');
    await page.keyboard.type('slow one');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(bar(page)).toContainText('Reason saved.', WAIT);
    expect([sent, ...(await held(request, [ids[0]]))]).toEqual([1, 'done:slow one']);

    mode = 'fail';
    await page.goto(`/?job=${ids[1]}`);
    await pressed(page, ids[1]);
    await page.keyboard.press('p');
    await expect(box(page)).toBeVisible();
    await page.waitForTimeout(400);
    await page.keyboard.press('r');
    await page.keyboard.type('refused one');
    await page.keyboard.press('Enter');
    await expect(bar(page)).toContainText(/Couldn't save the reason for Reason late B \w+\. No room on the disk\./);
    await expect(box(page)).toHaveValue('refused one');
    expect(await held(request, [ids[1]])).toEqual(['done:']);
    mode = 'fine';
    await barReady(page);
    await bar(page).getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => held(request, [ids[1]])).toEqual(['done:refused one']);
  });

  test('Undo of a pass, with words and without, puts the job back with no reason', async ({ page, request }) => {
    const a = await seed(request, 'Reason undo A');
    await only(page, [a]);
    for (const words of ['dropped with the pass', '']) {
      await page.goto(`/?job=${a}`);
      await pressed(page, a);
      await passButton(page).click();
      await expect.poll(async () => held(request, [a])).toEqual(['done:']);
      await expect(box(page)).toBeVisible();
      await barReady(page);
      if (words) { await box(page).click(); await page.keyboard.type(words); }
      const sent = writes(page);
      await bar(page).getByRole('button', { name: /^Undo/ }).click();
      await expect.poll(async () => held(request, [a])).toEqual(['ingested:']);
      await page.waitForTimeout(500);
      expect(sent.filter((w) => w.endsWith('/note'))).toEqual([]);
      await expect(box(page)).toHaveCount(0);
    }
  });

  test('a job passed before gets its reason from its header, seen on every tab', async ({ page, request }) => {
    const a = await seed(request, 'Reason header A', 'done');
    await only(page, [a]);
    await page.goto(`/?job=${a}`);
    await pressed(page, a);
    await jobBox(page).getByRole('button', { name: 'Add a reason' }).click();
    await page.keyboard.type('the office is too far from home, and the hours do not fit');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    for (const tab of [/^Why|^Compare/, /^Job post/, /^Company/, /^Progress/]) {
      await jobBox(page).getByRole('tab', { name: tab }).click();
      await expect(jobBox(page).getByText('Your reason: the office is too far')).toBeVisible();
    }
    await expect(jobBox(page).getByRole('button', { name: 'Change the reason' })).toHaveCount(1);
    expect(await held(request, [a])).toEqual(['done:the office is too far from home, and the hours do not fit']);
  });
});

test('on a phone, the box tapped while the next job loads keeps the cursor when the job arrives', async ({ browser, request }) => {
  const ids = [await seed(request, 'Reason phone loading A'), await seed(request, 'Reason phone loading B')];
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  await only(page, ids);
  await page.route(`**/api/jobs/${ids[1]}`, async (route) => { await new Promise((r) => setTimeout(r, 2000)); await route.continue(); });
  await page.goto(`/?job=${ids[0]}`);
  await pressed(page, ids[0]);
  await passButton(page).tap();
  await expect(box(page)).toBeVisible(WAIT);
  await barReady(page);
  await box(page).tap();
  await page.keyboard.type('typed all through the arrival of the next job', { delay: 60 });
  await pressed(page, ids[1]);
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue('typed all through the arrival of the next job');
  expect(await held(request, ids)).toEqual(['done:', 'ingested:']);
  await context.close();
});

/** The box is whole on screen, a finger's size with 16 px text, and nothing sits on it. */
const usable = (page: Page) => box(page).evaluate((e) => {
  const r = e.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return { whole: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, high: r.height >= 44, wide: r.width >= innerWidth - 40, type: parseFloat(getComputedStyle(e).fontSize) >= 16, hit: hit === e, sideways: document.documentElement.scrollWidth > innerWidth };
});

for (const [width, height, zoom, wide] of [[390, 844, 100, true], [320, 700, 100, true], [320, 700, 200, true], [390, 844, 200, true], [844, 390, 100, false], [844, 390, 200, false]] as const) {
  test(`phone ${width}x${height} at ${zoom}%: the box after a tapped Pass is usable above the bottom bar`, async ({ browser, request }) => {
    const ids = [await seed(request, `Reason phone ${width} ${zoom} A`), await seed(request, `Reason phone ${width} ${zoom} B`), await seed(request, `Reason phone ${width} ${zoom} C`)];
    const context = await browser.newContext({ ...PHONE, viewport: { width, height } });
    const page = await context.newPage();
    await only(page, ids);
    await page.goto('/');
    if (zoom !== 100) await page.addStyleTag({ content: `html{font-size:${zoom}%}` });
    // At 200% on a small screen the list's own sticky filters and the profile banner fill it, with or without a message: there the
    // button is pressed by the page, and the list behind is checked at 100% only.
    const passOn = async (id: number) => {
      const b = row(page, id).getByRole('button', { name: /^Pass/ });
      if (zoom !== 100) return b.evaluate((e: HTMLElement) => e.click());
      await b.evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await b.tap();
    };
    await passOn(ids[0]);
    await expect(box(page)).toBeVisible(WAIT);
    await expect(box(page)).not.toBeFocused();
    await barReady(page);
    const measured = await usable(page);
    expect({ ...measured, wide: wide ? measured.wide : true }).toEqual({ whole: true, high: true, wide: true, type: true, hit: true, sideways: false });
    const on = zoom === 100 ? 1 : 0;
    if (on) {
      // The list stays usable behind it.
      await passOn(ids[1]);
      await expect(box(page)).toHaveValue('');
      await expect.poll(async () => (await read(request, ids[1])).status).toBe('done');
      await barReady(page);
    }
    await box(page).tap();
    await page.keyboard.type('by finger');
    await bar(page).getByRole('button', { name: 'Save' }).tap();
    await expect.poll(async () => held(request, [ids[on]])).toEqual(['done:by finger']);
    await context.close();
  });
}
