// Shared by test/plus.chrome.spec.ts and test/plus-later.chrome.spec.ts: the fixtures' addresses, helpers and hooks.
import { afterAll, beforeAll } from 'vitest';
import type { Page } from 'playwright';
import { launchWithExtension, seedRules, type Harness } from './harness';
import { readFixture, waitForPluses } from './plus';

export let h: Harness;
export const navs: string[] = [];

export const posts = (): Harness['api']['requests'] =>
  h.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs');

// The CARD shape, where the plus sits INSIDE the link. `reparent.html` above is `after` mode, so the move orphans
// the host, `checkPosition` fails and `moveScope` runs by accident. Here the host travels with its anchor, so
// `checkPosition` passes and nothing re-checked the scope at all (N1). Every arm below is on this fixture.

export type Card = {
  all: number;
  perLi: Record<string, number>;
  aHostInside: boolean | null;
  where: string[];
  resolved: string;
};

/** The four card arms, each opening its own page so no arm's move leaks into the next. */
export async function cardArm(
  run: (page: Page, shape: () => Promise<Card>, call: (fn: string, a?: string, b?: string) => Promise<void>) => Promise<void>,
): Promise<void> {
  const page = await h.context.newPage();
  try {
    await page.goto(await h.serveFixture(readFixture('reparent-card.html')), { waitUntil: 'load' });
    await waitForPluses(page, 4);
    const shape = (): Promise<Card> =>
      page.evaluate(() => (window as unknown as { __shape: () => Card }).__shape());
    // `page.evaluate` takes ONE argument, so the fixture call's own arguments travel inside an object. Passing them
    // positionally is silently dropped at runtime and the fixture throws - measured: the test then reports as
    // pending with no result at all, which reads as "did not run" rather than as the failure it is.
    const call = (fn: string, a = '', b = ''): Promise<void> =>
      page.evaluate(
        (o: { fn: string; a: string; b: string }) => {
          const w = window as unknown as Record<string, (x?: string, y?: string) => void>;
          w[o.fn](o.a, o.b);
        },
        { fn, a, b },
      );
    await run(page, shape, call);
  } finally {
    await page.close();
  }
}

// F7: the SAME shape with the anchor WRAPPED in a <div>, which is what a real board's client-side sort or filter
// moves - it moves an item's content, not the anchor. `node.closest('a')` on a removed wrapper is null, so its
// anchor never reached `touched`, and on the card shape `checkPosition` passes too, so `moveScope` never ran. The
// anchor stayed plused in the item it arrived in while the dedup entry stayed in the item it left.

export type Wrap = {
  all: number;
  perLi: Record<string, number>;
  linksPerLi: Record<string, number>;
  perHref: Record<string, number>;
  aHostInside: boolean | null;
  resolvedA: string | null;
  addedHost: boolean | null;
};

/** The wrapper arms, each opening its own page so no arm's move leaks into the next. */
export async function wrapArm(
  run: (page: Page, shape: () => Promise<Wrap>, call: (fn: string, a?: string, b?: string) => Promise<void>) => Promise<void>,
): Promise<void> {
  const page = await h.context.newPage();
  try {
    await page.goto(await h.serveFixture(readFixture('reparent-wrap-card.html')), { waitUntil: 'load' });
    await waitForPluses(page, 4);
    const shape = (): Promise<Wrap> =>
      page.evaluate(() => (window as unknown as { __shape: () => Wrap }).__shape());
    // `page.evaluate` takes ONE argument, so the fixture call's own arguments travel inside an object - passing them
    // positionally is silently dropped and the fixture throws, which vitest reports as pending, not as a failure.
    const call = (fn: string, a = '', b = ''): Promise<void> =>
      page.evaluate(
        (o: { fn: string; a: string; b: string }) => {
          const w = window as unknown as Record<string, (x?: string, y?: string) => void>;
          w[o.fn](o.a, o.b);
        },
        { fn, a, b },
      );
    await run(page, shape, call);
  } finally {
    await page.close();
  }
}

// F8 and F9 both turn on one thing: the href ATTRIBUTE removed from an anchor that already carries a plus.
// `isJobLink` is `instanceof HTMLAnchorElement && typeof getAttribute('href') === 'string'`, so it is FALSE once
// the attribute is gone, while `link.href` reads as the empty string. Round 1's attribute branch was
// `else if (record.target instanceof HTMLAnchorElement) consider(record.target)`, so a removal reached
// `consider` -> `refresh` -> `removePlus`; round 2 gated the whole branch with `isJobLink(inside)` and dropped it.
// No shipped test removed an href attribute before this one, which is why it survived a mutation-proven round.

export type HrefShape = {
  small: Record<string, { hasHref: boolean; resolved: string; hosts: number; after: boolean } | null>;
  bigHosts: number;
  bigLinks: number;
  bigWithHref: number;
  bigConnected: number;
  total: number;
};

/** One page per arm: the 300 generated links make the fixture heavy, and no arm may leak into the next. */
export async function hrefArm(run: (page: Page, shape: () => Promise<HrefShape>) => Promise<void>): Promise<void> {
  const page = await h.context.newPage();
  try {
    await page.goto(await h.serveFixture(readFixture('href-removed.html')), { waitUntil: 'load' });
    // 300 generated card links (one per <li>, so one dedup scope and one href each) plus #A and #B. #C has no href
    // attribute, so it has no plus: 302.
    await waitForPluses(page, 302);
    const shape = (): Promise<HrefShape> =>
      page.evaluate(() => (window as unknown as { __shape: () => HrefShape }).__shape());
    await run(page, shape);
  } finally {
    await page.close();
  }
}

// `page.evaluate` takes ONE argument, so both of the fixture call's own travel inside an object. Passing them
// positionally is silently dropped and the fixture runs with `undefined` - measured: `__addHref('C')` set the
// attribute to the string "undefined", which resolved to a non-job URL and the arm failed for that reason instead.
export const fixtureCall = (page: Page, fn: string, a = '', b = ''): Promise<void> =>
  page.evaluate(
    (o: { fn: string; a: string; b: string }) => {
      (window as unknown as Record<string, (x?: string, y?: string) => void>)[o.fn](o.a, o.b);
    },
    { fn, a, b },
  );


/** The hooks of each file's own `describe`. */
export function setup(): void {
  beforeAll(async () => {
    h = await launchWithExtension();
    // The worker's install-time rules fetch runs before a test can seed an address, so without this every page
    // gets `state.rules === null` and correctly renders no plus signs at all.
    await seedRules(h.worker);
    // Job hosts are route-fulfilled so no test ever reaches the real network (invariant 7). `/acme/` serves the
    // push-state fixture; every other greenhouse path is a navigation target the spec records and fulfills.
    await h.context.route('https://boards.greenhouse.io/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/acme' || url.pathname === '/acme/') {
        await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: readFixture('push-state.html') });
        return;
      }
      navs.push(url.href);
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>nav marker</title>' });
    });
  });

  afterAll(async () => {
    await h.close();
  });
}
