import { expect, test, type Page } from '@playwright/test';
import { contrast, frames, noOverflow, touch } from './support';

// Rejected automatically in a real browser: the rail (column at 1280, chips at 360), its jump-and-focus, focus after OK, and the card editor
// at 360. The API is answered here (as in your-scores.spec.ts): the fake pipeline cannot make a rejection or a breakdown to rate.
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
      if (opts.failOk) return route.fulfill({ status: 409, json: { message: 'That job is no longer in Rejected automatically.' } });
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

for (const width of [1280, 360]) {
  test.describe(`at ${width}px`, () => {
    test.beforeEach(({ page }) => page.setViewportSize({ width, height: 800 }));

    test("each card's OK, Not right and Change sit under the reason, in one row when the card is wide enough", async ({ page }) => {
      await serve(page);
      await page.goto('/');
      const card = page.locator('article[data-job-id="101"]');
      const reason = (await card.locator('[data-reason]').boundingBox())!;
      const tops = (await Promise.all((await card.getByRole('button').all()).map((b) => b.boundingBox()))).map((b) => b!.y);
      expect(tops).toHaveLength(3);
      expect(Math.min(...tops)).toBeGreaterThanOrEqual(reason.y + reason.height - 0.5); // under the reason, not beside it
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(width >= 700 ? 12 : 60); // one row; at 360 Change may wrap to a second
    });

    test('the rail is a column or chips, and Rejected automatically jumps to its heading and focuses it', async ({ page }) => {
      await serve(page, Array.from({ length: 12 }, (_, i) => 101 + i)); // ten cards below the heading: enough to scroll it to the top
      await page.goto('/');
      const items = page.getByRole('navigation', { name: 'Inbox sections' }).getByRole('button');
      await expect(items).toHaveCount(3);
      const [a, b] = await Promise.all([items.nth(0).boundingBox(), items.nth(1).boundingBox()]);
      if (width >= 1024) expect(b!.y).toBeGreaterThan(a!.y + a!.height - 1); // a column
      else { expect(b!.y).toBe(a!.y); expect(b!.x).toBeGreaterThan(a!.x); } // chips on one row
      expect(await noOverflow(page)).toBe(true);

      const heading = page.locator('#inbox-rejected');
      expect((await heading.boundingBox())!.y).toBeGreaterThan(800); // below the fold before the click
      await page.getByRole('navigation', { name: 'Inbox sections' }).getByRole('button', { name: /^Rejected automatically/ }).click();
      await expect(heading).toBeFocused();
      await frames(page);
      // At the top of the scrolling tab panel (below the top bar).
      const top = await page.locator('[role="tabpanel"][data-state="active"]').evaluate((p) => p.getBoundingClientRect().top);
      expect(Math.abs((await heading.boundingBox())!.y - top)).toBeLessThan(1);
    });

    test('under a filter that only a rejected job matches, its section starts at the top of the column, with no gap above', async ({ page }) => {
      await serve(page);
      await page.goto('/');
      // From the rail: its top beside the column (1280), its bottom above it (360).
      const fromRail = (sel: string) => page.locator(sel).evaluate((el, wide) => {
        const rail = document.querySelector('nav[aria-label="Inbox sections"]')!.getBoundingClientRect();
        return el.getBoundingClientRect().top - (wide ? rail.top : rail.bottom);
      }, width >= 1024);
      const first = await fromRail('#inbox-todecide >> xpath=..'); // To decide's header row, the column's first block with no filter
      // Below To decide the section keeps its 24 px gap.
      expect(await page.locator('section[aria-labelledby="inbox-rejected"]').evaluate((el) => el.getBoundingClientRect().top - el.previousElementSibling!.getBoundingClientRect().bottom)).toBe(24);
      await page.getByLabel('Filter').fill('Co101');
      await expect(page.locator('section[aria-labelledby="inbox-rejected"] article')).toHaveCount(1);
      await expect(page.locator('#inbox-todecide')).toHaveCount(0);
      expect(await fromRail('section[aria-labelledby="inbox-rejected"]')).toBe(first);
    });

    test('OK removes the card and focus lands on the next card\'s OK', async ({ page }) => {
      const { oks } = await serve(page);
      await page.goto('/');
      const ok = (id: number) => card(page, id).getByRole('button', { name: 'OK', exact: true });
      await ok(101).focus();
      await page.keyboard.press('Enter');
      await expect(card(page, 101)).toHaveCount(0);
      await frames(page);
      await expect(ok(102)).toBeFocused();
      expect(oks).toEqual([{ items: [{ jobId: 101, eventId: 1010 }] }]);
    });
  });
}

// Click-to-card measured 4.3-9.2 s at 8x in the full suite (the app's refetch lands in under 0.1 s): the 8x waits that span an Inbox re-render get 20 s.
const slow = (rate: number) => (rate > 1 ? { timeout: 20_000 } : {});

// Slowed 8x as well: sonner hands focus back from an effect that runs late on a busy machine, after the card has it (seen in the full run).
for (const rate of [1, 8]) {
  test(`OK all's Undo brings the cards back and focuses the first${rate > 1 ? ` (CPU ${rate}x slower)` : ''}`, async ({ page }) => {
    test.slow(rate > 1, 'the 8x Inbox re-render takes seconds');
    await serve(page);
    await page.goto('/');
    if (rate > 1) {
      await expect(card(page, 101)).toBeVisible(); // throttle after the first render
      await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate });
    }
    const all = page.getByRole('button', { name: 'OK all 3' });
    await all.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('section[aria-labelledby="inbox-rejected"] article')).toHaveCount(0, slow(rate));
    await frames(page);
    await expect(page.locator('#inbox-rejected')).toBeFocused();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(card(page, 103)).toHaveCount(1, slow(rate));
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0); // the toast is gone, and with it sonner's hand-back
    await frames(page);
    await frames(page);
    await expect(card(page, 101)).toBeFocused(slow(rate));
    if (rate > 1) return;
    // Where the user goes next is theirs, within the same 2 s: only sonner's hand-back from the card is undone.
    await page.keyboard.press('Tab');
    await frames(page);
    await expect(card(page, 101).getByRole('button', { name: 'OK', exact: true })).toBeFocused();
    await page.getByRole('navigation', { name: 'Inbox sections' }).getByRole('button', { name: /^Rejected automatically/ }).click();
    await frames(page);
    await expect(page.locator('#inbox-rejected')).toBeFocused();
  });
}

test('a failed OK all keeps every card, frees their buttons and leaves focus on OK all', async ({ page }) => {
  const { oks } = await serve(page, ids, { failOk: true });
  await page.goto('/');
  const all = page.getByRole('button', { name: 'OK all 3' });
  await all.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('That job is no longer in Rejected automatically.')).toBeVisible();
  await expect(all).not.toHaveAttribute('aria-disabled', 'true');
  await frames(page);
  await expect(all).toBeFocused();
  for (const id of ids) await expect(card(page, id).getByRole('button', { name: 'OK', exact: true })).not.toHaveAttribute('aria-disabled', 'true');
  expect(oks).toHaveLength(1);
});

for (const what of ['a card\'s OK', 'OK all'] as const) {
  test(`after ${what} failed, a later refetch that takes a card away moves no focus`, async ({ page }) => {
    const server = await serve(page, ids, { failOk: true });
    await page.goto('/');
    const control = what === 'OK all' ? page.getByRole('button', { name: 'OK all 3' }) : card(page, 101).getByRole('button', { name: 'OK', exact: true });
    await control.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('That job is no longer in Rejected automatically.')).toBeVisible();
    await expect(control).not.toHaveAttribute('aria-disabled', 'true');
    server.drop(101);
    if (what === 'OK all') server.drop(102); // one left: OK all goes too
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const refetched = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/jobs');
    await refocusWindow(page);
    await refetched;
    await expect(card(page, 101)).toHaveCount(0);
    await frames(page);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  });
}

// The user's own moves after an Undo are never undone: focus was in Filter before the toast, so sonner hands it back there, the card
// then takes it, and the user clicks Filter again. Measured, sonner's hand-back had already landed before the guard armed in 35 of 36
// runs, so the guard is usually not armed here; its stand-down at the user's move is pinned by apps/web/src/lib/return-focus.spec.ts,
// "after a press, a move to Filter is the user's and is left alone".
for (const rate of [1, 8]) {
  test(`after an Undo focuses the card, a click back into Filter stays there${rate > 1 ? ` (CPU ${rate}x slower)` : ''}`, async ({ page }) => {
    test.slow(rate > 1, 'the 8x Inbox re-render takes seconds');
    await serve(page);
    await page.goto('/');
    if (rate > 1) {
      await expect(card(page, 101)).toBeVisible(); // throttle after the first render
      await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate });
    }
    await card(page, 101).getByRole('button', { name: 'OK', exact: true }).click();
    await expect(card(page, 101)).toHaveCount(0, slow(rate));
    const filter = page.getByLabel('Filter');
    await filter.click();
    await filter.fill('Co10');
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(card(page, 101)).toBeFocused(slow(rate));
    await filter.click();
    await frames(page);
    await page.waitForTimeout(100);
    await expect(filter).toBeFocused();
    await page.keyboard.type('1');
    await expect(filter).toHaveValue('Co101');
  });
}

// Typing in Filter, where sonner handed focus back while the Undo was still on its way, is the user's: the card does not take focus mid-word.
test('typing in Filter while an Undo is on its way keeps focus and every letter in Filter', async ({ page }) => {
  await serve(page, ids, { undoMs: 1500 });
  await page.goto('/');
  await card(page, 101).getByRole('button', { name: 'OK', exact: true }).click();
  await expect(card(page, 101)).toHaveCount(0);
  const filter = page.getByLabel('Filter');
  await filter.click();
  const undone = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/jobs/rejected/ok/undo');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(filter).toBeFocused(); // sonner's hand-back, before the undo lands
  await page.keyboard.type('Co1'); // still matches Co101, so the card is there to take focus
  await undone;
  await expect(card(page, 101)).toBeVisible();
  await frames(page);
  await page.waitForTimeout(300);
  await expect(filter).toBeFocused();
  await page.keyboard.type('01');
  await expect(filter).toHaveValue('Co101');
});

// The panel's status menu moves the job out of the list; once the panel closes, focus goes on down the list, not to the page's top.
for (const [listed, from, to] of [[ids, 102, 103], [ids, 103, 102], [[101], 101, null]] as const) {
  test(`a rejected job moved from its detail panel: closing the panel focuses ${to ? `card ${to} (from ${from})` : 'the section heading'}`, async ({ page }) => {
    await serve(page, [...listed]);
    await page.goto('/');
    await card(page, from).focus();
    await page.keyboard.press('Enter');
    const status = page.getByRole('combobox', { name: 'Status' });
    await expect(status).toBeVisible();
    await status.click();
    const patched = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith(`/api/jobs/${from}/status`));
    await page.getByRole('option', { name: 'Applied' }).click();
    await patched;
    await expect(page.locator(`section[aria-labelledby="inbox-rejected"] article[data-job-id="${from}"]`)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await frames(page);
    await expect(to ? card(page, to) : page.locator('#inbox-rejected')).toBeFocused();
  });
}

test('at 360px every button on the Inbox page is a 40 px touch target', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  // The stale+woke job puts both badges' x on the page: 12 px of their own, but a 40 px hit area on a phone.
  await serve(page, Array.from({ length: 12 }, (_, i) => 101 + i), { extra: [job(900, { stale: true, wokeAt: '2026-12-20T10:00:00.000Z' })] }); // 12: Show 2 more
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Show 2 more' })).toBeVisible();
  // The hit box is the button's own rect unioned with a centred absolutely positioned ::after (the x's hit area). Height only, as
  // today: nine icon buttons are 28-29 px wide on purpose. The label is the aria-label where there is one, so a failing x names itself.
  const short = await page.locator('[role="tabpanel"][data-state="active"] button').evaluateAll((bs) => {
    const px = (v: string) => Number.parseFloat(v) || 0;
    return bs.filter((b) => b.getBoundingClientRect().width > 0).map((b) => {
      const r = b.getBoundingClientRect();
      const cs = getComputedStyle(b, '::after');
      const afterH = cs.content !== 'none' && cs.position === 'absolute' ? px(cs.height) : 0;
      return [(b.getAttribute('aria-label') || b.textContent?.trim() || '?'), Math.round(Math.max(r.height, afterH))] as const;
    }).filter(([, h]) => h < 40);
  });
  expect(short).toEqual([]);

  // The hit areas are really hittable: the ::after boxes generated, not clipped by the card, not painted over by a later sibling.
  // Every button whose own height is under 40 px gets its 40 px box hit-tested at the four corners, 1 px inside — Chrome treats the
  // box's right and bottom edges as outside at the exact corner (measured at 360 and 390). The fixture's stale+woke job puts both
  // x on the page, so two buttons qualify and the count is pinned: a fixture that stops rendering one cannot pass blind. Card 900
  // sits off screen among the 24 To decide cards, so it is scrolled into view first.
  await card(page, 900).scrollIntoViewIfNeeded();
  const { under, misses } = await page.locator('[role="tabpanel"][data-state="active"] button').evaluateAll((bs) => {
    const r = (b: Element) => b.getBoundingClientRect();
    const short = bs.filter((b) => r(b).width > 0 && r(b).height < 40);
    const hit = (b: Element, x: number, y: number) => { const el = document.elementFromPoint(x, y); return !!el && (el === b || b.contains(el)); };
    const misses = short.map((b) => {
      const q = r(b);
      const cx = q.x + q.width / 2, cy = q.y + q.height / 2;
      const hits = [hit(b, cx - 19, cy - 19), hit(b, cx + 19, cy - 19), hit(b, cx - 19, cy + 19), hit(b, cx + 19, cy + 19)]; // TL TR BL BR
      return [(b.getAttribute('aria-label') || b.textContent?.trim() || '?'), hits] as const;
    }).filter(([, hits]) => hits.some((h) => !h));
    return { under: short.length, misses };
  });
  expect(under).toBe(2); // the fixture's two x's: without one of them the corner test below is blind to it
  expect(misses).toEqual([]); // every corner hits the button or a descendant; the label rides along in a failure
});

test('at 360px the banners\' buttons are 40 px touch targets', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } }); // the top bar reads its queue
    return path === '/api/jobs'
      ? route.fulfill({ json: { jobs: [job(1)], noProfile: true, aiPaused: { kind: 'ai_auth', message: 'x' }, rejected: [], line: 5 } })
      : route.fulfill({ json: {} });
  });
  await page.goto('/');
  await page.getByLabel('Filter').fill('nothing matches this');
  for (const name of ['Resume', 'Set up profile', 'Clear filter']) expect((await page.getByRole('button', { name }).boundingBox())!.height, name).toBeGreaterThanOrEqual(40);
});

test('at 360px the card editor fits, and location 9 with skills 8 offers Save and move to To decide', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await serve(page);
  await page.goto('/');
  await card(page, 101).getByRole('button', { name: 'Change scores' }).click();
  await expect(page.getByRole('button', { name: 'Save my scores' })).toBeVisible();
  await expect(page.getByRole('slider', { name: 'Bonus & equity: AI 5.0. Set your own Bonus & equity score', exact: true })).toBeVisible();
  for (const [label, ai, n] of [['Location', '1.0', '9'], ['Skills', '3.0', '8']]) {
    // There is no box and no Enter: the drag writes the card's draft at once, and fill leaves focus on the row's bar.
    await card(page, 101).getByRole('slider', { name: `${label}: AI ${ai}. Set your own ${label} score`, exact: true }).fill(n);
    await frames(page);
    await expect(card(page, 101).locator('li', { hasText: label }).locator('input')).toBeFocused(); // the bar, not <body>
  }
  const save = page.getByRole('button', { name: 'Save and move to To decide' });
  await expect(save).toBeVisible();
  await expect(save).not.toHaveAttribute('aria-disabled', 'true');
  // The overall the editor shows is the plain average of the six criteria that have a value, so location 9 and skills 8 replace the
  // AI's 1 and 3: (8 + 6 + 9 + 4 + 5 + 7) / 6 = 6.5, above the line of 5, so Save offers to move the job back to To decide.
  await expect(card(page, 101).getByTestId('callout')).toContainText('6.5 clears your line of 5');
  expect(await noOverflow(page)).toBe(true);
  const box = (await save.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(360);
});

test.describe('touch', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 412, height: 600 } });
  test('a swipe that starts on a card bar scrolls and changes nothing', async ({ page }) => {
    await serve(page);
    await page.goto('/');
    await card(page, 101).getByRole('button', { name: 'Change scores' }).click();
    const bar = card(page, 101).getByRole('slider', { name: /^Skills/ });
    await bar.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const top = (await bar.boundingBox())!.y;
    await (await touch(page))(bar, 0.9, 6, -200);
    await expect.poll(async () => (await bar.boundingBox())!.y, 'the swipe scrolled').toBeLessThan(top - 50);
    await page.waitForTimeout(300); // the release's `change` has no observable effect to wait on
    await expect(bar).toHaveValue('3');
    await expect(card(page, 101).getByRole('button', { name: 'Reset Skills' })).toHaveCount(0);
  });
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`${colorScheme}: every score tile's small label reaches 4.5:1 (yours, no score), in each band`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const extra = [job(60, { score: 5, ratedByYou: 6, scoreYours: true }), job(61, { score: null, byHand: true, why: null })];
    await serve(page, ids, { extra });
    await page.goto('/');
    await expect(card(page, 61)).toContainText('no score');
    // Each band (hi 9.0, mid 6.0, lo 3.0), yours (5.0) and an unscored hand job.
    const bands = await page.locator('[data-testid="score"]').evaluateAll((ts) => [...new Set(ts.map((t) => t.className.match(/bg-(hi|mid|lo)-soft|bg-muted/)?.[0]))]);
    expect(bands.sort()).toEqual(['bg-hi-soft', 'bg-lo-soft', 'bg-mid-soft', 'bg-muted']);
    expect(await contrast(page.locator('[data-testid="score"] small'))).toBeGreaterThanOrEqual(4.5);
  });

  test(`${colorScheme}: the reason line and the "clears your line" callout reach 4.5:1`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await serve(page);
    await page.goto('/');
    expect(await contrast(page.locator('article[data-job-id="101"] .text-lo').first())).toBeGreaterThanOrEqual(4.5);
    await card(page, 101).getByRole('button', { name: 'Change scores' }).click();
    // The rows are bars: the drag writes the draft at once, no box and no Enter.
    await card(page, 101).getByRole('slider', { name: 'Location: AI 1.0. Set your own Location score', exact: true }).fill('10');
    await card(page, 101).getByRole('slider', { name: 'Skills: AI 3.0. Set your own Skills score', exact: true }).fill('10');
    await expect(card(page, 101).getByTestId('callout')).toContainText('clears your line of 5');
    expect(await contrast(card(page, 101).getByTestId('callout'))).toBeGreaterThanOrEqual(4.5);
  });
}

// A copy the AI moved to Done: Different takes the card off the list, its Undo (naming the same move) brings it back. The API is
// answered here: the fake pipeline cannot make a judged copy.
test('a moved copy: Different removes the card, Undo brings it back', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const orig = { id: 900, company: 'Zillow', companySource: 'post', via: [], url: 'https://example.com/z', status: 'done', archived: false, title: 'Senior SDE', history: [{ kind: 'applied', at: '2026-12-04T12:00:00.000Z' }] };
  const copyJob = job(7, { status: 'done', outcome: 'Abandoned', score: null, duplicateOf: orig, matchedBy: 'ai', matchConfidence: 92, matchReason: 'Same team.', blockedBy: orig });
  let listed = true;
  const sent: { url: string; body: unknown }[] = [];
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs' && req.method() === 'GET') {
      return route.fulfill({ json: { jobs: [job(1), copyJob, { ...job(900, { status: 'done', outcome: 'Abandoned' }), company: 'Zillow' }], noProfile: false, rejected: [], line: 5,
        ...(listed && { duplicates: [{ jobId: 7, eventId: 70, dupOf: 900, confidence: 92, at: '2026-12-16T12:00:00.000Z' }] }) } });
    }
    if (path === '/api/jobs/7/duplicate-answer' || path === '/api/jobs/7/duplicate-answer/undo') {
      sent.push({ url: path, body: req.postDataJSON() });
      listed = path.endsWith('/undo');
      return route.fulfill({ json: {} });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto('/');
  const a = card(page, 7);
  await expect(a.getByTestId('score')).toHaveAttribute('aria-label', '92% same');
  await expect(a.locator('[data-reason]')).toContainText('Same job as Zillow - Senior SDE (you applied Dec 4), 92% sure');
  await a.getByRole('button', { name: 'Compare posts' }).click();
  const swatch = await a.getByText('differs').locator('i').evaluate((i) => { const c = getComputedStyle(i); return [c.width, c.height, c.borderTopLeftRadius]; });
  expect(swatch).toEqual(['10px', '10px', '2px']); // a small square, as in v3, not a circle
  await a.getByRole('button', { name: 'Hide comparison' }).click();
  await a.getByRole('button', { name: 'Different' }).click();
  await expect(a).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(card(page, 7)).toHaveCount(1);
  expect(sent).toEqual([{ url: '/api/jobs/7/duplicate-answer', body: { same: false, eventId: 70 } }, { url: '/api/jobs/7/duplicate-answer/undo', body: { eventId: 70 } }]);
});

// Layout answered by a browser: OK all is at the far right of the header, and a
// Settings answer row has its title on the first line, the AI line on the second and the pill at the right.
test('layout at 1280: OK all far right and the answer rows in two lines with the pill at the right', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const answers = Array.from({ length: 12 }, (_, i) => ({ jobId: 100 + i, otherId: 900, title: `Role ${i} with a fairly long title`, company: `Company ${i}`, confidence: 90, same: true, at: new Date(Date.parse('2026-12-14T12:00:00Z') - i * 86_400_000).toISOString() }));
  await serve(page);
  // The Settings page also reads learning, integrations and saved answers: those go to the real api; the jobs and shell routes stay as `serve` made them.
  await page.route((u) => u.pathname.startsWith('/api/') && !/^\/api\/(jobs|searches|apply$)/.test(u.pathname), (r) => r.continue());
  await page.route('**/api/profile', async (r) => {
    if (r.request().method() !== 'GET') return r.continue();
    const res = await r.fetch();
    return r.fulfill({ response: res, json: { ...(await res.json()), dupAuto: { enabled: true, min: 85 }, dupAnswers: answers } });
  });
  await page.goto('/');
  const sec = page.locator('section[aria-labelledby="inbox-rejected"]');
  const okAll = (await sec.getByRole('button', { name: /^OK all/ }).boundingBox())!;
  const box = (await sec.boundingBox())!;
  expect(okAll.x + okAll.width).toBeGreaterThan(box.x + box.width - 2);
  await page.getByRole('button', { name: /^Profile menu/ }).click();
  await page.getByRole('menuitem', { name: 'Profile & settings' }).click();
  await page.getByRole('button', { name: /How your answers compare/ }).click();
  const li = page.getByRole('listitem').filter({ hasText: 'Company 0 - Role 0' });
  const [title, line, pill] = await Promise.all([li.locator('b'), li.getByText(/^AI said the same job/), li.getByText('You agreed')].map((l) => l.boundingBox()));
  expect(line!.y).toBeGreaterThan(title!.y + title!.height - 2); // the AI line is under the title
  expect(pill!.x).toBeGreaterThan(line!.x + line!.width); // the pill is at the right
  await page.unrouteAll({ behavior: 'ignoreErrors' }); // a profile GET still in flight must not reach `r.fetch()` after the test ended
});
