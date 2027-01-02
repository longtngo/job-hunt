import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { barReady, patientMenus } from './support';

// One job's resume, the whole path on the real API with the fake AI and real Chrome printing (backlog 248). It writes the shared profile and
// leaves it as it found it: this file is in the shared-profile project (one worker).
test.describe.configure({ mode: 'serial' });
test.beforeEach(({ page }) => patientMenus(page));
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
// The fake reader takes the job's lines, and the fake resume rewords the first, moves the third and leaves the fourth out: the second stays.
// Acme's Engineer, as career.spec and resumes.spec have it: My career keeps its jobs from one spec to the next.
const RESUME = ['Summary', 'I build web services.', 'Experience', 'Engineer', 'Acme • Jan 2020 - Present',
  '- Ran Postgres in production', '- Built the ledger export', '- Wrote the nightly reports', '- Reviewed the team code'].join('\n');
const COMPANY = 'Ledgerfield';
let id: number;
let before: { linkedinText: string | null; added: boolean };

const on = async (request: APIRequestContext, value: boolean) => expect((await request.post('/api/career/on', { headers: H, data: { on: value } })).ok()).toBe(true);
const state = async (request: APIRequestContext) => ((await (await request.get('/api/career')).json()) as { state: string }).state;
const texts = async (request: APIRequestContext, resumeText: string, linkedinText: string | null) =>
  expect((await request.put('/api/profile', { headers: H, data: { resumeText, linkedinText } })).ok()).toBe(true);

/** A line that career.spec left in the record would be the one the fake leaves out; whether it ran before differs by part. No later file has its words. */
const onlyOurLines = async (request: APIRequestContext) => {
  const { career } = (await (await request.get('/api/career')).json()) as { career: { jobs: { lines: { id: string; text: string }[] }[] } | null };
  for (const l of career?.jobs.flatMap((j) => j.lines) ?? [])
    if (!RESUME.includes(l.text)) expect((await request.post('/api/career/edit', { headers: H, data: { op: 'remove', id: l.id } })).ok()).toBe(true);
};

test.beforeAll(async ({ request }) => {
  const { text } = (await (await request.get('/api/profile/linkedin-text')).json()) as { text: string | null };
  const { linkedin } = (await (await request.get('/api/integrations')).json()) as { linkedin: { added: boolean } };
  before = { linkedinText: text, added: linkedin.added };
  await on(request, false);
  await onlyOurLines(request);
  await texts(request, RESUME, null);
  const made = await request.post('/api/jobs/manual', { headers: H, data: { company: COMPANY, title: 'Ledger Engineer', description: 'Build the ledger.\nNeeds: PostgreSQL=Postgres, Terraform' } });
  expect(made.ok()).toBe(true);
  id = ((await made.json()) as { created: { id: number } }).created.id;
});
// Runs after a failed test too.
test.afterAll(async ({ request }) => {
  await on(request, true);
  await request.delete(`/api/resumes/jobs/${id}`, { headers: H });
  await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
  await on(request, false);
  await texts(request, '', before.linkedinText);
  if (!before.added) expect((await request.delete('/api/integrations/linkedin', { headers: H })).ok()).toBe(true);
});

const tabOf = (page: Page) => page.locator(`[data-resume-of="${id}"]`);
const windowOf = (page: Page) => page.getByRole('region', { name: `Resume for ${COMPANY}` });
const openTab = async (page: Page) => {
  await page.goto(`/?job=${id}`);
  await page.getByRole('tab', { name: 'Resume', exact: true }).click(WAIT);
};
/** Any other new word the fake wrote waits to be confirmed. */
const confirmAll = async (page: Page) => {
  const right = windowOf(page).getByRole('list', { name: 'Changes' }).getByRole('button', { name: "It's right" });
  while (await right.count()) {
    const left = await right.count();
    await right.first().click();
    await expect(right).toHaveCount(left - 1, WAIT);
  }
};
const approve = async (page: Page) => {
  await confirmAll(page);
  await windowOf(page).getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(windowOf(page)).toHaveCount(0, WAIT);
};

const startDate = async (page: Page, dates: string) => {
  await page.goto('/?tab=settings&section=career');
  await page.getByRole('button', { name: 'Edit Engineer, Acme' }).click(WAIT);
  const job = page.getByRole('form', { name: 'Edit Engineer, Acme' });
  await job.getByLabel('Dates').fill(dates);
  await job.getByRole('button', { name: 'Save' }).click();
  await expect(job).toHaveCount(0, WAIT);
};

test('made, reviewed from its message, approved, downloaded, out of date, updated and deleted', async ({ page, request }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?tab=settings&section=labs');
  const sw = page.getByRole('switch', { name: /Optimized resumes/ });
  await sw.click();
  await expect(sw).toBeChecked(WAIT);
  await expect.poll(() => state(request), WAIT).toBe('done');
  await expect.poll(async () => ((await (await request.get('/api/skills')).json()) as { list: { state: string } }).list.state, WAIT).toBe('done');
  expect((await request.post(`/api/jobs/${id}/skills`, { headers: H })).ok()).toBe(true);
  await expect.poll(async () => ((await (await request.get(`/api/jobs/${id}/skills`)).json()) as { result: { items: { name: string }[] } | null }).result?.items.map((i) => i.name), WAIT).toEqual(['PostgreSQL', 'Terraform']);

  // The list's first read is what was there already; the next is held until the Resume tab is out of sight, so the message is due.
  const first = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/resumes/jobs');
  await openTab(page);
  await first;
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  await page.route('**/api/resumes/jobs', async (route) => { await held; await route.continue(); });
  await tabOf(page).getByRole('button', { name: 'Create resume' }).click();
  await page.getByRole('tab', { name: /^Why/ }).click();
  release();
  const bar = page.locator('[data-message-bar]');
  await expect(bar).toContainText(`Resume for ${COMPANY} is ready.`, WAIT);
  await barReady(page);
  await bar.getByRole('button', { name: 'Review' }).click();

  const review = windowOf(page);
  const changes = review.getByRole('list', { name: 'Changes' });
  const checked = changes.getByRole('listitem').filter({ hasText: 'PostgreSQL' }).first().getByRole('button', { name: /^Checked: / });
  await checked.click();
  await expect(checked).toHaveAttribute('aria-pressed', 'true');

  await review.getByRole('button', { name: 'Edit: Built the ledger export' }).click();
  await review.getByRole('textbox', { name: 'Your words' }).fill('Built the ledger export for 12 teams');
  await review.getByRole('button', { name: 'Save line' }).click();
  // The question stands on the card and under the line.
  await review.getByRole('button', { name: 'Yes, add it to my record' }).first().click(WAIT);
  await expect(review.getByRole('button', { name: 'Yes, add it to my record' })).toHaveCount(0, WAIT);

  await review.getByRole('button', { name: 'I have used Terraform' }).click();
  const form = review.getByRole('form', { name: 'Where you used Terraform' });
  await form.getByRole('combobox').selectOption({ label: 'Acme, Engineer' });
  await form.getByRole('textbox').fill('Wrote the Terraform for the ledger service');
  const add = form.getByRole('button', { name: 'Add to my record' });
  await expect(add).not.toHaveAttribute('data-just-opened');
  await add.click();
  await expect(review.getByText('Terraform added', { exact: true })).toBeVisible(WAIT);

  // Side-by-side, and a change asked for there (backlog 250).
  await review.getByRole('button', { name: 'Side-by-side' }).click();
  const table = review.getByRole('table', { name: 'Side-by-side' });
  await expect(table.getByRole('row').filter({ hasText: 'This line stands lower.' })).toContainText('Wrote the nightly reports');
  await expect(table.getByRole('row').filter({ hasText: '1 line left out' })).toContainText('Reviewed the team code');
  const wish = review.getByRole('textbox', { name: 'Ask for a change' });
  await wish.fill('build web => build the web');
  await wish.press('Enter');
  await expect(review.getByText('Changed 1 line.')).toBeVisible(WAIT);
  await expect(table.getByRole('row').filter({ hasText: 'I build the web services.' })).toContainText('You asked: "build web => build the web"');
  await wish.fill('ledger export => export');
  await wish.press('Enter');
  await expect(review.getByText('That line has your words. Undo them first.')).toBeVisible(WAIT);
  await expect(wish).toHaveValue('ledger export => export');
  await review.getByRole('button', { name: 'Side note' }).click();

  await approve(page);
  // The window opened from a message over another tab: it closes back onto that one.
  await expect(bar).toContainText('Approved.', WAIT);
  await page.getByRole('tab', { name: 'Resume', exact: true }).click();
  const tab = tabOf(page);
  await expect(tab.getByText('Fill the form attaches it.', { exact: false })).toBeVisible(WAIT);
  await tab.getByRole('button', { name: 'Changes' }).click();
  await expect(tab.locator('mark').first()).toBeVisible();
  await expect(tab.getByRole('button', { name: '1 line left out' })).toBeVisible();

  for (const [as, ending] of [['PDF', 'pdf'], ['Word (.docx)', 'docx']]) {
    await tab.getByRole('button', { name: 'Download' }).click();
    // An entry takes no press just after it was drawn.
    await page.waitForTimeout(900);
    const download = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: as }).click();
    // Initials stand first only where an earlier spec left a name.
    expect((await download).suggestedFilename()).toMatch(new RegExp(`^([A-Z]+-)?Ledgerfiel-${id}\\.${ending}$`));
  }

  await startDate(page, 'Mar 2021 - Present');

  await openTab(page);
  await expect(tab.getByRole('heading', { name: 'Out of date: your Acme start date changed' })).toBeVisible(WAIT);
  await tab.getByRole('button', { name: 'Update resume' }).click();
  await approve(page);
  await expect(tab.getByText('Fill the form attaches it.', { exact: false })).toBeVisible(WAIT);

  const del = tab.getByRole('button', { name: /^Delete/ });
  await del.click();
  await expect(del).toHaveText('Delete?');
  // A press within 800 ms of the first is taken for a double press.
  await page.waitForTimeout(900);
  await del.click();
  await expect(tab.getByRole('button', { name: 'Create resume' })).toBeVisible(WAIT);
  // The record outlives this file: the next spec's resume has the old date.
  await startDate(page, 'Jan 2020 - Present');
});

test('on a phone the tab strip is one row, and the window shows its text and notes without a sideways scroll', async ({ page, request }) => {
  await on(request, true);
  await expect.poll(() => state(request), WAIT).toBe('done');
  expect((await request.post(`/api/resumes/jobs/${id}/make`, { headers: H })).ok()).toBe(true);
  await expect.poll(async () => ((await (await request.get(`/api/resumes/jobs/${id}`)).json()) as { state: string }).state, WAIT).toBe('draft');

  // The strip at its fullest: a hand job has no AI score and no other job here, so the read is given both (seven tabs).
  await page.route(`**/api/jobs/${id}`, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), score: 8.5, scoreShare: 0.5, scoreDetail: { score: 8.5, rationale: 'Fits.', strengths: [], gaps: [], dealbreakersHit: [] }, companyJobs: Array.from({ length: 12 }, (_, i) => ({ id: 900 + i, title: 'Engineer', status: 'ingested' })) } });
  });
  const strip = page.getByRole('tablist', { name: 'About this job' });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await openTab(page);
    await expect(strip.getByRole('tab')).toHaveCount(7);
    const tops = await strip.getByRole('tab').evaluateAll((tabs) => tabs.map((t) => Math.round(t.getBoundingClientRect().top)));
    expect(new Set(tops).size, `${width}`).toBe(1);
    // The strip and every tab in it end inside the screen.
    expect(await strip.evaluate((l) => Math.max(l.scrollWidth - l.clientWidth, ...[l, ...l.children].map((e) => e.getBoundingClientRect().right - window.innerWidth))), `${width}`).toBeLessThanOrEqual(0);
  }
  // The words follow the person's text size.
  const words = () => strip.getByRole('tab', { name: 'Resume' }).evaluate((t) => parseFloat(getComputedStyle(t).fontSize));
  const plain = await words();
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await expect.poll(words).toBeCloseTo(plain * 2, 1); // the tabs ease into a new size
  await page.unroute(`**/api/jobs/${id}`);

  await page.setViewportSize({ width: 390, height: 844 });
  await tabOf(page).getByRole('button', { name: 'Review resume' }).click();
  const review = windowOf(page);
  // Back after a reload lands on the tab the window was opened from.
  await page.reload();
  await expect(review).toBeVisible(WAIT);
  await page.goBack();
  await expect(review).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Resume', exact: true })).toHaveAttribute('aria-selected', 'true', WAIT);
  await tabOf(page).getByRole('button', { name: 'Review resume' }).click();
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await expect(review.getByRole('list', { name: 'Changes' })).toBeVisible(WAIT);
  expect(await sideways()).toBe(0);
  await review.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Resume' }).click();
  await review.getByRole('button', { name: '1 line left out' }).click();
  const sheet = page.getByRole('dialog', { name: 'About this line' });
  await expect(sheet.getByRole('button', { name: 'Put it back' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await review.getByRole('button', { name: 'Edit: Built the ledger export' }).click();
  await expect(review.getByRole('textbox', { name: 'Your words' })).toBeVisible();
  expect(await sideways()).toBe(0);
  for (const name of ['Save line', 'Cancel']) expect((await review.getByRole('button', { name }).boundingBox())!.height, name).toBeGreaterThanOrEqual(44);
});
