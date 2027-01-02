import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { barReady, dropNote, jobBox, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The reason after a job is finished: the message holds its box. Real API and database; each page lists only its own test's jobs,
// so nothing here passes another spec's job.
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
const added: number[] = [];
// Reasons are what the scorer learns from, and learning.spec counts them: none is left behind.
test.afterAll(async ({ request }) => {
  for (const id of added) {
    await dropNote(request, id);
    await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
  }
});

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
/** The bar takes no press for 800 ms after a Save. */
const saveHeld = (page: Page) => page.waitForTimeout(900);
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
    await saveHeld(page);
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

// The same box after a quick follow-up day.
const follow = async (request: APIRequestContext, id: number) => { const d = (await (await request.get(`/api/jobs/${id}`)).json()) as { followUpOn: string | null; followUpReason: string | null }; return `${d.followUpOn ?? ''}|${d.followUpReason ?? ''}`; };
const due = async (request: APIRequestContext, company: string, reason?: string) => {
  const id = await seed(request, company, 'applied');
  expect((await request.patch(`/api/jobs/${id}`, { headers: H, data: { followUpOn: '2026-01-05', ...(reason !== undefined && { followUpReason: reason }) } })).ok()).toBe(true);
  return id;
};
const inWeek = (page: Page) => jobBox(page).getByRole('button', { name: /^Follow up in 1 ?w/ });
const words = (page: Page) => box(page, 'Follow-up reason');
/** The follow-up menu: the line under the facts when that is the button (backlog 65), else the chevron of a due follow-up's bar,
 * else its entry in "...". */
const followMenu = async (page: Page) => {
  const line = jobBox(page).locator('[data-follow-line]');
  if (await line.count()) { await line.click(); return; }
  const opener = jobBox(page).locator('button[aria-label="Follow up at another time"], button[data-act="more"]').first();
  const more = (await opener.getAttribute('data-act')) === 'more';
  await opener.click();
  if (more) await page.getByRole('menuitem', { name: /^(Set follow-up|Follow up )/ }).click();
};
/** A day `n` from the browser's today, as the database keeps it. */
const day = (page: Page, n: number) => page.evaluate((n) => { const d = new Date(); d.setDate(d.getDate() + n); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); }, n);
const open = async (page: Page, id: number) => { await page.goto(`/?job=${id}`); await pressed(page, id); };

test.describe('a follow-up, at 1440', () => {
  test.use({ viewport: DESK });

  test('a quick day holds the box: R, words, Enter; seen in the row, the header and the menu; Undo twice puts both back', async ({ page, request }) => {
    const a = await due(request, 'Follow quick');
    await only(page, [a]);
    await open(page, a);
    await inWeek(page).click();
    await expect(words(page)).toBeVisible();
    await expect(words(page)).not.toBeFocused();
    // The words the app put there are not the person's: the box starts empty.
    await expect(words(page)).toHaveValue('');
    await expect(words(page)).toHaveAttribute('placeholder', 'What to follow up on? (optional)');
    await expect(words(page)).toHaveAttribute('maxlength', '120');
    const on = await day(page, 7);
    await expect.poll(() => follow(request, a)).toBe(`${on}|No reply yet?`);
    await page.waitForTimeout(400);
    await page.keyboard.press('r');
    await page.keyboard.type('ask for the salary band');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(bar(page)).toContainText('Follow-up reason saved.');
    await typeOn(page);
    expect(await follow(request, a)).toBe(`${on}|ask for the salary band`);
    await expect(jobBox(page).getByText(/Follow up on .*: ask for the salary band/)).toBeVisible();
    // Backlog 65: a job in a stage with a day opens its follow-up menu from the line under the facts, so "..." holds no such entry.
    await jobBox(page).locator('[data-follow-line]').click();
    await expect(page.getByRole('menuitem', { name: 'Change the reason' })).toBeVisible();
    await page.keyboard.press('Escape');
    // The row in Follow up lists it once the day has come.
    expect((await request.patch(`/api/jobs/${a}`, { headers: H, data: { followUpOn: '2026-01-05' } })).ok()).toBe(true);
    await page.goto('/?list=follow');
    await expect(row(page, a)).toContainText('ask for the salary band');
    await open(page, a);
    await inWeek(page).click();
    await barReady(page);
    await words(page).fill('and the start date');
    await page.keyboard.press('Enter');
    await expect(bar(page)).toContainText('Follow-up reason saved.');
    await page.waitForTimeout(1600);
    await page.keyboard.press('z');
    await expect.poll(() => follow(request, a)).toBe(`${on}|ask for the salary band`);
    await expect(bar(page)).toContainText('is as it was');
    await page.waitForTimeout(500);
    await page.keyboard.press('z');
    await expect.poll(() => follow(request, a)).toBe('2026-01-05|ask for the salary band');
  });

  test('a quick day from a row that then leaves the list still saves the box', async ({ page, request }) => {
    const a = await due(request, 'Follow row');
    await only(page, [a]);
    await page.goto('/?list=follow');
    await row(page, a).getByRole('button', { name: /^Follow up in|^Follow up with/ }).first().click();
    const week = page.getByRole('menuitem', { name: /^In 1 week/ });
    if (await week.count()) await week.click();
    await expect(row(page, a)).toHaveCount(0);
    await barReady(page);
    await words(page).click();
    await page.keyboard.type('after the row went');
    await page.keyboard.press('Enter');
    await expect.poll(() => follow(request, a)).toBe(`${await day(page, 7)}|after the row went`);
  });

  test('words in the message are sent as a box for the same job opens, so the later save wins; No follow-up sends none', async ({ page, request }) => {
    const a = await due(request, 'Follow both');
    await only(page, [a]);
    await open(page, a);
    const type = async (text: string) => {
      await expect(words(page)).toBeVisible();
      await barReady(page);
      await words(page).click();
      await page.keyboard.type(text);
      await page.keyboard.press('Escape');
    };
    const menu = async (name: string | RegExp) => {
      await followMenu(page);
      await page.getByRole('menuitem', { name }).click();
    };
    await inWeek(page).click();
    await type('from the message');
    await menu('Change the reason');
    const dialog = page.getByRole('dialog', { name: /^Follow up with/ });
    await expect(dialog.getByLabel('What to follow up on (optional)')).toHaveValue('from the message');
    await dialog.getByLabel('What to follow up on (optional)').fill('from the box');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await page.waitForTimeout(800);
    expect(await follow(request, a)).toContain('|from the box');
    const sent = writes(page);
    await menu(/^In 2 weeks/);
    await type(' and more');
    await menu('No follow-up');
    await expect(bar(page)).toContainText('No follow-up');
    await page.waitForTimeout(800);
    expect([sent.length, await follow(request, a)]).toEqual([2, '|']);
  });

  test('words left unsaved are sent when the person goes on, and Undo of the day then puts both back', async ({ page, request }) => {
    const a = await due(request, 'Follow left', 'ring Sam');
    const b = await due(request, 'Follow left other');
    await only(page, [a, b]);
    await open(page, a);
    await inWeek(page).click();
    // A reason already there is in the box.
    await expect(words(page)).toHaveValue('ring Sam');
    await barReady(page);
    await words(page).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' on Monday');
    await row(page, b).click();
    await expect.poll(() => follow(request, a)).toBe(`${await day(page, 7)}|ring Sam on Monday`);
    await page.waitForTimeout(500);
    await page.keyboard.press('z');
    await expect.poll(() => follow(request, a)).toBe('2026-01-05|ring Sam');
  });

  test('words left in a follow-up box survive a reload', async ({ page, request }) => {
    const a = await due(request, 'Follow reload');
    await only(page, [a]);
    await open(page, a);
    await inWeek(page).click();
    await expect(words(page)).toBeVisible();
    await barReady(page);
    await words(page).click();
    await page.keyboard.type('before the reload');
    await page.reload();
    await expect.poll(() => follow(request, a)).toBe(`${await day(page, 7)}|before the reload`);
  });

  test('the default reason stays when the box is left empty', async ({ page, request }) => {
    const a = await due(request, 'Follow default');
    await only(page, [a]);
    await open(page, a);
    await inWeek(page).click();
    await expect(words(page)).toBeVisible();
    await barReady(page);
    await words(page).click();
    await page.keyboard.press('Enter');
    await page.getByRole('tab', { name: 'Board' }).click();
    await page.waitForTimeout(600);
    expect(await follow(request, a)).toBe(`${await day(page, 7)}|No reply yet?`);
  });

  test('a second tab changed the reason: Undo of the day says so and writes nothing', async ({ page, request }) => {
    const a = await due(request, 'Follow two tabs');
    await only(page, [a]);
    await open(page, a);
    await inWeek(page).click();
    await expect(words(page)).toBeVisible();
    expect((await request.patch(`/api/jobs/${a}`, { headers: H, data: { followUpReason: 'from the other tab' } })).ok()).toBe(true);
    await page.waitForTimeout(500);
    await page.keyboard.press('z');
    await expect(bar(page)).toContainText('It has changed since.');
    expect(await follow(request, a)).toBe(`${await day(page, 7)}|from the other tab`);
  });

  test('a slow save says so once; a refused one keeps the words to send again', async ({ page, request }) => {
    const a = await due(request, 'Follow slow');
    await only(page, [a]);
    let mode: 'slow' | 'fail' | 'fine' = 'fine';
    await page.route(`**/api/jobs/${a}`, async (route) => {
      if (route.request().method() !== 'PATCH' || !route.request().postData()?.startsWith('{"followUpReason"')) return route.continue();
      if (mode === 'fail') return route.fulfill({ status: 500, json: { message: 'No room on the disk.' } });
      if (mode === 'slow') await new Promise((r) => setTimeout(r, 3000));
      return route.continue();
    });
    await open(page, a);
    const send = async (text: string) => {
      // Due: the bar's own button; after that the day is ahead, and the follow-up menu has the quick days.
      if (await inWeek(page).count()) await inWeek(page).click();
      else { await followMenu(page); await page.getByRole('menuitem', { name: /^In 2 weeks/ }).click(); }
      await expect(words(page)).toBeVisible();
      await barReady(page);
      await words(page).click();
      await words(page).fill(text);
      await page.keyboard.press('Enter');
    };
    mode = 'slow';
    await send('slow words');
    await expect(bar(page)).toContainText('Follow-up reason saved.', WAIT);
    expect(await follow(request, a)).toContain('|slow words');
    mode = 'fail';
    await send('refused words');
    await expect(bar(page)).toContainText("Couldn't save the follow-up reason for Follow slow");
    await expect(words(page)).toHaveValue('refused words');
    expect(await follow(request, a)).toContain('|slow words');
    mode = 'fine';
    await saveHeld(page);
    await bar(page).getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => follow(request, a)).toContain('|refused words');
  });

  test('Pick a date: both fields, nothing saved before Save, one call; Escape keeps the words and changes nothing', async ({ page, request }) => {
    const a = await seed(request, 'Follow pick', 'applied');
    await only(page, [a]);
    await open(page, a);
    const before = await follow(request, a);
    const sent = writes(page);
    const pick = async () => {
      await followMenu(page);
      await page.getByRole('menuitem', { name: 'Pick a date…' }).click();
    };
    const dialog = page.getByRole('dialog', { name: /^Follow up with/ });
    await pick();
    await dialog.getByLabel('Date').fill('');
    await dialog.getByLabel('What to follow up on (optional)').fill('send the portfolio');
    await dialog.getByLabel('What to follow up on (optional)').press('Enter');
    await expect(dialog.getByRole('alert')).toHaveText('Pick a date.');
    await dialog.getByLabel('Date').fill(await day(page, 10));
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect([sent, await follow(request, a)]).toEqual([[], before]);
    await page.waitForTimeout(400);
    await pick();
    await expect(dialog.getByLabel('What to follow up on (optional)')).toHaveValue('send the portfolio');
    await dialog.getByLabel('What to follow up on (optional)').press('Enter');
    await expect(dialog).toHaveCount(0);
    const on = await day(page, 10);
    await expect.poll(() => follow(request, a)).toBe(`${on}|send the portfolio`);
    expect(sent).toEqual([`PATCH /api/jobs/${a}`]);
    // Change the reason: the same box, the cursor in the text.
    await followMenu(page);
    await page.getByRole('menuitem', { name: 'Change the reason' }).click();
    await expect(dialog.getByLabel('What to follow up on (optional)')).toBeFocused();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await page.keyboard.press('z');
    await expect.poll(() => follow(request, a)).toBe(before);
  });
});

for (const [width, height] of [[390, 844], [320, 700], [844, 390]] as const) {
  test(`phone ${width}x${height}: "Follow up in 1w" holds a usable box, saved by a tap`, async ({ browser, request }) => {
    const a = await due(request, `Follow phone ${width}`);
    const context = await browser.newContext({ ...PHONE, viewport: { width, height } });
    const page = await context.newPage();
    await only(page, [a]);
    await open(page, a);
    await inWeek(page).tap();
    await expect(words(page)).toBeVisible(WAIT);
    await expect(words(page)).not.toBeFocused();
    await barReady(page);
    const m = await words(page).evaluate((e) => { const r = e.getBoundingClientRect(); return { whole: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, high: r.height >= 44, type: parseFloat(getComputedStyle(e).fontSize) >= 16, hit: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === e, sideways: document.documentElement.scrollWidth > innerWidth }; });
    expect(m).toEqual({ whole: true, high: true, type: true, hit: true, sideways: false });
    await words(page).tap();
    await page.keyboard.type('by finger');
    await bar(page).getByRole('button', { name: 'Save' }).tap();
    await expect.poll(() => follow(request, a)).toBe(`${await day(page, 7)}|by finger`);
    await context.close();
  });
}

// Two presses on one Save, a press that saves and words typed on, and a save sent again.
/** The middle of a control, as a finger or a mouse finds it. */
const middle = async (page: Page, name: string) => { const b = (await bar(page).getByRole('button', { name }).boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2] as const; };
for (const [what, use, zoom] of [['a desktop', { viewport: DESK }, 100], ['a phone', PHONE, 100], ['a phone at 200%', PHONE, 200], ['a small phone at 200%', { ...PHONE, viewport: { width: 320, height: 640 } }, 200]] as const) {
  test(`${what}: a second press on Save does nothing: the words are saved, the pass stands, the message stays`, async ({ browser, request }) => {
    const ids = [await seed(request, `Reason twice ${what} A`), await seed(request, `Reason twice ${what} B`)];
    const context = await browser.newContext(use);
    const page = await context.newPage();
    await only(page, ids);
    await page.goto(`/?job=${ids[0]}`);
    await pressed(page, ids[0]);
    if (zoom !== 100) await page.addStyleTag({ content: `html{font-size:${zoom}%}` });
    await passButton(page).evaluate((e: HTMLElement) => e.click());
    await expect(box(page)).toBeVisible(WAIT);
    await barReady(page);
    await box(page).click();
    await page.keyboard.type('why A');
    const at = await middle(page, 'Save');
    const sent = writes(page);
    const press = () => ('hasTouch' in use ? page.touchscreen.tap(...at) : page.mouse.click(...at));
    await press();
    await page.waitForTimeout(200);
    await press();
    await page.waitForTimeout(1200);
    expect([sent.length, ...(await held(request, [ids[0]]))]).toEqual([1, 'done:why A']);
    await expect(bar(page)).toContainText('Reason saved.');
    await context.close();
  });
}

test.describe('a click that saves', () => {
  test.use({ viewport: DESK });
  /** Words typed on after the click: nothing is decided by them. */
  const typedOn = async (page: Page) => {
    await page.waitForTimeout(200);
    const after = writes(page);
    await page.keyboard.type('a pay jk so cz? /', { delay: 40 });
    await page.waitForTimeout(600);
    expect(after).toEqual([]);
    await expect(page.locator('[role="menu"], [role="dialog"], [data-chat]')).toHaveCount(0);
  };

  test('in the message and in the reason box: what is typed on decides nothing', async ({ page, request }) => {
    const ids = [await seed(request, 'Reason click A'), await seed(request, 'Reason click B')];
    await only(page, ids);
    await page.goto(`/?job=${ids[0]}`);
    await pressed(page, ids[0]);
    await page.keyboard.press('p');
    await expect(box(page)).toBeVisible();
    await barReady(page);
    await box(page).click();
    await page.keyboard.type('why A');
    await bar(page).getByRole('button', { name: 'Save' }).click();
    await typedOn(page);
    await page.goto(`/?job=${ids[0]}`);
    await jobBox(page).getByRole('button', { name: 'Change the reason' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' and more');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await typedOn(page);
    expect(await held(request, ids)).toEqual(['done:why A and more', 'ingested:']);
  });

  test('in the date box, its fields named on screen: what is typed on decides nothing', async ({ page, request }) => {
    const a = await due(request, 'Follow click');
    await only(page, [a]);
    await open(page, a);
    await followMenu(page);
    await page.getByRole('menuitem', { name: 'Pick a date…' }).click();
    const dialog = page.getByRole('dialog', { name: /^Follow up with/ });
    for (const label of ['Date', 'What to follow up on (optional)']) await expect(dialog.getByText(label, { exact: true })).toBeVisible();
    await dialog.getByLabel('What to follow up on (optional)').fill('ring them');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    await typedOn(page);
    expect(await follow(request, a)).toBe('2026-01-05|ring them');
  });

  test('a save sent again takes the failure away, keeps the words meanwhile, and says it worked', async ({ page, request }) => {
    const a = await seed(request, 'Reason retry A');
    await only(page, [a]);
    let fail = 2;
    await page.route('**/status/note', async (route) => {
      await new Promise((r) => setTimeout(r, 800));
      return fail-- > 0 ? route.fulfill({ status: 500, json: { message: 'No room on the disk.' } }) : route.continue();
    });
    await page.goto(`/?job=${a}`);
    await pressed(page, a);
    await page.keyboard.press('p');
    await expect(box(page)).toBeVisible();
    await page.waitForTimeout(400);
    await page.keyboard.press('r');
    await page.keyboard.type('third time');
    await page.keyboard.press('Enter');
    const retry = async () => {
      await expect(bar(page)).toContainText("Couldn't save the reason", WAIT);
      await saveHeld(page);
      await bar(page).getByRole('button', { name: 'Save' }).click();
      await expect(bar(page)).toContainText('Saving…');
      await expect(bar(page)).not.toContainText("Couldn't save");
      await expect(box(page)).toHaveValue('third time');
    };
    await retry();
    await retry();
    await expect(bar(page)).toContainText('Reason saved.', WAIT);
    expect(await held(request, [a])).toEqual(['done:third time']);
  });
});

/** The contrast between two colours as the browser computed them. */
const contrastOf = (a: string, b: string) => {
  const lum = (c: string) => { const [r, g, bl] = c.match(/[\d.]+/g)!.slice(0, 3).map(Number).map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
for (const scheme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
  test(`${scheme} ${width}: focus in the message's box shows, and the X stands in line with Undo and Save`, async ({ browser, request }) => {
    const a = await seed(request, `Reason ring ${scheme} ${width}`);
    const context = await browser.newContext({ ...(width === 390 ? PHONE : { viewport: DESK }), colorScheme: scheme });
    const page = await context.newPage();
    await only(page, [a]);
    await page.goto(`/?job=${a}`);
    await pressed(page, a);
    await passButton(page).click();
    await expect(box(page)).toBeVisible(WAIT);
    await barReady(page);
    await box(page).click();
    await page.keyboard.type('x');
    const ring = await box(page).evaluate((e) => { const c = getComputedStyle(e); return { style: c.outlineStyle, width: parseFloat(c.outlineWidth), color: c.outlineColor, bar: getComputedStyle(e.closest('[data-message-bar]')!).backgroundColor }; });
    expect([ring.style, ring.width >= 2]).toEqual(['solid', true]);
    // The colours may be oklab: painted, then read back as sRGB.
    const rgb = (c: string) => page.evaluate((c) => { const x = document.createElement('canvas').getContext('2d')!; x.fillStyle = c; x.fillRect(0, 0, 1, 1); return `rgb(${[...x.getImageData(0, 0, 1, 1).data].slice(0, 3)})`; }, c);
    expect(contrastOf(await rgb(ring.color), await rgb(ring.bar))).toBeGreaterThanOrEqual(3);
    const tops = await Promise.all([/^Undo/, 'Dismiss message'].map(async (name) => (await bar(page).getByRole('button', { name }).boundingBox())!.y));
    expect(tops[1]).toBe(tops[0]);
    // Save stands on the same line where the box does, or on its own row below.
    const save = (await bar(page).getByRole('button', { name: 'Save' }).boundingBox())!.y;
    expect(save === tops[0] || save > tops[0] + 30).toBe(true);
    await context.close();
  });
}

for (const [width, height] of [[390, 844], [844, 390]] as const) {
  test(`the date box and the reason box under fingers at ${width}x${height}: 44 px targets, 16 px text`, async ({ browser, request }) => {
    const a = await due(request, `Follow fingers ${width}`);
    const b = await seed(request, `Reason fingers ${width}`, 'done');
    const context = await browser.newContext({ ...PHONE, viewport: { width, height } });
    const page = await context.newPage();
    await only(page, [a, b]);
    const sizes = () => page.getByRole('dialog').last().evaluate((d) => [...d.querySelectorAll<HTMLElement>('input, textarea, [data-slot="dialog-footer"] button')].map((e) => [e.getBoundingClientRect().height >= 44, e.tagName === 'BUTTON' || parseFloat(getComputedStyle(e).fontSize) >= 16]));
    await open(page, a);
    await jobBox(page).getByRole('button', { name: /^More actions/ }).tap();
    await page.getByRole('menuitem', { name: /^Follow up/ }).tap();
    await page.getByRole('menuitem', { name: 'Pick a date…' }).tap();
    await expect(page.getByLabel('Date')).toBeVisible();
    await page.waitForTimeout(400);
    expect(await sizes()).toEqual(Array(4).fill([true, true]));
    await open(page, b);
    await jobBox(page).getByRole('button', { name: 'Add a reason' }).tap();
    await expect(page.getByRole('dialog').getByRole('textbox')).toBeVisible();
    await page.waitForTimeout(400);
    expect(await sizes()).toEqual(Array(3).fill([true, true]));
    await context.close();
  });
}

// A press on the text box always takes the cursor, however soon; every Save that is taken counts as typing.
const SENTENCE = 'salary too low, asks for onsite';
/** The message is that job's pass: the server has answered. */
const saysPassed = async (page: Page, request: APIRequestContext, id: number) => {
  const { company } = (await (await request.get(`/api/jobs/${id}`)).json()) as { company: string };
  await expect(bar(page)).toContainText(`Passed on ${company}`);
};
/** The middle of the message's box, the moment it is there. */
const boxAt = async (page: Page) => {
  const found = await page.waitForFunction(() => {
    const b = document.querySelector('[data-message-box]')?.getBoundingClientRect();
    return b?.width ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null;
  }, undefined, { polling: 5 });
  return { at: Date.now(), ...(await found.jsonValue())! };
};
for (const [what, use] of [['by mouse', { viewport: DESK }], ['by touch', PHONE]] as const) {
  const press = (page: Page, x: number, y: number) => ('hasTouch' in use ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  const passOn = (page: Page) => passButton(page).evaluate((e: HTMLElement) => e.click());

  for (const gap of [50, 150, 300]) {
    test(`${what}: the box pressed ${gap} ms after the message appears takes the words, and they decide nothing`, async ({ browser, request }) => {
      const ids = [await seed(request, `Reason soon ${what} ${gap} A`), await seed(request, `Reason soon ${what} ${gap} B`)];
      const context = await browser.newContext(use);
      const page = await context.newPage();
      await only(page, ids);
      await page.goto(`/?job=${ids[0]}`);
      await pressed(page, ids[0]);
      await passOn(page);
      const b = await boxAt(page);
      await page.waitForTimeout(Math.max(0, b.at + gap - Date.now()));
      const sent = writes(page);
      await press(page, b.x, b.y);
      await page.keyboard.type(SENTENCE, { delay: 40 });
      await expect(box(page)).toHaveValue(SENTENCE);
      await page.keyboard.press('Enter');
      await expect.poll(async () => held(request, ids)).toEqual([`done:${SENTENCE}`, 'ingested:']);
      expect(sent.length).toBe(1);
      await context.close();
    });
  }

  for (const gap of [100, 500]) {
    test(`${what}: the box pressed ${gap} ms after a Save takes the words, on the job just passed`, async ({ browser, request }) => {
      const ids = [await seed(request, `Reason after ${what} ${gap} A`), await seed(request, `Reason after ${what} ${gap} B`), await seed(request, `Reason after ${what} ${gap} C`)];
      const context = await browser.newContext(use);
      const page = await context.newPage();
      await only(page, ids);
      await page.goto(`/?job=${ids[0]}`);
      await pressed(page, ids[0]);
      await passOn(page);
      const b = await boxAt(page);
      await barReady(page);
      await press(page, b.x, b.y);
      await page.keyboard.type('why A');
      const s = (await bar(page).getByRole('button', { name: 'Save' }).boundingBox())!;
      const next = Number(await jobBox(page).locator('[data-job-view]').getAttribute('data-job-view'));
      const saved = Date.now();
      await press(page, s.x + s.width / 2, s.y + s.height / 2);
      await passOn(page);
      await saysPassed(page, request, next);
      const second = await boxAt(page);
      await page.waitForTimeout(Math.max(0, saved + gap - Date.now()));
      await press(page, second.x, second.y);
      await expect(box(page)).toBeFocused();
      await page.keyboard.type(SENTENCE, { delay: 40 });
      await page.keyboard.press('Enter');
      const third = ids.find((id) => id !== ids[0] && id !== next)!;
      await expect.poll(async () => held(request, [ids[0], next, third])).toEqual(['done:why A', `done:${SENTENCE}`, 'ingested:']);
      await context.close();
    });
  }
}

test.describe('a Save by the keyboard', () => {
  test.use({ viewport: DESK });
  for (const key of ['Enter', 'Space']) {
    test(`${key} on Save, reached by Tab, counts as typing: words typed on decide nothing`, async ({ page, request }) => {
      const ids = [await seed(request, `Reason tab ${key} A`), await seed(request, `Reason tab ${key} B`)];
      await only(page, ids);
      /** The Save pressed, then words typed on: nothing is decided by them. The Save's own request has left before the counting starts,
       * or a slow machine has it counted as one of the writes the words cause. */
      const quiet = async (press: () => Promise<void>) => {
        const sent = page.waitForRequest((r) => r.method() === 'PATCH' && new URL(r.url()).pathname.endsWith('/status/note'));
        await press();
        await sent;
        const after = writes(page);
        await page.keyboard.type('a pay jk so cz? /', { delay: 40 });
        await page.waitForTimeout(600);
        expect(after).toEqual([]);
        await expect(page.locator('[role="menu"], [role="dialog"], [data-chat]')).toHaveCount(0);
      };
      await page.goto(`/?job=${ids[0]}`);
      await pressed(page, ids[0]);
      await page.keyboard.press('p');
      await expect(box(page)).toBeVisible();
      await page.waitForTimeout(400);
      await page.keyboard.press('r');
      await page.keyboard.type('why A');
      await page.keyboard.press('Tab');
      await expect(bar(page).getByRole('button', { name: 'Save' })).toBeFocused();
      await quiet(() => page.keyboard.press(key));
      // The reason box, from the header.
      await page.waitForTimeout(1600);
      await page.goto(`/?job=${ids[0]}`);
      await jobBox(page).getByRole('button', { name: 'Change the reason' }).click();
      await page.keyboard.press('End');
      await page.keyboard.type(' more');
      const save = page.getByRole('dialog').getByRole('button', { name: 'Save' });
      for (let i = 0; i < 3 && !(await save.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press('Tab');
      await quiet(async () => {
        await page.keyboard.press(key);
        await expect(page.getByRole('dialog')).toHaveCount(0);
      });
      expect(await held(request, ids)).toEqual(['done:why A more', 'ingested:']);
    });
  }
});

test.describe('a save that fails, with more decisions after it', () => {
  test.use({ viewport: DESK });
  /** The first save is refused: after `ms` milliseconds, or when `gate` settles — a promise the test settles at the step it means, so
   * the refusal lands there however fast the machine is. */
  const failFirst = async (page: Page, ms: number | Promise<unknown>) => {
    let n = 0;
    await page.route('**/status/note', async (route) => {
      if (n++) return route.continue();
      await (typeof ms === 'number' ? new Promise((r) => setTimeout(r, ms)) : ms);
      return route.fulfill({ status: 500, json: { message: 'No room on the disk.' } });
    });
  };
  const passNext = async (page: Page, request: APIRequestContext) => {
    const open = () => jobBox(page).locator('[data-job-view]').getAttribute('data-job-view');
    const now = Number(await open());
    await page.keyboard.press('p');
    await expect.poll(open).not.toBe(String(now));
    await saysPassed(page, request, now);
    await page.waitForTimeout(400);
    return now;
  };

  test('the failure waits while another job holds the box: each word stays on its own job', async ({ page, request }) => {
    const ids = [await seed(request, 'Reason fails A'), await seed(request, 'Reason fails B'), await seed(request, 'Reason fails C'), await seed(request, 'Reason fails D')];
    await only(page, ids);
    // Refused when the third job's box is open: the failure then waits behind that message, at any speed.
    let refuse!: () => void;
    const gate = new Promise<void>((done) => { refuse = done; });
    await failFirst(page, gate);
    await page.goto(`/?job=${ids[0]}`);
    await pressed(page, ids[0]);
    const passed = [await passNext(page, request)];
    await page.keyboard.press('r');
    await page.keyboard.type('why A');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1600);
    passed.push(await passNext(page, request));
    await expect(box(page)).toHaveValue('');
    await page.keyboard.press('r');
    await page.keyboard.type('why B');
    await page.keyboard.press('Enter');
    await expect(bar(page)).not.toContainText("Couldn't save");
    await page.waitForTimeout(1600);
    passed.push(await passNext(page, request));
    // Answered before the next words are typed, so the failure is already waiting behind that message when they are sent.
    const refused = page.waitForResponse((r) => r.status() === 500 && new URL(r.url()).pathname.endsWith('/status/note'));
    refuse();
    await refused;
    await page.keyboard.press('r');
    await page.keyboard.type('why C');
    await page.keyboard.press('Enter');
    // Said in its turn, with its words, and sent again from there.
    await expect(bar(page)).toContainText('Reason saved.');
    await saveHeld(page);
    await bar(page).getByRole('button', { name: 'Dismiss message' }).click();
    await expect(bar(page)).toContainText("Couldn't save the reason", WAIT);
    await expect(box(page)).toHaveValue('why A');
    await saveHeld(page);
    await bar(page).getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => held(request, passed)).toEqual(['done:why A', 'done:why B', 'done:why C']);
  });

  test('sent again because a box opens, it leaves no "Saving…" behind', async ({ page, request }) => {
    const a = await seed(request, 'Reason resent A'), b = await seed(request, 'Reason resent B', 'done');
    await only(page, [a, b]);
    await failFirst(page, 30);
    await page.goto(`/?job=${a}`);
    await pressed(page, a);
    await page.keyboard.press('p');
    await expect(box(page)).toBeVisible();
    await page.waitForTimeout(400);
    await page.keyboard.press('r');
    await page.keyboard.type('why A');
    await page.keyboard.press('Enter');
    await expect(bar(page)).toContainText("Couldn't save the reason", WAIT);
    await page.evaluate((id) => { history.pushState({}, '', `/?job=${id}`); dispatchEvent(new PopStateEvent('popstate')); }, b);
    await jobBox(page).getByRole('button', { name: 'Add a reason' }).click();
    await expect.poll(async () => held(request, [a])).toEqual(['done:why A']);
    await page.keyboard.press('Escape');
    await expect(bar(page).filter({ hasText: 'Saving…' })).toHaveCount(0, { timeout: 2000 });
  });
});

test.describe('the words saved last for a job win', () => {
  test.use({ viewport: DESK });
  /** The first words sent are held `ms`, then refused or let through; later ones go straight. */
  const holdFirst = async (page: Page, url: string, ms: number, refused: boolean) => {
    let n = 0;
    await page.route(url, async (route) => {
      const r = route.request();
      const body = r.method() === 'PATCH' ? (r.postDataJSON() as { followUpOn?: string; note?: string; followUpReason?: string }) : {};
      if ((body.note === undefined && (body.followUpReason === undefined || body.followUpOn !== undefined)) || n++) return route.fallback();
      await new Promise((done) => setTimeout(done, ms));
      return refused ? route.fulfill({ status: 500, json: { message: 'No room on the disk.' } }) : route.fallback();
    });
  };
  const sayMine = async (page: Page, field: ReturnType<typeof box>) => {
    await expect(field).toBeVisible();
    await barReady(page);
    await field.fill('mine');
    await field.press('Enter');
    await saveHeld(page);
  };
  const cases = [['refused', 2500, true], ['slow', 4000, false]] as const;

  for (const [how, ms, refused] of cases) {
    test(`follow-up words, the earlier save ${how}: the later words stay, through a reload`, async ({ page, request }) => {
      const a = await due(request, `Follow later ${how}`);
      await only(page, [a]);
      await open(page, a);
      await holdFirst(page, `**/api/jobs/${a}`, ms, refused);
      await inWeek(page).click();
      await sayMine(page, words(page));
      await followMenu(page);
      await page.getByRole('menuitem', { name: 'Change the reason' }).click();
      const dialog = page.getByRole('dialog', { name: /^Follow up with/ });
      await dialog.getByLabel('What to follow up on (optional)').fill('later');
      await dialog.getByRole('button', { name: 'Save' }).click();
      await page.waitForTimeout(ms);
      await expect(dialog).toHaveCount(0);
      await page.reload();
      await pressed(page, a);
      await page.waitForTimeout(1000);
      expect(await follow(request, a)).toBe(`${await day(page, 7)}|later`);
    });

    test(`an ending's reason, the earlier save ${how}: the later words stay, through a reload`, async ({ page, request }) => {
      const a = await seed(request, `Reason later ${how}`);
      await only(page, [a]);
      await open(page, a);
      await holdFirst(page, '**/status/note', ms, refused);
      await passButton(page).click();
      await sayMine(page, box(page));
      // Back to the job just passed, without leaving the page.
      await page.evaluate((id) => { history.pushState({}, '', `/?job=${id}`); dispatchEvent(new PopStateEvent('popstate')); }, a);
      await pressed(page, a);
      await jobBox(page).getByRole('button', { name: /^(Add a|Change the) reason/ }).click();
      const dialog = page.getByRole('dialog', { name: /^Reason for/ });
      await dialog.getByRole('textbox', { name: 'Reason' }).fill('later');
      await dialog.getByRole('button', { name: 'Save' }).click();
      await page.waitForTimeout(ms);
      await expect(dialog).toHaveCount(0);
      await page.reload();
      await page.waitForTimeout(1500);
      expect(await held(request, [a])).toEqual(['done:later']);
    });
  }
});

// A refused save of words the person then saves another way, and the Undo of the message it takes the place of.
const refuseFirst = async (page: Page, id: number, ms: number) => {
  let n = 0;
  await page.route(`**/api/jobs/${id}`, async (route) => {
    const r = route.request();
    const body = r.method() === 'PATCH' ? (r.postDataJSON() as { followUpOn?: string; followUpReason?: string }) : {};
    if (body.followUpReason === undefined || body.followUpOn !== undefined || n++) return route.fallback();
    await new Promise((done) => setTimeout(done, ms));
    return route.fulfill({ status: 500, json: { message: 'No room on the disk.' } });
  });
};

for (const change of ['left as it is', 'with another day'] as const) {
  test(`refused follow-up words, then the date box saved ${change}: a reload sends nothing`, async ({ page, request }) => {
    const a = await due(request, `Follow replaced ${change}`, 'ring Sam');
    await only(page, [a]);
    await open(page, a);
    await refuseFirst(page, a, 500);
    await inWeek(page).click();
    await expect(words(page)).toBeVisible(WAIT);
    await barReady(page);
    await words(page).fill('mine');
    await words(page).press('Enter');
    await expect(bar(page)).toContainText("Couldn't save the follow-up reason", WAIT);
    await followMenu(page);
    await page.getByRole('menuitem', { name: 'Change the reason' }).click();
    const dialog = page.getByRole('dialog', { name: /^Follow up with/ });
    await expect(dialog.getByLabel('What to follow up on (optional)')).toHaveValue('ring Sam');
    if (change === 'with another day') await dialog.getByLabel('Date').fill(await day(page, 20));
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(bar(page)).toContainText("Couldn't save the follow-up reason");
    await page.waitForTimeout(500);
    const after = writes(page);
    await page.reload();
    await pressed(page, a);
    await page.waitForTimeout(1000);
    expect(after).toEqual([]);
    expect(await follow(request, a)).toBe(`${await day(page, change === 'with another day' ? 20 : 7)}|ring Sam`);
  });
}

test('at 390, the failure of the words leaves the day its Undo: it is back once the failure is closed', async ({ browser, request }) => {
  const a = await due(request, 'Follow covered');
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  await only(page, [a]);
  const before = await follow(request, a);
  await open(page, a);
  await refuseFirst(page, a, 800);
  await inWeek(page).tap();
  await expect(words(page)).toBeVisible(WAIT);
  await barReady(page);
  await words(page).tap();
  await page.keyboard.type('mine');
  await bar(page).getByRole('button', { name: 'Save' }).tap();
  await expect(bar(page)).toContainText("Couldn't save the follow-up reason", WAIT);
  await saveHeld(page);
  await bar(page).getByRole('button', { name: 'Dismiss message' }).tap();
  await expect(bar(page)).toContainText('Follow up with Follow covered');
  await barReady(page);
  await bar(page).getByRole('button', { name: /^Undo/ }).tap();
  await expect.poll(() => follow(request, a)).toBe(before);
  await context.close();
});

// The two boxes in this layout: every part of the message is on screen, on top, and not cut.
const parts = (page: Page) => page.locator('[data-message-bar]').evaluate((bar) => {
  const cut = (e: Element) => e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1;
  const bad: string[] = [];
  for (const e of [bar.querySelector('.flex-1'), ...bar.querySelectorAll('input, button')] as HTMLElement[]) {
    const name = e.getAttribute('aria-label') || e.textContent || e.tagName;
    const r = e.getBoundingClientRect();
    if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) bad.push(`off screen: ${name}`);
    if (![[r.x + 4, r.y + r.height / 2], [r.right - 4, r.y + r.height / 2], [r.x + r.width / 2, r.y + r.height / 2]].every(([x, y]) => e.contains(document.elementFromPoint(x, y)))) bad.push(`covered: ${name}`);
    if (e.tagName !== 'INPUT' && cut(e)) bad.push(`cut: ${name}`);
  }
  if (cut(bar)) bad.push('the bar scrolls');
  if (document.documentElement.scrollWidth > innerWidth) bad.push('sideways');
  return bad;
});
for (const [width, height] of [[390, 844], [844, 390], [900, 800], [1440, 900]] as const) {
  test(`${width}x${height}: the pass reason box and the follow-up box cover nothing and are not cut`, async ({ browser, request }, info) => {
    const phone = width < 900;
    const a = await seed(request, `Fits pass ${width}`);
    const b = await due(request, `Fits follow ${width}`);
    const context = await browser.newContext({ ...(phone ? PHONE : {}), viewport: { width, height } });
    const page = await context.newPage();
    await only(page, [a, b]);
    const press = (l: ReturnType<typeof inWeek>) => (phone ? l.tap() : l.click());
    for (const [id, act, field] of [[a, passButton(page), box(page)], [b, inWeek(page), words(page)]] as const) {
      await open(page, id);
      await press(act);
      await expect(field).toBeVisible(WAIT);
      await barReady(page);
      expect(await parts(page)).toEqual([]);
      await field.fill('A long reason that goes on past the width of a phone box, to be sure of it');
      await expect(bar(page).getByRole('button', { name: 'Save' })).toBeVisible();
      expect(await parts(page)).toEqual([]);
      await page.screenshot({ path: info.outputPath(`${id === a ? 'pass' : 'follow'}-${width}.png`) });
      await press(bar(page).getByRole('button', { name: 'Save' }));
      await saveHeld(page);
    }
    await context.close();
  });
}
