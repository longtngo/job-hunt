import { expect, test } from '@playwright/test';
import { patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Layout needs a real browser: a long link must not push its result badge out of the dialog.
test('Check results keep every badge inside the dialog for long links', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Add jobs' }).first().click();
  const long = 'https://jobs.ashbyhq.com/linear/d3bc1ced-3ce4-4086-a050-555055dbb1ff?utm_source=linkedin&ref=newsletter';
  await page.getByLabel('Job links').fill([long, 'hello'].join('\n'));
  await page.getByRole('button', { name: 'Check 1 link' }).click(); // a dry run: nothing is created

  const dialog = page.getByRole('dialog');
  for (const badge of ['New', 'Not a job link']) await expect(dialog.getByText(badge, { exact: true })).toBeVisible();
  const edge = (box: { x: number; width: number } | null) => (box ? box.x + box.width : Infinity);
  const right = edge(await dialog.boundingBox());
  for (const badge of ['New', 'Not a job link']) {
    expect(edge(await dialog.getByText(badge, { exact: true }).boundingBox())).toBeLessThanOrEqual(right);
  }
});

// Ten long links must not grow the dialog past the screen: the Check button has to stay reachable on a phone.
for (const [width, height] of [[360, 640], [640, 360]]) test(`the dialog stays on screen with many long links at ${width}x${height}`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await page.goto('/');
  await page.getByRole('button', { name: 'Add jobs' }).first().click();
  const links = Array.from({ length: 10 }, (_, i) => `https://www.linkedin.com/jobs/view/40${i}1234567/?refId=abc%3D%3D&trackingId=xyz%3D%3D&trk=flagship3_search_srp_jobs`);
  await page.getByLabel('Job links').fill(links.join('\n'));
  const dialog = page.getByRole('dialog');
  const box = await dialog.boundingBox();
  expect(box && box.y >= 0 && box.y + box.height <= height).toBe(true);
  await page.getByRole('button', { name: 'Check 10 links' }).click({ timeout: 5000 });
  await expect(dialog.getByText('New', { exact: true }).first()).toBeVisible();
  const add = page.getByRole('button', { name: 'Add 10 new jobs' });
  await add.scrollIntoViewIfNeeded(); // reachable: on a short screen the dialog scrolls
  await expect(add).toBeInViewport();
});
