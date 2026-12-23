import { expect, test, type Locator, type Page } from '@playwright/test';
import { openSettings } from './support';

// One shared server and database, so the flow is a single serial story (and the tests in this file run one after another).
test.describe.configure({ mode: 'serial' });
const WAIT = { timeout: 60_000 };
const LONG_COMPANY = `Longname ${'x'.repeat(111)}`; // 120 chars
const LINKS = ['https://example.com/jobs/1', 'https://example.com/jobs/2', 'https://example.com/jobs/3?login'];

/** A real pointer drag: dnd-kit needs movement past its 5 px activation distance, so move in steps. */
async function drag(page: Page, from: Locator, to: Locator) {
  const a = (await from.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 10, { steps: 5 });
  const b = (await to.boundingBox())!;
  // No column opens or moves mid-drag, so the target (Done, at 1280) is still on screen.
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.mouse.move(b.x + b.width / 2, b.y + 60, { steps: 20 });
  await page.mouse.up();
}

/** Box containment and sideways-scroll checks on the real containers. */
const fits = (inner: Locator, outer: Locator) =>
  Promise.all([inner.boundingBox(), outer.boundingBox()]).then(([i, o]) => i!.x >= o!.x && i!.x + i!.width <= o!.x + o!.width + 0.5);
const noXScroll = (el: Locator) => el.evaluate((e) => e.scrollWidth <= e.clientWidth);

// Its phone part is by finger.
test.use({ hasTouch: true });

test('add links, fix a login-gated one, apply, drag through the board, finish as Rejected', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');

  // A fresh home has no profile: the banner shows, and jobs are read and researched but not scored.
  await expect(page.getByText('Fit scores need a profile')).toBeVisible(WAIT);
  await page.getByRole('button', { name: 'Add jobs' }).first().click();
  await page.getByLabel('Job links').fill(LINKS.join('\n'));
  await page.getByRole('button', { name: 'Check 3 links' }).click();
  await page.getByRole('button', { name: 'Add 3 new jobs' }).click();
  await expect(page.getByRole('article').filter({ hasText: 'No score yet: set up your profile' })).toHaveCount(2, WAIT);
  await expect(page.getByRole('button', { name: '1 link could not be read' })).toBeVisible(WAIT);

  // A dealbreaker is a profile: the banner goes, and the two unscored jobs offer a re-score.
  await openSettings(page);
  await page.getByLabel('New dealbreaker').fill('unpaid');
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible(WAIT);
  await expect(page.getByText('Fit scores need a profile')).toHaveCount(0);
  await page.getByRole('button', { name: 'Score 2 jobs' }).click();
  await page.getByRole('tab', { name: /^Inbox/ }).click();

  // Two links are scored; the login one stops with a reason.
  const scored = page.getByRole('article').filter({ has: page.getByTestId('score').filter({ hasText: /\d\.\d/ }) });
  await expect(scored).toHaveCount(2, WAIT);
  const failed = page.getByRole('article').filter({ hasText: 'The page needs a login' });

  // Give the text; the long company name is the overflow fixture.
  await page.getByRole('button', { name: '1 link could not be read' }).click();
  await expect(failed).toHaveCount(1, WAIT);
  await failed.getByRole('button', { name: /^Paste text or PDF/ }).click();
  await page.getByLabel('Text of the job post').fill(`Senior Engineer\nCompany: ${LONG_COMPANY}\nBuild and run TypeScript services.`);
  await page.getByRole('button', { name: 'Read it' }).click();
  await expect(failed).toHaveCount(0, WAIT);
  await page.getByRole('button', { name: 'Inbox', exact: true }).click();
  const long = page.getByRole('article').filter({ hasText: LONG_COMPANY });
  await expect(long.getByTestId('score')).toContainText(/\d\.\d/, WAIT);
  await expect(scored).toHaveCount(3);
  // The real path, nothing mocked: fake score run -> stored run -> job detail -> the Bonus and equity row (FIXED.score: 7, "post: annual bonus and RSUs").
  await long.click();
  const bonus = page.getByRole('list', { name: 'Score breakdown' }).getByRole('listitem').filter({ has: page.getByText('Bonus and equity', { exact: true }) });
  await expect(bonus).toContainText('7.0', WAIT);
  await expect(bonus).toContainText('AI read: post: annual bonus and RSUs');
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  // Inbox: the panel does not scroll sideways and the long row stays inside it (the document never overflows: panels scroll).
  const panel = page.getByRole('tabpanel');
  expect(await noXScroll(panel)).toBe(true);
  expect(await fits(long, panel)).toBe(true);
  expect(await noXScroll(long)).toBe(true); // row clips nothing: its text truncates

  // I applied: Board shows it under Applied.
  await long.click();
  await page.getByRole('dialog').getByRole('button', { name: 'I applied' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await page.getByRole('tab', { name: 'Board' }).click();
  const col = (name: string) => page.getByRole('region', { name });
  await expect(col('Applied').getByRole('article').filter({ hasText: LONG_COMPANY })).toHaveCount(1, WAIT);

  // Board: the card stays inside its column (the board itself scrolls sideways across 8 columns, so it is not asserted).
  const applied = col('Applied').getByRole('article').filter({ hasText: LONG_COMPANY });
  expect(await fits(applied, col('Applied'))).toBe(true);
  expect(await noXScroll(applied)).toBe(true);

  // Drag Applied -> Screening, then -> Done as Rejected, all at 1280.
  const card = () => page.getByRole('article').filter({ hasText: LONG_COMPANY });
  await drag(page, card(), col('Screening'));
  await expect(col('Screening').getByRole('article').filter({ hasText: LONG_COMPANY })).toHaveCount(1, WAIT);
  await drag(page, card(), col('Done'));
  await page.getByRole('dialog').getByLabel('Rejected').check();
  await page.getByRole('button', { name: 'Move to Done' }).click();
  const done = col('Done').getByRole('article').filter({ hasText: LONG_COMPANY });
  await expect(done).toHaveCount(1, WAIT);
  await expect(done).toContainText('Rejected');

  // Detail: the job's tabs.
  await done.click();
  await page.getByRole('dialog').getByRole('tab', { name: 'Job post' }).click();
  await expect(page.getByRole('dialog').getByText('Salary as posted')).toBeVisible();
  expect(await noXScroll(page.getByRole('dialog').locator('[data-job-scroll]'))).toBe(true); // the 120-char company name wraps in the header

  // 360 px phone width: the open panel fills the screen and nothing scrolls sideways.
  await page.getByRole('button', { name: 'Close' }).click();
  await page.setViewportSize({ width: 360, height: 700 });
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Inbox/ }).click();
  await page.getByRole('button', { name: 'Find a job' }).click();
  expect((await page.getByRole('searchbox', { name: 'Find a job' }).boundingBox())!.width).toBeGreaterThan(230); // the whole title bar, not squeezed beside the buttons
  await page.getByRole('button', { name: 'Clear search' }).click();
  await page.getByRole('article').filter({ hasText: 'Acme' }).first().tap({ position: { x: 8, y: 8 } }); // the card's corner: its middle now holds the note's link to the other Acme job
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('tablist', { name: 'About this job' })).toBeVisible();
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished))); // measure at rest, not mid slide-in
  const box = (await sheet.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  expect(await noXScroll(sheet)).toBe(true);
  expect(await noXScroll(sheet.locator('[data-job-scroll]'))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

// An aggregator post with no named client: the employer is unknown, and the company is not researched.
test('a post by an aggregator with no named client says so on the card and in the detail', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Add jobs' }).first().click();
  await page.getByLabel('Job links').fill('https://example.com/jobs/ladders?login');
  await page.getByRole('button', { name: 'Check 1 link' }).click();
  await page.getByRole('button', { name: 'Add 1 new job' }).click();
  const failed = page.getByRole('article').filter({ hasText: 'The page needs a login' });
  await page.getByRole('button', { name: '1 link could not be read' }).click(); // another file's failed link would change the count: this project runs one file at a time
  await failed.getByRole('button', { name: /^Paste text or PDF/ }).click();
  await page.getByLabel('Text of the job post').fill('Staff Engineer\nVia: Ladders\nBuild and run TypeScript services for a confidential client.');
  await page.getByRole('button', { name: 'Read it' }).click();
  await expect(failed).toHaveCount(0, WAIT);
  await page.getByRole('button', { name: 'Inbox', exact: true }).click();

  const card = page.getByRole('article').filter({ hasText: 'Client not named · posted by Ladders' });
  await expect(card).toHaveCount(1, WAIT);
  await card.click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.locator('[data-slot="job-subtitle"]')).toHaveText('Client not named via Ladders', WAIT);
  await expect(sheet.getByRole('button', { name: 'I know the company' })).toBeVisible();
  await sheet.getByRole('tab', { name: /^Company/ }).click();
  await expect(sheet.getByRole('heading', { name: 'The company is not named' })).toBeVisible(WAIT);

  // The Board card names it the same way, in the Inbox column.
  await sheet.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('tab', { name: 'Board' }).click();
  const boardCard = page.getByRole('region', { name: 'Inbox' }).getByRole('article').filter({ hasText: 'Client not named' });
  await expect(boardCard).toHaveCount(1, WAIT);
  await expect(boardCard.locator('.font-semibold').first()).toHaveText('Client not named · posted by Ladders');
});
