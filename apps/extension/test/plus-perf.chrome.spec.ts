// The performance measurements the design committed to, at 4x CPU throttle (CDP Emulation.setCPUThrottlingRate), in a real
// Chrome. Every timing bound is a CPU ratio, against a bare page, or against the page's own first scan for the release hand-off
// (see RATIO_REPS below); the wall-clock channels are only logged.
// One channel constraint is named so a passing arm is not read as more than it proves:
//  - "max batch < 20 ms" has no sub-50 ms timing channel from the page, so the feed arms bound the batch's total CPU time
//    instead (a batch that re-scans the whole document instead of only the nodes the records added reads 3.1-3.6x), and
//    the final host count equalling the expected matches proves the feed was really processed.
//    ponytail: a 20-50 ms batch can still read as clean. Upgrade path: time the batch inside the content script's own
//    world and report it over the message channel the state reply already uses.
// Nothing here reaches prod (invariant 7): every page is a loopback fixture or the fake API.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright';
import { launchWithExtension, seedRules, type Harness } from './harness';

// Each perf arm (except release hand-off, below) asserts the RATIO of the page's main-thread CPU time with the extension to the same page and the same
// driving without it, at the same 4x throttle (CDP Performance.getMetrics TaskDuration in thread ticks), median of
// RATIO_REPS paired reps. A wall-clock bound (longtask or frame gap) is not load-proof: the throttle reserves no core, so
// any competing process stretches it (the many-links bound read >= 450 ms in 16/30 runs under 2-4 CPU burners, the
// feed and card bounds 2/4 red under 2). Thread time leaves out the time the thread was descheduled, and the bare arm
// runs in the same minute under the same load, so what is left is the extension's own work. The longtask and frame
// numbers are still logged.
const RATIO_REPS = 5;
// Healthy medians 1.98-2.41 (8 runs, 3 free and 5 under 2 burners); a fixed-work loop of 5e7 Math.sqrt at the top of
// fullScan (~+500 ms of thread time at 4x) reads 2.86-2.89 free and 3.25-3.51 loaded. A thin margin on both sides.
const MANY_LINKS_RATIO_MAX = 2.8;
// Healthy medians 1.56-1.69, every rep <= 1.81; a whole-document re-scan per batch reads 3.11-3.58; 1e6 Math.sqrt per
// batch (about doubling the extension's per-batch CPU) reads 2.00, the edge.
const FEED_RATIO_MAX = 2.0;
// Healthy medians 3.14-4.43 (reps 2.45-5.28: the window is ~5 batches over a bare ~150 ms); 8e6 Math.sqrt per batch
// (~+100 ms of thread time per batch at 4x) reads 7.34-8.34; 4e6 reads 4.45 and passes.
const CARD_RATIO_MAX = 5.0;

// Ratio = the hand-off's main-thread CPU over the same page's own CPU up to the moment every plus exists (load + first
// scan), so both sides stretch with load; a bare page does not (its thread time stayed 28-59 ms flat under 2 burners
// while the extension's doubled, which is why a bare denominator put healthy code near the bound under load).
// Healthy medians (5 free, 5 under 2 burners, 3 under 4 burners): 0.357 0.372 0.383 0.452 0.382 / 0.330 0.328 0.318 0.282
// 0.307 / 0.342 0.325 0.330; worst single rep 0.548. Scan CPU ~0.45-0.6 s free, ~1.0-1.3 s loaded; hand-off ~0.17-0.26 s
// free, ~0.33-0.40 s loaded. The pre-fix per-link sweep (6dad68f05's plus.ts reverted) reads medians 3.29-3.50 free,
// 3.09-3.47 under 2 burners, 3.32-3.35 under 4 (lowest single rep 2.92; hand-off ~1.55 s free, ~3.6 s loaded).
// 1.5 is 2.7x above the worst healthy rep and 2x below the lowest regression rep. The ratio's denominator includes the
// first scan, so it depends on the scan's speed: anyone who makes the scan much faster (about 2.7x) must re-derive 1.5.
const RELEASE_HANDOFF_RATIO_MAX = 1.5;

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url));
const readFixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

const FEED_HOSTS = [
  'https://boards.greenhouse.io/acme/jobs/',
  'https://jobs.lever.co/acme/',
  'https://jobs.ashbyhq.com/acme/',
  'https://www.dice.com/job-detail/',
];

async function waitForPluses(page: Page, expected: number, timeoutMs = 20_000): Promise<number> {
  const started = Date.now();
  let stable = 0;
  let last = -1;
  for (;;) {
    last = await page.evaluate(() => document.querySelectorAll('span[data-jh-plus]').length);
    if (last === expected) {
      stable += 1;
      if (stable >= 2 && Date.now() - started >= 250) return last;
    } else {
      stable = 0;
    }
    if (Date.now() - started > timeoutMs) throw new Error(`expected ${expected} plus hosts, saw ${last}`);
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

/** The longtask/DOMContentLoaded probe both arms of the first-scan measurement install before navigation. */
const SCAN_INIT = (): void => {
  const w = window as unknown as { __dcl: number; __tasks: Array<{ start: number; dur: number }> };
  w.__dcl = 0;
  w.__tasks = [];
  document.addEventListener('DOMContentLoaded', () => {
    w.__dcl = performance.now();
  });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) w.__tasks.push({ start: e.startTime, dur: e.duration });
  }).observe({ type: 'longtask', buffered: true });
};

/** Every longtask that ENDS at or after DOMContentLoaded. */
const SCAN_READ = (): { post: Array<{ start: number; dur: number }> } => {
  const w = window as unknown as { __dcl: number; __tasks: Array<{ start: number; dur: number }> };
  return { post: w.__tasks.filter((t) => t.start + t.dur >= w.__dcl) };
};

/** A page at 4x CPU throttle, its CPU time read in thread ticks. */
async function throttledPage(ctx: BrowserContext): Promise<{ page: Page; cdp: CDPSession }> {
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  return { page, cdp };
}

/** The page's main-thread CPU time so far, in ms; throws when Chrome does not report it, so a ratio is never read from nothing. */
async function cpuMs(cdp: CDPSession): Promise<number> {
  const v = (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration')?.value;
  if (v === undefined || !(v > 0)) throw new Error(`no TaskDuration metric (${v})`);
  return v * 1000;
}

const median = (xs: number[]): number => {
  if (!xs.every(Number.isFinite)) throw new Error(`a rep read a non-finite ratio: ${JSON.stringify(xs)}`);
  return [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? NaN;
};

/**
 * RATIO_REPS paired reps of `drive` on a throttled page with the extension and on one without it (a fresh context of `bare`),
 * run at the same time so both see the same load; `drive` returns the CPU time its window used. Returns each rep's ratio.
 */
async function pairedRatios(h: Harness, bare: Browser, label: string, drive: (page: Page, cdp: CDPSession, ext: boolean) => Promise<number>): Promise<number[]> {
  const ratios: number[] = [];
  for (let rep = 0; rep < RATIO_REPS; rep += 1) {
    const bareCtx = await bare.newContext();
    try {
      const [e, b] = await Promise.all(
        [h.context, bareCtx].map(async (ctx, i) => {
          const { page, cdp } = await throttledPage(ctx);
          try {
            return await drive(page, cdp, i === 0);
          } finally {
            await page.close();
          }
        }),
      );
      ratios.push(e / b);
      console.log(`[perf ${label}] rep ${rep} ext ${Math.round(e)}ms bare ${Math.round(b)}ms ratio ${(e / b).toFixed(2)}`);
    } finally {
      await bareCtx.close();
    }
  }
  return ratios;
}

/** Sums the layout-shift values a page records from load, via a buffered PerformanceObserver installed pre-nav. */
async function measureShift(makePage: () => Promise<Page>, origin: string): Promise<number> {
  const page = await makePage();
  await page.addInitScript(() => {
    const w = window as unknown as { __shifts: number[] };
    w.__shifts = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__shifts.push((e as unknown as { value: number }).value);
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.goto(origin, { waitUntil: 'load' });
  await page.waitForTimeout(600);
  const sum = await page.evaluate(() => (window as unknown as { __shifts: number[] }).__shifts.reduce((a: number, b: number) => a + b, 0));
  // Control arm, read AFTER the sum so it cannot contaminate it: prove the channel is live on this exact page before
  // a 0 is read as "no shift". A scripted 40 px insertion above the content pushes everything down and must be
  // recorded. Measured: without this, both arms report 0 on these short fixtures and the comparison proves nothing.
  //
  // The count is CUMULATIVE, so `recorded > 0` is satisfied by a page that shifted once on its own before the
  // spacer ran (measured: a page with its own shift reads 1 before the spacer and 2 after, and the control passes
  // without the spacer contributing). The control is therefore the DELTA the spacer adds, read on both sides.
  const before = await page.evaluate(() => (window as unknown as { __shifts: number[] }).__shifts.length);
  const recorded = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const spacer = document.createElement('div');
        spacer.style.height = '40px';
        document.body.insertBefore(spacer, document.body.firstChild);
        setTimeout(() => resolve((window as unknown as { __shifts: number[] }).__shifts.length), 300);
      }),
  );
  await page.close();
  if (recorded <= before) {
    throw new Error(`layout-shift control: the 40 px spacer added no shift on this page (${before} -> ${recorded})`);
  }
  return sum;
}

describe('plus performance (real Chrome)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await launchWithExtension();
    // The worker's install-time rules fetch runs before a test can seed an address, so without this every page
    // gets `state.rules === null` and correctly renders no plus signs at all.
    await seedRules(h.worker);
  });

  afterAll(async () => {
    await h.close();
  });

  it('many-links: the first scan of 5,000 links (1,250 matches) stays under its CPU ratio bound at 4x throttle', async () => {
    const origin = await h.serveFixture(readFixture('many-links.html'));
    const longs: number[] = [];
    const bare = await chromium.launch({ headless: true });
    try {
      const ratios = await pairedRatios(h, bare, 'many-links', async (page, cdp, ext) => {
        await page.addInitScript(SCAN_INIT);
        await page.goto(origin, { waitUntil: 'load' });
        if (!ext) await page.waitForTimeout(1_000);
        else {
          expect(await waitForPluses(page, 1250)).toBe(1250);
          const tasks = await page.evaluate(SCAN_READ);
          longs.push(Math.max(0, ...tasks.post.map((t) => t.dur)));
        }
        return cpuMs(cdp);
      });
      // The longtask is wall-clock, so it is logged, not asserted (it stretches with any competing load).
      console.log(`[perf many-links] longest post-DCL task per rep ${JSON.stringify(longs.map(Math.round))}ms, median ratio ${median(ratios).toFixed(2)}, bound ${MANY_LINKS_RATIO_MAX}`);
      expect(median(ratios), 'the first scan: median ext/bare main-thread CPU ratio').toBeLessThan(MANY_LINKS_RATIO_MAX);
    } finally {
      await bare.close();
    }
  }, 120_000);

  it('feed: 50 links per 100 ms for 10 s stays under its CPU ratio bound, and every job link gets a plus', async () => {
    const origin = await h.serveFixture('<!doctype html><html><body><ul id="l"></ul></body></html>');
    const bare = await chromium.launch({ headless: true });
    try {
      const ratios = await pairedRatios(h, bare, 'feed', async (page, cdp, ext) => {
        await page.addInitScript(() => {
          const w = window as unknown as { __tasks: Array<{ start: number; dur: number }> };
          w.__tasks = [];
          new PerformanceObserver((list) => {
            for (const e of list.getEntries()) w.__tasks.push({ start: e.startTime, dur: e.duration });
          }).observe({ type: 'longtask', buffered: true });
        });
        await page.goto(origin, { waitUntil: 'load' });
        const before = await cpuMs(cdp);
        // An empty list the feed fills: 5,000 links over 10 s, every 4th a job-rule URL (1,250 matches).
        await page.evaluate((hosts) => {
          const w = window as unknown as { __frames: number[]; __feedStart: number; __done: boolean };
          w.__frames = [];
          w.__done = false;
          w.__feedStart = performance.now();
          let last = performance.now();
          const loop = (): void => { const t = performance.now(); w.__frames.push(t - last); last = t; requestAnimationFrame(loop); };
          requestAnimationFrame(loop);
          const list = document.getElementById('l');
          let n = 0;
          const id = setInterval(() => {
            const frag = document.createDocumentFragment();
            for (let i = 0; i < 50; i += 1) {
              const li = document.createElement('li');
              const a = document.createElement('a');
              a.href = n % 4 === 0 ? (hosts[n % hosts.length] ?? '') + (200000 + n) : 'https://example.com/f/' + n;
              a.textContent = 'Feed ' + n;
              li.appendChild(a);
              frag.appendChild(li);
              n += 1;
            }
            if (list) list.appendChild(frag);
            if (n >= 5000) {
              clearInterval(id);
              w.__done = true;
            }
          }, 100);
        }, FEED_HOSTS);
        await page.waitForFunction(() => (window as unknown as { __done: boolean }).__done, null, { polling: 250, timeout: 60_000 });
        await page.waitForTimeout(500); // the last batch
        const used = (await cpuMs(cdp)) - before;
        if (ext) {
          const feed = await page.evaluate(() => {
            const w = window as unknown as { __frames: number[]; __feedStart: number; __tasks: Array<{ start: number; dur: number }> };
            return { frames: w.__frames, post: w.__tasks.filter((t) => t.start >= w.__feedStart) };
          });
          // Wall-clock, so logged, not asserted.
          console.log(`[perf feed] frames ${feed.frames.length}, max frame gap ${Math.round(Math.max(-1, ...feed.frames))}ms, longtasks during the feed ${JSON.stringify(feed.post.map((t) => Math.round(t.dur)))}`);
          // Non-vacuous: every job link the feed added got a plus.
          expect(await waitForPluses(page, 1250)).toBe(1250);
        }
        return used;
      });
      console.log(`[perf feed] median ratio ${median(ratios).toFixed(2)}, bound ${FEED_RATIO_MAX}`);
      expect(median(ratios), 'the feed: median ext/bare main-thread CPU ratio').toBeLessThan(FEED_RATIO_MAX);
    } finally {
      await bare.close();
    }
  }, 180_000);

  // The card shape, which is the shape `placement.ts` says every real Greenhouse/Lever/Ashby job link has, and the
  // shape the inline feed arm above never exercises: there the links are inline, so `placePlus` answers `after` and
  // mutation m9 (placePlus short-circuited to always `after`) changes nothing at all. That is why F5's DOM outcome is
  // asserted HERE and not on arm 1.
  //
  // N6, recorded and not fixed: the old 250 ms bound was BREACHED on this shape at load. Measured, three runs each -
  // 1,250 card links = 1,027 / 1,032 ms; one inline link with ten inline children = 2,062 / 2,077 ms; the plain
  // many-links shape = 226-234 ms. Attribution is measured too: emptying `rePlaceAll` (m2a) leaves the breach
  // unchanged, and short-circuiting `placePlus` (m9) gives 230 / 323 ms, so the cost is `placePlus`'s per-descendant
  // `getComputedStyle` plus `getBoundingClientRect`, which forces a synchronous layout per link against a document
  // that is still growing. PRE-EXISTING, not introduced by the fix round. The bound is not re-sized and `placePlus`
  // is not re-engineered - that is a redesign.
  // ponytail: the ceiling is that this arm bounds the FEED on the card shape, not the load. Upgrade path: batch the
  // layout reads (one `getBoundingClientRect` per batch instead of per descendant), which is a `placePlus` redesign.
  it('card shape: every plus lands inside its card, and the feed stays under its CPU ratio bound', async () => {
    const origin = await h.serveFixture(readFixture('feed-cards.html'));
    const bare = await chromium.launch({ headless: true });
    try {
      const ratios = await pairedRatios(h, bare, 'card feed', async (page, cdp, ext) => {
        // 250 card links, 50 per 100 ms, every href unique so the count is exactly the number fed.
        await page.goto(origin, { waitUntil: 'load' });
        await page.waitForTimeout(400);
        const before = await cpuMs(cdp);
        await page.evaluate(() => (window as unknown as { __startFeed: () => void }).__startFeed());
        await page.waitForTimeout(3_000);
        const used = (await cpuMs(cdp)) - before;
        if (ext) {
          type Read = { frames: number[]; feedStart: number; post: Array<{ start: number; dur: number }>; pluses: number; inside: number };
          const read = await page.evaluate(() => (window as unknown as { __read: () => Read }).__read());
          console.log(
            `[perf card feed] pluses ${read.pluses}, inside ${read.inside}, frames ${read.frames.length}, ` +
              `max frame gap ${Math.round(Math.max(-1, ...read.frames))}ms, longtasks during the feed ${JSON.stringify(read.post.map((t) => Math.round(t.dur)))}`,
          );
          // The DOM outcome, and the only assertion m9 can turn red: an `inside` host sits under the link, an `after`
          // host sits beside it, so `closest('a')` is null for every one of them.
          expect(read.pluses, 'card shape: the feed did not produce a plus for every matching link').toBe(250);
          expect(
            read.inside,
            `card shape: the plus is not inside the card - ${read.inside} of ${read.pluses} hosts are under their link, ` +
              'so placement answered `after` where the card shape needs `inside`',
          ).toBe(250);
        }
        return used;
      });
      console.log(`[perf card feed] median ratio ${median(ratios).toFixed(2)}, bound ${CARD_RATIO_MAX}`);
      expect(median(ratios), 'card shape: median ext/bare main-thread CPU ratio').toBeLessThan(CARD_RATIO_MAX);
    } finally {
      await bare.close();
    }
  }, 120_000);

  // F10, recorded and not fixed. The observer's ancestor walk is O(subtree) per record, so a class change on a large
  // container is the shape it costs most. Ruled: KEEP the widened filter and do NOT coalesce, because the shape the
  // filter fixes (a visibility change moving a plus) breaches invariant 4 and the live shapes sit under the cost.
  //
  // What this arm measures is the ONE-OFF shape, which the re-review did not: a single class change produces one
  // record and one sweep, so its cost lands in ONE batch instead of accumulating frame after frame.
  //
  // Measured at 4x throttle, 10,001 inline anchors (2,501 matches), one page per arm, all runs of this probe alone:
  //   no flip at all                 120 frames,  18 ms max gap,  0 longtasks
  //   one-off, class with NO rule     87-88 frames, 66-73 ms, ONE longtask (65-71 ms)  <- inside the 125 ms bound
  //   one-off, class WITH a rule      76 frames, 259-272 ms, ONE longtask              <- BREACHES the 125 ms bound
  //   the same styled one-off, BARE   83-84 frames, 140-145 ms, ONE longtask           <- the extension's share is ~120 ms
  // (the last two lines are three runs of THIS arm, below; the probe that found them ran the same shapes once each)
  //   per-frame flip, no rule         93 frames,  76 ms, 30 longtasks (51-75 ms)
  //   per-frame flip, with a rule     29 frames, 316 ms, 10 longtasks (181-301 ms)
  // At the shipped fixture's own scale (5,000 anchors, `many-links.html`) the one-off is 33 ms with ZERO longtasks
  // against an 18 ms no-flip control, so the breach needs roughly 7,000 anchors.
  //
  // The re-review measured a per-frame `<body>` flip at 10,001 anchors as 190-194 ms and 15-16 longtasks (101-193 ms),
  // with a 121-122 frame / 18 ms / 0 control. That control agrees with mine exactly, so the gap is not the machine -
  // it is the style rule. A class with no matching rule costs the walk alone (76 ms per frame); a class that
  // invalidates style and layout costs the walk PLUS a forced recalc across every element (316 ms per frame).
  // 190-194 ms sits between the two, so the re-review's shape had a rule. The driver is the rule, not the count.
  //
  // So this arm asserts NO frame bound: the styled one-off is 260 ms against the 125 ms bound and a bound would be
  // red by construction. It asserts the direction against a bare page running the same flip, plus the two things that
  // must hold, and records the numbers above.
  // ponytail: the ceiling is that the walk is O(subtree) per record and every anchor it finds reaches `rePlace`, so at
  // ~7,000+ anchors a styled ancestor class change puts one ~260 ms task on the frame. Upgrade path: coalesce ancestor
  // records per batch and walk each distinct ancestor once - that cuts the record count but not the per-anchor work,
  // so the version that gets under the bound is a per-container link index, or reading the layout once per batch.
  const ONEOFF_INIT = (): void => {
    const w = window as unknown as {
      __tasks: Array<{ start: number; dur: number }>;
      __frames: Array<{ t: number; dur: number }>;
      __mark: number;
    };
    w.__tasks = [];
    w.__frames = [];
    w.__mark = -1;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__tasks.push({ start: e.startTime, dur: e.duration });
    }).observe({ type: 'longtask', buffered: true });
    let last = performance.now();
    const loop = (): void => {
      const t = performance.now();
      w.__frames.push({ t, dur: t - last });
      last = t;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  };

  /** Mark the window, then the ONE class change. `.flip` has a style rule, which is the shape that costs. */
  const ONEOFF_FLIP = (): void => {
    (window as unknown as { __mark: number }).__mark = performance.now();
    document.body.classList.add('flip');
  };

  const ONEOFF_READ = (): { frames: number; max: number; tasks: number[]; pluses: number } => {
    const w = window as unknown as {
      __tasks: Array<{ start: number; dur: number }>;
      __frames: Array<{ t: number; dur: number }>;
      __mark: number;
    };
    const m = w.__mark;
    const frames = w.__frames.filter((f) => f.t >= m).map((f) => f.dur);
    return {
      frames: frames.length,
      max: frames.length ? Math.max(...frames) : 0,
      tasks: w.__tasks.filter((t) => t.start >= m).map((t) => t.dur),
      pluses: document.querySelectorAll('span[data-jh-plus]').length,
    };
  };

  it('release hand-off: a container losing 1,000 plus holders hands off under its CPU ratio bound at 4x throttle', async () => {
    const pairs = Array.from(
      { length: 1000 },
      (_, i) => `<a href="https://jobs.lever.co/acme/p${i}">a${i}</a> <a href="https://jobs.lever.co/acme/p${i}">b${i}</a><br>`,
    ).join('');
    const origin = await h.serveFixture(`<!doctype html><meta charset="utf-8"><div id="c">${pairs}</div>`);
    const ratios: number[] = [];
    for (let rep = 0; rep < RATIO_REPS; rep += 1) {
      const { page, cdp } = await throttledPage(h.context);
      try {
        await page.goto(origin, { waitUntil: 'load' });
        expect(await waitForPluses(page, 1000)).toBe(1000);
        const scan = await cpuMs(cdp);
        const r = await page.evaluate(async () => {
          const t0 = performance.now();
          for (const a of Array.from(document.querySelectorAll('#c > a'))) {
            if (a.nextElementSibling?.hasAttribute('data-jh-plus')) a.remove();
          }
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return { elapsed: performance.now() - t0, hosts: document.querySelectorAll('#c span[data-jh-plus]').length,
            held: Array.from(document.querySelectorAll('#c > a')).filter((x) => x.nextElementSibling?.hasAttribute('data-jh-plus')).length };
        });
        const used = (await cpuMs(cdp)) - scan;
        // Every surviving twin holds a plus: the removed links' old hosts no longer count.
        expect(r.held).toBe(1000);
        // No stale host left behind either (a `<br>` after each pair, so a link's next element is only its own plus).
        expect(r.hosts).toBe(1000);
        ratios.push(used / scan);
        // The old wall-clock number is logged only: it stretches with any competing load.
        console.log(`[perf release hand-off] rep ${rep} scan ${Math.round(scan)}ms hand-off ${Math.round(used)}ms ratio ${(used / scan).toFixed(3)} (${Math.round(r.elapsed)}ms wall)`);
      } finally {
        await page.close();
      }
    }
    console.log(`[perf release hand-off] median ratio ${median(ratios).toFixed(3)}, bound ${RELEASE_HANDOFF_RATIO_MAX}`);
    expect(median(ratios), 'the release hand-off: median hand-off/own-scan main-thread CPU ratio').toBeLessThan(RELEASE_HANDOFF_RATIO_MAX);
  }, 120_000);

  it('one-off ancestor class change: recorded against a bare control, no bound asserted', async () => {
    // 10,001 inline anchors, every 4th a job-rule URL (2,501 matches), generated to match `many-links.html` so the
    // anchor count is the only variable between this arm and the 5,000-anchor numbers above.
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>one-off</title>
<style>body.flip #l li{margin:6px 0}</style></head>
<body><ul id="l" style="list-style:none;padding:0;margin:0"></ul>
<script>
const HOSTS = ['https://boards.greenhouse.io/acme/jobs/','https://jobs.lever.co/acme/','https://jobs.ashbyhq.com/acme/','https://www.dice.com/job-detail/','https://builtin.com/job/engineer/','https://acme.myworkdayjobs.com/en-US/Careers/job/Austin_TX/Eng_JR'];
const frag = document.createDocumentFragment();
for (let i = 0; i < 10001; i++) {
  const li = document.createElement('li');
  const a = document.createElement('a');
  a.href = i % 4 === 0 ? HOSTS[i % HOSTS.length] + (100000 + i) : 'https://example.com/page/' + i;
  a.textContent = 'Job ' + i;
  li.appendChild(a);
  frag.appendChild(li);
}
document.getElementById('l').appendChild(frag);
document.body.getBoundingClientRect();
</script></body></html>`;

    let extMax = 0;
    const bare = await chromium.launch({ headless: true });
    try {
      const page = await h.context.newPage();
      try {
        await page.addInitScript(ONEOFF_INIT);
        const cdp = await h.context.newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        await page.goto(await h.serveFixture(html), { waitUntil: 'load' });
        await page.waitForTimeout(3_000);
        // Control: the longtask channel is live on THIS page before any reading of it is believed.
        await page.evaluate(() => {
          const end = performance.now() + 120;
          while (performance.now() < end) { /* stall */ }
        });
        const live = await page.evaluate(() => {
          const w = window as unknown as { __tasks: Array<{ start: number; dur: number }> };
          const n = w.__tasks.length;
          w.__tasks = [];
          return n;
        });
        expect(live, 'the longtask channel is dead on this page, so every reading below is vacuous').toBeGreaterThan(0);
        expect(
          await page.evaluate(() => document.querySelectorAll('span[data-jh-plus]').length),
          'the fixture did not start with 2,501 pluses',
        ).toBe(2501);

        await page.evaluate(ONEOFF_FLIP);
        await page.waitForTimeout(1_500);
        const r = await page.evaluate(ONEOFF_READ);
        extMax = r.max;
        console.log(
          `[perf one-off] extension frames ${r.frames}, max ${Math.round(r.max)}ms, longtasks ${JSON.stringify(r.tasks.map((t) => Math.round(t)))}, pluses ${r.pluses}`,
        );
        // The walk re-places; it does not destroy. A batch that removed or duplicated a plus would read here.
        expect(r.pluses, 'the one-off flip changed the plus count, so the walk did more than re-place').toBe(2501);
        expect(r.frames, 'no frames were recorded after the mark, so the reading is vacuous').toBeGreaterThan(0);
        await cdp.detach();
      } finally {
        await page.close();
      }

      // The SAME flip, the SAME fixture, the SAME throttle, in a browser with no extension. This is what attributes
      // the ~260 ms: three runs measured 140-145 ms bare against 259-272 ms with the extension, so ~120 ms is the
      // walk and ~142 ms is the page's own style and layout work on 10,001 elements.
      const bareCtx = await bare.newContext();
      try {
        const barePage = await bareCtx.newPage();
        await barePage.addInitScript(ONEOFF_INIT);
        const bareCdp = await bareCtx.newCDPSession(barePage);
        await bareCdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        await barePage.goto(await h.serveFixture(html), { waitUntil: 'load' });
        await barePage.waitForTimeout(3_000);
        await barePage.evaluate(ONEOFF_FLIP);
        await barePage.waitForTimeout(1_500);
        const b = await barePage.evaluate(ONEOFF_READ);
        console.log(`[perf one-off] bare frames ${b.frames}, max ${Math.round(b.max)}ms, longtasks ${JSON.stringify(b.tasks.map((t) => Math.round(t)))}`);
        // DIRECTION, not a margin and not a bound: one sample each, so the gap is not established as a constant.
        // What it does discriminate is the walk being absent - with no ancestor walk the two arms read the same.
        expect(
          extMax,
          `the extension's longest task is not longer than the bare page's on the same flip (${Math.round(extMax)}ms vs ${Math.round(b.max)}ms)`,
        ).toBeGreaterThan(b.max);
        await bareCdp.detach();
        await barePage.close();
      } finally {
        await bareCtx.close();
      }
    } finally {
      await bare.close();
    }
  });

  it('layout-shift: the extension adds under 0.01 on inline-list and card-list', async () => {
    // The without-extension arm is a bare Chromium hitting the same loopback fixture origin.
    const bare = await chromium.launch({ headless: true });
    try {
      for (const fixture of ['inline-list.html', 'card-list.html']) {
        const origin = await h.serveFixture(readFixture(fixture));
        const withExt = await measureShift(() => h.context.newPage(), origin);
        const without = await measureShift(() => bare.newPage(), origin);
        // Absolute floor on the extension's own arm. Measured: a dense page read ext 0.0035 / bare 0.0000 from four
        // #text nodes - the plus caused a wrap - and the difference alone would still be under the bound, so a noisy
        // `without` reading can mask a shift the extension caused (FINDING 10).
        expect(withExt, `layout shift with the extension on ${fixture}`).toBeLessThan(0.01);
        expect(withExt - without).toBeLessThan(0.01);
      }
    } finally {
      await bare.close();
    }
  });
});
