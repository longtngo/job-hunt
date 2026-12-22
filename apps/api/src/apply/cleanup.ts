// A run that ends without a send (design "Run ends without a send"): the site storage of every origin the run loaded,
// and the cookies added or changed since its first fill, except a login made during a wall turn.
import type { BrowserContext } from 'playwright';

type CookieKey = { name: string; domain: string; path: string; value: string };

/**
 * Every site storage type but cookies (they have their own rule below). Probed on Chrome 157: each is accepted alone;
 * websql, shared_storage and storage_buckets are refused ("No valid storage type"), so they are left out.
 */
export const STORAGE_TYPES = 'file_systems,indexeddb,local_storage,cache_storage,service_workers';

const id = (a: CookieKey, b: CookieKey) => a.name === b.name && a.domain === b.domain && a.path === b.path;
/** The domains of a site login the user made themselves (MyGreenhouse is host-only; Greenhouse rotates its session each response). Exact compare, never a suffix: `notlinkedin.com` is not LinkedIn. */
const LOGIN_DOMAINS = new Set(['my.greenhouse.io', '.linkedin.com', 'www.linkedin.com', '.www.linkedin.com']);
const same = (a: CookieKey, b: CookieKey) => id(a, b) && a.value === b.value;

/**
 * Clears each origin from a page session (on the browser session Storage.clearDataForOrigin fails); one origin failing
 * still clears the rest and the cookies, then rejects. A cookie is kept only when it is exactly as at the first fill, or
 * is one a wall turn set or changed (by name, domain and path: a site rotating its session keeps the login), or is on a signed-in site's own domain (LOGIN_DOMAINS); every
 * other cookie is deleted. No first fill (null): none is. Once `stale` (the caller's chore timed out: the browser may be
 * a later run's) nothing more is cleared and it resolves: the caller keeps the origins for a later clear.
 */
export async function clearUnsent(ctx: BrowserContext, o: { origins: string[]; atFirstFill: CookieKey[] | null; walls: { start: CookieKey[]; end: CookieKey[] }[] }, stale: () => boolean = () => false): Promise<void> {
  if (stale()) return;
  const errors: unknown[] = [];
  const origins = async () => {
    const page = await ctx.newPage();
    try {
      const s = await ctx.newCDPSession(page);
      if (stale()) return;
      await Promise.all(o.origins.map((origin) => s.send('Storage.clearDataForOrigin', { origin, storageTypes: STORAGE_TYPES }).catch((e: unknown) => errors.push(e))));
    } finally {
      await page.close();
    }
  };
  const cookies = async () => {
    if (!o.atFirstFill) return;
    const before = o.atFirstFill;
    const logins = o.walls.flatMap((w) => w.end.filter((c) => !w.start.some((s) => same(s, c))));
    for (const c of await ctx.cookies()) {
      if (stale()) return;
      if (!before.some((k) => same(k, c)) && !logins.some((k) => id(k, c)) && !LOGIN_DOMAINS.has(c.domain)) await ctx.clearCookies({ name: c.name, domain: c.domain, path: c.path });
    }
  };
  // Apart, so neither waits for the other; both finish before the first failure is thrown.
  const failed = (await Promise.allSettled([origins(), cookies()])).find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
  if (errors.length) throw new Error(`Some site storage was not cleared (${errors.length} of ${o.origins.length} origins): ${String(errors[0])}`);
}
