import { expect, test, type Page } from '@playwright/test';
import { noOverflow } from './support';

// A job added by hand lands focused and in view: only a real browser shows Radix's close auto-focus and the layout.
// The API is answered here (see mark-viewed.spec.ts), so the new job can be listed only after the POST.
const job = (id: number, o: object = {}) => ({
  id, url: `https://example.com/manual/${id}`, status: 'ingested', outcome: null, company: `Co${id}`, companySource: 'post', via: [], title: 'Engineer',
  workMode: 'Remote', location: 'Berlin', salary: null, salaryShort: null, techs: ['Go'], score: 9 - id / 10, stale: false, unscored: false, dealbreakerHit: false,
  statusChangedAt: '2026-11-01T10:00:00.000Z', roundCount: 0, why: 'Fits.', archived: false, isNew: false, byHand: false, ratedByYou: 0, scoreYours: false, researchSkipped: null, duplicateOf: null,
  followUpOn: null, followUpReason: null, ...o,
});
// Hostile text: markup, $, | and [ must print literally.
const COMPANY = '<b>Acme</b> $x | [y]';
const added = job(99, { url: '', company: COMPANY, title: 'T'.repeat(60), salary: 'USD $127,800.00 - USD $339,000.00 /Yr', salaryShort: '$128K/yr - $339K/yr', byHand: true, score: null, isNew: true });

async function serve(page: Page) {
  let saved = false;
  const posts: string[] = [];
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } }); // the shell polls it
    // The Applying tab's summary: nothing applying (the top bar reads its queue).
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (req.method() === 'POST') posts.push(path);
    if (path === '/api/jobs' && req.method() === 'GET') return route.fulfill({ json: { jobs: [job(1), job(2), ...(saved ? [added] : [])], noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/jobs/manual') { saved = true; return route.fulfill({ status: 201, json: { created: { id: 99 } } }); }
    return route.fulfill({ json: [] });
  });
  return posts;
}

for (const width of [1280, 360]) {
  for (const from of ['Inbox', 'Board']) {
    test(`saved at ${width}px from the ${from} tab: the new job is focused, in view and marked`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      const posts = await serve(page);
      await page.goto('/');
      if (from === 'Board') await page.getByRole(width < 840 ? 'button' : 'tab', { name: /^Board/ }).click();
      await page.getByRole('button', { name: 'Add jobs' }).first().click();
      await page.getByRole('tab', { name: 'Enter by hand' }).click();
      await page.getByLabel('Company').fill(COMPANY);
      await page.getByLabel('Job title').fill('T'.repeat(60));
      await page.getByLabel('Salary').fill(added.salary);
      await page.getByRole('button', { name: 'Save job' }).click();

      const row = page.locator('article[data-job-id="99"]');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(row).toBeFocused();
      await expect(row).toBeInViewport();
      await expect(row).toContainText('New');
      await expect(row).toContainText('Added by hand');
      await expect(row).toContainText('Score it');
      await expect(row).toContainText(COMPANY);
      expect(await noOverflow(page)).toBe(true);
      expect(posts).toEqual(['/api/jobs/manual']); // no /api/jobs/viewed: focus alone keeps it new
      await expect(page.getByRole('dialog')).toHaveCount(0); // the detail sheet is a dialog too
    });
  }
}

// Score it in the detail goes away once the chain starts: focus must not fall to the page with it.
for (const width of [1280, 360]) {
  test(`at ${width}px: Score it with AI keeps focus in the panel when it goes away`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    let asked = false;
    const hand = job(99, { url: '', company: 'Acme', byHand: true, score: null, isNew: false, ratedByYou: 0, scoreYours: false });
    await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      // The Applying tab's summary: nothing applying (the top bar reads its queue).
      if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
      const now = { ...hand, ...(asked && { progress: { step: 2, label: 'Quick check' } }) };
      if (path === '/api/jobs' && req.method() === 'GET') return route.fulfill({ json: { jobs: [now], noProfile: false, rejected: [], line: 5 } });
      if (path === '/api/jobs/99/run') { asked = true; return route.fulfill({ status: 202, body: '' }); }
      if (path === '/api/jobs/99') {
        return route.fulfill({ json: {
          ...now, notes: '', timeline: [], noProfile: false, rounds: [], profileVersion: null, scoredAt: null, pasted: false, companyResearch: null, learning: null,
          parse: { companyName: 'Acme', positionTitle: 'Engineer', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [] },
          scoreDetail: null, yourScores: {},
        } });
      }
      return route.fulfill({ json: [] });
    });
    await page.goto('/');
    await page.locator('article[data-job-id="99"]').click();
    const btn = page.getByRole('dialog').getByRole('button', { name: 'Score it with AI' });
    await btn.focus();
    await page.keyboard.press('Enter');
    await expect(btn).toHaveCount(0);
    const focused = await page.evaluate(() => new Promise<string>((r) => requestAnimationFrame(() => requestAnimationFrame(() => {
      const a = document.activeElement;
      r(a === document.body ? 'body' : a?.getAttribute('role') === 'dialog' ? 'dialog' : a?.getAttribute('data-testid') ?? a?.tagName ?? 'none');
    }))));
    expect(focused).toBe('why');
  });
}
