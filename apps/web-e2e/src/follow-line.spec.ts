import { expect, test, type Page } from '@playwright/test';
import { barReady, detail, job, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// One job at /?job=1 with the API answered here (as detail-menu.spec.ts does): `cur` is what the server says now, and every write is
// kept with its words, so a day a person picked is checked as the app sent it and as the page then says it.
async function one(page: Page, o: object) {
  const state = { cur: { ...job(1, 'Acme', o) } as Record<string, unknown>, writes: [] as { path: string; body: Record<string, unknown> }[] };
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname, method = route.request().method();
    if (method !== 'GET') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      state.writes.push({ path, body });
      if (path === '/api/jobs/1') Object.assign(state.cur, body);
      return route.fulfill({ json: { eventId: 7 } });
    }
    if (path === '/api/searches') return route.fulfill({ json: { searches: [] } });
    if (path === '/api/jobs') return route.fulfill({ json: { jobs: [state.cur], noProfile: false, rejected: [], line: 5 } });
    if (path === '/api/jobs/1') return route.fulfill({ json: { ...detail(job(1, 'Acme')), ...state.cur } });
    return route.fulfill({ json: [] });
  });
  await page.goto('/?job=1');
  await expect(page.getByRole('toolbar', { name: /^Actions for/ })).toBeVisible();
  return state;
}

/** A day `n` from the browser's today, as the database keeps it, and the words the app says for it (its own `dayLabel`). */
const day = (page: Page, n: number) => page.evaluate((n) => { const d = new Date(); d.setDate(d.getDate() + n); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); }, n);
const said = (page: Page, iso: string) => page.evaluate((iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }); }, iso);

const line = (page: Page) => page.locator('[data-follow-line]');

// The line under the facts is the button that opens the follow-up menu (backlog 65): a day, another day, the Undo of it, and a date
// of its own with a reason. Both ways a person works: the mouse, and the keyboard alone (every press a key, as focus.spec.ts does).
for (const [size, width, height] of [['a phone', 390, 844], ['a desktop', 1280, 900]] as const) {
  test.describe(`on ${size}`, () => {
    test.use({ viewport: { width, height }, hasTouch: width < 840 });
    for (const how of ['mouse', 'keyboard'] as const) {
      test(`the button takes a day, a second one, the Undo, and a date with a reason (${how})`, async ({ page }) => {
        const s = await one(page, { status: 'applied' });
        const l = line(page);
        const open = async () => {
          if (how === 'mouse') await l.click();
          else { await l.focus(); await page.keyboard.press('Enter'); }
          await expect(page.getByRole('menu'), `${how}: the menu is open`).toBeVisible();
        };
        const choose = async (name: string | RegExp) => {
          // The app takes one decision every 350 ms: a second press within that is a double press on what replaced it, and does nothing.
          // The keys are paced as a person's are; the mouse arm waits on the same through patientMenus.
          if (how === 'keyboard') await page.waitForTimeout(400);
          await open();
          if (how === 'mouse') await page.getByRole('menuitem', { name }).click();
          else { await page.getByRole('menuitem', { name }).focus(); await page.keyboard.press('Enter'); }
        };
        // No day yet: the button says so, in words and to a screen reader.
        await expect(l).toHaveAttribute('aria-label', 'Set a follow-up');
        await expect(l).toContainText('Set a follow-up');
        // The first day: the words, the write, and focus left on the button that took it.
        const week = await day(page, 7);
        await choose(/^In 1 week/);
        await expect(l).toHaveAttribute('aria-label', `Follow up on ${await said(page, week)}. Change`);
        await expect(l).toContainText(`Follow up on ${await said(page, week)}`);
        await expect(l).toBeFocused();
        expect(s.writes.at(-1)).toEqual({ path: '/api/jobs/1', body: { followUpOn: week } });
        // A second day, again from the button: nothing of the first is left in the words.
        const soon = await day(page, 3);
        await choose(/^In 3 days/);
        await expect(l).toHaveAttribute('aria-label', `Follow up on ${await said(page, soon)}. Change`);
        await expect(l).not.toContainText(await said(page, week));
        expect(s.writes.at(-1)!.body.followUpOn).toBe(soon);
        // The Undo of it: the first day is back, and focus is on the button that says it, not on the page.
        const undo = page.locator('[data-message-bar]').getByRole('button', { name: 'Undo' });
        if (how === 'mouse') { await barReady(page); await undo.click(); } else { await undo.focus(); await page.keyboard.press('Enter'); }
        await expect(l).toHaveAttribute('aria-label', `Follow up on ${await said(page, week)}. Change`);
        await expect(l).toBeFocused();
        expect(s.writes.at(-1)!.body.followUpOn).toBe(week);
        // A date of its own with a reason, by the box: one Save, both in the words the button says.
        await choose('Pick a date…');
        const box = page.getByRole('dialog', { name: /^Follow up with/ });
        await expect(box).toBeVisible();
        await box.getByLabel('Date').fill('2027-02-03');
        await box.getByLabel('What to follow up on (optional)').fill('Ask Sam about the panel');
        await box.getByRole('button', { name: 'Save' }).click();
        await expect(box).toHaveCount(0);
        await expect(l).toHaveAttribute('aria-label', 'Follow up on Wed, Feb 3: Ask Sam about the panel. Change');
        await expect(l).toContainText('Follow up on Wed, Feb 3: Ask Sam about the panel');
        await expect(l).toBeFocused();
        expect(s.writes.at(-1)!.body).toEqual({ followUpOn: '2027-02-03', followUpReason: 'Ask Sam about the panel' });
      });
    }
  });
}

// The longest reason the box takes (120 characters), at the narrowest phone and 200% text: the words wrap, the bell and the chevron
// stay on the first line, the button is 44 px to a finger, and nothing is cut or reaches past the screen.
test('at 320px and 200% text a 120-character reason is whole, and nothing scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const reason = 'Ask Sam about the panel, the salary band, the start date, who the team reports to, and how many weeks a year are remote.';
  expect(reason).toHaveLength(120);
  const s = await one(page, { status: 'applied', followUpOn: '2027-01-09', followUpReason: reason });
  expect(s.writes).toEqual([]);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  const l = line(page);
  await expect(l).toBeVisible();
  await expect(l).toContainText(reason);
  const box = await l.evaluate((el) => {
    const span = el.querySelector('span')!;
    const [bell, chev] = [...el.querySelectorAll('svg')];
    const r = document.createRange(); r.selectNodeContents(span);
    const lines = [...r.getClientRects()];
    const first = lines[0];
    // By its middle: how tall the letters' own box is depends on the font the machine has.
    const on = (svg: Element) => { const b = svg.getBoundingClientRect(); const y = (b.top + b.bottom) / 2; return y > first.top && y < first.bottom; };
    const b = el.getBoundingClientRect();
    return { lines: lines.length, bell: on(bell), chev: on(chev), height: Math.round(b.height), over: el.scrollWidth - el.clientWidth, past: Math.round(b.right - innerWidth) };
  });
  expect(box.lines).toBeGreaterThan(1); // the words wrap, they are not cut
  expect(box.bell, 'the bell stands on the first line').toBe(true);
  expect(box.chev, 'the chevron stands on the first line').toBe(true);
  expect(box.height).toBeGreaterThanOrEqual(44); // a finger, on a phone
  expect(box.over).toBeLessThanOrEqual(0); // the words wrap inside the button, never cut
  expect(box.past).toBeLessThanOrEqual(0); // and nothing reaches past the screen
  const over = await page.evaluate(() => {
    const host = document.querySelector<HTMLElement>('[data-job-host], [data-slot="sheet-content"]')!;
    const scroll = host.querySelector<HTMLElement>('[data-job-scroll]')!;
    return Math.max(host.scrollWidth - host.clientWidth, scroll.scrollWidth - scroll.clientWidth, document.documentElement.scrollWidth - innerWidth);
  });
  expect(over, 'nothing scrolls sideways').toBeLessThanOrEqual(0);
});