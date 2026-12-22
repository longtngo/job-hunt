import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { clickToast } from './support';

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
    // another toast in front of ours, as another spec's waking job puts one
    await page.evaluate(async () => {
      const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/deps\/sonner\.js/.test(n))!;
      const m = await import(/* @vite-ignore */ url);
      m.toast('Cover probe', { duration: 60_000 });
    });
    await expect(toast).toHaveAttribute('data-front', 'false');
    await clickToast(page, toast, 'Undo');
    await expect.poll(async () => ((await (await request.get(`/api/jobs/${id}`)).json()) as { status: string }).status, { timeout: 30_000 }).not.toBe('snoozed');
    await page.waitForTimeout(800); // past the panel's close animation, which would still show it
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('dialog').locator('[data-snooze-from="main"]')).toBeFocused(); // not on the panel itself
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
  await clickToast(page, toast, 'Act');
  await expect.poll(() => page.evaluate(() => (window as { acted?: boolean }).acted)).toBe(true);
  await page.waitForTimeout(800); // past a close animation
  await expect(page.getByRole('dialog')).toBeVisible();
});

// Keyboard: Alt+T focuses sonner's toast list, and a modal's focus trap must let it.
const tabToButton = async (page: Page, name: string) => {
  for (let i = 0; i < 15; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate((n) => document.activeElement?.textContent?.trim() === n && !!document.activeElement.closest('[data-sonner-toaster]'), name)) return;
  }
  throw new Error(`never focused ${name}`);
};
const focusInToaster = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('section:has([data-sonner-toaster])'));

test("Alt+T then Tab reaches a toast's Undo while the job panel is open", async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const company = `ToastKbd${Date.now().toString(36)}`;
  const r = await request.post('/api/jobs/manual', { headers: H, data: { company, title: 'Engineer', description: `Company: ${company}\nBuild services.` } });
  expect(r.ok()).toBe(true);
  const { id } = ((await r.json()) as { created: { id: number } }).created;
  try {
    await page.goto('/');
    await page.locator('[aria-labelledby="inbox-todecide"] article').filter({ hasText: company }).click({ timeout: 60_000 });
    await page.getByRole('button', { name: 'Choose snooze time' }).click();
    await page.getByRole('menuitem', { name: /^1 hour/ }).click();
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: `Snoozed ${company} until` })).toBeVisible({ timeout: 30_000 });
    // The toast shows on the mutation's success, the panel takes focus back only when the refetched status lands: a refetch mid-Tab undoes the hand-off.
    await expect(page.getByRole('dialog').locator('[data-snooze-from="change"]')).toBeFocused({ timeout: 30_000 });
    await page.waitForTimeout(700); // past the toast's entrance
    await page.keyboard.press('Alt+t');
    await expect.poll(() => focusInToaster(page)).toBe(true);
    await tabToButton(page, 'Undo');
    await page.keyboard.press('Enter');
    await expect.poll(async () => ((await (await request.get(`/api/jobs/${id}`)).json()) as { status: string }).status, { timeout: 30_000 }).not.toBe('snoozed');
    await page.waitForTimeout(800);
    await expect(page.getByRole('dialog')).toBeVisible();
  } finally {
    await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
  }
});

test('Alt+T then Tab reaches a toast action while a dialog is open', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Add jobs' }).first().click({ timeout: 60_000 });
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/deps\/sonner\.js/.test(n))!;
    const m = await import(/* @vite-ignore */ url);
    m.toast('Dialog probe', { duration: 60_000, action: { label: 'Act', onClick: () => { (window as { acted?: boolean }).acted = true; } } });
  });
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Dialog probe' })).toBeVisible();
  await page.waitForTimeout(700);
  await page.keyboard.press('Alt+t');
  await expect.poll(() => focusInToaster(page)).toBe(true);
  await tabToButton(page, 'Act');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => (window as { acted?: boolean }).acted)).toBe(true);
  await page.waitForTimeout(800);
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('with no toast interaction, Tab stays inside an open dialog', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Add jobs' }).first().click({ timeout: 60_000 });
  await expect(page.getByRole('dialog')).toBeVisible();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role=dialog]'))).toBe(true);
  }
});

// Leaving the toaster, Escape from it, and no-modal focus return (fix round 1).
const addJobs = async (page: Page) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Add jobs' }).first().click({ timeout: 60_000 });
  await expect(page.getByRole('dialog')).toBeVisible();
};
const probeToast = async (page: Page) => {
  await page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/deps\/sonner\.js/.test(n))!;
    const m = await import(/* @vite-ignore */ url);
    m.toast('Dialog probe', { duration: 60_000, action: { label: 'Act', onClick: () => { (window as { acted?: boolean }).acted = true; } } });
  });
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Dialog probe' })).toBeVisible();
  await page.waitForTimeout(700);
};
const markFocus = (page: Page) => page.evaluate(() => { (window as { before?: Element | null }).before = document.activeElement; });
const focusBack = (page: Page) => page.evaluate(() => document.activeElement === (window as { before?: Element | null }).before);
const inDialog = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[role=dialog]'));
// opens the job panel with an Undo toast showing (the first existing test's steps); returns cleanup
const panelWithToast = async (page: Page, request: APIRequestContext) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const company = `ToastEsc${Date.now().toString(36)}`;
  const r = await request.post('/api/jobs/manual', { headers: H, data: { company, title: 'Engineer', description: `Company: ${company}\nBuild services.` } });
  expect(r.ok()).toBe(true);
  const { id } = ((await r.json()) as { created: { id: number } }).created;
  await page.goto('/');
  await page.locator('[aria-labelledby="inbox-todecide"] article').filter({ hasText: company }).click({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Choose snooze time' }).click();
  await page.getByRole('menuitem', { name: /^1 hour/ }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: `Snoozed ${company} until` })).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(700);
  return () => request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
};

test('Shift+Tab out of the toaster lands back inside the Add jobs dialog', async ({ page }) => {
  await addJobs(page);
  await probeToast(page);
  await page.keyboard.press('Alt+t');
  await expect.poll(() => focusInToaster(page)).toBe(true);
  await page.keyboard.press('Shift+Tab');
  await expect.poll(() => inDialog(page)).toBe(true);
});

test('Shift+Tab out of the toaster lands back inside the job panel', async ({ page, request }) => {
  const cleanup = await panelWithToast(page, request);
  try {
    await page.keyboard.press('Alt+t');
    await expect.poll(() => focusInToaster(page)).toBe(true);
    await page.keyboard.press('Shift+Tab');
    await expect.poll(() => inDialog(page)).toBe(true);
  } finally { await cleanup(); }
});

test('Escape from the toaster collapses it, keeps the Add jobs dialog and returns focus', async ({ page }) => {
  await addJobs(page);
  await probeToast(page);
  await markFocus(page);
  await page.keyboard.press('Alt+t');
  await expect.poll(() => focusInToaster(page)).toBe(true);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await focusBack(page)).toBe(true);
  await expect(page.locator('[data-sonner-toast]').first()).toHaveAttribute('data-expanded', 'false');
});

test('Escape from the toaster collapses it, keeps the job panel and returns focus', async ({ page, request }) => {
  const cleanup = await panelWithToast(page, request);
  try {
    await markFocus(page);
    await page.keyboard.press('Alt+t');
    await expect.poll(() => focusInToaster(page)).toBe(true);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await focusBack(page)).toBe(true);
    await expect(page.locator('[data-sonner-toast]').first()).toHaveAttribute('data-expanded', 'false');
  } finally { await cleanup(); }
});

test('with no modal, sonner returns focus to Add jobs after a toast action by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // No jobs: another file's wake toast would outlast ours, and sonner hands focus back only when the last toast goes.
  await page.route((u) => u.pathname === '/api/jobs', (route) => route.fulfill({ json: { jobs: [], noProfile: false, rejected: [], line: 5 } }));
  await page.goto('/');
  const add = page.getByRole('button', { name: 'Add jobs' }).first();
  await add.waitFor({ timeout: 60_000 });
  await probeToast(page);
  await add.focus();
  await page.keyboard.press('Alt+t');
  await expect.poll(() => focusInToaster(page)).toBe(true);
  await tabToButton(page, 'Act');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => (window as { acted?: boolean }).acted)).toBe(true);
  await expect(add).toBeFocused();
});
