import { expect, test, type Page } from '@playwright/test';
import { detail, job, jobBox, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The address names the place: tab, open job. A real browser is the only judge of history (Back, reload).
// The API is answered here, not by the shared e2e server: job 404 is a job that is not there.
async function serve(page: Page, jobs = [job(1, 'Acme'), job(2, 'Beta')]) {
  // A predicate, not '**/api/**': the dev server serves the app's own src/api/*.ts modules under that glob.
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/profile') return route.fulfill({ json: { apply: { basicsConfirmed: true } } });
    if (path.startsWith('/api/apply/runs/')) return route.fulfill({ status: 404, json: { message: 'Not found' } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs') return route.fulfill({ json: { jobs: jobs.filter((j) => !j.archived), noProfile: false, rejected: [], line: 5 } });
    if (/^\/api\/jobs\/\d+\/runs$/.test(path)) return route.fulfill({ json: [] });
    const m = path.match(/^\/api\/jobs\/(\d+)$/);
    if (m) {
      const j = jobs.find((x) => x.id === Number(m[1]));
      if (j && route.request().method() === 'PATCH') { jobs = jobs.map((x) => (x.id === j.id ? { ...x, ...(route.request().postDataJSON() as object) } : x)); return route.fulfill({ json: {} }); }
      // Nest's own shape for a missing row: the page tells it from a server that did not answer by the 404.
      return j ? route.fulfill({ json: detail(j) }) : route.fulfill({ status: 404, json: { message: `Job ${m[1]} not found`, error: 'Not Found', statusCode: 404 } });
    }
    return route.fulfill({ json: {} });
  });
}

const panel = jobBox;
/** Something on screen can be pressed: nothing inert, hidden or covered counts. */
const usable = (page: Page) => expect.poll(() => page.evaluate(() => [...document.querySelectorAll('button, a[href], input, textarea, [role="tab"]')].filter((e) => {
  const r = e.getBoundingClientRect();
  if (!r.width || e.closest('[inert]') || getComputedStyle(e).visibility === 'hidden') return false;
  const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return !!at && (e === at || e.contains(at));
}).length), { message: 'a usable control on screen' }).toBeGreaterThan(0);
// includeHidden: an open job panel is modal, so the page behind it is aria-hidden.
const tab = (page: Page, name: RegExp) => page.getByRole('tab', { name, selected: true, includeHidden: true });

test.describe('deep links', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await serve(page);
  });

  test('a job link opens it and Back closes it', async ({ page }) => {
    await page.goto('/?job=1');
    await expect(page).toHaveURL('/?job=1');
    await expect(panel(page).getByText('Engineer')).toBeVisible();
    await page.getByRole('tab', { name: 'Board', exact: true }).click();
    await expect(page).toHaveURL('/?tab=board');
    await page.goBack(); // the landing entry, /?job=1
    await expect(panel(page).getByText('Engineer')).toBeVisible();
    await expect(page).toHaveURL('/?job=1');
    // A row's job is a place: Back closes it, Forward opens it again. Escape leaves the job beside the list alone.
    await page.goto('/');
    await page.locator('article[data-job-id="2"]').click();
    await expect(page).toHaveURL('/?job=2');
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL('/?job=2');
    await page.goBack();
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('heading', { name: 'Pick a job' })).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL('/?job=2');
    await expect(panel(page).getByRole('heading', { name: 'Engineer' })).toBeVisible();
  });

  test('the whole place survives a reload', async ({ page }) => {
    await serve(page, [job(1, 'Acme', { status: 'applied' }), job(2, 'Beta')]);
    await page.goto('/?tab=board&job=1');
    await expect(page).toHaveURL('/?tab=board&job=1');
    await expect(panel(page).getByText('Engineer')).toBeVisible();
    await expect(tab(page, /^Board/)).toBeVisible();
    await page.reload();
    await expect(panel(page).getByText('Engineer')).toBeVisible();
    await expect(tab(page, /^Board/)).toBeVisible();
    await expect(page).toHaveURL('/?tab=board&job=1');
  });

  test("a deleted job's link says so", async ({ page }) => {
    await page.goto('/?job=99');
    await expect(page).toHaveURL('/?job=99');
    await expect(panel(page).getByText("This job isn't here any more")).toBeVisible();
    await expect(panel(page).getByText("Couldn't load this job")).toHaveCount(0);
    await panel(page).getByRole('button', { name: 'Back to Inbox' }).click();
    await expect(page.getByText("This job isn't here any more")).toHaveCount(0);
    await expect(tab(page, /^Inbox/)).toBeVisible();
    await expect(page).toHaveURL('/');
  });
  // Labs: with Apply for me off, the Applying tab and a run link fall back to the Inbox, and the address drops both.
  test('Apply for me off: ?tab=applying&run=7 lands on the Inbox and the address loses both', async ({ page }) => {
    // Registered after serve(), so these answer first. Run 7 exists, so only the switch (not a 404) can drop the link.
    const run7 = { id: 7, jobId: 1, company: 'Acme', title: 'Engineer', score: 7, state: 'stopped', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: null, endedAt: null, jobBack: false, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1, appliedBefore: null, savedResume: null };
    await page.route((u) => u.pathname === '/api/apply/runs/7', (route) => route.fulfill({ json: run7 }));
    await page.route((u) => u.pathname === '/api/apply', (route) => route.fulfill({ json: { enabled: false, now: null, queue: [], finished: [], paused: false, needsYou: 0 } }));
    await page.goto('/?tab=applying&run=7');
    await expect(tab(page, /^Inbox/)).toBeVisible();
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('tab', { name: /Apply:/ })).toHaveCount(0);
  });
});

// Twenty rows, so the list scrolls.
const many = Array.from({ length: 20 }, (_, i) => job(i + 1, `Co${String(i + 1).padStart(2, '0')}`, { score: 9 - i / 10 }));
const scrolled = (page: Page) => page.locator('[role="tabpanel"][id$="content-inbox"]').evaluate((e) => e.scrollTop);

test.describe('the job as a page on a phone, by touch', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test.beforeEach(({ page }) => serve(page, many));

  test('Back closes an open sheet, then the job; the list is where it was, on the row', async ({ page }) => {
    await page.goto('/');
    await usable(page);
    await expect(page.locator('[data-job-view]')).toHaveCount(0); // nothing opens by itself
    const row = page.locator('article[data-job-id="12"]');
    await row.scrollIntoViewIfNeeded();
    const at = await scrolled(page);
    expect(at).toBeGreaterThan(0);
    await row.tap({ position: { x: 100, y: 20 } });
    const view = page.locator('[data-job-view]');
    await expect(view.getByRole('heading', { name: 'Engineer' })).toBeFocused();
    await expect(page).toHaveURL('/?job=12');
    // Nothing behind the page: the list, the title bar and the bottom bar are out of reach, the action bar is in the bottom bar's place.
    await expect(page.locator('article[data-job-id="12"]').locator('xpath=ancestor::*[@inert]')).toHaveCount(1);
    await expect(page.getByRole('navigation', { name: 'Main' }).locator('xpath=ancestor::*[@inert]')).toHaveCount(1);
    await expect(page.locator('header').locator('xpath=ancestor::*[@inert]')).toHaveCount(1);
    const bar = (await view.getByRole('button', { name: 'I applied' }).boundingBox())!;
    expect(bar.y + bar.height).toBeGreaterThan(844 - 20);
    await view.getByRole('button', { name: 'Snooze' }).tap();
    await expect(page.getByRole('dialog', { name: /^Snooze .* for$/ }).or(page.getByRole('menu'))).toBeVisible();
    await page.goBack();
    await usable(page);
    await expect(page.getByRole('dialog').or(page.getByRole('menu'))).toHaveCount(0);
    await expect(view).toBeVisible();
    await expect(page).toHaveURL('/?job=12');
    await page.goBack();
    await usable(page);
    await expect(view).toHaveCount(0);
    await expect(page).toHaveURL('/');
    await expect(row).toBeFocused();
    expect(await scrolled(page)).toBe(at);
    await page.goForward();
    await usable(page);
    await expect(view).toBeVisible();
    // The page's own Back is the browser's: no entry is left to trap a swipe.
    await view.getByRole('button', { name: 'Inbox' }).tap();
    await expect(view).toHaveCount(0);
    await expect(row).toBeFocused();
    await page.goBack();
    await expect(page).not.toHaveURL(/localhost/);
  });

  test('a job opened from a link goes back to the list, adding no entry', async ({ page }) => {
    await page.goto('/?job=3');
    await usable(page);
    const view = page.locator('[data-job-view]');
    const length = await page.evaluate(() => history.length);
    await view.getByRole('button', { name: 'Inbox' }).tap();
    await expect(view).toHaveCount(0);
    await expect(page).toHaveURL('/');
    expect(await page.evaluate(() => history.length)).toBe(length);
  });

  test('turning the phone keeps the job, its tab, what was typed and the list', async ({ page }) => {
    await page.goto('/');
    await usable(page);
    await page.locator('article[data-job-id="2"]').tap({ position: { x: 100, y: 20 } });
    const view = page.locator('[data-job-view]');
    await view.getByRole('tab', { name: 'Progress' }).tap();
    await view.getByRole('textbox', { name: 'Notes' }).fill('typed on the phone');
    for (const size of [{ width: 1024, height: 768 }, { width: 844, height: 390 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size);
      await expect(view.getByRole('textbox', { name: 'Notes' })).toHaveValue('typed on the phone');
      await expect(view.getByRole('tab', { name: 'Progress', selected: true })).toBeVisible();
      await expect(page).toHaveURL('/?job=2');
    }
  });

  test('results over a job opened beside the list stay usable when the screen turns to a phone', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await page.goto('/');
    await page.locator('article[data-job-id="2"]').tap({ position: { x: 100, y: 20 } });
    await expect(page).toHaveURL('/?job=2');
    await page.getByRole('searchbox', { name: 'Find a job' }).fill('Co07');
    await page.setViewportSize({ width: 700, height: 900 });
    await usable(page);
    await page.getByRole('button', { name: /Co07/ }).tap();
    await expect(page).toHaveURL('/?job=7');
    await usable(page);
  });

  test('a job opened from the results: Back to them, Forward to it, each usable', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Find a job' }).tap();
    await page.getByRole('searchbox', { name: 'Find a job' }).fill('Co07');
    await page.getByRole('button', { name: /Co07/ }).tap();
    await expect(page.locator('[data-job-view]')).toBeVisible();
    await usable(page);
    await page.goBack();
    await expect(page.getByRole('button', { name: /Co07/ })).toBeVisible();
    await usable(page);
    await page.goForward();
    await expect(page.locator('[data-job-view]')).toBeVisible();
    await usable(page);
  });

  test('a chat closed by its button is not in the way of Back, and takes focus while it is up', async ({ page }) => {
    await page.goto('/');
    await page.locator('article[data-job-id="2"]').tap({ position: { x: 100, y: 20 } });
    const view = page.locator('[data-job-view]');
    await view.getByRole('button', { name: /^Ask about/ }).tap();
    await expect(page).toHaveURL('/?job=2&chat=2');
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeFocused();
    await usable(page);
    await page.getByRole('button', { name: 'Back to the job' }).tap();
    await expect(page).toHaveURL('/?job=2');
    await view.getByRole('button', { name: 'Inbox' }).tap();
    await expect(page).toHaveURL('/');
    await usable(page);
    await page.goBack();
    await expect(page).not.toHaveURL(/localhost/);
  });

  test('Forward with a menu open goes where the address says', async ({ page }) => {
    await page.goto('/');
    await page.locator('article[data-job-id="2"]').tap({ position: { x: 100, y: 20 } });
    await expect(page).toHaveURL('/?job=2');
    await page.goBack();
    await expect(page.locator('[data-job-view]')).toHaveCount(0);
    await usable(page);
    await page.locator('header').getByRole('button', { name: /^Profile menu/ }).tap();
    await expect(page.getByRole('menu')).toBeVisible();
    await page.goForward();
    await expect(page.locator('[data-job-view]')).toBeVisible();
    await expect(page).toHaveURL('/?job=2');
  });

  test('Back closes Add jobs on the first page; its own close leaves no entry behind', async ({ page }) => {
    await page.goto('/');
    const add = page.getByRole('button', { name: 'Add jobs' });
    await add.tap();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL('/');
    await usable(page);
    await add.tap();
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).tap();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.goBack();
    await expect(page).not.toHaveURL(/localhost/);
  });
});

test('the list keeps its scroll through another page and a new open job', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await serve(page, many);
  await page.goto('/');
  await page.locator('article[data-job-id="14"]').scrollIntoViewIfNeeded();
  const at = await scrolled(page);
  expect(at).toBeGreaterThan(0);
  await page.locator('article[data-job-id="14"]').click({ position: { x: 100, y: 20 } });
  expect(await scrolled(page)).toBe(at);
  await page.getByRole('tab', { name: /^Activity/ }).click();
  await page.getByRole('tab', { name: /^Inbox/ }).click();
  await expect.poll(() => scrolled(page)).toBe(at);
});

for (const [name, size, touch] of [['desktop', { width: 1280, height: 800 }, false], ['phone', { width: 390, height: 844 }, true]] as const) {
  test.describe(`the unread page, ${name}`, () => {
    test.use({ viewport: size, hasTouch: touch });
    test('leaving it after its last link went never leaves focus on nothing', async ({ page }) => {
      await serve(page, [job(1, 'Acme'), job(9, 'x', { company: null, status: 'initialized', url: 'https://x.example/j', error: { run: 'read', kind: 'ai_timeout', message: 'Timed out.' } })]);
      await page.goto('/');
      const press = (l: ReturnType<Page['locator']>) => (touch ? l.tap() : l.click());
      await press(page.getByRole('button', { name: '1 link could not be read' }));
      await press(page.getByRole('button', { name: /^Archive/ }));
      await expect(page.getByText('No links are left.')).toBeVisible();
      if (touch) await press(page.getByRole('region', { name: 'Links that could not be read' }).getByRole('button', { name: 'Inbox' }).first());
      else await page.goBack();
      await expect(page.getByText('No links are left.')).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
    });
  });
}

/** How many rows the buttons of a bar stand in. */
const rowsOf = (bar: ReturnType<Page['locator']>) => bar.evaluate((el) => {
  const boxes = [...el.querySelectorAll('button, a[href]')].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 1).sort((a, b) => a.top - b.top);
  let rows = 0, bottom = -1;
  for (const r of boxes) { if (r.top >= bottom - 2) rows++; bottom = Math.max(bottom, r.bottom); }
  return rows;
});
for (const [width, height, most] of [[1440, 900, 2], [390, 844, 3]] as const) {
  test(`at 200% text the action bar at ${width} is at most ${most} rows`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await serve(page);
    await page.goto('/?job=1');
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    const bar = page.getByRole('toolbar', { name: /^Actions for/ });
    await expect(bar).toBeVisible();
    await expect.poll(() => rowsOf(bar)).toBeLessThanOrEqual(most);
  });
}

const notOnNothing = (page: Page) => expect.poll(() => page.evaluate(() => {
  const a = document.activeElement;
  return !a || a === document.body || !!a.closest('[inert], [hidden]') || !a.checkVisibility();
}), { message: 'focus is on something shown' }).toBe(false);
/** Time for the app's own focus moves to have run before the next step. */
const settled = (page: Page) => page.waitForTimeout(600);

test.describe('the screen turning under an open job, by touch', () => {
  test.use({ hasTouch: true, viewport: { width: 900, height: 700 } });
  test.beforeEach(({ page }) => serve(page, many));
  const narrow = { width: 700, height: 900 };
  const open = async (page: Page) => {
    await page.goto('/');
    await page.locator('article[data-job-id="2"]').tap({ position: { x: 100, y: 20 } });
    await expect(page).toHaveURL('/?job=2');
    await settled(page);
  };

  test('focus on a row: it goes to the job heading', async ({ page }) => {
    await open(page);
    await page.locator('article[data-job-id="2"]').focus();
    await page.setViewportSize(narrow);
    await notOnNothing(page);
  });

  test('Add jobs opened before the turn: Back closes it and the address stays true; Close leaves focus on something', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'Add jobs' }).tap();
    await page.setViewportSize(narrow);
    await page.goBack();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL('/?job=2');
    await expect(page.locator('[data-job-view]')).toBeVisible();
    await page.setViewportSize({ width: 900, height: 700 });
    await page.getByRole('button', { name: 'Add jobs' }).tap();
    await page.setViewportSize(narrow);
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).tap();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await notOnNothing(page);
    await page.goBack();
    await expect(page).toHaveURL('/');
    await expect(page.locator('[data-job-view]')).toHaveCount(0);
  });

  test('a chat open in the job\'s place: focus on something after the turn and after closing it', async ({ page }) => {
    await open(page);
    await page.locator('[data-job-view]').getByRole('button', { name: /^More actions/ }).tap();
    await page.getByRole('menuitem', { name: 'Ask about this job' }).tap();
    await settled(page);
    // Under 1024 px the chat stands in the job's place.
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeFocused();
    await page.setViewportSize(narrow);
    await settled(page);
    await notOnNothing(page);
    await page.getByRole('button', { name: 'Back to the job' }).tap();
    await settled(page);
    await notOnNothing(page);
  });
});

test.describe('focus and menus on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test.beforeEach(({ page }) => serve(page, many));

  test('a search on another page, then browser Back', async ({ page }) => {
    await page.goto('/?job=2');
    await page.locator('[data-job-view]').getByRole('button', { name: 'Inbox' }).tap();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Activity/ }).tap();
    await page.getByRole('button', { name: 'Find a job' }).tap();
    await page.getByRole('searchbox', { name: 'Find a job' }).fill('Co07');
    await settled(page);
    await page.goBack();
    await expect(page).toHaveURL('/');
    await notOnNothing(page);
  });

  test('the profile menu does not stay over the job Forward brings, and focus is on something', async ({ page }) => {
    await page.goto('/');
    await page.locator('article[data-job-id="2"]').tap({ position: { x: 100, y: 20 } });
    await page.goBack();
    await expect(page.locator('[data-job-view]')).toHaveCount(0);
    await page.getByRole('button', { name: /^Profile menu/ }).tap();
    await expect(page.getByRole('menu')).toBeVisible();
    await page.goForward();
    await expect(page.locator('[data-job-view]')).toBeVisible();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await settled(page);
    await notOnNothing(page);
  });
});

test('at 200% text the phone job\'s top line is at most two rows', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await serve(page, many);
  await page.goto('/?job=2');
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const top = page.locator('[data-job-view] > div').first();
  await expect(top).toBeVisible();
  await expect.poll(() => rowsOf(top)).toBeLessThanOrEqual(2);
});

test('at 200% text no list name breaks inside a word', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serve(page, many);
  await page.goto('/');
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const broken = () => page.getByRole('group', { name: 'Show' }).evaluate((g) => [...g.querySelectorAll('span')].flatMap((s) => {
    const text = s.firstChild;
    if (!(text instanceof Text)) return []; // a bubble over 999: its digits are in spans of their own
    return [...text.data.matchAll(/\S+/g)].filter((m) => { const r = document.createRange(); r.setStart(text, m.index); r.setEnd(text, m.index + m[0].length); return r.getClientRects().length > 1; }).map((m) => m[0]);
  }));
  await expect(page.getByRole('group', { name: 'Show' })).toBeVisible();
  await page.getByRole('separator', { name: 'Resize the list' }).press('Home'); // the narrowest it goes
  await page.waitForTimeout(400);
  expect(await broken()).toEqual([]);
});
