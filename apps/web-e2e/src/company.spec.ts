import { expect, test, type Page } from '@playwright/test';
import { barReady, detail, frames, job, jobBox, openSettings, patientMenus, settingsPage, stay } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// A company's page in a real browser: history, scroll, focus and layout, which jsdom does not have. The API is answered here.
const LONG = 'The Very Long International Consolidated Semiconductor & Computing Holdings Company of North America';
const DUE = { status: 'applied', followUpOn: '2026-01-02', appliedOn: '2026-01-01T10:00:00.000Z' };
let name = 'NVIDIA';
let key = 'nvidia';
let asked: string[] = []; // the keys the research was asked for
const nv = (id: number, o: object = {}) => job(id, name, { companyKey: key, title: `Senior Staff Software Engineer, Platform and Infrastructure ${id}`, salaryShort: '187,500 USD - 364,000 USD a year plus equity', location: 'Santa Clara, California, United States', ...o });
const other = Array.from({ length: 24 }, (_, i) => job(i + 1, `Co${String(i + 1).padStart(2, '0')}`, { companyKey: `co${i + 1}`, score: 9 - i / 10 }));
const make = () => [...other, nv(101, { ...DUE, score: 8 }), nv(102, { score: 7.5, status: 'applied', followUpOn: '2099-12-01', location: 'Oslo' }), nv(103, { score: 6.2 }), nv(104, { score: 5 }), nv(105, { score: 4, status: 'snoozed', snoozeUntil: '2099-01-02T10:00:00.000Z' }),
  ...[106, 107, 108, 109, 110].map((id) => nv(id, { status: 'done', ended: id % 2 ? 'passed' : 'rejected' })), ...[111, 112, 113, 114].map((id) => nv(id, { status: 'done', appMoved: true }))];
const facts = [{ key: 'size', value: '~36,000 employees', sources: ['https://example.com/a'], vsPost: 'not_in_post' }, { key: 'benefits', value: 'Stock plan with a 15% discount', sources: [], vsPost: 'not_in_post' }];
const S = 'A sentence about the company that runs to a second line on most screens, so its clamp and its wrapping are seen as they are.';
const research = { name: 'NVIDIA', researchedAt: '2026-12-18T10:00:00', keptUntil: '2099-01-17T10:00:00.000Z', stale: false, forJob: null, own: false, old: false, facts, summaries: { overview: S, about: S, culture: S, career: S, worklife: S, leadership: S, outlook: S, other: S } };

async function serve(page: Page, jobs = make(), status = 200) {
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith('/api/companies/')) asked.push(decodeURIComponent(path.slice('/api/companies/'.length)));
    if (path.startsWith('/api/companies/')) return route.fulfill({ status, json: status === 200 ? { research, researchJobId: 101, refreshing: false } : { message: 'x' } });
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/skills') return route.fulfill({ json: { skills: [], settings: { window: 5, share: 80, mode: 'on', autoResume: true, autoLinkedin: true }, list: { state: 'none', error: null, current: false, madeAt: null, changed: [], sources: { resume: false, linkedin: false } }, matches: { none: 0, queued: 0, running: 0, done: 0, failed: 0 }, lastError: null, paused: false } });
    if (path === '/api/integrations') return route.fulfill({ json: { linkedin: { added: true, login: { state: 'in', at: null }, profile: null, task: null, view: 'none' } } });
    if (path === '/api/activity') return route.fulfill({ json: { events: [] } });
    if (path === '/api/profile') return route.fulfill({ json: { apply: { basicsConfirmed: true }, preferences: {} } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path.startsWith('/api/apply/runs/')) return route.fulfill({ status: 404, json: { message: 'x' } });
    if (path === '/api/jobs') return route.fulfill({ json: { jobs, noProfile: false, rejected: [], line: 5 } });
    if (path.endsWith('/runs')) return route.fulfill({ json: [] });
    if (path.endsWith('/chat')) return route.fulfill({ json: { messages: [], busy: false } });
    const m = path.match(/^\/api\/jobs\/(\d+)(\/status)?$/);
    const j = m && jobs.find((x) => x.id === Number(m[1]));
    if (j && route.request().method() === 'PATCH') { Object.assign(j, route.request().postDataJSON(), { ended: 'passed' }); return route.fulfill({ json: { eventId: 5 } }); }
    return j ? route.fulfill({ json: detail(j) }) : route.fulfill({ json: {} });
  });
}
const list = (page: Page) => page.locator('[data-company-list]');
const row = (page: Page, id: number) => list(page).locator(`article[data-job-id="${id}"] button`);
const view = (page: Page, id: number) => page.locator(`[data-job-view="${id}"]`);
// The list under a phone's job or research page: drawn, and out of reach.
const covered = (page: Page) => page.locator('[inert] [data-company-list]');
const nameLink = (page: Page) => page.locator('[data-company-name]');
const top = (page: Page, sel: string) => page.locator(sel).evaluate((e) => e.scrollTop);
const INBOX = '[role="tabpanel"][id$="content-inbox"]', CO = '[data-company-scroll]';
const len = (page: Page) => page.evaluate(() => history.length);
const wide = (page: Page, width = 1440) => page.setViewportSize({ width, height: 900 });
test.beforeEach(() => { name = 'NVIDIA'; key = 'nvidia'; asked = []; });

test('I3: in, through its jobs, research and chat, and out by one press; Forward returns; a reload on the way changes nothing', async ({ page }) => {
  await wide(page);
  await serve(page);
  await page.goto('/?tab=board');
  await page.goto('/?list=follow');
  await page.locator(`${INBOX} article[data-job-id="101"]`).click();
  await expect(page).toHaveURL('/?list=follow&job=101');
  await nameLink(page).click();
  await expect(page).toHaveURL('/?list=follow&company=nvidia&job=101');
  await expect(list(page).getByRole('heading', { name: 'NVIDIA' })).toBeFocused();
  for (const id of [102, 103, 104]) { await row(page, id).click(); await expect(view(page, id)).toBeVisible(); }
  await expect(view(page, 104).getByRole('heading', { level: 2 })).toBeFocused();
  await list(page).getByRole('button', { name: /^About/ }).click();
  await expect(page.getByRole('heading', { name: 'About NVIDIA' })).toBeFocused();
  await expect(page).toHaveURL('/?list=follow&company=nvidia&about=1');
  await row(page, 103).click();
  await view(page, 103).getByRole('button', { name: /^Ask about/ }).first().click();
  await expect(page).toHaveURL('/?list=follow&company=nvidia&job=103&chat=103');
  await page.reload();
  await expect(view(page, 103)).toBeVisible();
  const n = await len(page);
  await list(page).getByTitle('Back to Follow up').click();
  await expect(page).toHaveURL('/?list=follow&job=101');
  await expect(list(page)).toHaveCount(0);
  await expect(nameLink(page)).toBeFocused();
  expect(await len(page)).toBe(n);
  await page.goForward();
  await expect(page).toHaveURL('/?list=follow&company=nvidia&job=104');
  await expect(view(page, 104)).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL('/?list=follow&company=nvidia&about=1');
  await expect(page.getByRole('heading', { name: 'About NVIDIA' })).toBeVisible();
  await page.goBack(); await page.goBack();
  await expect(page).toHaveURL('/?list=follow&job=101');
  await page.goBack();
  await expect(page).toHaveURL('/?list=follow');
});

test('a double press of the way out leaves once', async ({ page }) => {
  await wide(page);
  await serve(page);
  await page.goto('/?tab=board');
  await page.goto('/?list=follow&job=101');
  await nameLink(page).click();
  await row(page, 102).click();
  await expect(view(page, 102)).toBeVisible();
  const b = (await list(page).getByTitle('Back to Follow up').boundingBox())!;
  await page.mouse.dblclick(b.x + 20, b.y + 10);
  await page.waitForTimeout(500);
  await expect(page).toHaveURL('/?list=follow&job=101');
  await page.goForward();
  await expect(list(page)).toBeVisible();
  await list(page).getByTitle('Back to Follow up').evaluate((e: HTMLElement) => { e.click(); e.click(); });
  await page.waitForTimeout(500);
  await expect(page).toHaveURL('/?list=follow&job=101');
});

test('a run closed for Apply for me going off, then a company: the way out goes back to where it was opened from, loading no page', async ({ page }) => {
  await wide(page);
  await serve(page);
  let enabled = true;
  const run = { id: 900, jobId: 1, company: 'Co01', title: 'Engineer', score: 7, state: 'submitted', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: '2026-11-28T10:47:00.000Z', endedAt: '2026-11-28T10:47:00.000Z', jobBack: false };
  await page.route((u) => u.pathname.startsWith('/api/apply'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/apply/enabled') { enabled = false; return route.fulfill({ json: { removed: 0, liveEnd: null } }); }
    if (path === '/api/apply/live') return route.fulfill({ status: 204 });
    if (path === '/api/apply/runs/900') return route.fulfill({ json: { ...run, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1, appliedBefore: null, savedResume: null } });
    return route.fulfill({ json: { enabled, now: null, queue: [], finished: [run], paused: false, needsYou: 0 } });
  });
  await page.goto('/?tab=applying&run=900');
  await expect(page.getByRole('complementary', { name: 'Apply for me' })).toBeVisible();
  let loads = 0;
  page.on('load', () => loads++);
  await openSettings(page);
  await settingsPage(page, 'Labs').click();
  await page.getByRole('switch', { name: /Apply for me/ }).click();
  await expect(page.getByRole('tab', { name: /^Applying/ })).toHaveCount(0);
  // Straight from Settings, by its search: nothing is navigated in between.
  await page.getByRole('searchbox').fill('nvidia');
  const n = await len(page);
  await page.locator('[data-company-hit]').click();
  await expect(page).toHaveURL('/?company=nvidia');
  expect(await len(page)).toBe(n + 1);
  await list(page).getByTitle('Back to Search').click();
  await expect(list(page)).toHaveCount(0);
  await expect(page).toHaveURL('/?tab=settings&section=labs');
  await page.waitForTimeout(500); // a reload would have begun
  expect(loads).toBe(0);
});

// More entries than the browser keeps (50): the first of them, the company's way out, may be gone.
async function manyEntries(page: Page) {
  await wide(page);
  await serve(page);
  await page.goto('/?list=follow&job=101');
  await nameLink(page).click();
  for (let i = 0; i < 28; i++) {
    await row(page, 102 + (i % 2)).click();
    await expect(page).toHaveURL(/job=/);
    await list(page).getByRole('button', { name: /^About/ }).click();
    await expect(page).toHaveURL(/about=1/);
  }
}

test('the way out still works after more entries than the browser keeps', async ({ page }) => {
  await manyEntries(page);
  await list(page).getByTitle('Back to Follow up').click();
  await expect(list(page)).toHaveCount(0);
  await expect(page).toHaveURL('/?list=follow'); // dropped where it stood, on the research, which held no job
});

test('so it does after going back a few of them', async ({ page }) => {
  await manyEntries(page);
  for (let i = 0; i < 4; i++) { const at = await page.evaluate(() => history.state.n); await page.goBack(); await expect.poll(() => page.evaluate(() => history.state.n)).toBe(at - 1); }
  await list(page).getByTitle('Back to Follow up').click();
  await expect(list(page)).toHaveCount(0);
  await expect(page).toHaveURL('/?list=follow');
});

test('I4: a pasted link goes to the list it names and adds nothing', async ({ page }) => {
  await wide(page);
  await serve(page);
  await page.goto('/?list=follow&company=nvidia&job=104');
  await expect(view(page, 104)).toBeVisible();
  const n = await len(page);
  await list(page).getByTitle('Back to Follow up').click();
  await expect(page).toHaveURL('/?list=follow&job=104');
  expect(await len(page)).toBe(n);
});

test('I13: the list keeps its place under a job and the research, and so does the one it covers', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 600 });
  await stay(page);
  await serve(page);
  await page.goto('/');
  await page.locator(`${INBOX} article[data-job-id="103"]`).click();
  await expect(view(page, 103)).toBeVisible();
  const under = await top(page, INBOX);
  expect(under).toBeGreaterThan(0);
  await nameLink(page).click();
  await expect(list(page)).toBeVisible();
  await page.locator(CO).evaluate((e) => { e.scrollTop = 260; });
  const at = await top(page, CO);
  expect(at).toBeGreaterThan(200);
  await row(page, 104).click();
  await expect(view(page, 104)).toBeVisible();
  await frames(page);
  expect(await top(page, CO)).toBe(at);
  await page.getByRole('searchbox').fill('co0');
  await expect(list(page)).toBeHidden();
  await page.getByRole('searchbox').fill('');
  await expect(list(page)).toBeVisible();
  expect(await top(page, CO)).toBe(at);
  await list(page).getByTitle('Back to To decide').click();
  await expect(view(page, 103)).toBeVisible();
  expect(await top(page, INBOX)).toBe(under);
});

test('opened from the Board and from Activity it is the list', async ({ page }) => {
  await wide(page);
  await serve(page);
  for (const [q, words] of [['/?tab=board&job=102', 'Board'], ['/?tab=activity&job=102', 'Activity']]) {
    await page.goto(q);
    await nameLink(page).click();
    await expect(list(page)).toBeVisible();
    expect(Math.round((await list(page).boundingBox())!.width)).toBeGreaterThanOrEqual(398);
    await expect(jobBox(page).getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);
    await expect(jobBox(page).getByText('2 of 14')).toBeVisible();
    await list(page).getByTitle(`Back to ${words}`).click();
    await expect(page).toHaveURL(q);
    await expect(jobBox(page).getByRole('button', { name: 'Close', exact: true })).toBeVisible();
  }
});

test('turned to a phone and back: a job, the research, the list', async ({ page }) => {
  await wide(page);
  await serve(page);
  await page.goto('/');
  await expect(view(page, 1)).toBeVisible();
  await page.locator(`${INBOX} article[data-job-id="103"]`).click();
  await nameLink(page).click();
  await row(page, 104).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(view(page, 104).getByText('4 of 14')).toBeVisible();
  await view(page, 104).getByRole('button', { name: 'NVIDIA' }).first().click();
  await expect(page).toHaveURL('/?company=nvidia');
  await expect(row(page, 104)).toBeInViewport();
  await wide(page);
  await expect(page.getByRole('heading', { name: 'About NVIDIA' })).toBeVisible();
  await row(page, 104).click();
  await list(page).getByRole('button', { name: /^About/ }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const about = page.getByRole('region', { name: 'About NVIDIA' });
  await expect(about).toBeVisible();
  await about.getByRole('button', { name: 'NVIDIA' }).click();
  await expect(page).toHaveURL('/?company=nvidia');
  await list(page).getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page).toHaveURL('/?job=103');
});

test('unsaved words in Settings are asked about before a link or Back takes them into a company', async ({ page }) => {
  await wide(page);
  await serve(page);
  await page.goto('/?company=nvidia&job=103');
  await expect(view(page, 103)).toBeVisible();
  await page.getByRole('button', { name: /^Profile menu/ }).click();
  await page.getByRole('menuitem', { name: 'Profile & settings' }).click();
  await expect(page).toHaveURL(/tab=settings/);
  expect(page.url()).not.toContain('company');
  await page.getByLabel('Anything else').fill('words');
  await page.goBack();
  await expect(page.getByRole('dialog', { name: 'Save your changes?' })).toBeVisible();
  await expect(page).toHaveURL(/tab=settings/);
  await page.getByRole('button', { name: 'Discard', exact: true }).last().click();
  await expect(page).toHaveURL('/?company=nvidia&job=103');
  await expect(list(page)).toBeVisible();
});

test.describe('a phone, by touch', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test('I3, I13: Back walks job, list, job; the list is on the row; the bars', async ({ page }) => {
    await serve(page);
    await page.goto('/?tab=board');
    await page.goto('/');
    await page.locator(`${INBOX} article[data-job-id="103"]`).tap({ position: { x: 100, y: 20 } });
    await expect(view(page, 103)).toBeVisible();
    await nameLink(page).tap();
    await expect(page).toHaveURL('/?company=nvidia');
    await expect(page.locator('header')).toBeHidden();
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expect(list(page).getByRole('heading', { name: 'NVIDIA' })).toBeFocused();
    // Further than the row needs: focus alone, on a list drawn anew, would not bring it here.
    await page.locator(CO).evaluate((e) => { e.scrollTop = 250; });
    const at = await top(page, CO);
    expect(at).toBe(250);
    await row(page, 108).tap();
    await expect(view(page, 108)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL('/?company=nvidia');
    await expect(list(page).locator('article[data-job-id="108"]')).toBeFocused();
    expect(await top(page, CO)).toBe(at);
    await page.keyboard.press('Tab');
    await expect(row(page, 108)).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL('/?job=103');
    await expect(nameLink(page)).toBeFocused();
    await page.goForward();
    await expect(list(page)).toBeVisible();
    await page.goBack();
    await page.goBack();
    await expect(page).toHaveURL('/');
    expect(await top(page, INBOX)).toBeGreaterThan(0);
  });
  test('a message shows on the company, on its research and on a job of it', async ({ page }) => {
    await serve(page);
    await page.goto('/?company=nvidia&job=103');
    await view(page, 103).getByRole('button', { name: 'Pass' }).tap();
    await expect(view(page, 104)).toBeVisible();
    await expect(page.locator('[data-message-bar]:visible')).toHaveCount(1);
    await barReady(page);
    await view(page, 104).getByRole('button', { name: 'NVIDIA' }).first().tap();
    await expect(page.locator('[data-message-bar]:visible')).toHaveCount(1);
    await list(page).getByRole('button', { name: /^About/ }).tap();
    await expect(page.getByRole('region', { name: 'About NVIDIA' }).locator('[data-message-bar]')).toBeVisible();
  });
});

for (const [width, height] of [[1440, 900], [1024, 768], [840, 900], [390, 844], [320, 640]] as const) {
  test(`layout at ${width}, a long name`, async ({ page }) => {
    name = LONG;
    await page.setViewportSize({ width, height });
    await serve(page);
    const fits = async (what: string) => {
      const bad = await page.evaluate(() => {
        const out: string[] = [];
        if (document.documentElement.scrollWidth > innerWidth) out.push(`page ${document.documentElement.scrollWidth}`);
        for (const root of document.querySelectorAll('[data-company-list], section[aria-label^="About "], [data-job-view]')) {
          if (!(root as HTMLElement).checkVisibility()) continue;
          const r = root.getBoundingClientRect();
          for (const e of root.querySelectorAll('*')) { const b = e.getBoundingClientRect(); if (b.width && (b.right > r.right + 1 || b.left < r.left - 1) && !e.closest('.sr-only')) out.push(`${e.tagName} ${e.className.toString().slice(0, 40)} ${Math.round(b.left)}-${Math.round(b.right)} in ${Math.round(r.left)}-${Math.round(r.right)}`); }
        }
        return out;
      });
      expect(bad, what).toEqual([]);
    };
    const phone = width < 840;
    await page.goto('/?list=follow&job=101');
    await expect(nameLink(page)).toBeVisible();
    await fits('from-job');
    await nameLink(page).click();
    await expect(list(page)).toBeVisible();
    await expect(list(page).getByText('Researched Dec 18')).toBeVisible();
    await fits('company');
    const head = list(page).getByRole('heading', { level: 2 });
    expect((await head.boundingBox())!.width, 'the name has room').toBeGreaterThan(80);
    // Pay is cut before place: the place keeps what it needs, up to its share.
    for (const id of [101, 102]) { // a long place, and a short one
      const [pay, where] = await row(page, id).locator('.gap-2\\.5 > span').evaluateAll((spans) => spans.map((e) => ({ need: e.scrollWidth, has: e.clientWidth, line: e.parentElement!.clientWidth })));
      expect(pay.need, 'pay is cut').toBeGreaterThan(pay.has);
      expect(Math.abs(where.has - Math.min(where.need, where.line * 0.45)), `place ${id} keeps its share`).toBeLessThanOrEqual(1);
    }
    await list(page).getByRole('button', { name: /^About/ }).click();
    await expect(page.locator('[data-company-about]')).toBeVisible();
    await expect(page.getByText('What it\'s like to work there').last()).toBeVisible();
    await fits('about');
    if (phone) await page.goBack();
    await list(page).getByRole('button', { name: /^Filtered by the app/ }).click();
    await fits('filtered-open');
    await row(page, 104).click();
    await expect(view(page, 104)).toBeVisible();
    await expect(page.locator('[data-step]:visible')).toHaveCount(width === 840 ? 0 : 1); // too narrow a job for it, as beside the Inbox
    await fits('job');
    if (phone) expect((await page.locator('[data-job-view] > div').first().boundingBox())!.height, 'the bar is one row').toBeLessThan(60);
    if (phone) for (const b of await list(page).locator('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    if (phone) await view(page, 104).getByRole('button', { name: /^Ask about/ }).first().click();
    else await page.keyboard.press('c');
    await expect(page.getByRole('heading', { name: /^Ask about/ })).toBeVisible();
    await page.waitForTimeout(400); // the list's buttons fade as it steps aside
    await fits('chat');
  });
}
test('the address: another page of the bar, a run, settings; a job of it that is archived', async ({ page }) => {
  await wide(page);
  await serve(page, [...make(), nv(120, { archived: true })]);
  await page.goto('/?tab=settings&section=profile&company=nvidia');
  await expect(page).toHaveURL('/?tab=settings&section=profile');
  await page.goto('/?run=9&company=nvidia');
  await expect(list(page)).toHaveCount(0);
  expect(page.url()).not.toContain('company');
  await page.goto('/?job=120');
  await nameLink(page).click();
  await expect(list(page)).toBeVisible();
  await expect(page.locator('[data-company-list] [aria-current="true"]')).toHaveCount(1);
  await list(page).getByTitle(/^Back to/).click();
  await expect(page).toHaveURL('/?job=120');
});

test('keys on a row that has the focus: Enter opens it, P passes it', async ({ page }) => {
  await wide(page);
  await serve(page);
  await page.addInitScript(() => localStorage.setItem('jh.afterMove', '"close"'));
  await page.goto('/?company=nvidia&job=103');
  await view(page, 103).getByRole('button', { name: 'Pass' }).click();
  await expect(list(page).locator('article[data-job-id="104"]')).toBeFocused();
  await page.waitForTimeout(400); // longer than the gap that makes two presses one
  await page.keyboard.press('p');
  await expect(list(page).locator('article[data-job-id="104"]')).toContainText('Passed');
  await expect(list(page).locator('article[data-job-id="105"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(view(page, 105)).toBeVisible();
});

test('over Searches with a form open, turned to a phone: that page writes an entry of its own, and one press still leaves', async ({ page }) => {
  await wide(page);
  await serve(page);
  await page.goto('/?tab=board');
  await page.goto('/?tab=searches');
  await page.getByRole('button', { name: /^(New search|Set up)/ }).first().click();
  await page.getByRole('searchbox').fill('nvidia');
  await page.locator('[data-company-hit]').click();
  await expect(list(page)).toBeVisible();
  const n = await len(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => len(page)).toBe(n + 1); // the page under it wrote one
  await list(page).getByTitle('Back to Search').click();
  await expect(list(page)).toHaveCount(0);
  await expect(page).toHaveURL(/^[^?]*\?tab=searches$/);
});

test('I2: a name in any script goes through the address and a reload, to the API too', async ({ page, request }) => {
  name = 'Société Générale 株式会社 100% & Co #1+2/3?';
  key = name.toLowerCase();
  const url = `/?company=${encodeURIComponent(key)}&job=103`;
  // The real API, not the answers below: its route takes the whole key.
  const real = await request.get(`/api/companies/${encodeURIComponent(key)}`);
  expect([real.status(), (await real.json()).message]).toEqual([404, 'No jobs at this company.']);
  await wide(page);
  await serve(page);
  await page.goto('/?job=103');
  await nameLink(page).click();
  await expect(page).toHaveURL(url);
  await page.reload();
  await expect(list(page).getByRole('heading', { name, level: 2 })).toBeVisible();
  await expect(list(page).getByText('Researched Dec 18')).toBeVisible();
  await expect(view(page, 103)).toBeVisible();
  expect([...new Set(asked)]).toEqual([key]);
  await page.getByRole('searchbox').fill('株式');
  await page.locator('[data-company-hit]').click();
  await expect(list(page).getByRole('heading', { name, level: 2 })).toBeVisible();
  await expect(page).toHaveURL(`/?company=${encodeURIComponent(key)}`);
});

// The row's box against the list's own: all of it showing, not one pixel under the edge.
const inSight = (page: Page, id: number) => expect.poll(() => page.locator(CO).evaluate((list, id) => {
  const a = list.getBoundingClientRect(), b = list.querySelector(`article[data-job-id="${id}"]`)?.getBoundingClientRect();
  return !!b && b.top >= a.top - 1 && b.bottom <= a.bottom + 1;
}, id), `row ${id} in sight`).toBe(true);
const fold = (page: Page) => list(page).getByRole('button', { name: /^Filtered by the app/ });

for (const [id, group] of [[106, 'finished'], [111, 'filtered by the app']] as const) {
  test(`a company opened on a job far down, ${group}, has its row in sight`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 500 });
    await serve(page);
    await page.goto(`/?job=${id}`);
    await nameLink(page).click();
    await inSight(page, id);
    expect(await top(page, CO)).toBeGreaterThan(0);
    await expect(row(page, id)).toHaveAttribute('aria-current', 'true');
    if (id === 111) await expect(fold(page)).toHaveAttribute('aria-expanded', 'true');
  });
}

test('a step into the filtered jobs opens their fold and moves the list no further than the row needs', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 500 });
  await serve(page);
  await page.goto('/?company=nvidia&job=106');
  await expect(view(page, 106)).toBeVisible();
  await row(page, 106).scrollIntoViewIfNeeded();
  await expect(fold(page)).toHaveAttribute('aria-expanded', 'false');
  await page.locator('[data-step]:visible').getByRole('button', { name: /^Next/ }).click();
  await expect(view(page, 114)).toBeVisible();
  await expect(fold(page)).toHaveAttribute('aria-expanded', 'true');
  await inSight(page, 114);
  const gap = await page.locator(CO).evaluate((e) => e.getBoundingClientRect().bottom - e.querySelector('article[data-job-id="114"]')!.getBoundingClientRect().bottom);
  expect(Math.abs(gap), 'the row sits at the edge it came in by').toBeLessThanOrEqual(2);
});

test('a phone back from a filtered job finds the fold open, the list where it was and the row focused', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await serve(page);
  await page.goto('/?company=nvidia');
  await fold(page).click();
  await page.locator(CO).evaluate((e) => { e.scrollTop = e.scrollHeight; });
  const at = await top(page, CO);
  await row(page, 112).click();
  await expect(view(page, 112)).toBeVisible();
  await page.goBack();
  await expect(fold(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(list(page).locator('article[data-job-id="112"]')).toBeFocused();
  expect(await top(page, CO)).toBe(at);
});

test('focus goes to the research on a phone: pressed there, and when the list it stood in is turned away', async ({ page }) => {
  const about = page.getByRole('heading', { name: 'About NVIDIA' });
  await page.setViewportSize({ width: 390, height: 844 });
  await serve(page);
  await page.goto('/?company=nvidia');
  await list(page).getByRole('button', { name: /^About/ }).click();
  await expect(about).toBeFocused();
  await wide(page);
  // The list is inert until the page hears of the new width, and focus() on it then does nothing.
  await expect(covered(page)).toHaveCount(0);
  await list(page).getByRole('button', { name: /^About/ }).focus();
  await expect(list(page).getByRole('button', { name: /^About/ })).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(covered(page)).toHaveCount(1);
  await expect(about).toBeFocused();
});

test('a phone turned on its side and back keeps the company, a job and the research, and adds no entry', async ({ page }) => {
  // On its side it is still a phone (COMPACT: under 480 px high): one thing at a time, the same one.
  const upright = () => page.setViewportSize({ width: 390, height: 844 });
  const side = () => page.setViewportSize({ width: 844, height: 390 });
  const about = page.getByRole('heading', { name: 'About NVIDIA' });
  const turned = async (url: string, shows: () => Promise<void>) => {
    const n = await len(page);
    for (const turn of [side, upright]) {
      await turn();
      await frames(page);
      await page.waitForTimeout(300); // an entry written late would be counted
      await shows();
      await expect(page).toHaveURL(url);
      expect(await len(page)).toBe(n);
    }
  };
  await upright();
  await serve(page);
  await page.goto('/?job=103');
  await nameLink(page).click();
  await expect(list(page)).toBeVisible();
  await turned('/?company=nvidia', async () => { await expect(covered(page)).toHaveCount(0); await expect(list(page)).toBeInViewport(); await expect(about).toHaveCount(0); });

  await row(page, 108).click();
  await expect(view(page, 108)).toBeVisible();
  await turned('/?company=nvidia&job=108', async () => { await expect(covered(page)).toHaveCount(1); await expect(view(page, 108).getByText('8 of 14')).toBeVisible(); });
  await page.goBack();
  await expect(covered(page)).toHaveCount(0);
  await expect(page).toHaveURL('/?company=nvidia');

  await list(page).getByRole('button', { name: /^About/ }).click();
  await expect(about).toBeVisible();
  await turned('/?company=nvidia&about=1', async () => { await expect(covered(page)).toHaveCount(1); await expect(about).toBeVisible(); });
  await page.goBack();
  await expect(covered(page)).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL('/?job=103');
  await expect(list(page)).toHaveCount(0);
});

for (const id of [106, 111]) {
  test(`an address of a company loaded cold has job ${id}'s row in sight, the jobs late`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 500 });
    await serve(page);
    await page.route('**/api/jobs', async (route) => { await new Promise((r) => setTimeout(r, 1000)); await route.fallback(); });
    await page.goto(`/?company=nvidia&job=${id}`);
    await inSight(page, id);
    expect(await top(page, CO)).toBeGreaterThan(0);
  });
}

test('the way out leaves the list under the company where it was scrolled to, though the open row is out of sight', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 600 });
  await stay(page);
  await serve(page);
  await page.goto('/');
  await page.locator(`${INBOX} article[data-job-id="103"]`).click();
  await expect(view(page, 103)).toBeVisible();
  expect(await top(page, INBOX)).toBeGreaterThan(0);
  await page.locator(INBOX).evaluate((e) => { e.scrollTop = 0; });
  await nameLink(page).click();
  await row(page, 104).click();
  await expect(view(page, 104)).toBeVisible();
  await list(page).getByTitle('Back to To decide').click();
  await expect(view(page, 103)).toBeVisible();
  await frames(page);
  expect(await top(page, INBOX)).toBe(0);
});

for (const q of ['/?job=20&chat=20', '/?company=nvidia&job=106&chat=106']) {
  test(`the list stepped aside for the chat, a search keeps its top: ${q}`, async ({ page }) => {
    await page.setViewportSize({ width: 1300, height: 500 });
    await serve(page);
    await page.goto(q);
    await expect(page.getByRole('heading', { name: /^Ask about/ })).toBeVisible();
    await page.getByRole('searchbox').fill('o'); // every job: the open one's result is far down
    await expect(page.locator('[data-search-results] article')).not.toHaveCount(0);
    await frames(page);
    expect(await top(page, '[data-search-results]')).toBe(0);
  });
}

test.describe('a phone 320 wide, out of a company over Filtered', () => {
  test.use({ viewport: { width: 320, height: 640 } });
  const section = (page: Page) => page.locator(`${INBOX} [role="group"] [aria-pressed="true"]`);
  /** The section on show stands whole inside its sideways row. */
  const inRow = async (page: Page) => {
    await expect(section(page)).toContainText('Filtered');
    await expect.poll(() => section(page).evaluate((b) => { const r = b.parentElement!.getBoundingClientRect(), x = b.getBoundingClientRect(); return x.left >= r.left - 1 && x.right <= r.right + 1; })).toBe(true);
  };
  // nv(121) as the app filtered it: the answer names it, so it is listed.
  const filtered = async (page: Page, before?: Promise<void>) => {
    const jobs = [...make(), nv(121, { score: 3 })];
    await serve(page, jobs);
    await page.route((u) => u.pathname === '/api/jobs', async (route) => {
      await before;
      await route.fulfill({ json: { jobs, noProfile: false, line: 5, rejected: [{ jobId: 121, eventId: 7, score: 3, below: 5, refresh: false, at: '2026-12-01T10:00:00.000Z' }] } });
    });
  };

  test('after a reload on the company', async ({ page }) => {
    await filtered(page);
    await page.goto('/?list=filtered');
    await inRow(page);
    await page.locator(`${INBOX} article[data-job-id="121"]`).click();
    await nameLink(page).click();
    await expect(list(page)).toBeVisible();
    await page.reload();
    await expect(list(page)).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await list(page).getByTitle(/^Back to/).or(list(page).getByRole('button', { name: 'Back', exact: true })).click();
    await page.goBack();
    await expect(page).toHaveURL('/?list=filtered');
    await inRow(page);
  });

  test('from a link to the company', async ({ page }) => {
    await filtered(page);
    await page.goto('/?list=filtered&company=nvidia');
    await expect(list(page)).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await list(page).getByTitle(/^Back to/).or(list(page).getByRole('button', { name: 'Back', exact: true })).click();
    await expect(list(page)).toHaveCount(0);
    await inRow(page);
  });

  test('after a search that was typed before the list came', async ({ page }) => {
    let answer = () => undefined as void;
    await filtered(page, new Promise<void>((done) => { answer = done; }));
    await page.goto('/?list=filtered');
    await page.getByRole('button', { name: 'Find a job' }).click();
    await page.getByRole('searchbox').fill('co0');
    answer();
    await expect(page.locator('[data-search-results] article').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.getByRole('searchbox').fill('');
    await inRow(page);
  });

  test('and the list under it stays scrolled', async ({ page }) => {
    await serve(page);
    await page.goto('/');
    await page.locator(`${INBOX} article[data-job-id="103"]`).click();
    const under = await top(page, INBOX);
    expect(under).toBeGreaterThan(0);
    await nameLink(page).click();
    await expect(list(page)).toBeVisible();
    await page.goBack();
    await page.goBack();
    await expect(page).toHaveURL('/');
    await frames(page);
    expect(await top(page, INBOX)).toBe(under);
  });
});
