import { expect, test, type Locator, type Page } from '@playwright/test';
import { detail, frames, job } from './support';

// Where focus lands after a panel, dialog or row control goes away: only a real browser shows it (keypress clicks, removal, Radix).
// The API is answered here, not by the shared e2e server: the other specs count the jobs on screen.
async function serve(page: Page, jobs: ReturnType<typeof job>[], rejectAfterMs = 0) {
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
      jobs[i] = { ...jobs[i], ...body };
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

  test('the detail panel returns focus to the card that opened it, by Escape or Close', async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
    await page.goto('/');
    const card = page.getByRole('article').filter({ hasText: 'Acme' });
    for (const close of ['Escape', 'Close']) {
      await card.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('combobox', { name: 'Status' })).toBeVisible();
      await expect(page.getByRole('listbox')).toHaveCount(0); // Enter opened the panel, and not its status menu too
      if (close === 'Escape') await page.keyboard.press('Escape');
      else await page.getByRole('button', { name: 'Close', exact: true }).click();
      await expectFocus(page, card);
    }
  });

  test('the Pass dialog returns focus to Pass; a passed card hands it to the next card, the last one to the heading', async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
    await page.goto('/');
    const card = (name: string) => page.getByRole('article').filter({ hasText: name });
    const pass = card('Acme').getByRole('button', { name: 'Pass' });
    for (const close of ['Keep in Inbox', 'Escape']) {
      await pass.focus();
      await page.keyboard.press('Enter');
      if (close === 'Escape') await page.keyboard.press('Escape');
      else await page.getByRole('button', { name: 'Keep in Inbox' }).click();
      await expectFocus(page, pass);
    }
    await pass.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').getByRole('button', { name: 'Pass' }).click();
    await expectFocus(page, card('Beta'));
    await card('Beta').getByRole('button', { name: 'Pass' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').getByRole('button', { name: 'Pass' }).click();
    await expectFocus(page, page.getByRole('heading', { name: 'Inbox clear' }));
  });

  test('in the panel: the outcome dialog returns focus to the status menu, and follow-up Clear to the date', async ({ page }) => {
    await serve(page, [job(1, 'Acme', { status: 'applied', followUpOn: '2026-12-02' })]);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Board' }).click();
    await page.getByRole('article').filter({ hasText: 'Acme' }).click();
    const status = page.getByRole('combobox', { name: 'Status' });
    for (const how of ['mouse', 'keyboard']) await test.step(how, async () => {
      if (how === 'mouse') {
        await status.click();
        await page.getByRole('option', { name: 'Done' }).click();
      } else {
        await status.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('option', { name: 'Applied' })).toBeFocused(); // the list takes keys once its current choice has focus
        await page.keyboard.press('End');
        await expect(page.getByRole('option', { name: 'Done' })).toBeFocused(); // Done sits last: the menu no longer offers Snoozed
        await page.keyboard.press('Enter');
      }
      await expect(page.getByRole('dialog', { name: /How did/ })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: /How did/ })).toHaveCount(0);
      await expectFocus(page, status);
    });
    const clear = page.getByRole('group', { name: 'Follow up' }).getByRole('button', { name: 'Clear follow-up' });
    await clear.focus();
    await page.keyboard.press('Enter');
    await expectFocus(page, page.getByLabel('Follow-up date'));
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
    for (let i = 0; i < 30 && !/outline-dashed/.test((await target.getAttribute('class')) ?? ''); i++) await page.keyboard.press('ArrowRight');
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

  test('a keyboard drop to Done keeps focus on the card in Done', async ({ page }) => {
    // Done hides cards that have sat there for a while; a fresh statusChangedAt keeps the dropped card on screen.
    const jobs = [job(1, 'Acme', { status: 'applied', statusChangedAt: new Date().toISOString() })];
    await serve(page, jobs);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Board' }).click();
    await liftTo(page, 'Done');
    await page.keyboard.press('Space');
    await page.getByRole('button', { name: 'Move to Done' }).click();
    await expect.poll(() => jobs[0].status).toBe('done');
    await expectFocus(page, page.getByRole('region', { name: 'Done' }).getByRole('article'));
  });

  test('at 1280, 22 ArrowRight presses from Applied move the drop target only rightwards, ending on Done', async ({ page }) => {
    await serve(page, [job(1, 'Acme', { status: 'applied' })]);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Board' }).click();
    await page.getByRole('region', { name: 'Applied' }).getByRole('article').focus();
    await page.keyboard.press('Space');
    // dnd-kit's keyboard sensor adds its keydown listener in a setTimeout(0) after the drag starts; presses sent before it runs are
    // dropped, so wait for one zero-delay timer, which runs after the sensor's.
    await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
    const order = ['Applied', 'Screening', 'Interviewing', 'Offered', 'Negotiation', 'Snoozed', 'Done'];
    const target = () => page.evaluate(() => document.querySelector('section.outline-dashed')?.getAttribute('aria-label'));
    const seen: string[] = [];
    for (let i = 0; i < 22; i++) { await page.keyboard.press('ArrowRight'); seen.push((await target()) ?? ''); }
    await page.keyboard.press('Escape');
    const idx = seen.map((s) => order.indexOf(s));
    expect(idx.every((v, i) => v >= 0 && (i === 0 || v >= idx[i - 1])), seen.join(' > ')).toBe(true);
    expect(seen.at(-1)).toBe('Done');
  });

  test('at 360 the panel returns focus to the card that opened it', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 700 });
    await serve(page, [job(1, 'Acme')]);
    await page.goto('/');
    const card = page.getByRole('article').filter({ hasText: 'Acme' });
    await card.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expectFocus(page, card);
  });

  test("at 360 a card the status menu moved out of the picked column hands focus to that column's chip", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 700 });
    await serve(page, [job(1, 'Acme', { status: 'applied' })]);
    await page.goto('/');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Board' }).click();
    const chip = page.getByRole('button', { name: /^Applied/ });
    await chip.click();
    await page.getByRole('article').filter({ hasText: 'Acme' }).focus();
    await page.keyboard.press('Enter');
    const status = page.getByRole('combobox', { name: 'Status' });
    await status.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('option', { name: 'Applied' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('option', { name: 'Screening' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(status).toHaveText('Screening');
    await page.keyboard.press('Escape');
    await expectFocus(page, chip);
  });

  test("the panel opened from Add jobs' duplicate Open hands focus to the list heading on close", async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
    await page.goto('/');
    await page.getByRole('button', { name: 'Add jobs' }).first().click();
    await page.getByLabel('Job links').fill('https://example.com/focus/2');
    await page.getByRole('button', { name: 'Check 1 link' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Open' }).click();
    await expect(page.getByRole('combobox', { name: 'Status' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expectFocus(page, page.getByRole('heading', { name: 'To decide' }));
  });

  // Sonner hands focus back to what had it before its toast (Archive's own "To decide" heading) once the toast closes: Undo must wait for
  // that and still land on the job it restored. Checked after the toast has gone, so a focus the hand-back then takes away fails.
  const afterToasts = async (page: Page) => {
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
    await page.waitForTimeout(300);
  };
  const undo = async (page: Page, text: string, how: string) => {
    const b = page.locator('[data-sonner-toast]').filter({ hasText: text }).getByRole('button', { name: 'Undo' });
    if (how === 'keyboard') { await b.focus(); await page.keyboard.press('Enter'); } else await b.click();
  };

  for (const how of ['mouse', 'keyboard']) {
    test(`Archive's Undo (${how}) focuses the restored card, not the heading the toast hands focus back to`, async ({ page }) => {
      await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
      await page.goto('/');
      const card = page.getByRole('article').filter({ hasText: 'Acme' });
      if (how === 'keyboard') { await card.focus(); await page.keyboard.press('Enter'); } else await card.click();
      // Archive is behind ⋯ now, in a Portal'd menu: the keyboard arm opens it (its first item focused) and walks down to Archive,
      // the last of the four. Radix moves focus on an arrow behind a timer, so every press waits the two frames. The landing below is unchanged.
      // ponytail: the three arrows are a fixed count because the fixture's job 1 (support.ts: url, byHand false, scoreDetail) holds all four menu actions with Archive last; DetailSheet.spec.tsx:1001-1018 pins the menu order over seven states, Archive last in each.
      // upgrade path: walk the arrows until Archive is focused, if the menu ever grows past one screen or reorders.
      const more = page.getByRole('button', { name: 'More actions' });
      const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
      if (how === 'keyboard') {
        await more.focus(); await page.keyboard.press('Enter'); await frames(page);
        for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowDown'); await frames(page); }
        await page.keyboard.press('Enter');
      } else { await more.click(); await archive.click(); }
      await expect(card).toHaveCount(0);
      await expectFocus(page, page.getByRole('heading', { name: 'To decide' }));
      await undo(page, 'Archived Acme · Engineer.', how);
      await expect(card).toBeVisible();
      await afterToasts(page);
      await expectFocus(page, card);
    });

    test(`Up next's +1 week Undo (${how}) focuses the job's row again`, async ({ page }) => {
      const today = new Date().toLocaleDateString('en-CA');
      await serve(page, [job(1, 'Acme'), job(2, 'Beta', { status: 'applied', followUpOn: today })]);
      await page.goto('/');
      const region = page.getByRole('region', { name: /Up next/ });
      await region.getByRole('button', { name: '+1 week' }).click();
      await expect(region).toHaveCount(0);
      await undo(page, 'Follow-up for Beta · Engineer moved to', how);
      await expect(region).toBeVisible();
      await afterToasts(page);
      await expectFocus(page, region.getByRole('listitem').filter({ hasText: 'Beta' }));
    });
  }

  // Under "close" the Undo is the only thing on screen that reopens the panel: sonner hands focus back to the page behind when the panel
  // takes it from the Undo button, so only a real browser (and the real sonner) shows whether the panel keeps it.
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
      const sheet = page.locator('[data-slot="sheet-content"]');
      if (move === 'Archive') {
        await page.getByRole('button', { name: 'More actions' }).click();
        await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
      } else if (move === 'Snooze') {
        await sheet.getByRole('button', { name: /^Snooze for / }).click();
      } else {
        await sheet.getByRole('combobox', { name: 'Status' }).click();
        await page.getByRole('option', { name: 'Applied' }).click();
      }
      await expect(sheet).toHaveCount(0);
      await undo(page, 'Acme', how);
      await expect(sheet).toBeVisible();
      await afterToasts(page);
      const inPanel = () => page.evaluate(() => !!document.activeElement?.closest('[data-slot="sheet-content"]'));
      expect(await inPanel(), `focus is in the panel, not on ${await active(page)}`).toBe(true);
      await page.keyboard.press('Tab');
      await frames(page);
      expect(await inPanel(), `after Tab focus is in the panel, not on ${await active(page)}`).toBe(true);
    });
  }

  // Keyboard moves still out on the Board. The server here answers each PATCH through `patch` (its status code) and each list GET after `getDelay` ms.
  type Board = { jobs: ReturnType<typeof job>[]; getDelay: number; patch: (id: number, status: string) => Promise<number> };
  // Returns what has completed: `refreshed[id]` = list GETs sent after job `id`'s PATCH was answered, and fully served.
  async function serveBoard(page: Page, s: Board) {
    const refreshed: Record<number, number> = {};
    const answered = new Set<number>();
    await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
      if (path === '/api/apply') return route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
      if (path === '/api/jobs' && req.method() === 'GET') {
        const snap = JSON.parse(JSON.stringify(s.jobs)); // the server's state when the request arrived
        const after = [...answered];
        await new Promise((r) => setTimeout(r, s.getDelay));
        await route.fulfill({ json: { jobs: snap, noProfile: false, rejected: [], line: 5 } }).catch(() => undefined);
        for (const id of after) refreshed[id] = (refreshed[id] ?? 0) + 1;
        return;
      }
      const m = /^\/api\/jobs\/(\d+)\/status$/.exec(path);
      if (m && req.method() === 'PATCH') {
        const id = Number(m[1]);
        const { status } = req.postDataJSON() as { status: string };
        const code = await s.patch(id, status);
        if (code === 200) s.jobs = s.jobs.map((j) => (j.id === id ? { ...j, status } : j));
        await route.fulfill(code === 200 ? { json: {} } : { status: 400, json: { message: 'Cannot move there' } });
        answered.add(id);
        return;
      }
      return route.fulfill({ json: {} });
    });
    return refreshed;
  }
  /** Job `id`'s PATCH has been answered and a list read that began after it has been served, then two frames for the page to paint it. */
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
    const refreshed = await serveBoard(page, {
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
    let second: () => void = () => undefined;
    const secondIn = new Promise<void>((r) => { second = r; });
    const s: Board = {
      jobs: [job(1, 'Acme', { status: 'applied' })],
      getDelay: 0,
      patch: async (_id, status) => {
        if (status === 'screening') { await Promise.race([secondIn, new Promise((r) => setTimeout(r, 1500))]); return 400; } // moves of one job run one at a time: refused after 1.5 s
        second();
        s.getDelay = 600; // refreshes now come back slowly
        await new Promise((r) => setTimeout(r, 150));
        return 400;
      },
    };
    await serveBoard(page, s);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Board' }).click();
    await watchCols(page, 1);
    await keyMove(page, 'applied', 1, 'Screening');
    await keyMove(page, 'screening', 1, 'Interviewing');
    await page.waitForTimeout(3500); // both refused, one after the other; the refresh has come back
    expect(await colSeq(page)).toBe('applied>screening>interviewing>applied');
    await expect(cardIn(page, 'applied', 1)).toBeFocused();
  });

  // Inbox: the row a button sat on goes away; focus goes to the next row, else the previous, else the section heading, else (phone width) the side tab.
  const row = (page: Page, company: string) => page.getByRole('article').filter({ hasText: company });
  const applied = async (page: Page, company: string) => {
    await row(page, company).getByRole('button', { name: 'I applied' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText(/Moved .* to Applied/)).toBeVisible();
  };
  const applyForMe = async (page: Page, company: string) => {
    await row(page, company).getByRole('button', { name: 'Apply for me' }).focus();
    await page.keyboard.press('Enter');
    await expect(row(page, company)).toHaveCount(0);
  };

  test('I applied on the first of two rows focuses the next row', async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
    await page.goto('/');
    await applied(page, 'Acme');
    await expectFocus(page, row(page, 'Beta'));
  });

  test('I applied on the only row focuses the section heading', async ({ page }) => {
    await serve(page, [job(1, 'Acme')]);
    await page.goto('/');
    await applied(page, 'Acme');
    await expectFocus(page, page.getByRole('heading', { name: 'Inbox clear' }));
  });

  test("the I applied toast's Undo focuses the restored row", async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
    await page.goto('/');
    await applied(page, 'Acme');
    await undo(page, 'Moved', 'mouse');
    await expect(row(page, 'Acme')).toBeVisible();
    await afterToasts(page);
    await expectFocus(page, row(page, 'Acme'));
  });

  test('Apply for me on one row focuses the next row', async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
    await page.goto('/');
    await applyForMe(page, 'Acme');
    await expectFocus(page, row(page, 'Beta'));
  });

  test('Apply for me on selected rows focuses the first row left', async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta'), job(3, 'Gamma')]);
    await page.goto('/');
    await page.getByRole('button', { name: 'Select' }).click();
    for (const n of ['Acme', 'Beta']) await row(page, n).getByRole('checkbox', { name: 'Select' }).check();
    await page.getByRole('button', { name: /^Apply for me \(2\)/ }).focus();
    await page.keyboard.press('Enter');
    await expect(row(page, 'Acme')).toHaveCount(0);
    await expectFocus(page, row(page, 'Gamma'));
  });

  test('Apply for me at phone width, with the run panel open, focuses the side tab that is selected', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
    await page.goto('/');
    await applyForMe(page, 'Acme');
    // Below 900 px the run panel covers the rows: the next row is not visible, so focus goes to the panel's selected tab.
    const tab = page.locator('aside [role="tab"][aria-selected="true"]');
    await expectFocus(page, tab);
    expect(await tab.evaluate((e) => e.checkVisibility())).toBe(true);
  });

  test('Apply for me at phone width without checkVisibility (Safari before 17.4) still reaches the side tab', async ({ page }) => {
    await page.addInitScript(() => { delete (Element.prototype as { checkVisibility?: unknown }).checkVisibility; });
    await page.setViewportSize({ width: 390, height: 800 });
    await serve(page, [job(1, 'Acme'), job(2, 'Beta')]);
    await page.goto('/');
    await applyForMe(page, 'Acme');
    // The hidden next row cannot take focus, so the hand-on goes on down its list to the panel's selected tab.
    await expectFocus(page, page.locator('aside [role="tab"][aria-selected="true"]'));
  });
});
