import { expect, test, type Page } from '@playwright/test';

// Your own scores in a real browser: the card, the detail, Undo by keyboard, focus and the 360 px layout. The API is answered here (as in
// focus.spec.ts) so the breakdown and your ratings are fixed; the real fake-pipeline path to a Bonus & equity row is in tracker.spec.ts.
const AI = { skills: 7, level: 6, location: 10, pay: 3, bonus_equity: 7, culture: 6 } as const;
// The weights this job's score is computed with: culture counts three times. Non-default on purpose, so no number below is
// reachable by the plain mean and the browser has to read them off the detail response (invariant 10: tile and box agree).
const W: Record<keyof typeof AI, number> = { skills: 1, level: 1, location: 1, pay: 1, bonus_equity: 1, culture: 3 };
type Key = keyof typeof AI | 'overall';
const job = (o: object = {}) => ({
  id: 1, url: 'https://example.com/yours/1', status: 'ingested', outcome: null, company: 'Trase', companySource: 'post', via: [], title: 'Engineer',
  workMode: 'Remote', location: 'Berlin', salary: null, salaryShort: null, techs: ['Go'], score: 5, stale: false, unscored: false, dealbreakerHit: false,
  statusChangedAt: '2026-11-01T10:00:00.000Z', roundCount: 0, why: 'Fits.', archived: false, isNew: false, byHand: false, ratedByYou: 0, scoreYours: false, researchSkipped: null, duplicateOf: null,
  followUpOn: null, followUpReason: null, ...o,
});
const parse = { companyName: 'Trase', positionTitle: 'Engineer', location: 'Berlin', workMode: 'Remote', salary: null, technologies: ['Go'], description: 'Build things.', benefits: [], companyClaims: [], postedBy: [] };

/** `failPuts`: how many of the first scores PUTs answer 500 (they are still recorded). */
async function serve(page: Page, learned = false, failPuts = 0) {
  let mine: Partial<Record<Key, number>> = {};
  const puts: unknown[] = [];
  // The score the API would store: the weighted average of the criteria that have a value (yours, else the AI's). Computed here and
  // not imported from @jh/shared, so the spec reaches the browser's number by its own route and a weight it drops goes red.
  // ponytail: it assumes every criterion has an AI value, so the divisor is the weights of all six. Upgrade: filter to the present ones.
  const summary = () => {
    const items = (Object.keys(AI) as (keyof typeof AI)[]).map((k) => ({ v: mine[k] ?? AI[k], w: W[k] }));
    const score = Math.round(items.reduce((s, i) => s + i.v * i.w, 0) / items.reduce((s, i) => s + i.w, 0) * 10) / 10;
    return job({ score, ratedByYou: Object.keys(mine).length, scoreYours: false });
  };
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } }); // the shell polls it
    // The Applying tab's summary: nothing applying (the top bar reads its queue).
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs' && req.method() === 'GET') return route.fulfill({ json: { jobs: [summary()], noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/jobs/1/scores') {
      const body = req.postDataJSON() as Record<Key, number | null>;
      puts.push(body);
      if (failPuts-- > 0) return route.fulfill({ status: 500, json: { message: 'x' } });
      mine = { ...mine };
      for (const [k, v] of Object.entries(body) as [Key, number | null][]) if (v == null) delete mine[k]; else mine[k] = v;
      return route.fulfill({ json: {} });
    }
    if (path === '/api/jobs/1') {
      return route.fulfill({ json: {
        ...summary(), notes: '', timeline: [], noProfile: false, rounds: [], profileVersion: 1, scoredAt: '2026-11-01T10:00:00.000Z', pasted: false, parse, companyResearch: null,
        scoreDetail: { score: 5, rationale: 'Fits.', strengths: [], gaps: [], dealbreakersHit: [], breakdown: AI, bonusEquityFrom: 'post: annual bonus and RSUs', ...(learned && { learned: { sent: [1, 2], runId: null, adjustments: [{ criterion: 'pay', delta: -1, preferenceId: 1, because: 'x' }] } }) }, yourScores: mine, scoreWeights: W,
      } });
    }
    return route.fulfill({ json: [] });
  });
  return puts;
}

// The page and every sheet: a sheet scrolls by itself, so what runs past it never widens the document.
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth
  && [...document.querySelectorAll('[role="dialog"]')].every((d) => d.scrollWidth <= d.clientWidth));

for (const width of [1280, 360]) {
  test(`at ${width}px: set two scores, see them on the card, go back to the AI's scores and Undo`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const puts = await serve(page);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Trase' }).click();
    const list = page.getByRole('list', { name: 'Fit breakdown' });
    const row = (label: string) => list.getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) });

    // The rows are bars now, so the invalid line can only come from the overall box: its line takes a row of its own there, so the
    // Skills bar keeps its width and nothing runs past the screen.
    await page.getByRole('button', { name: 'Set your overall' }).click();
    await page.getByRole('textbox', { name: 'Your overall' }).fill('abc');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Enter a whole number from 0 to 10.')).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    expect((await row('Skills').getByTestId('bar').boundingBox())?.width ?? 0).toBeGreaterThan(40);
    await page.keyboard.press('Escape'); // closes the box; the panel leaves that Escape alone

    for (const [label, ai, n] of [['Pay', '3.0', '2'], ['Culture', '6.0', '8']]) {
      // The bar is the control: no box and no Enter; fill writes the value at once (it dispatches input and change).
      await row(label).getByRole('slider', { name: `${label}: AI ${ai}. Set your own ${label} score`, exact: true }).fill(n);
      await expect(row(label).getByRole('slider')).toBeFocused(); // fill leaves focus on the bar, and it survives the save's renders
      await expect(row(label).locator('b')).toHaveText(`${n}.0`); // your rating, bold; the panel's rows carry no "yours" badge
      await expect(row(label).locator('s')).toHaveText(`AI ${ai}`); // the AI's value, struck
    }
    const overall = page.getByTestId('overall');
    // pay 2 and culture 8, culture counted three times: 7 + 6 + 10 + 2 + 7 + 24 over 8 = 7.0.
    await expect(overall).toContainText('7.0');
    await expect(overall).toContainText("The weighted average of the scores below. Yours replace the AI's for the ones you rated.");
    // Invariant 10 in a real browser: the panel's tile is the score the API stored and the box is computed here from the breakdown
    // and the weights the detail carries. Both read the same number.
    await expect(page.getByRole('dialog').getByTestId('score')).toContainText('7.0');
    expect(await noOverflow(page)).toBe(true);
    await page.keyboard.press('Escape');
    const card = page.getByRole('article').filter({ hasText: 'Trase' });
    await expect(card).toContainText('2 of 6 rated by you');
    await expect(card).toContainText('7.0'); // the card's tile: the same weighted score the panel shows

    // By keyboard: Back, then Undo, which sits in the panel (a modal) where focus and a screen reader can reach it.
    await card.click();
    await page.getByRole('button', { name: "Back to the AI's scores" }).focus();
    await page.keyboard.press('Enter');
    const status = page.getByRole('dialog').getByRole('status').filter({ hasText: "Back to the AI's scores." });
    await expect(status).toBeVisible();
    await expect(status.getByRole('button', { name: 'Undo' })).toBeFocused();
    await expect(overall).toContainText("The weighted average of the AI's scores below."); // nothing rated: the AI's six, culture counted three times
    await expect(row('Pay').locator('b')).toHaveCount(0); // Back cleared the row: no rating number
    await expect(row('Pay').locator('s')).toHaveCount(0); // and the AI's value stands unstruck
    expect(await noOverflow(page)).toBe(true);
    await page.keyboard.press('Enter');
    await expect(status).toHaveCount(0);
    await expect(overall).toContainText('7.0'); // Undo put pay 2 and culture 8 back, so the box reads 7.0 again
    await expect(row('Pay').locator('b')).toHaveText('2.0');
    await expect(row('Pay').locator('s')).toHaveText('AI 3.0');
    expect(puts).toEqual([
      { pay: 2 }, { culture: 8 },
      { skills: null, level: null, location: null, pay: null, bonus_equity: null, culture: null, overall: null, source: 'back' },
      { pay: 2, culture: 8, source: 'undo' },
    ]);
  });
}

// The sixth criterion: AI value and what the AI read it from, then your rating moves the overall, the caption and the card's count.
for (const width of [1280, 360]) {
  test(`at ${width}px: Bonus & equity shows the AI's value and note, and rating it moves the weighted overall`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const puts = await serve(page);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Trase' }).click();
    const row = page.getByRole('list', { name: 'Fit breakdown' }).getByRole('listitem').filter({ has: page.getByText('Bonus & equity', { exact: true }) });
    await expect(row).toContainText('AI read: post: annual bonus and RSUs');
    expect(await noOverflow(page)).toBe(true);
    await row.getByRole('slider', { name: 'Bonus & equity: AI 7.0. Set your own Bonus & equity score', exact: true }).fill('10');
    await expect(row.locator('b')).toHaveText('10.0'); // your rating, bold; the AI's value struck beside it
    // bonus_equity 10, culture counted three times: 7 + 6 + 10 + 3 + 10 + 18 over 8 = 6.8.
    await expect(page.getByTestId('overall')).toContainText('6.8');
    await expect(page.getByTestId('overall')).toContainText("The weighted average of the scores below. Yours replace the AI's for the ones you rated.");
    expect(puts).toEqual([{ bonus_equity: 10 }]);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('article').filter({ hasText: 'Trase' })).toContainText('1 of 6 rated by you');
  });
}

// The tick is gone (the AI's value moved into its own column), so its geometry has no markup to pin. The property that replaced it
// is ui-spec :15's: all six bars are the same length, and the overflow intent survives as noOverflow. Measured in Chromium, both widths.
for (const width of [1280, 360]) {
  test(`at ${width}px: all six bars are the same length, and nothing runs past the screen`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await serve(page);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Trase' }).click();
    const widths = await page.getByRole('list', { name: 'Fit breakdown' }).getByRole('slider').evaluateAll((bs) => bs.map((b) => b.getBoundingClientRect().width));
    expect(widths).toHaveLength(6);
    expect(widths.every((w) => w === widths[0])).toBe(true);
    expect(widths[0]).toBeGreaterThan(40);
    expect(await noOverflow(page)).toBe(true);
  });
}

// Your rating sits on the row's line, not on the Reset button's line box below it (backlog 99): the bold number, the name and the struck
// AI value share one vertical center, and the struck value stays clear of the number beside it. Real layout, three widths.
for (const width of [360, 390, 1280]) {
  test(`at ${width}px: your rating, the name and the struck AI value share a center`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await serve(page);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Trase' }).click();
    const row = page.getByRole('list', { name: 'Fit breakdown' }).getByRole('listitem').filter({ has: page.getByText('Pay', { exact: true }) });
    await row.getByRole('slider').fill('2');
    const mine = row.locator('b');
    await expect(mine).toHaveText('2.0');
    await expect(row.getByRole('button', { name: 'Reset Pay' })).toBeVisible(); // saved and refetched: the struck value and Reset are both drawn
    await expect(row.locator('s')).toBeVisible();
    const mid = async (l: typeof mine) => { const b = (await l.boundingBox())!; return b.y + b.height / 2; };
    const [m, name, ai] = [await mid(mine), await mid(row.getByText('Pay', { exact: true })), await mid(row.locator('s'))];
    expect(Math.abs(m - name), `rating center ${m} vs name center ${name}`).toBeLessThanOrEqual(1.5);
    expect(Math.abs(m - ai), `rating center ${m} vs struck AI center ${ai}`).toBeLessThanOrEqual(1.5);
    const [sb, mb] = [(await row.locator('s').boundingBox())!, (await mine.boundingBox())!];
    expect(mb.x - (sb.x + sb.width), 'gap between struck AI value and your rating').toBeGreaterThanOrEqual(2);
  });
}

// The struck "before your ratings" value and the AI value beside it (an unrated row a learned preference moved) must not run together
// as "6.08.0": the gap is the AI cell's own gap-1, measured between the <s> and a Range over the AI value's text node.
for (const width of [360, 390, 1280]) {
  test(`at ${width}px: the struck before value keeps a gap from the AI value`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await serve(page, true);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Trase' }).click();
    const row = page.getByRole('list', { name: 'Fit breakdown' }).getByRole('listitem').filter({ has: page.getByText('Pay', { exact: true }) });
    const struck = row.locator('s');
    await expect(struck).toBeVisible();
    const gap = await struck.evaluate((s) => {
      const t = s.nextSibling!; // the AI value's bare text node, the cell's other flex item
      const r = document.createRange();
      r.selectNodeContents(t);
      return r.getBoundingClientRect().left - s.getBoundingClientRect().right;
    });
    expect(gap, 'gap between the struck before value and the AI value').toBeGreaterThanOrEqual(2);
  });
}

// One gesture, one save (fix round, finding 1): React's onChange is the platform's `input` event, which a drag fires once per step
// (measured in chromium: 10 saves for one press-and-drag), so the save listens on the native `change`, which fires once per gesture,
// and React's onChange paints the fill only. jsdom fires one event per fireEvent, so only a real pointer here can see either
// difference; dropping the paint turns the mid-gesture read red, and saving from the paint turns the PUT count red.
test('a press-and-drag across a bar paints its fill under the pointer, and sends one save carrying the value the drag landed on', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const puts = await serve(page);
  await page.goto('/');
  await page.getByRole('article').filter({ hasText: 'Trase' }).click();
  const bar = page.getByRole('list', { name: 'Fit breakdown' }).getByRole('listitem').filter({ has: page.getByText('Skills', { exact: true }) }).getByRole('slider');
  const box = (await bar.boundingBox())!;
  const y = box.y + box.height / 2;
  const start = await bar.evaluate((el) => Number((el as HTMLInputElement).value)); // where the gesture starts: the AI's value, nothing rated
  await page.mouse.move(box.x + 1, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(box.x + (box.width * i) / 10, y);
    if (i === 5) {
      // Mid-gesture, before the release: the thumb is zeroed, so the fill is the only position feedback a drag
      // has. Its edge must be where the pointer left it, not where the gesture started - and the pointer must have moved off it,
      // so the arm cannot pass while the bar is still painting the value it started on.
      const mid = await bar.evaluate((el) => {
        const b = el as HTMLInputElement;
        return { value: Number(b.value), stop: Number(/(\d+(?:\.\d+)?)%/.exec(b.style.backgroundImage)?.[1] ?? -1) };
      });
      expect(mid.value).toBeLessThan(start);
      expect(mid.stop).toBe(mid.value * 10);
    }
  }
  await page.mouse.up();
  await expect.poll(() => puts.length, { timeout: 5_000 }).toBe(1); // the gesture's saves are serialised in one scope
  expect(puts).toEqual([{ skills: 10 }]); // one PUT for the gesture, carrying the value it landed on
});

// A failed save's "Not saved" and Retry sit in a column every row shares, so on a phone only Retry shows (the words stay for screen
// readers): with both, the bar column is about 10px, or nothing beside a struck "before" value (learned, on Pay), and no bar can be
// dragged (backlog 131). The failed row keeps its height, so the rows below do not move under a finger.
for (const width of [360, 390, 1280]) {
  test(`at ${width}px: a row's "Not saved" leaves the other bars usable`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const puts = await serve(page, true, 1);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Trase' }).click();
    const row = (label: string) => page.getByRole('list', { name: 'Fit breakdown' }).getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) });
    const box = async (l: ReturnType<typeof row>) => {
      const b = await l.boundingBox();
      if (!b) throw new Error('no box');
      return b;
    };
    const rowsApart = async () => (await box(row('Level'))).y - (await box(row('Skills'))).y;
    await expect(row('Level')).toBeVisible();
    const apart = await rowsApart();
    await row('Skills').getByRole('slider').fill('9');
    const notSaved = row('Skills').getByText('Not saved');
    const retry = row('Skills').getByRole('button', { name: 'Retry 9' });
    await expect(retry).toBeVisible();
    await expect(notSaved).toBeVisible(); // sr-only passes and display:none does not: screen readers keep the words
    if (width === 1280) {
      expect((await box(notSaved)).width, '"Not saved" drawn, not just read out').toBeGreaterThan(20); // sr-only still counts as visible
      const mid = async (l: typeof retry) => { const b = await box(l); return b.y + b.height / 2; };
      expect(Math.abs(await mid(notSaved) - await mid(retry)), '"Not saved" and Retry on one line').toBeLessThanOrEqual(1);
      return;
    }
    expect(Math.abs(await rowsApart() - apart), 'how far the failure moved the rows below').toBeLessThanOrEqual(2);
    const bar = row('Level').getByRole('slider');
    await bar.scrollIntoViewIfNeeded();
    const b = await box(bar);
    expect(b.width, 'Level bar width').toBeGreaterThanOrEqual(40);
    const y = b.y + b.height / 2;
    await page.mouse.move(b.x + b.width * 0.8, y);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * 0.3, y, { steps: 10 });
    await page.mouse.up();
    await expect(row('Level').locator('b')).toBeVisible();
    expect(puts).toEqual([{ skills: 9 }, { level: 3 }]);
    expect(await noOverflow(page)).toBe(true);
  });
}
