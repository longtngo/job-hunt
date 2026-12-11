import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { ViewCloseReason as CloseReason, ViewFrame, ViewInput } from '@jh/shared';
import type { BrowserContext, CDPSession, Frame, Page, Route } from 'playwright';
import { ProfileService } from '../profile/profile.service';
import { errCode } from '../reader/page-reader';
import { errName, isFeed, isLoggedInPage, LinkedinBrowser, LOGIN_POLL_MS, PHOTO } from '../reader/linkedin-browser';
import { LinkedinLane, within } from '../reader/linkedin-lane';
import { Changes, dispatchInput, startScreencast } from '../reader/live-view';

type End = { state: 'logged-in'; name?: string } | { state: 'closed'; reason: CloseReason };
type Release = (opts?: { stamp?: boolean }) => void;
type View = {
  id: string;
  /** Set when the view opens: its state is 'open' exactly when this is set. */
  open?: { page: Page; cdp: CDPSession };
  checkWarned?: boolean;
  /** onOpen ran: onEnd is owed. */
  opened?: boolean;
  onEndRan?: boolean;
  /** Queued on the lane behind another holder, until the grant. */
  waiting?: boolean;
  end?: End;
  ac: AbortController;
  startedAt: number;
  release?: Release;
  navigated: boolean;
  page?: Page;
  cdp?: CDPSession;
  /** Uninstalls the navigation guard (I9). */
  unguard?: () => Promise<void>;
  /** The one frame held (I12). */
  frame?: { jpeg: string; path: string };
  idle?: ReturnType<typeof setTimeout>;
  noPoll?: ReturnType<typeof setTimeout>;
  login?: ReturnType<typeof setInterval>;
  frames: number;
  polls: number;
  lastInputAt?: number;
};

const DISPOSE_BOUND_MS = 5_000; // closing the view page and its guard: well under 1 s on a healthy Chrome
const IDLE_MS = 10 * 60_000;
const NO_POLL_MS = 3 * 60_000;
const POLL_WAIT_MS = 15_000;
const copyFor = (label: string) => ({
  alreadyOpen: `The ${label} browser is already open in another window.`,
  notOpen: `The ${label} browser is not open.`,
  none: `No ${label} browser view.`,
});
export const VIEW_COPY = copyFor('LinkedIn');
const LABEL = { linkedin: 'LinkedIn', greenhouse: 'Greenhouse' };

type Login = { name?: string; liAt?: boolean };

/** One site's login view: where it starts, which hosts it may visit, who it queues behind, and how a login is recognised. */
export interface ViewSite {
  name: 'linkedin' | 'greenhouse';
  start: string;
  hosts: string[];
  /** `acquire` must reject when `signal` aborts (as LinkedinLane does), so a view closed while queued is never granted late. */
  guard: { busy: boolean; holderLabels?(): string[]; acquire(label: string, signal: AbortSignal): Promise<Release> };
  /** `close` kills a frozen Chrome past the dispose bound; a site that borrows a browser (the apply browser) gives none, so it is never closed by the view. */
  browser: { context(): Promise<BrowserContext>; close?(): Promise<void> };
  /** After the guard grant, before the browser is used. A throw ends the view as an error (and onEnd then runs). */
  onOpen?(): void;
  /**
   * Once per view that ran onOpen, however it ends (login, close, timeout, error); never for a view that ended while
   * queued or whose grant failed. Runs after the page and guard that existed at the end are freed and BEFORE the guard
   * grant is released, so nothing can start on the shared browser first; a page that arrives later is freed afterwards. A throw is logged, not raised.
   */
  onEnd?(): void;
  /** One validated input of this type reached the open view. A throw is logged as an input error and the input is dropped. */
  onInput?(type: ViewInput['type']): void;
  /** The view just logged in (called once, before it ends). */
  onLogin?(login: Login): void;
  checkLogin(page: Page, ctx: BrowserContext): Promise<Login & { ok: boolean }>;
}

/**
 * A live login view (I3, I5, I6, I12): the server's headless Chrome page streamed as JPEG frames that
 * clients pull, and the client's clicks and keys sent back over CDP. At most one view per site; it holds the site's guard
 * from the grant until it ends, and ends exactly once (login, DELETE, idle, no poll, shutdown, launch failure, error).
 */
export class LoginViewer {
  private view?: View;
  /** Bumped on every frame and every state change (see Changes). */
  private readonly changes = new Changes();
  private readonly log: Logger;
  private readonly copy: ReturnType<typeof copyFor>;
  /** Runs when the view logs in; IntegrationsService wires it to drop a finished task's error. */
  onLogin: () => void = () => undefined;

  constructor(private readonly site: ViewSite) {
    this.log = new Logger(`${site.name}-view`);
    this.copy = copyFor(LABEL[site.name]);
  }

  private get seq(): number {
    return this.changes.seq;
  }

  get state(): 'none' | 'starting' | 'open' {
    return !this.view || this.view.end ? 'none' : this.view.open ? 'open' : 'starting';
  }

  /** Reserves `starting` synchronously (a second start → 409) and opens the view in the background. */
  start(): void {
    if (this.state !== 'none') throw new ConflictException(this.copy.alreadyOpen);
    const v: View = { id: randomUUID(), ac: new AbortController(), startedAt: Date.now(), navigated: false, frames: 0, polls: 0 };
    this.view = v;
    this.restartNoPoll(v);
    this.bump();
    this.log.log({ event: 'view-start', viewId: v.id });
    void this.run(v);
  }

  /**
   * Each step re-checks `v.end` after its await: end() already cleaned what existed when it ran, and dispose() cleans
   * what arrived since (a lane grant, a page). Errors map to a fixed reason; their text is never logged (I13).
   */
  private async run(v: View): Promise<void> {
    let reason: CloseReason = 'error';
    try {
      v.waiting = this.site.guard.busy;
      if (v.waiting) this.log.log({ event: 'view-wait', viewId: v.id, holders: this.site.guard.holderLabels?.() });
      v.release = await this.site.guard.acquire('view', v.ac.signal);
      // The grant is a change pollers see (waiting → starting).
      if (v.waiting) {
        v.waiting = false;
        this.bump();
      }
      if (v.end) return await this.dispose(v);
      v.opened = true;
      this.site.onOpen?.();
      reason = 'launch-failed';
      const ctx = await this.site.browser.context();
      reason = 'error';
      if (v.end) return await this.dispose(v);
      // Assigned at once so end() closes it.
      v.page = await ctx.newPage();
      const page = v.page;
      // Ended while the page opened: the lane may have passed on, so nothing more is installed on the shared context.
      if (v.end) return await this.dispose(v);
      page.on('close', () => void this.end(v, 'error'));
      // Any frame's navigation re-checks; only the main frame's URL counts.
      page.on('framenavigated', () => void this.checkLogin(v, page, ctx));
      const cdp = (v.cdp = await ctx.newCDPSession(page));
      if (v.end) return await this.dispose(v);
      const onFrame = (jpeg: string) => {
        // A main frame off the site's hosts is being closed by the guard: none of its frames is ever served (I9). A page that
        // reports no URL (crashed) still shows its frame (I12).
        const url = page.url();
        if (v.end || (url !== '' && !shown(url, this.site.hosts))) return;
        v.frame = { jpeg, path: pathOf(page) };
        v.frames++;
        this.bump();
      };
      // The guard re-checks the view's signal after each of its own awaits, before its route goes on the context.
      v.unguard = await guardNavigation(page, ctx, this.site.hosts, v.ac.signal);
      await startScreencast(cdp, onFrame);
      // Last check before the site is contacted: a page still closing could otherwise start loading.
      if (v.end) return await this.dispose(v);
      v.navigated = true;
      await page.goto(this.site.start, { waitUntil: 'domcontentloaded' });
      if (v.end) return await this.dispose(v);
      v.open = { page, cdp };
      this.restartIdle(v);
      v.login = setInterval(() => void this.checkLogin(v, page, ctx), LOGIN_POLL_MS);
      this.bump();
    } catch (e) {
      // Ended already (an aborted lane wait, a goto on the page DELETE closed): nothing to report, but what arrived
      // after end() (a guard) is freed.
      if (v.end) return await this.dispose(v);
      this.log.warn({ event: 'view-error', viewId: v.id, reason, error: errName(e), code: errCode(e) });
      await this.end(v, reason);
    }
  }

  private bump(): void {
    this.changes.bump();
  }

  private restartNoPoll(v: View): void {
    clearTimeout(v.noPoll);
    v.noPoll = setTimeout(() => void this.end(v, 'no-poll'), NO_POLL_MS);
  }

  private restartIdle(v: View): void {
    clearTimeout(v.idle);
    v.idle = setTimeout(() => void this.end(v, 'idle'), IDLE_MS);
  }

  private answer(v: View): ViewFrame {
    return v.end ? { seq: this.seq, viewId: v.id, ...v.end } : { seq: this.seq, viewId: v.id, state: v.open ? 'open' : 'starting', ...(v.waiting && { waiting: true }), ...v.frame };
  }

  /**
   * The newest frame and state if anything changed after `after`, else waits up to 15 s for a change, else null (204).
   * Pollers share the one held frame, so a stalled poller never slows another (I12). After the view ends, answers its
   * terminal state at once until another view starts.
   */
  async frame(after: number): Promise<ViewFrame | null> {
    const v = this.view;
    if (!v) throw new NotFoundException(this.copy.none);
    if (v.end) return this.answer(v);
    v.polls++;
    this.restartNoPoll(v);
    const changed = await this.changes.wait(after, POLL_WAIT_MS);
    return changed ? this.answer(v) : null;
  }

  /** One validated input, to the view page only (I5); 409 unless open. A failed send (page closing) is dropped. */
  async input(e: ViewInput): Promise<void> {
    const v = this.view;
    if (!v || v.end || !v.open) throw new ConflictException(this.copy.notOpen);
    this.restartIdle(v);
    v.lastInputAt = Date.now();
    const { cdp, page } = v.open;
    try {
      this.site.onInput?.(e.type);
      await dispatchInput(cdp, page, e, () => true);
    } catch (err) {
      this.log.warn({ event: 'view-error', viewId: v.id, reason: 'input', error: errName(err), code: errCode(err) });
    }
  }

  /** The logged-in predicate (I6) on the view page: every 2 s and on each navigation. Concurrent calls are safe: the
   * first to pass ends the view synchronously, and the rest see `v.end`. */
  private async checkLogin(v: View, page: Page, ctx: BrowserContext): Promise<void> {
    try {
      const r = await this.site.checkLogin(page, ctx);
      const { name } = r;
      if (v.end || !r.ok) return;
      this.site.onLogin?.(r);
      this.onLogin();
      await this.end(v, 'login', name);
    } catch (e) {
      // Mid-navigation or closing: the next tick retries. Logged once per view (it repeats every 2 s while navigating).
      if (!v.checkWarned) this.log.warn({ event: 'view-error', viewId: v.id, reason: 'login-check', error: errName(e), code: errCode(e) });
      v.checkWarned = true;
    }
  }

  /** Ends the current view (idempotent). */
  async close(reason: CloseReason): Promise<void> {
    if (this.view) await this.end(this.view, reason);
  }

  private async end(v: View, reason: CloseReason, name?: string): Promise<void> {
    if (v.end) return;
    v.end = reason === 'login' ? { state: 'logged-in', ...(name && { name }) } : { state: 'closed', reason };
    v.ac.abort(new Error(`view closed: ${reason}`));
    this.bump();
    const now = Date.now();
    this.log.log({ event: 'view-end', viewId: v.id, reason, durationMs: now - v.startedAt, frames: v.frames, polls: v.polls, sinceInputMs: v.lastInputAt === undefined ? null : now - v.lastInputAt });
    await this.dispose(v);
  }

  /** Once per opened view, from dispose and before the guard is released: what onEnd undoes is gone before the next holder starts. */
  private runOnEnd(v: View): void {
    if (!v.opened || v.onEndRan) return;
    v.onEndRan = true;
    try {
      this.site.onEnd?.();
    } catch (e) {
      this.log.warn({ event: 'view-error', viewId: v.id, reason: 'on-end', error: errName(e), code: errCode(e) });
    }
  }

  /**
   * Frees what the ended view holds: timers, the screencast, the page, the navigation guard (after the page, so the page
   * never runs unguarded; before the lane, so the next holder's pages load), then the lane (once, stamped if it
   * navigated). Runs again from run() for anything that arrived after end().
   */
  private async dispose(v: View): Promise<void> {
    clearTimeout(v.idle);
    clearTimeout(v.noPoll);
    clearInterval(v.login);
    v.cdp?.send('Page.stopScreencast').catch(() => undefined);
    const unguard = v.unguard;
    v.unguard = undefined;
    const page = v.page;
    // A frozen Chrome never answers: past the bound the browser is closed (killed if need be), which also drops a guard
    // it could not uninstall, so the lane is never released with a route left on the context.
    const freed = await within(
      (async () => {
        await page?.close().catch(() => undefined);
        await unguard?.();
      })(),
      DISPOSE_BOUND_MS,
    );
    if (!freed) {
      this.log.warn({ event: 'view-error', viewId: v.id, reason: 'dispose-timed-out' });
      await this.site.browser.close?.();
    }
    this.runOnEnd(v);
    const release = v.release;
    v.release = undefined;
    release?.({ stamp: v.navigated });
  }
}

/** The LinkedIn instance: its lane, hosts, start page and signed-in check. */
@Injectable()
export class LinkedinViewer extends LoginViewer {
  constructor(lane: LinkedinLane, browser: LinkedinBrowser, profile: ProfileService) {
    // When each view page arrived on the feed (the photo fallback clock, P15); a page is one view.
    const feedSince = new WeakMap<Page, number>();
    super({
      name: 'linkedin',
      start: 'https://www.linkedin.com/login',
      hosts: LINKEDIN_HOSTS,
      guard: lane,
      browser,
      async checkLogin(page) {
        const photo = await page.$(PHOTO);
        const alt = await photo?.getAttribute('alt');
        const hasLiAt = await browser.hasSession();
        const u = new URL(page.url());
        const now = Date.now();
        const onFeed = isFeed(u.hostname, u.pathname);
        if (onFeed) feedSince.set(page, feedSince.get(page) ?? now);
        else feedSince.delete(page);
        const since = feedSince.get(page);
        const ok = isLoggedInPage({ host: u.hostname, path: u.pathname, hasLiAt, hasPhoto: photo !== null, onFeedMs: since === undefined ? 0 : now - since });
        // Best effort (nice to have): LinkedIn's own alt text, saved with the login in one UPDATE.
        return { ok, name: cleanName(alt) ?? undefined, liAt: hasLiAt };
      },
      onLogin: ({ name, liAt }) => profile.setLinkedinLogin('ok', 'view', { liAt }, name ?? null),
    });
  }
}

/** An http(s) page on `allowed`; a URL that cannot be read is not (fails closed). */
function allowedPage(url: string, allowed: string[]): boolean {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && allowedHost(u.hostname, allowed);
  } catch {
    return false;
  }
}

/** A main frame the view may show: an allowed page, or Chrome's own error page (a blocked hop). */
const shown = (url: string, allowed: string[]) => allowedPage(url, allowed) || url.startsWith('chrome-error:');

/** The page path for the address bar: no query or fragment (I13). */
function pathOf(page: Page): string {
  try {
    return new URL(page.url()).pathname;
  } catch {
    return '';
  }
}

/** Strips bidi controls and U+200B/2060/FEFF (keeps ZWJ/ZWNJ: emoji sequences, Persian), collapses whitespace, caps at 200 characters; empty -> null. */
export const cleanName = (alt: string | null | undefined): string | null =>
  [...(alt?.replace(/[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C\u200B\u2060\uFEFF]/g, '').replace(/\s+/g, ' ').trim() ?? '')].slice(0, 200).join('') || null;

/** LinkedIn's own hosts and their subdomains: where the view may go (I9). */
export const LINKEDIN_HOSTS = ['linkedin.com', 'licdn.com'];
export const allowedHost = (host: string, allowed: string[]) => allowed.some((d) => host === d || host.endsWith(`.${d}`));

/**
 * Keeps `page` and the context on `allowed` hosts (I9) until the returned uninstall runs: CDP Fetch fails every
 * main-frame document hop of `page` off `allowed` (redirect hops included; subframes may load anything), a context route
 * aborts every document request of any other page (a popup's first request never leaves), and other pages are closed.
 * A main frame that commits anything but an allowed http(s) page (a `blob:` or `data:` document a subframe sent it to,
 * which no request shows), Chrome's own error page, or about:blank before the first allowed page closes `page`.
 * An abort of `signal` before the route goes on fails the install and leaves nothing behind.
 */
export async function guardNavigation(page: Page, context: BrowserContext, allowed: string[], signal?: AbortSignal): Promise<() => Promise<void>> {
  const cdp = await context.newCDPSession(page);
  // Subframes, known positively from their attach event. Page.getFrameTree is no use here: it hangs while the first
  // navigation of a new page is paused. ponytail: ids are never removed (unique per frame; a view makes few).
  const subframes = new Set<string>();
  cdp.on('Page.frameAttached', (e) => void (e.parentFrameId && subframes.add(e.frameId)));
  cdp.on('Fetch.requestPaused', (e) => {
    let ok = false;
    try {
      // The main frame, or a frame we never saw attach, must be on `allowed`.
      ok = subframes.has(e.frameId) || allowedHost(new URL(e.request.url).hostname, allowed);
    } catch {
      // Fails closed: a request we cannot classify does not load.
    }
    void (ok ? cdp.send('Fetch.continueRequest', { requestId: e.requestId }) : cdp.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'BlockedByClient' })).catch(() => undefined);
  });
  const route = (r: Route) => {
    if (r.request().resourceType() !== 'document') return r.fallback();
    let own = false;
    try {
      own = r.request().frame().page() === page;
    } catch {
      // No page yet (a popup's first request): not the view page.
    }
    return own ? r.fallback() : r.abort('blockedbyclient');
  };
  const onPage = (p: Page) => void (p !== page && p.close().catch(() => undefined));
  let arrived = false;
  const onCommit = (f: Frame) => {
    if (f !== page.mainFrame()) return;
    const url = f.url();
    arrived ||= allowedPage(url, allowed);
    if (!(shown(url, allowed) || (url === 'about:blank' && !arrived))) void page.close().catch(() => undefined);
  };
  const uninstall = async () => {
    context.off('page', onPage);
    page.off('framenavigated', onCommit);
    await Promise.all([context.unroute('**/*', route), cdp.detach()].map((x) => x.catch(() => undefined)));
  };
  try {
    page.on('framenavigated', onCommit);
    signal?.throwIfAborted();
    await cdp.send('Page.enable');
    signal?.throwIfAborted();
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }] });
    signal?.throwIfAborted();
    // route() registers its handler before it can throw (the page closed while it was in flight): a throw from here on
    // would otherwise leave a route on the shared context that blocks every later page.
    await context.route('**/*', route);
    context.on('page', onPage);
  } catch (e) {
    await uninstall();
    throw e;
  }
  return uninstall;
}

