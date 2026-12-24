import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { barReady, jobBox } from './support';

// Words typed on after a text box are never shortcuts.
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
const added: number[] = [];
test.afterAll(async ({ request }) => {
  // The company typed by hand is a job too: the tracker counts every job left to score.
  const { jobs } = (await (await request.get('/api/jobs')).json()) as { jobs: { id: number; company: string | null }[] };
  added.push(...jobs.filter((j) => /^Typed \d+$/.test(j.company ?? '')).map((j) => j.id));
  for (const id of added) await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
});
async function seed(request: APIRequestContext, company: string, status?: 'applied') {
  const made = await request.post('/api/jobs/manual', { headers: H, data: { company, title: 'Engineer', description: `Company: ${company}\nBuild services.` } });
  expect(made.ok()).toBe(true);
  const { created: { id } } = (await made.json()) as { created: { id: number } };
  added.push(id);
  if (status) expect((await request.patch(`/api/jobs/${id}/status`, { headers: H, data: { status } })).ok()).toBe(true);
  return id;
}
const read = async (request: APIRequestContext, id: number) => (await request.get(`/api/jobs/${id}`)).json() as Promise<{ status: string; snoozeUntil: string | null }>;
const chat = (page: Page) => page.getByRole('region', { name: 'Chat' });
const box = (page: Page) => chat(page).getByRole('textbox', { name: 'Message' });
const list = (page: Page) => page.getByRole('dialog', { name: 'Keyboard shortcuts' });
const SIZES = [['1440', { viewport: { width: 1440, height: 900 } }], ['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]] as const;
type Press = (of: Locator) => Promise<void>;

/** Each leaves a text box by Enter (or, for the two boxes Enter does not leave, stays in it). */
const BOXES: [string, 'applied' | undefined, (page: Page, press: Press) => Promise<void>][] = [
  ['a score note', undefined, async (page, press) => {
    await press(jobBox(page).getByRole('button', { name: /note on Skills$/ }));
    await page.keyboard.type('great team', { delay: 40 });
  }],
  ['a company name', undefined, async (page, press) => {
    await press(page.getByRole('button', { name: /^Add jobs?$/ }).first());
    await press(page.getByRole('tab', { name: 'Enter by hand' }));
    await page.getByRole('textbox', { name: 'Job title' }).fill('Engineer');
    await press(page.getByRole('textbox', { name: 'Company', exact: true }));
    await page.keyboard.type(`Typed ${Date.now()}`, { delay: 30 });
  }],
  ['a round', 'applied', async (page, press) => {
    await press(jobBox(page).getByRole('tab', { name: /^Progress/ }));
    await press(jobBox(page).getByRole('button', { name: 'Add a round' }));
    await press(page.locator('#r-kind'));
    await page.keyboard.type('Phone call', { delay: 40 });
  }],
  ['the search', undefined, async (page, press) => {
    const search = page.getByRole('searchbox', { name: 'Find a job' });
    if (await search.count() === 0) await press(page.getByRole('button', { name: 'Find a job' }));
    await press(search);
    await page.keyboard.type('zzqq', { delay: 40 });
  }],
  ['a reason after Pass', undefined, async (page, press) => {
    await press(jobBox(page).getByRole('button', { name: 'Pass', exact: true }));
    await page.getByRole('button', { name: 'Add a reason' }).waitFor(WAIT);
    await barReady(page); // the message bar ignores a pointer for its first 350 ms
    await press(page.getByRole('button', { name: 'Add a reason' }));
    await expect(page.getByRole('textbox', { name: 'Reason' })).toBeFocused();
    await page.keyboard.type('too junior', { delay: 40 });
  }],
  ['a follow-up reason', 'applied', async (page, press) => {
    // A phone's bar has no bell: the follow-up is in "...".
    await expect(jobBox(page).getByRole('button', { name: /^More actions/ })).toBeVisible(WAIT);
    const bell = jobBox(page).getByRole('button', { name: /^(Set follow-up|Follow up )/ });
    await press(await bell.count() ? bell : jobBox(page).getByRole('button', { name: /^More actions/ }));
    await press(page.getByRole('menuitem', { name: /the reason|a reason/ }));
    await press(page.getByRole('textbox', { name: 'Reason' }));
    await page.keyboard.type(' soon', { delay: 40 });
  }],
];
for (const [size, use] of SIZES) {
  for (const [what, status, leave] of BOXES) {
    test(`${size}: words typed on after ${what} and Enter decide nothing`, async ({ browser, request }) => {
      test.setTimeout(60_000);
      const id = await seed(request, `Walnut ${size} ${what}`, status);
      // After a Pass the next job opens: it must stay as it is too.
      const context = await browser.newContext(use);
      const page = await context.newPage();
      await page.addInitScript(() => localStorage.setItem('jh.afterMove', '"stay"'));
      const press: Press = (of) => (size === 'phone' ? of.tap() : of.click());
      // A phone's job page covers the top bar: the search and Add jobs are used from the list.
      if (size === 'phone' && (what === 'the search' || what === 'a company name')) await page.goto('/');
      else { await page.goto(`/?job=${id}`); await expect(jobBox(page)).toBeVisible(WAIT); }
      await leave(page, press);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(400);
      const before = await read(request, id);
      const writes: string[] = [];
      page.on('request', (r) => { if (r.method() !== 'GET' && !/viewed|wake-seen|\/run$/.test(r.url())) writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
      // What is open: a letter that acted would open a menu, a box or a chat.
      const open = () => page.locator('[role="menu"], [role="dialog"], [data-chat]').count();
      const shown = await open();
      for (const words of ['pay could be better', 'also a senior scope']) await page.keyboard.type(words, { delay: 100 });
      await page.waitForTimeout(500);
      expect(writes).toEqual([]);
      expect(await open()).toBe(shown);
      const after = await read(request, id);
      expect([after.status, after.snoozeUntil]).toEqual([before.status, before.snoozeUntil]);
      await context.close();
    });
  }

  test(`${size}: after a text box the shortcuts are back at once by a press, Tab or Escape`, async ({ browser, request }) => {
    const id = await seed(request, `Yew ${size}`);
    const context = await browser.newContext(use);
    const page = await context.newPage();
    const press: Press = (of) => (size === 'phone' ? of.tap() : of.click());
    await page.goto(`/?job=${id}`);
    for (const out of ['a press', 'Tab', 'Escape']) {
      await press(jobBox(page).getByRole('button', { name: /note on Skills$/ }));
      await page.keyboard.type('ok', { delay: 40 });
      if (out === 'a press') { await page.keyboard.press('Enter'); await expect(jobBox(page).getByRole('textbox', { name: 'Note on Skills' })).toHaveCount(0); await press(jobBox(page).locator('[data-job-title]')); }
      else await page.keyboard.press(out);
      await page.keyboard.press('?');
      await expect(list(page), out).toBeVisible({ timeout: 1000 });
      await page.keyboard.press('Escape');
      await expect(list(page)).toHaveCount(0);
    }
    await context.close();
  });
}
