import { expect, test } from '@playwright/test';

// A toast's button works with a real mouse click while the job panel (a modal) is open, and the click does not close the panel.
const H = { 'x-job-hunt': '1' };

test("a toast's Undo can be clicked while the job panel is open", async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const company = `ToastPtr${Date.now().toString(36)}`;
  const r = await request.post('/api/jobs/manual', { headers: H, data: { company, title: 'Engineer', description: `Company: ${company}\nBuild services.` } });
  expect(r.ok()).toBe(true);
  const { id } = ((await r.json()) as { created: { id: number } }).created;
  try {
    await page.goto('/');
    await page.locator('[aria-labelledby="inbox-todecide"] article').filter({ hasText: company }).click({ timeout: 60_000 });
    await page.getByRole('button', { name: 'Choose snooze time' }).click();
    await page.getByRole('menuitem', { name: /^1 hour/ }).click();
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: `Snoozed ${company} until` });
    await expect(toast).toBeVisible({ timeout: 30_000 });
    await toast.getByRole('button', { name: 'Undo' }).click({ timeout: 10_000 });
    await expect.poll(async () => ((await (await request.get(`/api/jobs/${id}`)).json()) as { status: string }).status, { timeout: 30_000 }).not.toBe('snoozed');
    await page.waitForTimeout(800); // past the panel's close animation, which would still show it
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.locator('[data-snooze-from="main"]')).toBeFocused(); // not on the panel itself
  } finally {
    await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
  }
});

test("a toast's action can be clicked while a dialog is open, and the dialog stays", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Add jobs' }).first().click({ timeout: 60_000 });
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.evaluate(async () => { // the app's own sonner module, so the toast lands in its toaster
    const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/deps\/sonner\.js/.test(n))!;
    const m = await import(/* @vite-ignore */ url);
    m.toast('Dialog probe', { duration: 60_000, action: { label: 'Act', onClick: () => { (window as { acted?: boolean }).acted = true; } } });
  });
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Dialog probe' });
  await expect(toast).toBeVisible();
  await page.waitForTimeout(700); // past the toast's entrance
  await toast.getByRole('button', { name: 'Act' }).click();
  await expect.poll(() => page.evaluate(() => (window as { acted?: boolean }).acted)).toBe(true);
  await page.waitForTimeout(800); // past a close animation
  await expect(page.getByRole('dialog')).toBeVisible();
});
