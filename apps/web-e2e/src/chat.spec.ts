import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { jobBox, touch, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The chat beside the job, against the real API with the fake chat model (`Fake reply about <company>: <question>`).
// Each test adds its own job, named so that no name contains another's. After, its jobs are archived (the tracker counts every job left to score).
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
const added: number[] = [];
test.afterAll(async ({ request }) => {
  for (const id of added) await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
});

async function seed(request: APIRequestContext, company: string, status?: 'applied') {
  const made = await request.post('/api/jobs/manual', { headers: H, data: { company, title: 'Engineer', description: `Company: ${company}\nBuild services.` } });
  expect(made.ok()).toBe(true);
  const { created: { id } } = (await made.json()) as { created: { id: number } };
  added.push(id);
  if (status) expect((await request.patch(`/api/jobs/${id}/status`, { headers: H, data: { status } })).ok()).toBe(true);
  return id;
}
const chatBtn = (page: Page, company: string) => page.getByRole('button', { name: new RegExp(`^Ask about ${company}(, |$)`) }).first();
const chat = (page: Page) => page.getByRole('region', { name: 'Chat' });
const heading = (page: Page, company: string) => chat(page).getByRole('heading', { name: new RegExp(`^Ask about ${company}`) });
const messages = (page: Page) => chat(page).getByRole('region', { name: 'Messages' });
const box = (page: Page) => chat(page).getByRole('textbox', { name: 'Message' });
const send = (page: Page) => chat(page).getByRole('button', { name: 'Send', exact: true });
const stop = (page: Page) => chat(page).getByRole('button', { name: 'Stop', exact: true });
const saved = (page: Page) => chat(page).locator('[data-side="assistant"]').getByRole('button', { name: 'Copy message' });
const row = (page: Page, id: number) => page.locator(`article[data-job-id="${id}"]`);
// Enter sends only once the chat is loaded and idle (before that it does nothing): Send is enabled then.
const ask = async (page: Page, text: string) => {
  await box(page).fill(text);
  await expect(send(page)).toBeEnabled(WAIT);
  await box(page).press('Enter');
};
const width = async (of: Locator) => Math.round((await of.boundingBox())!.width);
/** Holds this job's next question on its way to the server, so its answer arrives when the test says. */
async function held(page: Page, id: number) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  await page.route(`**/api/jobs/${id}/chat`, async (route) => {
    if (route.request().method() === 'POST') await gate;
    await route.continue();
  });
  return release;
}
/** The column the chat stands in. */
const column = (page: Page) => chat(page).locator('..');

test('a Board card opens the chat beside its job; the chat and the filled button survive a reload', async ({ page, request }) => {
  const id = await seed(request, 'Acme', 'applied');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?tab=board');
  await chatBtn(page, 'Acme').click();
  await expect(heading(page, 'Acme')).toBeVisible(WAIT);
  await expect(jobBox(page)).toBeVisible();
  await expect(box(page)).toBeFocused();
  await expect(page).toHaveURL(`/?tab=board&job=${id}&chat=${id}`);

  await ask(page, 'Why do you want to work at Acme?');
  const reply = messages(page).getByText('Fake reply about Acme: Why do you want to work at Acme?');
  await expect(reply).toHaveCount(1, WAIT);
  await expect(saved(page)).toBeVisible(WAIT); // saved, not streaming
  await expect(reply).toHaveCount(1); // the arriving answer must not stay beside the saved row

  await page.reload();
  await expect(chatBtn(page, 'Acme')).toHaveClass(/fill-accent/, WAIT); // filled: the job has a chat
  await expect(reply).toHaveCount(1, WAIT);
  await chat(page).getByRole('button', { name: 'Hide chat' }).click();
  await expect(chat(page)).toHaveCount(0);
  await expect(page).toHaveURL(`/?tab=board&job=${id}`);
});

test('the chat follows the open job, C opens it, Escape closes it and focus goes back', async ({ page, request }) => {
  const a = await seed(request, 'Birch Detail');
  const b = await seed(request, 'Birch Second');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?job=${a}`);
  await jobBox(page).getByRole('button', { name: 'Ask about Birch Detail' }).click();
  await expect(heading(page, 'Birch Detail')).toBeVisible(WAIT);
  await expect(jobBox(page).getByRole('button', { name: 'Ask about Birch Detail' })).toHaveAttribute('aria-pressed', 'true');
  await box(page).fill('half for the first');
  await row(page, b).click({ position: { x: 100, y: 20 } });
  await expect(heading(page, 'Birch Second')).toBeVisible();
  await expect(box(page)).toHaveValue('');
  await row(page, a).click({ position: { x: 100, y: 20 } });
  await expect(box(page)).toHaveValue('half for the first');
  await box(page).press('Escape');
  await expect(chat(page)).toHaveCount(0);
  await expect(page.locator(':focus')).not.toHaveCount(0);
  await row(page, a).focus();
  await page.keyboard.press('c');
  await expect(box(page)).toBeFocused();
  await chat(page).getByRole('button', { name: 'Hide chat' }).click();
  await expect(chat(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement !== document.body)).toBe(true);
});

test('the column is 360 px, its divider drags to 760 at most, a reload keeps it, arrows resize it', async ({ page, request }) => {
  const id = await seed(request, 'Cedar Divider');
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`/?job=${id}&chat=${id}`);
  await expect(heading(page, 'Cedar Divider')).toBeVisible(WAIT);
  expect(await width(column(page))).toBe(360);

  const sep = page.getByRole('separator', { name: 'Resize the chat' });
  const dragLeft = async (dx: number) => {
    const b = (await sep.boundingBox())!;
    const [x, y] = [b.x + b.width / 2, b.y + 200];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - dx, y, { steps: 10 });
    await page.mouse.up();
  };
  await dragLeft(200);
  expect(await width(column(page))).toBe(560);
  await dragLeft(600); // 1160 asked; the list and the job keep theirs
  expect(await width(column(page))).toBe(720); // 1600 - list 400 - job 480
  expect(await width(jobBox(page))).toBeGreaterThanOrEqual(479);

  await page.reload();
  await expect(heading(page, 'Cedar Divider')).toBeVisible(WAIT);
  expect(await width(column(page))).toBe(720);
  await sep.focus();
  await sep.press('ArrowRight');
  await expect.poll(() => width(column(page))).toBe(704);
});

test('widening the chat beside a Board job takes from the job, not the Board', async ({ page, request }) => {
  const id = await seed(request, 'Cedar Board', 'applied');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?tab=board&job=${id}&chat=${id}`);
  await expect(heading(page, 'Cedar Board')).toBeVisible(WAIT);
  const board = page.locator('[id$="-content-board"]');
  const [b0, j0] = [await width(board), await width(jobBox(page))];
  const sep = page.getByRole('separator', { name: 'Resize the chat' });
  await sep.focus();
  for (let i = 0; i < 5; i++) await sep.press('ArrowLeft');
  await expect.poll(() => width(column(page))).toBe(440);
  expect(await width(jobBox(page))).toBe(j0 - 80);
  expect(await width(board)).toBe(b0);
});

test('at 1280 the list steps aside with arrows in its place; at 900 the chat takes the job\'s place', async ({ page, request }) => {
  const a = await seed(request, 'Width Fir');
  await seed(request, 'Width Gum');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`/?job=${a}`);
  await jobBox(page).getByRole('button', { name: 'Ask about Width Fir' }).click();
  await expect(box(page)).toBeFocused();
  await expect(row(page, a)).toBeHidden();
  await expect(jobBox(page)).toBeVisible();
  await expect(jobBox(page).getByRole('button', { name: /^(Next|Previous) job$/ }).first()).toBeVisible();

  await page.setViewportSize({ width: 900, height: 700 });
  await expect(jobBox(page)).toBeHidden();
  await expect(row(page, a)).toBeVisible();
  await chat(page).getByRole('button', { name: 'Back to the job' }).click();
  await expect(chat(page)).toHaveCount(0);
  await expect(jobBox(page)).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 900 });
  await chatBtn(page, 'Width Fir').click();
  await expect(row(page, a)).toBeVisible();
  expect(await width(column(page))).toBe(360);
});

test('Stop ends a slow answer with "Stopped.", keeps what was written and leaves the box ready', async ({ page, request }) => {
  await seed(request, 'Delta Halt');
  await page.goto('/');
  await chatBtn(page, 'Delta Halt').click();
  await ask(page, 'FAKE-SLOW');
  await stop(page).click();
  await expect(chat(page).getByText('Stopped.')).toBeVisible({ timeout: 3000 });
  await expect(stop(page)).toHaveCount(0);
  await expect(box(page)).toBeFocused();
  await box(page).fill('again');
  await expect(send(page)).toBeEnabled(WAIT);
});

test('an answer goes on while another job is open and across pages; the row says so and Open brings it', async ({ page, request }) => {
  const a = await seed(request, 'Elm Slow');
  const b = await seed(request, 'Elm Other');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?job=${a}`);
  const release = await held(page, a);
  await jobBox(page).getByRole('button', { name: 'Ask about Elm Slow' }).click();
  await ask(page, 'held one');
  await expect(stop(page)).toBeVisible();
  await row(page, b).click({ position: { x: 100, y: 20 } });
  await expect(heading(page, 'Elm Other')).toBeVisible();
  await expect(chatBtn(page, 'Elm Slow')).toHaveAttribute('aria-label', /writing an answer/);
  // A second job answers meanwhile, into its own chat.
  await ask(page, 'quick one');
  await expect(messages(page).getByText('Fake reply about Elm Other: quick one')).toBeVisible(WAIT);
  await expect(saved(page)).toBeVisible(WAIT);
  await expect(stop(page)).toHaveCount(0);
  await page.getByRole('tab', { name: 'Activity' }).click();
  await expect(chat(page)).toHaveCount(0);
  release();
  await expect(page.locator('[data-message-bar]')).toContainText('Answer ready about Elm Slow', WAIT);
  await page.waitForTimeout(400); // a press as the bar appears was aimed at what stood there
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(heading(page, 'Elm Slow')).toBeVisible();
  await expect(messages(page).getByText('Fake reply about Elm Slow: held one')).toBeVisible(WAIT);
  await expect(chatBtn(page, 'Elm Slow')).not.toHaveAttribute('aria-label', /ready|writing/);
});

test('a failed answer says so and offers Try again; Clear asks first', async ({ page, request }) => {
  await seed(request, 'Echo Error');
  await page.goto('/');
  await chatBtn(page, 'Echo Error').click();
  await ask(page, 'FAKE-FAIL');
  await expect(chat(page).getByText("Couldn't get an answer.")).toBeVisible(WAIT);
  await expect(chat(page).getByRole('button', { name: 'Try again' })).toBeVisible();
  await chat(page).getByRole('button', { name: 'Chat options' }).click();
  await page.getByRole('menuitem', { name: 'Clear this chat...' }).click();
  await page.getByRole('button', { name: 'Keep it' }).click();
  await expect(chat(page).getByText("Couldn't get an answer.")).toBeVisible();
  await chat(page).getByRole('button', { name: 'Chat options' }).click();
  await page.getByRole('menuitem', { name: 'Clear this chat...' }).click();
  await page.getByRole('button', { name: 'Clear chat' }).click();
  await expect(chat(page).getByText('Ask anything about this job')).toBeVisible(WAIT);
});

test('a reader who scrolled up is not moved by the text that arrives, and keeps the selection', async ({ page, request }) => {
  const id = await seed(request, 'Holly Scroll');
  await page.setViewportSize({ width: 1280, height: 480 });
  await page.goto(`/?job=${id}&chat=${id}`);
  for (let i = 0; i < 3; i++) {
    await ask(page, `question ${i} ${'with many words '.repeat(12)}`);
    await expect(saved(page)).toHaveCount(i + 1, WAIT);
  }
  const list = chat(page).getByRole('region', { name: 'Messages' });
  const release = await held(page, id);
  await ask(page, `the last one ${'with many words '.repeat(12)}`);
  await expect(stop(page)).toBeVisible();
  await list.evaluate((e) => { e.scrollTop = 0; });
  await chat(page).getByText('question 0', { exact: false }).first().selectText();
  const picked = await page.evaluate(() => getSelection()!.toString());
  release();
  await expect(chat(page).locator('[data-answer]')).toHaveCount(4, WAIT);
  await expect(stop(page)).toHaveCount(0, WAIT);
  expect(await list.evaluate((e) => e.scrollTop)).toBe(0);
  expect(await page.evaluate(() => getSelection()!.toString())).toBe(picked);
});

test.describe('on a phone, by touch', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('the chat is a page over the job: Back and browser Back step to the job, then the list; the answer is there on return', async ({ page, request }) => {
    const id = await seed(request, 'Fern Phone');
    await page.goto('/');
    await chatBtn(page, 'Fern Phone').tap();
    await expect(heading(page, 'Fern Phone')).toBeVisible(WAIT);
    await expect(page).toHaveURL(`/?job=${id}&chat=${id}`);
    expect(await width(chat(page))).toBe(390);
    await box(page).fill('hello phone');
    await send(page).tap();
    await expect(messages(page).getByText('Fake reply about Fern Phone: hello phone')).toHaveCount(1, WAIT);
    await box(page).fill('FAKE-SLOW');
    // Send takes no finger for 0.5 s after an answer ends (it may have been aimed at Stop, which stood there): a person reads first.
    await expect(send(page)).toBeEnabled(WAIT);
    await page.waitForTimeout(600);
    await send(page).tap();
    await expect(stop(page)).toBeVisible(WAIT);
    await chat(page).getByRole('button', { name: 'Back to the job' }).tap();
    await expect(chat(page)).toHaveCount(0);
    await expect(page).toHaveURL(`/?job=${id}`);
    await expect(jobBox(page)).toBeVisible();
    await jobBox(page).getByRole('button', { name: 'Ask about Fern Phone' }).tap();
    await expect(stop(page)).toBeVisible();
    await stop(page).tap();
    await expect(chat(page).getByText('Stopped.')).toBeVisible({ timeout: 3000 });
    await page.goBack();
    await expect(chat(page)).toHaveCount(0);
    await expect(page).toHaveURL(`/?job=${id}`);
    await page.goBack();
    await expect(page).toHaveURL('/');
    // Back with the chat's menu open closes the menu only.
    await chatBtn(page, 'Fern Phone').tap();
    await chat(page).getByRole('button', { name: 'Chat options' }).tap();
    await expect(page.getByRole('menu')).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(chat(page)).toBeVisible();
    await expect(page).toHaveURL(`/?job=${id}&chat=${id}`);
    await chat(page).getByRole('button', { name: 'Back to the job' }).tap();
    await expect(page).toHaveURL(`/?job=${id}`);
    await page.goBack();
    await expect(page).toHaveURL('/');
    // From the job's row again: a swipe over the messages scrolls them, not the page.
    await chatBtn(page, 'Fern Phone').tap();
    await expect(chat(page)).toBeVisible();
    const finger = await touch(page);
    await finger(chat(page).getByRole('region', { name: 'Messages' }), 0.5, 0, 120);
    await expect(chat(page)).toBeVisible();
  });
});

for (const [size, use] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone with a keyboard', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]] as const) {
  test(`${size}: letters typed for the chat go into the question box and decide nothing`, async ({ browser, request }) => {
    const company = `Juniper ${size.split(' ')[0]}`;
    const id = await seed(request, company);
    const context = await browser.newContext(use);
    const page = await context.newPage();
    const phone = size !== 'desktop';
    const press = (of: Locator) => (phone ? of.tap() : of.click());
    await page.goto(`/?job=${id}&chat=${id}`);
    await ask(page, 'pay');
    await expect(saved(page)).toBeVisible(WAIT);
    const reply = messages(page).getByText(`Fake reply about ${company}: pay`);
    const status = async () => ((await (await request.get(`/api/jobs/${id}`)).json()) as { status: string }).status;

    // A selection in an answer, a press on the empty space above, then Copy: each followed by typing.
    const from = [
      async () => { const b = (await reply.boundingBox())!; await page.mouse.move(b.x + 2, b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(b.x + 90, b.y + b.height / 2, { steps: 4 }); await page.mouse.up(); },
      async () => press(chat(page).locator('[data-chat-title]')),
      async () => press(saved(page)),
    ];
    for (const go of from) {
      await box(page).fill('');
      await box(page).evaluate((e) => (e as HTMLElement).blur());
      await go();
      await expect(box(page)).not.toBeFocused();
      await page.keyboard.type('pass as is?', { delay: 40 });
      await expect(box(page)).toBeFocused();
      await expect(box(page)).toHaveValue('pass as is?');
    }
    await page.waitForTimeout(500);
    expect(await status()).toBe('ingested');
    await context.close();
  });
}

for (const [size, use] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]] as const) {
  test(`${size}: a link to a deleted job's chat shows one notice with one button, and it leaves`, async ({ browser }) => {
    const context = await browser.newContext(use);
    const page = await context.newPage();
    await page.goto('/?chat=999999');
    const notice = page.getByRole('heading', { name: "This job isn't here any more" });
    await expect(notice).toHaveCount(1, WAIT);
    const close = page.getByRole('button', { name: /^(Close|Back to)/ });
    await expect(close).toHaveCount(1);
    await (size === 'phone' ? close.tap() : close.click());
    await expect(notice).toHaveCount(0);
    await expect(page).toHaveURL('/');
    await context.close();
  });
}

const SENTENCES = ['can I apply here as a contractor?', 'pay seems low?', 'so what about /remote?', ' is it ok'];
const SIZES = [['1440', { viewport: { width: 1440, height: 900 } }], ['900', { viewport: { width: 900, height: 700 } }], ['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]] as const;
for (const [size, use] of SIZES) {
  // Not at 900: it went red for nothing that 1440 or the phone did not (the breaks of typed.spec's WAYS).
  if (size !== '900') test(`${size}: with a chat on screen, whole sentences typed from anywhere stay in the box and decide nothing`, async ({ browser, request }) => {
    test.setTimeout(240_000);
    const company = `Larch ${size}`;
    const id = await seed(request, company);
    const context = await browser.newContext(use);
    const page = await context.newPage();
    const writes: string[] = [];
    const phone = size === 'phone';
    const press = (of: Locator) => (phone ? of.tap() : of.click());
    const at = (x: number, y: number) => (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    await page.goto(`/?job=${id}&chat=${id}`);
    await ask(page, 'pay');
    await expect(saved(page)).toBeVisible(WAIT);
    const job = async () => (await request.get(`/api/jobs/${id}`)).json() as Promise<{ status: string }>;
    const before = await job();
    page.on('request', (r) => { if (r.method() !== 'GET' && !/viewed|wake-seen|\/chat$/.test(r.url())) writes.push(`${r.method()} ${r.url()}`); });
    const reload = async () => { await page.reload(); await expect(saved(page)).toBeVisible(WAIT); };
    const blur = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const menu = async () => { await press(chat(page).getByRole('button', { name: 'Chat options' })); await expect(page.getByRole('menu')).toBeVisible(); };
    const clearBox = async () => { await menu(); await press(page.getByRole('menuitem', { name: /^Clear this chat/ })); await expect(page.getByRole('dialog')).toBeVisible(); };
    const messagesBox = async () => (await messages(page).boundingBox())!;
    // The five places that broke it before.
    const from: [string, () => Promise<unknown>][] = [
      ['a press at the left edge of the chat', async () => { const b = await messagesBox(); await at(b.x + 1, b.y + b.height / 2); }],
      ['a reload', reload],
      ['a link', async () => { await page.goto(`/?job=${id}&chat=${id}`); await expect(saved(page)).toBeVisible(WAIT); }],
      // A touch screen has no right press: a tap outside the menu.
      ['a press outside the menu', async () => { const b = await messagesBox(); await menu(); await (phone ? page.touchscreen.tap(b.x + 20, b.y + b.height - 15) : page.mouse.click(b.x + 20, b.y + b.height - 15, { button: 'right' })); await expect(page.getByRole('menu')).toHaveCount(0); // A tap's closed menu gives focus back to its button a moment later (a Space typed before that would open it again), and the tap itself may then move it to the messages.
        if (phone) await expect(chat(page).locator('[aria-label="Chat options"]:focus, [aria-label="Messages"]:focus')).toHaveCount(1); }],
      ['the Clear box closed by Escape', async () => { await clearBox(); await page.keyboard.press('Escape'); }],
      ['the Clear box closed by its button', async () => { await clearBox(); await press(page.getByRole('button', { name: 'Keep it' })); }],
      ['nothing', blur],
      ['a link in the chat bar', () => chat(page).getByRole('button', { name: /^Uses/ }).focus()],
    ];
    if (size === '1440') from.push(
      ['the resize handle, dragged', async () => { const b = (await page.getByRole('separator', { name: /Resize the chat/ }).boundingBox())!; await page.mouse.move(b.x + 6, b.y + 300); await page.mouse.down(); await page.mouse.move(b.x - 60, b.y + 300, { steps: 4 }); await page.mouse.up(); }],
      ['the Pass button', () => jobBox(page).getByRole('button', { name: 'Pass', exact: true }).focus()],
      ['a row', () => row(page, id).focus()],
      ['a link in the job', () => jobBox(page).getByRole('link').or(jobBox(page).locator('[data-job-title]')).first().focus()],
    );
    const sweep = async (where: string, go: () => Promise<unknown>) => {
      for (const sentence of SENTENCES) {
        await box(page).fill('');
        await blur();
        await go();
        // A space first on a control is that control's own key (press, scroll).
        if (sentence.startsWith(' ') && await page.evaluate(() => !!document.activeElement?.matches('button, a, [role="button"], [role="region"]'))) continue;
        await page.keyboard.type(sentence, { delay: 15 });
        await expect(box(page), `${where}: ${sentence}`).toHaveValue(sentence);
      }
      expect(writes, where).toEqual([]);
      expect(await job(), where).toEqual(before);
    };
    for (const [where, go] of from) await sweep(where, go);
    // " pay" and Enter from the menu's button: no entry is picked by its letters, and the first entry decides nothing.
    await box(page).fill('');
    await menu();
    await page.keyboard.press('Escape');
    await expect(chat(page).getByRole('button', { name: 'Chat options' })).toBeFocused();
    await page.keyboard.type(' pay', { delay: 70 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(600);
    expect(writes).toEqual([]);
    expect(await job()).toEqual(before);
    // An answer arriving in mid-sentence.
    await page.goto(`/?job=${id}&chat=${id}`);
    const release = await held(page, id);
    await ask(page, 'slow one');
    await blur();
    await page.keyboard.type('can I apply, ', { delay: 15 });
    release();
    await page.keyboard.type('or pass?', { delay: 120 });
    await expect(box(page)).toHaveValue('can I apply, or pass?');
    expect(writes).toEqual([]);
    expect(await job()).toEqual(before);
    await context.close();
  });

  test(`${size}: the shortcuts are back at once after the chat's close button and Escape, and within 1.5 s after Back`, async ({ browser, request }) => {
    const id = await seed(request, `Quince ${size}`);
    const context = await browser.newContext(use);
    const page = await context.newPage();
    const phone = size === 'phone';
    const press = (of: Locator) => (phone ? of.tap() : of.click());
    await page.goto(`/?job=${id}`);
    const open = async () => {
      await press(jobBox(page).getByRole('button', { name: `Ask about Quince ${size}` }));
      await expect(box(page)).toBeFocused(WAIT);
      if (size === '1440') await expect(jobBox(page).locator('kbd')).toHaveCount(0);
      await page.keyboard.type('pay');
    };
    const list = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    const works = async () => {
      await page.keyboard.press('?');
      await expect(list).toBeVisible({ timeout: 1000 });
      await page.keyboard.press('Escape');
      await expect(list).toHaveCount(0);
      await expect(chat(page)).toHaveCount(0);
    };
    await open();
    await press(chat(page).getByRole('button', { name: size === '1440' ? 'Hide chat' : 'Back to the job' }));
    await works();
    await open();
    await box(page).press('Escape');
    await works();
    await open();
    await page.goBack();
    await expect(chat(page)).toHaveCount(0);
    // Past the 1.5 s, not on it: the wait starts when the chat goes, and the two clocks round apart by a millisecond.
    await page.waitForTimeout(1600);
    await page.keyboard.press('p');
    await expect.poll(async () => ((await (await request.get(`/api/jobs/${id}`)).json()) as { status: string }).status, WAIT).toBe('done');
    await context.close();
  });
}

/** Six essay questions on a run of this job, answered in the browser. */
async function essays(page: Page, id: number, n: number) {
  const questions = Array.from({ length: n }, (_, i) => ({ fieldId: `q${i}`, label: `Why do you want to work here, part ${i}, in a few sentences?`, kind: 'essay', options: [], required: true, reason: 'required', context: null, draft: null, rememberable: false, placeholder: null, lookups: 0, folders: [] }));
  const run = { id: 7, jobId: id, company: 'x', title: 'Engineer', score: 7, state: 'waiting', reason: null, turn: 'question', pos: null, filled: false, line: '', startedAt: new Date().toISOString(), endedAt: null, jobBack: false, control: 'agent', steps: [], questions, drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1, appliedBefore: null, savedResume: null };
  await page.route('**/api/apply', (r) => r.fulfill({ json: { now: run, queue: [], finished: [], paused: false, enabled: true, needsYou: 1 } }));
  await page.route('**/api/apply/runs/7', (r) => r.fulfill({ json: run }));
  await page.route(`**/api/jobs/${id}`, async (r) => { const got = await r.fetch(); await r.fulfill({ response: got, json: { ...(await got.json()), applying: { runId: 7, state: 'waiting' } } }); });
}

for (const [name, width, height, text, n] of [['844x390', 844, 390, 100, 6], ['844x390 large text, one chip', 844, 390, 200, 1], ['844x390 large text', 844, 390, 200, 6], ['390x844 large text', 390, 844, 200, 6]] as const) {
  test(`essay chips at ${name}: one row, Send on screen, two lines of messages, one scroll bar`, async ({ browser, request }) => {
    const id = await seed(request, `Rowan ${width} ${text} ${n}`);
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await essays(page, id, n);
    await page.addInitScript((size) => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = `${size}%`; }), text);
    await page.goto(`/?job=${id}&chat=${id}`);
    await ask(page, 'pay');
    await expect(saved(page)).toBeAttached(WAIT);
    await expect(chat(page).getByRole('button', { name: /^Ask about:/ })).toHaveCount(n);
    await expect(send(page)).toBeAttached(WAIT); // Stop stands there until the answer has ended
    const got = await page.evaluate(() => {
      const c = document.querySelector('[data-chat]')!;
      const send = c.querySelector('[aria-label="Send"]')!;
      const s = send.getBoundingClientRect();
      const m = c.querySelector('[role="region"]')!;
      const seen = Math.min(m.getBoundingClientRect().bottom, c.querySelector('.sticky')!.getBoundingClientRect().top) - Math.max(0, m.getBoundingClientRect().top);
      const chips = [...c.querySelectorAll('button')].filter((b) => b.textContent!.startsWith('Ask about:')).map((b) => b.getBoundingClientRect());
      return {
        send: s.bottom <= innerHeight + 0.5 && send.contains(document.elementFromPoint(s.x + s.width / 2, s.y + s.height / 2)),
        lines: seen / parseFloat(getComputedStyle(m).lineHeight),
        bars: [c, ...c.querySelectorAll('*:not(textarea)')].filter((e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY) && !e.matches('.sr-only')).length,
        rows: new Set(chips.map((r) => Math.round(r.top))).size,
        low: Math.min(...chips.map((r) => r.height)),
      };
    });
    expect([got.send, got.rows, got.bars <= 1, got.low >= 44], JSON.stringify(got)).toEqual([true, 1, true, true]);
    expect(got.lines, JSON.stringify(got)).toBeGreaterThanOrEqual(2);
    await context.close();
  });
}

// A sentence still being typed when Back takes the chat away: however long it is, none of it is a shortcut.
for (const [size, use] of SIZES.filter(([s]) => s !== '900')) {
  test(`${size}: a sentence typed on after Back decides nothing; the shortcuts return after 1.5 s of silence, or at a press`, async ({ browser, request }) => {
    const company = `Umber ${size}`;
    const id = await seed(request, company);
    const context = await browser.newContext(use);
    const page = await context.newPage();
    const press = (of: Locator) => (size === 'phone' ? of.tap() : of.click());
    const job = async () => (await request.get(`/api/jobs/${id}`)).json() as Promise<{ status: string }>;
    const writes: string[] = [];
    await page.goto(`/?job=${id}`);
    const leave = async () => {
      await press(jobBox(page).getByRole('button', { name: `Ask about ${company}` }));
      await expect(box(page)).toBeFocused(WAIT);
      await page.keyboard.type('so ');
      await page.goBack();
      await expect(chat(page)).toHaveCount(0);
    };
    const before = await job();
    page.on('request', (r) => { if (r.method() !== 'GET' && !/viewed|wake-seen/.test(r.url())) writes.push(`${r.method()} ${r.url()}`); });
    await leave();
    await page.keyboard.type('pass as is, a solid offer? pay so so, apply or not, ok jazz?', { delay: 120 });
    await page.waitForTimeout(300);
    expect(writes).toEqual([]);
    expect((await job()).status).toBe(before.status); // "viewed" is all that may change
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.waitForTimeout(1300);
    await page.keyboard.press('?');
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible({ timeout: 1000 });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // A press elsewhere: the person has turned to something else.
    await leave();
    await page.keyboard.type('pa');
    await press(jobBox(page).locator('[data-job-title]'));
    await page.keyboard.press('p');
    await expect.poll(async () => (await job()).status, { timeout: 5000 }).toBe('done');
    await context.close();
  });
}

test('closing the chat opened with C from the Pass button leaves focus on the heading: Enter decides nothing', async ({ page, request }) => {
  const id = await seed(request, 'Vetch Enter');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?job=${id}`);
  const writes: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && !/viewed|wake-seen/.test(r.url())) writes.push(`${r.method()} ${r.url()}`); });
  for (const close of ['Escape', 'the X', 'Back']) {
    await jobBox(page).getByRole('button', { name: 'Pass', exact: true }).focus();
    await page.keyboard.press('c');
    await expect(box(page)).toBeFocused(WAIT);
    if (close === 'Escape') await page.keyboard.press('Escape');
    else if (close === 'Back') await page.goBack();
    else await chat(page).getByRole('button', { name: 'Hide chat' }).click();
    await expect(chat(page)).toHaveCount(0);
    await expect(jobBox(page).locator('[data-job-title]'), close).toBeFocused();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    expect(writes, close).toEqual([]);
  }
});

test('at 900, after Back out of the chat, P decides the job as A does', async ({ page, request }) => {
  const id = await seed(request, 'Sorrel Back');
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(`/?job=${id}`);
  await jobBox(page).getByRole('button', { name: 'Ask about Sorrel Back' }).click();
  await expect(box(page)).toBeFocused(WAIT);
  await page.goBack();
  await expect(chat(page)).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Open job' })).toBeFocused();
  await page.waitForTimeout(1500); // the box went by itself with the caret in it
  await page.keyboard.press('p');
  await expect.poll(async () => ((await (await request.get(`/api/jobs/${id}`)).json()) as { status: string }).status, WAIT).toBe('done');
});

// The reply has not begun when the browser loses the request: only the chat's rows say whether the server has the question.
for (const has of [true, false]) {
  test(`a send lost before the first word, the server ${has ? 'has' : 'lacks'} the question: ${has ? 'the box stays empty' : 'the question is back in the box'}`, async ({ page, request }) => {
    const company = `Teak ${has ? 'Stored' : 'Never'}`;
    const id = await seed(request, company);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/?job=${id}&chat=${id}`);
    await expect(box(page)).toBeVisible(WAIT);
    const rows = async () => ((await (await request.get(`/api/jobs/${id}/chat`)).json()) as { messages: { role: string }[] }).messages;
    await page.route(`**/api/jobs/${id}/chat`, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      if (has) {
        void request.post(`/api/jobs/${id}/chat`, { headers: H, data: route.request().postDataJSON() }).catch(() => undefined);
        await expect.poll(async () => (await rows()).length, WAIT).toBeGreaterThan(0);
      }
      return route.abort('connectionfailed');
    });
    await ask(page, 'FAKE-SLOW once');
    await expect(page.locator('[data-message-bar]')).toContainText("Couldn't send that.", WAIT);
    if (has) {
      await expect(stop(page)).toBeVisible(WAIT);
      await expect(box(page)).toHaveValue('');
      await stop(page).click();
      await expect(send(page)).toBeVisible(WAIT);
      await page.waitForTimeout(2500);
      await expect(box(page)).toHaveValue('');
      expect((await rows()).filter((m) => m.role === 'user')).toHaveLength(1);
    } else {
      await expect(box(page)).toHaveValue('FAKE-SLOW once', WAIT);
      expect(await rows()).toHaveLength(0);
    }
  });
}

// The focus leaves the chat in the middle of a sentence: the rest of it must decide nothing.
test('a sentence that goes on after the chat has lost the focus decides nothing', async ({ page, request }) => {
  const id = await seed(request, 'Hornbeam');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?job=${id}`);
  const writes: string[] = [];
  const opened = () => jobBox(page).getByRole('button', { name: 'Ask about Hornbeam' });
  await opened().click();
  await expect(box(page)).toBeFocused(WAIT);
  page.on('request', (r) => { if (r.method() !== 'GET' && !/viewed|wake-seen|\/chat$/.test(r.url())) writes.push(`${r.method()} ${r.url()}`); });
  const rest = async (how: string) => {
    // A space first on a button is the button's own key.
    const onButton = await page.evaluate(() => !!document.activeElement?.matches('button'));
    await page.keyboard.type(`${onButton ? '' : ' '}pass as is, a solid offer?`, { delay: 15 });
    await page.waitForTimeout(600);
    expect(writes, how).toEqual([]);
    await expect(page.getByRole('dialog'), how).toHaveCount(0);
  };
  // The app puts the focus elsewhere: on nothing, on the job's heading, on a job button, on a row.
  for (const [how, to] of [['on nothing', null], ['the job heading', jobBox(page).getByRole('heading').first()], ['the job button', opened()], ['a row', row(page, id)]] as const) {
    await box(page).fill('can');
    if (to) await to.focus();
    else await box(page).evaluate((e) => (e as HTMLElement).blur());
    await rest(`focus moved by the app, ${how}`);
  }
  // The answer arrives while the focus is on Stop, which goes.
  const release = await held(page, id);
  await ask(page, 'slow one');
  await stop(page).focus();
  release();
  await expect(saved(page)).toBeVisible(WAIT);
  await rest('the Stop button went');
  // A message's Open, then on typing: the other job's chat has the box.
  const other = await seed(request, 'Ironwood');
  await page.reload();
  const later = await held(page, id);
  await ask(page, 'one more');
  await row(page, other).getByRole('button', { name: /^Ask about Ironwood/ }).click();
  await expect(heading(page, 'Ironwood')).toBeVisible(WAIT);
  later();
  await expect(page.getByRole('button', { name: 'Open', exact: true })).toBeVisible(WAIT);
  await page.waitForTimeout(400); // a press on a message that has just appeared is ignored
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(heading(page, 'Hornbeam')).toBeVisible(WAIT);
  await rest('a message was opened');
  await expect(box(page)).toHaveValue(/pass as is, a solid offer\?$/);
  // The chat goes by itself (Back), leaving the focus on what opened it.
  await box(page).fill('can');
  await page.goBack();
  await expect(chat(page)).toHaveCount(0);
  await rest('the chat closed by itself');
  // A moment later the shortcuts are the person's again.
  await page.waitForTimeout(1500);
  await jobBox(page).getByRole('heading').first().click();
  await page.keyboard.press('p');
  await expect.poll(() => writes.length, WAIT).toBeGreaterThan(0);
});

// The connection, not the server: the browser gets a cut-off reply and loses the chat's reads for a moment, while the server answers.
test('a lost connection: the open chat waits for the answer and shows it, with no Retry', async ({ page, request }) => {
  const id = await seed(request, 'Juniperus Lost');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?job=${id}&chat=${id}`);
  await expect(box(page)).toBeVisible(WAIT);
  let down = 0;
  await page.route(`**/api/jobs/${id}/chat`, async (route) => {
    if (route.request().method() === 'POST') {
      await request.post(`/api/jobs/${id}/chat`, { headers: H, data: route.request().postDataJSON() });
      down = Date.now() + 2500;
      return route.fulfill({ status: 200, contentType: 'text/plain', body: 'Fake re' });
    }
    return Date.now() < down ? route.abort('connectionfailed') : route.continue();
  });
  await ask(page, 'lost?');
  await expect(messages(page).getByText('Fake reply about Juniperus Lost: lost?')).toBeVisible(WAIT);
  await expect(chat(page).getByRole('button', { name: 'Retry' })).toHaveCount(0);
});

test('a server gone in mid-answer: the question is marked as not answered and said, also after leaving', async ({ page, request }) => {
  const id = await seed(request, 'Kapok Gone');
  const other = await seed(request, 'Linden Other');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?job=${id}&chat=${id}`);
  await expect(box(page)).toBeVisible(WAIT);
  let asked = false, release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  // What a restarted server holds: the question, no answer, nothing coming.
  await page.route(`**/api/jobs/${id}/chat`, async (route) => {
    if (route.request().method() === 'POST') { await gate; asked = true; return route.fulfill({ status: 200, contentType: 'text/plain', body: 'Fa' }); }
    const rows = asked ? [{ id: 1, role: 'user', text: 'still there?', outcome: null, error: null, at: new Date().toISOString() }] : [];
    return route.fulfill({ json: { messages: rows, busy: false, sources: [] } });
  });
  await ask(page, 'still there?');
  await row(page, other).getByRole('button', { name: /^Ask about Linden Other/ }).click();
  await expect(heading(page, 'Linden Other')).toBeVisible(WAIT);
  release();
  await expect(page.locator('[data-message-bar]')).toContainText('No answer about Kapok Gone. The question is kept.', WAIT);
  const marked = row(page, id).getByRole('button', { name: 'Ask about Kapok Gone, answer failed' });
  await expect(marked).toBeVisible();
  await marked.click();
  await expect(messages(page).getByText('No answer came back.')).toBeVisible(WAIT);
  await expect(chat(page).getByRole('button', { name: 'Try again' })).toBeVisible();
});

test('a question that did not get through is back in its box after a reload', async ({ page, request }) => {
  const id = await seed(request, 'Magnolia Kept');
  const other = await seed(request, 'Nutmeg Other');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?job=${id}&chat=${id}`);
  await expect(box(page)).toBeVisible(WAIT);
  // Not yet read by the server when the page is reloaded.
  await held(page, id);
  await ask(page, 'unread question');
  await page.reload();
  await expect(box(page)).toHaveValue('unread question', WAIT);
  await page.unroute(`**/api/jobs/${id}/chat`);
  await box(page).fill('');
  // Refused while another job's chat is on screen.
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  await page.route(`**/api/jobs/${id}/chat`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await gate;
    return route.fulfill({ status: 409, json: { message: 'A reply is still coming.' } });
  });
  await ask(page, 'refused question');
  await row(page, other).getByRole('button', { name: /^Ask about Nutmeg Other/ }).click();
  await expect(heading(page, 'Nutmeg Other')).toBeVisible(WAIT);
  release();
  await expect(page.locator('[data-message-bar]')).toContainText('A reply is still coming.', WAIT);
  await page.reload();
  await row(page, id).getByRole('button', { name: /^Ask about Magnolia Kept/ }).click(WAIT);
  await expect(box(page)).toHaveValue('refused question', WAIT);
});

test('at 844x390 with text 200% the lines above the box leave Send on screen', async ({ page, request }) => {
  const id = await seed(request, 'Olive Big');
  await page.setViewportSize({ width: 844, height: 390 });
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '32px'; }));
  await page.goto(`/?job=${id}&chat=${id}`);
  await expect(box(page)).toBeVisible(WAIT);
  const measure = () => page.evaluate(() => {
    const at = (e: Element | null | undefined) => { if (!e) return null; const c = e.getBoundingClientRect(); return [Math.round(c.top), Math.round(c.bottom)]; };
    const c = document.querySelector('[data-chat]')!;
    const send = c.querySelector('[aria-label="Send"]')!;
    const s = send.getBoundingClientRect();
    return { chat: at(c), send: at(send), box: at(c.querySelector('textarea')), note: at([...c.querySelectorAll('[role="status"]')].find((p) => !p.matches('[data-said]'))), inside: s.bottom <= innerHeight + 0.5 && send.contains(document.elementFromPoint(s.x + s.width / 2, s.y + s.height / 2)) };
  });
  // Too long.
  await box(page).fill('x'.repeat(8003));
  const over = await measure();
  // Put back in front of newer words.
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  await page.route(`**/api/jobs/${id}/chat`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await gate;
    return route.fulfill({ status: 409, json: { message: 'A reply is still coming.' } });
  });
  await ask(page, 'first');
  await box(page).fill('second');
  release();
  await expect(box(page)).toHaveValue('first\nsecond', WAIT);
  const back = await measure();
  expect([over.inside, back.inside]).toEqual([true, true]);
});
