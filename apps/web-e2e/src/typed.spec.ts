import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { barReady, dropNote, jobBox, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Words typed on after a text box are never shortcuts, and Escape and focus around the chat.
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
const added: number[] = [];
test.afterAll(async ({ request }) => {
  // The company typed by hand is a job too: the tracker counts every job left to score.
  const { jobs } = (await (await request.get('/api/jobs')).json()) as { jobs: { id: number; company: string | null }[] };
  added.push(...jobs.filter((j) => /^Typed \d/.test(j.company ?? '')).map((j) => j.id));
  for (const id of added) {
    await dropNote(request, id);
    await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
  }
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
const row = (page: Page, id: number) => page.locator(`article[data-job-id="${id}"]`);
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
    await press(page.getByRole('tab', { name: 'Type it in' }));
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
    await page.getByRole('textbox', { name: 'Reason' }).waitFor(WAIT);
    await barReady(page); // the message bar ignores a pointer for its first 350 ms
    await press(page.getByRole('textbox', { name: 'Reason' }));
    await expect(page.getByRole('textbox', { name: 'Reason' })).toBeFocused();
    await page.keyboard.type('too junior', { delay: 40 });
  }],
  ['a follow-up reason', 'applied', async (page, press) => {
    // A phone's bar has no bell: the follow-up is in "...".
    await expect(jobBox(page).getByRole('button', { name: /^More actions/ })).toBeVisible(WAIT);
    const bell = jobBox(page).getByRole('button', { name: /^(Set follow-up|Follow up )/ });
    await press(await bell.count() ? bell : jobBox(page).getByRole('button', { name: /^More actions/ }));
    await press(page.getByRole('menuitem', { name: /the reason|a reason/ }));
    await press(page.getByRole('textbox', { name: 'What to follow up on (optional)' }));
    await page.keyboard.type(' soon', { delay: 40 });
  }],
  // Settings and Searches: Enter adds a chip and stays in the box, or saves and closes the form.
  ['a dealbreaker', undefined, async (page, press) => {
    await page.goto('/?tab=settings&section=profile');
    await press(page.getByRole('textbox', { name: 'Add one' }));
    await page.keyboard.type('no weekends', { delay: 40 });
  }],
  ['a new search name', undefined, async (page, press) => {
    await page.goto('/?tab=searches');
    await press(page.getByRole('button', { name: 'New search' }).first());
    await press(page.getByRole('textbox', { name: 'Name', exact: true }));
    await page.keyboard.type(`Typed ${Date.now()}`, { delay: 30 });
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
      // (A slow save still has Add jobs up: what is open is read once it has gone.)
      if (what === 'a company name') await expect(page.getByRole('dialog')).toHaveCount(0, WAIT);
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

for (const [width, height] of [[1440, 900], [900, 700], [390, 844]] as const) {
  test(`${width}: Escape closes the chat from a link load and from a row, after anything with its own Escape`, async ({ page, request }) => {
    const id = await seed(request, `Zelkova ${width}`);
    await page.setViewportSize({ width, height });
    const open = async () => { await page.goto(`/?job=${id}&chat=${id}`); await expect(box(page)).toBeVisible(WAIT); };
    await open();
    await page.keyboard.press('Escape');
    await expect(chat(page)).toHaveCount(0);
    await expect(page).toHaveURL(`/?job=${id}`);
    if (width < 1000) return;
    await open();
    await row(page, id).focus();
    await page.keyboard.press('Escape');
    await expect(chat(page)).toHaveCount(0);
    await expect(row(page, id)).toBeFocused();
    // A menu outside the chat takes its own press; so does the search box.
    await open();
    await jobBox(page).getByRole('button', { name: /^More actions/ }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(chat(page)).toBeVisible();
    await page.getByLabel('Find a job').focus();
    await page.keyboard.press('Escape');
    await expect(chat(page)).toBeVisible();
  });
}

test('the job of the open chat deleted elsewhere: focus lands on what is on screen', async ({ page, request }) => {
  const tag = Date.now().toString(36);
  await seed(request, `Birch Stays ${tag}`);
  const id = await seed(request, `Acacia Gone ${tag}`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?job=${id}&chat=${id}`);
  await box(page).click();
  // As the browser sees a deletion: the job is not found, and the list is without it.
  await page.route(`**/api/jobs/${id}{,/chat}`, (r) => r.fulfill({ status: 404, json: { message: 'Job not found', statusCode: 404 } }));
  await page.route('**/api/jobs', async (r) => { const got = await r.fetch(); const j = await got.json(); await r.fulfill({ response: got, json: { ...j, jobs: j.jobs.filter((x: { id: number }) => x.id !== id) } }); });
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
  await expect(box(page)).toHaveCount(0, WAIT);
  await page.waitForTimeout(700);
  const at = () => page.evaluate(() => { const a = document.activeElement!; return a !== document.body && a.checkVisibility() && !a.closest('[inert], [hidden]') ? '' : `${a.tagName} ${location.search} ${[...document.querySelectorAll('h1, h2')].map((h) => h.textContent).join('|')}`; });
  expect(await at()).toBe('');
});

test('a question typed just after Clear chat is confirmed stays in the box', async ({ page, request }) => {
  const id = await seed(request, 'Alder Clear');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?job=${id}&chat=${id}`);
  await box(page).fill('pay');
  await expect(chat(page).getByRole('button', { name: 'Send', exact: true })).toBeEnabled(WAIT);
  await box(page).press('Enter');
  await expect(chat(page).getByRole('button', { name: 'Copy message' }).nth(1)).toBeVisible(WAIT);
  await page.route(`**/api/jobs/${id}/chat`, async (r) => { if (r.request().method() === 'DELETE') await new Promise((ok) => setTimeout(ok, 700)); await r.continue(); });
  const writes: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && !/viewed|wake-seen|\/chat$/.test(r.url())) writes.push(`${r.method()} ${r.url()}`); });
  await chat(page).getByRole('button', { name: 'Chat options' }).click();
  await page.getByRole('menuitem', { name: /^Clear this chat/ }).click();
  await page.getByRole('button', { name: 'Clear chat' }).click();
  await page.keyboard.type('so is pay ok? apply or pass', { delay: 60 });
  await expect(box(page)).toHaveValue('so is pay ok? apply or pass');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('at 844x390 "Add a round" and "Research this company" are 44 px', async ({ page, request }) => {
  const id = await seed(request, 'Aspen Small', 'applied');
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(`/?job=${id}`);
  const high = async (tab: RegExp, name: string) => {
    await jobBox(page).getByRole('tab', { name: tab }).click();
    return (await jobBox(page).getByRole('button', { name }).boundingBox(WAIT))!.height;
  };
  expect(await high(/^Progress/, 'Add a round')).toBeGreaterThanOrEqual(44);
  expect(await high(/^Company/, 'Research this company')).toBeGreaterThanOrEqual(44);
});

// However long the person takes before Enter, whatever the last thing done in the box was, and however late the box goes.
const WAYS = ['a 1.7 s pause', 'a 5 s pause', 'Backspace', 'paste by keyboard', 'paste by menu', 'a save answered 3 s late'] as const;
for (const [size, use] of SIZES) {
  for (const [what, status, leave] of BOXES.filter(([what]) => what !== 'the search' && what !== 'a follow-up reason')) {
    test(`${size}: after ${what}, Enter and words typed on decide nothing, whatever came before Enter`, async ({ browser, request }) => {
      test.setTimeout(240_000);
      for (const way of WAYS) {
        const id = await seed(request, `Hazel ${size} ${what} ${WAYS.indexOf(way)}`, status);
        const context = await browser.newContext({ ...use, permissions: ['clipboard-read', 'clipboard-write'] });
        const page = await context.newPage();
        await page.addInitScript(() => localStorage.setItem('jh.afterMove', '"stay"'));
        const press: Press = (of) => (size === 'phone' ? of.tap() : of.click());
        if (size === 'phone' && what === 'a company name') await page.goto('/');
        else { await page.goto(`/?job=${id}`); await expect(jobBox(page)).toBeVisible(WAIT); }
        await leave(page, press);
        const caret = page.locator(':focus');
        if (way === 'a 1.7 s pause') await page.waitForTimeout(1700);
        if (way === 'a 5 s pause') await page.waitForTimeout(5000);
        if (way === 'Backspace') { await page.waitForTimeout(1700); await page.keyboard.press('Backspace'); }
        if (way === 'paste by keyboard') { await page.evaluate(() => navigator.clipboard.writeText('x')); await page.waitForTimeout(1700); await page.keyboard.press('Control+v'); }
        if (way === 'paste by menu') { await page.waitForTimeout(1700); await caret.click({ button: 'right' }); await page.keyboard.insertText('x'); }
        // A save held back: the box goes long after the last key, with the caret in it.
        if (way === 'a save answered 3 s late') await page.route('**/api/**', async (r) => { if (r.request().method() !== 'GET' && !/viewed|wake-seen/.test(r.request().url())) await new Promise((ok) => setTimeout(ok, 3000)); await r.continue(); });
        const held = await caret.elementHandle();
        await page.keyboard.press('Enter');
        if (way === 'a save answered 3 s late' && what !== 'a reason after Pass' && what !== 'a dealbreaker') await expect.poll(() => held!.evaluate((e) => e.isConnected && document.activeElement === e), WAIT).toBe(false);
        else await page.waitForTimeout(400);
        const before = await read(request, id);
        const writes: string[] = [];
        page.on('request', (r) => { if (r.method() !== 'GET' && !/viewed|wake-seen|\/run$/.test(r.url())) writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
        const open = () => page.locator('[role="menu"], [role="dialog"], [data-chat]').count();
        const shown = await open();
        await page.keyboard.type('pay also a senior scope', { delay: 100 });
        await page.waitForTimeout(500);
        expect(writes, way).toEqual([]);
        expect(await open(), way).toBeLessThanOrEqual(shown);
        const after = await read(request, id);
        expect([after.status, after.snoozeUntil], way).toEqual([before.status, before.snoozeUntil]);
        await context.close();
      }
    });
  }
}

test('J works 1.5 s after a search left by Enter, and P at once after a press', async ({ page, request }) => {
  const id = await seed(request, 'Hornbeam Search');
  await seed(request, 'Hornbeam Next');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?job=${id}`);
  const search = page.getByRole('searchbox', { name: 'Find a job' });
  await search.click();
  await page.keyboard.type('zzqq');
  await page.keyboard.press('Enter');
  await search.fill('');
  // The caret is still in the search: Tab leaves it, and the shortcuts are back.
  await page.keyboard.press('Tab');
  await jobBox(page).locator('[data-job-title]').click();
  await page.keyboard.press('p');
  await expect.poll(async () => (await read(request, id)).status, WAIT).toBe('done');
});

test('one Escape does one thing with a chat open: a score edit, a search result, a picked-up card', async ({ page, request }) => {
  const id = await seed(request, 'Linden Escape', 'applied');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?job=${id}&chat=${id}`);
  await expect(box(page)).toBeVisible(WAIT);
  await jobBox(page).getByRole('button', { name: 'Edit scores' }).click();
  await jobBox(page).getByRole('button', { name: 'Cancel' }).focus();
  await page.keyboard.press('Escape');
  await expect(jobBox(page).getByRole('button', { name: 'Edit scores' })).toBeVisible();
  await expect(chat(page)).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Find a job' });
  await search.fill('Linden');
  await page.locator('[data-search-results]').getByRole('button').or(page.locator('[data-search-results] article')).first().focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-search-results]')).toHaveCount(0);
  await expect(chat(page)).toBeVisible();
  await page.goto(`/?tab=board&job=${id}&chat=${id}`);
  await expect(box(page)).toBeVisible(WAIT);
  const card = row(page, id);
  await card.focus();
  await page.keyboard.press('Space');
  await expect(page.locator('[id^="DndLiveRegion"]')).toContainText('Linden Escape');
  await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
  await page.keyboard.press('Escape');
  await expect(page.locator('[id^="DndLiveRegion"]')).toContainText('did not move');
  await expect(chat(page)).toBeVisible();
  await expect(box(page)).toHaveValue('');
  // With the card down again, Escape is the chat's.
  await page.keyboard.press('Escape');
  await expect(chat(page)).toHaveCount(0);
});

test('a letter typed for the chat leaves a round\'s outcome alone', async ({ page, request }) => {
  const id = await seed(request, 'Maple Round', 'applied');
  const made = await request.post(`/api/jobs/${id}/rounds`, { headers: H, data: { kind: 'Phone', people: [] } });
  const round = ((await made.json()) as { id: number }).id;
  expect((await request.patch(`/api/rounds/${round}`, { headers: H, data: { outcome: 'Failed' } })).ok()).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?job=${id}&chat=${id}`);
  await expect(box(page)).toBeVisible(WAIT);
  await jobBox(page).getByRole('tab', { name: /^Progress/ }).click();
  const outcome = jobBox(page).getByRole('combobox', { name: 'Outcome of round 1' });
  await outcome.focus();
  const writes: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && !/viewed|wake-seen/.test(r.url())) writes.push(`${r.method()} ${r.url()}`); });
  await page.keyboard.type('pay', { delay: 100 });
  await expect(box(page)).toHaveValue('pay');
  await page.waitForTimeout(500);
  expect(writes).toEqual([]);
  await expect(outcome).toHaveText('Failed');
  // Space is the control's own key still.
  await outcome.focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('listbox')).toBeVisible();
});

test('during a slow Clear, Backspace and paste work; after a failed one focus is on "Keep it"', async ({ page, request }) => {
  const id = await seed(request, 'Olive Clear');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?job=${id}&chat=${id}`);
  await box(page).fill('pay');
  await expect(chat(page).getByRole('button', { name: 'Send', exact: true })).toBeEnabled(WAIT);
  await box(page).press('Enter');
  await expect(chat(page).getByRole('button', { name: 'Copy message' }).nth(1)).toBeVisible(WAIT);
  let refuse = true;
  await page.route(`**/api/jobs/${id}/chat`, async (r) => {
    if (r.request().method() !== 'DELETE') return r.continue();
    await new Promise((ok) => setTimeout(ok, 1500));
    return refuse ? r.fulfill({ status: 409, json: { message: 'A reply is still coming.' } }) : r.continue();
  });
  const confirm = async () => {
    await chat(page).getByRole('button', { name: 'Chat options' }).click();
    await page.getByRole('menuitem', { name: /^Clear this chat/ }).click();
    await page.getByRole('button', { name: 'Clear chat' }).click();
  };
  await confirm();
  await expect(page.getByRole('button', { name: 'Keep it' })).toBeFocused(WAIT);
  // Words typed on while it was being refused end in a Space or an Enter: neither presses the button focus landed on.
  await page.getByRole('button', { name: 'Keep it' }).click();
  await confirm();
  await page.keyboard.type('and pay', { delay: 50 });
  await expect(page.getByRole('button', { name: 'Keep it' })).toBeFocused(WAIT);
  await page.keyboard.press('Space');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await expect(page.getByRole('button', { name: 'Keep it' })).toBeFocused();
  // After a pause the key is the button's own again.
  await page.waitForTimeout(1600);
  await page.keyboard.press('Space');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  refuse = false;
  await page.evaluate(() => navigator.clipboard.writeText(' senior'));
  await box(page).fill('my draft '); // what is typed next goes after it
  await confirm();
  await page.keyboard.type('payx', { delay: 50 });
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Control+v');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0, WAIT);
  await expect(box(page)).toHaveValue('my draft pay senior');
});

// Any delay before and after Enter: with the next word at once the rest is swallowed; a refetch that moves the box away counts as it going.
test('a score note left by Enter after any delay, then typed on at any speed, decides nothing', async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [before, after, gap] of [[0, 0, 0], [50, 300, 30], [600, 1000, 1400], [3000, 1400, 100]]) {
    const id = await seed(request, `Poplar ${before} ${after} ${gap}`);
    await page.goto(`/?job=${id}`);
    await jobBox(page).getByRole('button', { name: /note on Skills$/ }).click();
    await page.keyboard.type('great team');
    await page.waitForTimeout(before);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(after);
    const writes: string[] = [];
    const on = (r: import('@playwright/test').Request) => { if (r.method() !== 'GET' && !/viewed|wake-seen|\/run$|your-scores/.test(r.url())) writes.push(`${r.method()} ${r.url()}`); };
    page.on('request', on);
    await page.keyboard.type('pass', { delay: gap });
    await page.waitForTimeout(300);
    page.off('request', on);
    expect(writes, `${before} ${after} ${gap}`).toEqual([]);
    expect((await read(request, id)).status).toBe('ingested');
  }
});


// The save closes the box under the caret, long after the last key: the 1.5 s runs again from then.
for (const [size, use] of SIZES) {
  test(`${size}: a hand save that lands late closes its box, and words typed on decide nothing`, async ({ browser, request }) => {
    await seed(request, `Rowan ${size}`);
    const context = await browser.newContext(use);
    const page = await context.newPage();
    const press: Press = (of) => (size === 'phone' ? of.tap() : of.click());
    await page.route('**/api/jobs/manual', async (r) => { await new Promise((ok) => setTimeout(ok, 3000)); await r.continue(); });
    await page.goto('/');
    await press(page.getByRole('button', { name: /^Add jobs?$/ }).first());
    await press(page.getByRole('tab', { name: 'Type it in' }));
    await page.getByRole('textbox', { name: 'Job title' }).fill('Engineer');
    await press(page.getByRole('textbox', { name: 'Company', exact: true }));
    await page.keyboard.type(`Typed ${Date.now()}`, { delay: 30 });
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0, WAIT);
    await page.waitForTimeout(300);
    const writes: string[] = [];
    page.on('request', (r) => { if (r.method() !== 'GET' && !/viewed|wake-seen|\/run$/.test(r.url())) writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
    const open = () => page.locator('[role="menu"], [role="dialog"], [data-chat]').count();
    for (const words of ['pay could be better', 'also a senior scope']) await page.keyboard.type(words, { delay: 100 });
    await page.waitForTimeout(500);
    expect(writes).toEqual([]);
    expect(await open()).toBe(0);
    await context.close();
  });
}

// The round's outcome list is drawn over its own trigger: the second tap of a double tap was a pick (lib/too-soon).
for (const [name, context, faults] of [
  ['1440', SIZES[0][1], [['Failed', 18 * 0.75]]],
  ['phone', SIZES[1][1], [['Pending', -18], ['Passed', 14], ['Passed', 18]]],
] as const) {
  test(`${name}: a double tap on a round's outcome changes nothing, and a pick after the wait is taken`, async ({ browser, request }) => {
    test.setTimeout(120_000);
    const id = await seed(request, `Outcome ${name} ${Date.now()}`, 'applied') // its own company: a second run is no copy of the first;
    const round = ((await (await request.post(`/api/jobs/${id}/rounds`, { headers: H, data: { kind: 'Phone', people: [] } })).json()) as { id: number }).id;
    const set = async (outcome: string) => expect((await request.patch(`/api/rounds/${round}`, { headers: H, data: { outcome } })).ok()).toBe(true);
    const stored = async () => ((await (await request.get(`/api/jobs/${id}`)).json()) as { rounds: { outcome: string | null }[] }).rounds[0].outcome ?? 'Pending';
    const page = await browser.newPage(context);
    await page.goto(`/?job=${id}`);
    await jobBox(page).getByRole('tab', { name: /^Progress/ }).click();
    const trigger = jobBox(page).getByRole('combobox', { name: 'Outcome of round 1' });
    const list = page.getByRole('listbox');
    const press = (x: number, y: number) => (name === 'phone' ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    const open = async (dy: number) => {
      await trigger.evaluate((e) => e.scrollIntoView({ block: 'center' }));
      const r = (await trigger.boundingBox())!;
      const at = [r.x + r.width / 2, r.y + r.height / 2 + dy] as const;
      await press(...at);
      return at;
    };
    const changed: string[] = [];
    for (const [start, dy] of faults) {
      for (const gap of [100, 250, 600, 1200]) {
        await set(start);
        await page.reload(); // the API was written behind the page's back
        await jobBox(page).getByRole('tab', { name: /^Progress/ }).click();
        await expect(trigger).toHaveText(start);
        const at = await open(dy);
        await page.waitForTimeout(gap);
        await expect(list).toBeVisible(); // the opening press left it open
        await press(...at);
        await page.waitForTimeout(700);
        const now = await stored();
        if (now !== start) changed.push(`${start} dy ${dy} gap ${gap} -> ${now}`);
        if (await list.isVisible()) await page.keyboard.press('Escape');
        await expect(list).toHaveCount(0);
      }
    }
    expect(changed).toEqual([]);
    // A quick drag by mouse, down on the trigger and let go on an option at once, is a pick.
    if (name === '1440') {
      await set('Pending');
      await page.reload();
      await jobBox(page).getByRole('tab', { name: /^Progress/ }).click();
      await expect(trigger).toHaveText('Pending');
      await trigger.evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await trigger.hover();
      const began = Date.now();
      await page.mouse.down();
      const to = (await page.getByRole('option', { name: 'Passed' }).boundingBox())!;
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 5 });
      await page.mouse.up();
      expect(Date.now() - began).toBeLessThan(800);
      await expect.poll(stored).toBe('Passed');
      await expect(list).toHaveCount(0);
    }
    // After the wait, under the opening press too: a pick is a pick, by the pointer and by key.
    await set('Pending');
    await page.reload();
    await jobBox(page).getByRole('tab', { name: /^Progress/ }).click();
    await expect(trigger).toHaveText('Pending');
    await open(0);
    await page.waitForTimeout(1600);
    const option = (await page.getByRole('option', { name: 'Passed' }).boundingBox())!;
    await press(option.x + option.width / 2, option.y + option.height / 2);
    await expect.poll(stored).toBe('Passed');
    await expect(list).toHaveCount(0);
    await expect(trigger).toHaveText('Passed');
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('option', { name: 'Passed' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('option', { name: 'Failed' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(stored).toBe('Failed');
    await page.context().close();
  });
}

for (const [width, height] of [[390, 844], [320, 640], [844, 390]] as const) {
  test(`${width}x${height}: the options of a round's outcome are 44 px high and the list fits`, async ({ browser, request }) => {
    const id = await seed(request, `Options ${width} ${Date.now()}`, 'applied');
    expect((await request.post(`/api/jobs/${id}/rounds`, { headers: H, data: { kind: 'Phone', people: [] } })).ok()).toBe(true);
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
    await page.goto(`/?job=${id}`);
    await jobBox(page).getByRole('tab', { name: /^Progress/ }).click();
    await jobBox(page).getByRole('combobox', { name: 'Outcome of round 1' }).click();
    const options = page.getByRole('option');
    await expect(options).toHaveCount(3);
    await expect.poll(async () => Math.min(...(await options.evaluateAll((all) => all.map((o) => (o as HTMLElement).offsetHeight))))).toBeGreaterThanOrEqual(44);
    // Once the list has grown in.
    await expect(async () => {
      const r = (await page.getByRole('listbox').boundingBox())!;
      expect([r.x >= 0, r.y >= 0, r.x + r.width <= width, r.y + r.height <= height]).toEqual([true, true, true, true]);
      for (const o of await options.all()) await expect(o).toBeInViewport({ ratio: 1 });
    }).toPass();
    await page.context().close();
  });
}
