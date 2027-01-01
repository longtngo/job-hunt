import { expect, test, type Locator, type Page } from '@playwright/test';
import { barReady, noOverflow, openSettings, settingsPage, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// It writes the shared profile's preferences and Home city, and puts them back.
test.describe.configure({ mode: 'serial' });
const H = { 'x-job-hunt': '1' };
const onBody = (page: Page) => page.evaluate(() => !document.activeElement || document.activeElement === document.body);
const prefs = async (page: Page) => ((await (await page.request.get('/api/profile')).json()) as { preferences: Record<string, unknown>; homeCity: string | null });
const NO_PREFS = { minSalary: '', workMode: 'remote-or-hybrid', locations: [], titles: '', companySize: '', preferredTech: [], dealbreakers: [], note: '' };
test.afterAll(async ({ request }) => {
  await request.put('/api/profile', { headers: H, data: { preferences: NO_PREFS, homeCity: null } });
});

test('a choice acts at once with Undo, which leaves typed text alone; every way out asks, and Back and tab close do too', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await openSettings(page);
  await page.getByLabel('Places').fill('Oslo');
  // Work mode goes into the score: it waits for the Save bar.
  await page.getByLabel('Work mode').selectOption('any');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
  expect((await prefs(page)).preferences['workMode'] ?? 'remote-or-hybrid').toBe('remote-or-hybrid');
  const city = page.getByLabel('Home city');
  const first = await city.locator('option').nth(1).textContent();
  await city.selectOption(first!);
  const home = async () => ((await (await page.request.get('/api/profile')).json()) as { homeCity: string | null }).homeCity;
  await expect.poll(home).toBe(first);
  await barReady(page); // the message bar ignores a pointer for its first 350 ms
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(home).toBe(null);
  await expect(page.locator('[data-message-bar]')).toContainText('Changed back: Home city');
  await expect(page.getByLabel('Places')).toHaveValue('Oslo');
  await expect(city).toBeFocused();
  expect((await prefs(page)).preferences['locations'] ?? []).toEqual([]);

  const ask = page.getByRole('dialog', { name: 'Save your changes?' });
  // A tab of the app, another Settings page and the browser's Back.
  for (const way of [() => page.getByRole('tab', { name: /^Inbox/ }).click(), () => settingsPage(page, 'Scoring').click(), () => page.evaluate(() => history.back())]) {
    await way();
    await expect(ask).toBeVisible();
    await ask.getByRole('button', { name: 'Stay here' }).click();
    await expect(ask).toHaveCount(0);
    await expect.poll(() => onBody(page)).toBe(false);
    await expect(page).toHaveURL(/section=/);
    await expect(page.getByLabel('Places')).toHaveValue('Oslo');
  }
  // Typing in search asks nothing and keeps every letter: results show over the page, which stays as typed.
  const search = page.getByRole('searchbox', { name: 'Find a job' });
  await search.pressSequentially('xyz');
  await expect(search).toHaveValue('xyz');
  await expect(ask).toHaveCount(0);
  await search.press('Escape');
  await expect(page.getByLabel('Places')).toHaveValue('Oslo');
  const closing = page.waitForEvent('dialog');
  void page.close({ runBeforeUnload: true });
  const native = await closing;
  expect(native.type()).toBe('beforeunload');
  await native.dismiss();

  // Back, then Save: it saves and goes where Back was going.
  await page.evaluate(() => history.back());
  await ask.getByRole('button', { name: 'Save' }).click();
  await expect.poll(async () => (await prefs(page)).preferences['locations']).toEqual(['Oslo']);
  await expect(page).not.toHaveURL(/tab=settings/);
  await expect.poll(() => onBody(page)).toBe(false);

  // Discard: off the page, and from the Save bar itself.
  await openSettings(page);
  await page.getByLabel('Company size').fill('50+');
  await page.getByRole('tab', { name: 'Board' }).click();
  await ask.getByRole('button', { name: 'Discard' }).click();
  await expect(page).not.toHaveURL(/tab=settings/);
  await expect.poll(() => onBody(page)).toBe(false);
  await openSettings(page);
  await page.getByLabel('Company size').fill('50+');
  await page.getByRole('region', { name: 'Unsaved changes' }).getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByRole('heading', { name: 'Resume and preferences' })).toBeFocused();
});

test.describe('on a phone, by touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the list, a page, Back and the Save bar', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: /^Profile menu/ }).tap();
    await page.getByRole('menuitem', { name: 'Profile & settings' }).tap();
    const list = page.getByRole('navigation', { name: 'Settings pages' });
    await expect(list.getByRole('button')).toHaveCount(10);
    await settingsPage(page, 'Resume and preferences').tap();
    await expect(page.getByRole('heading', { name: 'Resume and preferences' })).toBeFocused();
    await expect(list).toBeHidden();
    // Every control is at least 44 px high.
    for (const c of [page.getByLabel('Work mode'), page.getByLabel('Places'), page.getByRole('button', { name: 'Settings' })]) expect((await c.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.getByRole('button', { name: 'Settings' }).tap();
    await expect(settingsPage(page, 'Resume and preferences')).toBeFocused();
    await settingsPage(page, 'Scoring').tap();
    await page.goBack();
    await expect(list).toBeVisible();

    await settingsPage(page, 'Resume and preferences').tap();
    await page.getByLabel('Company size').fill('50+');
    await page.goBack();
    const ask = page.getByRole('dialog', { name: 'Save your changes?' });
    await expect(ask).toBeVisible();
    await ask.getByRole('button', { name: 'Stay here' }).tap();
    await expect(page.getByLabel('Company size')).toHaveValue('50+');
    await page.getByRole('region', { name: 'Unsaved changes' }).getByRole('button', { name: 'Discard' }).tap();
    await expect(page.getByLabel('Company size')).toHaveValue('');
    await page.getByRole('button', { name: 'Settings' }).tap();
    await expect(list).toBeVisible();
  });

  test('after a tap on Save or Discard focus is not left on nothing', async ({ page }) => {
    // Writes are answered here: the shared profile stays as it is.
    const learned = { lessons: 25, comments: 9, ruleMin: 2, rated: 25, ratedNames: [], use: true, dealbreakers: [], prefs: [], differ: [], run: null,
      agreement: { counted: 0, last: { within: 0, of: 0 }, all: { within: 0, of: 0 }, trend: [], dropped: null }, signals: { rated: 25, movedBack: 0, applied: 0, pass: 0, ok: 0, weight: 25 } };
    await page.route('**/api/learning', (route) => route.fulfill({ json: learned }));
    await page.route('**/api/profile', async (route) => {
      if (route.request().method() === 'GET') return route.continue();
      const now = await (await page.request.get('/api/profile')).json();
      await route.fulfill({ json: { ...now, replaced: {} } });
    });
    const FIELDS: [string, (p: Page) => Promise<void>][] = [
      ['profile', (p) => p.getByLabel('Company size').fill('50+')],
      ['scoring', (p) => p.getByRole('slider', { name: 'Skills' }).fill('40')],
      ['learned', (p) => p.getByLabel(/^Comments needed/).fill('7')],
    ];
    for (const [section, type] of FIELDS) {
      for (const answer of ['Discard', 'Save']) {
        await page.goto(`/?tab=settings&section=${section}`);
        await type(page);
        const bar = page.getByRole('region', { name: 'Unsaved changes' });
        await bar.getByRole('button', { name: answer }).tap();
        await expect(bar).toHaveCount(0);
        await expect.poll(() => onBody(page), `${section}, ${answer}`).toBe(false);
      }
    }
    await page.goto('/?tab=settings&section=profile');
    // A phone's page has no app bars: its own way back asks too.
    for (const answer of ['Discard', 'Save']) {
      await page.getByLabel('Company size').fill('50+');
      await expect(page.getByRole('button', { name: /^Profile menu/ })).toHaveCount(0);
      await page.getByRole('button', { name: 'Settings', exact: true }).tap();
      await page.getByRole('dialog', { name: 'Save your changes?' }).getByRole('button', { name: answer }).tap();
      await expect(page).toHaveURL(/section=list/);
      await expect.poll(() => onBody(page), `back, ${answer}`).toBe(false);
      await page.goto('/?tab=settings&section=profile');
    }
  });
});

test('the old Chat address lands on the App page', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?tab=settings&section=chat');
  await expect(settingsPage(page, 'App Theme')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByLabel('After you decide on a job')).toHaveValue('next');
});

// Sizes and large text: nothing scrolls sideways and no button is cut.
const SIZES = [[320, 256], [390, 844], [844, 390], [900, 700], [1024, 768], [1440, 900]] as const;
const PAGES = ['list', 'profile', 'scoring', 'learned', 'apply', 'app', 'labs', 'integrations', 'ai-tools', 'extension'];
const cut = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[role="tabpanel"][data-state="active"] :is(button, select, input, label, h2)')]
  .filter((e) => e.checkVisibility() && !e.closest('.sr-only') && !e.matches('.sr-only'))
  .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > window.innerWidth + 0.5 || r.left < -0.5 || (e.tagName === 'BUTTON' && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible')); })
  .map((e) => `${e.tagName} ${e.textContent?.slice(0, 30) || e.id}`));
const wide = (page: Page) => page.evaluate(() => [...document.querySelectorAll('[role="tabpanel"][data-state="active"] *')]
  .filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 4).map((e) => `${e.tagName}.${e.getAttribute('class')?.slice(0, 60)} ${e.textContent?.slice(0, 30)}`).join(' | '));
for (const [width, height, zoom] of [...SIZES.map(([w, h]) => [w, h, 1] as const), [390, 844, 2] as const, [1440, 900, 2] as const]) {
  test(`every page fits at ${width}x${height}${zoom > 1 ? ' with text at 200%' : ''}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const bad: string[] = [];
    for (const section of PAGES) {
      await page.goto(`/?tab=settings&section=${section}`);
      if (zoom > 1) await page.addStyleTag({ content: 'html { font-size: 32px; }' });
      await expect(page.locator('[role="tabpanel"][data-state="active"] h2').first()).toBeAttached();
      await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0); // the page's data is in
      if (!(await noOverflow(page))) bad.push(`${section} scrolls sideways: ${await wide(page)}`);
      bad.push(...(await cut(page)).map((c) => `${section} cut: ${c}`));
    }
    expect(bad).toEqual([]);
  });
}

test('44 px of reach on a turned phone: sliders, chip Remove, switches', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.request.put('/api/profile', { headers: H, data: { preferences: { ...NO_PREFS, dealbreakers: ['Travel'] } } });
  const tall = async (l: Locator) => expect((await l.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  /** A switch is drawn 24 px tall: what a touch 21 px above and below its middle lands on is what counts. */
  const reaches = async (l: Locator) => {
    await l.scrollIntoViewIfNeeded();
    expect(await l.evaluate((e) => { e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [-21, 21].every((d) => document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2 + d) === e); })).toBe(true);
  };
  await page.goto('/?tab=settings&section=scoring');
  await tall(page.getByRole('slider', { name: 'Skills' }));
  await reaches(page.getByRole('switch', { name: 'Filter out low scores' }));
  await page.goto('/?tab=settings&section=profile');
  await tall(page.getByRole('button', { name: 'Remove Travel' }));
  await page.goto('/?tab=settings&section=labs');
  await reaches(page.getByRole('switch', { name: 'Optimized resumes' }));
});

// A row that is deleted brings the next one up under the pointer: the second press of a double press is not for it (lib/too-soon).
for (const [name, context] of [['1440', { viewport: { width: 1440, height: 900 } }], ['390', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]] as const) {
  test(`${name}: a double press on a saved answer's Delete takes one answer`, async ({ browser, request }) => {
    const all = async () => ((await (await request.get('/api/apply/answers')).json()) as { id: number; question: string }[]);
    const made: number[] = [];
    for (let n = 1; n <= 8; n++) made.push(((await (await request.post('/api/apply/answers', { headers: H, data: { question: `Twice ${name} ${n}?`, answer: 'A' } })).json()) as { id: number }).id);
    const page = await browser.newPage(context);
    try {
      await page.goto('/?tab=settings&section=apply');
      const mine = page.getByRole('button', { name: new RegExp(`^Delete Twice ${name} `) });
      await expect(mine).toHaveCount(8);
      let left = 8;
      for (const gap of [150, 500]) {
        const first = mine.first();
        await first.evaluate((e) => e.scrollIntoView({ block: 'center' }));
        const r = (await first.boundingBox())!;
        const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
        const press = () => (name === '390' ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
        await press();
        await page.waitForTimeout(gap);
        await press();
        await page.waitForTimeout(1000);
        left -= 1;
        await expect(mine, `gap ${gap}`).toHaveCount(left);
        expect((await all()).filter((a) => made.includes(a.id)), `gap ${gap}`).toHaveLength(left);
      }
    } finally {
      await page.context().close();
      for (const a of await all()) if (made.includes(a.id)) await request.delete(`/api/apply/answers/${a.id}`, { headers: H });
    }
  });
}
