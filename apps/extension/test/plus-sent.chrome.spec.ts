// The sent state shared by every plus on one href, and by every frame of a tab.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { launchWithExtension, seedRules, type Harness } from './harness';
import { TEXTS } from '../src/texts';
import { readFixture, waitForPluses, settle, axNames, badgeClasses } from './plus';

// Design: "Sent state is keyed by URL for the page visit (sending / check / X), so a re-rendered link shows its state
// again." A plus must therefore show every state its href has, whichever plus made it: one built after the send, and
// every other plus on the same href when the state changes. Measured before the fix: the sibling stayed grey and its
// click did nothing (no request, no check, no X), which breaks invariant 6
// (~/reports/job-hunt/2026-12/2026-12-17/b45-final-review/fr-probe-1.log, fr-probe-4.log).
describe('sent state is shared by every plus on one href (real Chrome)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await launchWithExtension();
    await seedRules(h.worker);
  });
  afterAll(async () => {
    await h.close();
  });

  const posts = (): Harness['api']['requests'] => h.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');
  const count = (names: string[], name: string): number => names.filter((n) => n === name).length;
  const twoItems = (job: string): string =>
    `<!doctype html><html><body><ul><li><a href="${job}">Engineer (featured)</a></li><li><a href="${job}">Engineer</a></li></ul></body></html>`;
  const oneRow = (job: string): string => `<!doctype html><html><body><ul><li id="row"><a href="${job}">Engineer</a></li></ul></body></html>`;
  const reRender = (page: Page, job: string): Promise<void> =>
    page.evaluate((u) => {
      const row = document.getElementById('row');
      if (!row) throw new Error('no row');
      row.innerHTML = `<a href="${u}">Engineer</a>`;
    }, job);

  it('two list items on one href: sending one shows the spinner and then the check on both', async () => {
    const job = 'https://jobs.lever.co/acme/shared-ok';
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(twoItems(job)), { waitUntil: 'load' });
      await waitForPluses(page, 2);
      h.api.postDelayMs = 1_500;
      const before = posts().length;
      await page.locator('span[data-jh-plus]').nth(0).click();
      await page.waitForTimeout(300);
      expect(await badgeClasses(page), 'the sibling plus did not show the send in flight').toEqual(['badge busy', 'badge busy']);
      // A click on the sibling while the send is in flight is the same send: not posted twice.
      await page.locator('span[data-jh-plus]').nth(1).click();
      await page.waitForTimeout(1_800);
      expect(posts(), 'one href was posted twice, or not at all').toHaveLength(before + 1);
      expect(count(await axNames(page), TEXTS.sent), 'the sibling plus did not show the check its href earned').toBe(2);
      // A check ignores clicks, on either plus.
      await page.locator('span[data-jh-plus]').nth(1).click();
      await page.waitForTimeout(300);
      expect(posts()).toHaveLength(before + 1);
    } finally {
      h.api.postDelayMs = 0;
      await page.close();
    }
  });

  // E8, and invariant 2: the worker strips tracking parameters, but the plus compares and keys its sent state by the
  // live href, so the click must still be accepted and the check must still land on the plus that was clicked.
  it('a link with tracking parameters posts without them, and its plus still shows the check', async () => {
    const live = 'https://jobs.lever.co/acme/strip-1?utm_source=li&gh_src=abc&keep=1';
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(oneRow(live)), { waitUntil: 'load' });
      await waitForPluses(page, 1);
      const before = posts().length;
      await page.locator('span[data-jh-plus]').nth(0).click();
      await page.waitForTimeout(500);
      expect(posts(), 'the click did not post').toHaveLength(before + 1);
      expect(posts().at(-1)?.body, 'the tracking parameters were sent').toBe(
        JSON.stringify({ urls: ['https://jobs.lever.co/acme/strip-1?keep=1'] }),
      );
      expect(count(await axNames(page), TEXTS.sent), 'the clicked plus did not show the check for its own href').toBe(1);
    } finally {
      await page.close();
    }
  });

  it('two list items on one href: a failure on one shows the X on both, and the sibling retries', async () => {
    const job = 'https://jobs.lever.co/acme/shared-err';
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(twoItems(job)), { waitUntil: 'load' });
      await waitForPluses(page, 2);
      h.api.postStatus = 500;
      const before = posts().length;
      await page.locator('span[data-jh-plus]').nth(0).click();
      await page.waitForTimeout(400);
      expect(posts()).toHaveLength(before + 1);
      expect(await badgeClasses(page), 'the sibling plus was left on the spinner or grey after the failure').toEqual(['badge err', 'badge err']);
      expect(count(await axNames(page), TEXTS.retry), 'the sibling plus did not offer the retry').toBe(2);
      h.api.postStatus = null;
      await page.locator('span[data-jh-plus]').nth(1).click();
      await page.waitForTimeout(400);
      expect(posts(), 'the retry on the sibling posted nothing').toHaveLength(before + 2);
      expect(count(await axNames(page), TEXTS.sent), 'the retry did not show the check on both').toBe(2);
    } finally {
      h.api.postStatus = null;
      await page.close();
    }
  });

  it('a link re-created after its send shows the check, and its click posts nothing', async () => {
    const job = 'https://jobs.lever.co/acme/rerender-ok';
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(oneRow(job)), { waitUntil: 'load' });
      await waitForPluses(page, 1);
      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(400);
      expect(posts()).toHaveLength(before + 1);
      await reRender(page, job);
      await settle(page);
      await waitForPluses(page, 1);
      expect(await badgeClasses(page), 'the re-created plus came back grey').toEqual(['badge ok']);
      expect(count(await axNames(page), TEXTS.sent), 'the re-created plus lost the check').toBe(1);
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(300);
      expect(posts(), 'a re-created checked plus posted again').toHaveLength(before + 1);
    } finally {
      await page.close();
    }
  });

  it('a link re-created after a failed send shows the X, and its click retries', async () => {
    const job = 'https://jobs.lever.co/acme/rerender-err';
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(oneRow(job)), { waitUntil: 'load' });
      await waitForPluses(page, 1);
      h.api.postStatus = 500;
      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(400);
      expect(posts()).toHaveLength(before + 1);
      h.api.postStatus = null;
      await reRender(page, job);
      await settle(page);
      await waitForPluses(page, 1);
      expect(await badgeClasses(page), 'the re-created plus came back grey after a failure').toEqual(['badge err']);
      expect(count(await axNames(page), TEXTS.retry), 'the re-created plus lost the retry').toBe(1);
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(400);
      expect(posts(), 'the retry on the re-created plus posted nothing').toHaveLength(before + 2);
      expect(count(await axNames(page), TEXTS.sent)).toBe(1);
    } finally {
      h.api.postStatus = null;
      await page.close();
    }
  });

  it('linkedin-search: no plus on links to the current page; navigation re-evaluates', async () => {
    const start = 'https://www.linkedin.com/jobs/search-results/?currentJobId=4497567806&keywords=staff%20software%20engineer';
    const ids = ['promo', 'ai', 'feedback', 'remote', 'fulltime', 'interested', 'title', 'other'];
    const withPlus = (page: Page): Promise<string[]> =>
      page.evaluate((all) => all.filter((id) => document.getElementById(id)?.nextElementSibling?.hasAttribute('data-jh-plus')), ids);
    // Served at its real URL (never the network, invariant 7), so a link to the page itself equals `location.href`.
    await h.context.route('https://www.linkedin.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: readFixture('linkedin-search.html') }),
    );
    const page = await h.context.newPage();
    try {
      // (a) a link to the page itself, with or without a bare `#`, gets no plus; the job links do.
      await page.goto(start, { waitUntil: 'load' });
      await waitForPluses(page, 2);
      expect(await withPlus(page)).toEqual(['title', 'other']);

      // (b) the page moves on (no href changes): the same links now point at another page, so they get pluses.
      await page.evaluate(() => history.pushState({}, '', '/jobs/search-results/?currentJobId=999&keywords=x'));
      await waitForPluses(page, 8);
      expect(await withPlus(page)).toEqual(ids);

      // (c) the href moves onto the page's future URL, then the page moves there: plus first, then none.
      const page2 = await h.context.newPage();
      await page2.goto(start, { waitUntil: 'load' });
      await waitForPluses(page2, 2);
      const next = 'https://www.linkedin.com/jobs/search-results/?currentJobId=555&keywords=x';
      await page2.evaluate(([n, all]) => all.forEach((id) => ((document.getElementById(id) as HTMLAnchorElement).href = n)), [next, ['feedback', 'remote', 'fulltime', 'interested']] as const);
      await waitForPluses(page2, 6);
      expect(await withPlus(page2)).toEqual(['feedback', 'remote', 'fulltime', 'interested', 'title', 'other']);
      await page2.evaluate(() => history.pushState({}, '', '/jobs/search-results/?currentJobId=555&keywords=x'));
      await waitForPluses(page2, 4);
      // The four are now self; promo and ai (their href minus `#` is no longer the page) take their place.
      expect(await withPlus(page2)).toEqual(['promo', 'ai', 'title', 'other']);
      await page2.close();
    } finally {
      await page.close();
    }
  });
});

// The content script runs in every frame, each with its own sent state, so the worker tells every frame of the
// sender's tab about a send that succeeded.
describe('a sent link shows as sent in every frame of the tab (real Chrome)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await launchWithExtension();
    await seedRules(h.worker);
  });
  afterAll(async () => {
    await h.close();
  });

  const posts = (): Harness['api']['requests'] => h.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');
  const list = (jobs: string[]): string => `<ul>${jobs.map((j) => `<li><a href="${j}">Engineer</a></li>`).join('')}</ul>`;

  /** A page holding `jobs`, and under them a cross-origin iframe holding the same ones. */
  const openFramed = async (jobs: string[]): Promise<{ url: string; page: Page }> => {
    const inner = await h.serveFixture(`<!doctype html><html><body>${list(jobs)}</body></html>`);
    const url = await h.serveFixture(`<!doctype html><html><body>${list(jobs)}<iframe src="${inner}"></iframe></body></html>`);
    return { url, page: await openAt(url, jobs.length) };
  };
  const openAt = async (url: string, each: number): Promise<Page> => {
    const page = await h.context.newPage();
    await page.goto(url, { waitUntil: 'load' });
    await waitForPluses(page, each);
    const frame = page.frames()[1];
    if (!frame) throw new Error('no iframe');
    await waitForPluses(frame, each);
    return page;
  };
  const top = (page: Page, i: number) => page.locator('span[data-jh-plus]').nth(i);
  const framed = (page: Page, i: number) => page.frameLocator('iframe').locator('span[data-jh-plus]').nth(i);

  it('sending in one frame checks the same link in the other, both ways, and in no other tab', async () => {
    // The first link carries a tracking parameter: the other frame keys on the live href, not the stripped one sent.
    const { url, page } = await openFramed([
      'https://jobs.lever.co/acme/frames-a?utm_source=li',
      'https://jobs.lever.co/acme/frames-b',
    ]);
    const other = await openAt(url, 2);
    try {
      const before = posts().length;
      await top(page, 0).click();
      await page.waitForTimeout(400);
      // Badges in document order: the page's two, then the iframe's two.
      expect(await badgeClasses(page), 'sent in the page').toEqual(['badge ok', 'badge', 'badge ok', 'badge']);
      await framed(page, 0).click();
      await page.waitForTimeout(400);
      expect(posts(), 'the checked plus in the iframe posted again').toHaveLength(before + 1);

      await framed(page, 1).click();
      await page.waitForTimeout(400);
      expect(await badgeClasses(page), 'sent in the iframe').toEqual(Array(4).fill('badge ok'));
      await top(page, 1).click();
      await page.waitForTimeout(400);
      expect(posts(), 'the checked plus in the page posted again').toHaveLength(before + 2);

      expect(await badgeClasses(other), 'another tab was marked').toEqual(Array(4).fill('badge'));
    } finally {
      await page.close();
      await other.close();
    }
  });

  it('a refused send leaves the other frame as it was, and it can still be sent', async () => {
    const { page } = await openFramed(['https://jobs.lever.co/acme/frames-refused']);
    try {
      const before = posts().length;
      h.api.postStatus = 403;
      await top(page, 0).click();
      await page.waitForTimeout(400);
      expect(await badgeClasses(page)).toEqual(['badge err', 'badge']);
      h.api.postStatus = null;
      await framed(page, 0).click();
      await page.waitForTimeout(400);
      expect(posts(), 'the iframe could not send after the refusal').toHaveLength(before + 2);
      expect(await badgeClasses(page)).toEqual(['badge ok', 'badge ok']);
    } finally {
      h.api.postStatus = null;
      await page.close();
    }
  });
});
