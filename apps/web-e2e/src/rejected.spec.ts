import { expect, test, type Page } from '@playwright/test';
import { contrast, frames, noOverflow, jobBox, barReady, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The Inbox's lists in a real browser: focus after a row leaves or comes back, targets and widths, and real touch on a phone. The API is
// answered here (as in your-scores.spec.ts): the fake pipeline cannot make a rejection, a copy or a due follow-up.
const AI = { skills: 3, level: 6, location: 1, pay: 4, bonus_equity: 5, culture: 7 } as const; // overall 5.0 by the AI, 3.0 as rejected
const job = (id: number, o: object = {}) => ({
  id, url: `https://example.com/rej/${id}`, status: 'ingested', outcome: null, company: `Co${id}`, companySource: 'post', via: [], title: 'Engineer',
  workMode: 'Remote', location: 'Berlin', salary: null, salaryShort: null, techs: ['Go'], score: 8, stale: false, unscored: false, dealbreakerHit: false,
  statusChangedAt: '2026-11-01T10:00:00.000Z', roundCount: 0, why: 'Fits.', archived: false, isNew: false, byHand: false, ratedByYou: 0, scoreYours: false, researchSkipped: null, duplicateOf: null,
  followUpOn: null, followUpReason: null, movedBack: false, snoozedFrom: null, snoozeUntil: null, wokeAt: null, ...o,
});
const rejectedJob = (id: number) => job(id, { status: 'done', outcome: 'Abandoned', score: 3 });
const ids = [101, 102, 103];
const parse = { companyName: 'Co101', positionTitle: 'Engineer', location: 'Berlin', workMode: 'Remote', salary: null, technologies: ['Go'], description: 'Build things.', benefits: [], companyClaims: [], postedBy: [] };

async function serve(page: Page, listed = ids, opts: { failOk?: boolean; extra?: ReturnType<typeof job>[]; undoMs?: number } = {}) {
  let rejected = listed.map((jobId) => ({ jobId, eventId: jobId * 10, score: 3, below: 5, refresh: false, at: '2026-11-02T10:00:00.000Z' }));
  const cleared: typeof rejected = [];
  const oks: unknown[] = [];
  const moved = new Map<number, string>(); // a status set from the detail panel
  const withStatus = (j: ReturnType<typeof job>) => (moved.has(j.id) ? { ...j, status: moved.get(j.id), outcome: null } : j);
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } }); // the shell polls it
    // The Applying tab's summary: nothing applying (the top bar reads its queue).
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs' && req.method() === 'GET') {
      // Enough To decide jobs that the page scrolls well past the Rejected heading.
      const jobs = Array.from({ length: 24 }, (_, i) => job(i + 1, { score: 9 - i / 10 })).concat(listed.map(rejectedJob), opts.extra ?? []).map(withStatus);
      return route.fulfill({ json: { jobs, noProfile: false, rejected, line: 5 } });
    }
    const status = path.match(/^\/api\/jobs\/(\d+)\/status$/);
    if (status && req.method() === 'PATCH') {
      const id = Number(status[1]);
      moved.set(id, (req.postDataJSON() as { status: string }).status);
      rejected = rejected.filter((r) => r.jobId !== id);
      return route.fulfill({ json: {} });
    }
    if (path === '/api/jobs/rejected/ok') {
      const body = req.postDataJSON() as { items: { jobId: number }[] };
      oks.push(body);
      if (opts.failOk) return route.fulfill({ status: 409, json: { message: 'That job is no longer in Filtered.' } });
      cleared.push(...rejected.filter((r) => body.items.some((i) => i.jobId === r.jobId)));
      rejected = rejected.filter((r) => !body.items.some((i) => i.jobId === r.jobId));
      return route.fulfill({ json: {} });
    }
    if (path === '/api/jobs/rejected/ok/undo') {
      if (opts.undoMs) await new Promise((r) => setTimeout(r, opts.undoMs));
      const body = req.postDataJSON() as { items: { jobId: number }[] };
      rejected = [...rejected, ...cleared.filter((r) => body.items.some((i) => i.jobId === r.jobId))].sort((a, b) => a.jobId - b.jobId);
      return route.fulfill({ json: {} });
    }
    const one = path.match(/^\/api\/jobs\/(\d+)$/);
    if (one && listed.includes(Number(one[1]))) {
      return route.fulfill({ json: {
        ...withStatus(rejectedJob(Number(one[1]))), notes: '', timeline: [], noProfile: false, rounds: [], profileVersion: 1, scoredAt: '2026-11-01T10:00:00.000Z', pasted: false, parse, companyResearch: null,
        scoreDetail: { score: 3, rationale: 'Weak.', strengths: [], gaps: [], dealbreakersHit: [], breakdown: AI }, yourScores: {},
      } });
    }
    return route.fulfill({ json: [] });
  });
  // `drop`: the job leaves the list from elsewhere (another tab, the Board), seen on the page's next refetch.
  return { oks, drop: (id: number) => { rejected = rejected.filter((r) => r.jobId !== id); opts.failOk = false; } };
}
// The list refetches when the page is shown again (refetchOnWindowFocus).
const refocusWindow = (page: Page) => page.evaluate(() => {
  for (const v of ['hidden', 'visible']) {
    Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
    window.dispatchEvent(new Event('visibilitychange'));
  }
});

const card = (page: Page, id: number) => page.locator(`article[data-job-id="${id}"]`);

const toFiltered = '/?list=filtered';
const rows = (page: Page) => page.locator('[role="tabpanel"][data-state="active"] article[data-job-id]');
const move = (page: Page, id: number) => card(page, id).getByRole('button', { name: `Move to Inbox: Co${id}` });
// Click-to-row measured several seconds at 8x in the full suite: the 8x waits that span an Inbox re-render get 20 s.
const slow = (rate: number) => (rate > 1 ? { timeout: 20_000 } : {});

for (const width of [1280, 360]) {
  test.describe(`at ${width}px`, () => {
    test.beforeEach(({ page }) => page.setViewportSize({ width, height: 800 }));

    test('each filtered row has its reason on one line, both icons in the same places, and nothing reaches past the edge', async ({ page }) => {
      await serve(page);
      await page.goto(toFiltered);
      await expect(rows(page)).toHaveCount(3);
      const boxes = await Promise.all([101, 102, 103].map(async (id) => [(await move(page, id).boundingBox())!, (await card(page, id).getByRole('button', { name: /^Ask about/ }).boundingBox())!]));
      expect(new Set(boxes.flat().map((b) => b.x)).size).toBe(1);
      for (const [a, b] of boxes) expect(b.y).toBeGreaterThanOrEqual(a.y + a.height - 0.5);
      const line = (await card(page, 101).locator('[data-line]').boundingBox())!;
      expect(line.height).toBeLessThanOrEqual(21);
      expect(await noOverflow(page)).toBe(true);
    });

    test('Move to Inbox takes the row away and focus lands on the row now in its place', async ({ page }) => {
      await serve(page);
      await page.route('**/api/jobs/101/move-back', (r) => r.fallback());
      await page.goto(toFiltered);
      await move(page, 101).focus();
      await page.route((u) => u.pathname === '/api/jobs', (r) => r.fulfill({ json: { jobs: [rejectedJob(102), rejectedJob(103)], noProfile: false, rejected: [102, 103].map((jobId) => ({ jobId, eventId: jobId * 10, score: 3, below: 5, refresh: false, at: '2026-11-02T10:00:00.000Z' })), line: 5 } }));
      await page.keyboard.press('Enter');
      await expect(card(page, 101)).toHaveCount(0);
      await frames(page);
      await expect(card(page, 102)).toBeFocused();
    });
  });
}

// A row's `sr-only` words are position:absolute: with no positioned box in the list they sit against the page and stretch it.
for (const [width, height] of [[1280, 800], [360, 740]]) {
  test(`at ${width}x${height}: a long Filtered list does not make the page scroll, with or without a job open`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const many = Array.from({ length: 20 }, (_, i) => 101 + i);
    await serve(page, many);
    await page.goto(toFiltered);
    await expect(rows(page).getByText(/filtered \d+ days ago/)).toHaveCount(many.length);
    const pageHeight = () => page.evaluate(() => document.scrollingElement!.scrollHeight);
    expect(await pageHeight()).toBeLessThanOrEqual(height);
    await card(page, 101).click({ position: { x: 8, y: 8 } });
    await expect(jobBox(page).getByRole('tablist', { name: 'About this job' })).toBeVisible();
    expect(await pageHeight()).toBeLessThanOrEqual(height);
  });
}

// A label too long for its header is cut short, and never runs under Keep all. The real labels are short, so a long one is put in too.
for (const [width, height, side] of [[1280, 800, 36], [360, 740, 44]]) {
  test(`at ${width}x${height}: each group header's label ends before its Keep all button`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const at = '2026-11-02T10:00:00.000Z';
    const tens = (from: number) => Array.from({ length: 10 }, (_, i) => from + i);
    const [shut, twice, low] = [tens(200), tens(300), tens(400)];
    await serve(page, shut); // the ones whose detail is answered
    await page.route((u) => u.pathname === '/api/jobs', (r) => r.fulfill({ json: {
      jobs: [...shut, ...twice, ...low].map(rejectedJob).concat(job(1)), noProfile: false, line: 7.2,
      rejected: low.map((jobId) => ({ jobId, eventId: jobId * 10, score: 3, below: 7.2, refresh: false, at })),
      duplicates: twice.map((jobId) => ({ jobId, eventId: jobId * 10, dupOf: 1, confidence: 90, at })),
      closed: shut.map((jobId) => ({ jobId, eventId: jobId * 10, at, reason: { code: 'gone', status: 404 } })),
    } }));
    await page.goto(toFiltered);
    // A job open beside the list narrows it (a phone opens one over the list).
    if (width === 1280) {
      await card(page, 200).click({ position: { x: 8, y: 8 } });
      await expect(jobBox(page).getByRole('tablist', { name: 'About this job' })).toBeVisible();
    }
    const heads = page.locator('[data-group-head]');
    await expect(heads).toHaveCount(3);
    const fits = async () => {
      for (const head of await heads.all()) {
        const trash = (await head.getByRole('button', { name: 'Keep all 10 out' }).boundingBox())!;
        expect(Math.min(trash.width, trash.height)).toBeGreaterThanOrEqual(side);
        for (const part of await head.locator('h3 button > span').all()) {
          const box = (await part.boundingBox())!;
          expect(box.x + box.width).toBeLessThanOrEqual(trash.x);
        }
      }
    };
    await fits();
    const labels = heads.locator('h3 button > span:first-of-type');
    await labels.evaluateAll((all) => { for (const l of all) l.textContent = 'A group name far too long for its header '.repeat(4); });
    await fits();
    for (const cut of await labels.evaluateAll((all) => all.map((l) => l.scrollWidth > l.clientWidth && getComputedStyle(l).overflowX === 'hidden'))) expect(cut).toBe(true);
    expect(await noOverflow(page)).toBe(true);
  });
}

// Slowed 8x as well: the rows are drawn late on a busy machine, after the answer.
for (const rate of [1, 8]) {
  test(`Keep all out's Undo brings the rows back and focuses the first${rate > 1 ? ` (CPU ${rate}x slower)` : ''}`, async ({ page }) => {
    test.slow(rate > 1, 'the 8x Inbox re-render takes seconds');
    await serve(page);
    await page.goto(toFiltered);
    if (rate > 1) {
      await expect(card(page, 101)).toBeVisible(); // throttle after the first render
      await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate });
    }
    const all = page.getByRole('button', { name: 'Keep all 3 out' });
    await all.focus();
    await page.keyboard.press('Enter');
    await expect(rows(page)).toHaveCount(0, slow(rate));
    await frames(page);
    await expect(page.getByRole('heading', { name: 'Nothing filtered out' })).toBeFocused(slow(rate));
    await barReady(page);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(card(page, 103)).toHaveCount(1, slow(rate));
    await expect(page.locator('[data-message-bar]')).toContainText('back'); // the message has changed to what came back
    await frames(page);
    await frames(page);
    await expect(card(page, 101)).toBeFocused(slow(rate));
  });
}

test('a failed Keep all out keeps every row, frees the button and leaves focus on it', async ({ page }) => {
  const { oks } = await serve(page, ids, { failOk: true });
  await page.goto(toFiltered);
  const all = page.getByRole('button', { name: 'Keep all 3 out' });
  await all.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-message-bar]')).toContainText('That job is no longer in Filtered.');
  await expect(all).not.toHaveAttribute('aria-disabled', 'true');
  await frames(page);
  await expect(all).toBeFocused();
  await expect(rows(page)).toHaveCount(3);
  expect(oks).toHaveLength(2); // the one retry, with the list read again
});

test('after Keep all out failed, a later refetch that takes a row away moves no focus', async ({ page }) => {
  const server = await serve(page, ids, { failOk: true });
  await page.goto(toFiltered);
  const all = page.getByRole('button', { name: 'Keep all 3 out' });
  await all.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-message-bar]')).toContainText('That job is no longer in Filtered.');
  server.drop(101);
  server.drop(102); // one left: the button stays, as "Keep it out"
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const refetched = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/jobs');
  await refocusWindow(page);
  await refetched;
  await expect(card(page, 101)).toHaveCount(0);
  await frames(page);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
});

// The user's own moves after an Undo are never undone: the row takes focus, and the user clicks the search box again.
for (const rate of [1, 8]) {
  test(`after an Undo focuses the row, a click back into the search box stays there${rate > 1 ? ` (CPU ${rate}x slower)` : ''}`, async ({ page }) => {
    test.slow(rate > 1, 'the 8x Inbox re-render takes seconds');
    await serve(page);
    await page.goto(toFiltered);
    await expect(card(page, 101)).toBeVisible();
    if (rate > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate });
    await page.waitForTimeout(800); // Keep all takes no press just after the list came in (lib/too-soon)
    await page.getByRole('button', { name: 'Keep all 3 out' }).click();
    await expect(card(page, 101)).toHaveCount(0, slow(rate));
    const filter = page.getByLabel('Find a job');
    await filter.click();
    await barReady(page);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(card(page, 101)).toBeFocused(slow(rate));
    await filter.click();
    await frames(page);
    await page.waitForTimeout(100);
    await expect(filter).toBeFocused();
    await page.keyboard.type('1');
    await expect(filter).toHaveValue('1');
  });
}

// Typing in the search box while the Undo is still on its way is the user's: the row does not take focus mid-word.
test('typing in the search box while an Undo is on its way keeps focus and every letter in it', async ({ page }) => {
  await serve(page, ids, { undoMs: 1500 });
  await page.goto(toFiltered);
  await expect(card(page, 101)).toBeVisible();
  await page.waitForTimeout(800); // Keep all takes no press just after the list came in (lib/too-soon)
  await page.getByRole('button', { name: 'Keep all 3 out' }).click();
  await expect(card(page, 101)).toHaveCount(0);
  const filter = page.getByLabel('Find a job');
  const undone = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/jobs/rejected/ok/undo');
  await barReady(page);
  await page.getByRole('button', { name: 'Undo' }).click();
  await filter.click(); // before the undo lands
  await page.keyboard.type('Co1'); // still matches Co101, so the row is there to take focus
  await undone;
  await frames(page);
  await page.waitForTimeout(300);
  await expect(filter).toBeFocused();
  await page.keyboard.type('01');
  await expect(filter).toHaveValue('Co101');
});

// The panel's status menu moves the job out of the list; once the panel closes, focus goes on down the list, not to the page's top.
for (const [listed, from, to] of [[ids, 102, 103], [ids, 103, 102], [[101], 101, null]] as const) {
  test(`a rejected job moved from its detail panel: closing the panel focuses ${to ? `row ${to} (from ${from})` : 'the list heading'}`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('jh.afterMove', '"close"'));
    await serve(page, [...listed]);
    await page.goto(toFiltered);
    await card(page, from).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: /^More actions/ }).click();
    await page.getByRole('menuitem', { name: 'Change stage or finish' }).click();
    const patched = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith(`/api/jobs/${from}/status`));
    await page.getByRole('menuitem', { name: 'Applied' }).click();
    await patched;
    await expect(card(page, from)).toHaveCount(0);
    await expect(page.locator('[data-job-view]')).toHaveCount(0); // "Close the job": it closes by itself
    await frames(page);
    // With nothing left, the list's own heading (the empty list's, once it is drawn).
    await expect(to ? card(page, to) : page.locator('#inbox-list:focus, h3[data-focus-home]:focus')).toBeFocused();
  });
}

test('at 360px every button on the Inbox page is a 40 px touch target', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  // The woke job puts its badge's x on the page: 12 px of its own, but a 40 px hit area on a phone.
  await serve(page, Array.from({ length: 22 }, (_, i) => 101 + i), { extra: [job(900, { score: 9.9, wokeAt: '2026-12-20T10:00:00.000Z' })] }); // 22: Show 2 more
  const short = () => page.locator('[role="tabpanel"][data-state="active"] button').evaluateAll((bs) => {
    const px = (v: string) => Number.parseFloat(v) || 0;
    return bs.filter((b) => b.getBoundingClientRect().width > 0).map((b) => {
      const r = b.getBoundingClientRect();
      const cs = getComputedStyle(b, '::after');
      const afterH = cs.content !== 'none' && cs.position === 'absolute' ? px(cs.height) : 0;
      return [(b.getAttribute('aria-label') || b.textContent?.trim() || '?'), Math.round(Math.max(r.height, afterH))] as const;
    }).filter(([, h]) => h < 40);
  });
  await page.goto('/');
  await expect(card(page, 900)).toBeVisible();
  expect(await short()).toEqual([]);
  await page.goto(toFiltered);
  await expect(page.getByRole('button', { name: 'Show 2 more' })).toBeVisible();
  expect(await short()).toEqual([]);
});

test('at 360px the banners\' buttons are 44 px touch targets', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } }); // the top bar reads its queue
    return path === '/api/jobs'
      ? route.fulfill({ json: { jobs: [job(1)], noProfile: true, aiPaused: { kind: 'ai_auth', message: 'x' }, rejected: [], line: 5 } })
      : route.fulfill({ json: {} });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Find a job' }).click();
  await page.getByRole('searchbox', { name: 'Find a job' }).fill('nothing matches this');
  // The no-match screen's own button, not the box's cross of the same name.
  for (const b of [page.getByRole('button', { name: 'Resume' }), page.getByRole('button', { name: 'Set up profile' }), page.locator('[data-search-results]').getByRole('button', { name: 'Clear search' })]) {
    expect((await b.boundingBox())!.height, await b.innerText()).toBeGreaterThanOrEqual(44);
  }
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`${colorScheme}: the score chips, the marks and the lines of a row reach 4.5:1, on plain and New rows`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const extra = [job(60, { score: 5, ratedByYou: 6, scoreYours: true }), job(61, { score: null, byHand: true, why: null }), job(62, { score: 3, stale: true, isNew: true })];
    await serve(page, ids, { extra });
    await page.goto('/');
    await expect(card(page, 61)).toContainText('Not scored');
    const bands = await page.locator('[data-testid="score"]').evaluateAll((ts) => [...new Set(ts.map((t) => t.className.match(/bg-(hi|mid|lo)-soft|bg-muted/)?.[0]))]);
    expect(bands.sort()).toEqual(['bg-hi-soft', 'bg-lo-soft', 'bg-mid-soft', 'bg-muted']);
    expect(await contrast(page.locator('[data-testid="score"]'))).toBeGreaterThanOrEqual(4.5);
    expect(await contrast(card(page, 62).locator('[data-line]'))).toBeGreaterThanOrEqual(4.5);
    expect(await contrast(card(page, 62).getByText('New', { exact: true }))).toBeGreaterThanOrEqual(4.5);
  });
}

test('200% text at 320px: the lists and their rows fit, with no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const links = Array.from({ length: 12 }, (_, i) => job(200 + i, { status: 'initialized', score: null, title: null, company: null, error: { run: 'read', kind: 'unknown', message: 'No posting.' } } as object));
  await serve(page, ids, { extra: [job(60, { isNew: true, wokeAt: null, company: 'A company with a very long name indeed' }), ...links] });
  for (const path of ['/', toFiltered]) {
    await page.goto(path);
    await expect(rows(page).first()).toBeVisible();
    await page.addStyleTag({ content: 'html { font-size: 200% } * { transition: none !important }' });
    await frames(page);
    if (path === '/') await expect(page.getByRole('button', { name: '12 links could not be read' })).toBeVisible();
    // The whole page, the top bar too. Transitions are off: a poll would else pass while a button still eases to its new size.
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('header *, [role="tabpanel"][data-state="active"] *')]
      // The section row scrolls sideways by design: what it holds may lie past the edge, the row itself may not.
      .filter((e) => (e.getBoundingClientRect().right > window.innerWidth + 1 && !e.parentElement?.closest('[role="group"][aria-label="Show"]')) || (e.matches('button') && e.scrollWidth > e.clientWidth + 1)).map((e) => `${e.tagName} ${e.textContent?.slice(0, 30)}`)), path).toEqual([]);
    expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.querySelector('[role="tabpanel"][data-state="active"]')!.scrollWidth])).toEqual([320, 320]);
  }
});

// Real touch: taps, not clicks. Two passes without moving the finger, and a list button, on a phone.
test.describe('on a phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  async function phone(page: Page) {
    const patched: string[] = [];
    const posts: unknown[] = [];
    let jobs = [job(1, { score: 9 }), job(2, { score: 8 }), job(3, { score: 7 }), job(4, { status: 'applied', followUpOn: '2026-01-01' }), job(5, { status: 'initialized', score: null, title: null, company: null, error: { run: 'read', kind: 'unknown', message: 'No posting.' } } as object)];
    await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
      if (path === '/api/apply') return route.fulfill({ json: { enabled: false, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
      if (path === '/api/jobs' && req.method() === 'GET') return route.fulfill({ json: { jobs, noProfile: false, rejected: [], line: 5 } });
      const status = path.match(/^\/api\/jobs\/(\d+)\/status$/);
      if (status) {
        patched.push(path);
        jobs = jobs.filter((j) => j.id !== Number(status[1]));
        return route.fulfill({ json: { eventId: 1 } });
      }
      if (req.method() !== 'GET') posts.push(req.postDataJSON());
      return route.fulfill({ json: {} });
    });
    return { patched, posts };
  }
  const centre = async (page: Page, name: string) => {
    const b = (await page.getByRole('button', { name }).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };

  test('two passes in a row without moving the finger', async ({ page }) => {
    const { patched } = await phone(page);
    await page.goto('/');
    const at = await centre(page, 'Pass on Co1');
    await page.touchscreen.tap(at.x, at.y);
    await expect(card(page, 1)).toHaveCount(0);
    await page.waitForTimeout(400); // past a double tap
    await page.touchscreen.tap(at.x, at.y);
    await expect(card(page, 2)).toHaveCount(0);
    expect(patched).toEqual(['/api/jobs/1/status', '/api/jobs/2/status']);
    await expect(jobBox(page)).toHaveCount(0);
  });

  test('the lists by tap; the bell opens a sheet that moves the day; a link takes pasted text', async ({ page }) => {
    const { posts } = await phone(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Follow up 1' }).tap();
    await expect(page).toHaveURL(/list=follow/);
    await page.getByRole('button', { name: 'Follow up with Co4' }).tap();
    await page.getByRole('menuitem', { name: /^In 3 days/ }).tap();
    await expect.poll(() => posts.length).toBe(1);
    await page.goBack();
    await page.getByRole('button', { name: '1 link could not be read' }).tap();
    await page.getByRole('button', { name: /^Paste text or PDF/ }).tap();
    const box = page.getByRole('textbox', { name: 'Text of the job post' });
    await expect(box).toBeFocused();
    expect(await box.evaluate((e) => getComputedStyle(e).fontSize)).toBe('16px');
    await box.fill('Rust engineer');
    await page.getByRole('button', { name: 'Read it' }).tap();
    await expect.poll(() => posts).toContainEqual({ text: 'Rust engineer' });
    expect(await noOverflow(page)).toBe(true);
  });
});

// The row that goes brings the next one's button up under the pointer (lib/too-soon).
for (const [name, context] of [['1440', { viewport: { width: 1440, height: 900 } }], ['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]] as const) {
  test(`${name}: a double press on Move to Inbox moves one job, and the next moves after the wait`, async ({ browser }) => {
    const page = await browser.newPage(context);
    const { drop } = await serve(page);
    const moved: number[] = [];
    await page.route('**/api/jobs/*/move-back', (route) => {
      const id = Number(new URL(route.request().url()).pathname.split('/')[3]);
      moved.push(id);
      drop(id);
      return route.fulfill({ json: { eventId: id * 1000 } });
    });
    // From a longer list: the shorter one does not hold the first press.
    await page.goto('/?list=decide');
    await expect(rows(page)).toHaveCount(24);
    await page.getByRole('button', { name: /^Filtered/ }).click();
    const r = (await move(page, 101).boundingBox())!;
    const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
    const press = () => (name === 'phone' ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    for (const [gap, taken, left] of [[150, [101], 2], [500, [101, 102], 1]] as const) {
      await press();
      await page.waitForTimeout(gap);
      await press();
      await page.waitForTimeout(900);
      expect(moved, `gap ${gap}`).toEqual(taken);
      await expect(rows(page)).toHaveCount(left);
    }
    await page.context().close();
  });
}

// The open job's own buttons: the next job opens under the pointer, with the same button in the same place (lib/too-soon).
for (const [name, context] of [['1440', { viewport: { width: 1440, height: 900 } }], ['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]] as const) {
  test(`${name}: a double press on the open job's Move to Inbox moves one job; a job the person opens, and a key, are not held`, async ({ browser }) => {
    const page = await browser.newPage(context);
    const { drop } = await serve(page, [101, 102, 103, 104, 105, 106]);
    const moved: number[] = [];
    let slow = 0;
    await page.route('**/api/jobs/*/move-back', async (route) => {
      const id = Number(new URL(route.request().url()).pathname.split('/')[3]);
      moved.push(id);
      await new Promise((r) => setTimeout(r, slow));
      drop(id);
      return route.fulfill({ json: { eventId: id * 1000 } });
    });
    // The hold counts from when the next job came, by the page's Date: it stands still until `later`, so no load moves a press across it.
    let now = Date.now();
    const later = () => page.clock.setFixedTime((now += 1000));
    await later();
    await page.goto('/?list=filtered&job=101');
    const button = jobBox(page).getByRole('button', { name: 'Move to Inbox', exact: true });
    const open = page.locator('[data-job-view]');
    const at = async () => {
      const r = (await button.boundingBox())!;
      return [r.x + r.width / 2, r.y + r.height / 2] as const;
    };
    await expect(button).toBeEnabled();
    const to = await at();
    const press = () => (name === 'phone' ? page.touchscreen.tap(...to) : page.mouse.click(...to));
    // Job `id` is in place with its button where the pressed one was, and the 350 ms that holds every decision is past.
    const came = async (id: number) => {
      await expect(open).toHaveAttribute('data-job-view', String(id));
      await expect(button).toBeEnabled();
      await expect.poll(at).toEqual(to);
      await page.waitForTimeout(400);
    };
    const notTaken = async (id: number) => {
      const before = [...moved];
      await press();
      await page.waitForTimeout(500);
      expect(moved, `on job ${id}`).toEqual(before);
    };
    // 101 was opened by the person: its first press counts.
    await press();
    for (const id of [102, 103]) {
      await came(id);
      await notTaken(id);
      await later();
      // The last answer is slow, and time passes while it is out: the wait counts from when the next job came, not from the press.
      if (id === 103) slow = 1200;
      await press();
      await expect.poll(() => moved.at(-1)).toBe(id);
    }
    await later();
    await came(104);
    await notTaken(104);
    // A key is never held.
    slow = 0;
    await button.press('Enter');
    await expect.poll(() => moved).toEqual([101, 102, 103, 104]);
    await page.context().close();
  });
}

test.describe('on a phone on its side', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 844, height: 390 } });

  test('the list buttons and the line\'s buttons are 44 px', async ({ page }) => {
    const link = job(61, { status: 'initialized', score: null, title: null, company: null, error: { run: 'read', kind: 'unknown', message: 'No posting.' } } as object);
    await serve(page, ids, { extra: [link, job(62, { isNew: true })] });
    await page.goto('/');
    const heights = async (names: (string | RegExp)[]) => Promise.all(names.map(async (name) => (await page.getByRole('button', { name }).first().boundingBox())!.height));
    for (const h of await heights([/^To decide/, /^Filtered/, '1 link could not be read', 'Select', /new as seen$/])) expect(h).toBeGreaterThanOrEqual(44);
    await page.getByRole('button', { name: /^Filtered/ }).tap();
    for (const h of await heights(['Keep all 3 out'])) expect(h).toBeGreaterThanOrEqual(44);
  });
});

test('the small outline buttons of the unread links are white, with a border', async ({ page }) => {
  const link = (id: number) => job(id, { status: 'initialized', score: null, title: null, company: null, error: { run: 'read', kind: 'unknown', message: 'No posting.' } } as object);
  await serve(page, ids, { extra: [link(61), link(62)] });
  await page.goto('/?list=unread');
  for (const name of ['Archive all 2', /^Paste text or PDF/, /^Try again/]) {
    const look = await page.getByRole('button', { name }).first().evaluate((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).borderTopWidth]);
    expect(look).toEqual(['rgb(255, 255, 255)', '1px']);
  }
});
