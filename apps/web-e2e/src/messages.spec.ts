import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { jobBox, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The message bar, Undo and the single-letter shortcuts against the real API.
const H = { 'x-job-hunt': '1' };
type Job = { id: number; status: string; followUpOn: string | null; followUpReason: string | null; outcome: string | null; statusChangedAt: string; snoozeUntil: string | null };
const read = async (request: APIRequestContext, id: number) => (await (await request.get(`/api/jobs/${id}`)).json()) as Job;
const state = ({ status, followUpOn, followUpReason, outcome, statusChangedAt, snoozeUntil }: Job) => ({ status, followUpOn, followUpReason, outcome, statusChangedAt, snoozeUntil });

async function add(request: APIRequestContext, company: string) {
  const r = await request.post('/api/jobs/manual', { headers: H, data: { company, title: 'Engineer', description: `Company: ${company}\nBuild services.` } });
  expect(r.ok()).toBe(true);
  return ((await r.json()) as { created: { id: number } }).created.id;
}
const bar = (page: Page) => page.locator('[data-message-bar]');
const row = (page: Page, company: string) => page.locator(`article[data-job-id]`).filter({ hasText: company });
/** A press on the bar, once it has been up long enough to be meant. */
const press = async (b: Locator) => { await b.page().waitForTimeout(400); await b.click(); };
/** A message from nowhere, on the page as it stands. */
const sayLong = (page: Page) => page.evaluate(async () => {
  const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/src\/lib\/messages\.ts/.test(n))!;
  (await import(/* @vite-ignore */ url)).toast('Moved Internationalized Infrastructure Consolidated Holdings and Partners to Interviewing. The outcome (Rejected) was cleared.', { action: { label: 'Add a reason', onClick: () => undefined }, undo: { said: '', failed: '', run: async () => undefined } });
});
const archive = (request: APIRequestContext, ids: number[]) => Promise.all(ids.map((id) => request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } })));
/** The bar is on screen, inside it, and overlaps nothing the person can press or read. */
const coversNothing = (page: Page) => page.evaluate(() => {
  const b = [...document.querySelectorAll<HTMLElement>('[data-message-bar]')].find((e) => e.checkVisibility());
  if (!b) return ['no bar'];
  const r = b.getBoundingClientRect();
  const out: string[] = [];
  if (r.top < 0 || r.bottom > innerHeight + 1 || r.left < 0 || r.right > innerWidth + 1) out.push(`bar off screen ${r.left},${r.top} ${r.width}x${r.height}`);
  if (document.documentElement.scrollWidth > innerWidth) out.push('sideways scroll');
  // What is drawn at a point of the bar is the bar.
  // (The list divider's unseen hit area takes the last 6 px, of the rows as of the bar.)
  for (const x of [r.left + 2, r.left + r.width / 2, r.right - 14]) for (const y of [r.top + 2, r.top + r.height / 2, r.bottom - 2]) {
    if (!b.contains(document.elementFromPoint(x, y))) out.push(`covered at ${Math.round(x)},${Math.round(y)}`);
  }
  // Nothing of the page lies under it: what each control or line of text shows, cut by the scroll boxes around it, stops short of the bar.
  for (const e of document.querySelectorAll<HTMLElement>('button, a[href], input, [role="tab"], h1, h2, h3, p')) {
    // (A dialog and a screen reader's line are not of the page's flow.)
    if (b.contains(e) || !e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || e.closest('[inert], .sr-only, [role="dialog"]')) continue;
    let { left, right, top, bottom } = e.getBoundingClientRect();
    for (let p = e.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p);
      if (o.overflowX === 'visible' && o.overflowY === 'visible') continue;
      const c = p.getBoundingClientRect();
      left = Math.max(left, c.left); right = Math.min(right, c.right); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom);
    }
    if (right - left > 1 && bottom - top > 1 && bottom > r.top + 1 && top < r.bottom - 1 && right > r.left + 1 && left < r.right - 1) out.push(`${e.textContent || e.getAttribute('aria-label')} is under the bar`);
  }
  for (const e of b.querySelectorAll<HTMLElement>('button')) {
    const c = e.getBoundingClientRect();
    if (c.right > r.right + 1 || c.left < r.left - 1) out.push(`cut button ${e.textContent}`);
  }
  return out;
});

test('three decisions, three Undos: status, date, follow-up and reason come back', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('jh.afterMove', '"stay"'));
  const tag = Date.now().toString(36);
  const names = [`UndoA${tag}`, `UndoB${tag}`, `UndoC${tag}`];
  const ids: number[] = [];
  for (const n of names) ids.push(await add(request, n));
  try {
    const due = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    expect((await request.patch(`/api/jobs/${ids[0]}`, { headers: H, data: { followUpOn: due, followUpReason: 'Ask Priya' } })).ok()).toBe(true);
    const before = await Promise.all(ids.map((id) => read(request, id)));
    await page.goto('/');
    await row(page, names[0]).getByRole('button', { name: `Pass on ${names[0]}` }).click({ timeout: 60_000 });
    await expect(bar(page)).toContainText(`Passed on ${names[0]}.`);
    await row(page, names[1]).click();
    await jobBox(page).getByRole('button', { name: /^I applied/ }).click();
    await expect(bar(page)).toContainText(`Moved ${names[1]} to Applied.`);
    await page.waitForTimeout(400);
    await row(page, names[2]).click();
    await jobBox(page).getByRole('button', { name: /^Snooze for 1 day|^Snooze 1d/ }).first().click();
    await expect(bar(page)).toContainText(`Snoozed ${names[2]} until`);
    expect((await read(request, ids[0])).status).toBe('done');
    // By the button, then twice by Z: newest first, and each says what it put back.
    await press(bar(page).getByRole('button', { name: /^Undo/ }));
    await expect(bar(page)).toContainText(`${names[2]} is back in To decide.`);
    await page.keyboard.press('z');
    await expect(bar(page)).toContainText(`${names[1]} is back in To decide.`);
    await page.keyboard.press('z');
    await expect(bar(page)).toContainText(`${names[0]} is back in To decide.`);
    expect((await Promise.all(ids.map((id) => read(request, id)))).map(state)).toEqual(before.map(state));
  } finally {
    await archive(request, ids);
  }
});

for (const [name, key] of [['Pass', 'p'], ['I applied', 'a']] as const) {
  test(`${name} answered 1.5 s late says nothing early, and refused it keeps the job; then Undo works`, async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => localStorage.setItem('jh.afterMove', '"stay"'));
    const company = `Slow${key}${Date.now().toString(36)}`;
    const id = await add(request, company);
    let refuse = true;
    await page.route((u) => u.pathname === `/api/jobs/${id}/status`, async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      return refuse ? route.fulfill({ status: 400, json: { message: 'Not now.' } }) : route.fallback();
    });
    try {
      await page.goto('/');
      await row(page, company).click({ timeout: 60_000 });
      await jobBox(page).locator('[data-job-title]').focus();
      await page.keyboard.press(key);
      await page.waitForTimeout(700);
      await expect(bar(page)).toHaveCount(0);
      await expect(bar(page)).toContainText(`Couldn't move ${company}. Not now.`);
      expect((await read(request, id)).status).toBe('ingested');
      refuse = false;
      await press(bar(page).getByRole('button', { name: 'Try again' }));
      await expect(bar(page).getByRole('button', { name: /^Undo/ })).toBeVisible();
      await press(bar(page).getByRole('button', { name: /^Undo/ }));
      await expect(bar(page)).toContainText(`${company} is back in To decide.`);
      expect((await read(request, id)).status).toBe('ingested');
    } finally {
      await archive(request, [id]);
    }
  });
}

test('a job changed since elsewhere: its Undo is refused and dropped, the older one still works', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const tag = Date.now().toString(36);
  const [a, b] = [`OldA${tag}`, `NewB${tag}`];
  const ids = [await add(request, a), await add(request, b)];
  try {
    await page.goto('/');
    await row(page, a).getByRole('button', { name: `Pass on ${a}` }).click({ timeout: 60_000 });
    await expect(bar(page)).toContainText(`Passed on ${a}.`);
    await page.waitForTimeout(400);
    await row(page, b).getByRole('button', { name: `Pass on ${b}` }).click();
    await expect(bar(page)).toContainText(`Passed on ${b}.`);
    expect((await request.patch(`/api/jobs/${ids[1]}/status`, { headers: H, data: { status: 'ingested' } })).ok()).toBe(true);
    await page.keyboard.press('z');
    await expect(bar(page)).toContainText(`Couldn't undo the move of ${b}. It has changed since.`);
    await press(bar(page).getByRole('button', { name: 'Dismiss message' }));
    await page.keyboard.press('z');
    await expect(bar(page)).toContainText(`${a} is back in To decide.`);
    await expect.poll(async () => (await read(request, ids[0])).status).toBe('ingested');
  } finally {
    await archive(request, ids);
  }
});

test('the shortcuts act on the job on screen, and not while typing, in a menu, with a modifier or switched off', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('jh.afterMove', '"stay"'));
  const company = `Keys${Date.now().toString(36)}`;
  const id = await add(request, company);
  const writes: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && !/viewed|wake-seen|\/run$/.test(r.url())) writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  try {
    // A page with no job open: every letter does nothing.
    await page.goto('/?tab=board');
    await expect(page.getByRole('heading', { name: 'Applications' })).toBeVisible({ timeout: 60_000 });
    for (const k of ['j', 'k', 'p', 's', 'a', 'o', 'c', 'z']) await page.keyboard.press(k);
    await page.waitForTimeout(500);
    expect(writes).toEqual([]);
    await page.goto('/');
    await row(page, company).click();
    await jobBox(page).locator('[data-job-title]').focus();
    await page.keyboard.press('Control+p').catch(() => undefined);
    await page.keyboard.press('Alt+a');
    await page.getByLabel('Find a job').click();
    await page.keyboard.type('pasco');
    await page.getByLabel('Find a job').fill('');
    await jobBox(page).getByRole('button', { name: /^More actions/ }).click();
    await page.keyboard.press('p');
    await page.keyboard.press('Escape');
    await page.keyboard.press('?');
    const list = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(list).toBeVisible();
    await page.keyboard.press('p');
    await list.getByRole('checkbox').uncheck();
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    for (const k of ['p', 'a', 's', 'z', '?']) await page.keyboard.press(k);
    await page.waitForTimeout(500);
    expect(writes).toEqual([]);
    await expect(jobBox(page).locator('kbd')).toHaveCount(0);
    // Kept in this browser, and turned on again from the profile menu.
    await page.reload();
    await page.getByRole('button', { name: /^Profile menu/ }).click();
    await page.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
    await expect(list.getByRole('checkbox')).not.toBeChecked();
    await list.getByRole('checkbox').check();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /^Profile menu/ })).toBeFocused();
    await row(page, company).click();
    // With the shortcuts on, the key is drawn in the button's own tooltip and no longer inside the button.
    await jobBox(page).getByRole('button', { name: 'Pass', exact: true }).hover();
    await expect(page.locator('[role="tooltip"]')).toContainText('Moves this job to Done.');
    await expect(page.locator('[role="tooltip"] kbd')).toHaveText('P');
    await page.keyboard.press('s');
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.keyboard.press('c');
    await expect(page.getByRole('textbox', { name: /Ask|question|Message/i }).first()).toBeVisible();
    // With the chat open no letter is a shortcut: it is closed first.
    await page.getByRole('button', { name: 'Hide chat' }).click();
    await page.keyboard.press('/');
    await expect(page.getByLabel('Find a job')).toBeFocused();
    await expect(page.getByLabel('Find a job')).toHaveValue('');
    await page.keyboard.press('Tab');
    await jobBox(page).locator('[data-job-title]').focus();
    await page.keyboard.press('a');
    await expect.poll(async () => (await read(request, id)).status).toBe('applied');
    await expect(bar(page)).toContainText(`Moved ${company} to Applied.`);
  } finally {
    await archive(request, [id]);
  }
});

test('P on a focused row passes that job, not the one on screen', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const tag = Date.now().toString(36);
  const [a, b] = [`OnA${tag}`, `OnB${tag}`];
  const ids = [await add(request, a), await add(request, b)];
  try {
    await page.goto('/');
    await row(page, a).click({ timeout: 60_000 });
    await expect(page.getByRole('toolbar', { name: `Actions for ${a}` })).toBeVisible();
    await row(page, b).focus();
    await page.keyboard.press('p');
    await expect(bar(page)).toContainText(`Passed on ${b}.`);
    expect([(await read(request, ids[0])).status, (await read(request, ids[1])).status]).toEqual(['ingested', 'done']);
    // Pressed with focus on nothing: focus ends on something, not on the page.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('p');
    await expect(bar(page)).toContainText(`Passed on ${a}.`);
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(false);
  } finally {
    await archive(request, ids);
  }
});

const SIZES = [[320, 256, 16], [390, 844, 16], [844, 390, 16], [900, 700, 16], [1024, 768, 16], [1440, 900, 16], [390, 844, 32], [1440, 900, 32]] as const;
for (const [width, height, font] of SIZES) {
  test(`a long message covers nothing at ${width}x${height}${font === 32 ? ', text 200%' : ''}`, async ({ page, request }) => {
    test.slow();
    await page.setViewportSize({ width, height });
    if (font === 32) await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '32px'; }));
    await page.addInitScript(() => localStorage.setItem('jh.afterMove', '"stay"'));
    const company = `Long${width}x${height}f${font} Internationalized Infrastructure Consolidated Holdings ${Date.now().toString(36)}`;
    const id = await add(request, company);
    try {
      // The list with its message, then the job with it.
      await page.goto('/');
      // (A press, not a click: at 320x256 the list's own buttons stand over its one row.)
      await row(page, company).getByRole('button', { name: `Pass on ${company}` }).dispatchEvent('click', {}, { timeout: 60_000 });
      await expect(bar(page)).toContainText('Passed on');
      expect(await coversNothing(page)).toEqual([]);
      await press(bar(page).getByRole('button', { name: /^Undo/ }));
      await expect(bar(page)).toContainText('is back in To decide.');
      await row(page, company).dispatchEvent('click');
      await expect(jobBox(page).locator('[data-job-title]')).toBeVisible();
      await expect(bar(page)).toBeVisible();
      await page.screenshot({ path: `${process.env.T8_SHOTS ?? 'test-results'}/bar-${width}x${height}-${font}.png` });
      expect(await coversNothing(page)).toEqual([]);
      for (const at of ['/?tab=board', '/?tab=board&stage=finished', '/?tab=settings', '/?tab=activity', '/?tab=searches']) {
        // A message of its own on each page: the app says a link could not be found.
        // (The page's data first: a notice that comes with it moves everything.)
        await Promise.all([page.waitForResponse((r) => r.url().endsWith('/api/jobs')), page.goto(at)]);
        await page.waitForTimeout(300);
        await sayLong(page);
        await expect(bar(page)).toBeVisible();
        expect(await coversNothing(page), at).toEqual([]);
      }
    } finally {
      await archive(request, [id]);
    }
  });
}

test('under two notices the message stays above the tabs: 390x844, text 200%', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '32px'; }));
  await page.route('**/api/jobs', async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, json: { ...(await res.json()), noProfile: true, aiPaused: { kind: 'ai_quota', message: 'The plan is used up.' } } });
  });
  await page.goto('/?tab=activity');
  await expect(page.getByRole('button', { name: 'Resume' })).toBeAttached({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Set up profile' })).toBeAttached();
  await sayLong(page);
  await expect(bar(page)).toBeVisible();
  expect(await coversNothing(page)).toEqual([]);
});

test('on a phone, a finger passes, undoes and dismisses, and no key is drawn', async ({ browser, request }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const company = `Finger${Date.now().toString(36)}`;
  const id = await add(request, company);
  try {
    await page.goto('/');
    await row(page, company).waitFor({ timeout: 60_000 });
    await row(page, company).tap();
    const pass = jobBox(page).getByRole('button', { name: 'Pass', exact: true });
    await expect(pass).toBeVisible();
    await expect(jobBox(page).locator('kbd:visible')).toHaveCount(0);
    await pass.tap();
    await expect(bar(page)).toContainText(`Passed on ${company}.`);
    const undo = bar(page).getByRole('button', { name: /^Undo/ });
    // (Polled: the next job takes this one's place, and the bar is drawn anew with it.)
    await expect.poll(async () => (await undo.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await expect(undo.locator('kbd:visible')).toHaveCount(0);
    await page.waitForTimeout(400);
    await undo.tap();
    await expect(bar(page)).toContainText(`${company} is back in To decide.`);
    expect((await read(request, id)).status).toBe('ingested');
    await page.waitForTimeout(400);
    await bar(page).getByRole('button', { name: 'Dismiss message' }).tap();
    await expect(bar(page)).toHaveCount(0);
  } finally {
    await archive(request, [id]);
    await context.close();
  }
});

test('on a phone the bar stays put while the next job loads, and Undo tapped as it arrives is heard', async ({ browser, request }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const company = `Jump${Date.now().toString(36)}`;
  const id = await add(request, company);
  const other = await add(request, `After${Date.now().toString(36)}`);
  try {
    // The job that takes this one's place is slow, so the bar is seen both before and after it arrives. (It is read ahead, so from the start.)
    let arrive!: () => void;
    const slow = new Promise<void>((r) => (arrive = r));
    await page.route((u) => /^\/api\/jobs\/\d+$/.test(u.pathname) && !u.pathname.endsWith(`/${id}`), async (route) => { await slow; await route.continue(); });
    await page.goto(`/?job=${id}`);
    const pass = jobBox(page).getByRole('button', { name: 'Pass', exact: true });
    await expect(pass).toBeVisible({ timeout: 60_000 });
    await pass.tap();
    await expect(bar(page)).toContainText(`Passed on ${company}.`);
    await expect(jobBox(page).locator('[data-job-view]')).toHaveCount(0);
    const loading = await bar(page).boundingBox();
    await page.waitForTimeout(400);
    arrive();
    await jobBox(page).locator('[data-job-title]').filter({ hasNotText: company }).waitFor();
    expect(await bar(page).boundingBox()).toEqual(loading);
    await bar(page).getByRole('button', { name: /^Undo/ }).tap();
    await expect(bar(page)).toContainText(`${company} is back in To decide.`);
  } finally {
    await archive(request, [id, other]);
    await context.close();
  }
});

for (const [width, height] of [[320, 640], [844, 390]] as const) {
  test(`at ${width}x${height} with text 200% the message leaves the job's buttons and its own on screen`, async ({ page, request }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '32px'; }));
    const company = `Big${width}x${height} Internationalized Infrastructure Consolidated Holdings ${Date.now().toString(36)}`;
    const id = await add(request, company);
    try {
      await page.goto(`/?job=${id}`);
      await expect(page.getByRole('toolbar', { name: `Actions for ${company}` })).toBeVisible({ timeout: 60_000 });
      await sayLong(page);
      await expect(bar(page)).toBeVisible();
      const off = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-job-view] [role="toolbar"] button, [data-message-bar] button')].filter((e) => e.checkVisibility()).flatMap((e) => {
        const c = e.getBoundingClientRect();
        const at = document.elementFromPoint((c.left + c.right) / 2, (c.top + c.bottom) / 2);
        return c.top >= 0 && c.bottom <= innerHeight + 1 && c.left >= 0 && c.right <= innerWidth + 1 && at && e.contains(at) ? [] : [`${e.getAttribute('aria-label') ?? e.textContent} ${Math.round(c.left)},${Math.round(c.top)}-${Math.round(c.bottom)}`];
      }));
      await page.screenshot({ path: `${process.env.T8_SHOTS ?? 'test-results'}/big-${width}x${height}.png` });
      await expect.poll(off).toEqual([]);
    } finally {
      await archive(request, [id]);
    }
  });
}

test('at 900x700 a second click where Pass was does not dismiss the message, and the row in its place is in sight', async ({ page, request }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  const tag = Date.now().toString(36);
  const ids: number[] = [];
  for (let i = 0; i < 12; i++) ids.push(await add(request, `Stack${i} ${tag}`));
  try {
    await page.goto('/');
    await expect(row(page, `Stack11 ${tag}`)).toBeVisible({ timeout: 60_000 });
    // A Pass button scrolled to where the message's box will stand (26 px off the bottom), whatever stands above the list.
    const at = await page.evaluate(() => {
      const mid = (e: Element) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
      const b = [...document.querySelectorAll('article[data-job-id] [aria-label^="Pass on "]')].find((e) => mid(e).y >= innerHeight - 26) as Element;
      (b.closest('[role="tabpanel"]') as Element).scrollBy(0, mid(b).y - (innerHeight - 26));
      return mid(b);
    });
    await page.mouse.click(at.x, at.y);
    await expect(bar(page)).toContainText('Passed on');
    // The row that has the focus, in the passed one's place.
    const next = () => page.evaluate(() => document.activeElement?.closest('article[data-job-id]')?.getAttribute('data-job-id'));
    await expect.poll(next).toBeTruthy();
    const under = await next();
    await page.mouse.click(at.x, at.y, { clickCount: 2 });
    await page.waitForTimeout(300);
    await expect(bar(page)).toContainText('Passed on');
    // The second press lands on the message's box here: a box takes every press. The row is still above the bar.
    await expect(bar(page).locator('[data-message-box]')).toBeFocused();
    await expect.poll(() => page.evaluate((id) => document.querySelector(`article[data-job-id="${id}"]`)!.getBoundingClientRect().bottom
      - document.querySelector('[data-message-bar]')!.getBoundingClientRect().top, under)).toBeLessThanOrEqual(1);
  } finally {
    await archive(request, ids);
  }
});

for (const [width, height] of [[390, 844], [844, 390], [900, 700], [1440, 900]] as const) {
  test(`at ${width}x${height} a message does not move the open chat's Send`, async ({ page, request }) => {
    await page.setViewportSize({ width, height });
    const company = `Chat${width} ${Date.now().toString(36)}`;
    const id = await add(request, company);
    try {
      await page.goto('/');
      // The row's button: the job shown beside the list has one of the same name.
      await page.locator(`article[data-job-id="${id}"]`).getByRole('button', { name: `Ask about ${company}`, exact: true }).click({ timeout: 60_000 });
      const send = page.getByRole('button', { name: 'Send', exact: true });
      await expect(send).toBeVisible();
      await page.waitForTimeout(500);
      const before = await send.boundingBox();
      await sayLong(page);
      await expect(bar(page)).toBeVisible();
      expect(await send.boundingBox()).toEqual(before);
    } finally {
      await archive(request, [id]);
    }
  });
}

// The full-screen box of a phone is longer than the screen: its bar stays at the bottom of it, not under the last button.
test('on a phone, Add jobs shows its message without a scroll', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto('/');
  await page.getByRole('button', { name: /^Add jobs?$/ }).first().tap();
  await page.getByRole('tab', { name: 'Type it in' }).tap();
  await page.getByRole('textbox', { name: 'Company', exact: true }).fill('Draft Co');
  await page.getByRole('button', { name: 'Clear', exact: true }).tap();
  await expect(page.getByRole('dialog').getByRole('button', { name: /^Undo/ })).toBeInViewport({ ratio: 1 });
  await context.close();
});

test('under two notices and no message the page keeps its room: 390x844, text 200%', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '32px'; }));
  await page.route('**/api/jobs', async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, json: { ...(await res.json()), noProfile: true, aiPaused: { kind: 'ai_quota', message: 'The plan is used up.' } } });
  });
  await page.goto('/?tab=activity');
  await expect(page.getByRole('button', { name: 'Resume' })).toBeAttached({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Set up profile' })).toBeAttached();
  expect(await page.locator('main').evaluate((m) => m.clientHeight)).toBeGreaterThanOrEqual(Math.floor(844 * 0.4));
});
