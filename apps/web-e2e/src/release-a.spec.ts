import { expect, test, type Page } from '@playwright/test';
import { detail, job, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Sizes, names and landmarks only a real browser shows. The API is answered here (as in focus.spec.ts).
async function serve(page: Page, jobs: ReturnType<typeof job>[], o: { rejected?: object[]; detail?: object } = {}) {
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/profile') return route.fulfill({ json: { apply: { basicsConfirmed: true } } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs' && route.request().method() === 'GET') return route.fulfill({ json: { jobs, noProfile: false, rejected: o.rejected ?? [], line: 5 } });
    if (/^\/api\/jobs\/\d+\/runs$/.test(path)) return route.fulfill({ json: [] });
    const one = /^\/api\/jobs\/(\d+)$/.exec(path);
    if (one) return route.fulfill({ json: { ...detail(jobs.find((j) => j.id === Number(one[1]))!), ...o.detail } });
    return route.fulfill({ json: {} });
  });
}

test('a Board card beside an open job says its last line whole', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-20T12:00:00'));
  const stage = (id: number, o: object) => job(id, `Acme ${id}`, { status: 'applied', ...o });
  await serve(page, [
    stage(1, { followUpOn: '2026-12-28' }), stage(2, { followUpOn: '2026-01-01' }), stage(3, { followUpOn: '2026-09-30' }),
    stage(4, { error: { run: 'read', kind: 'unknown', message: 'x' } }), stage(5, { status: 'screening', followUpOn: '2026-12-30' }),
    stage(6, { nextRound: { kind: 'Technical interview', scheduledAt: '2026-12-28T10:00:00.000Z' } }), stage(7, { status: 'interviewing' }), stage(8, { status: 'offered' }),
  ]);
  for (const width of [1440, 1600, 1100]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/?tab=board&job=1');
    await expect(page.getByRole('toolbar', { name: 'Actions for Acme 1' })).toBeVisible();
    const lines = page.locator('article[data-job-id] .mt-auto > span:first-child');
    await expect(lines.first()).toBeVisible();
    const cut = await lines.evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight).map((e) => `${e.textContent} ${e.scrollWidth}/${e.clientWidth}`));
    expect(cut, `at ${width}px`).toEqual([]);
  }
});

/** Controls on screen whose 44 px square (centred) is not all theirs: too small, or a neighbour's area lies over it. */
const small = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('button, [role="tab"], a[href], summary')].flatMap((el) => {
  el.scrollIntoView({ block: 'center', inline: 'nearest' });
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden' || el.closest('.sr-only, [inert]')) return [];
  const x = r.x + r.width / 2, y = r.y + r.height / 2;
  const mine = (dx: number, dy: number) => el.contains(document.elementFromPoint(x + dx, y + dy));
  if (!mine(0, 0)) return []; // under a sticky bar or off screen
  const miss = [[0, -21], [0, 21], [-21, 0], [21, 0]].filter(([dx, dy]) => !mine(dx, dy));
  return miss.length ? [`${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)} ${Math.round(r.width)}x${Math.round(r.height)} ${JSON.stringify(miss)}`] : [];
}));

const insights = { research: { name: 'Acme', researchedAt: '2026-12-01T10:00:00.000Z', keptUntil: '2026-12-31T10:00:00.000Z', stale: false, forJob: null, own: true, old: false, summaries: { overview: 'A company.' }, facts: [] } };
const scored = {
  parse: { companyName: 'Acme', positionTitle: 'Engineer', location: 'Berlin', workMode: 'Remote', salary: null, technologies: [], description: 'Build things.', benefits: [], companyClaims: [], postedBy: [] },
  scoreDetail: { score: 7, rationale: 'Fits.', strengths: [], gaps: [], dealbreakersHit: [], breakdown: { skills: 7, level: 6, location: 10, pay: 3, bonus_equity: 7, culture: 6 } },
};

for (const [width, height] of [[390, 844], [844, 390]]) {
  test.describe(`touch at ${width}x${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });
    const named = ['Dismiss woke', 'Score it with AI', 'Refresh', 'Details', 'See the limit', 'Add a note on Pay', 'Edit scores'];
    test('every one of these is at least 44 px to a finger, and covers nothing', async ({ page }) => {
      const rejected = [{ jobId: 3, eventId: 5, score: 2, below: 5, refresh: false, at: '2026-12-01T00:00:00Z' }];
      const found = new Set<string>();
      const look = async () => {
        const all = await small(page);
        for (const n of named) if (await page.locator(`button:visible`).filter({ hasText: n }).count() || await page.locator(`button[aria-label^="${n}"]:visible`).count()) found.add(n);
        expect.soft(all).toEqual([]);
      };
      await serve(page, [job(1, 'Acme', { wokeAt: '2026-12-01T10:00:00.000Z' })], { detail: { ...scored, companyResearch: insights } });
      await page.goto('/');
      await expect(page.getByRole('article')).toHaveCount(1);
      await look();
      await page.goto('/?job=1');
      await expect(page.getByRole('button', { name: 'Edit scores' })).toBeVisible();
      await look();
      await page.getByRole('tab', { name: /^Company/ }).tap();
      await expect(page.getByRole('button', { name: 'Refresh' })).toBeVisible();
      await look();
      await page.unrouteAll();
      await serve(page, [job(2, 'Hand', { byHand: true, score: null }), job(3, 'Low', { status: 'done', outcome: 'Abandoned', appMoved: true, score: 2 })], { rejected, detail: { parse: scored.parse, scoreDetail: null } });
      await page.goto('/?job=2');
      await expect(page.getByRole('button', { name: 'Score it with AI' })).toBeVisible();
      await look();
      await page.goto('/?job=3&list=filtered');
      await expect(page.getByRole('button', { name: 'See the limit' })).toBeVisible();
      await look();
      expect([...found].sort()).toEqual([...named].sort());
    });
  });
}

/** Buttons on screen that show no words and have no tooltip. */
const unnamed = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('button')].filter((b) => {
  const r = b.getBoundingClientRect();
  if (!r.width || !r.height || b.closest('[inert]') || b.getAttribute('aria-haspopup') === 'listbox') return false;
  const words = [...b.querySelectorAll<HTMLElement>('*')].concat(b).some((e) => !e.closest('.sr-only, [aria-hidden="true"], [data-slot="avatar"]') && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim().length > 1)
    && e.getBoundingClientRect().width > 1);
  return !words && !b.title;
}).map((b) => b.getAttribute('aria-label') ?? b.outerHTML.slice(0, 60)));

for (const width of [390, 1280]) {
  test(`at ${width}px: icon buttons have a tooltip, and each page has one main landmark`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await serve(page, [job(1, 'Acme')]);
    for (const tab of ['inbox', 'board', 'searches', 'applying', 'activity', 'profile']) {
      await page.goto(`/?tab=${tab}`);
      await expect(page.getByRole('button', { name: /^Profile menu/ })).toBeVisible();
      await expect(page.getByRole('main'), tab).toHaveCount(1);
      expect.soft(await unnamed(page), tab).toEqual([]);
    }
    await page.goto('/?job=1');
    await expect(page.getByRole('toolbar', { name: 'Actions for Acme' })).toBeVisible();
    await expect(page.getByRole('main')).toHaveCount(1);
    expect.soft(await unnamed(page), 'job').toEqual([]);
    await page.goto('/');
    await page.getByRole('article').getByRole('button', { name: /^Pass/ }).click();
    await expect(page.locator('[data-message-bar]')).toBeVisible();
    if (width === 390) await page.getByRole('button', { name: 'Find a job' }).click();
    await page.getByRole('searchbox').or(page.getByLabel('Find a job')).first().fill('zz');
    await expect(page.getByRole('button', { name: 'Clear search' }).first()).toBeVisible();
    expect.soft(await unnamed(page), 'search').toEqual([]);
  });
}

test('the crash screen is a main landmark too', async ({ page }) => {
  await page.route((u) => u.pathname === '/api/jobs', (route) => route.fulfill({ json: { jobs: 5 } }));
  await page.goto('/');
  await expect(page.getByText('Something went wrong')).toBeVisible();
  await expect(page.getByRole('main')).toHaveCount(1);
});
