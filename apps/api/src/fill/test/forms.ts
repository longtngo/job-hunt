// Harness for the gate's chrome specs: the catalog's fixture server (127.0.0.1, plus 127.0.0.2 as a second site) and
// a gated headless Chrome built like the catalog's (offline but loopback, service workers blocked).
import { mkdtempSync, rmSync } from 'node:fs';
import type { IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { startFixtureServer, type Route } from '../../test/fixture-server';
import { Gate, type GateEvent } from '../../apply/gate';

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

const EVENTS = new WeakMap<Gate, GateEvent[]>();
/** Every decision the gate made since a gated Chrome was launched on it (the gate keeps none). */
export const eventsOf = (gate: Gate): GateEvent[] => EVENTS.get(gate) ?? [];

/** A gated Chrome on a fresh `jh-apply-` profile. UNGATED=1 skips install, to show the harness sees a leak. */
export async function launchGated(o: { b2?: boolean; gate?: Gate; rules?: string; args?: string[] } = {}): Promise<{ ctx: BrowserContext; page: Page; gate: Gate; close(): Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), 'jh-apply-'));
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
      args: [...(o.args ?? []), `--host-resolver-rules=${o.rules ? `${o.rules}, ` : ''}MAP * ~NOTFOUND, EXCLUDE 127.0.0.1${o.b2 ? ', EXCLUDE 127.0.0.2' : ''}`],
    });
    const gate = o.gate ?? new Gate();
    EVENTS.set(gate, []);
    const prev = gate.onEvent;
    gate.onEvent = (e) => (EVENTS.get(gate)!.push(e), prev?.(e));
    if (process.env['UNGATED'] !== '1') await gate.install(ctx);
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    return { ctx, page, gate, close };
  } catch (e) {
    await close();
    throw e;
  }
}

export type Forms = Awaited<ReturnType<typeof startForms>>;
export type Gated = Awaited<ReturnType<typeof launchGated>>;

/** Starts the forms and a gated Chrome, runs `body`, and always closes both. */
export async function withGated(
  routes: Record<string, FormRoute>,
  o: { b2?: boolean; gate?: Gate; rules?: string; args?: string[] },
  body: (f: Forms, g: Gated) => Promise<void>,
): Promise<void> {
  const f = await startForms(routes, o);
  try {
    const g = await launchGated(o);
    try {
      await body(f, g);
    } finally {
      await g.close();
    }
  } finally {
    await f.close();
  }
}

/**
 * Waits until the request is settled, or gives up after `ms`: the server saw it (a pass, or an ungated leak), or the gate
 * stopped it (fail or 204: it never reaches the server). A pass event is emitted BEFORE Fetch.continueRequest, so it
 * is not proof the server has the request: asserting on `f.sends()` after it raced the request's flight.
 */
export async function seen(f: { log: { method: string; url: string }[] }, gate: Gate, method: string, path: string, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!settled(eventsOf(gate), f.log, method, path) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
}

/** `seen`'s test, apart so a unit spec can pin it: the server has the request, or the gate stopped it. A pass alone is neither. */
export function settled(events: Pick<GateEvent, 'method' | 'path' | 'verdict'>[], log: { method: string; url: string }[], method: string, path: string): boolean {
  return events.some((e) => e.method === method && e.path === path && e.verdict !== 'pass') || log.some((l) => l.method === method && pathOf(l.url) === path);
}

export const NE = '<label for=fn>Full name</label><input id=fn name=fn><label for=em>Email</label><input id=em name=em type=email>';
export const ind = (n: number, m: number) => `<div>Step ${n} of ${m}</div>`;
export const OK_PAGE = '<p>Thank you! Your application has been received.</p>';

/** The agent's fill: first-fill flag before the first one, the value recorded, a 1 s fill, then blur (change fires). */
export async function agentFill(page: Page, gate: Gate, sel: string, v: string): Promise<void> {
  if (!gate.firstFill) gate.markFirstFill();
  gate.addFilled(v);
  const field = page.locator(sel);
  await field.fill(v, { timeout: 1000 });
  await field.blur();
}

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Polls `ok` every 25 ms; throws `<what> not reached` after `ms`. */
export async function until(ok: () => boolean, what: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`${what} not reached`);
    await wait(25);
  }
}
/** A read that knows the form (`formKnown`): only its fields are under test. */
export const cold = { formKnown: true, written: {}, nextId: 1 };
/** `html` served at /p in a gated Chrome, the page opened on it. */
export const on = (html: string, body: (page: Page) => Promise<void>) =>
  withGated({ '/p': { html } }, {}, async (f, { page }) => {
    await page.goto(f.url('/p'));
    await body(page);
  });
/** One POST form around `inner`, with a Submit button. */
export const form = (inner: string) => `<form method=post>${inner}<button type=submit>Submit</button></form>`;
