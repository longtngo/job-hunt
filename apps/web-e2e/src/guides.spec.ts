import { expect, test, type Page, type Route } from '@playwright/test';
import { barReady, frames, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The guides in a real browser: setup, the browser extension and adding jobs. The API is answered here, so nothing is written to the
// shared one, and every save can be held for 1.5 s and refused.
const wait = (ms = 1500) => new Promise((r) => setTimeout(r, ms));
const focused = (page: Page) => page.evaluate(() => { const a = document.activeElement; return a === document.body || !a ? 'body' : `${a.tagName} ${(a.getAttribute('aria-label') ?? a.textContent ?? '').trim().slice(0, 30)}`; });
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true };

async function serve(page: Page, on: (path: string, route: Route) => Promise<unknown> | undefined = () => undefined) {
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (await on(path, route) !== undefined) return;
    if (path === '/api/jobs' && route.request().method() === 'GET') return route.fulfill({ json: { jobs: [], noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/health') return route.fulfill({ json: { ok: true, version: 't', commit: 't' } });
    return route.fulfill({ json: {} });
  });
}

const refuse = async (route: Route) => { await wait(); await route.fulfill({ status: 400, json: { message: 'Not this time' } }); return true; };

test.describe('add jobs on a phone, by touch', () => {
  test.use(PHONE);

  test('pasted links and a half typed job are kept through the X, Cancel, Escape and a page change; a refused save keeps them too', async ({ page }) => {
    await serve(page, (path, route) => (route.request().method() === 'POST' && path.startsWith('/api/jobs') ? refuse(route) : undefined));
    await page.goto('/');
    const dialog = page.getByRole('dialog');
    const openAdd = () => page.getByRole('button', { name: 'Add jobs' }).first().tap();
    await openAdd();
    await expect.poll(() => dialog.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 }); // the whole screen, once it has grown in
    const links = dialog.getByLabel('Job links');
    await links.fill('https://a.test/1');
    for (const close of [
      () => dialog.getByRole('button', { name: 'Close' }).tap(),
      () => dialog.getByRole('button', { name: 'Cancel' }).tap(),
      () => page.keyboard.press('Escape'),
      () => page.goBack(),
    ]) {
      await close();
      await expect(dialog).toHaveCount(0);
      await frames(page);
      expect(await focused(page)).not.toBe('body');
      await openAdd();
      await expect(links).toHaveValue('https://a.test/1');
    }
    await dialog.getByRole('button', { name: 'Check 1 link' }).tap();
    await expect(page.locator('[data-message-bar]').getByText('Not this time')).toBeVisible();
    await expect(links).toHaveValue('https://a.test/1');

    await dialog.getByRole('tab', { name: 'Type it in' }).tap();
    await dialog.getByLabel('Company').fill('Acme');
    await dialog.getByLabel('Job title').fill('Engineer');
    await dialog.getByRole('button', { name: 'Save job' }).tap();
    await expect(dialog.getByRole('alert')).toContainText('Not this time');
    expect(await focused(page)).not.toBe('body');
    await dialog.getByRole('button', { name: 'Cancel' }).tap();
    await openAdd();
    await expect(dialog.getByLabel('Company')).toHaveValue('Acme');
    for (const name of ['Close', 'Cancel', 'Save job', 'Try again']) {
      const b = dialog.getByRole('button', { name });
      if (await b.count()) await expect.poll(async () => Math.round((await b.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
    }
  });
});

test('a click outside keeps the half typed job; each link says its outcome after a refused Restore and add', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const url = 'https://a.test/1', old = 'https://a.test/2';
  await serve(page, (path, route) => {
    const req = route.request();
    if (path === '/api/jobs' && req.method() === 'POST') {
      return (req.postDataJSON() as { dryRun?: boolean }).dryRun
        ? route.fulfill({ json: { created: [], new: [url], duplicates: [], archived: [{ url: old, id: 9, archivedAt: '2026-11-03T10:00:00.000Z' }], invalid: ['hello'], repeatedInBatch: [] } }).then(() => true)
        : refuse(route);
    }
    return path === '/api/jobs/9' && req.method() === 'PATCH' ? refuse(route) : undefined;
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Add jobs' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Type it in' }).click();
  await dialog.getByLabel('Company').fill('Half');
  await page.mouse.click(20, 780);
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Add jobs' }).first().click();
  await expect(dialog.getByLabel('Company')).toHaveValue('Half');
  await dialog.getByRole('tab', { name: 'Paste links' }).click();
  await dialog.getByLabel('Job links').fill([url, old, 'hello'].join('\n'));
  await dialog.getByRole('button', { name: 'Check 2 links' }).click();
  await expect(dialog.getByRole('listitem')).toHaveText([/New/, /Archived Nov 3/, /Not a job link/]);
  await dialog.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText('Not this time').first()).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Restore' })).toBeVisible();
  const add = dialog.getByRole('button', { name: 'Add 1 new job' });
  await add.click();
  await expect(dialog.getByRole('button', { name: 'Adding...' })).toBeFocused();
  await page.keyboard.press('Escape'); // the box waits for the answer
  await expect(dialog).toBeVisible();
  await expect(add).toBeVisible();
  await expect(add).toBeFocused();
});

test('the setup page: sign in held and refused, sign out asked first, resume refused; focus stays on its step', async ({ page }) => {
  let signedIn = false;
  await serve(page, (path, route) => {
    if (path === '/api/health') return route.fulfill({ json: { ok: true, version: 't', commit: 't', shell: { apply: { queued: 0, running: false, paused: false } } } }).then(() => true);
    if (path === '/api/setup') return route.fulfill({ json: { done: false } }).then(() => true);
    if (path === '/api/ai/auth') return route.fulfill({ json: { loggedIn: signedIn, errors: 0 } }).then(() => true);
    if (path === '/api/browser') return route.fulfill({ json: { installed: true, installing: false, percent: null, error: null } }).then(() => true);
    if (path === '/api/profile') return route.fulfill({ json: { resumeFile: null, preferences: {} } }).then(() => true);
    return path === '/api/ai/auth/login' || path === '/api/ai/auth/logout' || path === '/api/profile/resume' ? refuse(route) : undefined;
  });
  await page.goto('/');
  const heading = (name: string) => page.getByRole('heading', { name: new RegExp(`^${name}`) });
  const signIn = page.getByRole('button', { name: 'Sign in with Claude' });
  await signIn.click();
  await expect(signIn).toBeFocused(); // held: the pressed button keeps focus
  await expect(page.getByRole('alert')).toContainText('Not this time');
  await frames(page);
  expect(await focused(page)).not.toBe('body');

  await page.getByLabel('Resume file').setInputFiles({ name: 'r.pdf', mimeType: 'application/pdf', buffer: Buffer.from('x') });
  await expect(page.getByText('Reading r.pdf...')).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Not this time' })).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Choose file' })).toBeVisible();

  signedIn = true;
  await page.reload(); // setup left and taken up again
  await page.getByRole('button', { name: 'Sign out' }).click();
  await frames(page);
  expect(await focused(page)).toContain('Sign in with Claude');
  await expect(heading('Sign in with Claude')).toBeFocused();
  const yes = page.getByRole('button', { name: 'Sign out', exact: true });
  await yes.click();
  await expect(page.getByRole('alert')).toContainText('Not this time');
  await expect(yes).toBeVisible();
});

test.describe('against the real API, on a phone by touch', () => {
  test.use(PHONE);

  test('a save by hand is said, its Undo takes the job away and puts the text back; Clear and its Undo work over the box', async ({ page }) => {
    const company = `Takeback ${Date.now()}`;
    await page.goto('/');
    const dialog = page.getByRole('dialog');
    const openAdd = () => page.getByRole('button', { name: 'Add jobs' }).first().tap();
    await openAdd();
    await expect(dialog.getByLabel('Job links')).toBeFocused();
    await dialog.getByRole('tab', { name: 'Type it in' }).tap();
    await dialog.getByLabel('Company').fill(company);
    await dialog.getByLabel('Job title').fill('Engineer');
    await dialog.getByLabel('Link to the post').fill(`https://example.com/undo/${Date.now()}`);
    await dialog.getByRole('button', { name: 'Save job' }).tap();
    await expect(page.locator('[data-message-bar]').getByText(`Saved ${company}, Engineer to your Inbox.`)).toBeVisible();
    const row = page.locator('article').filter({ hasText: company });
    await expect(row).toHaveCount(1);
    await barReady(page); // the message bar ignores a pointer for its first 350 ms
    await page.getByRole('button', { name: 'Undo', exact: true }).tap();
    await expect(page.locator('[data-message-bar]').getByText(`${company}, Engineer is taken out again. What you typed is in Add jobs.`)).toBeVisible();
    await expect(row).toHaveCount(0);
    // Never a button that acts: the page's heading takes the focus.
    await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute('data-focus-home'))).toBe(true);

    await openAdd();
    await expect(dialog.getByLabel('Company')).toHaveValue(company);
    // (Not a tap: a finger reaches nothing that acts for 2 s after it pressed the message's Undo, and this test's focus check hangs on its pace.)
    await dialog.getByRole('button', { name: 'Clear' }).dispatchEvent('click');
    await expect(dialog.getByLabel('Company')).toHaveValue('');
    await expect(dialog.getByLabel('Company')).toBeFocused();
    await expect(page.locator('[data-message-bar]')).toContainText('Cleared what you typed');
    await barReady(page); // the message bar ignores a pointer for its first 350 ms
    await page.locator('[data-message-bar]').getByRole('button', { name: 'Undo', exact: true }).tap();
    await expect(dialog).toBeVisible(); // a press on the message leaves the box up
    await expect(dialog.getByLabel('Company')).toHaveValue(company);
    await expect(dialog.getByLabel('Company')).toBeFocused();
    // The same link saves again: the job was taken away, not put aside.
    await dialog.getByRole('button', { name: 'Save job' }).dispatchEvent('click'); // as above
    await expect(row).toHaveCount(1);
    // Taken back while the new job is the open one: it closes, not left as a job that is gone.
    await row.dispatchEvent('click'); // as above: a list row is held too
    await expect(page).toHaveURL(/job=\d+/);
    await expect(page.locator('[data-message-bar]')).toContainText(`Saved ${company}, Engineer to your Inbox.`);
    await barReady(page);
    await page.locator('[data-message-bar]').getByRole('button', { name: 'Undo', exact: true }).tap();
    await expect(page.locator('[data-message-bar]').getByText(`${company}, Engineer is taken out again.`, { exact: false })).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(page.getByText("This job isn't here any more")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute('data-focus-home'))).toBe(true);
  });
});
