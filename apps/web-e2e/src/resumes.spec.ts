import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

// The Resumes page on the real API with the fake AI and real Chrome printing. It writes the shared profile, and leaves it as it found it (the
// approved copy stays, and is inert with the switch off): this file is in the shared-profile project (one worker).
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
// No name or contact lines: the profile needs no apply details.
const RESUME = ['Summary', 'I build web services.', 'Experience', 'Engineer', 'Acme • Jan 2020 - Present', '- Built the billing service',
  // Enough lines that the reading view scrolls at every width below.
  ...Array.from({ length: 60 }, (_, n) => `- Shipped report ${n + 1}`)].join('\n');
// No spec leaves a resume behind (the API does not give the text back), so it goes back to none.
let before: { linkedinText: string | null; added: boolean };

const on = async (request: APIRequestContext, value: boolean) => expect((await request.post('/api/career/on', { headers: H, data: { on: value } })).ok()).toBe(true);
const state = async (request: APIRequestContext) => ((await (await request.get('/api/career')).json()) as { state: string }).state;
const texts = async (request: APIRequestContext, resumeText: string, linkedinText: string | null) =>
  expect((await request.put('/api/profile', { headers: H, data: { resumeText, linkedinText } })).ok()).toBe(true);

/** What scrolls down: the app's own elements, and the reading view's document. */
async function scrollAreas(page: Page) {
  const own = await page.evaluate(() => [...document.querySelectorAll('*')]
    .filter((e) => e.scrollHeight > e.clientHeight && (e === document.scrollingElement || /auto|scroll/.test(getComputedStyle(e).overflowY)))
    .map((e) => `${e.tagName}.${e.className}`));
  const resume = await page.frameLocator('iframe[title="General resume"]').locator('html').evaluate((e) => e.scrollHeight > e.clientHeight);
  return resume ? [...own, 'resume'] : own;
}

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

test('switch on, Resumes tab, page, Approve, status line; switch off hides the tab', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await texts(request, RESUME, null);
  await on(request, true);
  await expect.poll(() => state(request), WAIT).toBe('done');
  await page.goto('/');
  await page.getByRole('tab', { name: 'Resumes' }).click();
  await expect(page.getByText('Not approved. Applications still get no resume file.')).toBeVisible(WAIT);
  const view = page.frameLocator('iframe[title="General resume"]');
  await expect(view.getByText('Built the billing service')).toBeVisible(WAIT);
  // Only a job's meta line has this class: unread, the same words print as a plain line.
  await expect(view.locator('.meta')).toHaveText('Acme • Jan 2020 - Present');
  // One scroll area, the resume itself, with the page count on the first screen.
  for (const [width, height] of [[1280, 800], [390, 844], [320, 568]]) {
    await page.setViewportSize({ width, height });
    if (width === 390) await page.getByRole('button', { name: /^General resume/ }).click();
    await expect(view.getByText('Built the billing service')).toBeAttached(WAIT);
    await expect.poll(() => scrollAreas(page), { message: `${width}x${height}` }).toEqual(['resume']);
    await expect(page.getByText(/It may run longer/)).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('button', { name: 'Approve' }).click();
  // The name starts with the initials another spec may have left in the profile.
  await expect(page.getByText(/^Approved .+\. Applications get ([A-Z]+-)?Resume\.pdf\.$/)).toBeVisible(WAIT);
  await on(request, false);
  await page.reload();
  // The link to the hidden tab lands on the Inbox once the app knows the switch is off: before that, no tab count means anything.
  await expect(page.getByRole('tab', { name: /^Inbox/ })).toHaveAttribute('aria-selected', 'true', WAIT);
  await expect(page.getByRole('tab', { name: 'Resumes' })).toHaveCount(0);
});
