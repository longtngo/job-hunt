// Shared by test/plus.chrome.spec.ts and test/plus-sent.chrome.spec.ts.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { Frame, Page } from 'playwright';

export const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url));
export const readFixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

export const GREENHOUSE_JOB = 'https://boards.greenhouse.io/acme/jobs/1111';
// The base-repoint fixture's link resolves against <base>; the same-frame arm repoints it to another board.
export const BETA_BASE = 'https://boards.greenhouse.io/beta/';
export const BETA_JOB = 'https://boards.greenhouse.io/beta/jobs/4242';
// The push-state fixture is served from /acme/, so its relative "jobs/77" resolves against the document URL.
export const PUSH_BETA = 'https://boards.greenhouse.io/beta/jobs/77';
// The re-parent fixtures resolve their relative hrefs against a <base>; these are the two resolved forms.
export const WRAP_H1 = 'https://boards.greenhouse.io/acme/jobs/h1';
export const WRAP_H1_LEVER = 'https://jobs.lever.co/jobs/h1';

/** Counts the plus hosts in a page or frame. The marker is static, so the page's own state is unreadable. */
export async function plusCount(target: Page | Frame): Promise<number> {
  return target.evaluate(() => document.querySelectorAll('span[data-jh-plus]').length);
}

/** Waits until the plus count is `expected` and stable, after a minimum settle so the scan has definitely run. */
export async function waitForPluses(target: Page | Frame, expected: number, timeoutMs = 8_000): Promise<number> {
  const started = Date.now();
  let stable = 0;
  let last = -1;
  for (;;) {
    last = await plusCount(target);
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

/** Two animation frames plus a margin, so a queued reconcile batch has definitely run. */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))));
  await page.waitForTimeout(120);
}

/** Every name in the page's full accessibility tree, which includes closed-shadow content (measured). */
export async function axNames(page: Page): Promise<string[]> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree', {});
    return nodes.map((n: { name?: { value?: string } }) => n.name?.value ?? '').filter((s) => s !== '');
  } finally {
    await cdp.detach();
  }
}

/** The accessible name of the first element matching `selector`, or null. A non-match returns nodeId 0 (measured). */
export async function axNameOf(page: Page, selector: string): Promise<string | null> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    if (!nodeId) return null;
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId });
    return nodes?.[0]?.name?.value ?? null;
  } finally {
    await cdp.detach();
  }
}

/** Presses Tab until the focused element is a plus host (focus retargets to the host from a closed root). */
export async function tabToPlus(page: Page): Promise<boolean> {
  for (let i = 0; i < 30; i += 1) {
    await page.keyboard.press('Tab');
    const hit = await page.evaluate(() => {
      const a = document.activeElement;
      return a instanceof HTMLElement && a.hasAttribute('data-jh-plus');
    });
    if (hit) return true;
  }
  return false;
}

/** Every plus badge's class, in document order, read through CDP's piercing DOM (closed roots included). The AX tree
 *  cannot tell a busy plus from a fresh one - both are labelled "Send to Job hunt" - so the spinner is read here. */
export async function badgeClasses(page: Page): Promise<string[]> {
  type N = { attributes?: string[]; children?: N[]; shadowRoots?: N[]; contentDocument?: N };
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as { root: N };
    const attr = (n: N, k: string): string | null => {
      const a = n.attributes ?? [];
      const i = a.indexOf(k);
      return i >= 0 && i % 2 === 0 ? (a[i + 1] ?? null) : null;
    };
    const out: string[] = [];
    const walk = (n: N): void => {
      if (attr(n, 'data-jh-plus') !== null && n.shadowRoots?.length) {
        const badge = (n.shadowRoots[0]?.children ?? []).find((c) => /\bbadge\b/.test(attr(c, 'class') ?? ''));
        out.push(badge ? (attr(badge, 'class') ?? '?') : '?');
      }
      for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? [])]) walk(c);
      // A same-process iframe (another port is cross-origin but the same site) hangs off its element.
      if (n.contentDocument) walk(n.contentDocument);
    };
    walk(root);
    return out;
  } finally {
    await cdp.detach();
  }
}
