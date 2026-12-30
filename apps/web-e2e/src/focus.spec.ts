import { expect, test, type Locator, type Page } from '@playwright/test';
import { detail, frames, job, jobBox, stay, barReady, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Where focus lands after a panel, dialog or row control goes away: only a real browser shows it (keypress clicks, removal, Radix).
// The API is answered here, not by the shared e2e server: the other specs count the jobs on screen.
async function serve(page: Page, jobs: ReturnType<typeof job>[], rejectAfterMs = 0) {
  const before = new Map<number, ReturnType<typeof job>>();
  // A predicate, not '**/api/**': the dev server serves the app's own src/api/*.ts modules under that glob.
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } }); // the shell polls it
    if (path === '/api/profile') return route.fulfill({ json: { apply: { basicsConfirmed: true } } });
    // Apply for me queues the jobs: they leave the Inbox list.
    if (path === '/api/apply' && req.method() === 'POST') {
      const ids = (req.postDataJSON() as { ids: number[] }).ids;
      for (const id of ids) jobs[jobs.findIndex((j) => j.id === id)] = { ...jobs.find((j) => j.id === id)!, applying: { state: 'queued', runId: 100 + id } } as never;
      return route.fulfill({ json: { queued: ids.map((id) => ({ jobId: id, runId: 100 + id })), skipped: [] } });
    }
    // A run with no detail: the run panel shows nothing (answering {} crashes it).
    if (path.startsWith('/api/apply/runs/')) return route.fulfill({ status: 404, json: { message: 'Not found' } });
    // The Applying tab's summary: nothing applying (the top bar reads its queue).
    if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    const id = Number(path.split('/')[3]);
    const body = req.postDataJSON() as Record<string, unknown> | null;
    if (path === '/api/jobs' && req.method() === 'GET') return route.fulfill({ json: { jobs, noProfile: false, rejected: [], line: 5 } });
    // Add jobs: every link is a duplicate of the second job.
    if (path === '/api/jobs') return route.fulfill({ json: { created: [], new: [], duplicates: [{ url: jobs[1].url, id: jobs[1].id, status: 'ingested' }], archived: [], invalid: [], repeatedInBatch: [] } });
    if (/^\/api\/jobs\/\d+\/runs$/.test(path)) return route.fulfill({ json: [] });
    // rejectAfterMs > 0: the server refuses every status change after that delay, leaving `jobs` as it was.
    if (rejectAfterMs && /^\/api\/jobs\/\d+\/status$/.test(path) && req.method() === 'PATCH') {
      await new Promise((r) => setTimeout(r, rejectAfterMs));
      return route.fulfill({ status: 400, json: { message: 'Cannot move there' } });
    }
    if (/^\/api\/jobs\/\d+(\/status)?$/.test(path) && req.method() === 'PATCH') {
      const i = jobs.findIndex((j) => j.id === id);
      before.set(id, jobs[i]);
      jobs[i] = { ...jobs[i], ...body };
      return route.fulfill({ json: { eventId: 1 } });
    }
    if (/^\/api\/jobs\/\d+\/status\/note$/.test(path)) return route.fulfill({ json: detail(jobs.find((j) => j.id === id)!) });
    if (/^\/api\/jobs\/\d+\/status\/undo$/.test(path)) {
      jobs[jobs.findIndex((j) => j.id === id)] = before.get(id)!;
      return route.fulfill({ json: {} });
    }
    if (/^\/api\/jobs\/\d+$/.test(path)) return route.fulfill({ json: detail(jobs.find((j) => j.id === id)!) });
    return route.fulfill({ json: {} });
  });
}

const active = (page: Page) => page.evaluate(() => {
  const a = document.activeElement;
  return a === document.body ? 'body' : `${a?.tagName} ${(a?.getAttribute('aria-label') ?? a?.textContent ?? '').trim().slice(0, 40)}`;
});
/** Focus is on `el` (never <body>), once the closing animation has run. */
async function expectFocus(page: Page, el: ReturnType<Page['locator']>) {
  await expect(el).toBeFocused();
  expect(await active(page)).not.toBe('body');
}

test.describe('focus returns', () => {
  test.beforeEach(({ page }) => page.setViewportSize({ width: 1280, height: 800 }));

  test('after a reason saved with Enter, a second Enter does nothing to the next job: focus is on its heading', async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
    const writes: string[] = [];
    page.on('request', (r) => { if (r.method() !== 'GET' && !r.url().includes('/viewed')) writes.push(new URL(r.url()).pathname); });
    await page.goto('/?job=1');
    await jobBox(page).getByRole('button', { name: 'Pass', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('toolbar', { name: 'Actions for Beta' })).toBeVisible();
    await barReady(page);
    await page.keyboard.press('r');
    const box = page.getByRole('textbox', { name: 'Reason' });
    await expect(box).toBeFocused();
    await page.keyboard.type('Too junior');
    await page.keyboard.press('Enter');
    await expect(box).toHaveCount(0);
    await expectFocus(page, jobBox(page).getByRole('heading', { name: 'Engineer' }));
    const before = writes.length;
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    expect(writes.slice(before)).toEqual([]);
  });

  test('a message timing out never takes the search box away from someone typing in it', async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta'), job(3, 'Cyan')]);
    await page.goto('/');
    const card = (name: string) => page.getByRole('article').filter({ hasText: name });
    await card('Acme').getByRole('button', { name: /^Pass/ }).click();
    await expect(card('Acme')).toHaveCount(0);
    await page.waitForTimeout(400); // past a double click
    await card('Beta').getByRole('button', { name: /^Pass/ }).click();
    await expect(card('Beta')).toHaveCount(0);
    await barReady(page);
    await page.getByRole('button', { name: 'Undo' }).click(); // the newest pass
    await expect(card('Beta')).toBeFocused();
    const find = page.getByLabel('Find a job');
    await find.click();
    await page.keyboard.type('  '); // blank: the list stays on the page
    await page.waitForTimeout(11_000); // past the message's own time: it waits while the box is typed in
    await expect(find).toBeFocused();
    await expect(page.locator('[data-message-bar]')).toHaveCount(1);
    await find.blur();
    await expect(page.locator('[data-message-bar]')).toHaveCount(0, { timeout: 2000 });
  });

  test('after several Undos focus is on the row of the job that came back, not on another job\'s Pass', async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta'), job(3, 'Cyan'), job(4, 'Dune')]);
    await page.goto('/');
    const card = (name: string) => page.getByRole('article').filter({ hasText: name });
    for (const name of ['Acme', 'Beta']) {
      await card(name).getByRole('button', { name: /^Pass/ }).click();
      await expect(card(name)).toHaveCount(0);
      await page.waitForTimeout(400); // past a double click
    }
    for (const name of ['Beta', 'Acme']) {
      await barReady(page);
      await page.getByRole('button', { name: 'Undo' }).click(); // newest first
      await expect(card(name)).toBeFocused();
      await page.waitForTimeout(700); // the message has changed to what came back
      await expect(card(name)).toBeFocused();
    }
  });

  test('the job beside the list: Escape keeps it, Back closes it and focuses its row', async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
    await page.goto('/');
    const card = page.getByRole('article').filter({ hasText: 'Acme' });
    await card.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('toolbar', { name: 'Actions for Acme' })).toBeVisible();
    await expect(page.getByRole('menu')).toHaveCount(0); // Enter opened the job, and pressed nothing in it
    await expect(jobBox(page).getByRole('heading', { name: 'Engineer' })).toBeFocused();
    await page.keyboard.press('Escape');
    await frames(page);
    await expect(page).toHaveURL('/?job=1');
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Pick a job' })).toBeVisible();
    await expectFocus(page, card);
  });

  test('Pass hands focus to the next row, the last one to the heading', async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
    await page.goto('/');
    const card = (name: string) => page.getByRole('article').filter({ hasText: name });
    await card('Acme').getByRole('button', { name: /^Pass/ }).focus();
    await page.keyboard.press('Enter');
    await expectFocus(page, card('Beta'));
    await page.waitForTimeout(400); // past a double press
    await card('Beta').getByRole('button', { name: /^Pass/ }).focus();
    await page.keyboard.press('Enter');
    await expectFocus(page, page.getByRole('heading', { name: 'Every job has a decision' }));
  });

  test('in the panel: the stage menu and the "..." menu return focus to their buttons', async ({ page }) => {
    await serve(page, [job(1, 'Acme', { status: 'applied', followUpOn: '2099-12-02' })]);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Board' }).click();
    await page.getByRole('article').filter({ hasText: 'Acme' }).click();
    const stage = page.getByRole('button', { name: 'Stage: Applied. Change' });
    for (const how of ['mouse', 'keyboard']) await test.step(how, async () => {
      if (how === 'mouse') await stage.click();
      else { await stage.focus(); await page.keyboard.press('Enter'); await expect(page.getByRole('menuitem', { name: 'Screening' })).toBeFocused(); }
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expectFocus(page, stage);
    });
    const more = page.getByRole('button', { name: /^More actions/ });
    await more.focus();
    await page.keyboard.press('Enter');
    const follow = page.getByRole('menuitem', { name: /^Follow up / });
    await follow.focus();
    await page.keyboard.press('Enter');
    const none = page.getByRole('menuitem', { name: 'No follow-up' });
    await none.focus();
    await page.keyboard.press('Enter');
    await expectFocus(page, more);
  });

  test('a keyboard drop on the Board keeps focus on the moved card', async ({ page }) => {
    const jobs = [job(1, 'Acme', { status: 'applied' })];
    await serve(page, jobs);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Board' }).click();
    await liftTo(page, 'Screening');
    await expect(page.locator('[aria-hidden="true"] article')).toHaveCount(1); // lifted: the drag overlay shows a copy of the card
    await page.keyboard.press('Space');
    await expect.poll(() => jobs[0].status).toBe('screening');
    await expectFocus(page, page.getByRole('region', { name: 'Screening' }).getByRole('article'));
  });

  /** Lift `card` (by default the one in Applied) and ArrowRight until `column` is the drop target; the caller presses Space to drop. */
  async function liftTo(page: Page, column: string, card: Locator = page.getByRole('region', { name: 'Applied' }).getByRole('article')) {
    await card.focus();
    await page.keyboard.press('Space');
    // dnd-kit adds its keydown listener in a setTimeout(0) after the drag starts; wait one zero-delay timer.
    await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
    const target = page.getByRole('region', { name: column });
    // A press is a whole column, and its mark is drawn a frame later: wait for it before the next.
    for (let i = 0; i < 6 && !/outline-dashed/.test((await target.getAttribute('class')) ?? ''); i++) { await page.keyboard.press('ArrowRight'); await frames(page); }
    await expect(target).toHaveClass(/outline-dashed/);
  }
  const inApplied = (page: Page) => page.getByRole('region', { name: 'Applied' }).getByRole('article');

  // The card leaves Applied ~115 ms after Space, then the delayed rejection puts it back 20-100 ms later; polling toHaveCount(0) misses that window, so an in-page observer latches the moment Applied empties.
  async function dropAndExpectRolledBack(page: Page) {
    await page.evaluate(() => {
      const sel = 'section[aria-label="Applied"] article';
      if (!document.querySelector(sel)) throw new Error('no card in Applied before the drop');
      const w = window as unknown as { __appliedEmptied: boolean };
      w.__appliedEmptied = false;
      new MutationObserver(() => { if (!document.querySelector(sel)) w.__appliedEmptied = true; }).observe(document.body, { subtree: true, childList: true });
    });
    await page.keyboard.press('Space');
    await expect.poll(() => page.evaluate(() => (window as unknown as { __appliedEmptied: boolean }).__appliedEmptied)).toBe(true);
    await expect(inApplied(page)).toHaveCount(1);
    await expectFocus(page, inApplied(page));
  }

  test('a keyboard drop the server rejects after 80 ms puts focus back on the card in Applied', async ({ page }) => {
    await serve(page, [job(1, 'Acme', { status: 'applied' })], 80);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Board' }).click();
    await liftTo(page, 'Screening');
    await dropAndExpectRolledBack(page);
  });

  test('a keyboard drop the server rejects into a column the user folded: focus goes from its strip to the card in Applied', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('jh.boardFolded', '{"screening":true}'));
    await serve(page, [job(1, 'Acme', { status: 'applied' })], 80);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Board' }).click();
    await liftTo(page, 'Screening');
    await dropAndExpectRolledBack(page);
  });

  test('a keyboard drop to Finished asks how it ended, then moves focus to the card beside the one that left', async ({ page }) => {
    const jobs = [job(1, 'Acme', { status: 'applied' }), job(2, 'Beta', { status: 'applied' })];
    await serve(page, jobs);
    await page.goto('/?tab=board');
    const first = page.locator('article[data-job-id="1"]');
    await liftToFinished(page, first);
    await page.keyboard.press('Space');
    await expectFocus(page, page.getByRole('button', { name: 'Keep it where it is' }));
    await page.getByRole('button', { name: 'No reply' }).click();
    await expect.poll(() => jobs[0].status).toBe('done');
    await expectFocus(page, page.locator('article[data-job-id="2"]'));
  });

  /** Lift `card`, up to the targets above the columns, and right to Finished; the caller presses Space to drop. */
  async function liftToFinished(page: Page, card: Locator) {
    await card.focus();
    await page.keyboard.press('Space');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
    await page.keyboard.press('ArrowUp');
    await frames(page);
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('[data-status="done"]')).toHaveClass(/outline-dashed/);
  }

  test('at 1280, ArrowRight goes a column a press to Negotiation; up reaches Snooze and Finished; a drop on Snooze asks the time', async ({ page }) => {
    const jobs = [job(1, 'Acme', { status: 'applied' })];
    await serve(page, jobs);
    await page.goto('/?tab=board');
    await page.getByRole('region', { name: 'Applied' }).getByRole('article').focus();
    await page.keyboard.press('Space');
    // dnd-kit's keyboard sensor adds its keydown listener in a setTimeout(0) after the drag starts; presses sent before it runs are
    // dropped, so wait for one zero-delay timer, which runs after the sensor's.
    await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
    const target = () => page.evaluate(() => { const e = document.querySelector('[data-status].outline-dashed, section.outline-dashed'); return e?.getAttribute('aria-label') ?? e?.getAttribute('data-status'); });
    const said = page.locator('[id^="DndLiveRegion"]');
    for (const column of ['Screening', 'Interviewing', 'Offered', 'Negotiation', 'Negotiation']) {
      await page.keyboard.press('ArrowRight');
      await expect.poll(target).toBe(column);
    }
    await expect(said).toContainText('Acme is over Negotiation.');
    await page.keyboard.press('ArrowUp');
    await expect.poll(target).toBe('done');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(target).toBe('snoozed');
    await page.keyboard.press('ArrowDown');
    await expect.poll(target).toBe('Offered'); // the column under Snooze
    await page.keyboard.press('ArrowUp');
    // ArrowLeft goes from the target the card is on: sent before ArrowUp has landed, it walks the columns instead.
    await expect.poll(target).toMatch(/^(done|snoozed)$/);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(target).toBe('snoozed');
    await page.keyboard.press('Space');
    await expect(page.getByRole('menu', { name: 'Snooze Acme for' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expectFocus(page, page.getByRole('region', { name: 'Applied' }).getByRole('article'));
  });

  test.describe('at 360 by touch', () => {
    test.use({ hasTouch: true });
    test('at 360 the panel returns focus to the card that opened it', async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 700 });
      await serve(page, [job(1, 'Acme')]);
      await page.goto('/');
      const card = page.getByRole('article').filter({ hasText: 'Acme' });
      await card.focus();
      await page.keyboard.press('Enter');
      await page.locator('[data-job-view]').getByRole('button', { name: 'Inbox' }).tap();
      await expectFocus(page, card);
    });

    test("at 360 a card the stage menu moved out of the picked column hands focus to that column's chip", async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 700 });
      await stay(page);
      await serve(page, [job(1, 'Acme', { status: 'applied' })]);
      await page.goto('/');
      await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Board' }).tap();
      const chip = page.getByRole('button', { name: /^Applied/ });
      await chip.tap();
      await page.getByRole('article').filter({ hasText: 'Acme' }).focus();
      await page.keyboard.press('Enter');
      await page.getByRole('button', { name: 'Stage: Applied. Change' }).focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('menuitem', { name: 'Screening' })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('button', { name: 'Stage: Screening. Change' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expectFocus(page, chip);
    });
  });

  test("a job opened by Add jobs' duplicate Open hands focus to its row on Back", async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
    await page.goto('/');
    await page.getByRole('button', { name: 'Add jobs' }).first().click();
    await page.getByLabel('Job links').fill('https://example.com/focus/2');
    await page.getByRole('button', { name: 'Check 1 link' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Open' }).click();
    await expect(page.getByRole('toolbar', { name: 'Actions for Beta' })).toBeVisible();
    await page.goBack();
    await expectFocus(page, page.getByRole('article').filter({ hasText: 'Beta' }));
  });

  // Checked a moment after the message has changed, so that a focus something then takes away fails.
  const afterToasts = async (page: Page) => {
    await expect(page.locator('[data-message-bar]')).not.toContainText(/Archived|Follow up with/);
    await page.waitForTimeout(300);
  };
  const undo = async (page: Page, text: string, how: string) => {
    const b = page.locator('[data-message-bar]').filter({ hasText: text }).getByRole('button', { name: 'Undo' });
    if (how === 'keyboard') { await b.focus(); await page.keyboard.press('Enter'); } else { await b.waitFor(); await barReady(page); await b.click(); }
  };

  for (const how of ['mouse', 'keyboard']) {
    test(`Archive's Undo (${how}) focuses the restored card, not the heading the toast hands focus back to`, async ({ page }) => {
      await stay(page);
      await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
      await page.goto('/');
      const card = page.getByRole('article').filter({ hasText: 'Acme' });
      if (how === 'keyboard') { await card.focus(); await page.keyboard.press('Enter'); } else await card.click();
      // Archive is behind ⋯, in a Portal'd menu: the keyboard arm opens it (its first item focused) and goes to its last item, Archive.
      // Radix moves focus on a key behind a timer, so every press waits the two frames.
      const more = page.getByRole('button', { name: /^More actions/ });
      const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
      if (how === 'keyboard') {
        await more.focus(); await page.keyboard.press('Enter'); await frames(page);
        await page.keyboard.press('End'); await frames(page);
        await expect(archive).toBeFocused();
        await page.keyboard.press('Enter');
      } else { await more.click(); await archive.click(); }
      await expect(card).toHaveCount(0);
      await expectFocus(page, page.getByRole('article').filter({ hasText: 'Beta' })); // the row now in its place
      await undo(page, 'Archived Acme · Engineer.', how);
      await expect(card).toBeVisible();
      await afterToasts(page);
      await expectFocus(page, card);
    });

    test(`the follow-up bell's Undo (${how}) focuses the job's row again`, async ({ page }) => {
      const today = new Date().toLocaleDateString('en-CA');
      await serve(page, [job(1, 'Acme'), job(2, 'Beta', { status: 'applied', followUpOn: today })]);
      await page.goto('/?list=follow');
      const row = page.getByRole('article').filter({ hasText: 'Beta' });
      await row.getByRole('button', { name: 'Follow up with Beta' }).click();
      await page.getByRole('menuitem', { name: /^In 1 week/ }).click();
      await expect(row).toHaveCount(0);
      await undo(page, 'Follow up with Beta on', how);
      await expect(row).toBeVisible();
      await afterToasts(page);
      await expectFocus(page, row);
    });
  }

  // Under "close" the Undo is the only thing on screen that reopens the panel, so only a real browser shows whether the panel keeps focus.
  for (const [move, how] of [['Archive', 'mouse'], ['Archive', 'keyboard'], ['Snooze', 'mouse'], ['Status', 'mouse']]) {
    test(`under close, the panel the ${move} Undo (${how}) reopens takes and keeps focus`, async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('jh.afterMove', '"close"'));
      const jobs = [job(1, 'Acme'), job(2, 'Beta')];
      await serve(page, jobs);
      // The shared server answers a status change with no eventId, which would leave the toast without Undo.
      await page.route((u) => u.pathname.startsWith('/api/jobs/1/status'), (route) => {
        jobs[0] = { ...jobs[0], status: route.request().method() === 'PATCH' ? (route.request().postDataJSON() as { status: string }).status : 'ingested' };
        return route.fulfill({ json: { eventId: 7 } });
      });
      await page.goto('/');
      await page.getByRole('article').filter({ hasText: 'Acme' }).click();
      const sheet = jobBox(page);
      if (move === 'Archive') {
        await page.getByRole('button', { name: /^More actions/ }).click();
        await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
      } else if (move === 'Snooze') {
        await sheet.getByRole('button', { name: /^Snooze for / }).click();
      } else {
        await sheet.getByRole('button', { name: /^More actions/ }).click();
        await page.getByRole('menuitem', { name: 'Change stage or finish' }).click();
        await page.getByRole('menuitem', { name: 'Applied' }).click();
      }
      await expect(page.locator('[data-job-view]')).toHaveCount(0);
      await undo(page, 'Acme', how);
      await expect(sheet).toBeVisible();
      await afterToasts(page);
      const inPanel = () => page.evaluate(() => !!document.activeElement?.closest('[data-job-host], [data-slot="sheet-content"]'));
      expect(await inPanel(), `focus is in the panel, not on ${await active(page)}`).toBe(true);
      await page.keyboard.press('Tab');
      await frames(page);
      expect(await inPanel(), `after Tab focus is in the panel, not on ${await active(page)}`).toBe(true);
    });
  }

  // Keyboard moves still out on the Board. The server here answers each PATCH through `patch` (its status code) and each list GET after `getDelay` ms.
  type Board = { jobs: ReturnType<typeof job>[]; getDelay: number; patch: (id: number, status: string) => Promise<number> };
  // Returns what has completed: `answered[id]` = job `id`'s PATCHes answered; `refreshed[id]` = list GETs sent after the last of them, and fully served.
  async function serveBoard(page: Page, s: Board) {
    const refreshed: Record<number, number> = {};
    const answered: Record<number, number> = {};
    await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
      if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
      if (path === '/api/jobs' && req.method() === 'GET') {
        const snap = JSON.parse(JSON.stringify(s.jobs)); // the server's state when the request arrived
        const after = Object.entries(answered);
        await new Promise((r) => setTimeout(r, s.getDelay));
        await route.fulfill({ json: { jobs: snap, noProfile: false, rejected: [], line: 5 } }).catch(() => undefined);
        for (const [id, n] of after) if (answered[Number(id)] === n) refreshed[Number(id)] = (refreshed[Number(id)] ?? 0) + 1;
        return;
      }
      const m = /^\/api\/jobs\/(\d+)\/status$/.exec(path);
      if (m && req.method() === 'PATCH') {
        const id = Number(m[1]);
        const { status } = req.postDataJSON() as { status: string };
        const code = await s.patch(id, status);
        if (code === 200) s.jobs = s.jobs.map((j) => (j.id === id ? { ...j, status } : j));
        await route.fulfill(code === 200 ? { json: {} } : { status: 400, json: { message: 'Cannot move there' } });
        answered[id] = (answered[id] ?? 0) + 1;
        refreshed[id] = 0;
        return;
      }
      return route.fulfill({ json: {} });
    });
    return { refreshed, answered };
  }
  /** Job `id`'s last PATCH has been answered and a list read that began after it has been served, then two frames for the page to paint it. */
  async function settled(page: Page, refreshed: Record<number, number>, id: number) {
    await expect.poll(() => refreshed[id] ?? 0).toBeGreaterThan(0);
    await frames(page);
  }
  // The columns a job's card shows in, frame by frame, as "applied>screening".
  const watchCols = (page: Page, id: number) => page.evaluate((id) => {
    const w = window as unknown as { cols: string[] };
    w.cols = [];
    const look = () => {
      const c = document.querySelector(`[data-status] article[data-job-id="${id}"]`)?.closest('[data-status]')?.getAttribute('data-status') ?? 'none';
      if (w.cols[w.cols.length - 1] !== c) w.cols.push(c);
      requestAnimationFrame(look);
    };
    look();
  }, id);
  const colSeq = (page: Page) => page.evaluate(() => (window as unknown as { cols: string[] }).cols.join('>'));
  const cardIn = (page: Page, status: string, id: number) => page.locator(`[data-status="${status}"] article[data-job-id="${id}"]`);
  /** Drop job `id`'s card from column `from` (a status) on the column labelled `to`, by keyboard. */
  async function keyMove(page: Page, from: string, id: number, to: string) {
    await liftTo(page, to, cardIn(page, from, id));
    await page.keyboard.press('Space');
  }

  test('a card moved by keyboard keeps its column and focus while another move lands', async ({ page }) => {
    let second: () => void = () => undefined;
    const secondIn = new Promise<void>((r) => { second = r; });
    const { refreshed } = await serveBoard(page, {
      jobs: [job(1, 'Acme', { status: 'applied' }), job(2, 'Beta', { status: 'applied' })],
      getDelay: 0,
      patch: async (id) => {
        if (id === 1) { await secondIn; await new Promise((r) => setTimeout(r, 50)); return 200; } // lands once move 2 is sent
        second();
        await new Promise((r) => setTimeout(r, 1500));
        return 200;
      },
    });
    await page.goto('/');
    await page.getByRole('tab', { name: 'Board' }).click();
    await keyMove(page, 'applied', 1, 'Screening');
    await expect(cardIn(page, 'screening', 1)).toBeFocused();
    await watchCols(page, 2);
    await keyMove(page, 'applied', 2, 'Screening');
    await settled(page, refreshed, 1); // move 1 has landed and its refresh has come back; move 2 still out
    await expect(cardIn(page, 'screening', 2)).toBeFocused();
    expect(await colSeq(page)).toBe('applied>screening');
    await settled(page, refreshed, 2); // move 2 lands and its refresh comes back
    await expect(cardIn(page, 'screening', 2)).toBeFocused();
    expect(await colSeq(page)).toBe('applied>screening');
  });

  test('a card moved twice and refused twice goes straight back with focus', async ({ page }) => {
    let made: () => void = () => undefined;
    const secondMade = new Promise<void>((r) => { made = r; });
    const s: Board = {
      jobs: [job(1, 'Acme', { status: 'applied' })],
      getDelay: 0,
      patch: async (_id, status) => {
        // Moves of one job run one at a time: the first is refused only once the second has been made, however slow the machine.
        if (status === 'screening') { await secondMade; return 400; }
        s.getDelay = 600; // refreshes now come back slowly
        await new Promise((r) => setTimeout(r, 150));
        return 400;
      },
    };
    const { refreshed, answered } = await serveBoard(page, s);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Board' }).click();
    await watchCols(page, 1);
    await keyMove(page, 'applied', 1, 'Screening');
    await keyMove(page, 'screening', 1, 'Interviewing');
    await expect(cardIn(page, 'interviewing', 1)).toBeVisible();
    made();
    await expect.poll(() => answered[1] ?? 0).toBe(2); // both refused, one after the other
    await settled(page, refreshed, 1); // and a refresh sent after the second has come back
    expect(await colSeq(page)).toBe('applied>screening>interviewing>applied');
    await expect(cardIn(page, 'applied', 1)).toBeFocused();
  });

  // Inbox: the row a button sat on goes away; focus goes to the row now in its place, else the list's heading.
  const row = (page: Page, company: string) => page.getByRole('article').filter({ hasText: company });
  const passed = async (page: Page, company: string) => {
    await row(page, company).getByRole('button', { name: /^Pass/ }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-message-bar]')).toContainText(`Passed on ${company}.`);
  };

  test("the Pass toast's Undo focuses the restored row", async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
    await page.goto('/');
    await passed(page, 'Acme');
    await expectFocus(page, row(page, 'Beta'));
    await undo(page, 'Passed on Acme.', 'mouse');
    await expect(row(page, 'Acme')).toBeVisible();
    await afterToasts(page);
    await expectFocus(page, row(page, 'Acme'));
  });

  test('Start on selected rows focuses the first row left', async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta'), job(3, 'Gamma')]);
    await page.goto('/');
    await page.getByRole('button', { name: 'Select' }).click();
    await page.waitForTimeout(800); // no row takes a press just after Select (lib/too-soon)
    for (const n of ['Acme', 'Beta']) await row(page, n).getByRole('checkbox', { name: `Select ${n}` }).check();
    await page.getByRole('button', { name: 'Start 2' }).focus();
    await page.keyboard.press('Enter');
    await expect(row(page, 'Acme')).toHaveCount(0);
    await expectFocus(page, row(page, 'Gamma'));
  });
});
