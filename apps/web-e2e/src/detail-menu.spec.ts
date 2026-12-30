import { expect, test, type Locator, type Page } from '@playwright/test';
import { contrast, detail, job, jobBox, stay, barReady, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The job's less frequent actions are behind ⋯, and Radix portals the menu outside the panel, so the items are only reachable from
// the page. Only a real browser shows whether they are at a phone width, and whether the sheet still declares the right side
// rather than the bottom one: the declared side, not the rendered position (see below). The API is answered here (see
// board-polish.spec.ts), so the job is a known one with a link and the menu offers all of them.
async function serve(page: Page) {
  const j = job(1, 'Acme');
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs' && route.request().method() === 'GET') return route.fulfill({ json: { jobs: [j], noProfile: false, rejected: [], line: 5 } });
    if (/^\/api\/jobs\/\d+$/.test(path)) return route.fulfill({ json: detail(j) });
    if (/^\/api\/jobs\/\d+\/runs$/.test(path)) return route.fulfill({ json: [] });
    return route.fulfill({ json: [] });
  });
}

for (const width of [360, 390]) test.describe(`at ${width}px by touch`, () => {
  test.use({ hasTouch: true });
  test(`at ${width}px the ⋯ menu opens from the panel and offers every action its bar does not have`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await serve(page);
    await page.goto('/');
    await page.getByRole('article').filter({ hasText: 'Acme' }).tap();
    await page.getByRole('button', { name: /^More actions/ }).tap();
    for (const item of ['Ask about this job', 'Change stage or finish', 'Read the post again', 'Research the company again', 'Score again', 'Archive']) await expect(page.getByRole('menuitem', { name: item, exact: true })).toBeVisible();
    // On a phone the job is a page of its own, not a panel over one.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(page.locator('[data-job-host]')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

// The bar's row lives in the job's text column: with "Apply for me" the buttons fit there, so the bar stays on one row. One job, so the
// right end holds no previous and next; a second job widens it and the row then wraps, as the column allows.
test('at 1440px beside the list the job bar with "Apply for me" is one row', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serve(page);
  await page.goto('/?job=1');
  const bar = page.getByRole('toolbar');
  await expect(bar.getByRole('button', { name: 'Apply for me' })).toBeVisible();
  const tops = await bar.locator('button:visible, a:visible').evaluateAll((all) => all.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
});

// Where the bar stands: its row lives in the job's text column, so both ends are on that column's edges. Only a layout engine says so,
// and at 1440px the pane is wider than the column, so an edge measured off the pane is far past it.
test('at 1440px beside the list the job bar stands on the job text column\'s edges', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await serve(page);
  await page.goto('/?job=1');
  await barReady(page);
  const view = page.locator('[data-job-view]:visible');
  const tabs = view.getByRole('tablist', { name: 'About this job' }); // w-full: its box is the column
  await expect(tabs).toBeVisible();
  // Under 35rem (large text) the row is display:contents and has no box of its own, so a null box means the page is not the layout this
  // test measures. Checked before the dereference: a TypeError there would say nothing about why.
  const rowBox = await view.locator('[data-bar-row]').boundingBox();
  expect(rowBox, 'the bar\'s row has a box: 100% text, where it is a flex item').not.toBeNull();
  const col = (await tabs.boundingBox())!, row = rowBox!, end = (await view.locator('[data-bar-end]').boundingBox())!;
  expect(Math.abs(row.x - col.x), 'the buttons start on the column\'s left edge').toBeLessThanOrEqual(1);
  expect(Math.abs(end.x + end.width - (col.x + col.width)), 'the right end stands on the column\'s right edge').toBeLessThanOrEqual(1);
});

// Next is pressed again and again where it stands: nothing at the bar's right end may move with the job's own buttons.
for (const apply of [true, false]) test(`Next stays under the pointer from job to job, Apply for me ${apply ? 'on' : 'off'}`, async ({ page }) => {
  // A follow-up date on every other job; a stopped application (its bar has "Open run", no "Apply for me") on two; a job with no link on one.
  const jobs = [1, 2, 3, 4, 5, 6, 7].map((i) => job(i, `Co${i}`, {
    ...(i % 2 === 0 && { followUpOn: '2027-01-28', followUpReason: 'Ask the recruiter about the panel' }),
    ...((i === 3 || i === 6) && { applying: { runId: i, state: 'stopped' } }),
    ...(i === 5 && { url: '' }),
  }));
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: apply, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs') return route.fulfill({ json: { jobs, noProfile: false, rejected: [], line: 5 } });
    const id = /^\/api\/jobs\/(\d+)$/.exec(path)?.[1];
    return route.fulfill({ json: id ? detail(jobs[Number(id) - 1]) : [] });
  });
  const view = page.locator('[data-job-view]:visible');
  const next = view.getByRole('button', { name: 'Next job' });
  for (const width of [1024, 1100, 1280, 1366, 1440, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/?job=1');
    await expect(view).toHaveAttribute('data-job-view', '1');
    const end = () => view.locator('[role=toolbar] :is([aria-label="Next job"], [aria-label^="Ask about"], [aria-label^="More actions"], [aria-label="Close"]):visible').evaluateAll((all) => all.map((e) => { const r = e.getBoundingClientRect(); return `${e.getAttribute('aria-label')?.replace(/Co\d+/, '')} ${Math.round(r.right)},${Math.round(r.top)}`; }));
    const first = await end();
    expect(first.length).toBeGreaterThanOrEqual(2);
    const at = (await next.boundingBox())!;
    let was = '1';
    for (let i = 0; i < 6; i++) {
      await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
      await expect(view, `${width}: press ${i + 1}`).not.toHaveAttribute('data-job-view', was);
      was = (await view.getAttribute('data-job-view'))!;
      expect(await end(), `${width}: job ${was}`).toEqual(first);
    }
    expect(await page.getByRole('toolbar').evaluate((e) => e.scrollWidth - e.clientWidth), `${width}`).toBeLessThanOrEqual(0);
  }
});

// The widest labels at the narrowest phone, measured by the layout engine: nothing in the bottom bar or the tab row is cut off.
test('at 360px the bar with "Move back to Interviewing" and five tabs fit', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const j = job(1, 'Acme', { status: 'snoozed', snoozedFrom: 'interviewing', snoozeUntil: '2030-01-01T09:00:00.000Z' });
  const other = { id: 2, company: 'Acme', companySource: 'post', via: [], title: 'Engineer II', url: 'https://example.com/2', status: 'ingested', archived: false, same: false, history: [{ kind: 'inbox', at: '2026-11-01T10:00:00.000Z' }] };
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: false, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs') return route.fulfill({ json: { jobs: [j], noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/jobs/1') return route.fulfill({ json: { ...detail(j), companyJobs: [other] } });
    return route.fulfill({ json: [] });
  });
  await page.goto('/?job=1');
  const over = (l: Locator) => l.evaluate((e) => e.scrollWidth - e.clientWidth);
  await expect(page.getByRole('button', { name: 'Move back to Interviewing' })).toBeVisible();
  await expect(page.getByRole('tab', { name: /^History/ })).toBeVisible();
  expect(await over(page.getByRole('toolbar'))).toBeLessThanOrEqual(0);
  expect(await over(page.getByRole('tablist', { name: 'About this job' }))).toBeLessThanOrEqual(0);
});

// One job at /?job=1 with the API answered here; `cur` is what the server says now, and every write is kept.
async function one(page: Page, o: object, { apply = false, detailed = {} }: { apply?: boolean; detailed?: object } = {}) {
  await stay(page); // these are about the job's own buttons
  const state = { cur: { ...job(1, 'Acme', o) } as Record<string, unknown>, writes: [] as { method: string; path: string }[] };
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname, method = route.request().method();
    if (method !== 'GET') {
      state.writes.push({ method, path });
      if (path === '/api/jobs/1' || path === '/api/jobs/1/status') Object.assign(state.cur, route.request().postDataJSON());
      return route.fulfill({ json: { eventId: 7 } });
    }
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/apply') return route.fulfill({ json: { enabled: apply, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    if (path === '/api/jobs') return route.fulfill({ json: { jobs: [state.cur], noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/jobs/1') return route.fulfill({ json: { ...detail(job(1, 'Acme')), ...state.cur, ...detailed } });
    return route.fulfill({ json: [] });
  });
  await page.goto('/?job=1');
  await expect(page.getByRole('toolbar', { name: /^Actions for/ })).toBeVisible();
  return state;
}
// The page coming back to the front, which is when the app asks again.
const comeBack = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event('visibilitychange')); });

test('a refetch after a click on the job moves no focus, so Space snoozes nothing', async ({ page }) => {
  const s = await one(page, {});
  const snooze = page.getByRole('button', { name: 'Snooze for 1 day' });
  await snooze.focus();
  await page.locator('[data-job-scroll]').getByText('Berlin').click();
  s.cur.title = 'Engineer II';
  await comeBack(page);
  await expect(page.getByRole('heading', { name: 'Engineer II' })).toBeVisible();
  await expect(snooze).not.toBeFocused();
  await page.keyboard.press('Space');
  await page.waitForTimeout(300);
  expect(s.writes.filter((w) => w.path.endsWith('/status'))).toEqual([]);
});

for (const how of ['Cancel', 'Escape']) {
  test(`the follow-up date box closed by ${how} gives focus back to the bell, and Enter snoozes nothing`, async ({ page }) => {
    const s = await one(page, {});
    const bell = page.getByRole('button', { name: 'Set a follow-up' });
    await bell.click();
    await page.getByRole('menuitem', { name: 'Pick a date…' }).click();
    const box = page.getByRole('dialog', { name: /^Follow up with/ });
    await expect(box).toBeVisible();
    if (how === 'Cancel') { await box.getByRole('button', { name: 'Cancel' }).focus(); await page.keyboard.press('Enter'); } else await page.keyboard.press('Escape');
    await expect(box).toHaveCount(0);
    await expect(bell).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Pick a date…' })).toBeVisible();
    expect(s.writes).toEqual([]);
  });
}

for (const [size, width, height] of [['a desktop', 1440, 900], ['a phone', 390, 844]] as const) test.describe(`on ${size}`, () => {
  const phone = width < 840;
  test.use({ hasTouch: phone });
  test(`on ${size}, "Add a reason" in a passed job's header opens on its text box, and Escape stays in the job`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await one(page, { status: 'done', outcome: 'Abandoned', ended: 'passed', doneMove: { eventId: 4, note: null } });
    const add = page.getByRole('button', { name: 'Add a reason' });
    await (phone ? add.tap() : add.click());
    const box = page.getByRole('dialog', { name: /^Reason for/ });
    await expect(box.getByRole('textbox')).toBeFocused();
    await page.keyboard.type('too far');
    await expect(box.getByRole('textbox')).toHaveValue('too far');
    await page.keyboard.press('Escape');
    await expect(box).toHaveCount(0);
    await expect(add).toBeFocused();
  });
});

// What a person sees: nothing scrolls sideways, and the bar's buttons, Close and "..." are on screen and whole.
const fits = async (page: Page) => page.evaluate(() => {
  const sheet = document.querySelector<HTMLElement>('[data-job-host], [data-slot="sheet-content"]')!;
  const over = [sheet, sheet.querySelector<HTMLElement>('[data-job-scroll]')!, ...sheet.querySelectorAll<HTMLElement>('[role="toolbar"], [role="tablist"]')].map((e) => e.scrollWidth - e.clientWidth);
  const cut = [...sheet.querySelectorAll<HTMLElement>('[role="toolbar"] button, [role="toolbar"] a, button[aria-label="Close"], [data-job-view] button[aria-label^="Ask about"], button[aria-label^="More actions"]')]
    .filter((e) => e.offsetParent).filter((e) => { const r = e.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5 || e.scrollWidth > e.clientWidth + 1; }).map((e) => e.textContent || e.getAttribute('aria-label'));
  const wide = [...sheet.querySelectorAll<HTMLElement>('*')].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5).slice(0, 3).map((e) => e.tagName + ' ' + e.className.toString().slice(0, 60) + ' ' + (e.textContent ?? '').slice(0, 30));
  return { over: Math.max(...over), cut, ...(Math.max(...over) > 0 && { wide }) };
});
const LONG: [string, object, boolean][] = [
  ['follow-up due', { status: 'screening', followUpOn: '2000-01-01' }, false],
  ['snoozed from Interviewing', { status: 'snoozed', snoozedFrom: 'interviewing', snoozeUntil: '2030-01-01T09:00:00.000Z' }, false],
  ['to decide with Apply for me', {}, true],
  ['in a stage', { status: 'negotiation', followUpOn: '2030-01-01' }, false],
];
for (const [width, height, zoom] of [[320, 700, 100], [320, 700, 200], [390, 844, 200], [1440, 900, 200]] as const) {
  for (const [name, o, apply] of LONG) {
    test(`at ${width}px and ${zoom}% text, ${name}: nothing is cut and nothing scrolls sideways`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await one(page, o, { apply });
      if (zoom !== 100) await page.addStyleTag({ content: `html { font-size: ${zoom}% }` });
      expect(await fits(page)).toEqual({ over: 0, cut: [] });
    });
  }
}

// A phone, by finger: real touch events, so the browser sends the click that follows a touch, which a mouse test never shows.
const PHONES = [['upright', 390, 844], ['on its side', 844, 390]] as const;
/** A finger held `hold` ms on the middle of `on` (under the long-press time). */
async function finger(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  return async (on: Locator, hold: number) => {
    const b = (await on.boundingBox())!;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
    await page.waitForTimeout(hold);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
}
const atRest = (menu: Locator) => menu.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));

test.describe('by touch', () => {
  test.use({ hasTouch: true });
  const due = { status: 'applied', followUpOn: '2000-01-01' };
  const BARS: [RegExp, object][] = [[/^Stage/, { status: 'applied', followUpOn: '2030-01-01' }], [/^Follow up .*Change/, { status: 'applied', followUpOn: '2030-01-01' }], [/^More actions/, { status: 'applied' }], [/^They replied/, due]];
  for (const [size, width, height] of PHONES) {
    for (const [opener, o] of BARS) {
      // On its side the bar of a due follow-up has the same buttons; every opener is on screen at both sizes.
      test(`${size}: a tap on ${opener.source} opens its sheet and changes nothing`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        const s = await one(page, o);
        const touch = await finger(page);
        const menu = page.getByRole('menu');
        for (const hold of [0, 90, 250]) {
          await touch(page.getByRole('button', { name: opener }), hold);
          await expect(menu).toBeVisible();
          await atRest(menu);
          await page.waitForTimeout(150);
          await expect(menu).toBeVisible();
          expect(s.writes, `held ${hold} ms`).toEqual([]);
          await page.keyboard.press('Escape');
          await expect(menu).toHaveCount(0);
        }
        await page.getByRole('button', { name: opener }).tap();
        await expect.poll(async () => { const b = (await menu.boundingBox())!; return [Math.round(b.x), Math.round(b.width), Math.round(b.y + b.height)]; }).toEqual([0, width, height]);
      });
    }

    test(`${size}: a second tap picks that item once, through a submenu too`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const s = await one(page, {});
      await page.getByRole('button', { name: /^More actions/ }).tap();
      await page.getByRole('menuitem', { name: 'Change stage or finish' }).tap();
      await page.waitForTimeout(150);
      expect(s.writes).toEqual([]);
      await page.getByRole('menuitem', { name: 'Screening' }).tap();
      await expect(page.getByRole('button', { name: 'Stage: Screening. Change' })).toBeVisible();
      await page.waitForTimeout(400);
      expect(s.writes).toEqual([{ method: 'PATCH', path: '/api/jobs/1/status' }]);
    });

    test(`${size}: a tap on the dimmed page closes the sheet and not the job`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const s = await one(page, {});
      const cdp = await page.context().newCDPSession(page);
      const held = async (x: number, y: number, hold: number) => {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await page.waitForTimeout(hold);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      };
      for (const opener of [/^More actions/, /^Snooze$/]) {
        const back = (await page.locator('[data-job-view]').getByRole('button', { name: 'Inbox' }).boundingBox())!;
        await page.getByRole('button', { name: opener }).tap();
        const sheet = page.getByRole(opener.source.startsWith('^More') ? 'menu' : 'dialog', opener.source.startsWith('^More') ? {} : { name: /^Snooze .* for$/ });
        await expect(sheet).toBeVisible();
        await atRest(sheet);
        const at = { x: back.x + back.width / 2, y: back.y + back.height / 2 };
        // On its side the Snooze sheet is as tall as the screen: there is no dimmed page to tap.
        if ((await sheet.boundingBox())!.y <= at.y) { await page.keyboard.press('Escape'); await expect(sheet).toHaveCount(0); continue; }
        await held(at.x, at.y, 90);
        await expect(sheet).toHaveCount(0);
        await page.waitForTimeout(400);
        await expect(page.getByRole('toolbar', { name: 'Actions for Acme' })).toBeVisible();
      }
      expect(s.writes).toEqual([]);
    });
  }

  // What the menu lies beside must not get the finger's click: the menu stays until it has taken it. Each target is one that acts.
  const RESEARCH = { client: { name: 'Acme', how: 'post' }, sinceRead: true, refreshing: false, pay: null, research: { name: 'Acme', researchedAt: '2026-12-01T10:00:00.000Z', keptUntil: '2027-01-01T10:00:00.000Z', stale: false, forJob: null, own: true, old: false, summaries: null, facts: [] } };
  const FULL = { companyResearch: RESEARCH, parse: { companyName: 'Acme', positionTitle: 'Engineer', location: 'Berlin', workMode: 'Remote', salary: null, technologies: [], description: 'x', benefits: [], companyClaims: [], postedBy: [] }, scoreDetail: { score: 7, rationale: 'Fits.', strengths: [], gaps: [], dealbreakersHit: [], breakdown: { skills: 7, level: 7, location: 7, pay: 7, bonus_equity: 7, culture: 7 } } };
  for (const [size, width, height] of PHONES) {
    for (const opener of [/^More actions/, /^Stage/]) {
      for (const target of ['Refresh', 'Close', 'Edit scores']) {
        test(`${size}: a held tap beside the ${opener.source} menu, over ${target}, closes the menu and presses nothing`, async ({ page }) => {
          await page.setViewportSize({ width, height });
          const s = await one(page, { status: 'applied', followUpOn: '2030-01-01' }, { detailed: FULL });
          if (target === 'Refresh') await page.getByRole('tab', { name: /^Company/ }).tap();
          // An open menu hides the rest from roles. The job is a page of the Board's here: its way out reads Board.
          const button = target === 'Close' ? page.locator('[data-job-view]').getByRole('button', { name: 'Board', exact: true, includeHidden: true }) : page.getByRole('button', { name: target, exact: true, includeHidden: true });
          if (target !== 'Close') await button.evaluate((e) => e.scrollIntoView({ block: 'start' }));
          const touch = await finger(page);
          const menu = page.getByRole('menu');
          const url = page.url();
          for (const hold of [0, 90, 250]) {
            const b = (await button.boundingBox())!;
            await page.getByRole('button', { name: opener }).tap();
            await expect(menu).toBeVisible();
            await atRest(menu);
            // Under the sheet there is nothing to tap beside it.
            const top = (await menu.boundingBox())!.y;
            if (top <= b.y + b.height / 2) { await page.keyboard.press('Escape'); await expect(menu).toHaveCount(0); return test.skip(true, 'the sheet covers the target'); }
            await touch(button, hold);
            await expect(menu).toHaveCount(0);
            await page.waitForTimeout(400);
            expect(s.writes.filter((w) => !w.path.endsWith('/viewed')), `held ${hold} ms`).toEqual([]);
            expect(page.url(), `held ${hold} ms`).toBe(url);
            await expect(page.getByRole('toolbar', { name: 'Actions for Acme' })).toBeVisible();
            await expect(page.getByRole('slider')).toHaveCount(0);
          }
          await button.tap(); // the menu gone, the same button works
          if (target === 'Refresh') await expect.poll(() => s.writes.some((w) => w.path.endsWith('/run'))).toBe(true);
          else if (target === 'Close') await expect(page.getByRole('toolbar', { name: 'Actions for Acme' })).toHaveCount(0);
          else await expect(page.getByRole('slider').first()).toBeVisible();
        });
      }
    }
  }

  test('the bar\'s buttons are white like the card, all but the filled one; a note in the timeline never says "duplicate"', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await one(page, { status: 'done', outcome: 'Abandoned', ended: 'passed', sameCopy: true }, { detailed: { timeline: [{ fromStatus: 'initialized', toStatus: 'done', outcome: 'Abandoned', note: 'duplicate', at: '2026-11-01T10:00:00.000Z' }] } });
    for (const b of await page.getByRole('toolbar').locator('[data-variant="outline"]').all()) await expect(b).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await page.getByRole('tab', { name: /^Progress/ }).tap();
    await expect(page.locator('[data-job-scroll] li').filter({ hasText: 'Same job as another' })).toBeVisible();
    await expect(page.locator('[data-job-scroll]')).not.toContainText('duplicate');
  });

  test('the header: the score is 36px high and an unnamed client is in the text colour', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await one(page, { company: 'Client not named', companySource: 'notNamed', via: ['Ladders'] });
    expect((await page.locator('[data-job-view] [data-testid="score"]').boundingBox())!.height).toBe(36);
    const line = page.locator('[data-slot="job-subtitle"]');
    expect(await line.locator('span').first().evaluate((e) => getComputedStyle(e).color)).toBe(await line.evaluate((e) => getComputedStyle(e.closest('[data-job-view]')!).color));
  });

  test('on its side, Snooze is a sheet with 44px rows, as the other menus are', async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await one(page, {});
    await page.getByRole('button', { name: /^Snooze/ }).last().tap();
    const sheet = page.getByRole('dialog', { name: /^Snooze .* for$/ });
    await expect(sheet).toBeVisible();
    await atRest(sheet);
    const rows = await Promise.all((await sheet.getByRole('button').all()).map(async (b) => Math.round((await b.boundingBox())!.height)));
    expect(rows.length).toBe(7);
    expect(Math.min(...rows)).toBeGreaterThanOrEqual(44);
    const b = (await sheet.boundingBox())!;
    expect([Math.round(b.x), Math.round(b.width), Math.round(b.y + b.height)]).toEqual([0, 844, 390]);
  });

  test('"See the limit" keeps a 44px target and stays beside its icon', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const j = job(1, 'Acme', { status: 'done', outcome: 'Abandoned', appMoved: true, score: 2 });
    await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/jobs') return route.fulfill({ json: { jobs: [j], noProfile: false, line: 5, rejected: [{ jobId: 1, eventId: 5, score: 2, below: 5, refresh: false, at: '2026-11-01T10:00:00.000Z' }] } });
      if (path === '/api/jobs/1') return route.fulfill({ json: detail(j) });
      if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
      if (path === '/api/apply') return route.fulfill({ json: { enabled: false, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
      return route.fulfill({ json: [] });
    });
    await page.goto('/?job=1');
    const link = page.getByRole('button', { name: 'See the limit' });
    await expect(link).toBeVisible();
    const box = await link.evaluate((e) => {
      const note = e.closest('p')!.parentElement!;
      const top = (x: Element) => x.getBoundingClientRect().top;
      return { gap: top(note.querySelector('p')!) - top(note.querySelector('svg')!), note: note.getBoundingClientRect().height, target: e.getBoundingClientRect().height + 2 * parseFloat(getComputedStyle(e, '::after').top) * -1 };
    });
    expect(Math.abs(box.gap)).toBeLessThanOrEqual(4);
    expect(box.note).toBeLessThan(64);
    expect(box.target).toBeGreaterThanOrEqual(44);
  });
});

test('on a desktop, a press on Stage dragged to an item and let go picks it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const s = await one(page, { status: 'applied' });
  await page.getByRole('button', { name: /^Stage/ }).hover();
  await page.mouse.down();
  await expect(page.locator('[data-just-opened]')).toHaveCount(0); // read before picked: a menu just opened takes nothing
  await page.getByRole('menuitem', { name: 'Screening' }).hover();
  await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Stage: Screening. Change' })).toBeVisible();
  expect(s.writes).toHaveLength(1);
});

// The "Not the company?" box open, at the narrowest phone with text twice the size: nothing scrolls sideways.
test('at 320px with 200% text the open "Not the company?" box does not make the job scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const summaries = Object.fromEntries(['culture', 'company_products', 'career_growth', 'work_life_balance', 'leadership', 'values'].map((k) => [k, null]));
  const companyResearch = { client: null, why: null, research: { name: 'Datadog', researchedAt: '2026-11-19T12:00:00.000Z', keptUntil: '2030-01-01T00:00:00.000Z', stale: false, forJob: null, own: true, old: false, summaries, facts: [] }, pay: null, refreshError: null, sinceRead: true };
  await one(page, {}, { detailed: { companyResearch } });
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await page.getByRole('tab', { name: /^Company/ }).click();
  const scroll = page.locator('[data-job-scroll]');
  const over = () => scroll.evaluate((e) => e.scrollWidth - e.clientWidth);
  await page.getByRole('button', { name: 'Not the company?' }).click();
  await expect(page.getByRole('textbox', { name: 'Company name' })).toBeVisible();
  expect(await over()).toBeLessThanOrEqual(0);
});

for (const colorScheme of ['light', 'dark'] as const) test(`${colorScheme}: the tabs that are not selected read at 4.5:1 or more; in the light, boxes are light grey and small buttons white`, async ({ page }) => {
  await page.emulateMedia({ colorScheme });
  await page.setViewportSize({ width: 1280, height: 800 });
  const companyResearch = { client: { name: 'Depot', how: 'search', sure: 'low' }, why: null, research: null, pay: null, refreshError: null, sinceRead: true };
  await one(page, {}, { detailed: { companyResearch } });
  expect(await contrast(page.getByRole('tablist', { name: 'About this job' }).locator('[role="tab"][data-state="inactive"]'))).toBeGreaterThanOrEqual(4.5);
  if (colorScheme === 'dark') return;
  await page.getByRole('tab', { name: /^Company/ }).click();
  const box = page.getByTestId('chain');
  const ground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(ground).not.toBe('rgb(255, 255, 255)');
  await expect(box).toHaveCSS('background-color', ground);
  await expect(box.getByRole('button', { name: 'Not the company?' })).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});
