// The corner drop button, driven in a real Chrome against the built extension.
//
// A closed shadow root cannot be queried by the page or pierced by CDP (measured: `DOM.getDocument({pierce:true})`
// returns nodeId 0 for closed content, and `Accessibility.getFullAXTree` reports no bounds), so every assertion goes
// through one of three channels:
//  - the host span carries a static `data-jh-corner` marker; the button's own state stays inside the closed root,
//    which is what keeps the page from reading or restyling the extension's UI state (invariant 1);
//  - the accessibility tree does include closed-shadow content, so labels, bubbles and menu items are read there
//    (measured: a `role="img"` node takes its `title` as its accessible name, which is how the warning dot reads);
//  - the fake API records every POST, and each arm counts the DELTA, because the API is shared across arms.
// The menu is inside the closed root, so its items are clicked at coordinates computed from the host's own box
// against the geometry corner-geometry.ts exports, which corner.ts's CSS interpolates; each such arm first asserts the
// menu is open by its AX names.
// Nothing here reaches prod (invariant 7): the only network is the harness fake API and the fixture server, both on
// loopback ports, and the double-click arm's new tab is the fake API's own origin.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Frame, Page, Worker } from 'playwright';
import { launchWithExtension, refuseSend, seedRules, type Harness } from './harness';
import { JOB_LINK_RULES } from '@jh/shared';
import { MENU, menuHeight } from '../src/content/corner-geometry';
import { TEXTS } from '../src/texts';
import { SEND_TIMEOUT_MS } from '../src/send';

// The menu's rendered width, border included, derived from MENU. It stays here and not in corner-geometry.ts because
// production has no consumer for it: exported, the bundler kept `G.width + 2 * G.border` and discarded the result.
const MENU_RENDERED_WIDTH = MENU.width + 2 * MENU.border;
/** Its height in the windows of these arms, none of them narrow. */
const MENU_HEIGHT = menuHeight(MENU.narrow);

const CORNER = 'span[data-jh-corner]';
const JOB = 'https://boards.greenhouse.io/acme/jobs/8001';
const OTHER_JOB = 'https://other.example/jobs/42';
const TRACKER = 'https://tracker.example/click?id=7';

const FIXTURE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>corner fixture</title>
<style>body{font:16px/1.5 system-ui;margin:24px}ul{padding:0;list-style:none}li{margin:10px 0}</style></head>
<body>
<h1>Jobs</h1>
<ul id="jobs">
  <li><a id="job" href="${JOB}">Senior Engineer</a></li>
  <li><a id="job2" href="https://jobs.lever.co/acme/abc8002">Product Manager</a></li>
</ul>
<iframe id="frame" width="320" height="90" title="inner"></iframe>
<script>
// The frame is only added in the top frame, so serving this same file as /inner does not recurse.
if (window.self === window.top) document.getElementById('frame').src = '/inner';
// The tracker-rewrite arm, armed by the spec. A document-level dragstart handler runs AFTER the extension's window
// capture listener (measured), which is what makes the recorded link win over what the page writes into the drag.
window.__rewrite = '';
// The stale-link arms, also armed by the spec: one cancels the drag the way \`ondragstart="return false"\` does, the
// other removes the dragged link mid-drag (a React re-render), so its dragend fires on a detached node.
window.__cancel = false;
window.__detach = false;
// Two more, armed by the spec: remove only the node the drag started on (inside an open shadow root, the node a window
// listener never sees), and dispatch a synthetic dragend the way a page that wants its tracker URL sent could.
window.__detachInner = false;
window.__synthEnd = '';
document.addEventListener('dragstart', (event) => {
  if (window.__cancel) {
    event.preventDefault();
    return;
  }
  if (window.__detach) {
    const link = event.target instanceof Element ? event.target.closest('a') : null;
    setTimeout(() => link && link.remove(), 0);
  }
  if (window.__detachInner) {
    const inner = event.composedPath()[0];
    setTimeout(() => inner && inner.remove(), 0);
  }
  if (window.__synthEnd === 'window') window.dispatchEvent(new DragEvent('dragend'));
  if (window.__synthEnd === 'target') event.composedPath()[0].dispatchEvent(new DragEvent('dragend', { bubbles: false }));
  if (!window.__rewrite || !event.dataTransfer) return;
  event.dataTransfer.setData('text/uri-list', window.__rewrite);
  event.dataTransfer.setData('text/plain', window.__rewrite);
});
</script>
</body></html>`;

async function cornerCount(target: Page | Frame): Promise<number> {
  return target.evaluate(() => document.querySelectorAll('span[data-jh-corner]').length);
}

async function plusCount(target: Page | Frame): Promise<number> {
  return target.evaluate(() => document.querySelectorAll('span[data-jh-plus]').length);
}

/**
 * Waits until the corner host count is `expected`; 0 is only meaningful once something else proves the script ran.
 *
 * `what` names the behaviour, because a count cannot say which of two arms broke (measured: two hide arms reddened
 * with an identical "expected 0 corner hosts, saw 1"), and the failure is an AssertionError rather than a plain Error
 * so a filter for one does not miss the other.
 */
async function waitForCorner(target: Page | Frame, expected: number, what: string, timeoutMs = 10_000): Promise<number> {
  const started = Date.now();
  for (;;) {
    const count = await cornerCount(target);
    if (count === expected) return count;
    if (Date.now() - started > timeoutMs) expect(count, `${what} (${timeoutMs}ms)`).toBe(expected);
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

/** Two animation frames plus a margin, so a queued reconcile batch has definitely run (same as the plus spec). */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))));
  await page.waitForTimeout(120);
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

/**
 * A drop CDP synthesises at a point. Measured: the events it dispatches carry `isTrusted: true` and the items it
 * names, and the sequence matters - `dragOver` then `drop` alone produces NO events at all, while `dragEnter` first
 * makes the browser treat the point as an active drop target and all three arrive. This is how the spec drops a URL
 * no page drag ever carried.
 */
async function cdpDrop(page: Page, x: number, y: number, mimeType: string, data: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await cdp.send('Input.dispatchDragEvent', {
        type,
        x,
        y,
        data: { items: [{ mimeType, data }], files: [], dragOperationsMask: 1 },
      });
    }
  } finally {
    await cdp.detach();
  }
}

/** Drops at the centre of the corner host, the point a real drag ends on. */
async function dropOnCorner(page: Page, mimeType: string, data: string): Promise<void> {
  const box = await page.locator(CORNER).boundingBox();
  if (!box) throw new Error('the corner host has no box');
  await cdpDrop(page, box.x + box.width / 2, box.y + box.height / 2, mimeType, data);
}

/** The centre of menu item `index` (0 = top), from the host's box against the geometry corner.ts renders. The menu's
 *  top border is added back: MENU_HEIGHT counts it and the first item starts inside it, so the point is the item's own
 *  centre rather than 1 px below it. */
async function menuItemAt(page: Page, index: number): Promise<{ x: number; y: number }> {
  const box = await page.locator(CORNER).boundingBox();
  if (!box) throw new Error('the corner host has no box');
  return {
    x: box.x + box.width - MENU_RENDERED_WIDTH / 2,
    y: box.y - MENU.gap - MENU_HEIGHT + MENU.border + index * MENU.itemHeight + MENU.itemHeight / 2,
  };
}

/**
 * The vertical span of a column that hit-tests to the corner host, read row by row. Closed-root content cannot be
 * queried, but the browser's hit test does cross it and retargets to the host (measured, probe 7), so this reads a menu
 * inside the root as a POSITION rather than as a class.
 *
 * Strict form: `elementFromPoint` returns null off the viewport, and `null?.closest(sel)` is `undefined`, which
 * `!== null` reads as a HIT - so the loose form reported a hit for every off-screen point. `top === -1` means nothing
 * in the column hit the host at all, so a caller can assert a miss without narrowing a nullable. A control column on
 * the bare page is what proves the check can report one.
 */
async function cornerSpan(page: Page, x: number, from: number, to: number): Promise<{ top: number; bottom: number }> {
  return page.evaluate(
    (p) => {
      let top = -1;
      let bottom = -1;
      for (let y = p.from; y <= p.to; y += 1) {
        const el = document.elementFromPoint(p.x, y);
        if (el !== null && el.closest('span[data-jh-corner]') !== null) {
          if (top === -1) top = y;
          bottom = y;
        }
      }
      return { top, bottom };
    },
    { x, from, to },
  );
}

/** A page with nothing on it: no links, so no plus signs and no scrollbar, and the button alone is in play. */
const BLANK = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>blank</title></head>
<body style="margin:0"></body></html>`;

/**
 * Puts the worker into the rules-unavailable state: the endpoint refuses, the cached list is gone, and the address is
 * back with the retry clock aged past the worker's 5-minute window. Measured: the worker's own fetch is still in flight
 * when an arm starts and can land AFTER the clear and store the repo list, so the clear loops until the store stays
 * empty across a window.
 *
 * What these arms need from it: a page load then gets STATE_TRIES state replies, STATE_RETRY_MS apart (content/state.ts),
 * instead of 1, which
 * is what makes a reply landing during a drag, or in a second tab, the normal first-run shape rather than a race.
 */
async function breakRules(guard: Harness): Promise<void> {
  guard.api.rulesStatus = 500;
  await guard.worker.evaluate(async (address: string) => {
    await chrome.storage.local.remove(['address', 'rules', 'rulesAt']);
    await new Promise((resolve) => setTimeout(resolve, 400));
    for (let i = 0; i < 20; i += 1) {
      await chrome.storage.local.remove(['rules', 'rulesAt']);
      await new Promise((resolve) => setTimeout(resolve, 150));
      if ((await chrome.storage.local.get('rules')).rules === undefined) break;
    }
    await chrome.storage.local.set({ address, rulesTriedAt: Date.now() - 6 * 60 * 1000 });
  }, guard.api.origin);
}

/** How many rules fetches the fake API has seen. Only a state reply can cause one (stateFor -> refreshRules). */
function rulesGetCount(guard: Harness): number {
  return guard.api.requests.filter((r) => r.method === 'GET' && r.path === '/api/job-link-rules').length;
}

/** Ages the retry clock, so the NEXT state reply fetches: the GET that lands is measured proof a reply came. */
async function forceRulesFetch(worker: Worker): Promise<void> {
  await worker.evaluate(() => chrome.storage.local.set({ rulesTriedAt: Date.now() - 6 * 60 * 1000 }));
}

/** The centre of the corner host, the point a right-click has to land on. */
async function cornerCentre(page: Page): Promise<[number, number]> {
  const box = await page.locator(CORNER).boundingBox();
  if (!box) throw new Error('the corner host has no box');
  return [box.x + box.width / 2, box.y + box.height / 2];
}

/** Drags the corner button under the pointer and lets go; where it lands is read off its own box, not computed. */
async function dragCorner(page: Page, toX: number, toY: number): Promise<void> {
  const box = await page.locator(CORNER).boundingBox();
  if (!box) throw new Error('the corner host has no box');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(toX, toY, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(200);
}

async function waitForPluses(target: Page | Frame, expected: number, timeoutMs = 10_000): Promise<number> {
  const started = Date.now();
  for (;;) {
    const count = await plusCount(target);
    if (count >= expected) return count;
    if (Date.now() - started > timeoutMs) throw new Error(`expected at least ${expected} plus hosts, saw ${count}`);
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

/** Polls for a page whose URL starts with `prefix`, and throws when none appears in time. */
async function waitForPageUrl(harness: Harness, prefix: string, timeoutMs = 6_000): Promise<string> {
  const started = Date.now();
  for (;;) {
    const hit = harness.context.pages().map((p) => p.url()).find((u) => u.startsWith(prefix));
    if (hit) return hit;
    if (Date.now() - started > timeoutMs) throw new Error(`no page opened at ${prefix} within ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Drives the worker's feedback message exactly as the context-menu path does: top frame, and reads the reply. */
async function feedback(
  worker: Worker,
  urlPrefix: string,
  result: unknown,
): Promise<{ reply?: unknown; error?: string }> {
  return worker.evaluate(async ({ prefix, r }) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => typeof t.url === 'string' && t.url.startsWith(prefix));
    if (!tab?.id) return { error: 'no tab at the fixture origin' };
    try {
      return { reply: await chrome.tabs.sendMessage(tab.id, { type: 'feedback', result: r }, { frameId: 0 }) };
    } catch (e) {
      return { error: String(e) };
    }
  }, { prefix: urlPrefix, r: result });
}

// The menu's wording is quoted from TEXTS, the one place it lives; texts.spec.ts pins the strings themselves.

describe('corner drop button (real Chrome)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await launchWithExtension();
    // Without seeded rules every page gets `state.rules === null`, which is the warning-dot state, not the normal one.
    await seedRules(h.worker);
  });

  afterAll(async () => {
    await h.close();
  });

  const posts = (harness: Harness): Harness['api']['requests'] =>
    harness.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');

  async function openFixture(harness: Harness): Promise<{ page: Page; origin: string }> {
    const page = await harness.context.newPage();
    const origin = await harness.serveFixture(FIXTURE);
    await page.goto(origin, { waitUntil: 'load' });
    await waitForCorner(page, 1, 'the fixture page never got its corner button');
    return { page, origin };
  }

  it('the button is in the top frame only, never in an iframe', async () => {
    const { page } = await openFixture(h);
    // The iframe's own content script IS running there - it makes plus signs - so "no button" is not "no script".
    const frame = page.frames().find((f) => f.url().endsWith('/inner'));
    expect(frame, 'the iframe never loaded').toBeTruthy();
    await waitForPluses(frame as Frame, 2);
    expect(await cornerCount(frame as Frame), 'the iframe got a corner button').toBe(0);
    expect(await cornerCount(page), 'the top frame got no button').toBe(1);
    await page.close();
  });

  it('a real drag of a job link posts that link, shows the check for about 2 s, then goes idle', async () => {
    const { page } = await openFixture(h);
    const before = posts(h).length;
    await page.dragAndDrop('#job', CORNER);
    expect(await waitAx(page, TEXTS.sent, true), 'the drop never sent: no check showed').toBe(true);
    expect(posts(h)).toHaveLength(before + 1);
    expect(posts(h).at(-1)?.body).toBe(JSON.stringify({ urls: [JOB] }));
    // ui-spec: about 2 s, then idle. The bound is above 2 s so a stuck timer cannot pass by waiting forever.
    expect(await waitAx(page, TEXTS.sent, false, 4_000), 'the check never went away').toBe(true);
    expect((await axNames(page)).includes(TEXTS.appName), 'the button did not return to its idle name').toBe(true);
    await page.close();
  });

  it('a page dragstart that rewrites the drag data does not change what is sent', async () => {
    const { page } = await openFixture(h);
    await page.evaluate((tracker: string) => {
      (window as unknown as { __rewrite: string }).__rewrite = tracker;
    }, TRACKER);
    const before = posts(h).length;
    await page.dragAndDrop('#job', CORNER);
    expect(await waitAx(page, TEXTS.sent, true), 'the rewritten drag never sent').toBe(true);
    expect(posts(h)).toHaveLength(before + 1);
    expect(posts(h).at(-1)?.body).toBe(JSON.stringify({ urls: [JOB] }));
    expect(posts(h).at(-1)?.body, 'the page tracker URL was sent instead of the link').not.toContain('tracker.example');
    await page.close();
  });

  it('a drop with no dragstart of its own sends its own URL, not the link dragged earlier', async () => {
    const { page } = await openFixture(h);
    // A real drag that ends away from the button: dragstart records the link, dragend clears it.
    const box = await page.locator('#job').boundingBox();
    if (!box) throw new Error('the job link has no box');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(700, 500, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(200);
    const before = posts(h).length;
    await dropOnCorner(page, 'text/uri-list', OTHER_JOB);
    expect(await waitAx(page, TEXTS.sent, true), 'the CDP drop never sent').toBe(true);
    expect(posts(h)).toHaveLength(before + 1);
    expect(posts(h).at(-1)?.body, 'the stale dragged link was sent instead of the drop URL').toBe(
      JSON.stringify({ urls: [OTHER_JOB] }),
    );
    await page.close();
  });

  it('a drop sends the URL without its tracking parameters', async () => {
    const { page } = await openFixture(h);
    const before = posts(h).length;
    await dropOnCorner(page, 'text/uri-list', `${OTHER_JOB}?utm_source=li&trk=feed&keep=1`);
    expect(await waitAx(page, TEXTS.sent, true), 'the CDP drop never sent').toBe(true);
    expect(posts(h)).toHaveLength(before + 1);
    expect(posts(h).at(-1)?.body, 'the dropped URL kept its tracking parameters').toBe(
      JSON.stringify({ urls: [`${OTHER_JOB}?keep=1`] }),
    );
    await page.close();
  });

  it('a drag the page cancelled leaves no link for a later drop to send', async () => {
    const { page } = await openFixture(h);
    await page.evaluate(() => {
      (window as unknown as { __cancel: boolean }).__cancel = true;
    });
    // A real press-and-move on the link: Chrome fires dragstart, the page cancels it, and no dragend ever follows.
    const box = await page.locator('#job').boundingBox();
    if (!box) throw new Error('the job link has no box');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(700, 500, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(200);
    const before = posts(h).length;
    // A drop from outside the page: another window, the address bar.
    await dropOnCorner(page, 'text/uri-list', OTHER_JOB);
    expect(await waitAx(page, TEXTS.sent, true), 'the CDP drop never sent').toBe(true);
    expect(posts(h)).toHaveLength(before + 1);
    expect(posts(h).at(-1)?.body, 'the link of a cancelled drag was sent instead of the dropped URL').toBe(
      JSON.stringify({ urls: [OTHER_JOB] }),
    );
    await page.close();
  });

  it('a drop consumes the dragged link, so a second drop sends its own URL', async () => {
    const { page } = await openFixture(h);
    await page.evaluate(() => {
      (window as unknown as { __detach: boolean }).__detach = true;
    });
    const before = posts(h).length;
    // The page removes the dragged link mid-drag, so dragend fires on a detached node and never reaches the window.
    await page.dragAndDrop('#job', CORNER);
    expect(await waitAx(page, TEXTS.sent, true), 'the drag never sent').toBe(true);
    expect(posts(h)).toHaveLength(before + 1);
    expect(posts(h).at(-1)?.body, 'the drop did not send the dragged link').toBe(JSON.stringify({ urls: [JOB] }));
    expect(await page.locator('#job').count(), 'the page did not remove the dragged link').toBe(0);
    expect(await waitAx(page, TEXTS.sent, false, 4_000), 'the check never went away').toBe(true);
    await dropOnCorner(page, 'text/uri-list', OTHER_JOB);
    expect(await waitAx(page, TEXTS.sent, true), 'the second drop never sent').toBe(true);
    expect(posts(h)).toHaveLength(before + 2);
    expect(posts(h).at(-1)?.body, 'the second drop re-sent the link the first drop consumed').toBe(
      JSON.stringify({ urls: [OTHER_JOB] }),
    );
    await page.close();
  });

  it('a link removed mid-drag and dropped elsewhere leaves no link for a later drop to send', async () => {
    const { page } = await openFixture(h);
    await page.evaluate(() => {
      (window as unknown as { __detach: boolean }).__detach = true;
    });
    // Dropped on the heading, not the corner: no drop of ours consumes the link, and its dragend fires on a detached
    // node that never reaches the window (measured: ~/reports/job-hunt/2026-12/2026-12-17/b45-ff-review/ffA-probe-head.vitest.log, D7).
    await page.dragAndDrop('#job', 'h1');
    expect(await page.locator('#job').count(), 'the page did not remove the dragged link').toBe(0);
    await page.waitForTimeout(200);
    const before = posts(h).length;
    await dropOnCorner(page, 'text/uri-list', OTHER_JOB);
    expect(await waitAx(page, TEXTS.sent, true), 'the CDP drop never sent').toBe(true);
    expect(posts(h)).toHaveLength(before + 1);
    expect(posts(h).at(-1)?.body, 'the link removed mid-drag was sent instead of the dropped URL').toBe(
      JSON.stringify({ urls: [OTHER_JOB] }),
    );
    await page.close();
  });

  it('a drag that starts inside an open shadow root, whose node the page removes, leaves no link behind', async () => {
    const { page } = await openFixture(h);
    // A card component inside the link: at the window, the drag's target is retargeted to the shadow host, so only the
    // composed path reaches the image the drag started on (measured: ffA2-probe-head.log, a5).
    await page.evaluate(() => {
      const a = document.createElement('a');
      a.id = 'shl';
      a.href = 'https://jobs.lever.co/acme/abc8003';
      const card = document.createElement('x-card');
      const img = document.createElement('img');
      img.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="30"><rect width="60" height="30" fill="#888"/></svg>');
      img.width = 60;
      img.height = 30;
      card.attachShadow({ mode: 'open' }).append(img);
      a.append(card);
      document.body.append(a);
      (window as unknown as { __detachInner: boolean }).__detachInner = true;
    });
    await page.dragAndDrop('#shl x-card img', 'h1');
    expect(await page.locator('#shl x-card img').count(), 'the page did not remove the dragged image').toBe(0);
    await page.waitForTimeout(200);
    const before = posts(h).length;
    await dropOnCorner(page, 'text/uri-list', OTHER_JOB);
    expect(await waitAx(page, TEXTS.sent, true), 'the CDP drop never sent').toBe(true);
    expect(posts(h)).toHaveLength(before + 1);
    expect(posts(h).at(-1)?.body, 'the link whose shadow image was removed mid-drag was sent').toBe(
      JSON.stringify({ urls: [OTHER_JOB] }),
    );
    await page.close();
  });

  it("a page's synthetic dragend at the dragged node does not use up the clear for a link removed mid-drag", async () => {
    const { page } = await openFixture(h);
    // With a one-shot listener the synthetic dragend spends it, the real dragend then fires on a detached node no one
    // hears, and the stale link survives (measured: ffA3-mut-once.log, p5).
    await page.evaluate(() => {
      const win = window as unknown as { __detach: boolean; __synthEnd: string };
      win.__detach = true;
      win.__synthEnd = 'target';
    });
    await page.dragAndDrop('#job', 'h1');
    expect(await page.locator('#job').count(), 'the page did not remove the dragged link').toBe(0);
    await page.waitForTimeout(200);
    const before = posts(h).length;
    await dropOnCorner(page, 'text/uri-list', OTHER_JOB);
    expect(await waitAx(page, TEXTS.sent, true), 'the CDP drop never sent').toBe(true);
    expect(posts(h)).toHaveLength(before + 1);
    expect(posts(h).at(-1)?.body, 'a synthetic dragend used up the clear, and the removed link was sent').toBe(
      JSON.stringify({ urls: [OTHER_JOB] }),
    );
    await page.close();
  });

  for (const where of ['window', 'target'] as const) {
    it(`a page's synthetic dragend at the ${where} does not clear the link, so its rewritten URL is not sent`, async () => {
      const { page } = await openFixture(h);
      // Invariant 1: page script cannot change what the extension sends. Without the isTrusted gate the page clears
      // the recorded link and the drop falls back to the tracker URL it wrote (measured: ffA2-probe-head.log, s).
      await page.evaluate(
        ([tracker, w]) => {
          const win = window as unknown as { __rewrite: string; __synthEnd: string };
          win.__rewrite = tracker;
          win.__synthEnd = w;
        },
        [TRACKER, where] as const,
      );
      const before = posts(h).length;
      await page.dragAndDrop('#job', CORNER);
      expect(await waitAx(page, TEXTS.sent, true), 'the drag never sent').toBe(true);
      expect(posts(h)).toHaveLength(before + 1);
      expect(posts(h).at(-1)?.body, `a synthetic dragend at the ${where} let the page's tracker URL through`).toBe(
        JSON.stringify({ urls: [JOB] }),
      );
      await page.close();
    });
  }

  it('dropping text that is not one URL shows Not a link and posts nothing', async () => {
    const { page } = await openFixture(h);
    const before = posts(h).length;
    // The URL is inside the text, so a substring search would send it; only the whole trimmed string counts.
    await dropOnCorner(page, 'text/plain', 'see https://acme.test/jobs/555 now');
    // Wait for the outcome FIRST, then count. A substring rule shows the check instead of the X, and the send has not
    // landed when the drop returns, so counting before the wait reads an empty API and the behaviour-naming assertion
    // is never the one that fails (measured: the X assertion fired first and named nothing).
    const showedX = await waitAx(page, TEXTS.notALink, true, 3_000);
    expect(posts(h), 'a fragment of text was sent as a link').toHaveLength(before);
    expect(showedX, 'the X never showed').toBe(true);
    await page.close();
  });

  it('a page-forged drop, click, double-click and right-click do nothing', async () => {
    const { page } = await openFixture(h);
    const before = posts(h).length;
    const pages = h.context.pages().length;
    await page.evaluate((job: string) => {
      const host = document.querySelector('span[data-jh-corner]') as HTMLElement | null;
      if (!host) throw new Error('no corner host');
      const data = new DataTransfer();
      data.setData('text/uri-list', job);
      // The forged drop carries a real URL, so removing the isTrusted gate would send it: the arm can go red.
      host.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
      host.click();
      host.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      host.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 }));
    }, JOB);
    await page.waitForTimeout(400);
    expect(posts(h), 'a forged drop sent a link').toHaveLength(before);
    expect(h.context.pages().length, 'a forged double-click opened a tab').toBe(pages);
    expect((await axNames(page)).includes(TEXTS.menuHide), 'a forged right-click opened the menu').toBe(false);
    await page.close();
  });

  it('a forged dragstart does not poison the link a later drop sends', async () => {
    const { page } = await openFixture(h);
    // The capture listener records the link a drag started on, and the drop sends that link ahead of the drag data.
    // A dragstart the browser did not produce must not be recorded, or the page chooses what a later drop sends.
    await page.evaluate(() => {
      const link = document.querySelector('#job2');
      if (!link) throw new Error('no second job link');
      link.dispatchEvent(new DragEvent('dragstart', { bubbles: true }));
    });
    const before = posts(h).length;
    await dropOnCorner(page, 'text/uri-list', OTHER_JOB);
    expect(await waitAx(page, TEXTS.sent, true), 'the drop never sent').toBe(true);
    expect(posts(h)).toHaveLength(before + 1);
    expect(posts(h).at(-1)?.body, 'a forged dragstart set the link the drop sent').toBe(JSON.stringify({ urls: [OTHER_JOB] }));
    await page.close();
  });

  it('double-click opens the app in a new tab at the stored address', async () => {
    const { page } = await openFixture(h);
    const before = posts(h).length;
    await page.dblclick(CORNER);
    expect(await waitAx(page, TEXTS.openingTab, true), 'the double-click showed nothing').toBe(true);
    // invariant 3: the tab is the stored origin, never anything the page supplied.
    expect(await waitForPageUrl(h, h.api.origin), 'the double-click opened no tab at the app address').toContain(
      h.api.origin,
    );
    expect(posts(h), 'the double-click also posted').toHaveLength(before);
    await page.close();
  });

  // Its own harness: the drag here leaves a stored spot.
  it('a click opens the menu and closes it, a drag does not, and a double-click opens the app and leaves it closed', async () => {
    const guard = await launchWithExtension();
    try {
      await seedRules(guard.worker);
      const { page } = await openFixture(guard);
      const at = await cornerCentre(page);
      await page.mouse.click(...at);
      expect(await waitAx(page, TEXTS.menuHide, true), 'a click did not open the menu').toBe(true);
      await page.waitForTimeout(600); // past the double-click time
      await page.mouse.click(...at);
      expect(await waitAx(page, TEXTS.menuHide, false), 'a second click did not close the menu').toBe(true);
      await page.mouse.move(...at);
      await page.mouse.down();
      await page.mouse.move(at[0] - 200, at[1] - 100, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(300);
      expect((await axNames(page)).includes(TEXTS.menuHide), 'a drag opened the menu').toBe(false);
      await page.dblclick(CORNER);
      expect(await waitForPageUrl(guard, guard.api.origin), 'the double-click opened no tab').toContain(guard.api.origin);
      expect(await waitAx(page, TEXTS.menuHide, false), 'the double-click left the menu open').toBe(true);
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  it('in a 320x256 window the keyboard reaches every menu item, wholly on screen', async () => {
    const guard = await launchWithExtension();
    const page = await guard.context.newPage();
    try {
      await seedRules(guard.worker);
      await page.setViewportSize({ width: 320, height: 256 });
      await page.goto(await guard.serveFixture(FIXTURE), { waitUntil: 'load' });
      await waitForCorner(page, 1, 'the small window never got its corner button');
      await page.mouse.click(...(await cornerCentre(page)));
      expect(await waitAx(page, TEXTS.menuHide, true), 'a click did not open the menu').toBe(true);
      /** The name of the focused element, and whether all of it is inside the window. */
      const focused = async (): Promise<[string | undefined, boolean]> => {
        const cdp = await page.context().newCDPSession(page);
        try {
          const { nodes } = await cdp.send('Accessibility.getFullAXTree', {});
          const node = nodes.find((n) => n.role?.value === 'menuitem' && n.properties?.some((p) => p.name === 'focused' && p.value.value === true));
          if (node?.backendDOMNodeId === undefined) return [undefined, false];
          const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: node.backendDOMNodeId });
          const [, y1, , , , y3] = model.border;
          return [node.name?.value as string, y1 >= 0 && y3 <= 256];
        } finally {
          await cdp.detach();
        }
      };
      expect(await focused(), 'the first item').toEqual([TEXTS.fillMenu, true]);
      await page.keyboard.press('ArrowUp');
      expect(await focused(), 'the last item').toEqual([TEXTS.menuHide, true]);
      await page.keyboard.press('ArrowDown');
      expect(await focused(), 'the first item again').toEqual([TEXTS.fillMenu, true]);
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  it('dragging the button stores where it landed, and a move under 4 px is a click, not a drag', async () => {
    const { page } = await openFixture(h);
    const box = await page.locator(CORNER).boundingBox();
    if (!box) throw new Error('the corner host has no box');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 300, box.y - 200, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    const stored = (await h.worker.evaluate(() => chrome.storage.local.get('pos'))) as { pos?: { x: number; y: number } };
    const after = await page.locator(CORNER).boundingBox();
    if (!after) throw new Error('the corner host has no box after the drag');
    expect(after.x, 'the drag did not move the button').toBeLessThan(box.x);
    expect(stored.pos, 'the drop position was not stored').toEqual({ x: Math.round(after.x), y: Math.round(after.y) });
    // The write half only: the read half - reload and land on the same spot - is the next arm.
    const before = stored.pos;
    await page.mouse.move(after.x + box.width / 2, after.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(after.x + box.width / 2 + 2, after.y + box.height / 2);
    await page.mouse.up();
    await page.waitForTimeout(300);
    const again = (await h.worker.evaluate(() => chrome.storage.local.get('pos'))) as { pos?: { x: number; y: number } };
    expect(again.pos, 'a 2 px move was treated as a drag').toEqual(before);
    const still = await page.locator(CORNER).boundingBox();
    if (!still) throw new Error('the corner host has no box after the small move');
    expect(still.x, 'a 2 px move moved the button').toBeCloseTo(after.x, 0);
    await page.close();
  });

  it('the button comes back where a drag left it, after a reload', async () => {
    const { page } = await openFixture(h);
    const box = await page.locator(CORNER).boundingBox();
    if (!box) throw new Error('the corner host has no box');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 260, box.y - 180, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    const moved = await page.locator(CORNER).boundingBox();
    if (!moved) throw new Error('the corner host has no box after the drag');
    expect(moved.x, 'the drag did not move the button').toBeLessThan(box.x);
    await page.reload({ waitUntil: 'load' });
    await settle(page);
    await waitForCorner(page, 1, 'the button never came back after the reload');
    const back = await page.locator(CORNER).boundingBox();
    if (!back) throw new Error('the corner host has no box after the reload');
    // The position production computed for the drag, read back off the live host after the reload. The assertion is
    // that the two agree - no number this file computes, and no re-implementation of place()'s clamp.
    expect(back.x, 'the button did not come back where the drag left it (x)').toBe(moved.x);
    expect(back.y, 'the button did not come back where the drag left it (y)').toBe(moved.y);
    await page.close();
  });

  it('the menu and the bubble open below the button when there is no room above it', async () => {
    const { page } = await openFixture(h);
    // Dragged to the very top, where production clamps y to 0 and nothing is left above the button.
    await dragCorner(page, 300, 2);
    const top = await page.locator(CORNER).boundingBox();
    if (!top) throw new Error('the corner host has no box after the drag');
    expect(top.y, 'the drag did not put the button at the top of the viewport').toBe(0);
    await page.mouse.click(top.x + top.width / 2, top.y + top.height / 2, { button: 'right' });
    expect(await waitAx(page, TEXTS.menuHide, true), 'a right-click on the button did not open the menu').toBe(true);
    // Read as a position, not as a class in the closed root: a column 60 px left of the host is inside the menu's
    // rendered width and outside the host, so the rows it hits are the menu's own rows and nothing else's.
    const innerH = await page.evaluate(() => window.innerHeight);
    const span = await cornerSpan(page, top.x - 60, 0, innerH - 1);
    expect(span.bottom - span.top + 1, 'the menu below the button is not its full height').toBe(MENU_HEIGHT);
    expect(span.top, 'the menu below the button is not clear of the button').toBe(top.y + top.height + MENU.gap);
    // The control: a bare-page column must hit nothing, or the two checks above could only ever pass.
    const control = await cornerSpan(page, 100, 0, innerH - 1);
    expect(control.bottom, 'the control column hit the corner host, so the check cannot report a miss').toBe(-1);
    await page.close();
  });

  // Its own harness: rules unavailable is what makes a page load get a run of state replies (content.ts retries), so
  // a reply landing during a drag is the normal first-run shape rather than a race to be won. Both halves of the defect
  // are measured here: the button moving under the pointer mid-drag, and the spot stored after it being where the reply
  // put it rather than where the drag left it. A shrink mid-drag is the same defect through the resize listener.
  it('a state reply landing during a drag does not move the button or store where the reply put it', async () => {
    const guard = await launchWithExtension();
    const page = await guard.context.newPage();
    try {
      await breakRules(guard);
      const origin = await guard.serveFixture(BLANK);
      await page.goto(origin, { waitUntil: 'load' });
      await waitForCorner(page, 1, 'the page never got its corner button with no rules loaded');
      const box = await page.locator(CORNER).boundingBox();
      if (!box) throw new Error('the corner host has no box');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(400, 300, { steps: 10 });
      const dragged = await page.locator(CORNER).boundingBox();
      if (!dragged) throw new Error('the corner host lost its box mid-drag');
      // A rules GET is something only a state reply can cause, so counting them across the hold measures that replies
      // were landing rather than assuming the 1 s retry loop delivered one.
      const gets = rulesGetCount(guard);
      await forceRulesFetch(guard.worker);
      await page.waitForTimeout(2_200);
      expect(rulesGetCount(guard), 'no state reply landed during the drag, so this arm proves nothing').toBeGreaterThan(gets);
      const held = await page.locator(CORNER).boundingBox();
      if (!held) throw new Error('the corner host lost its box during the drag');
      expect(held.x, 'a state reply during the drag re-placed the button under the pointer (x)').toBe(dragged.x);
      expect(held.y, 'a state reply during the drag re-placed the button under the pointer (y)').toBe(dragged.y);
      // The resize listener is the same defect from the other side: a shrink must not move a button the pointer holds.
      await page.setViewportSize({ width: 300, height: 200 });
      await page.waitForTimeout(300);
      const shrunk = await page.locator(CORNER).boundingBox();
      if (!shrunk) throw new Error('the corner host lost its box after the shrink');
      expect(shrunk.x, 'a resize during the drag re-placed the button (x)').toBe(dragged.x);
      expect(shrunk.y, 'a resize during the drag re-placed the button (y)').toBe(dragged.y);
      await page.mouse.up();
      await page.waitForTimeout(200);
      const pos = (await guard.worker.evaluate(async () => (await chrome.storage.local.get('pos')).pos)) as
        | { x: number; y: number }
        | undefined;
      expect(pos, 'the drag stored where the reply put the button, not where it landed').toEqual({
        x: Math.round(dragged.x),
        y: Math.round(dragged.y),
      });
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // The residual the drag guard buys: a shrink landing after the last pointermove and before the let-go leaves the
  // button where the pointer had it, which can be off-screen, and nothing brings it back afterwards - with rules
  // available content.ts stops retrying after the first reply, so no further state reply ever comes. Rare (a pause or
  // a hold in the drag), and deliberate: re-placing mid-drag is the defect round 2 removed. Its own harness, so the
  // arm's start is order-independent: fresh storage puts it at the default corner {660,640}, where the shared one puts
  // it wherever the order left it ({278,0} in the shipped order, {660,640} only if this arm ran first). seedRules
  // rather than breakRules because the defect is specific to the rules-available state (review probe G3: with replies
  // flowing the next one re-places the button within ~1 s).
  it('a window that shrinks between the last drag move and the let-go leaves the button on the screen', async () => {
    const guard = await launchWithExtension();
    const page = await guard.context.newPage();
    try {
      await seedRules(guard.worker);
      await page.setViewportSize({ width: 720, height: 700 });
      const origin = await guard.serveFixture(BLANK);
      await page.goto(origin, { waitUntil: 'load' });
      await waitForCorner(page, 1, 'the page never got its corner button');
      const box = await page.locator(CORNER).boundingBox();
      if (!box) throw new Error('the corner host has no box');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(500, 620, { steps: 10 });
      const dragged = await page.locator(CORNER).boundingBox();
      if (!dragged) throw new Error('the corner host lost its box mid-drag');
      // The shrink, after the last move and before the let-go, so no further pointermove can clamp it back.
      await page.setViewportSize({ width: 720, height: 300 });
      await page.waitForTimeout(300);
      const innerH = await page.evaluate(() => window.innerHeight);
      expect(innerH, 'the arm did not get the shrunken window it asked for').toBe(300);
      const held = await page.locator(CORNER).boundingBox();
      if (!held) throw new Error('the corner host lost its box after the shrink');
      // The premise, in two halves: the guard is what left it there, and it really was off-screen - without the second
      // half the assertion below could pass at the baseline for a button the drag never took off the screen.
      expect(held.y, 'the resize during the drag re-placed the button, so nothing is left off-screen to test').toBe(dragged.y);
      expect(held.y + held.height, 'the drag left the button on screen, so this arm proves nothing').toBeGreaterThan(innerH);
      await page.mouse.up();
      await page.waitForTimeout(300);
      const after = await page.locator(CORNER).boundingBox();
      if (!after) throw new Error('the corner host lost its box after the drag ended');
      expect(after.y + after.height, 'the button is off the bottom of the screen after the drag ended').toBeLessThanOrEqual(innerH);
      // The x axis as well: corner.ts says the let-go re-places at the spot the drag reached, and this window shrinks
      // in height only, so x is never clamped - measured, dragged x and after x are both 478 here (maxX 676). Without
      // it the arm pins one axis only: a let-go at the default corner reddens four arms and not this one (measured).
      expect(after.x, 'the re-place after the drag did not keep the spot the drag reached (x)').toBe(dragged.x);
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // A window too short for the menu on either side, at the smallest size in which the whole menu still fits: 218 px
  // is the menu (162), its gap (12) and the button's 44 px. Its own harness, because the shared one's storage carries a spot an
  // earlier arm dragged to the TOP - and a button at the top of a short window opens its menu below into room that
  // fits, so on the shared harness this arm passed at the baseline without testing anything (measured). At the default
  // corner the baseline flipped into 16 px of room below and clipped the menu to a 4 px sliver; measured at 160 px it
  // clipped to 4 of 98 rows, where the same menu fits above (both measured with the menu of three items).
  it('a window too short for the menu on either side keeps the menu on the screen', async () => {
    const guard = await launchWithExtension();
    const page = await guard.context.newPage();
    try {
      await seedRules(guard.worker);
      const origin = await guard.serveFixture(BLANK);
      await page.setViewportSize({ width: 640, height: 218 });
      await page.goto(origin, { waitUntil: 'load' });
      await waitForCorner(page, 1, 'the short window never got its corner button');
      const innerH = await page.evaluate(() => window.innerHeight);
      expect(innerH, 'the arm did not get the short window it asked for').toBe(218);
      await page.mouse.click(...(await cornerCentre(page)), { button: 'right' });
      expect(await waitAx(page, TEXTS.menuHide, true), 'a right-click on the button did not open the menu').toBe(true);
      const box = await page.locator(CORNER).boundingBox();
      if (!box) throw new Error('the corner host has no box');
      const span = await cornerSpan(page, box.x - 60, 0, innerH - 1);
      expect(span.bottom - span.top + 1, 'the menu is clipped by a 218 px window').toBe(MENU_HEIGHT);
      expect(box.y + box.height, 'the button itself hangs off the bottom of the screen').toBeLessThanOrEqual(innerH);
      const control = await cornerSpan(page, 100, 0, innerH - 1);
      expect(control.bottom, 'the control column hit the corner host, so the check cannot report a miss').toBe(-1);
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // The 218 px arm above carries no separate top-edge assertion: its scan starts at row 0, so a menu pushed off the
  // top is simply not hit and the height check is the one that fires (measured: dropping the clamp gives 82 of 98
  // rows, not a negative top). An assertion that cannot fail is not a check, so it was dropped rather than kept.
  // The band below is the same one, reached through a STORED spot instead of the default corner, which is the only way
  // to get there: at the default corner top is H - 60, so H - top is 60 and both room-below formulas agree at every
  // height. Here top is 40 in a 234 px window, so H - top - SIZE is 150 (no room below for the 174 the menu needs, the
  // shipped `- SIZE`) while H - top is 194 (room below, without it), where the menu opened below would be clipped.
  it('a stored spot near the top of a short window opens its menu above it, unclipped', async () => {
    const guard = await launchWithExtension();
    const page = await guard.context.newPage();
    try {
      await seedRules(guard.worker);
      await page.setViewportSize({ width: 640, height: 234 });
      await guard.worker.evaluate(() => chrome.storage.local.set({ pos: { x: 300, y: 40 } }));
      const origin = await guard.serveFixture(BLANK);
      await page.goto(origin, { waitUntil: 'load' });
      await waitForCorner(page, 1, 'the 234 px window never got its corner button');
      const innerH = await page.evaluate(() => window.innerHeight);
      expect(innerH, 'the arm did not get the short window it asked for').toBe(234);
      await page.mouse.click(...(await cornerCentre(page)), { button: 'right' });
      expect(await waitAx(page, TEXTS.menuHide, true), 'a right-click on the button did not open the menu').toBe(true);
      const box = await page.locator(CORNER).boundingBox();
      if (!box) throw new Error('the corner host has no box');
      // The stored spot is what puts the button in the band, so prove it was adopted: the default corner would be x 580.
      expect(box.x, 'the stored spot was not adopted, so this arm proves nothing').toBe(300);
      const span = await cornerSpan(page, box.x - 60, 0, innerH - 1);
      expect(span.bottom - span.top + 1, 'the menu is clipped by a 234 px window holding a stored spot').toBe(MENU_HEIGHT);
      const control = await cornerSpan(page, 100, 0, innerH - 1);
      expect(control.bottom, 'the control column hit the corner host, so the check cannot report a miss').toBe(-1);
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // The clamp's maxY term, at the only heights where it binds: under the menu, its gap and the button (218). The 218 px
  // arm sits exactly on that boundary, where the two forms coincide, so dropping maxY reddens nothing there. At 120 px
  // the button takes maxY or hangs off. The menu scrolls in such a window, so this arm asserts the button alone.
  it('a window shorter than the menu needs still keeps the button on the screen', async () => {
    const guard = await launchWithExtension();
    const page = await guard.context.newPage();
    try {
      await seedRules(guard.worker);
      await page.setViewportSize({ width: 640, height: 120 });
      await guard.worker.evaluate(() => chrome.storage.local.set({ pos: { x: 300, y: 0 } }));
      const origin = await guard.serveFixture(BLANK);
      await page.goto(origin, { waitUntil: 'load' });
      await waitForCorner(page, 1, 'the 120 px window never got its corner button');
      const innerH = await page.evaluate(() => window.innerHeight);
      expect(innerH, 'the arm did not get the short window it asked for').toBe(120);
      const box = await page.locator(CORNER).boundingBox();
      if (!box) throw new Error('the corner host has no box');
      expect(box.x, 'the stored spot was not adopted, so this arm proves nothing').toBe(300);
      expect(box.y + box.height, 'the button hangs off the bottom of the screen').toBeLessThanOrEqual(innerH);
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // Invariant 1's other half. The document's capture pointerdown is gated on isTrusted, and removing that gate leaves
  // the whole shipped suite green (measured), so this arm is the only thing that can fail it. The corner's root being
  // closed is the same shape: opening it leaves 21 of 21 green (measured).
  it('a page-forged pointerdown does not close the open menu', async () => {
    const { page } = await openFixture(h);
    await page.mouse.click(...(await cornerCentre(page)), { button: 'right' });
    expect(await waitAx(page, TEXTS.menuHide, true), 'a right-click on the button did not open the menu').toBe(true);
    // Forged: isTrusted is false, so the gate must turn it away. The real right-click above is the control that proves
    // the menu was open before it.
    await page.evaluate(() => {
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    await page.waitForTimeout(200);
    expect((await axNames(page)).includes(TEXTS.menuHide), "a page-forged pointerdown closed the extension's menu").toBe(true);
    await page.close();
  });

  it('the corner host shadow root is closed to the page', async () => {
    const { page } = await openFixture(h);
    const kind = await page.evaluate(() => {
      const host = document.querySelector('span[data-jh-corner]') as HTMLElement | null;
      if (host === null) return 'no host';
      return host.shadowRoot === null ? 'closed' : 'open';
    });
    expect(kind, 'the corner root is readable by the page').toBe('closed');
    await page.close();
  });

  // Two tabs on one origin share storage.local, and content.ts gives each page load several state replies, so a reply
  // landing in one tab after the other has dragged is a production shape - ruling 102 was wrong that it needed a race.
  // This arm is GREEN on the baseline: its proof is the mutation that drops the `pos === null` conjunct, which pulls tab
  // B's button to tab A's spot.
  it("a state reply carrying another tab's spot does not pull this tab's button there", async () => {
    const guard = await launchWithExtension();
    try {
      await breakRules(guard);
      const origin = await guard.serveFixture(BLANK);
      const b = await guard.context.newPage();
      await b.goto(origin, { waitUntil: 'load' });
      await waitForCorner(b, 1, 'tab B never got its corner button');
      await dragCorner(b, 478, 478);
      const bBox = await b.locator(CORNER).boundingBox();
      if (!bBox) throw new Error('tab B lost its corner host');
      // Tab A opens on the same origin and drags elsewhere, so storage now carries A's spot.
      const a = await guard.context.newPage();
      await a.goto(origin, { waitUntil: 'load' });
      await waitForCorner(a, 1, 'tab A never got its corner button');
      await dragCorner(a, 278, 278);
      const aBox = await a.locator(CORNER).boundingBox();
      if (!aBox) throw new Error('tab A lost its corner host');
      const stored = (await guard.worker.evaluate(async () => (await chrome.storage.local.get('pos')).pos)) as
        | { x: number; y: number }
        | undefined;
      expect(stored, "tab A's drag did not store where its own button landed").toEqual({
        x: Math.round(aBox.x),
        y: Math.round(aBox.y),
      });
      // Tab B's next reply carries A's spot. B has a spot of its own, and that is what must hold it there.
      const gets = rulesGetCount(guard);
      await forceRulesFetch(guard.worker);
      await b.waitForTimeout(2_200);
      expect(rulesGetCount(guard), 'no state reply landed in tab B, so this arm proves nothing').toBeGreaterThan(gets);
      const bAfter = await b.locator(CORNER).boundingBox();
      if (!bAfter) throw new Error('tab B lost its corner host after the reply');
      expect(bAfter.x, "tab B's button was pulled to tab A's spot (x)").toBe(bBox.x);
      expect(bAfter.y, "tab B's button was pulled to tab A's spot (y)").toBe(bBox.y);
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // Hide stores the HOSTNAME, and every fixture origin is 127.0.0.1, so these arms get their own harness: hiding in
  // the shared one would take the button away from every later arm in this file.
  it('the menu hides the button on this site, stores the site, and removes the plus signs', async () => {
    const guard = await launchWithExtension();
    try {
      await seedRules(guard.worker);
      const { page, origin } = await openFixture(guard);
      await waitForPluses(page, 2);
      const box = await page.locator(CORNER).boundingBox();
      if (!box) throw new Error('the corner host has no box');
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
      expect(await waitAx(page, TEXTS.menuHide, true), 'a right-click on the button did not open the menu').toBe(true);
      expect((await axNames(page)).includes(TEXTS.menuOpen), 'the menu is missing Open Job hunt').toBe(true);
      expect((await axNames(page)).includes(TEXTS.menuOptions), 'the menu is missing Options').toBe(true);
      const item = await menuItemAt(page, 4);
      await page.mouse.click(item.x, item.y);
      expect(await waitAx(page, TEXTS.menuHide, false, 3_000), 'the menu stayed open').toBe(true);
      await waitForCorner(page, 0, 'hiding the site did not take the button away', 3_000);
      const stored = (await guard.worker.evaluate(() => chrome.storage.local.get('hidden'))) as { hidden?: string[] };
      expect(stored.hidden, 'the site was not stored as hidden').toContain(new URL(origin).hostname);
      // Hiding the site takes the plus signs too (design 4.A, I1).
      expect(await plusCount(page), 'hiding the site left plus signs').toBe(0);
      await page.close();
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // I1: Hide on this site removes the plus signs in every frame, they stay gone under new links and a reload, and a
  // site hidden at load never builds any.
  const HIDDEN_FRAMES = readFileSync(join(import.meta.dirname, 'fixtures/hidden-frames.html'), 'utf8');

  async function openFrames(guard: Harness): Promise<{ page: Page; frames: Frame[] }> {
    const crossOrigin = await guard.serveFixture(`<!doctype html><html><body><a href="${JOB}">Cross job</a></body></html>`);
    const html = HIDDEN_FRAMES.replaceAll('__JOB__', JOB).replace('__CROSS__', `${crossOrigin}/`);
    const page = await guard.context.newPage();
    await page.goto(await guard.serveFixture(html), { waitUntil: 'load' });
    await waitForCorner(page, 1, 'no corner button');
    const frames = page.frames().filter((f) => f !== page.mainFrame());
    expect(frames, 'the same-origin and cross-origin frames did not both load').toHaveLength(2);
    for (const target of [page, ...frames]) await waitForPluses(target, 1);
    return { page, frames };
  }

  const plusCounts = (page: Page, frames: Frame[]): Promise<number[]> =>
    Promise.all([page, ...frames].map((t) => plusCount(t)));

  it('hide from the menu removes the plus signs in the top frame and both iframes, for good', async () => {
    const guard = await launchWithExtension();
    try {
      await seedRules(guard.worker);
      const { page, frames } = await openFrames(guard);
      const box = await page.locator(CORNER).boundingBox();
      if (!box) throw new Error('the corner host has no box');
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
      expect(await waitAx(page, TEXTS.menuHide, true), 'the menu did not open').toBe(true);
      const item = await menuItemAt(page, 4);
      await page.mouse.click(item.x, item.y);
      const t0 = Date.now();
      while (Date.now() - t0 < 3_000 && (await plusCounts(page, frames)).some((n) => n > 0)) await page.waitForTimeout(100);
      expect(await plusCounts(page, frames), 'plus signs survived the hide').toEqual([0, 0, 0]);
      const late = (j: string) => {
        const a = document.createElement('a');
        a.href = j;
        a.textContent = 'late';
        document.body.appendChild(a);
      };
      for (const t of [page, ...frames]) await t.evaluate(late, `${JOB}9`);
      await page.waitForTimeout(1_000);
      expect(await plusCounts(page, frames), 'a new matching link got a plus after the hide').toEqual([0, 0, 0]);
      await page.reload({ waitUntil: 'load' });
      await page.waitForTimeout(2_000);
      const after = page.frames().filter((f) => f !== page.mainFrame());
      expect(after, 'the frames did not reload').toHaveLength(2);
      expect(await plusCounts(page, after), 'plus signs came back after a reload').toEqual([0, 0, 0]);
      expect(await cornerCount(page), 'the corner came back after a reload').toBe(0);
      await page.close();
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  it('a site already hidden at load gets no plus signs and no corner', async () => {
    const guard = await launchWithExtension();
    try {
      await seedRules(guard.worker);
      await guard.worker.evaluate(() => chrome.storage.local.set({ hidden: ['127.0.0.1'] }));
      const crossOrigin = await guard.serveFixture(`<!doctype html><html><body><a href="${JOB}">Cross job</a></body></html>`);
      const html = HIDDEN_FRAMES.replaceAll('__JOB__', JOB).replace('__CROSS__', `${crossOrigin}/`);
      const page = await guard.context.newPage();
      await page.goto(await guard.serveFixture(html), { waitUntil: 'load' });
      await page.waitForTimeout(2_500);
      const frames = page.frames().filter((f) => f !== page.mainFrame());
      expect(frames).toHaveLength(2);
      expect(await plusCounts(page, frames)).toEqual([0, 0, 0]);
      expect(await cornerCount(page)).toBe(0);
      await page.close();
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  it('a hidden site keeps no button across a reload, and answers a feedback message shown:false', async () => {
    const guard = await launchWithExtension();
    const page = await guard.context.newPage();
    try {
      await seedRules(guard.worker);
      const origin = await guard.serveFixture(FIXTURE);
      await page.goto(origin, { waitUntil: 'load' });
      await waitForCorner(page, 1, 'the button never appeared on a freshly loaded page');
      // Control, measured before anything is hidden: the same message IS shown here, so `shown:false` below is the
      // hidden gate and not a channel that never works.
      expect((await feedback(guard.worker, origin, { ok: true })).reply, 'the control feedback was not shown').toEqual({
        shown: true,
      });
      const box = await page.locator(CORNER).boundingBox();
      if (!box) throw new Error('the corner host has no box');
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
      expect(await waitAx(page, TEXTS.menuHide, true), 'the menu did not open').toBe(true);
      const item = await menuItemAt(page, 4);
      await page.mouse.click(item.x, item.y);
      await waitForCorner(page, 0, 'the button survived the hide, so the reload check below proves nothing', 3_000);
      await page.reload({ waitUntil: 'load' });
      await settle(page);
      expect(await cornerCount(page), 'the button came back after a reload').toBe(0);
      expect((await feedback(guard.worker, origin, { ok: true })).reply, 'a hidden site claimed to have shown it').toEqual({
        shown: false,
      });
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  it('not set up: the button offers Options, and a drop says to set the address', async () => {
    const guard = await launchWithExtension({ address: '' });
    const page = await guard.context.newPage();
    try {
      // The rules are seeded straight into storage, so this arm tests the not-set-up look alone: with no address the
      // worker's own refresh cannot run (addressOf() is ''), and seedRules would then store no rules at all, which
      // would put the warning dot on the button as well.
      await guard.worker.evaluate((rules) => chrome.storage.local.set({ rules }), JOB_LINK_RULES.map(({ id, pattern }) => ({ id, pattern })));
      const origin = await guard.serveFixture(FIXTURE);
      await page.goto(origin, { waitUntil: 'load' });
      await waitForCorner(page, 1, 'the not-set-up page never got its corner button');
      const before = posts(guard).length;
      await dropOnCorner(page, 'text/uri-list', JOB);
      expect(await waitAx(page, TEXTS.setAddress, true), 'the not-set-up drop showed nothing').toBe(true);
      expect(posts(guard), 'a drop sent with no address stored').toHaveLength(before);
      // The setup look is behavioural, not a colour: a click opens Options instead of sending.
      await page.click(CORNER);
      expect(await waitForPageUrl(guard, 'chrome-extension://'), 'a click in the setup look opened nothing').toContain(
        'options.html',
      );
      expect(posts(guard), 'the setup click also posted').toHaveLength(before);
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  it('desktop mode: a double-click says to open the desktop app', async () => {
    const guard = await launchWithExtension();
    const page = await guard.context.newPage();
    try {
      const port = Number(new URL(guard.api.origin).port);
      await guard.worker.evaluate((v) => chrome.storage.local.set(v), { pairing: { port, key: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8' } });
      const origin = await guard.serveFixture(FIXTURE);
      await page.goto(origin, { waitUntil: 'load' });
      await waitForCorner(page, 1, 'the page never got its corner button');
      await page.dblclick(CORNER);
      expect(await waitAx(page, TEXTS.openDesktop, true), 'the desktop-mode double-click showed nothing').toBe(true);
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  it('rules unavailable: the warning dot carries the rules text, and a drop still works', async () => {
    const guard = await launchWithExtension();
    const page = await guard.context.newPage();
    try {
      await breakRules(guard);
      const origin = await guard.serveFixture(FIXTURE);
      await page.goto(origin, { waitUntil: 'load' });
      await waitForCorner(page, 1, 'the page never got its corner button with no rules loaded');
      // A `role="img"` node takes its `title` as its accessible name (measured), which is what makes the dot readable
      // from a closed root - and also gives it the native tooltip the brief asks for.
      expect(await waitAx(page, TEXTS.rulesUnavailable, true), 'the warning dot never showed').toBe(true);
      expect((await axNames(page)).includes(TEXTS.notALink), 'the dot state hid the button').toBe(false);
      // The string says right-click and drop still work, so the drop must still work with no rules loaded.
      const before = posts(guard).length;
      await dropOnCorner(page, 'text/uri-list', JOB);
      expect(await waitAx(page, TEXTS.sent, true), 'a drop with no rules loaded never sent').toBe(true);
      expect(posts(guard)).toHaveLength(before + 1);
      expect(posts(guard).at(-1)?.body).toBe(JSON.stringify({ urls: [JOB] }));
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // Its own harness, because it seeds a spot no other arm may inherit: a position far outside the window is the whole
  // point of the arm, and the shared harness's pages would all start there.
  it('a stored spot that outlives a smaller window is clamped onto the screen', async () => {
    const guard = await launchWithExtension();
    const page = await guard.context.newPage();
    try {
      await seedRules(guard.worker);
      await page.setViewportSize({ width: 520, height: 400 });
      // A spot dragged on a taller window: x is inside this one, y is far outside it.
      await guard.worker.evaluate(() => chrome.storage.local.set({ pos: { x: 200, y: 900 } }));
      const origin = await guard.serveFixture(FIXTURE);
      await page.goto(origin, { waitUntil: 'load' });
      await waitForCorner(page, 1, 'the clamped button never appeared in the smaller window');
      const box = await page.locator(CORNER).boundingBox();
      if (!box) throw new Error('the corner host has no box');
      // The axis with room keeps the stored spot exactly: production's own computed position, off the live host.
      expect(box.x, 'a stored spot inside the window was moved anyway').toBe(200);
      expect(box.y, 'the stored spot was placed unclamped').not.toBe(900);
      // What the clamp is for: the whole button is on this smaller screen.
      expect(box.y + box.height, 'the clamped button hangs off the bottom of the viewport').toBeLessThanOrEqual(400);
      expect(box.x + box.width, 'the clamped button hangs off the right of the viewport').toBeLessThanOrEqual(520);
      await page.close();
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // The clamp's maxX term, the sibling of the arm above. That one stores x 200 and asserts it back, so maxX is at least
  // 200 there and the term never binds: measured, dropping it reddens nothing of that arm. This one stores an x outside
  // the window. Its own harness, because it seeds a spot no other arm may inherit.
  it('a stored spot whose x is outside the window is clamped onto the screen', async () => {
    const guard = await launchWithExtension();
    const page = await guard.context.newPage();
    try {
      await seedRules(guard.worker);
      await page.setViewportSize({ width: 640, height: 400 });
      // x is far outside this window; y is inside it, and y is the control - the stored spot has to be adopted.
      const STORED_X = 1200;
      await guard.worker.evaluate((x) => chrome.storage.local.set({ pos: { x, y: 100 } }), STORED_X);
      const origin = await guard.serveFixture(BLANK);
      await page.goto(origin, { waitUntil: 'load' });
      await waitForCorner(page, 1, 'the clamped button never appeared in the smaller window');
      const box = await page.locator(CORNER).boundingBox();
      if (!box) throw new Error('the corner host has no box');
      // What the control establishes: the axis with room keeps the stored spot exactly, so the spot was adopted. It
      // says nothing about x, so the equality below is the one that pins the adopted x against the default corner.
      expect(box.y, 'the stored spot was not adopted, so this arm proves nothing').toBe(100);
      // What the clamp is for: the clamped button lands flush against the right edge, where maxX puts it. The edge is
      // the page's own innerWidth - corner.ts computes maxX and the default corner from it - so nothing is hardcoded.
      const innerW = await page.evaluate(() => window.innerWidth);
      // The precondition the equality silently depends on: with a stored x inside the window nothing is clamped, and
      // the button would not be flush at all. A wider viewport or a smaller stored x fails here, naming that cause.
      expect(STORED_X, 'the stored x is not outside the window, so nothing was clamped and this arm proves nothing').toBeGreaterThan(innerW);
      expect(box.x + box.width, 'the clamped button is not flush against the right edge of the viewport').toBe(innerW);
      await page.close();
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // The brief's last arm. Its `ServiceWorker.stopWorker` is unreachable from Playwright - measured four ways, log at
  // ~/reports/job-hunt/2026-12/2026-12-15/b45-task8/probe-idle-kill.log: `newCDPSession` takes only a Page or a Frame,
  // a nested session cannot be sent on and the command fails "Invalid parameters" from the page session, the debug
  // pipe leaves no DevToolsActivePort, and with the POST hanging the worker was alive after 90 s. So the worker's
  // TEST-ONLY `jhRefuseSend` closes the port instead, which is the only known way to put `lastError` on the sender.
  it('a send whose worker never answers shows the unconfirmed X', async () => {
    const guard = await launchWithExtension();
    const page = await guard.context.newPage();
    try {
      await seedRules(guard.worker);
      // The POST never answers, so the send is genuinely in flight - the state a worker that dies mid-send leaves.
      guard.api.hangPost = true;
      const origin = await guard.serveFixture(FIXTURE);
      await page.goto(origin, { waitUntil: 'load' });
      await waitForCorner(page, 1, 'the page never got its corner button while the worker was stopped');
      // Control, before the hook: with the API hanging and the channel open the send stays busy and shows no X, so
      // the X below is the refused answer and not the hang. The request is recorded when it arrives, before it hangs.
      // The hang does end in an X of its own (the arm below), but only after SEND_TIMEOUT_MS and with the unreachable
      // text, so neither can be mistaken for the unconfirmed X this arm reads well inside that bound.
      const before = posts(guard).length;
      const dropped = Date.now();
      await dropOnCorner(page, 'text/uri-list', JOB);
      const names = await axNames(page);
      expect(Date.now() - dropped, 'the control read came too late to tell the hang from its timeout').toBeLessThan(SEND_TIMEOUT_MS / 2);
      expect(names.includes(TEXTS.unconfirmed), 'the hanging send showed an X before the hook').toBe(false);
      expect(names.includes(TEXTS.unreachable), 'the hanging send timed out before its bound').toBe(false);
      expect(posts(guard), 'the hanging send never reached the API').toHaveLength(before + 1);
      await refuseSend(guard.worker, true);
      const second = posts(guard).length;
      await dropOnCorner(page, 'text/uri-list', OTHER_JOB);
      expect(await waitAx(page, TEXTS.unconfirmed, true), 'the refused send showed nothing').toBe(true);
      // The worker never ran the send, so nothing reached the API. The X is the string the content script wrote off
      // its own failed channel; there is no response body here, and none is quoted.
      expect(posts(guard), 'the refused send still posted').toHaveLength(second);
      await page.close();
    } finally {
      await guard.close().catch(() => undefined);
    }
  });

  // Invariant 6: every action ends in a check or X. An app that accepts the connection and never answers used to leave
  // the send busy for good; the worker's POST is bounded by SEND_TIMEOUT_MS (send.ts, where the bound is sized).
  it('a send whose app never answers ends in the unreachable X after the bound', async () => {
    const guard = await launchWithExtension();
    const page = await guard.context.newPage();
    try {
      await seedRules(guard.worker);
      guard.api.hangPost = true;
      await page.goto(await guard.serveFixture(FIXTURE), { waitUntil: 'load' });
      await waitForCorner(page, 1, 'the page never got its corner button');
      const before = posts(guard).length;
      const dropped = Date.now();
      await dropOnCorner(page, 'text/uri-list', JOB);
      // Not before the bound: the X below is the timeout, not some other failure.
      await page.waitForTimeout(SEND_TIMEOUT_MS / 2);
      expect((await axNames(page)).includes(TEXTS.unreachable), 'the hanging send showed the X before its bound').toBe(false);
      expect(posts(guard), 'the hanging send never reached the API').toHaveLength(before + 1);
      const ended = await waitAx(page, TEXTS.unreachable, true, SEND_TIMEOUT_MS + 3_000);
      expect(ended, 'no unreachable X within SEND_TIMEOUT_MS + 3 s of the drop: the POST bound is longer than SEND_TIMEOUT_MS, or the send never ended').toBe(true);
      expect(Date.now() - dropped, 'the X came before the bound').toBeGreaterThanOrEqual(SEND_TIMEOUT_MS);
      await page.close();
    } finally {
      await guard.close().catch(() => undefined);
    }
  });
});