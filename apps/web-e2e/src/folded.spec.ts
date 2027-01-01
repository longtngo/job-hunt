import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { noOverflow, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Links folded into a job you have (backlog 289), on the real API with the fake AI and reader: several copies of one job at once. The fake
// judge says "same job, 90%" of an original whose post says FAKE-SAME (kept in the parsed post by its `Posts:` line).
const H = { 'x-job-hunt': '1' };
const made: number[] = [];
type Listed = { jobs: { id: number; url: string; status: string; error?: unknown }[]; folded?: { jobId: number; waiting: boolean }[] };
const list = async (request: APIRequestContext) => (await (await request.get('/api/jobs')).json()) as Listed;
/** Adds a link the reader cannot read (`?login`), so the post it says is the one pasted below. */
async function add(request: APIRequestContext, url: string) {
  const res = await request.post('/api/jobs', { headers: H, data: { urls: [url] } });
  const { created } = (await res.json()) as { created: { id: number }[] };
  const { id } = created[0];
  made.push(id);
  await expect.poll(async () => !!(await list(request)).jobs.find((j) => j.id === id)?.error, { timeout: 60_000 }).toBe(true);
  return id;
}
const paste = async (request: APIRequestContext, id: number, text: string) => expect((await request.post(`/api/jobs/${id}/source`, { headers: H, data: { text } })).ok()).toBe(true);
// Archived jobs leave every list, so other specs do not count these.
test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
});
const bar = (page: Page) => page.locator('[data-message-bar]:visible');
/** The page asks for the list again, as when you come back to its tab: these jobs were added behind its back. */
const lookAgain = (page: Page) => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); });

test('three copies are said in one message, listed in Filtered, taken out and back, compared, and known to the job and to Add jobs', async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const n = `${Date.now().toString(36)}-${test.info().repeatEachIndex}`;
  const company = `Folding ${n}`;
  const post = (more = '') => `Company: ${company}\nTitle: Engineer\nBuild and run services for small businesses.${more}`;
  const urls = [1, 2, 3].map((i) => `https://board${i}.example/folded-${n}?login`);
  const root = await add(request, `https://acme.example/folded-${n}?login`);
  await paste(request, root, post('\nPosts: FAKE-SAME'));
  await expect.poll(async () => (await list(request)).jobs.find((j) => j.id === root)?.status, { timeout: 60_000 }).toBe('ingested');
  const ids: number[] = [];
  for (const url of urls) ids.push(await add(request, url));

  await page.goto('/');
  await expect(page.locator(`article[data-job-id="${root}"]`)).toBeVisible();
  await expect(bar(page)).toHaveCount(0); // nothing is said on load
  await Promise.all(ids.map((id) => paste(request, id, post())));
  await expect.poll(async () => (await list(request)).folded?.filter((f) => f.waiting && ids.includes(f.jobId)).length, { timeout: 60_000 }).toBe(3);
  await expect(async () => {
    await lookAgain(page);
    await expect(bar(page)).toContainText('3 links added to jobs you have.', { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  await page.waitForTimeout(400); // the bar takes no press just after it appears
  await bar(page).getByRole('button', { name: 'See them' }).click();
  const group = page.getByRole('button', { name: /^Links added to jobs you have 3$/ });
  await expect(group).toHaveAttribute('aria-expanded', 'true');
  await expect(group).toBeFocused();
  const rows = page.locator('article[data-link]');
  await expect(rows).toHaveCount(3);
  const row = (id: number) => page.locator(`article[data-link][data-job-id="${id}"]`);
  await expect(row(ids[0])).toContainText('link, 90% sure. Job in To decide');

  // The arrow takes one link out; Undo puts it back. Then the bin clears all three; Undo again.
  await row(ids[0]).getByRole('button', { name: /^Different job:/ }).click();
  await expect(rows).toHaveCount(2);
  await expect(bar(page)).toContainText(`Engineer, ${company} is its own job now.`);
  await page.waitForTimeout(400); // the bar takes no press just after it appears
  await bar(page).getByRole('button', { name: /^Undo/ }).click();
  await expect(rows).toHaveCount(3);
  await page.waitForTimeout(900); // the redrawn list takes no press at once
  await page.getByRole('button', { name: 'Clear all 3: they stay on their jobs' }).click();
  await expect(rows).toHaveCount(0);
  await expect(bar(page)).toContainText('Cleared. The 3 links stay on their jobs.');
  await page.waitForTimeout(400);
  await bar(page).getByRole('button', { name: /^Undo/ }).click();
  await expect(rows).toHaveCount(3);

  await page.waitForTimeout(900);
  await row(ids[1]).click();
  const pane = page.getByRole('region', { name: 'Open job' });
  await expect(pane.getByRole('columnheader', { name: /^This link/ })).toBeVisible();
  await expect(pane.getByRole('columnheader', { name: /^Your job/ })).toBeVisible();
  await expect(pane).toContainText(`This link is another post of Engineer (in To decide). The app was 90% sure, so it was added to that job.`);

  await page.goto(`/?job=${root}`);
  await page.getByRole('tab', { name: /post/i }).click();
  const others = page.getByRole('heading', { name: /^Other posts of this job/ });
  await expect(others).toContainText('3');
  await others.getByRole('button').click();
  await expect(page.locator('[data-other-posts] li').filter({ hasText: 'Added today, 90% sure' })).toHaveCount(3);

  // On a phone each target is 44 px tall and none lies on another, where a row wraps too.
  await page.setViewportSize({ width: 390, height: 844 });
  const targets = page.locator('[data-other-posts] li :is(a, button)');
  await expect(targets).toHaveCount(9); // the site, Compare and Different job, three times
  await expect(async () => { // a button grows to its phone size over a short transition
    const boxes = await targets.evaluateAll((all) => all.map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
    for (const box of boxes) expect(box.height).toBeGreaterThanOrEqual(44);
    boxes.forEach((p, i) => boxes.slice(i + 1).forEach((q) => expect(p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom).toBe(false)));
  }).toPass({ timeout: 5000 });
  await page.setViewportSize({ width: 1280, height: 800 });

  // Add jobs knows each of the three links: the link keeps its own line, and on the narrowest phone too.
  await page.goto('/');
  await page.getByRole('button', { name: 'Add jobs' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add jobs' });
  await dialog.getByRole('textbox', { name: 'Job links, one on each line' }).fill(urls.join('\n'));
  await dialog.getByRole('button', { name: 'Check 3 links' }).click();
  const answers = dialog.getByRole('list', { name: 'What each link is' }).getByRole('listitem');
  await expect(answers).toHaveCount(3);
  for (const i of [0, 1, 2]) await expect(answers.nth(i)).toContainText(`Already a post of Engineer, ${company} (in To decide)`);
  await expect(dialog.getByRole('button', { name: 'Nothing new to add' })).toBeDisabled();
  for (const i of [0, 1, 2]) expect((await answers.nth(i).locator('span[title]').boundingBox())!.width).toBeGreaterThan(200);
  await page.setViewportSize({ width: 320, height: 700 });
  for (const i of [0, 1, 2]) expect(await answers.nth(i).getByText(/^Already a post of/).evaluate((e) => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().right <= e.closest('li')!.getBoundingClientRect().right)).toBe(true);
  expect(await noOverflow(page)).toBe(true);
  await answers.nth(0).getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Engineer' })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('job')).toBe(String(root));
});

test('on a phone, a pasted link and a job picked in the menu become other posts of a job, and each Undo takes it back (backlog 69)', async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 360, height: 740 });
  const n = `${Date.now().toString(36)}-${test.info().repeatEachIndex}`;
  const ids: number[] = [];
  for (const title of ['Engineer', 'Engineer II']) {
    const id = await add(request, `https://acme.example/${title.replace(' ', '-')}-${n}?login`);
    await paste(request, id, `Company: Linking ${n}\nTitle: ${title}\nBuild and run services.`);
    await expect.poll(async () => (await list(request)).jobs.find((j) => j.id === id)?.status, { timeout: 60_000 }).toBe('ingested');
    ids.push(id);
  }
  const [root, second] = ids;
  await page.goto(`/?job=${root}`);
  await page.getByRole('tab', { name: /post/i }).click();
  await page.getByRole('button', { name: 'Add a link' }).click();
  const box = page.getByLabel('Link to another post of this job');
  await expect(box).toBeFocused();
  await box.fill(`https://careers${n}.example/jobs/1`);
  // The buttons stand under the input, and nothing makes the page wider.
  const add1 = page.getByRole('button', { name: 'Add', exact: true });
  expect((await add1.boundingBox())!.y).toBeGreaterThanOrEqual((await box.boundingBox())!.y + (await box.boundingBox())!.height);
  expect(await noOverflow(page)).toBe(true);
  await add1.click();
  const link = page.getByRole('link', { name: new RegExp(`careers${n}\\.example`) });
  await expect(link).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(link).toHaveCount(0);

  await page.goto(`/?job=${second}`);
  await page.getByRole('button', { name: /^More actions/ }).click();
  await page.getByRole('menuitem', { name: 'Same job as another...' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByPlaceholder('Title or company')).toBeFocused();
  expect(await dialog.evaluate((e) => { const b = e.getBoundingClientRect(); return [b.left >= 0, b.right <= innerWidth, b.bottom <= innerHeight, e.scrollWidth <= e.clientWidth]; })).toEqual([true, true, true, true]);
  await dialog.getByPlaceholder('Title or company').fill(`engineer linking ${n}`);
  await dialog.getByRole('button', { name: `Linking ${n}` }).click();
  await expect(bar(page)).toContainText('Now another post of Engineer');
  const folded = async () => (await list(request)).folded?.some((f) => f.jobId === second);
  expect(await folded()).toBe(true);
  await page.waitForTimeout(400); // the bar takes no press just after it appears
  await bar(page).getByRole('button', { name: /^Undo/ }).click();
  await expect.poll(folded).toBeFalsy();
  expect((await list(request)).jobs.find((j) => j.id === second)?.status).toBe('ingested');
});
