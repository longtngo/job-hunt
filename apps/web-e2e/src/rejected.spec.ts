import { expect, test, type Page } from '@playwright/test';

// Rejected automatically in a real browser: the rail (column at 1280, chips at 360), its jump-and-focus, focus after OK, and the card editor
// at 360. The API is answered here (as in your-scores.spec.ts): the fake pipeline cannot make a rejection or a breakdown to rate.
const AI = { skills: 3, level: 6, location: 1, pay: 4, culture: 7 } as const; // overall 5.0 by the AI, 3.0 as rejected
const job = (id: number, o: object = {}) => ({
  id, url: `https://example.com/rej/${id}`, status: 'ingested', outcome: null, company: `Co${id}`, companySource: 'post', via: [], title: 'Engineer',
  workMode: 'Remote', location: 'Berlin', salary: null, salaryShort: null, techs: ['Go'], score: 8, stale: false, unscored: false, dealbreakerHit: false,
  statusChangedAt: '2026-11-01T10:00:00.000Z', roundCount: 0, why: 'Fits.', archived: false, isNew: false, byHand: false, ratedByYou: 0, scoreYours: false, researchSkipped: null, duplicateOf: null,
  followUpOn: null, followUpReason: null, movedBack: false, ...o,
});
const rejectedJob = (id: number) => job(id, { status: 'done', outcome: 'Abandoned', score: 3 });
const ids = [101, 102, 103];
const parse = { companyName: 'Co101', positionTitle: 'Engineer', location: 'Berlin', workMode: 'Remote', salary: null, technologies: ['Go'], description: 'Build things.', benefits: [], companyClaims: [], postedBy: [] };

async function serve(page: Page) {
  let rejected = ids.map((jobId) => ({ jobId, eventId: jobId * 10, score: 3, below: 5, refresh: false, at: '2026-11-02T10:00:00.000Z' }));
  const oks: unknown[] = [];
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/jobs' && req.method() === 'GET') {
      // Enough To decide jobs that the page scrolls well past the Rejected heading.
      const jobs = Array.from({ length: 24 }, (_, i) => job(i + 1, { score: 9 - i / 10 })).concat(ids.map(rejectedJob));
      return route.fulfill({ json: { jobs, noProfile: false, rejected, line: 5 } });
    }
    if (path === '/api/jobs/rejected/ok') {
      const body = req.postDataJSON() as { items: { jobId: number }[] };
      oks.push(body);
      rejected = rejected.filter((r) => !body.items.some((i) => i.jobId === r.jobId));
      return route.fulfill({ json: {} });
    }
    if (path === '/api/jobs/101') {
      return route.fulfill({ json: {
        ...rejectedJob(101), notes: '', timeline: [], noProfile: false, rounds: [], profileVersion: 1, scoredAt: '2026-11-01T10:00:00.000Z', pasted: false, parse, companyResearch: null,
        scoreDetail: { score: 3, rationale: 'Weak.', strengths: [], gaps: [], dealbreakersHit: [], breakdown: AI }, yourScores: {},
      } });
    }
    return route.fulfill({ json: [] });
  });
  return oks;
}

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
// Two frames: Chromium moves focus off a removed or disabled element at its next rendering update.
const frames = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
const card = (page: Page, id: number) => page.locator(`article[data-job-id="${id}"]`);

for (const width of [1280, 360]) {
  test.describe(`at ${width}px`, () => {
    test.beforeEach(({ page }) => page.setViewportSize({ width, height: 800 }));

    test('the rail is a column or chips, and Rejected automatically jumps to its heading and focuses it', async ({ page }) => {
      await serve(page);
      await page.goto('/');
      const items = page.getByRole('navigation', { name: 'Inbox sections' }).getByRole('button');
      await expect(items).toHaveCount(3);
      const [a, b] = await Promise.all([items.nth(0).boundingBox(), items.nth(1).boundingBox()]);
      if (width >= 1024) expect(b!.y).toBeGreaterThan(a!.y + a!.height - 1); // a column
      else { expect(b!.y).toBe(a!.y); expect(b!.x).toBeGreaterThan(a!.x); } // chips on one row
      expect(await noOverflow(page)).toBe(true);

      const heading = page.locator('#inbox-rejected');
      expect((await heading.boundingBox())!.y).toBeGreaterThan(800); // below the fold before the click
      await page.getByRole('button', { name: /^Rejected automatically/ }).click();
      await expect(heading).toBeFocused();
      await frames(page);
      const y = (await heading.boundingBox())!.y;
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThan(600); // scrolled into view (a short page cannot put it at the very top)
    });

    test('OK removes the card and focus lands on the next card\'s OK', async ({ page }) => {
      const oks = await serve(page);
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

test('at 360px the card editor fits, and location 9 with skills 6 offers Save and move to To decide', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await serve(page);
  await page.goto('/');
  await card(page, 101).getByRole('button', { name: 'Change scores' }).click();
  await expect(page.getByRole('button', { name: 'Save my scores' })).toBeVisible();
  for (const [label, ai, n] of [['Location', '1.0', '9'], ['Skills', '3.0', '6']]) {
    await page.getByRole('button', { name: `${label}: AI ${ai}. Set your own ${label} score`, exact: true }).click();
    await page.getByRole('textbox', { name: `Your ${label} score` }).fill(n);
    await page.keyboard.press('Enter');
    await frames(page);
    // Enter closes the box and focus returns to that row's value button, not <body>.
    await expect(card(page, 101).locator('li', { hasText: label }).locator('[data-value]')).toBeFocused();
  }
  const save = page.getByRole('button', { name: 'Save and move to To decide' });
  await expect(save).toBeVisible();
  await expect(save).not.toHaveAttribute('aria-disabled', 'true');
  await expect(card(page, 101).getByTestId('callout')).toContainText('5.2 clears your line of 5');
  expect(await noOverflow(page)).toBe(true);
  const box = (await save.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(360);
});
