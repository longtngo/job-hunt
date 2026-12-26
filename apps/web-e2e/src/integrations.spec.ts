import { expect, test } from '@playwright/test';
import { openSettings, settingsPage, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The e2e API's LinkedIn browser is real: Log in, Check now, Read my profile and Log out are never pressed here.
test('Accounts: add LinkedIn without a login, paste a profile, remove it', async ({ page }) => {
  // Context-level guard: Check now, the profile read, Log out, and any view request other than the refused POST below
  // never reach the API. A page route wins over a context route, so the POST /view the page route answers never lands here.
  const forbidden: string[] = [];
  await page.context().route(/\/api\/integrations\/linkedin\/(check|profile\/read|logout|view)(\/|\?|$)/, (route) => {
    forbidden.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    return route.abort('blockedbyclient');
  });

  // Step 2 of the wizard POSTs /view on arrival, which would start Chrome toward LinkedIn: refuse it here.
  const views: string[] = [];
  await page.route('**/api/integrations/linkedin/view', (route) => {
    views.push(route.request().method());
    return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'blocked in e2e' }) });
  });

  await page.goto('/');
  await openSettings(page);
  await settingsPage(page, 'Accounts').click();
  await expect(page.getByText(/^No accounts yet/)).toBeVisible();

  await page.getByRole('button', { name: 'Add account' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('LinkedIn', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: /^LinkedIn/ }).click();
  await expect(dialog.getByText('Step 2 of 2')).toBeVisible();
  await expect.poll(() => views).toEqual(['POST']); // the guard guards: no Chrome was started
  await dialog.getByRole('button', { name: /^Skip/ }).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByText('Not logged in.')).toBeVisible();
  const other = async (name: string) => {
    await page.getByRole('button', { name: /^(Replace|Add it another way)$/ }).click();
    await page.getByRole('menuitem', { name }).click();
  };
  await other('Paste text');
  await page.getByLabel('LinkedIn profile text').fill('Senior engineer. About: builds things. Skills: TypeScript.');
  // What was typed survives looking at the other way of adding it, and leaving the page asks first.
  await other('Upload a PDF');
  await expect(page.getByText('Upload a PDF of your profile')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByLabel('LinkedIn profile text')).toHaveValue('Senior engineer. About: builds things. Skills: TypeScript.');
  await settingsPage(page, 'App Theme').click();
  await page.getByRole('dialog', { name: 'Save your changes?' }).getByRole('button', { name: 'Stay here' }).click();
  await expect(page.getByLabel('LinkedIn profile text')).toBeVisible();
  await page.getByRole('button', { name: 'Save text' }).click();
  await expect(page.getByText(/^Pasted .*\(\d+ characters\)/)).toBeVisible();

  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('Remove LinkedIn?')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByText(/^No accounts yet/)).toBeVisible();
  expect(views).toEqual(['POST']);
  expect(forbidden).toEqual([]);
});

// By real touch: the login's dialog ends only through Cancel or X, and focus is never left on nothing.
test.describe('phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test('the login fills the screen and ends only through Cancel; adding and removing keep focus', async ({ page }) => {
    // Every LinkedIn route that would start the browser is answered here.
    await page.route(/\/api\/integrations\/linkedin\/view(\/|\?|$)/, (route) => route.fulfill({ status: 409, json: { message: 'blocked in e2e' } }));
    const onBody = () => page.evaluate(() => new Promise<boolean>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(!document.activeElement || document.activeElement === document.body)))));
    // Reached from inside the app, so the browser's Back has a page to go to.
    await page.goto('/');
    await page.getByRole('button', { name: /^Profile menu/ }).tap();
    await page.getByRole('menuitem', { name: 'Accounts' }).tap();
    await page.getByRole('button', { name: 'Add account' }).tap();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /^LinkedIn/ }).tap();
    await expect(dialog.getByText('Log in to LinkedIn')).toBeVisible();
    await expect.poll(async () => (await dialog.boundingBox())!.width).toBe(390);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    // The browser's Back does not end a login: the dialog and the address stay.
    const at = page.url();
    await page.goBack();
    await expect(page).toHaveURL(at);
    await expect(dialog.getByText('Log in to LinkedIn')).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).tap();
    await expect(dialog).toBeHidden();
    expect(await onBody()).toBe(false);
    await page.getByRole('button', { name: 'Add account' }).tap();
    await dialog.getByRole('button', { name: /^LinkedIn/ }).tap();
    await dialog.getByRole('button', { name: /^Skip/ }).tap();
    await expect(page.getByText('Not logged in.')).toBeVisible();
    await expect.poll(onBody).toBe(false);
    // What the menu opens takes the focus.
    await page.getByRole('button', { name: 'Add it another way' }).tap();
    await page.getByRole('menuitem', { name: 'Paste text' }).tap();
    await expect(page.getByLabel('LinkedIn profile text')).toBeFocused();
    await page.getByRole('button', { name: 'Add it another way' }).tap();
    await page.getByRole('menuitem', { name: 'Upload a PDF' }).tap();
    await expect(page.getByRole('button', { name: 'Choose file' })).toBeFocused();
    await page.getByRole('button', { name: 'Remove', exact: true }).tap();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).tap();
    await expect(page.getByText(/^No accounts yet/)).toBeVisible();
    await expect.poll(onBody).toBe(false);
  });

  test('a secret answer\'s Show is a finger wide and tall', async ({ page, request }) => {
    const made = await request.post('/api/apply/answers', { headers: { 'x-job-hunt': '1' }, data: { question: 'Social Security Number (made up)', answer: '000-00-0000' } });
    const { id } = (await made.json()) as { id: number };
    try {
      await page.goto('/?tab=settings&section=apply');
      const box = (await page.getByRole('button', { name: /^Show answer to Social/ }).boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    } finally {
      await request.delete(`/api/apply/answers/${id}`, { headers: { 'x-job-hunt': '1' } });
    }
  });
});
