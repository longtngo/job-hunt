import { expect, test, type Locator } from '@playwright/test';
import { jobBox, patientMenus } from './support';

// A post asking for a word, at a desktop and a phone width. The name matches SHARED_PROFILE: its jobs must not be scored beside others.
test.beforeEach(({ page }) => patientMenus(page));
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 60_000 };
const LINE = 'Please mention the word PANGOLIN when applying.';

/** A finger 20 px above or below the middle of `b` still presses it: 44 px of touch area. */
const touchable = (b: Locator) => b.evaluate((el) => {
  const r = el.getBoundingClientRect();
  return [-20, 20].every((dy) => el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2 + dy)));
});

for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  const at = size.width;
  test(`a post asking for a word at ${at}: the chip opens the line in the Job post tab`, async ({ page, request }) => {
    test.setTimeout(240_000);
    await page.setViewportSize(size);
    const url = `https://example.com/word/${at}`;
    type Row = { id: number; url: string; status: string };
    const row = async () => ((await (await request.get('/api/jobs')).json()) as { jobs: Row[] }).jobs.find((j) => j.url === url);
    expect((await request.post('/api/jobs', { headers: H, data: { urls: [url] } })).ok()).toBe(true);
    await expect.poll(async () => (await row())?.status, WAIT).toBe('ingested');
    const id = (await row())!.id;
    try {
      const text = `Company: Globex\nTitle: Word ${at}\nBuild things with us, in TypeScript and SQL, for small businesses that send invoices.\n${LINE}`;
      expect((await request.post(`/api/jobs/${id}/source`, { headers: H, data: { text } })).ok()).toBe(true);
      await expect.poll(async () => ((await (await request.get(`/api/jobs/${id}`)).json()) as { postLine: { kind: string } | null }).postLine?.kind, WAIT).toBe('word');
      await page.goto(`/?job=${id}`);
      const job = jobBox(page);
      const chip = job.getByRole('button', { name: 'Post asks for a word' });
      await expect(chip).toBeVisible(WAIT);
      if (at < 840) expect(await touchable(chip)).toBe(true);
      await chip.click();
      const block = job.getByRole('group', { name: /^The job post says: .*PANGOLIN.*Fill the form won't add it\.$/ });
      await expect(block).toBeFocused();
      await expect(block).toBeInViewport();
      await expect(job.getByRole('tab', { name: 'Job post' })).toHaveAttribute('aria-selected', 'true');
      const colour = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);
      expect(await colour(block)).toBe(await colour(chip));
      await expect(job.getByRole('button', { name: /of the job post line/ })).toHaveCount(0); // short: nothing is cut
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    } finally { await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } }); }
  });
}
