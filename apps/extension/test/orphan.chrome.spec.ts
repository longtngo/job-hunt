// The orphaned content script, driven in a real Chrome against the built extension.
//
// An orphan is what an extension reload or update leaves behind: the tab keeps its DOM and its listeners, but
// `chrome.runtime.id` is gone and `chrome.runtime.sendMessage` throws SYNCHRONOUSLY (measured: probe-orphan.log,
// the content world reports `id: "undefined"` and `sendMessage` returning "Extension context invalidated."). Before
// this task the throw escaped every send path, so the plus stayed stuck in its busy look and the corner in its
// spinner, and no X ever rendered.
//
// Two measured facts shape this file, and both are why some arms look the way they do:
//
//  - `chrome.runtime.reload()` does NOT bring the extension back in this harness. Measured over 40 s: 0 service
//    workers, no `serviceworker` event even with the listener registered before the reload, and a page loaded
//    afterwards gets no content script at all (probe-reload-survival.log). So the brief's "reload the page and
//    click again" cannot be driven after a real reload here; the live half of that claim is carried by the control
//    click inside each arm, on the same page before the reload.
//  - An uncaught exception IS reported to `page.on('pageerror')` from a content-script world, and the control arm
//    below throws one deliberately so the channel is proven to report a hit before it reports a miss
//    (probe-exception-surfacing-v2.log).
//
// Nothing here reaches prod (invariant 7): the only network is the harness fake API and the fixture server, both on
// ephemeral loopback ports, and no arm navigates - the plus's click is swallowed by the capture listener.
import { describe, expect, it } from 'vitest';
import type { Page, Worker } from 'playwright';
import { evaluateInContentWorld, launchWithExtension, refuseSend, seedRules, type Harness } from './harness';
import { MENU, menuHeight } from '../src/content/corner-geometry';
import { STATE_RETRY_MS, STATE_TRIES } from '../src/content/state';
import { TEXTS } from '../src/texts';

const PLUS = 'span[data-jh-plus]';
const CORNER = 'span[data-jh-corner]';
const JOB_A = 'https://boards.greenhouse.io/acme/jobs/1111';
const JOB_B = 'https://boards.greenhouse.io/acme/jobs/2222';
// A third link, so the orphaned drop carries a URL no control arm used.
const DROPPED = 'https://boards.greenhouse.io/acme/jobs/3333';
// The marker the counting listener below echoes. Nothing the extension logs collides with it: its lines are
// `[jh] send`, `[jh] notification failed`, `[jh] message failed`, `[jh] the worker answered no state:` (content.ts) and
// the unprefixed `jh worker up` and `jh options failed` (options.ts).
const STATE_MARK = '[t9] state ';

const FIXTURE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>orphan fixture</title></head>
<body><h1>Jobs</h1><ul id="jobs">
  <li><a id="a" href="${JOB_A}">Senior Engineer</a></li>
  <li><a id="b" href="${JOB_B}">Product Manager</a></li>
</ul></body></html>`;

async function plusCount(page: Page): Promise<number> {
  return page.evaluate(() => document.querySelectorAll('span[data-jh-plus]').length);
}

async function waitPluses(page: Page, expected: number, what: string, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    const count = await plusCount(page);
    if (count === expected) return;
    if (Date.now() - started > timeoutMs) expect(count, `${what} (${timeoutMs}ms)`).toBe(expected);
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

async function waitCorner(page: Page, expected: number, what: string, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    const count = await page.evaluate(() => document.querySelectorAll('span[data-jh-corner]').length);
    if (count === expected) return;
    if (Date.now() - started > timeoutMs) expect(count, `${what} (${timeoutMs}ms)`).toBe(expected);
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

/** Every name in the page's full accessibility tree, which includes closed-shadow content (measured). */
async function axNames(page: Page): Promise<string[]> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree', {});
    return nodes.map((n: { name?: { value?: string } }) => n.name?.value ?? '').filter((s: string) => s !== '');
  } finally {
    await cdp.detach();
  }
}

/** Polls until `name` is (or is not) in the tree, and returns whether it got there. */
async function waitAx(page: Page, name: string, want: boolean, timeoutMs = 5_000): Promise<boolean> {
  const started = Date.now();
  for (;;) {
    if ((await axNames(page)).includes(name) === want) return true;
    if (Date.now() - started > timeoutMs) return false;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

/** A drop CDP synthesises at a point: dragEnter first, then dragOver and drop, or no events arrive at all. */
async function dropOnCorner(page: Page, mimeType: string, data: string): Promise<void> {
  const box = await page.locator(CORNER).boundingBox();
  if (!box) throw new Error('the corner host has no box');
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await cdp.send('Input.dispatchDragEvent', {
        type,
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
        data: { items: [{ mimeType, data }], files: [], dragOperationsMask: 1 },
      });
    }
  } finally {
    await cdp.detach();
  }
}

/** The centre of menu item `index` (0 Fill, 1 Open, 2 Options, 3 Hide the Fill button, 4 Hide on this site) once the menu is open above the corner button. Same
 *  arithmetic as corner.chrome.spec.ts's `menuItemAt`; the closed shadow root cannot be queried, so it is a position. */
async function menuItemAt(page: Page, index: number): Promise<{ x: number; y: number }> {
  const box = await page.locator(CORNER).boundingBox();
  if (!box) throw new Error('the corner host has no box');
  return {
    x: box.x + box.width - (MENU.width + 2 * MENU.border) / 2,
    y: box.y - MENU.gap - menuHeight(MENU.narrow) + MENU.border + index * MENU.itemHeight + MENU.itemHeight / 2,
  };
}

/** Right-clicks the corner button and clicks menu item `index`. */
async function clickMenuItem(page: Page, index: number): Promise<void> {
  const box = await page.locator(CORNER).boundingBox();
  if (!box) throw new Error('the corner host has no box');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
  expect(await waitAx(page, TEXTS.menuHide, true), 'a right-click on the button did not open the menu').toBe(true);
  const item = await menuItemAt(page, index);
  await page.mouse.click(item.x, item.y);
}

function optionsPages(h: Harness): number {
  return h.context.pages().filter((p) => p.url().endsWith('/options.html')).length;
}

function posts(h: Harness): number {
  return h.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs').length;
}

/**
 * Counts the content script's `state` messages inside the worker, by echoing each one to the console.
 *
 * The count has to outlive the worker, because `chrome.runtime.reload()` leaves no worker at all (measured: 0
 * service workers), so nothing can be read from the worker after the reload. The harness collects console lines in
 * the test process instead (measured: T9R1-probe1.log - 4 of 4 lines captured, and still readable after the reload).
 * Test-only: a listener the spec installs, never a production export.
 */
async function countStateMessages(worker: Worker): Promise<void> {
  await worker.evaluate((mark: string) => {
    const g = globalThis as Record<string, unknown>;
    g.jhT9StateCount = 0;
    chrome.runtime.onMessage.addListener((msg: unknown) => {
      if (msg !== null && (msg as { type?: string }).type === 'state') {
        g.jhT9StateCount = (g.jhT9StateCount as number) + 1;
        console.log(`${mark}${String(g.jhT9StateCount)}`);
      }
    });
  }, STATE_MARK);
}

/** How many `state` messages the worker has received, from the console lines the test process already holds. */
function stateAttempts(h: Harness): number {
  return h.consoleLines.filter((line) => line.text.startsWith(STATE_MARK)).length;
}


/**
 * The content script's own view of `chrome.runtime.id`, read in its isolated world. `null` means no such world was
 * found, which is NOT the orphan state - an orphaned script keeps its world and reports `undefined` (measured).
 */
async function contentRuntimeId(page: Page): Promise<string | null> {
  try {
    const value = await evaluateInContentWorld(page, () => {
      const c = (globalThis as Record<string, unknown>).chrome as { runtime?: { id?: unknown } } | undefined;
      return c?.runtime === undefined ? 'no-runtime' : String(c.runtime.id);
    });
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Reloads the extension under the open tab and waits until that tab's content script reports a DIFFERENT id.
 *
 * The wait is the orphan itself, not a new worker: this harness never gets one back (measured, see the header), so
 * waiting for one would time out and say nothing about the tab.
 */
async function reloadExtension(worker: Worker, page: Page): Promise<void> {
  const before = (await worker.evaluate(() => chrome.runtime.id)) as string;
  await worker.evaluate(() => {
    chrome.runtime.reload();
  });
  const started = Date.now();
  for (;;) {
    const now = await contentRuntimeId(page);
    if (now !== null && now !== before) return;
    if (Date.now() - started > 10_000) {
      throw new Error(`the tab never became orphaned: its content script still reports ${String(now)}, expected anything but ${before}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

describe('the orphaned content script (real Chrome)', () => {
  it('a plus in an orphaned tab shows the reload message and posts nothing', async () => {
    const h = await launchWithExtension();
    const page = await h.context.newPage();
    // An escaping exception is the defect this file exists to prevent, and the X cannot see it: a guard that renders
    // but does not return still shows the message and still posts nothing, while every orphaned click throws (measured:
    // M1b left this spec 4/4 green with `pageerrors=["Extension context invalidated."]`). So the miss is asserted here.
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await seedRules(h.worker);
      await page.goto(await h.serveFixture(FIXTURE), { waitUntil: 'load' });
      await waitPluses(page, 2, 'the fixture never got its plus signs');

      // Control, before the reload, on the SAME page: it sends. Without it, "no POST" below could mean a dead
      // fixture rather than an orphan, and the second plus is a different href so the first cannot answer for it.
      const before = posts(h);
      await page.locator(PLUS).nth(0).click();
      expect(await waitAx(page, TEXTS.sent, true), 'the control click did not send').toBe(true);
      expect(posts(h), 'the control click posted nothing').toBe(before + 1);

      await reloadExtension(h.worker, page);

      const orphaned = posts(h);
      // Scoped to the orphaned interaction, the way arm 4 is: an unrelated exception earlier in the arm would
      // otherwise redden it under a message naming this guard (measured: r9r1 UNREL).
      const seen = errors.length;
      await page.locator(PLUS).nth(1).click();
      // The bubble clears after BUBBLE_MS, so this polls rather than sleeping past it.
      expect(await waitAx(page, TEXTS.updated, true), 'the orphaned plus showed no reload message').toBe(true);
      expect(posts(h), 'the orphaned click still posted').toBe(orphaned);
      expect(errors.slice(seen), 'an uncaught exception escaped: a guard that renders but does not return lets the send throw').toEqual([]);
    } finally {
      await h.close().catch(() => undefined);
    }
  });

  it('a corner drop in an orphaned tab shows the reload message and posts nothing', async () => {
    const h = await launchWithExtension();
    const page = await h.context.newPage();
    // The same miss the plus arm asserts, on the corner's own guard (measured: M2b, the corner guard minus its
    // `return`, left this spec 4/4 green while every orphaned drop threw).
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await seedRules(h.worker);
      await page.goto(await h.serveFixture(FIXTURE), { waitUntil: 'load' });
      await waitCorner(page, 1, 'the page never got its corner button');

      // Control: the same button sends before the reload, so the X below is the orphan and not a dead button.
      const before = posts(h);
      await dropOnCorner(page, 'text/uri-list', JOB_A);
      expect(await waitAx(page, TEXTS.sent, true), 'the control drop did not send').toBe(true);
      expect(posts(h), 'the control drop posted nothing').toBe(before + 1);

      await reloadExtension(h.worker, page);

      const orphaned = posts(h);
      // Scoped to the orphaned interaction, the way arm 4 is, for the same reason as the plus arm.
      const seen = errors.length;
      await dropOnCorner(page, 'text/uri-list', DROPPED);
      expect(await waitAx(page, TEXTS.updated, true), 'the orphaned drop showed no reload message').toBe(true);
      expect(posts(h), 'the orphaned drop still posted').toBe(orphaned);
      expect(errors.slice(seen), 'an uncaught exception escaped: a guard that renders but does not return lets the send throw').toEqual([]);
    } finally {
      await h.close().catch(() => undefined);
    }
  });

  // The other two of the five send callers behind `sendMessage`'s orphan guard (plus, drop, Open and drag are above and
  // in corner.chrome.spec.ts). Each has a live control, so the X below is the orphan and not a menu that never works.
  it('Options from the menu in an orphaned tab shows the reload message and opens nothing', async () => {
    const h = await launchWithExtension();
    const page = await h.context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await seedRules(h.worker);
      await page.goto(await h.serveFixture(FIXTURE), { waitUntil: 'load' });
      await waitCorner(page, 1, 'the page never got its corner button');

      // Control: the same menu item opens the options page before the reload.
      expect(optionsPages(h)).toBe(0);
      await clickMenuItem(page, 2);
      await expect.poll(() => optionsPages(h), { message: 'the control Options click opened no options page' }).toBe(1);
      await page.bringToFront();
      await waitCorner(page, 1, 'the corner button went away');

      await reloadExtension(h.worker, page);

      // The reload closes the control's options page, so the count is read now rather than assumed.
      const optionsBefore = optionsPages(h);
      const seen = errors.length;
      await clickMenuItem(page, 2);
      expect(await waitAx(page, TEXTS.updated, true), 'the orphaned Options click showed no reload message').toBe(true);
      expect(optionsPages(h), 'the orphaned Options click opened an options page').toBe(optionsBefore);
      expect(errors.slice(seen), 'an uncaught exception escaped the orphaned Options click').toEqual([]);
    } finally {
      await h.close().catch(() => undefined);
    }
  });

  it('Hide on this site in an orphaned tab shows the reload message and keeps the button', async () => {
    // Hide stores the hostname, and every fixture shares 127.0.0.1, so the control (hide removes the button) runs in
    // its own harness; the orphan arm runs in this one, which hides nothing live.
    const control = await launchWithExtension();
    try {
      await seedRules(control.worker);
      const controlPage = await control.context.newPage();
      await controlPage.goto(await control.serveFixture(FIXTURE), { waitUntil: 'load' });
      await waitCorner(controlPage, 1, 'the control page never got its corner button');
      await clickMenuItem(controlPage, 4);
      await waitCorner(controlPage, 0, 'the control Hide click did not take the button away');
    } finally {
      await control.close().catch(() => undefined);
    }

    const h = await launchWithExtension();
    const page = await h.context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await seedRules(h.worker);
      await page.goto(await h.serveFixture(FIXTURE), { waitUntil: 'load' });
      await waitCorner(page, 1, 'the page never got its corner button');
      await reloadExtension(h.worker, page);

      const seen = errors.length;
      await clickMenuItem(page, 4);
      expect(await waitAx(page, TEXTS.updated, true), 'the orphaned Hide click showed no reload message').toBe(true);
      // A hide that could not store the site must keep the button, so the user can retry after a reload.
      await waitCorner(page, 1, 'the orphaned Hide click took the button away although nothing was stored', 2_000);
      expect(errors.slice(seen), 'an uncaught exception escaped the orphaned Hide click').toEqual([]);
    } finally {
      await h.close().catch(() => undefined);
    }
  });

  // A channel failure with `chrome.runtime.id` still present is NOT an orphan, and must not be reported as one.
  // This arm is green before the change: it is the control that keeps the orphan check from swallowing every
  // `lastError`. The mutant it reddens is "show TEXTS.updated for every lastError", which the first assertion
  // catches because TEXTS.unconfirmed then never appears.
  it('a send whose worker never answers shows the unconfirmed X, not the reload message', async () => {
    const h = await launchWithExtension();
    const page = await h.context.newPage();
    try {
      await seedRules(h.worker);
      await page.goto(await h.serveFixture(FIXTURE), { waitUntil: 'load' });
      await waitPluses(page, 2, 'the fixture never got its plus signs');
      // The worker returns without answering, which closes the port and sets `lastError` on the sender.
      await refuseSend(h.worker, true);
      const before = posts(h);
      await page.locator(PLUS).nth(0).click();
      expect(await waitAx(page, TEXTS.unconfirmed, true), 'the refused send showed nothing').toBe(true);
      const ax = await axNames(page);
      expect(ax.includes(TEXTS.updated), 'a channel failure was reported as an orphan').toBe(false);
      expect(posts(h), 'the refused send still posted').toBe(before);
    } finally {
      await h.close().catch(() => undefined);
    }
  });

  // The third send site: `askState`, which retries while the rules are unavailable. Its orphan path renders no X -
  // there is no plus to fail and no reply to answer - so the only thing it can do is stop without throwing. Before
  // the guard landed it threw, and the throw is observable: a content-world exception reaches `page.on('pageerror')`
  // (measured). The gate below is what keeps that red meaningful: an exhausted loop throws nothing. The run that
  // showed a late reload passing silently is reviewer r9's PRE-GATE one (b45-task9-review/R9B/va6-m3.log at 6 s, and
  // b45-task9-review/R9B/VA-M3.log at 8 s); with the gate in place both builds are RED at 6 s, each reading `8 of 8` (r9r1 D6000 and M3+D6000).
  it('an orphaned tab stops asking for state without throwing', async () => {
    const h = await launchWithExtension();
    const page = await h.context.newPage();
    // Installed before the first navigation, so no attempt can precede it. What it counts is messages the worker
    // RECEIVED, not attempts made: one that throws before sending never arrives (measured: with the guard moved
    // inside the reply callback the count stays at 2), so the pageerror assertion below is what carries that shape.
    await countStateMessages(h.worker);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      // Rules unavailable is the state the retry loop exists for. The worker's install-time fetch can land AFTER a
      // single clear and store the repo list, so the clear repeats until the store stays empty - measured: without
      // the loop this arm's premise reddened with 2 plus signs, i.e. the loop never ran and proved nothing.
      h.api.rulesStatus = 500;
      for (let i = 0; i < 20; i += 1) {
        await h.worker.evaluate(() => chrome.storage.local.remove(['rules', 'rulesAt']));
        await new Promise((resolve) => setTimeout(resolve, 150));
        const stored = (await h.worker.evaluate(() => chrome.storage.local.get('rules'))) as { rules?: unknown };
        if (stored.rules === undefined) break;
      }
      await page.goto(await h.serveFixture(FIXTURE), { waitUntil: 'load' });
      // Premise: no plus signs, so the retry loop is the only thing running on this page. Polled and bounded rather
      // than read once, and it gives up the moment a plus appears. Measured: the first version gated on the worker's
      // rules-fetch count instead, and under a concurrent 11-minute api run that count read 0 and reddened the
      // premise - the fetch is async and lands after `goto` resolves, and the worker fetches at most once per five
      // minutes, so the count cannot say anything about a loop that is alive right now.
      const premiseStart = Date.now();
      let pluses = 0;
      while (pluses === 0 && Date.now() - premiseStart < 1_200) {
        pluses = await plusCount(page);
        if (pluses > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(pluses, 'the rules were available, so the retry loop never ran and this arm proves nothing').toBe(0);

      // Control: the pageerror channel reports a HIT, thrown from the content-script world itself. Without it the
      // absence asserted below could just mean nothing is ever reported from that world.
      const control = 'jh-orphan-control-throw';
      await evaluateInContentWorld(page, (message: unknown) => {
        setTimeout(() => {
          throw new Error(String(message));
        }, 0);
        return 'armed';
      }, control);
      await page.waitForTimeout(300);
      expect(errors.includes(control), 'the pageerror control never fired, so the absence below proves nothing').toBe(true);
      const seen = errors.length;

      await reloadExtension(h.worker, page);

      // The gate, read AFTER the orphan landed so that a slow detection cannot slip past it. It observes the loop
      // rather than assuming it: production asks STATE_TRIES times, STATE_RETRY_MS apart (content/state.ts), and once
      // all of them have landed the loop is gone - it throws nothing, and the absence asserted below proves nothing.
      const attempts = stateAttempts(h);
      expect(attempts, 'the retry loop never ran, so there was nothing on this page to orphan').toBeGreaterThan(0);
      expect(
        attempts,
        `the retry loop had already exhausted before the reload (${String(attempts)} of ${String(STATE_TRIES)} state messages), so this arm proves nothing`,
      ).toBeLessThan(STATE_TRIES);

      // Bound: the loop's whole window is (STATE_TRIES - 1) x STATE_RETRY_MS (the first ask is immediate), and this
      // waits that plus two retries of margin. It is timed from here, after the reload, which is later than the loop's
      // start, so every pending attempt has had its chance inside it. The message is not matched - the red must name
      // whatever Chrome actually threw, and a match on the wrong spelling would let this arm pass today and prove
      // nothing.
      const started = Date.now();
      const windowMs = (STATE_TRIES - 1) * STATE_RETRY_MS + 2 * STATE_RETRY_MS;
      while (errors.length === seen && Date.now() - started < windowMs) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(errors.slice(seen), 'the orphaned state retry threw instead of stopping').toEqual([]);
    } finally {
      await h.close().catch(() => undefined);
    }
  });
});