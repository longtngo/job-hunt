import { expect, test, type APIRequestContext } from '@playwright/test';
import { openSettings, jobBox, settingsPage, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Learning from comments on the real e2e API (fake AI): five jobs are scored, passed with a FAKE-RULE comment, the learn run writes one rule
// ("Post title says rule-hit"), a new rule-hit/ post is rejected by it, and the Rejected card, the Learning row and the delete are driven.
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 60_000 };
const NO_PREFS = { minSalary: '', workMode: 'remote-or-hybrid', locations: [], titles: '', companySize: '', preferredTech: [], dealbreakers: [], note: '' };
const URLS = [1, 2, 3, 4, 5].map((i) => `https://example.com/rules/${i}`);
const HIT1 = 'https://example.com/rule-hit/1';
const HIT2 = 'https://example.com/rule-hit/2';
const RULE = 'Post title says rule-hit';
type Row = { id: number; url: string; score: number | null };
const mine = async (api: APIRequestContext, urls: string[]) =>
  ((await (await api.get('/api/jobs')).json()) as { jobs: Row[] }).jobs.filter((j) => urls.includes(j.url));

test('comments teach a rule that rejects a new job, the card links to it, two move-backs pause it, Delete needs two presses', async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const put = (data: object) => request.put('/api/profile', { headers: H, data });
  expect((await put({ preferences: { ...NO_PREFS, dealbreakers: ['unpaid'] }, autoDismiss: { enabled: true, below: 6, quiet: false }, learnRuleMin: 2 })).ok()).toBe(true);
  try {
    expect((await request.post('/api/jobs', { headers: H, data: { urls: URLS } })).ok()).toBe(true);
    await expect.poll(async () => (await mine(request, URLS)).filter((j) => j.score != null).length, WAIT).toBe(5);
    for (const j of await mine(request, URLS)) {
      const r = await request.patch(`/api/jobs/${j.id}/status`, { headers: H, data: { status: 'done', outcome: 'Abandoned', note: 'FAKE-RULE too much travel' } });
      expect(r.ok(), await r.text()).toBe(true);
    }

    await page.goto('/');
    await openSettings(page);
    await settingsPage(page, 'What it learned').click();
    const section = page.locator('#learning');
    await section.getByRole('button', { name: 'Learn now', exact: true }).click();
    const row = section.locator('li[id^="rule-"]').filter({ hasText: RULE });
    await expect(row).toBeVisible(WAIT);
    await expect(row).toContainText('Filters jobs');
    await expect(row).toContainText('From 5 comments');

    expect((await request.post('/api/jobs', { headers: H, data: { urls: [HIT1] } })).ok()).toBe(true);
    await page.goto('/?list=filtered');
    // A filtered row has one line of the rule, the whole of it (with how often you overruled it) on hover.
    const card = (n: number) => page.locator('article').filter({ hasText: `rule-hit/${n}` });
    await expect(card(1)).toContainText('Rule: ', WAIT);
    await expect(card(1).locator('[data-line]')).toHaveAttribute('title', /Backed by 5 comments\. Moved back 0 of 2\./);

    // The rule link: What it learned opens on the row, in view and focused.
    await card(1).click();
    await jobBox(page).getByRole('button', { name: 'See the rule' }).first().click(); // the line above the tabs and the score's own say the same
    const ruleRow = page.locator('li[id^="rule-"]').filter({ hasText: RULE });
    await expect(ruleRow).toBeFocused();
    await expect(ruleRow).toBeInViewport({ ratio: 1 });

    await page.getByRole('tab', { name: /^Inbox/ }).click();
    await card(1).getByRole('button', { name: /^Move to Inbox/ }).click();
    expect((await request.post('/api/jobs', { headers: H, data: { urls: [HIT2] } })).ok()).toBe(true);
    await expect(card(2)).toContainText('Rule: ', WAIT);
    // One read may drop the first row and bring this one: a press right then is taken for a double press (lib/too-soon).
    await expect(card(1)).toHaveCount(0);
    await page.waitForTimeout(850);
    await card(2).getByRole('button', { name: /^Move to Inbox/ }).click();

    await openSettings(page);
    await settingsPage(page, 'What it learned').click();
    await expect(ruleRow).toContainText('Paused: you moved back 2 jobs it filtered', WAIT);
    await expect(ruleRow.getByRole('switch')).toHaveAttribute('aria-disabled', 'true');

    // The ui-spec rule "actions never drop below the text", in a real browser, for the longest chip (paused).
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 800 });
      const text = await ruleRow.locator(':scope > div > div').first().boundingBox();
      const sw = await ruleRow.getByRole('switch').boundingBox();
      expect(sw!.y).toBeLessThan(text!.y + 24);
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // 44 px on a turned phone (Delete rule, Learn now, what it learns from) and on an upright one.
    for (const [width, height] of [[844, 390], [390, 844]]) {
      await page.setViewportSize({ width, height });
      for (const target of [ruleRow.getByRole('button', { name: 'Delete rule' }), section.getByRole('button', { name: 'Learn now', exact: true }), section.locator('summary', { hasText: 'What it learns from' }), ruleRow.getByRole('button', { name: /^From \d+ comments/ })]) {
        await expect.poll(async () => (await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // Delete: one press sends nothing, the second one PATCH.
    let patches = 0;
    page.on('request', (r) => { if (r.method() === 'PATCH' && new URL(r.url()).pathname.startsWith('/api/learning/prefs/')) patches++; });
    const del = ruleRow.getByRole('button', { name: 'Delete rule' });
    await del.click();
    expect(patches).toBe(0);
    await page.waitForTimeout(850); // a double tap is not an answer
    await del.click();
    await expect(ruleRow).toHaveCount(0);
    expect(patches).toBe(1);
  } finally {
    // Every request below must succeed: a leaked rule or an unarchived job would reach the specs that run after this one.
    const done = [await put({ preferences: NO_PREFS, autoDismiss: { enabled: false, below: 6, quiet: false }, learnRuleMin: 2 })];
    // The comment jobs count as lessons while Done is their newest move (learning.spec counts its own five): move them out, then archive every job here.
    for (const j of await mine(request, URLS)) done.push(await request.patch(`/api/jobs/${j.id}/status`, { headers: H, data: { status: 'ingested' } }));
    for (const j of await mine(request, [...URLS, HIT1, HIT2])) done.push(await request.patch(`/api/jobs/${j.id}`, { headers: H, data: { archived: true } }));
    // Any learned rule this spec's fake AI wrote ("Post title says rule-*"), whether or not the test got as far as deleting it.
    const { dealbreakers } = (await (await request.get('/api/learning')).json()) as { dealbreakers: { id: number; text: string }[] };
    for (const r of dealbreakers.filter((d) => d.text.startsWith('Post title says rule-'))) done.push(await request.patch(`/api/learning/prefs/${r.id}`, { headers: H, data: { state: 'deleted' } }));
    expect(done.map((r) => r.status()).filter((s) => s >= 400)).toEqual([]);
  }
});
