import { expect, test, type Page, type Route } from '@playwright/test';
import { detail, job, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The app's shell, on answers given here: 124 new jobs, a search running, a run queued (so Applying shows) and one that needs you.
async function crowded(page: Page, n = 124, resumes = false) {
  const jobs = Array.from({ length: n }, (_, i) => job(i + 1, `Co${i + 1}`, { isNew: true }));
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/jobs') return route.fulfill({ json: { jobs, noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: Array.from({ length: n > 999 ? n : 1 }, (_, i) => ({ id: i + 1, jobId: 1, company: 'Co1', title: 'Engineer', state: 'queued' })), finished: [], paused: false, needsYou: resumes ? 100 : 1 } });
    if (resumes && path === '/api/career') return route.fulfill({ json: { on: true, state: 'done', questions: [], unplaced: [], career: null, reading: [] } });
    if (resumes && path === '/api/resumes/jobs') return route.fulfill({ json: [] });
    if (path === '/api/searches') return route.fulfill({ json: { searches: [{ id: 1, name: 's', running: true, last: null }] } });
    if (path === '/api/jobs/1') return route.fulfill({ json: detail(jobs[0]) });
    if (path === '/api/jobs/1/chat') return route.fulfill({ json: { messages: [], busy: false, sources: [] } });
    return route.fulfill({ json: {} });
  });
}

test('the phone layout starts under 840 px wide or 480 px high', async ({ page }) => {
  await crowded(page);
  await page.goto('/');
  for (const [width, height, phone] of [[840, 480, false], [839, 480, true], [840, 479, true], [1280, 800, false]] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Board/ }), `${width}x${height}`).toHaveCount(phone ? 1 : 0);
    await expect(page.getByRole('tab', { name: 'Board' }), `${width}x${height}`).toHaveCount(phone ? 0 : 1);
  }
});

test('the top bar spans the window over an open chat', async ({ page }) => {
  await crowded(page);
  for (const width of [1280, 1000, 901]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/?chat=1');
    const panel = page.getByRole('region', { name: 'Chat' });
    await expect(panel).toBeVisible();
    for (const control of [page.getByRole('searchbox', { name: 'Find a job' }), page.getByRole('button', { name: 'Add jobs' }), page.getByRole('button', { name: /^Profile menu/ })]) {
      const b = (await control.boundingBox())!;
      expect(b.x + b.width, `${width}`).toBeLessThanOrEqual(width);
      expect(await control.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), `${width}`).toBe(true);
    }
    const header = (await page.locator('header').boundingBox())!;
    expect(header.width, `${width}`).toBe(width);
    expect((await panel.boundingBox())!.y, `${width}`).toBeGreaterThanOrEqual(header.height);
  }
});

test('at 840 px with every count shown, the search box keeps 140 px of text', async ({ page }) => {
  await crowded(page);
  await page.goto('/');
  for (const width of [840, 999, 1000, 1099, 1100, 1280]) {
  await page.setViewportSize({ width, height: 800 });
  await expect(page.getByRole('tab', { name: /^Applying/ })).toBeVisible();
  const box = page.getByRole('searchbox', { name: 'Find a job' });
  await box.fill('Co1'); // the clear button takes its room too
  expect((await box.boundingBox())!.width).toBeGreaterThanOrEqual(140);
  const bar = await page.locator('header').evaluate((h) => ({ over: h.scrollWidth - h.clientWidth, height: h.clientHeight, last: h.lastElementChild!.getBoundingClientRect().right }));
  expect(bar.over, `${width}`).toBeLessThanOrEqual(0);
  expect(bar.height).toBeLessThanOrEqual(56);
  expect(bar.last, `${width}`).toBeLessThanOrEqual(width);
  }
  await expect(page.getByRole('button', { name: 'Add jobs' })).toHaveAttribute('title', 'Add jobs');
});

// The Resumes tab (Optimized resumes on) is one more word in the same row: 840 is the narrowest, 1000 where the title comes back.
test('with the Resumes tab and every count shown, the top bar keeps one row', async ({ page }) => {
  await crowded(page, 1234, true);
  for (const width of [840, 1000]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    await expect(page.getByRole('tab', { name: 'Resumes' })).toBeVisible();
    await expect(page.getByRole('tab', { name: /^Applying/ })).toContainText('100 needs you');
    const box = page.getByRole('searchbox', { name: 'Find a job' });
    await box.fill('nothing');
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    expect((await box.boundingBox())!.width, `${width}`).toBeGreaterThanOrEqual(140);
    const bar = await page.locator('header').evaluate((h) => ({ over: h.scrollWidth - h.clientWidth, height: h.clientHeight }));
    expect(bar.over, `${width}`).toBeLessThanOrEqual(0);
    expect(bar.height, `${width}`).toBeLessThanOrEqual(56);
  }
});

test('at 840 px three and four digit counts cut nothing', async ({ page }) => {
  test.slow(); // over a thousand cards to draw
  for (const n of [999, 1234]) {
    await page.unrouteAll();
    await crowded(page, n);
    await page.setViewportSize({ width: 840, height: 800 });
    await page.goto('/');
    await expect(page.getByRole('tab', { name: new RegExp(`^Inbox ${n} ${n} new`) })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('searchbox', { name: 'Find a job' }).fill('nothing');
    expect((await page.getByRole('searchbox', { name: 'Find a job' }).boundingBox())!.width, `${n}`).toBeGreaterThanOrEqual(140);
    const bar = await page.locator('header').evaluate((h) => ({ over: h.scrollWidth - h.clientWidth, last: h.lastElementChild!.getBoundingClientRect().right }));
    expect(bar.over, `${n}`).toBeLessThanOrEqual(0);
    expect(bar.last, `${n}`).toBeLessThanOrEqual(840);
  }
});

test('on the bottom bar the count bubble stays inside its own button', async ({ page }) => {
  await crowded(page);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Main' });
    const inbox = nav.getByRole('button', { name: /^Inbox 124 124 new/ });
    const badge = (await inbox.locator('[data-slot="count-bubble"]').boundingBox())!;
    const own = (await inbox.boundingBox())!;
    expect(badge.x + badge.width, `${width}`).toBeLessThanOrEqual(own.x + own.width);
  }
});

// A tab that arrives late pushes the others from under a press: each keeps its place from the first paint of the next visit.
for (const [width, height] of [[1440, 900], [390, 844]]) test(`at ${width}px no tab moves once the reads land`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  let wait = 0;
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { ok: true, version: 't', commit: 't' } });
    await new Promise((r) => setTimeout(r, wait));
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 1 } });
    if (path === '/api/jobs') return route.fulfill({ json: { jobs: [1, 2, 3].map((i) => job(i, `Co${i}`, { isNew: true })), noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/searches') return route.fulfill({ json: { searches: [{ id: 1, name: 'x', queries: 'x', sites: '', everyHours: null, cap: 5, nextRunAt: null, running: true, last: null, adapters: [] }] } });
    return route.fulfill({ json: {} });
  });
  const nav = page.getByRole(width < 840 ? 'navigation' : 'tablist', { name: 'Main' });
  const places = () => nav.locator('[data-nav]').evaluateAll((all) => all.map((e) => `${e.getAttribute('data-nav')} ${Math.round(e.getBoundingClientRect().x)} ${Math.round(e.getBoundingClientRect().width)}`));
  await page.goto('/');
  await expect(nav.locator('[data-nav="inbox"]')).toHaveAccessibleName(/^Inbox 3 3 new/);
  await expect(nav.getByRole('img', { name: '(a search is running)' })).toBeAttached();
  const settled = await places();
  expect(settled.map((p) => p.split(' ')[0])).toEqual(['inbox', 'applying', 'board', 'searches', 'activity']);
  wait = 4000;
  await page.reload();
  await expect(nav.locator('[data-nav="inbox"]')).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined)); // the fallback font's words are narrower
  expect(await places()).toEqual(settled);
});

// Over a thousand in every section and new jobs among them: every bubble reads its widest, "99+" on a section and on the bar.
const day = '2020-01-01';
const big = (n: number) => {
  const jobs = Array.from({ length: n * 4 }, (_, i) => job(i + 1, `Co${i + 1}`, [
    { isNew: true }, { status: 'applied', followUpOn: day }, { status: 'snoozed', snoozeUntil: '2099-01-01T00:00:00.000Z' }, { status: 'ingested' },
  ][i % 4]));
  return { jobs, noProfile: false, rejected: jobs.filter((_, i) => i % 4 === 3).map((j) => ({ jobId: j.id, eventId: j.id, score: 3, below: 5, refresh: false, at: '2026-11-01T10:00:00.000Z' })), line: 5 };
};
async function answered(page: Page, jobs: (route: Route) => Promise<unknown>) {
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/jobs') return jobs(route);
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 1 } });
    return route.fulfill({ json: {} });
  });
}
const main = (page: Page, width: number, height: number) => page.getByRole(width < 840 || height < 480 ? 'navigation' : 'tablist', { name: 'Main' });

// What a bubble or a dot covers: the letters of any label, its own too, and every other button's icon and mark.
// The section row scrolls sideways, so its marks may lie past the window; up and down it must hold them.
const clashes = (page: Page) => page.evaluate(() => {
  const owners = [...document.querySelectorAll('[data-nav], [role="group"][aria-label="Show"] button')];
  const row = document.querySelector('[role="group"][aria-label="Show"]');
  const boxes = owners.map((o) => {
    const words: DOMRect[] = [];
    const walk = document.createTreeWalker(o, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      if (!t.textContent?.trim() || t.parentElement?.closest('.sr-only, [data-slot="count-bubble"]')) continue;
      const r = document.createRange();
      r.selectNodeContents(t);
      words.push(...r.getClientRects());
    }
    return { words, other: [...o.querySelectorAll('svg, [data-slot]:not([data-slot="button"])')].map((e) => e.getBoundingClientRect()) };
  });
  const marks = owners.flatMap((o, i) => [...o.querySelectorAll('[data-slot="count-bubble"], span[title$=" new"]')].map((e) => ({ i, m: e.getBoundingClientRect() })));
  const bad: string[] = [];
  let gap = Infinity;
  for (const { i, m } of marks) {
    const name = `${owners[i].textContent} [${Math.round(m.x)},${Math.round(m.y)} ${Math.round(m.width)}x${Math.round(m.height)}]`;
    if (row?.contains(owners[i])) {
      const r = row.getBoundingClientRect();
      if (m.top < r.top || m.bottom > r.bottom) bad.push(`${name} is cut by the section row`);
    } else if (m.left < 0 || m.top < 0 || m.right > window.innerWidth || m.bottom > window.innerHeight) bad.push(`${name} is cut by the window`);
    boxes.forEach(({ words, other }, j) => {
      for (const b of i === j ? words : [...words, ...other]) {
        const x = Math.max(b.left - m.right, m.left - b.right), y = Math.max(b.top - m.bottom, m.top - b.bottom);
        if (x < 0 && y < 0) bad.push(`${name} covers ${owners[j].textContent}`);
        else if (y < 0 && i !== j) gap = Math.min(gap, x);
      }
    });
  }
  const buttons = [...(row?.children ?? [])];
  for (const e of buttons) if (e.scrollWidth > e.clientWidth) bad.push(`${e.textContent} overflows by ${e.scrollWidth - e.clientWidth}`);
  for (const e of buttons) { // a section's label (its first text, not the bubble) is in the middle of its button
    const text = e.querySelector('span.relative')!.firstChild!;
    const r = document.createRange();
    r.selectNodeContents(text);
    const t = r.getBoundingClientRect(), b = e.getBoundingClientRect();
    const off = t.x + t.width / 2 - (b.x + b.width / 2);
    if (Math.abs(off) > 1) bad.push(`${text.textContent} is ${Math.round(Math.abs(off))} px off centre`);
  }
  // The desktop's top tabs: the word's line is centred in the tab. The Inbox count bubble and new dot float (absolute), so they are
  // not the line; a badge or a dot that sits beside the word is. The phone's bottom bar carries no role of tab, so it is not checked.
  for (const t of document.querySelectorAll('[role="tab"][data-nav]')) {
    let l = Infinity, r = -Infinity;
    const add = (a: number, b: number) => { l = Math.min(l, a); r = Math.max(r, b); };
    const walk = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.textContent?.trim() || n.parentElement?.closest('.sr-only, [data-slot="count-bubble"]')) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const rect of range.getClientRects()) add(rect.left, rect.right);
    }
    for (const e of t.querySelectorAll('*')) {
      if (e.closest('.sr-only, [data-slot="count-bubble"], span[title$=" new"]')) continue;
      const cs = getComputedStyle(e);
      if (cs.position === 'absolute' || cs.position === 'fixed') continue;
      const rect = e.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      add(rect.left, rect.right);
    }
    const nav = t.getAttribute('data-nav') ?? '';
    const box = t.getBoundingClientRect();
    const off = (l + r) / 2 - (box.x + box.width / 2);
    if (Math.abs(off) > 1) bad.push(`${nav.charAt(0).toUpperCase()}${nav.slice(1)} is ${Math.round(Math.abs(off))} px off centre`);
  }
  const tops = new Set(buttons.map((e) => Math.round(e.getBoundingClientRect().top)));
  // The phone's row is one line; the desktop's wraps, so that every count shows without a scroll.
  if (matchMedia('(width < 840px), (height < 480px)').matches) {
    if (tops.size > 1) bad.push(`the section row has ${tops.size} lines`);
  } else if (row) {
    const r = row.getBoundingClientRect();
    for (const e of row.querySelectorAll('[data-slot="count-bubble"]')) {
      const m = e.getBoundingClientRect();
      if (m.left < r.left || m.right > r.right) bad.push(`${e.parentElement?.textContent} has its bubble past the row's side`);
    }
  }
  return { bad, lines: tops.size, marks: marks.length, gap: Math.round(gap * 10) / 10, row: row ? `${row.clientWidth}/${row.scrollWidth}` : '' };
});

test('no count bubble or new dot covers a label, at any width or with the narrowest list', async ({ page }, info) => {
  test.slow(); // four thousand jobs
  const answer = big(1001);
  await answered(page, (route) => route.fulfill({ json: answer }));
  // [width, height, the list's width beside a job: 280 is the narrowest it goes (LIST_MIN)]
  for (const [width, height, list] of [[360, 740], [390, 844], [740, 420], [840, 800], [840, 800, 280], [1280, 800], [1280, 800, 280], [1440, 900]]) {
    const at = `${width}x${height}${list ? ` list ${list}` : ''}`;
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await page.evaluate((w) => (w ? localStorage.setItem('jh.widths', JSON.stringify({ list: w })) : localStorage.removeItem('jh.widths')), list ?? 0);
    await page.reload();
    await expect(main(page, width, height).locator('[data-nav="inbox"]').getByText('99+', { exact: true }), at).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('group', { name: 'Show' }).getByText('99+', { exact: true }), at).toHaveCount(4);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const found = await clashes(page);
    info.annotations.push({ type: at, description: `${found.marks} marks, nearest label ${found.gap}px, section row ${found.row}` });
    console.log(at, JSON.stringify(found));
    expect(found.bad, at).toEqual([]);
    expect(found.marks, at).toBe(6);
    if (list === 280 || at === '1280x800') expect(found.lines, `${at} section row lines`).toBe(2);
    // The last section, past the edge of a narrow row, scrolls into view with its whole bubble.
    const last = page.getByRole('group', { name: 'Show' }).getByRole('button').last();
    expect(await last.evaluate((b) => {
      b.scrollIntoView({ block: 'nearest', inline: 'end' });
      const m = b.querySelector('[data-slot="count-bubble"]') as Element;
      const r = m.getBoundingClientRect(), row = (b.parentElement as Element).getBoundingClientRect();
      const on = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); // the list's resize handle lies over its last few px
      return r.left >= row.left && r.right <= Math.min(row.right, window.innerWidth) && m.contains(on) ? 'seen' : `${r.left},${r.right} in ${row.left},${row.right} under ${on?.outerHTML.slice(0, 120)}`;
    }), at).toBe('seen');
  }
});

for (const [width, height] of [[1440, 900], [390, 844]]) test(`at ${width}px the Inbox count waits as a placeholder, shows none on an error, and moves no tab at 0`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  let jobs: 'wait' | 'fail' | 'none' = 'wait';
  let release: (() => void) | undefined;
  const held = new Promise<void>((r) => { release = r; });
  await answered(page, async (route) => {
    if (jobs === 'wait') await held;
    return jobs === 'fail' ? route.fulfill({ status: 500, json: { message: 'no' } }) : route.fulfill({ json: { jobs: [], noProfile: false, rejected: [], line: 5 } });
  });
  const nav = main(page, width, height);
  const bubble = nav.locator('[data-nav="inbox"] [data-slot="count-bubble"]');
  const places = () => nav.locator('[data-nav]').evaluateAll((all) => all.map((e) => `${e.getAttribute('data-nav')} ${Math.round(e.getBoundingClientRect().x)} ${Math.round(e.getBoundingClientRect().width)}`));
  await page.goto('/');
  await expect(bubble).toHaveText('');
  await expect(nav.locator('[data-nav="applying"]')).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  expect((await clashes(page)).bad).toEqual([]);
  const waiting = await places();
  jobs = 'none';
  release?.();
  await expect(bubble).toHaveCount(0);
  expect(await places()).toEqual(waiting);
  jobs = 'fail';
  const failed = page.waitForResponse((r) => r.url().endsWith('/api/jobs') && r.status() === 500);
  await page.reload();
  await failed;
  await expect(bubble).toHaveCount(0, { timeout: 30_000 });
});

// The pressed or focused section, with its bubble, past the edge of a sideways row.
test('the pressed and the focused section scroll into view with their bubble', async ({ page }) => {
  test.slow();
  const answer = big(1001);
  await answered(page, (route) => route.fulfill({ json: answer }));
  const filtered = page.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^Filtered/ });
  // Where the button and its bubble stand against the row's visible rect: 'seen', or their edges.
  const inView = () => filtered.evaluate((b) => {
    const row = (b.parentElement as Element).getBoundingClientRect();
    const out = [b, b.querySelector('[data-slot="count-bubble"]') as Element].map((e) => e.getBoundingClientRect())
      .filter((r) => r.left < row.left - 0.5 || r.right > row.right + 0.5 || r.top < row.top || r.bottom > row.bottom);
    return out.length ? out.map((r) => `${r.left},${r.right} outside ${row.left},${row.right}`).join(' ') : 'seen';
  });
  // The app's font lands late, as on a first visit: the row grows under the scroll made with the fallback.
  await page.route('**/*.woff2', async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
  for (const [width, height] of [[360, 740], [390, 844], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/?list=filtered');
    await expect(filtered).toHaveText(/\b99\+/, { timeout: 30_000 });
    await expect(filtered).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => document.fonts.ready.then(() => undefined)); // judged with the font in, not before
    await expect.poll(inView, { message: `${width} deep link` }).toBe('seen');
  }
  await page.setViewportSize({ width: 420, height: 740 }); // wide enough for the last section to peek in
  await page.goto('/');
  await expect(filtered).toHaveText(/\b99\+/, { timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  expect(await inView()).not.toBe('seen'); // it starts past the edge
  // A press on the part that shows picks it, though focus scrolls the row under the pointer.
  await page.mouse.click(410, ((await filtered.boundingBox()) ?? { y: 0 }).y + 22);
  await expect(filtered).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/');
  await expect(filtered).toHaveText(/\b99\+/, { timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^To decide/ }).focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
  await expect(filtered).toBeFocused();
  expect(await inView()).toBe('seen');
});
