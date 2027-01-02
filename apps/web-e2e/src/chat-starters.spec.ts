import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The empty chat's starters against the real API with the fake chat model (`Fake reply about <company>: <question>`).
// Each test adds its own job, named so that no name contains another's. After, its jobs are archived.
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
const SHOTS = process.env.B51_SHOTS ?? 'test-results';
const added: number[] = [];
test.afterAll(async ({ request }) => {
  for (const id of added) await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
});

async function seed(request: APIRequestContext, company: string, status?: string) {
  const made = await request.post('/api/jobs/manual', { headers: H, data: { company, title: 'Engineer', description: `Company: ${company}\nBuild services.` } });
  expect(made.ok()).toBe(true);
  const { created: { id } } = (await made.json()) as { created: { id: number } };
  added.push(id);
  if (status) expect((await request.patch(`/api/jobs/${id}/status`, { headers: H, data: { status } })).ok()).toBe(true);
  return id;
}

const chat = (page: Page) => page.getByRole('region', { name: 'Chat' });
const messages = (page: Page) => chat(page).getByRole('region', { name: 'Messages' });
const box = (page: Page) => chat(page).getByRole('textbox', { name: 'Message' });
/** A chip by the question it sends: its spoken name is the whole question, its words on the screen the short label. */
const chip = (page: Page, question: string) => chat(page).getByRole('button', { name: question, exact: true });
const more = (page: Page) => chat(page).getByRole('button', { name: 'More ideas', exact: true });
const front = (page: Page) => messages(page).locator('[data-starters] [data-chip]');
const rest = (page: Page) => messages(page).locator('[data-rest] [data-chip]');
const headings = (page: Page) => messages(page).locator('[data-rest] h3');
const words = (page: Page, text: string) => messages(page).getByText(text, { exact: true }).first();

/** Nothing of the chat reaches past its own right edge, and no chip is cut: the words wrap, never clip. */
const fits = (page: Page) => page.evaluate(() => {
  const c = document.querySelector<HTMLElement>('[data-chat]')!;
  const r = c.getBoundingClientRect();
  return {
    past: document.documentElement.scrollWidth - window.innerWidth,
    wide: [...c.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > r.right + 1).length,
    cut: [...c.querySelectorAll('[data-chip]')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent),
  };
});

test('the four in front are the job\'s status\'s own, and a press sends the whole question', async ({ page, request }) => {
  const id = await seed(request, 'Acme Four');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/?job=${id}&chat=${id}`);
  await expect(words(page, 'Ask anything about this job')).toBeVisible(WAIT);
  expect(await front(page).allTextContents()).toEqual(['Am I a good fit?', 'Is the pay worth it?', 'Why this company?', 'Cover letter']);
  expect(await rest(page).count()).toBe(0);
  expect(await headings(page).count()).toBe(0);
  await chip(page, 'Am I a good fit for this role, and what is missing?').click();
  await expect(words(page, 'Am I a good fit for this role, and what is missing?')).toBeVisible(WAIT);
  await expect(messages(page).getByText('Fake reply about Acme Four: Am I a good fit for this role, and what is missing?')).toBeVisible(WAIT);
  await expect(front(page)).toHaveCount(0); // the starters go with the first question
  await expect(box(page)).toHaveValue('');
  expect(await fits(page)).toEqual({ past: 0, wide: 0, cut: [] });
});

test('the same on a phone, where the chat is a page of its own', async ({ page, request }) => {
  const id = await seed(request, 'Birch Phone');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/?job=${id}&chat=${id}`);
  await expect(words(page, 'Ask anything about this job')).toBeVisible(WAIT);
  expect(await front(page).allTextContents()).toEqual(['Am I a good fit?', 'Is the pay worth it?', 'Why this company?', 'Cover letter']);
  await chip(page, 'Is the pay worth it for this role?').click();
  await expect(messages(page).getByText('Fake reply about Birch Phone: Is the pay worth it for this role?')).toBeVisible(WAIT);
  expect(await fits(page)).toEqual({ past: 0, wide: 0, cut: [] });
});

test('More ideas opens the rest in place under two headings, goes away itself, and one of them sends', async ({ page, request }) => {
  const id = await seed(request, 'Acme More');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/?job=${id}&chat=${id}`);
  await expect(words(page, 'Ask anything about this job')).toBeVisible(WAIT);
  await more(page).click();
  await expect(more(page)).toHaveCount(0);
  expect(await headings(page).allTextContents()).toEqual(['Draft an answer', 'Learn about the job']);
  expect(await rest(page).allTextContents()).toEqual(['Why this role?', 'Research in 5 bullets', 'What to check first']);
  await chip(page, 'What should I check about this job before I apply?').click();
  await expect(messages(page).getByText('Fake reply about Acme More: What should I check about this job before I apply?')).toBeVisible(WAIT);
  expect(await fits(page)).toEqual({ past: 0, wide: 0, cut: [] });
});

test('by keyboard: Enter opens More ideas, the first new chip takes the focus, and Enter sends it', async ({ page, request }) => {
  const id = await seed(request, 'Birch Keys');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/?job=${id}&chat=${id}`);
  await expect(words(page, 'Ask anything about this job')).toBeVisible(WAIT);
  await more(page).focus();
  await page.keyboard.press('Enter');
  await expect(more(page)).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Why this role?');
  await page.keyboard.press('Enter');
  await expect(words(page, 'Why are you interested in this role?')).toBeVisible(WAIT);
  await expect(messages(page).getByText('Fake reply about Birch Keys: Why are you interested in this role?')).toBeVisible(WAIT);
});

test('a 60-letter company name: the chip keeps its short words, and the question is its name and its tooltip', async ({ page, request }) => {
  const base = 'Consolidated Pacific Northwest Logistics Holdings Group';
  const company = `${base} ${base}`.slice(0, 60);
  expect(company).toHaveLength(60);
  const id = await seed(request, company);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/?job=${id}&chat=${id}`);
  await expect(words(page, 'Ask anything about this job')).toBeVisible(WAIT);
  const why = chip(page, `Why do you want to work at ${company}?`);
  await expect(why).toHaveText('Why this company?', WAIT);
  await expect(why).toHaveAttribute('data-tip', `Why do you want to work at ${company}?`, WAIT);
  await why.hover();
  await expect(page.getByRole('tooltip')).toHaveText(`Why do you want to work at ${company}?`, WAIT);
  expect(await fits(page)).toEqual({ past: 0, wide: 0, cut: [] });
});

test.describe('a phone, by finger', () => {
  test.use({ viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true });

  test('at 320px with 200% text the chips wrap, each is at least 44 px to a finger, and nothing is cut', async ({ page, request }) => {
    const id = await seed(request, 'Acme Tiny');
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await page.goto(`/?job=${id}&chat=${id}`);
    await expect(words(page, 'Ask anything about this job')).toBeVisible(WAIT);
    await expect(front(page)).toHaveCount(4);
    // Wrapped: the chips do not all stand on one row.
    const rows = await front(page).evaluateAll((els) => new Set(els.map((e) => Math.round(e.getBoundingClientRect().top))).size);
    expect(rows, 'the chips wrap').toBeGreaterThan(1);
    const sizes = await front(page).evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    expect(sizes.every((h) => h >= 44), sizes.join(', ')).toBe(true);
    expect(await fits(page)).toEqual({ past: 0, wide: 0, cut: [] });
  });
});

test('the empty chat, light and dark, at 390 and 1280', async ({ page, request }) => {
  const id = await seed(request, 'Acme Shots');
  for (const [width, height] of [[390, 844], [1280, 900]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/?job=${id}&chat=${id}`);
      await page.evaluate((s) => localStorage.setItem('theme', s), scheme);
      await page.reload();
      await expect(words(page, 'Ask anything about this job')).toBeVisible(WAIT);
      await expect(more(page)).toBeVisible(WAIT);
      await page.screenshot({ path: `${SHOTS}/starters-${width}-${scheme}.png` });
      await more(page).click();
      await expect(headings(page)).toHaveCount(2, WAIT);
      await page.screenshot({ path: `${SHOTS}/starters-more-${width}-${scheme}.png` });
    }
  }
});