import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { barReady, noOverflow, patientMenus, settingsPage } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Optimized resumes on the real API with the fake AI. It writes the shared profile, and leaves it as it found it: this file is in the
// shared-profile project (one worker).
test.describe.configure({ mode: 'serial' });
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
const RESUME = [
  'Engineer at Acme, Jan 2020 - Present', '- Built the billing service', 'Skills: TypeScript', 'Developer at Initech, Mar 2017 - Dec 2019', '- Ran the nightly reports',
  'Certification: Cloud Basics, Acme Cloud, 2024', 'Education: BSc, State University, 2016', 'I build web services.',
].join('\n');
// The same two employers, another start month at one, and one job more.
const LINKEDIN = [
  'Experience', 'Senior Engineer at Acme, Jan 2020 - Present', '- Built the billing service', 'Developer at Initech, Jan 2017 - Dec 2019', '- Ran the nightly reports',
  'Analyst at Umbrella, Jan 2015 - Feb 2017', '- Wrote the monthly forecast',
].join('\n');
// No spec leaves a resume behind (the API does not give the text back), so it goes back to none.
let before: { linkedinText: string | null; added: boolean };

const on = async (request: APIRequestContext, value: boolean) => expect((await request.post('/api/career/on', { headers: H, data: { on: value } })).ok()).toBe(true);
const state = async (request: APIRequestContext) => ((await (await request.get('/api/career')).json()) as { state: string }).state;
const texts = async (request: APIRequestContext, resumeText: string, linkedinText: string | null) =>
  expect((await request.put('/api/profile', { headers: H, data: { resumeText, linkedinText } })).ok()).toBe(true);

test.beforeAll(async ({ request }) => {
  const { text } = (await (await request.get('/api/profile/linkedin-text')).json()) as { text: string | null };
  const { linkedin } = (await (await request.get('/api/integrations')).json()) as { linkedin: { added: boolean } };
  before = { linkedinText: text, added: linkedin.added };
  await on(request, false);
  await texts(request, '', null);
});
// Runs after a failed test too.
test.afterAll(async ({ request }) => {
  await on(request, false);
  await texts(request, '', before.linkedinText);
  // A pasted text adds LinkedIn to Accounts.
  if (!before.added) expect((await request.delete('/api/integrations/linkedin', { headers: H })).ok()).toBe(true);
});

const heading = (page: Page) => page.getByRole('heading', { level: 2, name: 'My career', exact: true });
const career = async (page: Page) => {
  await page.goto('/?tab=settings&section=career');
  await expect(heading(page)).toBeVisible(WAIT);
};
const count = (page: Page) => page.locator('[data-f="career-count"]');
const sw = (page: Page) => page.getByRole('switch', { name: /Optimized resumes/ });

test('switched on in Labs, the two sources are read, settled by hand and with the button, undone and settled again', async ({ page, request }) => {
  await on(request, false);
  await page.setViewportSize({ width: 1280, height: 800 });
  await texts(request, RESUME, LINKEDIN);

  await page.goto('/?tab=settings&section=labs');
  await expect(sw(page)).not.toBeChecked(WAIT);
  await expect(settingsPage(page, 'My career')).toHaveCount(0);
  await sw(page).click();
  await expect(sw(page)).toBeChecked(WAIT);
  await expect.poll(() => state(request), WAIT).toBe('done');
  await settingsPage(page, 'My career').click();
  await expect(count(page)).toHaveText('3 to settle', WAIT);
  await expect(settingsPage(page, 'My career')).toContainText('3 to settle');

  const title = page.getByRole('article').filter({ has: page.getByRole('heading', { name: /Acme, .*: title$/ }) });
  await title.getByRole('button', { name: /^Resume/ }).click();
  await expect(count(page)).toHaveText('2 of 3 to settle');
  await expect(title.getByRole('button', { name: /^Resume/ })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Use the recommended for the other 2' }).click();
  await expect(count(page)).toHaveText('Nothing left to settle');
  await barReady(page);
  await page.locator('[data-message-bar]').getByRole('button', { name: 'Undo' }).click();
  await expect(count(page)).toHaveText('2 of 3 to settle');
  await page.getByRole('button', { name: 'Use the recommended for the other 2' }).click();
  await page.getByRole('button', { name: 'Done' }).click();

  await expect(page.getByRole('article')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Jobs 3' })).toBeVisible();
  await expect(page.getByText('Umbrella · Jan 2015 - Feb 2017')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Nothing left to settle')).toBeVisible(WAIT);
  await expect(page.getByRole('heading', { name: 'Jobs 3' })).toBeVisible();
  await expect(page.getByText('Initech · Mar 2017 - Dec 2019')).toBeVisible();

  // On the Resume card too.
  await settingsPage(page, 'Resume and preferences').click();
  await expect(page.getByText('Nothing left to settle with LinkedIn.')).toBeVisible();

  await settingsPage(page, 'Labs').click();
  await sw(page).click();
  await expect(sw(page)).not.toBeChecked(WAIT);
  await expect(settingsPage(page, 'My career')).toHaveCount(0);
  await settingsPage(page, 'Resume and preferences').click();
  await expect(page.getByText('Nothing left to settle with LinkedIn.')).toHaveCount(0);
  await page.goto('/?tab=settings&section=career');
  await expect(page.getByRole('heading', { level: 2, name: 'Resume and preferences' })).toBeVisible(WAIT);
});

test('at phone width the record fits, a line is added and removed, and focus stays on the page', async ({ page, request }) => {
  await on(request, true);
  await expect.poll(() => state(request), WAIT).toBe('done');
  await page.setViewportSize({ width: 390, height: 844 });
  await career(page);
  await expect(page.getByRole('heading', { name: 'Jobs 3' })).toBeVisible(WAIT);
  expect(await noOverflow(page)).toBe(true);
  const add = page.getByRole('button', { name: 'Add a line' });
  await add.click();
  await page.getByLabel('New line').fill('Mentored two engineers');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(add).toBeFocused();
  await page.getByRole('button', { name: /Mentored two engineers/ }).click();
  await page.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByRole('button', { name: /Mentored two engineers/ })).toHaveCount(0);
  await expect(add).toBeFocused();
});
