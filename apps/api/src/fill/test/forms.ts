// Harness for the form reader's chrome specs: a fixture server (127.0.0.1, plus 127.0.0.2 as a second site) and a
// headless Chrome (offline but loopback, service workers blocked).
import { mkdtempSync, rmSync } from 'node:fs';
import type { IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { startFixtureServer, type Route } from '../../test/fixture-server';

export type FormRoute = Route | ((q: { method: string; url: string; body: string; headers: IncomingHttpHeaders }) => Route | Promise<Route>);

const pathOf = (url: string) => new URL(url, 'http://x').pathname;

/**
 * Serves `routes` (raw path, then pathname) and answers anything else 200 `ok`, logging every request. `sends()` is
 * what left the browser: every non-GET, and every GET that is not a page route (Chrome's own /favicon.ico counts as one).
 * With `b2`, the same routes are served on 127.0.0.2 too, and `{B2}` in a route's html is that second site's origin.
 */
export async function startForms(routes: Record<string, FormRoute>, o: { b2?: boolean } = {}) {
  const log: { method: string; url: string; body: string; host: string }[] = [];
  const routeOf = (url: string) => routes[url] ?? routes[pathOf(url)];
  const onRequest = (host: string) => async (q: { method: string; url: string; body: string; headers: IncomingHttpHeaders }) => {
    log.push({ method: q.method, url: q.url, body: q.body, host });
    const r = routeOf(q.url);
    if (!r) return { html: 'ok' };
    const route = typeof r === 'function' ? await r(q) : r;
    return b && route.html ? { ...route, html: route.html.split('{B2}').join(b.origin) } : route;
  };
  // onRequest reads `b` only when a request arrives, after both servers are up.
  const b = o.b2 ? await startFixtureServer({}, { host: '127.0.0.2', onRequest: onRequest('127.0.0.2') }) : undefined;
  const a = await startFixtureServer({}, { onRequest: onRequest('127.0.0.1') });
  return {
    url: a.url,
    b2url: (p: string) => {
      if (!b) throw new Error('startForms without b2');
      return b.url(p);
    },
    log,
    sends: () => log.filter((l) => l.method !== 'GET' || (!routeOf(l.url) && pathOf(l.url) !== '/favicon.ico')).map((l) => `${l.method} ${l.url}`),
    wsFrames: () => a.wsFrames() + (b?.wsFrames() ?? 0),
    close: async () => void (await Promise.all([a.close(), b?.close()])),
  };
}

/** A headless Chrome on a fresh profile, offline but for loopback. */
export async function launchOffline(o: { b2?: boolean; args?: string[] } = {}): Promise<{ ctx: BrowserContext; page: Page; close(): Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), 'jh-forms-'));
  let ctx: BrowserContext | undefined;
  const close = async () => {
    await ctx?.close().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    ctx = await chromium.launchPersistentContext(dir, {
      channel: 'chrome',
      headless: true,
      serviceWorkers: 'block',
      args: [...(o.args ?? []), `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1${o.b2 ? ', EXCLUDE 127.0.0.2' : ''}`],
    });
    return { ctx, page: ctx.pages()[0] ?? (await ctx.newPage()), close };
  } catch (e) {
    await close();
    throw e;
  }
}

type Forms = Awaited<ReturnType<typeof startForms>>;
type Browser = Awaited<ReturnType<typeof launchOffline>>;

/** Starts the forms and a Chrome, runs `body`, and always closes both. */
export async function withForms(routes: Record<string, FormRoute>, o: { b2?: boolean; args?: string[] }, body: (f: Forms, g: Browser) => Promise<void>): Promise<void> {
  const f = await startForms(routes, o);
  try {
    const g = await launchOffline(o);
    try {
      await body(f, g);
    } finally {
      await g.close();
    }
  } finally {
    await f.close();
  }
}

export const NE = '<label for=fn>Full name</label><input id=fn name=fn><label for=em>Email</label><input id=em name=em type=email>';
export const ind = (n: number, m: number) => `<div>Step ${n} of ${m}</div>`;
export const OK_PAGE = '<p>Thank you! Your application has been received.</p>';

/** A read that knows the form (`formKnown`): only its fields are under test. */
export const cold = { formKnown: true, written: {}, nextId: 1 };
/** `html` served at /p in that Chrome, the page opened on it. */
export const on = (html: string, body: (page: Page) => Promise<void>) =>
  withForms({ '/p': { html } }, {}, async (f, { page }) => {
    await page.goto(f.url('/p'));
    await body(page);
  });
/** One POST form around `inner`, with a Submit button. */
export const form = (inner: string) => `<form method=post>${inner}<button type=submit>Submit</button></form>`;
