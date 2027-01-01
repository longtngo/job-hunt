// The plus signs in real Chrome: where each one goes, and what a page that changes does to them. See plus-signs.ts.
import { describe, expect, it } from 'vitest';
import type { Frame } from 'playwright';
import { holdFrames, launchWithExtension, matchedCount, seedRules } from './harness';
import { TEXTS } from '../src/texts';
import { readFixture, GREENHOUSE_JOB, BETA_BASE, BETA_JOB, PUSH_BETA, WRAP_H1, WRAP_H1_LEVER, plusCount, waitForPluses, settle, axNames, axNameOf, tabToPlus } from './plus';
import { h, navs, posts, cardArm, wrapArm, HrefShape, hrefArm, fixtureCall, setup } from './plus-signs';

describe('plus signs (real Chrome)', () => {
  setup();

  it('inline-list: a plus after each job link, none elsewhere; clicks send, the page hears nothing', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
    await waitForPluses(page, 8);

    // Each of the 8 job links has its plus right after it; nav/footer/example.com links have none.
    const layout = await page.evaluate(() => {
      const job = Array.from(document.querySelectorAll('#jobs a'));
      const other = Array.from(document.querySelectorAll('nav a, footer a'));
      const isPlus = (el: Element | null): boolean => el instanceof HTMLElement && el.hasAttribute('data-jh-plus');
      return {
        jobNextArePlus: job.map((a) => isPlus(a.nextElementSibling)),
        otherNextArePlus: other.map((a) => isPlus(a.nextElementSibling)),
        total: document.querySelectorAll('span[data-jh-plus]').length,
      };
    });
    expect(layout.jobNextArePlus).toEqual(Array(8).fill(true));
    expect(layout.otherNextArePlus).toEqual(Array(3).fill(false));
    expect(layout.total).toBe(8);

    // Keyboard first, while the pluses are all fresh: Enter on the first, Space on the second.
    expect(await tabToPlus(page)).toBe(true);
    let before = posts().length;
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    expect(posts()).toHaveLength(before + 1);

    // Tab on to a second, different plus and press Space.
    before = posts().length;
    expect(await tabToPlus(page)).toBe(true);
    await page.keyboard.press('Space');
    await page.waitForTimeout(150);
    expect(posts()).toHaveLength(before + 1);

    // Mouse click on the third plus: exactly one POST, the check stays, the page's own listeners hear nothing,
    // and the page does not navigate.
    const third = page.locator('span[data-jh-plus]').nth(2);
    const urlBefore = page.url();
    await page.evaluate(() => { (window as unknown as { __seen: { count: number } }).__seen.count = 0; });
    await third.click();
    await page.waitForTimeout(200);
    expect(posts()).toHaveLength(before + 2);
    expect(await page.evaluate(() => (window as unknown as { __seen: { count: number } }).__seen.count)).toBe(0);
    expect(page.url()).toBe(urlBefore);
    expect((await axNames(page)).some((n) => n === TEXTS.sent)).toBe(true);

    // A second click on the same (now sent) plus sends nothing.
    before = posts().length;
    await third.click();
    await page.waitForTimeout(150);
    expect(posts()).toHaveLength(before);
    await page.close();
  });

  it('card-list: plus inside the title line, height unchanged, one per posting, clicks behave', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('card-list.html')), { waitUntil: 'load' });
    await waitForPluses(page, 3);

    // One plus per posting (the Apply link shares the href and is deduped), inside the title line.
    const shape = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('li.card'));
      return cards.map((card) => {
        const title = card.querySelector('a.posting .title');
        const host = card.querySelector('span[data-jh-plus]');
        return {
          insideTitle: !!host && !!title && title.lastChild === host,
          hostsInCard: card.querySelectorAll('span[data-jh-plus]').length,
        };
      });
    });
    expect(shape).toEqual([
      { insideTitle: true, hostsInCard: 1 },
      { insideTitle: true, hostsInCard: 1 },
      { insideTitle: true, hostsInCard: 1 },
    ]);

    // Page height unchanged within 2 px: the badge fits the title's line box. Measured against the list's box, not
    // document.documentElement.scrollHeight - the document's is floored at the viewport (720 px here) and reads 720
    // whether or not the extension added height, so it cannot see the difference.
    const height = await page.evaluate(() => {
      const list = document.getElementById('cards');
      if (!list) throw new Error('missing #cards');
      return list.getBoundingClientRect().height - (window as unknown as { __h0: number }).__h0;
    });
    expect(Math.abs(height)).toBeLessThanOrEqual(2);

    // The link's accessible name does not contain the plus label (the host is aria-hidden with no inner label).
    const name = await axNameOf(page, 'li.card:nth-of-type(1) a.posting');
    expect(name).not.toBeNull();
    expect(name).not.toContain(TEXTS.plusLabel);

    // Click the first card's plus: one POST, no navigation (preventDefault cancels the link).
    const urlBefore = page.url();
    let before = posts().length;
    await page.locator('li.card').nth(0).locator('span[data-jh-plus]').click();
    await page.waitForTimeout(200);
    expect(posts()).toHaveLength(before + 1);
    expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: [GREENHOUSE_JOB] }));
    expect(page.url()).toBe(urlBefore);

    // Middle-click the second card's plus: the page hears no `auxclick`, no new tab, no POST.
    //
    // The counter is the reliable discriminator and is checked first. Measured both ways: with `auxclick` removed from
    // the captured types the middle click opened a new tab (context pages 2 -> 3) in one run and not in another, so
    // the tab assertion alone is intermittent; the counter went 1 in the run that did not open a tab. A middle click
    // fires auxclick and it reaches a document listener in this Chrome, on a link and on a plain span alike, so 0
    // here means the extension swallowed it rather than that nothing was fired.
    const pagesBefore = h.context.pages().length;
    before = posts().length;
    await page.locator('li.card').nth(1).locator('span[data-jh-plus]').click({ button: 'middle' });
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => (window as unknown as { __aux: number }).__aux)).toBe(0);
    expect(posts()).toHaveLength(before);
    expect(h.context.pages()).toHaveLength(pagesBefore);

    // Ctrl-click the third card's plus: one POST, and still no new tab.
    before = posts().length;
    await page.locator('li.card').nth(2).locator('span[data-jh-plus]').click({ modifiers: ['Control'] });
    await page.waitForTimeout(200);
    expect(posts()).toHaveLength(before + 1);
    expect(h.context.pages()).toHaveLength(pagesBefore);

    // Clicking elsewhere on the card (the meta line, away from the plus) navigates the link normally.
    navs.length = 0;
    await page.locator('li.card').nth(0).locator('a.posting .meta').click();
    await page.waitForTimeout(300);
    expect(navs).toContain(GREENHOUSE_JOB);
    expect(page.url()).toBe(GREENHOUSE_JOB);
    await page.close();
  });

  it('dice-cards: plus after the visible title, none on the text-less overlay', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('dice-cards.html')), { waitUntil: 'load' });
    await waitForPluses(page, 2);
    const cards = await page.evaluate(() =>
      Array.from(document.querySelectorAll('li')).map((li) => {
        const title = li.querySelector('a.title') as HTMLElement;
        const overlay = li.querySelector('a.overlay') as HTMLElement;
        const plus = title.nextElementSibling;
        return {
          titlePlus: !!plus?.hasAttribute('data-jh-plus'),
          overlayPlus: !!overlay.nextElementSibling?.hasAttribute('data-jh-plus'),
          after: !!plus && plus.getBoundingClientRect().left >= title.getBoundingClientRect().right,
        };
      }),
    );
    expect(cards).toEqual([
      { titlePlus: true, overlayPlus: false, after: true },
      { titlePlus: true, overlayPlus: false, after: true },
    ]);
    expect(await page.locator('span[data-jh-plus]').count()).toBe(2);
    await page.close();
  });

  it('dice-invisible-text: an overlay holding only zero-width characters or an SVG title loses the plus to its title link', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('dice-invisible-text.html')), { waitUntil: 'load' });
    await waitForPluses(page, 6);
    const cards = await page.evaluate(() =>
      Array.from(document.querySelectorAll('li')).map((li) => ({
        name: li.dataset.case,
        titlePlus: !!li.querySelector('a.title')?.nextElementSibling?.hasAttribute('data-jh-plus'),
        overlayPlus: !!li.querySelector('a.overlay')?.nextElementSibling?.hasAttribute('data-jh-plus'),
      })),
    );
    expect(cards.map((c) => c.name)).toEqual(['space', 'zwsp', 'nbsp-zwsp', 'wj-zwj', 'zwnj', 'svg']);
    expect(cards.filter((c) => c.overlayPlus)).toEqual([]);
    expect(cards.filter((c) => !c.titlePlus)).toEqual([]);
    expect(await page.locator('span[data-jh-plus]').count()).toBe(6);
    await page.close();
  });

  it('overlay-card: a full-card overlay whose only block child is a clipped 1 px span gets no plus', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('overlay-card.html')), { waitUntil: 'load' });
    // The link matches a rule, but there is no title line with a rendered box, so no plus (accepted limit).
    expect(await waitForPluses(page, 0)).toBe(0);
    await page.close();
  });

  it('react-list: reorder, retitle, remove and insert-between keep every plus beside its own link', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('react-list.html')), { waitUntil: 'load' });
    await waitForPluses(page, 4);

    // Reorder: detach anchor b from its li and re-append it, stranding its plus, then retitle and remove a link.
    await page.evaluate(() => {
      const list = document.getElementById('list');
      if (!list) throw new Error('missing list');
      const b = list.querySelector('[data-id="b"]');
      if (!b || !b.parentElement) throw new Error('missing b');
      b.parentElement.appendChild(b); // anchor moves before the stranded host -> plus must move back beside it
      b.textContent = 'Job B renamed'; // retitle: href unchanged, plus stays on the same host
      list.querySelector('[data-id="c"]')?.remove(); // remove a link: its plus must go
    });
    await waitForPluses(page, 3);

    // Insert a new job link between the survivors; it gets its own plus.
    await page.evaluate(() => {
      const list = document.getElementById('list');
      if (!list) throw new Error('missing list');
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.dataset.id = 'e';
      a.href = 'https://jobs.smartrecruiters.com/Acme/743999999999999-new';
      a.textContent = 'Job E';
      li.appendChild(a);
      list.insertBefore(li, list.querySelector('[data-id="d"]')?.parentElement ?? null);
    });
    await waitForPluses(page, 4);

    // Every surviving link has its plus right after it, and no plus is orphaned.
    const integrity = await page.evaluate(() => {
      const hosts = Array.from(document.querySelectorAll('span[data-jh-plus]'));
      const isPlus = (el: Element | null): boolean => el instanceof HTMLElement && el.hasAttribute('data-jh-plus');
      const links = Array.from(document.querySelectorAll('#list a'));
      return {
        linksWithPlus: links.map((a) => isPlus(a.nextElementSibling)),
        // A stranded host is one that is not the next element sibling of any surviving link - the exact
        // complement of linksWithPlus, so it goes red when the reorder leaves b's host behind.
        orphaned: hosts.filter((host) => !links.some((a) => a.nextElementSibling === host)).length,
        total: hosts.length,
      };
    });
    expect(integrity.total).toBe(4);
    expect(integrity.orphaned).toBe(0);
    // a, b, d, e survive (c was removed); each has a plus right after it.
    expect(integrity.linksWithPlus.filter(Boolean)).toHaveLength(4);
    await page.close();
  });

  it('recycled-rows: a pooled row reused for another job keeps its host; a non-job removes it', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('recycled-rows.html')), { waitUntil: 'load' });
    await waitForPluses(page, 2);

    // Reuse row 0 for a different job: same host element, recorded href updated, click sends the new href.
    await page.evaluate(() => {
      const w = window as unknown as { __host0?: Element | null };
      const a = document.querySelector('[data-row="0"]');
      if (!a || !(a instanceof HTMLAnchorElement)) throw new Error('missing row 0');
      w.__host0 = a.nextElementSibling;
      a.href = 'https://jobs.ashbyhq.com/acme/def9009';
    });
    await waitForPluses(page, 2);
    const sameHost = await page.evaluate(() => {
      const w = window as unknown as { __host0?: Element | null };
      const a = document.querySelector('[data-row="0"]');
      return !!a && a.nextElementSibling === w.__host0;
    });
    expect(sameHost).toBe(true);
    const before = posts().length;
    await page.locator('span[data-jh-plus]').first().click();
    await page.waitForTimeout(200);
    expect(posts()).toHaveLength(before + 1);
    expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://jobs.ashbyhq.com/acme/def9009'] }));

    // Reuse row 0 for a non-job: the plus is removed.
    await page.evaluate(() => {
      const a = document.querySelector('[data-row="0"]');
      if (!a || !(a instanceof HTMLAnchorElement)) throw new Error('missing row 0');
      a.href = 'https://example.com/row0';
    });
    await waitForPluses(page, 1);
    const gone = await page.evaluate(() => {
      const a = document.querySelector('[data-row="0"]');
      if (!a) return false;
      const next = a.nextElementSibling;
      return !(next instanceof HTMLElement) || !next.hasAttribute('data-jh-plus');
    });
    expect(gone).toBe(true);
    await page.close();
  });

  it('base-repoint: repointing <base> updates or removes the plus; a same-frame click shows X and sends nothing', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(readFixture('base-repoint.html')), { waitUntil: 'load' });
    await waitForPluses(page, 1);

    const host = page.locator('span[data-jh-plus]').first();

    // Same-frame arm: the click's own pointerover repoints <base> to another greenhouse board, so the click lands
    // while the recorded href is still the old resolution. Invariant 2 fires: X, nothing sent. `__seen` staying 0 is
    // what makes that mean invariant 2 and not a missed click - the extension stops propagation on a plus host, so
    // the page hears the click only if it missed it.
    //
    // The frame in which the batch would update the recorded href is held back, so the click is sure to come first.
    await page.mouse.move(2, 2);
    const box = await host.boundingBox();
    if (!box) throw new Error('plus host has no box');
    await page.evaluate(() => {
      const w = window as unknown as { __race: string; __seen: number };
      w.__race = 'https://boards.greenhouse.io/race/';
      w.__seen = 0;
    });
    const release = await holdFrames(page);
    const before = posts().length;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    expect(await axNames(page)).toContain(TEXTS.retry);
    await page.waitForTimeout(250); // a send is async: read straight after the click it is 0 either way
    expect(posts()).toHaveLength(before);
    expect(await page.evaluate(() => (window as unknown as { __seen: number }).__seen), 'the click missed the plus').toBe(0);
    expect(await release(), 'the repoint did not schedule a batch, so nothing was tested').toBe(1);

    // Update arm: after the batch settles the plus is kept with its recorded href updated, and the next click sends
    // the new resolution. That is also the control arm for the click above - it proves a send is visible at all.
    await page.evaluate((base) => {
      const w = window as unknown as { __race: string };
      w.__race = '';
      const b = document.querySelector('base');
      if (!b) throw new Error('missing <base>');
      b.setAttribute('href', base);
    }, BETA_BASE);
    await waitForPluses(page, 1);
    const beforeSend = posts().length;
    await host.click();
    await page.waitForTimeout(200);
    expect(posts()).toHaveLength(beforeSend + 1);
    expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: [BETA_JOB] }));

    // Remove arm: repoint the base to a non-job origin -> the plus is removed.
    await page.evaluate(() => {
      const b = document.querySelector('base');
      if (!b) throw new Error('missing base');
      b.setAttribute('href', 'https://example.com/');
    });
    await waitForPluses(page, 0);
    await page.close();
  });

  it('push-state: a pushState that changes the resolution updates or removes the plus; same-frame click shows X', async () => {
    const page = await h.context.newPage();
    // Served from the greenhouse origin (route-fulfilled, no real network): href "jobs/77" resolves to a job.
    await page.goto('https://boards.greenhouse.io/acme/', { waitUntil: 'load' });
    await waitForPluses(page, 1);

    const host = page.locator('span[data-jh-plus]').first();

    // Same-frame arm: the click's own pointerover performs the pushState, so the click lands while the recorded href
    // is still the old resolution. `currententrychange` is what flags the re-check, and it cannot run before the
    // click. Invariant 2 fires: X, nothing sent, and the page hears the click only if it missed the host.
    //
    // The frame in which the batch would update the recorded href is held back, so the click is sure to come first.
    await page.mouse.move(2, 2);
    const box = await host.boundingBox();
    if (!box) throw new Error('plus host has no box');
    await page.evaluate(() => {
      const w = window as unknown as { __race: string; __seen: number };
      w.__race = '/race/';
      w.__seen = 0;
    });
    const release = await holdFrames(page);
    const before = posts().length;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    expect(await axNames(page)).toContain(TEXTS.retry);
    await page.waitForTimeout(250); // a send is async: read straight after the click it is 0 either way
    expect(posts()).toHaveLength(before);
    expect(await page.evaluate(() => (window as unknown as { __seen: number }).__seen), 'the click missed the plus').toBe(0);
    expect(await release(), 'the pushState did not schedule a batch, so nothing was tested').toBe(1);

    // Update arm: after the batch settles the plus is kept with its recorded href updated, and the next click sends
    // the new resolution. That is also the control arm for the click above - it proves a send is visible at all.
    await page.evaluate(() => {
      const w = window as unknown as { __race: string };
      w.__race = '';
      history.pushState({}, '', '/beta/');
    });
    await waitForPluses(page, 1);
    const beforeSend = posts().length;
    await host.click();
    await page.waitForTimeout(200);
    expect(posts()).toHaveLength(beforeSend + 1);
    expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: [PUSH_BETA] }));

    // Remove arm: pushState to a path whose resolution is no longer a job -> the plus is removed.
    await page.evaluate(() => history.pushState({}, '', '/acme/jobs/77/deep/'));
    await waitForPluses(page, 0);
    await page.close();
  });

  it('iframe-host: a same-origin and a cross-origin iframe each get a plus', async () => {
    const html = readFixture('iframe-host.html');
    const originA = await h.serveFixture(html);
    const originB = await h.serveFixture(html);
    const page = await h.context.newPage();
    await page.goto(originA, { waitUntil: 'load' });
    await page.evaluate((src) => {
      const f = document.createElement('iframe');
      f.id = 'cross';
      f.src = src;
      f.width = '420';
      f.height = '90';
      document.body.appendChild(f);
    }, originB);

    const frameWith = async (pred: (f: Frame) => boolean): Promise<Frame> => {
      const started = Date.now();
      for (;;) {
        const f = page.frames().find(pred);
        if (f) return f;
        if (Date.now() - started > 8_000) throw new Error('frame never appeared');
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    };
    const same = await frameWith((f) => f.url() === `${originA}/inner`);
    const cross = await frameWith((f) => f.url().startsWith(originB) && f.url() !== originA);
    expect(await waitForPluses(same, 1)).toBe(1);
    expect(await waitForPluses(cross, 1)).toBe(1);
    await page.close();
  });

  it('feedback: a refusal shows X and the refused bubble; clicking it retries to a check', async () => {
    const guard = await launchWithExtension();
    try {
      await seedRules(guard.worker);
      const page = await guard.context.newPage();
      await page.goto(await guard.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      await waitForPluses(page, 8);
      guard.api.postStatus = 403;

      const first = page.locator('span[data-jh-plus]').first();
      await first.click();
      await page.waitForTimeout(200);
      const names = await axNames(page);
      expect(names.some((n) => n === TEXTS.refused(403))).toBe(true);
      expect(names.some((n) => n === TEXTS.retry)).toBe(true);

      // Clicking the X retries; with the API healthy again it shows the check.
      guard.api.postStatus = 201;
      await first.click();
      await page.waitForTimeout(200);
      const sent = guard.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');
      expect(sent).toHaveLength(2);
      expect((await axNames(page)).some((n) => n === TEXTS.sent)).toBe(true);
      await page.close();
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  it('feedback: an unreachable app shows the unreachable bubble', async () => {
    const guard = await launchWithExtension();
    try {
      await seedRules(guard.worker);
      const page = await guard.context.newPage();
      await page.goto(await guard.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      await waitForPluses(page, 8);
      guard.api.stopListening();
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(300);
      expect((await axNames(page)).some((n) => n === TEXTS.unreachable)).toBe(true);
      await page.close();
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  it('rules unavailable: no plus signs at all', async () => {
    const guard = await launchWithExtension();
    try {
      // Mirror the worker spec: drop the cached rules and age the retry clock past the window so the next state
      // request refetches; a failing endpoint leaves state.rules null, and the content script renders nothing.
      guard.api.rulesStatus = 500;
      await guard.worker.evaluate(async () => {
        // The install's own fetch may still be on its way with good rules: let it land before they are dropped.
        await (globalThis as unknown as { jhRefreshRules: () => Promise<unknown> }).jhRefreshRules();
        await chrome.storage.local.remove(['rules', 'rulesAt']);
        await chrome.storage.local.set({ rulesTriedAt: Date.now() - 6 * 60 * 1000 });
      });
      const page = await guard.context.newPage();
      await page.goto(await guard.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      expect(await waitForPluses(page, 0)).toBe(0);
      await page.close();
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // ---------------------------------------------------------------- placement is re-evaluated, not just slot-checked

  it('placement-churn: a link that gains block children, and an earlier title line, are both re-placed', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('placement-churn.html')), { waitUntil: 'load' });
      await waitForPluses(page, 2);
      type Spot = { plusAfter: boolean; insideAt: string | null; inside: number };
      type Churn = { all: number; inline: Spot; posting: Spot };
      const shape = (): Promise<Churn> =>
        page.evaluate(() => (window as unknown as { __shape: () => Churn }).__shape());

      // Control that the probe reports BOTH modes on this very page: #inline starts 'after', #posting starts
      // 'inside'. Without it a null insideAt would be a dead channel rather than a wrong placement.
      const start = await shape();
      expect(start.inline).toEqual({ plusAfter: true, insideAt: null, inside: 0 });
      expect(start.posting).toEqual({ plusAfter: false, insideAt: 'span.t', inside: 1 });

      // 1. The inline link gains a block child with text: it is now a card link, so the plus belongs inside it.
      //    Measured against the design: placing after such a link cost +1,120 px instead of +0.
      await page.evaluate(() => {
        const a = document.getElementById('inline');
        if (!(a instanceof HTMLAnchorElement)) throw new Error('missing #inline');
        const s = document.createElement('span');
        s.className = 't';
        s.style.display = 'block';
        s.textContent = 'Title';
        a.textContent = '';
        a.appendChild(s);
      });
      await settle(page);
      const afterBlock = await shape();
      expect(afterBlock.inline, 'FINDING 2: an inline link that gains block children keeps its after plus').toEqual({
        plusAfter: false,
        insideAt: 'span.t',
        inside: 1,
      });
      expect(afterBlock.all).toBe(2);

      // 2. An earlier block child with text becomes the title line placePlus would choose.
      await page.evaluate(() => {
        const a = document.getElementById('posting');
        if (!(a instanceof HTMLAnchorElement)) throw new Error('missing #posting');
        const s = document.createElement('span');
        s.className = 't2';
        s.style.display = 'block';
        s.textContent = 'New Title';
        a.insertBefore(s, a.firstChild);
      });
      await settle(page);
      const afterEarlier = await shape();
      expect(afterEarlier.posting.insideAt, 'FINDING 2: an earlier title line does not take the plus over').toBe('span.t2');
      expect(afterEarlier.all).toBe(2);

      // Control: remove the new title line. The host disconnects, so the plus falls back to .t - proof the
      // re-placement mechanism can move a plus at all, and that step 2 moved it without the slot breaking.
      await page.evaluate(() => {
        document.querySelector('#posting .t2')?.remove();
      });
      await settle(page);
      const afterRemove = await shape();
      expect(afterRemove.posting.insideAt).toBe('span.t');
      expect(afterRemove.all).toBe(2);
    } finally {
      await page.close();
    }
  });

  it('late-styles: a title line hidden after the first scan is re-placed at load', async () => {
    const page = await h.context.newPage();
    try {
      const origin = await h.serveFixture(readFixture('late-styles.html'));
      // The image the fixture requests at the end of its body, answered late. `load` waits for it and
      // DOMContentLoaded does not, so the first scan lands before it - and that ordering is what makes this arm
      // about the `load` re-scan. Measured instead with a late stylesheet: the plus appeared at 1518.9 ms and
      // `load` at 1519.3 ms, so the first scan landed AT `load` and the two events could not be ordered.
      await h.context.route((url: URL) => url.origin === origin && url.pathname === '/late.png', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
        });
      });
      // domcontentloaded, not load: `load` is the event this arm is about, and it must fire after the hide.
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      const read = (): Promise<Record<string, unknown>> =>
        page.evaluate(() => (window as unknown as { __shape: () => Record<string, unknown> }).__shape());

      // Control, read BEFORE anything is hidden: the plus is inside the title line, and it got there from the first
      // scan rather than from `load`. Without this a page that placed it in .m from the start would satisfy
      // everything below without anything ever having moved.
      await waitForPluses(page, 1);
      const start = await read();
      expect(start.all).toBe(1);
      expect(start.insideAt, 'the plus was not inside the title line to begin with').toBe('span.t');
      expect(
        start.loadFired,
        `load fired at ${String(start.loadAt)}ms before the plus was read (DCL ${String(start.dclAt)}ms, plus ${String(start.plusAt)}ms), so this arm cannot be about load`,
      ).toBe(false);

      // Hide the title the way a late stylesheet does: an inline style, so no mutation record and no observed
      // attribute fires. The only code that can move the plus is the `load` re-scan.
      await page.evaluate(() => {
        (window as unknown as { __hideAt: number }).__hideAt = performance.now();
        const t = document.querySelector('#posting .t');
        if (!(t instanceof HTMLElement)) throw new Error('missing #posting .t');
        t.style.display = 'none';
      });
      await page.waitForLoadState('load');
      const shape = await read();

      // The arm is only meaningful if the hide happened BEFORE load: otherwise the load re-scan cannot be what
      // moved the plus, and the assertion below would pass for the wrong reason.
      expect(shape.loadFired, 'load never fired on this page').toBe(true);
      expect(shape.hideAt, 'the title was never hidden').toBeGreaterThan(0);
      expect(shape.loadAt, 'load fired before the hide, so this arm proves nothing').toBeGreaterThan(shape.hideAt as number);
      expect(shape.all).toBe(1);
      // The title line is display:none, so the plus must have left it for the meta line.
      expect(shape.insideAt, 'FINDING 2: a title line hidden after the first scan keeps the plus inside it').toBe('span.m');
      expect(shape.spotDisplay).not.toBe('none');
      expect(shape.hostRendered).toBe(true);
    } finally {
      await page.close();
    }
  });

  it('invisible-title: a title line hidden by visibility or opacity does not take a plus', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('invisible-title.html')), { waitUntil: 'load' });
      await waitForPluses(page, 3);
      const shape = await page.evaluate(() => (window as unknown as { __shape: () => Record<string, unknown> }).__shape());
      // Control: #c3's title line is visible and takes the plus, so the probe reports 'inside' on this page.
      expect(shape.c3).toBe('span.t');
      // Both invisible title lines have a real box (measured 18x18 hosts inside them), so only the visibility and
      // opacity checks can reject them. FINDING 8: they did not, and the plus sat inside the hidden span.
      expect(shape.c1, 'FINDING 8: visibility:hidden takes a plus').toBe('span.m');
      expect(shape.c2, 'FINDING 8: opacity:0 takes a plus').toBe('span.m');
      expect(shape.all).toBe(3);
    } finally {
      await page.close();
    }
  });

  // ---------------------------------------------------------------- the dedup scope and the links it suppresses

  it('reparent: a link moved into an item that already covers its href leaves one plus, and it sends', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('reparent.html')), { waitUntil: 'load' });
      const shape = (): Promise<Record<string, unknown>> =>
        page.evaluate(() => (window as unknown as { __shape: () => Record<string, unknown> }).__shape());

      // Control: two scopes, two pluses - so the probe reports a plus per scope and #two is not simply empty.
      const start = await shape();
      expect(start.all).toBe(2);
      expect(start.inOne).toBe(1);
      expect(start.inTwo).toBe(1);

      await page.evaluate(() => {
        const a = document.getElementById('A');
        const two = document.getElementById('two');
        if (!(a instanceof HTMLAnchorElement) || !(two instanceof HTMLElement)) throw new Error('missing #A or #two');
        two.appendChild(a);
      });
      await settle(page);
      const after = await shape();
      // One host, in #two, and it is the one #C already had. FINDING 5: a re-parented link kept its old scope, so
      // #two held two pluses for one href - and after one was clicked `sentState` made the other a dead plus.
      expect(after.all, 'FINDING 5: a re-parented link keeps its old dedup scope').toBe(1);
      expect(after.inTwo).toBe(1);
      expect(after.inOne).toBe(0);
      expect(after.prevOf).toEqual(['a#C']);

      // The surviving plus is live: it sends the href both links resolve to.
      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(200);
      expect(posts()).toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/abc51'] }));
    } finally {
      await page.close();
    }
  });

  it('reparent-card: a re-parented card link moves its dedup scope, and a rescan keeps it moved', async () => {
    await cardArm(async (page, shape) => {
      const start = await shape();
      // Control: the probe really is reading the card shape - the host is INSIDE the anchor, one per item.
      expect(start.all).toBe(4);
      expect(start.aHostInside, 'the fixture is not the card shape').toBe(true);
      expect(start.perLi).toEqual({ one: 1, two: 1, three: 1, four: 1 });
      expect(start.resolved).toBe('https://boards.greenhouse.io/acme/jobs/h1');

      await page.evaluate(() => {
        const w = window as unknown as { __move: (s: string, d: string) => void };
        w.__move('A', 'two');
      });
      await settle(page);
      const after = await shape();
      console.log('[reparent-card] after the move', JSON.stringify(after));
      // N1: #two already covers this href, so #A's plus has to go and #C's stays. The other two hrefs are untouched.
      expect(after.all, 'N1: a re-parented card link keeps its old dedup scope - two pluses, one href, one item').toBe(3);
      expect(after.perLi).toEqual({ one: 0, two: 1, three: 1, four: 1 });
      expect(after.where).toEqual(['two', 'three', 'four']);

      // The survivor is live: it sends the href both links resolve to.
      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(200);
      expect(posts()).toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://boards.greenhouse.io/acme/jobs/h1'] }));

      // Permanence, the part that made this a HIGH: a `<base>` repoint forces a rescan, and the rescan walked
      // `pluses` and `matched` without ever re-checking a plus's scope.
      await page.evaluate(() => {
        const w = window as unknown as { __repoint: () => void };
        w.__repoint();
      });
      await settle(page);
      const rescanned = await shape();
      console.log('[reparent-card] after the rescan', JSON.stringify(rescanned));
      expect(rescanned.resolved).toBe('https://jobs.lever.co/jobs/h1');
      expect(rescanned.all, 'N1: a rescan does not repair the stale scope').toBe(3);
      expect(rescanned.perLi).toEqual({ one: 0, two: 1, three: 1, four: 1 });
    });
  });

  it('reparent-card: two card links re-parented in one batch, each to a different item', async () => {
    await cardArm(async (_page, shape, call) => {
      const start = await shape();
      expect(start.all).toBe(4);
      await call('__movePair');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-card multi-unit] after two moves', JSON.stringify(after));
      // MULTI-UNIT: both moves land in one batch, each into an item that already covers its href, so both of the
      // moved links lose their plus and both originals keep theirs. A single-unit fixture passes for every version
      // of this bug.
      expect(after.all, 'N1: two concurrent scope moves in one batch').toBe(2);
      expect(after.perLi).toEqual({ one: 0, two: 1, three: 0, four: 1 });
      expect(after.where).toEqual(['two', 'four']);
    });
  });

  it('reparent-card: two card links re-parented into the SAME item in one batch', async () => {
    await cardArm(async (_page, shape, call) => {
      await call('__moveSame');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-card same-item] after two moves into #four', JSON.stringify(after));
      // #four starts with h2. #A brings h1 (no collision, so it moves and takes the entry) and #B then collides with
      // #D's h2, so #B's plus goes. Two pluses in #four for two hrefs, not three for one.
      expect(after.all, 'N1: two links moved into one item in one batch').toBe(3);
      expect(after.perLi).toEqual({ one: 0, two: 1, three: 0, four: 2 });
    });
  });

  it('reparent-card: the item the plus left no longer suppresses a link added to it', async () => {
    await cardArm(async (_page, shape, call) => {
      await call('__move', 'A', 'two');
      await settle(_page);
      // #A's plus goes and the other three hrefs keep theirs.
      expect((await shape()).all, 'N1: the move did not release #A from its old scope').toBe(3);
      // #one is now empty. A stale entry there would suppress this link, which is the consequence review B named.
      await call('__addSame', 'one');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-card stale scope] after the move and an added link', JSON.stringify(after));
      expect(after.perLi.one, 'N1: the stale scope entry suppresses a new link in the item the plus left').toBe(1);
      expect(after.all).toBe(4);
    });
  });

  it('reparent-wrap-card: a re-parented wrapper moves its anchor dedup scope', async () => {
    await wrapArm(async (page, shape, call) => {
      const start = await shape();
      // Control: the probe really is on the card shape with the anchor wrapped, one host per item.
      expect(start.all).toBe(4);
      expect(start.aHostInside, 'the fixture is not the card shape').toBe(true);
      expect(start.perLi).toEqual({ one: 1, two: 1, three: 1, four: 1 });
      expect(start.resolvedA).toBe(WRAP_H1);

      await call('__moveWrap', 'wrapA', 'two');
      await settle(page);
      const after = await shape();
      console.log('[reparent-wrap-card] after the wrapper move', JSON.stringify(after));
      // #two already covers h1, so the moved anchor loses its plus and #one releases the href.
      expect(after.all, 'F7: a re-parented wrapper leaves two pluses for one href in the item it arrived in').toBe(3);
      expect(after.perLi).toEqual({ one: 0, two: 1, three: 1, four: 1 });
      expect(after.perHref[WRAP_H1], 'F7: one href carries two pluses in one item').toBe(1);

      // The survivor is live: it sends the href both links resolve to.
      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(200);
      expect(posts()).toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: [WRAP_H1] }));
    });
  });

  it('reparent-wrap-card: the item a wrapper arrived in holds one plus for that href', async () => {
    await wrapArm(async (_page, shape, call) => {
      await call('__moveWrap', 'wrapA', 'two');
      await settle(_page);
      // A second link to the same href, added inside the item the wrapper arrived in: it is deduped against the
      // survivor, once. Without the fix that item already holds two pluses for this href and this link is a third.
      await call('__addSame', 'two', 'jobs/h1');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-wrap-card duplicate] after the move and a same-href link in #two', JSON.stringify(after));
      expect(after.addedHost, 'F7: the added link got a plus, so the item holds more than one for this href').toBe(false);
      expect(after.perLi.two, 'F7: a re-parented wrapper leaves two pluses for one href in the item it arrived in').toBe(1);
      expect(after.perHref[WRAP_H1], 'F7: one href carries two pluses in one item').toBe(1);
      expect(after.all).toBe(3);
    });
  });

  it('reparent-wrap-card: the item a wrapper left no longer suppresses a link added to it', async () => {
    await wrapArm(async (_page, shape, call) => {
      await call('__moveWrap', 'wrapA', 'two');
      await settle(_page);
      // The stale entry: #one still holds h1, so a fresh link there is suppressed and the item holds a link, no plus.
      await call('__addSame', 'one', 'jobs/h1');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-wrap-card stale scope] after the move and a same-href link in #one', JSON.stringify(after));
      expect(after.addedHost, 'F7: the stale dedup entry suppresses a link added to the item the wrapper left').toBe(true);
      expect(after.all).toBe(4);
      expect(after.perLi.one).toBe(1);
      expect(after.linksPerLi.one).toBe(1);
    });
  });

  it('reparent-wrap-card: a rescan keeps the wrapper move and the released scope', async () => {
    await wrapArm(async (page, shape, call) => {
      await call('__moveWrap', 'wrapA', 'two');
      await settle(page);
      expect((await shape()).all, 'F7: a re-parented wrapper leaves two pluses for one href').toBe(3);
      await call('__repoint');
      await settle(page);
      const rescanned = await shape();
      console.log('[reparent-wrap-card rescan] after a base repoint', JSON.stringify(rescanned));
      expect(rescanned.resolvedA).toBe(WRAP_H1_LEVER);
      expect(rescanned.all, 'F7: a rescan does not repair the stale scope').toBe(3);
      expect(rescanned.perLi).toEqual({ one: 0, two: 1, three: 1, four: 1 });
      // The released scope survives the rescan: a link added to #one still gets a plus.
      await call('__addSame', 'one', 'jobs/h1');
      await settle(page);
      const after = await shape();
      console.log('[reparent-wrap-card rescan then added]', JSON.stringify(after));
      expect(after.addedHost, 'F7: the rescan re-keyed the stale scope and suppressed this link').toBe(true);
    });
  });

  it('reparent-wrap-card: two wrappers re-parented in one batch, both into one item', async () => {
    await wrapArm(async (_page, shape, call) => {
      expect((await shape()).all).toBe(4);
      await call('__moveWrapSame');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-wrap-card multi-unit same item] after two wrapper moves into #two', JSON.stringify(after));
      // MULTI-UNIT: both wrappers land in one batch, each carrying a different href, into ONE item. #two already
      // covers h1, so the h1 wrapper's plus goes and the h2 wrapper's stays and re-keys - measured red before the fix
      // as THREE pluses in #two for two hrefs and four on the page, green after as two and three. A single-wrapper
      // fixture passes for every version of this bug. `linksPerLi.two` is 3 before AND after: it is the DOM control
      // saying the anchors really are in one item, which is what makes the plus count meaningful.
      expect(after.all, 'F7: two re-parented wrappers in one batch leave three pluses for two hrefs in one item').toBe(3);
      expect(after.perLi).toEqual({ one: 0, two: 2, three: 0, four: 1 });
      expect(after.perHref[WRAP_H1], 'F7: one href carries two pluses in one item').toBe(1);
      expect(after.linksPerLi.two, 'the two wrappers did not both land in #two, so this is not a multi-unit batch').toBe(3);
    });
  });

  it('reparent-wrap-card: two wrappers re-parented in one batch, each to a different item', async () => {
    await wrapArm(async (_page, shape, call) => {
      expect((await shape()).all).toBe(4);
      await call('__moveWrapPair');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-wrap-card multi-unit pair] after two wrapper moves, one per item', JSON.stringify(after));
      // The other multi-unit direction: one wrapper per item, both colliding with the href already there.
      expect(after.all, 'F7: two re-parented wrappers in one batch leave four pluses for two hrefs').toBe(2);
      expect(after.perLi).toEqual({ one: 0, two: 1, three: 0, four: 1 });
    });
  });

  it('reparent-wrap-card: a base repoint after the wrapper move does not re-key the stale scope', async () => {
    await wrapArm(async (_page, shape, call) => {
      await call('__moveWrap', 'wrapA', 'two');
      await settle(_page);
      // The corruption channel: a repoint forces a rescan, and `refresh` re-keys whatever scope the plus still points
      // at. With a stale scope that is the item the wrapper LEFT, so the old item suppresses the NEW href and the new
      // item keeps its duplicate. It needs a resolution change that never touches the anchor, because an href
      // attribute change on the anchor would put it in `touched` and repair via `rePlace`.
      await call('__repoint');
      await settle(_page);
      const rescanned = await shape();
      console.log('[reparent-wrap-card repoint channel] after the move and a base repoint', JSON.stringify(rescanned));
      expect(rescanned.resolvedA).toBe(WRAP_H1_LEVER);
      expect(rescanned.perLi.two, 'F7: the base repoint re-keyed the stale scope and left a duplicate in the new item').toBe(1);
      expect(rescanned.perLi.one, 'F7: the stale scope still suppresses the item the wrapper left').toBe(0);
      await call('__addSame', 'one', 'jobs/h1');
      await settle(_page);
      const after = await shape();
      console.log('[reparent-wrap-card repoint channel then added]', JSON.stringify(after));
      expect(after.addedHost, 'F7: the base repoint re-keyed the stale scope with the new href and suppressed this link').toBe(true);
    });
  });

  it('reparent-wrap-card: detaching a wrapper still prunes its link, so the move fix does not leak', async () => {
    // A CONTROL, green before and after: the fix adds a `touched` branch for a CONNECTED removed subtree, and this is
    // the disconnected one. It proves the two branches did not swap - the prune still runs and `matched` still empties.
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('reparent-wrap-card.html')), { waitUntil: 'load' });
      await waitForPluses(page, 4);
      expect(await matchedCount(page)).toBe(4);
      await page.evaluate(() => {
        (window as unknown as { __detachWrap: (s: string) => void }).__detachWrap('wrapA');
      });
      await settle(page);
      expect(await plusCount(page), 'F4: detaching the wrapper left its plus behind').toBe(3);
      expect(await matchedCount(page), 'F4: a detached wrapper link stayed in matched').toBe(3);
    } finally {
      await page.close();
    }
  });

  it('href removed: a card link whose href attribute is removed loses its plus', async () => {
    await hrefArm(async (page, shape) => {
      const start = await shape();
      console.log('[href removed] start', JSON.stringify(start.small), 'total', start.total);
      // Control: the card shape really is inside mode, and #C has no href attribute so it has no plus.
      expect(start.small.A?.hosts, 'the fixture is not the card shape').toBe(1);
      expect(start.small.A?.after).toBe(false);
      expect(start.small.C?.hasHref).toBe(false);
      expect(start.small.C?.hosts).toBe(0);
      expect(start.total).toBe(302);

      await fixtureCall(page, '__removeHref', 'A');
      await settle(page);
      const after = await shape();
      console.log('[href removed] after removing the href attribute from #A', JSON.stringify(after.small), 'total', after.total);
      expect(after.small.A?.hasHref).toBe(false);
      expect(
        (after.small.A?.hosts ?? 0) + (after.small.A?.after ? 1 : 0),
        'F8: an anchor whose href attribute was removed kept its plus',
      ).toBe(0);
      expect(after.total, 'F8: an anchor whose href attribute was removed kept its plus').toBe(301);
      // Only THIS anchor: the neighbour and all 300 generated links are untouched.
      expect(after.small.B?.hosts).toBe(1);
      expect(after.bigHosts).toBe(300);
    });
  });

  it('href added: a link with no href attribute takes one and gets a plus', async () => {
    // The MIRROR the round-3 brief asks to check. It is a CONTROL, green before and after: an added href makes
    // `isJobLink` true, so round 2's gate already let it through. Written down because the asymmetry is the finding -
    // removal was the only direction the gate closed.
    await hrefArm(async (page, shape) => {
      const start = await shape();
      expect(start.small.C?.hasHref).toBe(false);
      expect(start.small.C?.hosts).toBe(0);

      await fixtureCall(page, '__addHref', 'C', 'jobs/h3');
      await settle(page);
      const after = await shape();
      console.log('[href added] after giving #C an href attribute', JSON.stringify(after.small), 'total', after.total);
      expect(after.small.C?.hasHref).toBe(true);
      expect(
        (after.small.C?.hosts ?? 0) + (after.small.C?.after ? 1 : 0),
        'F8 mirror: an href attribute ADDED to a href-less anchor did not reach consider',
      ).toBe(1);
      expect(after.total, 'the added link did not get a plus').toBe(303);
    });
  });

  it('href removed from a link with no plus: nothing to drop, and nothing breaks', async () => {
    // Control for the other half of the gate: #C has no plus, so `isJobLink || pluses.has` is false and the record
    // falls through to the ancestor walk, which finds no link under it. Giving it an href afterwards must still work.
    await hrefArm(async (page, shape) => {
      await fixtureCall(page, '__removeHref', 'C');
      await settle(page);
      const afterRemove = await shape();
      console.log('[href removed, no plus] after removing an href attribute from a link that had none', JSON.stringify(afterRemove.small));
      expect(afterRemove.small.C?.hasHref).toBe(false);
      expect(afterRemove.total, 'a href removal on a link with no plus changed the plus count').toBe(302);

      await fixtureCall(page, '__addHref', 'C', 'jobs/h3');
      await settle(page);
      const afterAdd = await shape();
      console.log('[href removed, no plus] then giving it an href back', JSON.stringify(afterAdd.small));
      expect(
        (afterAdd.small.C?.hosts ?? 0) + (afterAdd.small.C?.after ? 1 : 0),
        'F8: a link that lost and regained its href attribute never came back',
      ).toBe(1);
      expect(afterAdd.total).toBe(303);
    });
  });

  it('matched prune: an anchor with no href attribute and no plus is pruned when it is detached', async () => {
    // F9, the residual hole in F4's bound. Shape, as measured by the re-review: hrefs removed from linked-plus
    // anchors, a rescan that drops the pluses, then the anchors detached. `reconcile` cannot reach them because
    // `pluses` no longer holds them, and the prune's `isJobLink` gate is false for all 300.
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('href-removed.html')), { waitUntil: 'load' });
      await waitForPluses(page, 302);
      const shape = (): Promise<HrefShape> =>
        page.evaluate(() => (window as unknown as { __shape: () => HrefShape }).__shape());
      expect(await matchedCount(page), 'the fixture did not start with 302 matched links').toBe(302);

      // Step 1: the href attribute goes from all 300, in one synchronous loop so it is one batch.
      await fixtureCall(page, '__clearHrefAll');
      await settle(page);
      const cleared = await shape();
      console.log('[matched prune] after clearing 300 href attributes', cleared.bigHosts, cleared.bigWithHref, await matchedCount(page));
      expect(cleared.bigWithHref, 'the href attributes were not all removed').toBe(0);
      // `bigHosts` is deliberately NOT asserted here: with F8 fixed the pluses come off in this step, and with F8
      // unfixed they come off in the next. Asserting it here would make this arm red for F8's reason, not F9's.

      // Step 2: a rescan. `refresh` reads `link.href`, which is now the empty string, the matcher refuses it and
      // `removePlus` runs - leaving 300 anchors in `matched` with no plus and no href attribute.
      await fixtureCall(page, '__repoint');
      await settle(page);
      const rescanned = await shape();
      const afterRescan = await matchedCount(page);
      console.log('[matched prune] after the rescan', rescanned.bigHosts, afterRescan);
      expect(rescanned.bigHosts, 'the rescan did not drop the pluses, so this arm is not in the state F9 describes').toBe(0);
      expect(afterRescan, 'the rescan pruned links it should only have re-keyed').toBe(302);

      // Step 3: detach the container. One removedNodes record whose target is the parent.
      await fixtureCall(page, '__detachBig');
      await settle(page);
      const detached = await shape();
      const afterDetach = await matchedCount(page);
      console.log('[matched prune] after detaching the container', detached.bigConnected, detached.bigLinks, afterDetach);
      expect(detached.bigConnected, 'the container was not detached, so the prune was never exercised').toBe(0);
      // #A and #B are still in the document, so 2 is the whole correct answer.
      expect(afterDetach, 'F9: 300 detached anchors with no href attribute stayed in matched for the life of the page').toBe(2);
    } finally {
      await page.close();
    }
  });

  it('matched prune, node site: one anchor whose href was removed and then detached also leaves matched', async () => {
    // F9's SECOND site. The arm above detaches a subtree, so the prune walks descendants; here the removed node IS
    // the anchor, which takes the `node` branch. Same gate, same hole, and reachable on its own: #A earns a plus,
    // loses its href attribute (F8's fix drops the plus, but `removePlus` deliberately leaves `matched` alone so
    // `reMakeLost` can re-make it), and is then detached - so nothing but the prune can reach it.
    await hrefArm(async (page, shape) => {
      // `small.A` is typed `| null`, so the reads are optional-chained: a null reads as `undefined` and the arm is
      // red for the same reason, which is the safe side.
      expect((await shape()).small.A?.hosts, 'the control anchor did not start with a plus').toBe(1);

      await fixtureCall(page, '__removeHref', 'A');
      await settle(page);
      const dropped = await shape();
      console.log('[matched prune, node site] after removing the href attribute', JSON.stringify(dropped.small.A), await matchedCount(page));
      expect(dropped.small.A?.hosts, 'F8: the plus did not come off the anchor').toBe(0);
      // The control that this arm is in F9's state: the plus is gone but the link is still remembered.
      expect(await matchedCount(page), 'dropping the plus also pruned matched, so this arm never reaches F9').toBe(302);

      await fixtureCall(page, '__detach', 'A');
      await settle(page);
      const afterDetach = await matchedCount(page);
      console.log('[matched prune, node site] after detaching the anchor', afterDetach);
      // #B and the 300 generated links are still in the document, so 301 is the whole correct answer.
      expect(afterDetach, 'F9: a detached anchor with no href attribute stayed in matched for the life of the page').toBe(301);
    });
  });
});
