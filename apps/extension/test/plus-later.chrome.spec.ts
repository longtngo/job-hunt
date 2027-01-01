// The plus signs after a mode change, a late reply or late rules, and the links a page takes away (real Chrome). See plus-signs.ts.
import { describe, expect, it } from 'vitest';
import type { Page, Route } from 'playwright';
import { launchWithExtension, matchedCount, refuseState, seedRules, type Harness } from './harness';
import { TEXTS } from '../src/texts';
import { STATE_RETRY_MS, STATE_TRIES } from '../src/content/state';
import { readFixture, plusCount, waitForPluses, settle, axNames } from './plus';
import { h, posts, setup } from './plus-signs';

describe('plus signs (real Chrome)', () => {
  setup();

  // N2: `applyPlacement`'s mode-change branch rebuilds the plus and never rendered it, so a href that had already
  // been sent came back as a plain unlabelled badge. Both arms below change the mode and then read the rebuilt plus.

  it('mode change: a rebuilt plus keeps the check its href already earned', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('mode-change.html')), { waitUntil: 'load' });
      await waitForPluses(page, 1);
      const shape = (): Promise<Record<string, unknown>> =>
        page.evaluate(() => (window as unknown as { __shape: () => Record<string, unknown> }).__shape());
      // Control: the plus really starts inside the title line, so the mode change below is a real mode change.
      expect((await shape()).insideAt).toBe('span.t');

      // A DELTA, not an absolute count: `posts()` reads the describe's SHARED fake API, which earlier arms have
      // already written to. Measured - the full suite reached this arm with 10 POSTs already recorded, so an absolute
      // `toHaveLength(1)` failed here while passing under `-t "mode change"`.
      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(300);
      expect(posts(), 'the click posted nothing').toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/mc'] }));

      // Both block descendants go, so placePlus now says 'after' and the plus is rebuilt.
      await page.evaluate(() => {
        const w = window as unknown as { __dropBlocks: () => void };
        w.__dropBlocks();
      });
      await settle(page);
      const after = await shape();
      console.log('[mode change] after', JSON.stringify(after));
      expect(after.plusAfter, 'N2: the mode-change branch did not run').toBe(true);
      const names = await axNames(page);
      console.log('[mode change] ax names', JSON.stringify(names));
      // The rebuilt badge must carry the state the href earned, not build()'s default.
      expect(names, 'N2: the rebuilt plus lost the check the href earned').toContain(TEXTS.sent);
      expect(names, 'N2: the rebuilt plus is back to the unsent label').not.toContain(TEXTS.plusLabel);

      // A check ignores further clicks, so this click sends nothing - that half is correct by design. What was wrong
      // was the badge: the user was shown an unsent plus that did nothing when clicked.
      const sent = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(300);
      expect(posts(), 'a check accepted a second click and posted again').toHaveLength(sent);
    } finally {
      await page.close();
    }
  });

  it('mode change: a rebuilt plus whose send failed still retries', async () => {
    const guard = await launchWithExtension();
    try {
      await seedRules(guard.worker);
      const page = await guard.context.newPage();
      try {
        await page.goto(await guard.serveFixture(readFixture('mode-change.html')), { waitUntil: 'load' });
        await waitForPluses(page, 1);
        guard.api.postStatus = 403;
        await page.locator('span[data-jh-plus]').first().click();
        await page.waitForTimeout(300);
        const sent = (): Harness['api']['requests'] =>
          guard.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');
        // The refusal bubble is NOT asserted here: this plus is inside-mode, so its host is aria-hidden and nothing
        // inside its closed root reaches the accessibility tree (measured). The POST and the stored state are the
        // evidence that the send failed; the label below is what the rebuild has to carry.
        expect(sent(), 'the refused click did not post').toHaveLength(1);
        expect(sent()[0]?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/mc'] }));

        await page.evaluate(() => {
          const w = window as unknown as { __dropBlocks: () => void };
          w.__dropBlocks();
        });
        await settle(page);
        const shape = (): Promise<Record<string, unknown>> =>
          page.evaluate(() => (window as unknown as { __shape: () => Record<string, unknown> }).__shape());
        expect((await shape()).plusAfter, 'N2: the mode-change branch did not run').toBe(true);
        const names = await axNames(page);
        console.log('[mode change retry] ax names', JSON.stringify(names));
        // The X and the retry label survive the rebuild, so the click is live again.
        expect(names, 'N2: the rebuilt plus lost the retry state').toContain(TEXTS.retry);
        expect(names).not.toContain(TEXTS.plusLabel);

        guard.api.postStatus = 201;
        await page.locator('span[data-jh-plus]').first().click();
        await page.waitForTimeout(300);
        expect(sent(), 'N2: the rebuilt plus is a dead click - it sends nothing').toHaveLength(2);
        expect(sent().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/mc'] }));
      } finally {
        await page.close();
      }
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // N3: the observer watched `href` only, so a style or class change produced no record at all and `placePlus` was
  // never re-run. The sharp form is a card hidden at load: it gets no plus, and revealing it never produces one.

  it('reveal-card: a card hidden at load gets a plus when it is revealed', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('reveal-card.html')), { waitUntil: 'load' });
      await waitForPluses(page, 2);
      type Revealed = { all: number; per: Record<string, number>; where: string[] };
      const shape = (): Promise<Revealed> =>
        page.evaluate(() => (window as unknown as { __shape: () => Revealed }).__shape());
      const call = (fn: string): Promise<void> =>
        page.evaluate((f: string) => {
          const w = window as unknown as Record<string, () => void>;
          w[f]();
        }, fn);

      const start = await shape();
      console.log('[reveal-card] at load', JSON.stringify(start));
      // Control: the two visible cards each have a plus, so the page is not simply empty, and the hidden one has none.
      expect(start.per).toEqual({ acc: 0, shown: 1, keep: 1 });

      await call('__reveal');
      await settle(page);
      const after = await shape();
      console.log('[reveal-card] after the reveal', JSON.stringify(after));
      expect(after.per.acc, 'N3: a card hidden at load and revealed later never gets a plus').toBe(1);
      expect(after.all).toBe(3);
      expect(after.where).toEqual(['acc', 'shown', 'keep']);

      // The plus is live: it sends its own href.
      const before = posts().length;
      await page.locator('#acc span[data-jh-plus]').first().click();
      await page.waitForTimeout(200);
      expect(posts()).toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/r1'] }));
    } finally {
      await page.close();
    }
  });

  it('reveal-card: hiding an ancestor drops the plus, and showing it again brings it back', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('reveal-card.html')), { waitUntil: 'load' });
      await waitForPluses(page, 2);
      type Revealed = { all: number; per: Record<string, number>; where: string[] };
      const shape = (): Promise<Revealed> =>
        page.evaluate(() => (window as unknown as { __shape: () => Revealed }).__shape());
      const call = (fn: string): Promise<void> =>
        page.evaluate((f: string) => {
          const w = window as unknown as Record<string, () => void>;
          w[f]();
        }, fn);

      const start = await shape();
      expect(start.per).toEqual({ acc: 0, shown: 1, keep: 1 });

      await call('__hideShown');
      await settle(page);
      const hidden = await shape();
      console.log('[reveal-card] after hiding #shown', JSON.stringify(hidden));
      // `placePlus` rejects a title line whose box is 0x0 inside a `display:none` ancestor; the record was the gap.
      expect(hidden.per.shown, 'N3: hiding an ancestor left the plus behind').toBe(0);
      expect(hidden.per.keep, 'N3: hiding one card took another card\'s plus').toBe(1);
      expect(hidden.all).toBe(1);

      await call('__showShown');
      await settle(page);
      const shown = await shape();
      console.log('[reveal-card] after showing #shown again', JSON.stringify(shown));
      expect(shown.per.shown, 'N3: showing an ancestor again did not bring the plus back').toBe(1);
      expect(shown.all).toBe(2);
    } finally {
      await page.close();
    }
  });

  // N4: `matched` remembers every link that has had a plus, and only a rescan pruned it - so 1,000 detached anchors
  // were retained, and every rescan then walked the whole set. The count is read through the content script's own
  // test-only hook, because no DOM-visible channel reports it.

  it('churn: a detached link leaves the matched set, and the control proves the read', async () => {
    const N = 1_000;
    type Read = { matched: number; hosts: number; links: number };
    const read = async (page: Page): Promise<Read> => {
      const dom = await page.evaluate(() => (window as unknown as { __shape: () => { hosts: number; links: number } }).__shape());
      return { matched: await matchedCount(page), hosts: dom.hosts, links: dom.links };
    };
    const call = (page: Page, fn: string, arg?: number): Promise<void> =>
      page.evaluate((o: { fn: string; n?: number }) => {
        const w = window as unknown as Record<string, (n?: number) => void>;
        w[o.fn](o.n);
      }, { fn, n: arg });
    // Every arm runs and reports; the assertions are last, so one arm's leak cannot hide the others.
    const R: Record<string, Read> = {};
    const put = async (page: Page, key: string): Promise<void> => {
      R[key] = await read(page);
      console.log(`[churn ${key}] ${JSON.stringify(R[key])}`);
    };

    // Arm A: plus, then lose it, then detach.
    const a = await h.context.newPage();
    try {
      await a.goto(await h.serveFixture(readFixture('churn.html')), { waitUntil: 'load' });
      await a.waitForTimeout(600);
      await call(a, '__churn', N);
      await a.waitForTimeout(1_200);
      await put(a, 'A.churned');
      await call(a, '__breakAll');
      await a.waitForTimeout(1_200);
      await put(a, 'A.broken');
      await call(a, '__detachAll');
      await a.waitForTimeout(1_200);
      await put(a, 'A.detached');
    } finally {
      await a.close();
    }

    // Arm B, the control that makes A mean something: the SAME detach on links that never lost their plus.
    const b = await h.context.newPage();
    try {
      await b.goto(await h.serveFixture(readFixture('churn.html')), { waitUntil: 'load' });
      await b.waitForTimeout(600);
      await call(b, '__churn', N);
      await b.waitForTimeout(1_200);
      await put(b, 'B.churned');
      await call(b, '__detachAll');
      await b.waitForTimeout(1_200);
      await put(b, 'B.detached');
    } finally {
      await b.close();
    }

    // Arm C: two churn rounds on links that stay connected. Nothing prunes those, and finding 3 requires them to
    // stay: a link whose plus was removed by a non-job resolution has to come back when it is one again.
    const c = await h.context.newPage();
    try {
      await c.goto(await h.serveFixture(readFixture('churn.html')), { waitUntil: 'load' });
      await c.waitForTimeout(600);
      await call(c, '__churn', N);
      await c.waitForTimeout(1_200);
      await call(c, '__breakAll');
      await c.waitForTimeout(1_200);
      await call(c, '__churn', N);
      await c.waitForTimeout(1_200);
      await call(c, '__breakAll');
      await c.waitForTimeout(1_200);
      await put(c, 'C.broken2');
    } finally {
      await c.close();
    }

    expect(R['A.churned'].matched, 'A: the churned links never entered matched').toBe(N);
    expect(R['A.broken'].matched, 'A: losing the plus removed the link from matched').toBe(N);
    expect(R['A.detached'].matched, 'N4: 1,000 anchors detached from the document stayed in matched').toBe(0);
    expect(R['A.detached'].hosts).toBe(0);
    // The control: the same detach on links that still had their plus DOES prune, by walking `pluses`. Without it,
    // arm A reading 0 would not show that the prune is what did it.
    expect(R['B.churned'].matched).toBe(N);
    expect(R['B.detached'].matched, 'B: the control did not prune, so arm A is not measuring what I think').toBe(0);
    // Arm C is the ceiling, not the fix: a connected link that lost its plus stays by design.
    expect(R['C.broken2'].matched, 'C: two rounds did not accumulate as measured').toBe(2 * N);
    expect(R['C.broken2'].hosts).toBe(0);
  });

  it('dedup-survivor: removing the link that holds a suppressed plus gives the survivor its own', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('dedup-survivor.html')), { waitUntil: 'load' });
      type At = { present: boolean; plusAfter: boolean };
      type Dup = { all: number; title: At; apply: At; solo: At };
      const shape = (): Promise<Dup> =>
        page.evaluate(() => (window as unknown as { __shape: () => Dup }).__shape());

      // Control: #title holds the plus, #apply is deduped against it, and #solo (its own scope) has one.
      const start = await shape();
      expect(start.all).toBe(2);
      expect(start.title).toEqual({ present: true, plusAfter: true });
      expect(start.apply).toEqual({ present: true, plusAfter: false });
      expect(start.solo).toEqual({ present: true, plusAfter: true });

      await page.evaluate(() => {
        const t = document.getElementById('title');
        if (!t) throw new Error('missing #title');
        t.remove();
      });
      await settle(page);
      const after = await shape();
      // FINDING 6: releasing the href left the survivor plus-less until its own href changed. Asserted before the
      // count so a red names the finding: two hosts either way, but a different link holding one of them.
      expect(after.apply, 'FINDING 6: the survivor is left plus-less').toEqual({ present: true, plusAfter: true });
      expect(after.all).toBe(2);
      expect(after.title.present).toBe(false);
      expect(after.solo).toEqual({ present: true, plusAfter: true });

      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(200);
      expect(posts()).toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/abc61'] }));
    } finally {
      await page.close();
    }
  });

  it('lever: one plus per posting when the title and Apply links sit in different parents', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('lever-postings.html')), { waitUntil: 'load' });
      await settle(page);
      const perPosting = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.posting')).map((p) => p.querySelectorAll('span[data-jh-plus]').length),
      );
      expect(await page.locator('span[data-jh-plus]').count(), 'two pluses per posting').toBe(5);
      expect(perPosting).toEqual([1, 1, 1, 1, 1]);

      const before = posts().length;
      await page.locator('.posting').nth(2).locator('span[data-jh-plus]').click();
      await page.waitForTimeout(200);
      expect(posts()).toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://jobs.lever.co/acme/lv3'] }));
    } finally {
      await page.close();
    }
  });

  it('lever: a div.posting inside a list item does not split the item\'s dedup scope', async () => {
    const page = await h.context.newPage();
    try {
      const href = 'https://jobs.lever.co/acme/lidiv1';
      await page.goto(
        await h.serveFixture(
          `<!doctype html><html><body><ul><li id="item"><div class="posting"><a href="${href}">Title</a></div>` +
            `<div class="apply"><a href="${href}">Apply</a></div></li></ul></body></html>`,
        ),
        { waitUntil: 'load' },
      );
      await settle(page);
      expect(await page.locator('#item span[data-jh-plus]').count()).toBe(1);
    } finally {
      await page.close();
    }
  });

  it('dedup-survivor: removing the whole item does not hang, and leaves no plus inside it (Dice hang)', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('dedup-survivor.html')), { waitUntil: 'load' });
      await page.evaluate(() => {
        const dup = document.getElementById('dup');
        if (!dup) throw new Error('missing #dup');
        (window as unknown as { __dup: HTMLElement }).__dup = dup;
        dup.remove();
      });
      type Counts = { doc: number; inside: number };
      // A hung page hangs Playwright calls too, so every call after the removal races a timer.
      const counts = async (): Promise<Counts | 'hung'> => {
        let timer: NodeJS.Timeout | undefined;
        const hung = new Promise<'hung'>((resolve) => {
          timer = setTimeout(() => resolve('hung'), 5000);
        });
        const work = (async (): Promise<Counts> => {
          await settle(page);
          return page.evaluate(() => ({
            doc: document.querySelectorAll('span[data-jh-plus]').length,
            inside: (window as unknown as { __dup: HTMLElement }).__dup.querySelectorAll('span[data-jh-plus]').length,
          }));
        })();
        work.catch(() => undefined);
        try {
          return await Promise.race([work, hung]);
        } finally {
          clearTimeout(timer);
        }
      };
      expect(await counts()).toEqual({ doc: 1, inside: 0 });
      await page.evaluate(() => document.body.appendChild(document.createElement('div')));
      expect(await counts()).toEqual({ doc: 1, inside: 0 });
    } finally {
      await page.close({ runBeforeUnload: false });
    }
  });

  it('moved href: the old href goes to a same-href sibling in the item', async () => {
    const page = await h.context.newPage();
    try {
      const html =
        '<!doctype html><meta charset="utf-8"><ul><li id="i">' +
        '<a id="A" href="https://jobs.lever.co/acme/x1">A</a> <a id="B" href="https://jobs.lever.co/acme/x1">B</a></li></ul>';
      await page.goto(await h.serveFixture(html), { waitUntil: 'load' });
      await settle(page);
      const shape = (): Promise<{ a: boolean; b: boolean; hosts: number }> =>
        page.evaluate(() => ({
          a: !!document.getElementById('A')?.nextElementSibling?.hasAttribute('data-jh-plus'),
          b: !!document.getElementById('B')?.nextElementSibling?.hasAttribute('data-jh-plus'),
          hosts: document.querySelectorAll('#i span[data-jh-plus]').length,
        }));
      expect(await shape()).toEqual({ a: true, b: false, hosts: 1 });
      await page.evaluate(() => {
        (document.getElementById('A') as HTMLAnchorElement).href = 'https://jobs.lever.co/acme/y2';
      });
      await settle(page);
      expect(await shape()).toEqual({ a: true, b: true, hosts: 2 });
    } finally {
      await page.close({ runBeforeUnload: false });
    }
  });

  it('a release at load with no DOM write still hands off', async () => {
    const page = await h.context.newPage();
    try {
      // The rules reach the content script after DOMContentLoaded, so a plus only exists once the page has been
      // parsed. A held image keeps `load` away until A has its plus; then the page makes A its own scope through an
      // attribute the observer does not watch, so only onLoad -> rePlaceAll -> moveScope sees it, and that path
      // writes nothing to the DOM.
      let held: Route | undefined;
      await page.route('**/hold.png', (route) => {
        held = route;
      });
      const html =
        '<!doctype html><meta charset="utf-8"><div id="d">' +
        '<a id="A" href="https://jobs.lever.co/acme/x1">A</a> <a id="B" href="https://jobs.lever.co/acme/x1">B</a></div>' +
        '<img src="/hold.png">';
      await page.goto(await h.serveFixture(html), { waitUntil: 'commit' });
      expect(await waitForPluses(page, 1)).toBe(1);
      expect(held, 'the image request is held, so load has not fired').toBeDefined();
      await page.evaluate(() => document.getElementById('A')?.setAttribute('role', 'listitem'));
      await held?.abort();
      await page.waitForLoadState('load');
      await settle(page);
      const bPlus = await page.evaluate(() => !!document.getElementById('B')?.nextElementSibling?.hasAttribute('data-jh-plus'));
      expect(bPlus, 'B has no plus after A became its own scope').toBe(true);
    } finally {
      await page.close({ runBeforeUnload: false });
    }
  });

  // ---------------------------------------------------------------- a removed plus comes back, and a removed <base> counts

  it('base round trip: a plus removed by a non-job resolution comes back when it changes back', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('base-repoint.html')), { waitUntil: 'load' });
      // Control: the probe can see a plus, and can see it removed.
      expect(await waitForPluses(page, 1)).toBe(1);

      await page.evaluate(() => {
        const b = document.querySelector('base');
        if (!b) throw new Error('missing <base>');
        b.setAttribute('href', 'https://example.com/');
      });
      expect(await waitForPluses(page, 0)).toBe(0);

      // Back to a job board. The anchor's own href attribute never changed, so only a rescan that re-consideres
      // links WITHOUT a plus can bring it back. FINDING 3: nothing did.
      await page.evaluate(() => {
        const b = document.querySelector('base');
        if (!b) throw new Error('missing <base>');
        b.setAttribute('href', 'https://boards.greenhouse.io/acme/');
      });
      expect(await waitForPluses(page, 1), 'FINDING 3: a removed plus is not re-made when the resolution changes back').toBe(1);
      const resolved = await page.evaluate(() => (document.querySelector('#list a') as HTMLAnchorElement | null)?.href ?? '');
      expect(resolved).toBe('https://boards.greenhouse.io/acme/jobs/4242');

      // And the re-made plus is live, on a href never sent before.
      const before = posts().length;
      await page.locator('span[data-jh-plus]').first().click();
      await page.waitForTimeout(200);
      expect(posts()).toHaveLength(before + 1);
      expect(posts().at(-1)?.body).toBe(JSON.stringify({ urls: ['https://boards.greenhouse.io/acme/jobs/4242'] }));
    } finally {
      await page.close();
    }
  });

  it('pushState back: a plus removed by a deeper path comes back when the resolution is the job again', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto('https://boards.greenhouse.io/acme/', { waitUntil: 'load' });
      expect(await waitForPluses(page, 1)).toBe(1);

      await page.evaluate(() => history.pushState({}, '', '/acme/jobs/77/deep/'));
      expect(await waitForPluses(page, 0)).toBe(0);

      await page.evaluate(() => history.pushState({}, '', '/acme/'));
      expect(await waitForPluses(page, 1), 'FINDING 3: pushState back does not re-make a removed plus').toBe(1);
      const resolved = await page.evaluate(() => (document.querySelector('#list a') as HTMLAnchorElement | null)?.href ?? '');
      expect(resolved).toBe('https://boards.greenhouse.io/acme/jobs/77');
    } finally {
      await page.close();
    }
  });

  it('a removed <base> element removes the plus instead of leaving it stale', async () => {
    const page = await h.context.newPage();
    try {
      await page.goto(await h.serveFixture(readFixture('base-repoint.html')), { waitUntil: 'load' });
      expect(await waitForPluses(page, 1)).toBe(1);
      const recorded = await page.evaluate(() => (document.querySelector('#list a') as HTMLAnchorElement | null)?.href ?? '');
      expect(recorded).toBe('https://boards.greenhouse.io/acme/jobs/4242');

      // Removing the element changes every relative resolution, with no attribute mutation on the anchor and no
      // added node. FINDING 4: runBatch read addedNodes only, so the plus stayed beside a link that had moved.
      await page.evaluate(() => {
        const b = document.querySelector('base');
        if (!b) throw new Error('missing <base>');
        b.remove();
      });
      expect(await waitForPluses(page, 0), 'FINDING 4: a removed <base> leaves a stale plus').toBe(0);
      const now = await page.evaluate(() => (document.querySelector('#list a') as HTMLAnchorElement | null)?.href ?? '');
      expect(now).not.toBe(recorded);
    } finally {
      await page.close();
    }
  });

  // ---------------------------------------------------------------- the send round trip

  it('a reply that lands after the batch does not mark the href it moved to as sent', async () => {
    // A server whose POST answers late, so the reconcile batch definitely runs before the reply. Reachable without
    // a hostile page: any re-render during the round trip.
    const slow = await launchWithExtension();
    try {
      await seedRules(slow.worker);
      slow.api.postDelayMs = 1_500;
      const page = await slow.context.newPage();
      await page.goto(await slow.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      await waitForPluses(page, 8);

      const OLD = 'https://boards.greenhouse.io/acme/jobs/LATE1';
      const NEW = 'https://jobs.lever.co/acme/latenew';
      const setFirst = (href: string): Promise<unknown> =>
        page.evaluate((h) => {
          const a = document.querySelectorAll('#jobs a')[0];
          if (!(a instanceof HTMLAnchorElement)) throw new Error('missing the first job link');
          a.href = h;
        }, href);
      await setFirst(OLD);
      await waitForPluses(page, 8);

      const host = page.locator('span[data-jh-plus]').first();
      await host.click();
      await page.waitForTimeout(300); // inside the 1.5 s window
      await setFirst(NEW);
      await settle(page); // the batch runs: the recorded href moves to NEW
      await page.waitForTimeout(2_000); // the late reply lands

      const sent = (): Harness['api']['requests'] => slow.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');
      expect(sent()).toHaveLength(1);
      // OLD is what was actually sent, so OLD keeps its state and is never sent twice.
      expect(sent()[0]?.body).toBe(JSON.stringify({ urls: [OLD] }));

      // The plus now belongs to NEW, which was never sent: no check it did not earn. FINDING 1: the reply re-read
      // the live href, so NEW showed a check and a second click returned early and could never be sent.
      expect((await axNames(page)).some((n) => n === TEXTS.sent), 'FINDING 1: the moved-to href shows a check it never earned').toBe(false);

      const before = sent().length;
      await host.click();
      await page.waitForTimeout(300);
      expect(sent(), 'FINDING 1: the new href is never sent').toHaveLength(before + 1);
      expect(sent()[sent().length - 1]?.body).toBe(JSON.stringify({ urls: [NEW] }));
    } finally {
      await slow.close().catch(() => undefined);
    }
  });

  it('a second failure inside the bubble window does not let the first timer hide it early', async () => {
    const guard = await launchWithExtension();
    try {
      await seedRules(guard.worker);
      const page = await guard.context.newPage();
      await page.goto(await guard.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      await waitForPluses(page, 8);
      const shown = async (text: string): Promise<boolean> => (await axNames(page)).some((n) => n === text);
      const host = page.locator('span[data-jh-plus]').first();

      guard.api.postStatus = 403;
      await host.click();
      await page.waitForTimeout(300);
      expect(await shown(TEXTS.refused(403))).toBe(true);

      // A second failure about a second later. The first bubble's hide timer fires inside the second bubble's own
      // window, so without the cancel the second bubble is already gone at the reading below (FINDING 11).
      await page.waitForTimeout(1_000);
      guard.api.postStatus = 500;
      await host.click();
      await page.waitForTimeout(300);
      expect(await shown(TEXTS.refused(500))).toBe(true);

      await page.waitForTimeout(1_000); // ~1.3 s after the second reply, inside its 2 s window
      expect(await shown(TEXTS.refused(500)), 'FINDING 11: the first failure\'s timer hid the second bubble').toBe(true);

      await page.waitForTimeout(1_000); // ~2.3 s after it: the bubble is still bounded
      expect(await shown(TEXTS.refused(500))).toBe(false);
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // ---------------------------------------------------------------- rules that arrive after the page loaded

  it('rules that arrive after the page loaded still produce plus signs, without a reload', async () => {
    const late = await launchWithExtension();
    try {
      // The first-run shape: no cached rules and a fresh retry clock, so a `state` request reports none. The rules
      // endpoint must refuse FIRST: the worker's install-time fetch is still in flight, and measured it can land
      // after the clear below and store the repo list, which would make this arm pass for the wrong reason.
      late.api.rulesStatus = 500;
      await late.worker.evaluate(async () => {
        // One it has answered already may still be on its way with good rules: let it land before they are dropped.
        await (globalThis as unknown as { jhRefreshRules: () => Promise<unknown> }).jhRefreshRules();
        await chrome.storage.local.remove(['rules', 'rulesAt']);
        return chrome.storage.local.set({ rulesTriedAt: Date.now() });
      });
      const page = await late.context.newPage();
      await page.goto(await late.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      expect(await waitForPluses(page, 0)).toBe(0); // operator-path table: rules unavailable -> no plus signs

      // The options Test path: the worker fetches and stores the rules while the page is already open.
      late.api.rulesStatus = 200;
      await seedRules(late.worker);
      expect(await waitForPluses(page, 8, 15_000), 'FINDING 7: a page loaded before the rules never gets plus signs').toBe(8);
      await page.close();
    } finally {
      await late.close().catch(() => undefined);
    }
  });

  it('the state retry stops: past its window a late rules arrival does not restart it', async () => {
    const stop = await launchWithExtension();
    try {
      // As above: the endpoint refuses first, so an in-flight install-time fetch cannot refill the cache.
      stop.api.rulesStatus = 500;
      await stop.worker.evaluate(async () => {
        // One it has answered already may still be on its way with good rules: let it land before they are dropped.
        await (globalThis as unknown as { jhRefreshRules: () => Promise<unknown> }).jhRefreshRules();
        await chrome.storage.local.remove(['rules', 'rulesAt']);
        return chrome.storage.local.set({ rulesTriedAt: Date.now() });
      });
      const page = await stop.context.newPage();
      await page.goto(await stop.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      expect(await waitForPluses(page, 0)).toBe(0);

      // Past the retry window - (STATE_TRIES - 1) x STATE_RETRY_MS from the page's first ask - plus two retries of
      // margin, so every remaining ask has been spent.
      await new Promise((resolve) => setTimeout(resolve, (STATE_TRIES - 1) * STATE_RETRY_MS + 2 * STATE_RETRY_MS));
      stop.api.rulesStatus = 200;
      await seedRules(stop.worker);
      await page.waitForTimeout(1_500);
      expect(await plusCount(page), 'the retry polls forever').toBe(0);

      // Control: a page opened AFTER the rules exist gets them, so the seed worked and this page is not simply dead.
      const ctl = await stop.context.newPage();
      await ctl.goto(await stop.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
      expect(await waitForPluses(ctl, 8)).toBe(8);
      await ctl.close();
      await page.close();
    } finally {
      await stop.close().catch(() => undefined);
    }
  });

  it('a worker that answers no state is reported once, not silently', async () => {
    // A-Q2: `askState` reads `chrome.runtime.lastError` and warns once, so a worker that never answers is not
    // silent. No real worker state produces that branch - three harness mechanisms were tried and none does - so the
    // worker's test-only export refuses to answer `state` (see `setRefuseState` in background.ts). Without the
    // export the guard ships dead and this arm has nothing to read.
    const guard = await launchWithExtension();
    try {
      await seedRules(guard.worker);
      await refuseState(guard.worker);
      const page = await guard.context.newPage();
      try {
        await page.goto(await guard.serveFixture(readFixture('inline-list.html')), { waitUntil: 'load' });
        // Polled rather than `waitForConsole`, so the red message names the guard instead of listing every line seen.
        const PREFIX = '[jh] the worker answered no state:';
        let warned = false;
        const started = Date.now();
        while (!warned && Date.now() - started < 12_000) {
          warned = guard.consoleLines.some((l) => l.text.startsWith(PREFIX));
          if (!warned) await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(warned, 'A-F6: a worker that answers no state is silent, so the lastError guard never ran').toBe(true);
        // And the page really is in the state the guard exists for: rules unavailable means no plus signs at all.
        expect(await plusCount(page), 'a page whose worker never answered got plus signs').toBe(0);
      } finally {
        await page.close();
      }
    } finally {
      await guard.close().catch(() => undefined);
    }
  });
});
