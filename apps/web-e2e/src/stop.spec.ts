import { expect, test, type Page } from '@playwright/test';
import { patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Stop, with every Apply for me call answered here: nothing reaches a form, and the answers can be made to fail or never come.
const RUN = { id: 11, jobId: 111, company: 'Lumen Health', title: 'Engineer', score: 7, state: 'running', reason: null, turn: null, pos: null, filled: false, line: 'filling', startedAt: null, endedAt: null, jobBack: false };
const DETAIL = { ...RUN, url: 'https://x.test/1', host: 'x.test', control: 'agent', page: 1, steps: [], questions: [], review: null, keepOpenMin: 10, closeAt: null, appliedBefore: null };

async function stub(page: Page, stop: 'held' | 'taken-then-reads-fail' | 'taken') {
  const sent: string[] = [];
  const state = { queued: false, broken: false };
  await page.route(/\/api\/apply(\/|\?|$)/, async (route) => {
    const r = route.request();
    const { pathname, search } = new URL(r.url());
    if (r.method() === 'DELETE') {
      if (search === '?action=remove') return route.fulfill({ status: 409, json: { message: 'That run has started.' } });
      sent.push(`${pathname}${search}`);
      if (stop === 'held') return; // no answer, ever
      if (stop === 'taken-then-reads-fail') state.broken = true;
      return route.fulfill({ status: 204 });
    }
    if (pathname.endsWith('/live')) return new Promise<void>((done) => setTimeout(done, 1000)).then(() => route.fulfill({ status: 204 })).catch(() => undefined);
    if (state.broken) return route.fulfill({ status: 500, json: { message: 'No room on the disk.' } });
    if (pathname === '/api/apply') return route.fulfill({ json: { now: state.queued ? null : RUN, queue: state.queued ? [{ ...RUN, state: 'queued', pos: 1 }] : [], finished: [], paused: false, enabled: true, needsYou: 0 } });
    if (pathname === '/api/apply/runs/11') return route.fulfill({ json: DETAIL });
    return route.fulfill({ json: [] });
  });
  return { sent, state };
}
const panel = (page: Page) => page.getByRole('complementary', { name: 'Apply for me' });
const stopIn = (page: Page) => panel(page).getByRole('button', { name: 'Stop', exact: true });
const opened = async (page: Page) => {
  await page.goto('/?tab=applying');
  await page.getByRole('article', { name: /Lumen Health/ }).getByRole('button', { name: /Lumen Health/ }).click();
  await expect(stopIn(page)).toHaveAttribute('data-armed', '', { timeout: 30_000 });
};

test('two Stops pressed in one tick, on the list row and on the panel, send one', async ({ page }) => {
  const { sent, state } = await stub(page, 'held');
  await opened(page);
  // A list that still has the run as queued: its Remove is refused, and the row shows a Stop beside the panel's.
  state.queued = true;
  const row = page.getByRole('article', { name: /Lumen Health/ });
  const remove = row.getByRole('button', { name: /^Remove/ });
  await expect(remove).toHaveAttribute('data-armed', '', { timeout: 30_000 });
  await page.waitForTimeout(2500);
  await remove.click();
  const rowStop = row.getByRole('button', { name: 'Stop', exact: true });
  await expect(rowStop).toHaveAttribute('data-armed', '');
  await expect(stopIn(page)).toHaveAttribute('data-armed', '');
  await page.waitForTimeout(1500); // past every wait of press.ts: both presses are taken by it
  await page.evaluate(() => document.querySelectorAll<HTMLElement>('button[data-stop]').forEach((b) => b.click()));
  await page.waitForTimeout(500);
  expect(sent).toEqual(['/api/apply/runs/11?action=stop']);
});

test('a Stop that was taken does not come back when the reads after it fail', async ({ page }) => {
  const { sent } = await stub(page, 'taken-then-reads-fail');
  await opened(page);
  await stopIn(page).click();
  await page.waitForTimeout(3000);
  await expect(stopIn(page)).toHaveAttribute('aria-disabled', 'true');
  await stopIn(page).click({ force: true });
  await page.waitForTimeout(500);
  expect(sent).toHaveLength(1);
});

test('a Stop with no answer frees the button after 10 seconds', async ({ page }) => {
  const { sent } = await stub(page, 'held');
  await opened(page);
  await stopIn(page).click();
  await page.waitForTimeout(8000);
  await expect(stopIn(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(stopIn(page)).not.toHaveAttribute('aria-disabled', 'true', { timeout: 5000 });
  await stopIn(page).click();
  await expect.poll(() => sent.length).toBe(2);
});
