import { expect, test } from '@playwright/test';

// Layout needs a real browser: a long link must not push its result badge out of the dialog.
test('Check results keep every badge inside the dialog for long links', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Add jobs' }).first().click();
  const long = 'https://jobs.ashbyhq.com/linear/d3bc1ced-3ce4-4086-a050-555055dbb1ff?utm_source=linkedin&ref=newsletter';
  await page.getByLabel('Job links').fill([long, 'hello world'].join('\n'));
  await page.getByRole('button', { name: 'Check 2 links' }).click(); // a dry run: nothing is created

  const dialog = page.getByRole('dialog');
  for (const badge of ['New', 'Not a job link']) await expect(dialog.getByText(badge, { exact: true })).toBeVisible();
  const edge = (box: { x: number; width: number } | null) => (box ? box.x + box.width : Infinity);
  const right = edge(await dialog.boundingBox());
  for (const badge of ['New', 'Not a job link']) {
    expect(edge(await dialog.getByText(badge, { exact: true }).boundingBox())).toBeLessThanOrEqual(right);
  }
});
