import { expect, test, type APIRequestContext, type Page, type Request } from '@playwright/test';
import { openSettings } from './support';

// The learning scorer on the real e2e API (fake AI): five jobs are scored by the fake pipeline, rated in the detail panel, and the
// Profile section is driven. It writes the profile (a dealbreaker, so jobs get scored) and puts it back at the end.
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 60_000 };
const NO_PREFS = { minSalary: '', workMode: 'remote-or-hybrid', locations: [], titles: '', companySize: '', preferredTech: [], dealbreakers: [], note: '' };
const URLS = [1, 2, 3, 4, 5].map((i) => `https://example.com/learning/${i}`);
type Row = { id: number; url: string; title: string; score: number | null };
const mine = async (api: APIRequestContext) =>
  ((await (await api.get('/api/jobs')).json()) as { jobs: Row[] }).jobs.filter((j) => URLS.includes(j.url));

// Learn now's mutation settles only after its refetches (the active queries: on Settings, jobs and learning) are answered, and the hand-off to the status
// line waits for that. Watch from before the click; `settled()` is true once the POST is answered and every request since, at least
// one of them the learning refetch, is answered. Until then the routed running body must stay in place.
// ponytail: settles when nothing is in flight, so a refetch sent only after a quiet moment is missed; upgrade: match each expected refetch by url.
const watchLearn = (page: Page) => {
  let answered = false, refetched = false;
  const open = new Set<Request>();
  const onReq = (r: Request) => { open.add(r); if (answered && /\/api\/learning(\?|$)/.test(r.url())) refetched = true; };
  const onEnd = (r: Request) => { open.delete(r); };
  const onRes = (r: { request(): Request }) => { if (r.request().method() === 'POST' && /\/api\/learning\/run$/.test(r.request().url())) answered = true; };
  page.on('request', onReq); page.on('requestfinished', onEnd); page.on('requestfailed', onEnd); page.on('response', onRes);
  return {
    settled: () => answered && refetched && open.size === 0,
    off: () => { page.off('request', onReq); page.off('requestfinished', onEnd); page.off('requestfailed', onEnd); page.off('response', onRes); },
  };
};

test('rate five jobs, see what it learned, edit the preferences, switch it off, and opt a job out', async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  expect((await request.put('/api/profile', { headers: H, data: { preferences: { ...NO_PREFS, dealbreakers: ['unpaid'] } } })).ok()).toBe(true);
  try {
    expect((await request.post('/api/jobs', { headers: H, data: { urls: URLS } })).ok()).toBe(true);
    await expect.poll(async () => (await mine(request)).filter((j) => j.score != null).length, WAIT).toBe(5);
    const jobs = await mine(request);
    expect(new Set(jobs.map((j) => j.title)).size).toBe(5);

    await page.goto('/');
    for (const j of jobs) {
      await page.getByRole('article').filter({ hasText: j.title }).click();
      // Edit unlocks the bars; the check saves, and the panel locks again.
      await page.getByRole('button', { name: 'Edit scores' }).click();
      await page.getByRole('slider', { name: 'Skills: AI 8.0. Set your own Skills score', exact: true }).fill('3');
      await page.getByRole('button', { name: 'Save scores' }).click();
      await expect(page.getByRole('button', { name: 'Edit scores' })).toBeVisible();
      await page.keyboard.press('Escape');
    }

    await openSettings(page);
    const section = page.locator('#learning');
    await expect(section.getByText('Jobs rated or commented on')).toBeVisible(WAIT);
    await expect(section.getByText('Jobs rated or commented on').locator('xpath=following-sibling::div[1]')).toHaveText('5');
    await expect(section.getByText(/^Learned from 5 ratings, /)).toBeVisible();

    // Learn now hands focus to the status line when GET /learning answers at once (the local case; jsdom cannot see this timing).
    // The fake learn finishes at once, so while the run is to read as running the GET is answered from a snapshot, with no network hop.
    // One fixed body, as the real GET gives for one running run: a new `at` per poll would be new data, and its render would mask the bug.
    const running = { ...(await (await request.get('/api/learning')).json()), run: { state: 'running', at: new Date().toISOString() } };
    await page.route('**/api/learning', (route) => route.fulfill({ json: running }));
    const learnNow = section.getByRole('button', { name: 'Learn now', exact: true });
    await learnNow.focus();
    await learnNow.click();
    const focused = () => page.evaluate(() => (document.activeElement?.getAttribute('role') === 'status' ? document.activeElement.textContent : document.activeElement?.tagName));
    await expect(section.getByRole('status').filter({ hasText: 'Learning from your ratings…' })).toBeVisible();
    await expect.poll(focused).toBe('Learning from your ratings…');
    await page.unroute('**/api/learning'); // the real GET now: the run is done
    await expect.poll(focused, WAIT).toBe('Learned from your ratings just now.');

    // The learning data changes while the POST is out (a focus refetch here; adding a preference does the same): that render must not
    // use up the hand-off while focus is still on the button, or the next render, which removes it, drops focus to the page.
    const real = await (await request.get('/api/learning')).json();
    const changed = { ...real, prefs: [...real.prefs, { id: 9999, text: 'Seen while the learn call is out', criterion: null, origin: 'user', support: null }] };
    let body: unknown = changed;
    await page.route('**/api/learning', (route) => route.fulfill({ json: body }));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route('**/api/learning/run', async (route) => { await held; await route.continue(); });
    const watch2 = watchLearn(page);
    await learnNow.focus();
    await learnNow.click();
    await page.evaluate(() => window.dispatchEvent(new Event('focus'))); // refetch on focus, POST still held
    await expect(section.getByText('Seen while the learn call is out')).toBeVisible();
    expect(await focused()).toBe('BUTTON');
    body = { ...running, run: { state: 'running', at: new Date(Date.now() + 60_000).toISOString() } };
    release();
    await expect.poll(focused).toBe('Learning from your ratings…');
    await expect.poll(watch2.settled, WAIT).toBe(true);
    watch2.off();
    await page.unroute('**/api/learning/run');
    await page.unroute('**/api/learning');
    await expect.poll(focused, WAIT).toBe('Learned from your ratings just now.');

    // A refetch that lists the run as running while the POST's answer is still on its way hands focus over then, not once it lands.
    body = { ...running, run: { state: 'running', at: new Date(Date.now() + 120_000).toISOString() } };
    await page.route('**/api/learning', (route) => route.fulfill({ json: body }));
    let answer!: () => void;
    const late = new Promise<void>((r) => (answer = r));
    await page.route('**/api/learning/run', async (route) => { const res = await route.fetch(); await late; await route.fulfill({ response: res }); });
    const watch3 = watchLearn(page);
    await learnNow.focus();
    await learnNow.click();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(focused).toBe('Learning from your ratings…');
    answer();
    await expect.poll(watch3.settled, WAIT).toBe(true);
    watch3.off();
    await page.unroute('**/api/learning/run');
    await page.unroute('**/api/learning');
    await expect.poll(focused, WAIT).toBe('Learned from your ratings just now.');
    const own = section.getByRole('row').filter({ hasText: 'Your own score' });
    await expect(own.getByRole('cell').nth(2)).toHaveText('5');

    // Add, edit, delete, add again.
    const list = section.getByRole('list', { name: 'What it learned' });
    await section.getByRole('button', { name: 'Add a preference' }).click();
    await section.getByRole('textbox', { name: 'Add a preference' }).fill('Small teams are fine');
    await section.getByRole('button', { name: 'Add', exact: true }).click();
    const row = list.getByRole('listitem').filter({ hasText: 'Small teams are fine' });
    await expect(row).toContainText('written by you');
    await row.getByRole('button', { name: 'Edit' }).click();
    await section.getByRole('textbox', { name: 'Edit preference' }).fill('Small teams are fine if the pay is right');
    await section.getByRole('button', { name: 'Save', exact: true }).click();
    const edited = list.getByRole('listitem').filter({ hasText: 'Small teams are fine if the pay is right' });
    await expect(edited).toHaveCount(1);
    // Delete takes two presses (the second confirms); the row is gone, with no Undo.
    await edited.getByRole('button', { name: 'Delete preference' }).click();
    await edited.getByRole('button', { name: 'Delete preference' }).click();
    await expect(edited).toHaveCount(0);
    // The re-score below needs a preference to adjust from.
    await section.getByRole('button', { name: 'Add a preference' }).click();
    await section.getByRole('textbox', { name: 'Add a preference' }).fill('Small teams are fine if the pay is right');
    await section.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(edited).toHaveCount(1);

    // The switch saves to the profile and comes back.
    const sw = section.getByRole('switch', { name: 'Use these when scoring' });
    await expect(sw).toHaveAttribute('aria-checked', 'true');
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'false');
    await expect(section.getByText('Off: jobs are scored on your profile alone.')).toBeVisible();
    await page.reload();
    await openSettings(page);
    await expect(page.locator('#learning').getByRole('switch', { name: 'Use these when scoring' })).toHaveAttribute('aria-checked', 'false', WAIT);
    await page.locator('#learning').getByRole('switch', { name: 'Use these when scoring' }).click();
    await expect(page.locator('#learning').getByRole('switch', { name: 'Use these when scoring' })).toHaveAttribute('aria-checked', 'true');

    // Re-score a rated job with the preference sent: the fake score adjusts pay from it, and the line offers the opt-out.
    expect((await request.post(`/api/jobs/${jobs[0].id}/run`, { headers: H, data: { kind: 'score' } })).ok()).toBe(true);
    await page.getByRole('tab', { name: /^Inbox/ }).click();
    await page.getByRole('article').filter({ hasText: jobs[0].title }).click();
    const line = page.getByTestId('learned-line');
    await line.getByRole('button', { name: /by what it learned from you$/ }).click(WAIT);
    await page.getByRole('button', { name: "Don't adjust this job" }).click();
    await expect(line).toContainText('Not adjusted for this job, at your request.', WAIT);
    await line.getByRole('button', { name: 'Adjust it again' }).click();
    await expect(line).toContainText('by what it learned from you', WAIT);
  } finally {
    // The profile is shared with the other files: empty again, the switch back on, and these jobs out of the Inbox.
    await request.put('/api/profile', { headers: H, data: { preferences: NO_PREFS, useLearned: true } });
    for (const j of await mine(request)) await request.patch(`/api/jobs/${j.id}`, { headers: H, data: { archived: true } });
  }
});

// Focus when new data takes away what had it. GET /learning is a test double, so no ratings or real runs are needed; focus is read
// two frames after the change, once React has rendered and its effects have run.
test.describe('focus never falls to the page when the learning data changes under it', () => {
  const L = { lessons: 25, comments: 0, ruleMin: 2, dealbreakers: [], rated: 25, ratedNames: [], agreement: { counted: 0, last: { within: 0, of: 0 }, all: { within: 0, of: 0 }, trend: [null, null, null, null, null, null, null], dropped: null },
    differ: [], prefs: [{ id: 1, text: 'Base pay matters.', criterion: 'pay', origin: 'learned', support: 3 }], use: true,
    signals: { rated: 25, movedBack: 0, applied: 0, pass: 0, ok: 0, weight: 25 }, run: { state: 'done', at: '2026-11-26T10:00:00.000Z' } };
  const running = (at: string) => ({ ...L, run: { state: 'running', at } });
  const FAIL = { status: 500, json: { message: 'boom' } };
  let answer: () => { status?: number; json: unknown };
  let failedGets: number;
  test.beforeEach(async ({ page }) => {
    answer = () => ({ json: L });
    failedGets = 0;
    await page.route('**/api/learning', (r) => { const a = answer(); if (a.status) failedGets++; return r.fulfill(a); });
    await page.route('**/api/learning/run', (r) => r.fulfill({ status: 202, json: {} }));
  });
  const focused = (page: Page) => page.evaluate(() => new Promise<string>((res) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const a = document.activeElement;
    res(!a || a === document.body ? 'BODY' : a.tagName === 'H2' ? `heading ${a.textContent}` : a.tagName === 'UL' ? `list ${a.getAttribute('aria-labelledby')}` : `${a.getAttribute('role') ?? a.tagName} ${a.textContent}`);
  }))));
  const open = async (page: Page) => { await page.goto('/'); await openSettings(page); return page.locator('#learning'); };

  test('Try again after a failed load, when the reload works: the section heading', async ({ page }) => {
    answer = () => FAIL; // twice: the query retries once
    const section = await open(page);
    const again = section.getByRole('button', { name: 'Try again' });
    await again.waitFor({ timeout: 15_000 });
    answer = () => ({ json: L });
    await again.focus();
    await again.click();
    await section.getByText('What it learns from').waitFor();
    expect(await focused(page)).toBe('heading How the scorer learns from you');
  });

  test('Try again whose reload fails again: the button stays, focused', async ({ page }) => {
    answer = () => FAIL;
    const section = await open(page);
    const again = section.getByRole('button', { name: 'Try again' });
    await again.waitFor({ timeout: 15_000 });
    const before = failedGets;
    await again.focus();
    await again.click();
    await expect.poll(() => failedGets).toBe(before + 2); // the reload and its one retry
    await expect(again).not.toHaveAttribute('aria-disabled', 'true');
    expect(await focused(page)).toBe('BUTTON Try again');
  });

  test('the heading it falls back to is focused without scrolling the page', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 400 });
    answer = () => FAIL;
    const section = await open(page);
    const again = section.getByRole('button', { name: 'Try again' });
    await again.waitFor({ timeout: 15_000 });
    // The page scrolls inside its own scroller, at its top here, so the section (heading included) is below the fold.
    const scroller = () => page.evaluate(() => { let e = document.querySelector('#learning')?.parentElement; while (e && !(e.scrollHeight > e.clientHeight && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; return e ? [e.scrollTop, e.getBoundingClientRect().bottom] : null; });
    const [y, bottom] = (await scroller())!;
    expect(await section.locator('h2').evaluate((h) => h.getBoundingClientRect().top)).toBeGreaterThan(bottom);
    answer = () => ({ json: L });
    await again.evaluate((b) => b.focus({ preventScroll: true }));
    await page.keyboard.press('Enter');
    await section.getByText('What it learns from').waitFor();
    expect(await focused(page)).toBe('heading How the scorer learns from you');
    expect((await scroller())![0]).toBe(y);
  });

  // The running line empties when the run ends: done hands focus to what was learned, failed to Try again.
  for (const [end, button, want] of [[{ state: 'done', at: '2026-11-27T10:01:00.000Z' }, 'Learn now', 'list learned-title'], [{ state: 'failed', at: '2026-11-27T10:01:00.000Z', error: 'boom' }, 'Try again', 'BUTTON Try again']] as const)
    test(`a run ending ${end.state} while focus sits on the running line: ${want}`, async ({ page }) => {
      answer = () => ({ json: running('2026-11-27T10:00:00.000Z') });
      const section = await open(page);
      const line = section.getByRole('status').filter({ hasText: 'Learning from your ratings…' });
      await line.focus();
      answer = () => ({ json: { ...L, run: end } }); // the next poll, 2 s on
      await section.getByRole('button', { name: button }).waitFor({ timeout: 10_000 });
      expect(await focused(page)).toBe(want);
    });

  test('Learn now, two failed refetches, then one that reads running: the running line', async ({ page }) => {
    const section = await open(page);
    const learn = section.getByRole('button', { name: 'Learn now' });
    await learn.waitFor();
    answer = () => FAIL;
    await learn.focus();
    await learn.click();
    await expect.poll(() => failedGets).toBe(2); // the refetch after the call and its one retry
    expect(await focused(page)).toBe('BUTTON Learn now'); // the call settled; the failed refetches leave the button
    answer = () => ({ json: running('2026-11-27T11:00:00.000Z') });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await section.getByRole('status').filter({ hasText: 'Learning from your ratings…' }).waitFor();
    expect(await focused(page)).toBe('status Learning from your ratings…');
  });
});
