import { expect, test } from '@playwright/test';

// The e2e API's LinkedIn browser is real: Log in, Check now, Read my profile and Log out are never pressed here.
test('Integrations: add LinkedIn without a login, paste a profile, remove it', async ({ page }) => {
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
  await page.getByRole('button', { name: 'Profile & settings' }).click();
  await page.getByRole('tab', { name: 'Integrations' }).click();
  await expect(page.getByText('No integrations yet')).toBeVisible();

  await page.getByRole('button', { name: 'Add integration' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('LinkedIn', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Next' }).click();
  await expect(dialog.getByText('Step 2 of 2')).toBeVisible();
  await expect.poll(() => views).toEqual(['POST']); // the guard guards: no Chrome was started
  await dialog.getByRole('button', { name: /^Skip/ }).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByText('No login', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Upload PDF' })).toBeVisible();
  await page.getByRole('button', { name: 'Paste text' }).click();
  await page.getByLabel('LinkedIn profile text').fill('Senior engineer. About: builds things. Skills: TypeScript.');
  await page.getByRole('button', { name: 'Save text' }).click();
  await expect(page.getByText(/^Pasted .*\(\d+ characters\)/)).toBeVisible();

  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('Remove LinkedIn?')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByText('No integrations yet')).toBeVisible();
  expect(views).toEqual(['POST']);
  expect(forbidden).toEqual([]);
});
