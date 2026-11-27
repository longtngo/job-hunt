import { expect, test, type Page } from '@playwright/test';

// Where focus lands after a panel, dialog or row control goes away: only a real browser shows it (keypress clicks, removal, Radix).
// The API is answered here, not by the shared e2e server: the other specs count the jobs on screen, and refresh notes need a
// research refresh that the fake pipeline cannot make.
const job = (id: number, company: string, o: object = {}) => ({
  id, url: `https://example.com/focus/${id}`, status: 'ingested', outcome: null, company, companySource: 'post', via: [], title: 'Engineer',
  workMode: 'Remote', location: 'Berlin', salary: null, salaryShort: null, techs: ['Go'], score: 9 - id / 10, stale: false, unscored: false, dealbreakerHit: false,
  statusChangedAt: '2026-11-01T10:00:00.000Z', roundCount: 0, why: 'Fits.', archived: false, isNew: false, byHand: false, ratedByYou: 0, scoreYours: false, researchSkipped: null, duplicateOf: null,
  followUpOn: null, followUpReason: null, ...o,
});
const detail = (j: ReturnType<typeof job>) => ({
  ...j, notes: '', timeline: [], noProfile: false, rounds: [], profileVersion: null, scoredAt: null, pasted: false, parse: null, companyResearch: null,
  scoreDetail: { score: j.score, rationale: 'Fits.', strengths: [], gaps: [], dealbreakersHit: [] }, yourScores: {},
});
const note = (eventId: number, jobId: number, company: string) => ({ eventId, jobId, company, companySource: 'client', via: [], url: `https://example.com/focus/${jobId}`, score: 3, below: 5 });

async function serve(page: Page, jobs: ReturnType<typeof job>[], notes: ReturnType<typeof note>[] = []) {
  // A predicate, not '**/api/**': the dev server serves the app's own src/api/*.ts modules under that glob.
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const id = Number(path.split('/')[3]);
    const body = req.postDataJSON() as Record<string, unknown> | null;
    if (path === '/api/jobs' && req.method() === 'GET') return route.fulfill({ json: { jobs, refreshDismissed: notes } });
    // Add jobs: every link is a duplicate of the second job.
    if (path === '/api/jobs') return route.fulfill({ json: { created: [], new: [], duplicates: [{ url: jobs[1].url, id: jobs[1].id, status: 'ingested' }], archived: [], invalid: [], repeatedInBatch: [] } });
    if (/^\/api\/jobs\/\d+\/runs$/.test(path)) return route.fulfill({ json: [] });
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

  test('the detail panel returns focus to the card or note Open that opened it, by Escape or Close', async ({ page }) => {
    await serve(page, [job(1, 'Acme'), job(2, 'Beta')], [note(7, 2, 'Beta')]);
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
    const open = page.getByRole('listitem').filter({ hasText: 'Beta moved' }).getByRole('button', { name: 'Open' });
    await open.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expectFocus(page, open);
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

  test("a refresh note's × hands focus to the next note, the last one to the first card", async ({ page }) => {
    await serve(page, [job(1, 'Acme')], [note(7, 30, 'Initech'), note(8, 31, 'Hooli')]);
    await page.goto('/');
    const li = (name: string) => page.getByRole('listitem').filter({ hasText: `${name} moved` });
    await li('Initech').getByRole('button', { name: 'Dismiss' }).focus();
    await page.keyboard.press('Enter');
    await expectFocus(page, li('Hooli').getByRole('button', { name: 'Open' }));
    await li('Hooli').getByRole('button', { name: 'Dismiss' }).focus();
    await page.keyboard.press('Enter');
    await expectFocus(page, page.getByRole('article').filter({ hasText: 'Acme' }));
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
        await expect(page.getByRole('option', { name: 'Done' })).toBeFocused();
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
    await page.getByRole('region', { name: 'Applied' }).getByRole('article').focus();
    await page.keyboard.press('Space');
    await expect(page.locator('[aria-hidden="true"] article')).toHaveCount(1); // lifted: the drag overlay shows a copy of the card
    // The keyboard sensor moves 25 px a press, so at least one press lands on Screening, an empty 40 px strip that stays a strip.
    const screening = page.getByRole('region', { name: 'Screening' });
    for (let i = 0; i < 20 && !/outline-dashed/.test((await screening.getAttribute('class')) ?? ''); i++) await page.keyboard.press('ArrowRight');
    await expect(screening).toHaveClass(/outline-dashed/);
    await page.keyboard.press('Space');
    await expect.poll(() => jobs[0].status).toBe('screening');
    await expectFocus(page, page.getByRole('region', { name: 'Screening' }).getByRole('article'));
  });

  test('at 1280, 22 ArrowRight presses from Applied move the drop target only rightwards, ending on Done', async ({ page }) => {
    await serve(page, [job(1, 'Acme', { status: 'applied' })]);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Board' }).click();
    await page.getByRole('region', { name: 'Applied' }).getByRole('article').focus();
    await page.keyboard.press('Space');
    const order = ['Applied', 'Screening', 'Interviewing', 'Offered', 'Negotiation', 'Done'];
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
    await page.getByRole('tab', { name: 'Board' }).click();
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
      const archive = page.getByRole('dialog').getByRole('button', { name: 'Archive', exact: true });
      if (how === 'keyboard') { await archive.focus(); await page.keyboard.press('Enter'); } else await archive.click();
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
});
