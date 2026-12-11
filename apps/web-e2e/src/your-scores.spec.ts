import { expect, test, type Page } from '@playwright/test';

// Your own scores in a real browser: the card, the detail, Undo by keyboard, focus and the 360 px layout. The API is answered here (as in
// focus.spec.ts) so the breakdown and your ratings are fixed; the real fake-pipeline path to a Bonus & equity row is in tracker.spec.ts.
const AI = { skills: 7, level: 6, location: 10, pay: 3, bonus_equity: 7, culture: 6 } as const;
type Key = keyof typeof AI | 'overall';
const job = (o: object = {}) => ({
  id: 1, url: 'https://example.com/yours/1', status: 'ingested', outcome: null, company: 'Trase', companySource: 'post', via: [], title: 'Engineer',
  workMode: 'Remote', location: 'Berlin', salary: null, salaryShort: null, techs: ['Go'], score: 5, stale: false, unscored: false, dealbreakerHit: false,
  statusChangedAt: '2026-11-01T10:00:00.000Z', roundCount: 0, why: 'Fits.', archived: false, isNew: false, byHand: false, ratedByYou: 0, scoreYours: false, researchSkipped: null, duplicateOf: null,
  followUpOn: null, followUpReason: null, ...o,
});
const parse = { companyName: 'Trase', positionTitle: 'Engineer', location: 'Berlin', workMode: 'Remote', salary: null, technologies: ['Go'], description: 'Build things.', benefits: [], companyClaims: [], postedBy: [] };

async function serve(page: Page) {
  let mine: Partial<Record<Key, number>> = {};
  const puts: unknown[] = [];
  // ponytail: the criteria-only rule (AI overall + mean change over 6); the spec never sets an overall. Upgrade: import effectiveScore.
  const summary = () => {
    const keys = Object.keys(AI) as (keyof typeof AI)[];
    const score = Math.round((5 + keys.reduce((s, k) => s + (mine[k] ?? AI[k]) - AI[k], 0) / 6) * 10) / 10;
    return job({ score, ratedByYou: Object.keys(mine).length, scoreYours: false });
  };
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } }); // the shell polls it
    // The Applying tab's summary: nothing applying (the top bar reads its queue).
    if (path === '/api/apply') return route.fulfill({ json: { now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs' && req.method() === 'GET') return route.fulfill({ json: { jobs: [summary()], noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/jobs/1/scores') {
      const body = req.postDataJSON() as Record<Key, number | null>;
      puts.push(body);
      mine = { ...mine };
      for (const [k, v] of Object.entries(body) as [Key, number | null][]) if (v == null) delete mine[k]; else mine[k] = v;
      return route.fulfill({ json: {} });
    }
    if (path === '/api/jobs/1') {
      return route.fulfill({ json: {
        ...summary(), notes: '', timeline: [], noProfile: false, rounds: [], profileVersion: 1, scoredAt: '2026-11-01T10:00:00.000Z', pasted: false, parse, companyResearch: null,
        scoreDetail: { score: 5, rationale: 'Fits.', strengths: [], gaps: [], dealbreakersHit: [], breakdown: AI, bonusEquityFrom: 'post: annual bonus and RSUs' }, yourScores: mine,
      } });
    }
    return route.fulfill({ json: [] });
  });
  return puts;
}

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

for (const width of [1280, 360]) {
  test(`at ${width}px: set two scores, see them on the card, go back to the AI's scores and Undo`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const puts = await serve(page);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Trase' }).click();
    const list = page.getByRole('list', { name: 'Fit breakdown' });
    const row = (label: string) => list.getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) });

    // An invalid value: its line takes a row of its own, so the bar keeps its width and nothing runs past the screen.
    await row('Skills').getByRole('button', { name: 'Skills: AI 7.0. Set your own Skills score', exact: true }).click();
    await page.getByRole('textbox', { name: 'Your Skills score' }).fill('abc');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Enter a whole number from 0 to 10.')).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    expect((await row('Skills').getByTestId('bar').boundingBox())?.width ?? 0).toBeGreaterThan(40);
    await page.keyboard.press('Escape');

    for (const [label, ai, n] of [['Pay', '3.0', '2'], ['Culture', '6.0', '8']]) {
      await row(label).getByRole('button', { name: `${label}: AI ${ai}. Set your own ${label} score`, exact: true }).click();
      await page.getByRole('textbox', { name: `Your ${label} score` }).fill(n);
      await page.keyboard.press('Enter');
      await expect(row(label).getByRole('button', { name: `${label}: yours ${n}, AI ${ai}. Change your ${label} score`, exact: true })).toBeFocused(); // focus back on the row's value
      await expect(row(label)).toContainText('yours');
    }
    const overall = page.getByTestId('overall');
    await expect(overall).toContainText('5.2');
    await expect(overall).toContainText('Recomputed: AI overall 5.0 + your changes (pay −1, culture +2) averaged over 6 criteria = 5.0 + 0.2 = 5.2.');
    expect(await noOverflow(page)).toBe(true);
    await page.keyboard.press('Escape');
    const card = page.getByRole('article').filter({ hasText: 'Trase' });
    await expect(card).toContainText('2 of 6 rated by you');
    await expect(card).toContainText('5.2');

    // By keyboard: Back, then Undo, which sits in the panel (a modal) where focus and a screen reader can reach it.
    await card.click();
    await page.getByRole('button', { name: "Back to the AI's scores" }).focus();
    await page.keyboard.press('Enter');
    const status = page.getByRole('dialog').getByRole('status').filter({ hasText: "Back to the AI's scores." });
    await expect(status).toBeVisible();
    await expect(status.getByRole('button', { name: 'Undo' })).toBeFocused();
    await expect(overall).toContainText("The AI's overall. Set any criterion and the overall is recomputed.");
    await expect(row('Pay')).not.toContainText('yours');
    expect(await noOverflow(page)).toBe(true);
    await page.keyboard.press('Enter');
    await expect(status).toHaveCount(0);
    await expect(overall).toContainText('5.2');
    await expect(row('Pay')).toContainText('yours');
    expect(puts).toEqual([
      { pay: 2 }, { culture: 8 },
      { skills: null, level: null, location: null, pay: null, bonus_equity: null, culture: null, overall: null, source: 'back' },
      { pay: 2, culture: 8, source: 'undo' },
    ]);
  });
}

// The sixth criterion: AI value and what the AI read it from, then your rating moves the overall, the caption and the card's count.
for (const width of [1280, 360]) {
  test(`at ${width}px: Bonus & equity shows the AI's value and note, and rating it recomputes over 6`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const puts = await serve(page);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Trase' }).click();
    const row = page.getByRole('list', { name: 'Fit breakdown' }).getByRole('listitem').filter({ has: page.getByText('Bonus & equity', { exact: true }) });
    await expect(row).toContainText('AI read: post: annual bonus and RSUs');
    expect(await noOverflow(page)).toBe(true);
    await row.getByRole('button', { name: 'Bonus & equity: AI 7.0. Set your own Bonus & equity score', exact: true }).click();
    await page.getByRole('textbox', { name: 'Your Bonus & equity score' }).fill('10');
    await page.keyboard.press('Enter');
    await expect(row).toContainText('yours');
    await expect(page.getByTestId('overall')).toContainText('Recomputed: AI overall 5.0 + your changes (bonus_equity +3) averaged over 6 criteria = 5.0 + 0.5 = 5.5.');
    expect(puts).toEqual([{ bonus_equity: 10 }]);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('article').filter({ hasText: 'Trase' })).toContainText('1 of 6 rated by you');
  });
}

// The tick marks the AI's value on the bar: at 10 it must end with the bar, not 2 px past it. Measured in Chromium, both widths.
for (const width of [1280, 360]) {
  test(`at ${width}px: the AI tick at 10 sits inside the bar`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await serve(page);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Trase' }).click();
    const row = page.getByRole('list', { name: 'Fit breakdown' }).getByRole('listitem').filter({ has: page.getByText('Location', { exact: true }) });
    await row.getByRole('button', { name: 'Location: AI 10.0. Set your own Location score', exact: true }).click();
    await page.getByRole('textbox', { name: 'Your Location score' }).fill('2');
    await page.keyboard.press('Enter');
    await expect(row.getByTestId('aimark')).toBeVisible();
    // Both read in one frame: the sheet slides in, and two separate reads would measure it moving.
    const past = await row.evaluate((li) => {
      const tick = li.querySelector('[data-testid="aimark"]')!.getBoundingClientRect();
      const bar = li.querySelector('[data-testid="bar"]')!.parentElement!.getBoundingClientRect();
      return tick.right - bar.right;
    });
    expect(past).toBeLessThanOrEqual(0.01);
    expect(past).toBeGreaterThan(-1); // and still at the end, not short of it
  });
}
