import { expect, test, type Locator, type Page } from '@playwright/test';
import { detail, job } from './support';

// The job's less frequent actions are behind ⋯, and Radix portals the menu outside the panel, so the items are only reachable from
// the page. Only a real browser shows whether they are at a phone width, and whether the sheet still declares the right side
// rather than the bottom one: the declared side, not the rendered position (see below). The API is answered here (see
// board-polish.spec.ts), so the job is a known one with a link and the menu offers all of them.
async function serve(page: Page) {
  const j = job(1, 'Acme');
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs' && route.request().method() === 'GET') return route.fulfill({ json: { jobs: [j], noProfile: false, rejected: [], line: 5 } });
    if (/^\/api\/jobs\/\d+$/.test(path)) return route.fulfill({ json: detail(j) });
    if (/^\/api\/jobs\/\d+\/runs$/.test(path)) return route.fulfill({ json: [] });
    return route.fulfill({ json: [] });
  });
}

for (const width of [360, 390]) {
  test(`at ${width}px the ⋯ menu opens from the panel and offers every action its bar does not have`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await serve(page);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Acme' }).click();
    await page.getByRole('button', { name: /^More actions/ }).click();
    for (const item of ['Ask about this job', 'Change stage or finish', 'Read the post again', 'Research the company again', 'Score again', 'Archive']) await expect(page.getByRole('menuitem', { name: item, exact: true })).toBeVisible();
    // These pin the declared side, not the rendered position: DetailSheet never passes a side, so data-side is SheetContent's
    // 'right' default echoed on the element (sheet.tsx:51,63), and role is Radix dialog's own default. A phone layout that
    // switched to side="bottom" as SnoozeMenu does (SnoozeMenu.tsx:47) would redden both, so the property is real, just
    // narrower than "not a bottom sheet". Where the panel renders is CSS-driven; tracker.spec.ts measures its box at 360 px.
    const sheet = page.locator('[data-slot="sheet-content"]');
    await expect(sheet).toHaveAttribute('role', 'dialog');
    await expect(sheet).toHaveAttribute('data-side', 'right');
  });
}

// The widest labels at the narrowest phone, measured by the layout engine: nothing in the bottom bar or the tab row is cut off.
test('at 360px the bar with "Move back to Interviewing" and five tabs fit', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const j = job(1, 'Acme', { status: 'snoozed', snoozedFrom: 'interviewing', snoozeUntil: '2030-01-01T09:00:00.000Z' });
  const other = { id: 2, company: 'Acme', companySource: 'post', via: [], title: 'Engineer II', url: 'https://example.com/2', status: 'ingested', archived: false, same: false, history: [{ kind: 'inbox', at: '2026-11-01T10:00:00.000Z' }] };
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: false, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs') return route.fulfill({ json: { jobs: [j], noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/jobs/1') return route.fulfill({ json: { ...detail(j), companyJobs: [other] } });
    return route.fulfill({ json: [] });
  });
  await page.goto('/?job=1');
  const over = (l: Locator) => l.evaluate((e) => e.scrollWidth - e.clientWidth);
  await expect(page.getByRole('button', { name: 'Move back to Interviewing' })).toBeVisible();
  await expect(page.getByRole('tab', { name: /^History/ })).toBeVisible();
  expect(await over(page.getByRole('toolbar'))).toBeLessThanOrEqual(0);
  expect(await over(page.getByRole('tablist', { name: 'About this job' }))).toBeLessThanOrEqual(0);
});

// One job at /?job=1 with the API answered here; `cur` is what the server says now, and every write is kept.
async function one(page: Page, o: object, { apply = false, detailed = {} }: { apply?: boolean; detailed?: object } = {}) {
  const state = { cur: { ...job(1, 'Acme', o) } as Record<string, unknown>, writes: [] as { method: string; path: string }[] };
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname, method = route.request().method();
    if (method !== 'GET') {
      state.writes.push({ method, path });
      if (path === '/api/jobs/1' || path === '/api/jobs/1/status') Object.assign(state.cur, route.request().postDataJSON());
      return route.fulfill({ json: { eventId: 7 } });
    }
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: apply, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs') return route.fulfill({ json: { jobs: [state.cur], noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/jobs/1') return route.fulfill({ json: { ...detail(job(1, 'Acme')), ...state.cur, ...detailed } });
    return route.fulfill({ json: [] });
  });
  await page.goto('/?job=1');
  await expect(page.getByRole('toolbar', { name: 'Actions for Acme' })).toBeVisible();
  return state;
}
// The page coming back to the front, which is when the app asks again.
const comeBack = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event('visibilitychange')); });

test('a refetch after a click on the job moves no focus, so Space snoozes nothing', async ({ page }) => {
  const s = await one(page, {});
  const snooze = page.getByRole('button', { name: 'Snooze for 1 day' });
  await snooze.focus();
  await page.locator('[data-job-scroll]').getByText('Berlin').click();
  s.cur.title = 'Engineer II';
  await comeBack(page);
  await expect(page.getByRole('heading', { name: 'Engineer II' })).toBeVisible();
  await expect(snooze).not.toBeFocused();
  await page.keyboard.press('Space');
  await page.waitForTimeout(300);
  expect(s.writes.filter((w) => w.path.endsWith('/status'))).toEqual([]);
});

for (const how of ['Done', 'Escape']) {
  test(`the follow-up date box closed by ${how} gives focus back to the bell, and Enter snoozes nothing`, async ({ page }) => {
    const s = await one(page, {});
    const bell = page.getByRole('button', { name: 'Set a follow-up' });
    await bell.click();
    await page.getByRole('menuitem', { name: 'Pick a date…' }).click();
    const box = page.getByRole('dialog', { name: /^Follow up with/ });
    await expect(box).toBeVisible();
    if (how === 'Done') { await box.getByRole('button', { name: 'Done' }).focus(); await page.keyboard.press('Enter'); } else await page.keyboard.press('Escape');
    await expect(box).toHaveCount(0);
    await expect(bell).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Pick a date…' })).toBeVisible();
    expect(s.writes).toEqual([]);
  });
}

for (const [size, width, height] of [['a desktop', 1440, 900], ['a phone', 390, 844]] as const) {
  test(`on ${size}, "Add a reason" from the message opens on its text box, and Escape stays in the job`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await one(page, {});
    await page.getByRole('button', { name: 'Pass', exact: true }).click();
    await page.getByRole('button', { name: 'Add a reason' }).click();
    const box = page.getByRole('dialog', { name: /^Reason for/ });
    await expect(box.getByRole('textbox')).toBeFocused();
    await page.keyboard.type('too far');
    await expect(box.getByRole('textbox')).toHaveValue('too far');
    await page.keyboard.press('Escape');
    await expect(box).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-job-view]'))).toBe(true);
  });
}

// What a person sees: nothing scrolls sideways, and the bar's buttons, Close and "..." are on screen and whole.
const fits = async (page: Page) => page.evaluate(() => {
  const sheet = document.querySelector<HTMLElement>('[data-slot="sheet-content"]')!;
  const over = [sheet, sheet.querySelector<HTMLElement>('[data-job-scroll]')!, ...sheet.querySelectorAll<HTMLElement>('[role="toolbar"], [role="tablist"]')].map((e) => e.scrollWidth - e.clientWidth);
  const cut = [...sheet.querySelectorAll<HTMLElement>('[role="toolbar"] button, [role="toolbar"] a, button[aria-label="Close"], button[aria-label^="More actions"]')]
    .filter((e) => e.offsetParent).filter((e) => { const r = e.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5 || e.scrollWidth > e.clientWidth + 1; }).map((e) => e.textContent || e.getAttribute('aria-label'));
  const wide = [...sheet.querySelectorAll<HTMLElement>('*')].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5).slice(0, 3).map((e) => e.tagName + ' ' + e.className.toString().slice(0, 60) + ' ' + (e.textContent ?? '').slice(0, 30));
  return { over: Math.max(...over), cut, ...(Math.max(...over) > 0 && { wide }) };
});
const LONG: [string, object, boolean][] = [
  ['follow-up due', { status: 'screening', followUpOn: '2000-01-01' }, false],
  ['snoozed from Interviewing', { status: 'snoozed', snoozedFrom: 'interviewing', snoozeUntil: '2030-01-01T09:00:00.000Z' }, false],
  ['to decide with Apply for me', {}, true],
  ['in a stage', { status: 'negotiation', followUpOn: '2030-01-01' }, false],
];
for (const [width, height, zoom] of [[320, 700, 100], [320, 700, 200], [390, 844, 200], [1440, 900, 200]] as const) {
  for (const [name, o, apply] of LONG) {
    test(`at ${width}px and ${zoom}% text, ${name}: nothing is cut and nothing scrolls sideways`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await one(page, o, { apply });
      if (zoom !== 100) await page.addStyleTag({ content: `html { font-size: ${zoom}% }` });
      expect(await fits(page)).toEqual({ over: 0, cut: [] });
    });
  }
}

test('on a phone the bar\'s menus are sheets at the foot of the screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const s = await one(page, { status: 'applied' });
  for (const opener of [/^Stage/, /^Set a follow-up/, /^More actions/]) {
    await page.getByRole('button', { name: opener }).click();
    const menu = page.getByRole('menu');
    await expect.poll(async () => { const b = (await menu.boundingBox())!; return [Math.round(b.x), Math.round(b.width), Math.round(b.y + b.height)]; }).toEqual([0, 390, 844]);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  }
  // Letting go of the press that opened a sheet picks nothing, though the sheet lies under the finger.
  expect(s.writes).toEqual([]);
});
