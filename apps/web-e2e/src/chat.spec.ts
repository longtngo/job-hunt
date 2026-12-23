import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { jobBox } from './support';

// The job chat in the side panel, against the real API with the fake chat model (`Fake reply about <company>: <question>`).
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
const chatBtn = (page: Page, company: string) => page.getByRole('button', { name: `Side chat about ${company}`, exact: true });
const chatTabs = (page: Page) => page.getByRole('tab', { name: /💬 Chat/ });
const panelOf = (page: Page) => page.getByRole('complementary', { name: 'Side panel' });
// Enter sends only once the chat is loaded and idle (before that it does nothing): Send is enabled then.
const ask = async (page: Page, text: string) => {
  await page.getByRole('textbox', { name: 'Message' }).fill(text);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled(WAIT);
  await page.getByRole('textbox', { name: 'Message' }).press('Enter');
};
const width = async (page: Page) => (await panelOf(page).boundingBox())!.width;

test('a Board card opens its chat without the detail popup; the chat and the filled button survive a reload', async ({ page, request }) => {
  await seed(request, 'Acme', 'applied');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('tab', { name: 'Board' }).click();
  await chatBtn(page, 'Acme').click();
  await expect(page.getByRole('tab', { name: '💬 Chat: Acme', selected: true })).toBeVisible(WAIT);
  await expect(jobBox(page)).toHaveCount(0);

  await ask(page, 'Why do you want to work at Acme?');
  const reply = page.getByText('Fake reply about Acme: Why do you want to work at Acme?');
  await expect(reply).toHaveCount(1, WAIT);
  await expect(page.locator('[data-side="assistant"]').getByRole('button', { name: 'Copy message' })).toBeVisible(WAIT); // saved, not streaming
  await expect(reply).toHaveCount(1); // again once saved: the live bubble must not stay beside the saved row

  await page.reload();
  await page.getByRole('tab', { name: 'Board' }).click();
  await expect(chatBtn(page, 'Acme')).toHaveClass(/fill-accent/, WAIT); // filled: the job has a chat
  await chatBtn(page, 'Acme').click();
  await expect(reply).toHaveCount(1, WAIT);
});

test('the detail popup "Ask" closes the popup and focuses the one chat tab', async ({ page, request }) => {
  await seed(request, 'Birch Detail');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  for (let i = 0; i < 2; i++) {
    await page.getByRole('article').filter({ hasText: 'Birch Detail' }).click();
    await jobBox(page).getByRole('button', { name: 'Ask about Birch Detail' }).click();
    await expect(jobBox(page)).toBeVisible(); // the job stays beside the chat
    await expect(page.getByRole('tab', { name: '💬 Chat: Birch Detail', selected: true })).toBeVisible(WAIT);
    await expect(chatTabs(page)).toHaveCount(1);
  }
});

test('the divider drag widens the panel to the 900 px clamp, a reload keeps it, ArrowRight narrows by 40', async ({ page, request }) => {
  await seed(request, 'Cedar Divider');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await chatBtn(page, 'Cedar Divider').click();
  expect(await width(page)).toBeCloseTo(520, 0);

  const sep = page.getByRole('separator', { name: 'Resize the side panel' });
  const dragLeft = async (dx: number) => {
    const b = (await sep.boundingBox())!;
    const [x, y] = [b.x + b.width / 2, b.y + 200];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - dx, y, { steps: 10 });
    await page.mouse.up();
  };
  await dragLeft(300);
  expect(await width(page)).toBeCloseTo(820, 0);
  await dragLeft(300); // 1120 asked, 900 allowed
  expect(await width(page)).toBeCloseTo(900, 0);

  await page.reload();
  await chatBtn(page, 'Cedar Divider').click();
  expect(await width(page)).toBeCloseTo(900, 0);
  await sep.focus();
  await sep.press('ArrowRight');
  await expect.poll(() => width(page)).toBeCloseTo(860, 0);
});

test('Stop ends a slow answer with "Stopped." and leaves the composer ready', async ({ page, request }) => {
  await seed(request, 'Delta Halt');
  await page.goto('/');
  await chatBtn(page, 'Delta Halt').click();
  await ask(page, 'FAKE-SLOW');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByText('Stopped.')).toBeVisible({ timeout: 3000 });
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Message' }).fill('again');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled(WAIT);
});

test('a failed answer says so and offers Try again', async ({ page, request }) => {
  await seed(request, 'Echo Error');
  await page.goto('/');
  await chatBtn(page, 'Echo Error').click();
  await ask(page, 'FAKE-FAIL');
  await expect(page.getByText("Couldn't get an answer.")).toBeVisible(WAIT);
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
});

test('at 390 px the panel replaces the app; Back to app shows the app and keeps the chat', async ({ page, request }) => {
  await seed(request, 'Fern Phone');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  const inbox = page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Inbox/ });
  await expect(inbox).toBeVisible(WAIT);
  await chatBtn(page, 'Fern Phone').click();
  await expect(page.getByRole('tab', { name: '💬 Chat: Fern Phone', selected: true })).toBeVisible(WAIT);
  expect(await width(page)).toBeCloseTo(390, 0);
  await expect(inbox).toBeHidden();

  await ask(page, 'hello phone');
  const hello = page.getByText('Fake reply about Fern Phone: hello phone');
  await expect(hello).toHaveCount(1, WAIT);
  await expect(page.locator('[data-side="assistant"]').getByRole('button', { name: 'Copy message' })).toBeVisible(WAIT);
  await expect(hello).toHaveCount(1); // once saved: no live bubble beside the saved row
  // What this proves: Back to app only hides the panel. The chat's own root element is marked, then must still be that same
  // element after Back to app and the reopen (a recreated or unmounted chat loses the mark), and a slow reply started before
  // Back to app is still being streamed when the chat is reopened.
  const panel = page.locator('[role="tabpanel"][aria-labelledby^="side-tab-"]');
  const chat = panel.locator(':scope > *'); // the SideChat's own root
  await chat.evaluate((e) => { (e as HTMLElement & { kept?: boolean }).kept = true; });
  await ask(page, 'FAKE-SLOW');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible(WAIT);
  await page.getByRole('button', { name: 'Back to app' }).click();
  await expect(chat).toBeAttached();
  await expect(panel).toBeHidden();
  await expect(inbox).toBeVisible();
  await expect(panelOf(page)).toBeHidden();

  await chatBtn(page, 'Fern Phone').click();
  await expect(chatTabs(page)).toHaveCount(1);
  expect(await chat.evaluate((e) => (e as HTMLElement & { kept?: boolean }).kept)).toBe(true);
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await expect(hello).toHaveCount(1);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByText('Stopped.')).toBeVisible({ timeout: 3000 });
});
