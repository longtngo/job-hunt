import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { barReady, jobBox, openSettings, patientMenus, settingsPage } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The skill match on the real API with the fake AI: it writes the shared profile and My skills, and puts them back.
test.describe.configure({ mode: 'serial' });
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
// `FAKE-SLOW-MATCH` in the link ends up in the post's title, and holds the fake match for 15 s.
const LINK = 'https://example.com/skills/FAKE-SLOW-MATCH';
const TITLE = /FAKE-SLOW-MATCH/;
// Pay counts three times, so the AI's own numbers make 6.5, under the line of 7, and with the match 7.7, over it.
const WEIGHTS = { skills: 1, level: 1, location: 1, pay: 3, bonus_equity: 1, culture: 1 };
type Job = { id: number; title: string; status: string; score: number | null; owed?: boolean };
let linkedin: string | null;
let before: { autoDismiss: object; scoreWeights: object };

const jobs = async (request: APIRequestContext) => ((await (await request.get('/api/jobs')).json()) as { jobs: Job[] }).jobs;
const list = async (request: APIRequestContext) => ((await (await request.get('/api/skills')).json()) as { list: { state: string; madeAt: string | null } }).list;

test.beforeAll(async ({ request }) => {
  before = await (await request.get('/api/profile')).json();
  linkedin = ((await (await request.get('/api/profile/linkedin-text')).json()) as { text: string | null }).text;
  const res = await request.patch('/api/profile', { headers: H, data: { linkedinText: 'Senior engineer. Builds TypeScript services.', scoreWeights: WEIGHTS, autoDismiss: { enabled: true, below: 7 } } });
  expect(res.ok()).toBe(true);
  await expect.poll(async () => (await list(request)).state, WAIT).toBe('done');
});

test.afterAll(async ({ request }) => {
  for (const j of await jobs(request)) if (TITLE.test(j.title)) await request.patch(`/api/jobs/${j.id}`, { headers: H, data: { archived: true } });
  await request.put('/api/skills', { headers: H, data: { edits: { Kubernetes: null, TypeScript: null } } });
  await request.patch('/api/profile', { headers: H, data: { linkedinText: linkedin, scoreWeights: before.scoreWeights, autoDismiss: before.autoDismiss } });
});

const card = (page: Page) => page.getByRole('article').filter({ hasText: TITLE });
const bar = (page: Page) => page.locator('[data-message-bar]');
const overall = (page: Page) => jobBox(page).getByTestId('score');
const badge = (page: Page, name: string) => jobBox(page).locator(`li[data-item="${name}"]`);
/** + on a badge already pressed: a press within 800 ms of the last one does nothing, by design, and nothing on screen says when that is over. */
async function haveAgain(page: Page, name: string) {
  const plus = jobBox(page).getByRole('button', { name: `I have ${name}` });
  await expect(async () => {
    if (await plus.isVisible()) await plus.click();
    await expect(badge(page, name)).toHaveAttribute('data-result', 'match', { timeout: 1000 });
  }).toPass(WAIT);
}
async function openSkills(page: Page) {
  await page.goto('/');
  await expect(card(page)).toBeVisible();
  await card(page).click();
  await jobBox(page).getByRole('tab', { name: /^Skills/ }).click();
}

test('an added job spins until its match is in, and the match that lifts it over the line keeps it out of Filtered', async ({ page, request }) => {
  test.setTimeout(90_000); // the fake match alone holds 15 s, long enough for a loaded machine to see it waiting
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Add jobs' }).first().click();
  await page.getByLabel('Job links').fill(LINK);
  await page.getByRole('button', { name: 'Check 1 link' }).click();
  await page.getByRole('button', { name: 'Add 1 new job' }).click();

  await card(page).click();
  await expect(jobBox(page).getByRole('status').filter({ hasText: 'Matching your skills. About half a minute.' })).toBeVisible(WAIT);
  await expect(overall(page).getByLabel('Working')).toBeVisible();
  await expect(card(page).getByTestId('score').getByLabel('Working')).toBeVisible();

  // The number, with no reload.
  await expect(overall(page)).toHaveText('7.7', WAIT);
  await expect(card(page).getByTestId('score')).toHaveText('7.7');
  // Decided now, and once: still a job to decide.
  await expect.poll(async () => (await jobs(request)).find((j) => TITLE.test(j.title)), WAIT).toEqual(expect.objectContaining({ status: 'ingested', score: 7.7 }));
  await expect.poll(async () => (await jobs(request)).find((j) => TITLE.test(j.title))?.owed).toBeUndefined();
  await page.getByRole('button', { name: /^Filtered/ }).click();
  await expect(page.getByRole('button', { name: /^Filtered/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(card(page)).toHaveCount(0);
});

test('Skills: + adds it for every job with Undo, X turns it off and + turns it on again, My skills shows it and reads again', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSkills(page);
  await expect(badge(page, 'Kubernetes')).toHaveAttribute('data-result', 'missing');
  await expect(overall(page)).toHaveText('7.7');

  await jobBox(page).getByRole('button', { name: 'I have Kubernetes' }).click();
  await expect(bar(page)).toContainText(/Kubernetes added to My skills\. Score 7\.7 to \d\.\d\./, WAIT);
  const more = /to (\d\.\d)\./.exec((await bar(page).textContent())!)![1];
  expect(Number(more)).toBeGreaterThan(7.7);
  await expect(overall(page)).toHaveText(more);
  await expect(badge(page, 'Kubernetes')).toHaveAttribute('data-result', 'match');
  await barReady(page);
  await bar(page).getByRole('button', { name: 'Undo' }).click();
  await expect(overall(page)).toHaveText('7.7', WAIT);
  await expect(badge(page, 'Kubernetes')).toHaveAttribute('data-result', 'missing');
  // Once more, to keep.
  await haveAgain(page, 'Kubernetes');
  await expect(overall(page)).toHaveText(more);

  await jobBox(page).getByRole('button', { name: 'Turn off TypeScript' }).click();
  await expect(bar(page)).toContainText(new RegExp(`TypeScript is off for all jobs\\. Score ${more.replace('.', '\\.')} to \\d\\.\\d\\.`), WAIT);
  await expect(badge(page, 'TypeScript')).toHaveAttribute('data-result', 'missing');
  await expect(overall(page)).not.toHaveText(more);
  await haveAgain(page, 'TypeScript');
  await expect(bar(page)).toContainText('TypeScript is on again.', WAIT);
  await expect(badge(page, 'TypeScript')).toHaveAttribute('data-result', 'match');
  await expect(overall(page)).toHaveText(more);

  await openSettings(page);
  await settingsPage(page, 'My skills').click();
  const added = page.locator('[data-skill="kubernetes"]');
  await expect(added).toContainText('You added it');
  await expect(page.getByRole('button', { name: /^You added/ })).toBeVisible();
  const made = (await list(request)).madeAt;
  await page.getByRole('button', { name: 'Read again' }).click();
  await expect.poll(async () => (await list(request)).madeAt, WAIT).not.toBe(made);
  await expect(page.getByText(/^Read .+\. Your own changes stay\.$/)).toBeVisible();
  await expect(added).toContainText('You added it');
});

test('on a 360 px phone the job has its six tabs on one row', async ({ page, request }) => {
  // The sixth tab, History, is there once the company has another job.
  expect((await request.post('/api/jobs', { headers: H, data: { urls: ['https://example.com/skills/FAKE-SLOW-MATCH/second'] } })).ok()).toBe(true);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  await card(page).filter({ hasNotText: '/second' }).click();
  const tabs = jobBox(page).getByRole('tablist', { name: 'About this job' }).getByRole('tab');
  await expect(tabs).toHaveText([/^Why \d\.\d$/, 'Skills', 'Post', 'Company', 'Progress', /^History \d+$/], WAIT);
  await jobBox(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished))); // measure at rest, not mid slide-in
  const boxes = await tabs.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, cut: e.scrollWidth > e.clientWidth }; }));
  expect(new Set(boxes.map((b) => Math.round(b.top))).size).toBe(1);
  for (const b of boxes) {
    expect(b.left).toBeGreaterThanOrEqual(0);
    expect(b.right).toBeLessThanOrEqual(360);
    expect(b.cut).toBe(false);
  }
});
