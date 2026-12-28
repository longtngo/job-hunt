import { expect, test, type Page } from '@playwright/test';
import { touch, jobBox, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Your own scores in a real browser: the card, the detail's Edit mode, keyboard, focus and the 360 px layout. The API is answered here (as in
// focus.spec.ts) so the breakdown and your ratings are fixed; the real fake-pipeline path to a Bonus and equity row is in tracker.spec.ts.
const AI = { skills: 7, level: 6, location: 10, pay: 3, bonus_equity: 7, culture: 6 } as const;
// The weights this job's score is computed with: culture counts three times. Non-default on purpose, so no number below is
// reachable by the plain mean and the browser has to read them off the detail response (invariant 10: tile and box agree).
const W: Record<Key, number> = { skills: 1, level: 1, location: 1, pay: 1, bonus_equity: 1, culture: 3 };
type Key = keyof typeof AI;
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
    const items = (Object.keys(AI) as Key[]).map((k) => ({ v: mine[k] ?? AI[k], w: W[k] }));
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
        skillScore: null, skillCounts: null, scoreShare: null, scoreLine: 5, // the match is off: the AI's and your numbers only
        scoreDetail: { score: 5, rationale: 'Fits.', strengths: [], gaps: [], dealbreakersHit: [], breakdown: AI, bonusEquityFrom: 'post: annual bonus and RSUs', ...(learned && { learned: { sent: [1, 2], runId: null, adjustments: [{ criterion: 'pay', delta: -1, preferenceId: 1, because: 'x' }] } }) }, yourScores: mine, scoreWeights: W,
      } });
    }
    return route.fulfill({ json: [] });
  });
  return puts;
}

const edit = (page: Page) => page.getByRole('button', { name: 'Edit scores' }).click();
const save = (page: Page) => page.getByRole('button', { name: 'Save scores' }).click();

// The page and every sheet: a sheet scrolls by itself, so what runs past it never widens the document.
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth
  && [...document.querySelectorAll('[role="dialog"]')].every((d) => d.scrollWidth <= d.clientWidth));

for (const width of [1280, 360]) {
  test(`at ${width}px: Edit, set two scores, one save, see them on the card, then back to the AI's scores`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const puts = await serve(page);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Trase' }).click();
    const list = page.getByRole('list', { name: 'Score breakdown' });
    const row = (label: string) => list.getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) });
    const overall = page.getByTestId('overall');
    await expect(list.getByRole('slider')).toHaveCount(0); // locked

    // Escape in Edit drops the draft and leaves the panel open (Radix hears it on the document first).
    await edit(page);
    await expect(row('Skills').getByRole('slider')).toBeFocused();
    await row('Skills').getByRole('slider').fill('1');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Edit scores' })).toBeFocused();
    await expect(row('Skills').locator('b')).toHaveCount(0);

    // By keyboard: Enter on the pencil, then the bars.
    await page.keyboard.press('Enter');
    for (const [label, ai, n] of [['Pay', '3.0', '2'], ['Culture', '6.0', '8']]) {
      await row(label).getByRole('slider', { name: `${label}: AI ${ai}. Set your own ${label} score`, exact: true }).fill(n);
      await expect(row(label).locator('b')).toHaveText(`${n}.0`); // your rating, bold; the panel's rows carry no "yours" badge
      await expect(row(label).locator('s')).toHaveText(`AI ${ai}`); // the AI's value, struck
    }
    // pay 2 and culture 8, culture counted three times: 7 + 6 + 10 + 2 + 7 + 24 over 8 = 7.0.
    await expect(overall).toContainText('7.0');
    await expect(overall).toContainText("The weighted average of the scores below. Yours replace the AI's for the ones you rated.");
    expect(await noOverflow(page)).toBe(true);
    expect((await row('Skills').getByRole('slider').boundingBox())?.width ?? 0).toBeGreaterThan(40);
    expect(puts).toEqual([]);
    await save(page);
    await expect(page.getByRole('button', { name: 'Edit scores' })).toBeFocused();
    // Invariant 10 in a real browser: the panel's tile is the score the API stored and the box is computed here from the breakdown
    // and the weights the detail carries. Both read the same number.
    await expect(jobBox(page).getByTestId('score')).toContainText('7.0');
    await expect(overall).toContainText('7.0');
    await page.keyboard.press('Escape'); // locked: Escape closes the panel
    const card = page.getByRole('article').filter({ hasText: 'Trase' });
    await expect(card).toContainText('2 of 6 rated by you');
    await expect(card).toContainText('7.0'); // the card's tile: the same weighted score the panel shows

    await card.click();
    await edit(page);
    await page.getByRole('button', { name: "Back to the AI's scores" }).focus();
    await page.keyboard.press('Enter');
    await expect(overall).toContainText("The weighted average of the AI's scores below."); // nothing rated: the AI's six, culture counted three times
    await expect(row('Pay').locator('b')).toHaveCount(0);
    await expect(row('Pay').locator('s')).toHaveCount(0);
    expect(puts).toHaveLength(1); // only the draft was reset
    await save(page);
    await expect(row('Pay').getByRole('slider')).toHaveCount(0);
    expect(puts).toEqual([{ pay: 2, culture: 8 }, { pay: null, culture: null }]);
  });
}

// The sixth criterion: AI value and what the AI read it from, then your rating moves the overall, the caption and the card's count.
for (const width of [1280, 360]) {
  test(`at ${width}px: Bonus and equity shows the AI's value and note, and rating it moves the weighted overall`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const puts = await serve(page);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Trase' }).click();
    const row = page.getByRole('list', { name: 'Score breakdown' }).getByRole('listitem').filter({ has: page.getByText('Bonus and equity', { exact: true }) });
    await expect(row).toContainText('AI read: post: annual bonus and RSUs');
    expect(await noOverflow(page)).toBe(true);
    await edit(page);
    await row.getByRole('slider', { name: 'Bonus and equity: AI 7.0. Set your own Bonus and equity score', exact: true }).fill('10');
    await expect(row.locator('b')).toHaveText('10.0'); // your rating, bold; the AI's value struck beside it
    // bonus_equity 10, culture counted three times: 7 + 6 + 10 + 3 + 10 + 18 over 8 = 6.8.
    await expect(page.getByTestId('overall')).toContainText('6.8');
    await expect(page.getByTestId('overall')).toContainText("The weighted average of the scores below. Yours replace the AI's for the ones you rated.");
    await save(page);
    await expect(row.getByRole('slider')).toHaveCount(0);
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
    for (const editing of [false, true]) {
      if (editing) await edit(page);
      const bars = page.getByRole('list', { name: 'Score breakdown' }).locator('.score-bar');
      await expect(bars).toHaveCount(6);
      const widths = await bars.evaluateAll((bs) => bs.map((b) => b.getBoundingClientRect().width));
      expect(widths.every((w) => w === widths[0])).toBe(true);
      expect(widths[0]).toBeGreaterThan(40);
      expect(await noOverflow(page)).toBe(true);
    }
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
    const row = page.getByRole('list', { name: 'Score breakdown' }).getByRole('listitem').filter({ has: page.getByText('Pay', { exact: true }) });
    await edit(page);
    await row.getByRole('slider').fill('2');
    const mine = row.locator('b');
    await expect(mine).toHaveText('2.0');
    await expect(row.getByRole('button', { name: 'Reset Pay' })).toBeVisible(); // Edit: the struck value and Reset are both drawn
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
    const row = page.getByRole('list', { name: 'Score breakdown' }).getByRole('listitem').filter({ has: page.getByText('Pay', { exact: true }) });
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

// A drag in Edit writes the draft only: React's onChange is the platform's `input` event and paints the fill, the native `change`
// writes the draft, and nothing sends until the check. jsdom fires one event per fireEvent, so only a real pointer proves it.
test('a press-and-drag across a bar paints its fill under the pointer and sends nothing; the check sends one PUT', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const puts = await serve(page);
  await page.goto('/');
  await page.getByRole('article').filter({ hasText: 'Trase' }).click();
  await edit(page);
  const bar = page.getByRole('list', { name: 'Score breakdown' }).getByRole('listitem').filter({ has: page.getByText('Skills', { exact: true }) }).getByRole('slider');
  const box = (await bar.boundingBox())!;
  const y = box.y + box.height / 2;
  const start = await bar.evaluate((el) => Number((el as HTMLInputElement).value)); // where the gesture starts: the AI's value, nothing rated
  await page.mouse.move(box.x + 8, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(box.x + (box.width * i) / 10, y);
    if (i === 5) {
      // Mid-gesture, before the release: the fill's edge must be where the pointer left it, not where the gesture started.
      const mid = await bar.evaluate((el) => {
        const b = el as HTMLInputElement;
        return { value: Number(b.value), stop: Number(/(\d+(?:\.\d+)?)%/.exec(b.style.backgroundImage)?.[1] ?? -1) };
      });
      expect(mid.value).toBeLessThan(start);
      expect(mid.stop).toBe(mid.value * 10);
    }
  }
  await page.mouse.up();
  await expect(page.getByTestId('overall')).toContainText('6.8'); // skills 10 for 7: 10 + 6 + 10 + 3 + 7 + 18 over 8 = 6.75
  expect(puts).toEqual([]);
  await save(page);
  await expect(bar).toHaveCount(0);
  expect(puts).toEqual([{ skills: 10 }]);
});

// A finger (CDP touch events): a scroll that starts on a bar must not rate it; a sideways drag and a tap still do.
test.describe('touch', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 412, height: 839 } });
  test('on a phone, a swipe that starts on a bar scrolls and leaves the draft alone; a drag and a tap set it', async ({ page }) => {
    const puts = await serve(page);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Trase' }).click();
    for (const name of ['Edit scores', 'Save scores', 'Cancel']) {
      if (name === 'Save scores') await edit(page);
      const b = (await page.getByRole('button', { name }).boundingBox())!;
      expect(b.height, name).toBe(44);
      expect(b.width, name).toBeGreaterThanOrEqual(44);
    }
    const sheet = jobBox(page);
    const scroller = sheet.locator('[data-job-scroll]'); // the job scrolls under its bar, not the whole panel
    const bar = sheet.getByRole('slider', { name: /^Skills/ });
    const yours = sheet.getByRole('list', { name: 'Score breakdown' }).locator('b');
    // On a phone each slider has a line of its own.
    expect((await bar.boundingBox())!.width).toBeGreaterThan(300);
    // The Why tab alone fits this screen: room to scroll, so a swipe on a bar has somewhere to go.
    await page.addStyleTag({ content: '[data-job-scroll]::after { content: ""; display: block; height: 800px; }' });
    const finger = await touch(page);
    // A swipe's scroll coasts on after the finger has left: the bar would move away from under the next one.
    const center = async () => {
      const still = () => scroller.evaluate(async (d) => { for (let at = -1, n = 0; n < 10; n = d.scrollTop === at ? n + 1 : 0, at = d.scrollTop) await new Promise((r) => requestAnimationFrame(r)); });
      await still();
      await bar.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await still();
    };
    for (const [dx, dy] of [[6, -250], [40, -250]]) {
      await center();
      const top = await scroller.evaluate((d) => d.scrollTop);
      await finger(bar, 0.3, dx, dy);
      await expect.poll(() => scroller.evaluate((d) => d.scrollTop), 'the swipe scrolled').toBeGreaterThan(top + 100);
      await page.waitForTimeout(300); // the release's `change` has no observable effect to wait on
      await expect(bar).toHaveValue('7');
      await expect(yours).toHaveCount(0);
      expect(await bar.evaluate((el) => el.style.backgroundImage)).toContain('70%');
    }
    await center();
    await finger(bar, 0.3, 100, 4);
    await expect(yours).toHaveText(`${await bar.inputValue()}.0`);
    expect(Number(await bar.inputValue())).toBeGreaterThan(3);
    await finger(bar, 0.1, 0, 0);
    await expect.poll(async () => Number(await bar.inputValue())).toBeLessThan(3);
    await expect(yours).toHaveText(`${await bar.inputValue()}.0`);
    // At the panel's top a downward swipe scrolls nothing, so the browser cancels nothing.
    await scroller.evaluate((d) => { d.scrollTop = 0; });
    const set = await bar.inputValue();
    for (const [at, dx] of [[0.9, 6], [0.9, 40]]) {
      await finger(bar, at, dx, 250);
      await page.waitForTimeout(300); // as above
      expect(await scroller.evaluate((d) => d.scrollTop)).toBe(0);
      await expect(bar).toHaveValue(set);
      await expect(yours).toHaveText(`${set}.0`);
    }
    expect(puts).toEqual([]);
  });
});

// A failed save stays in Edit with the draft and says so; the check sends it again.
for (const width of [360, 1280]) {
  test(`at ${width}px: a failed save keeps the draft and shows an error, and nothing runs past the screen`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const puts = await serve(page, false, 1);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Trase' }).click();
    await edit(page);
    const row = page.getByRole('list', { name: 'Score breakdown' }).getByRole('listitem').filter({ has: page.getByText('Skills', { exact: true }) });
    await row.getByRole('slider').fill('9');
    await save(page);
    await expect(page.getByRole('alert')).toHaveText("Couldn't save your scores: it did not go through.");
    await expect(row.getByRole('slider')).toHaveValue('9');
    expect(await noOverflow(page)).toBe(true);
    await save(page);
    await expect(row.getByRole('slider')).toHaveCount(0);
    expect(puts).toEqual([{ skills: 9 }, { skills: 9 }]);
  });
}

test('browser Back with a score note being typed saves it, once', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const puts = await serve(page);
  await page.goto('/');
  await page.getByRole('article').filter({ hasText: 'Trase' }).click();
  await jobBox(page).getByRole('button', { name: 'Add a note on Pay' }).click();
  await page.keyboard.type('KEEP');
  await page.goBack();
  await expect(jobBox(page)).toHaveCount(0);
  await expect.poll(() => puts).toEqual([{ note: { pay: 'KEEP' } }]);
  await page.waitForTimeout(500);
  expect(puts).toHaveLength(1);
});
