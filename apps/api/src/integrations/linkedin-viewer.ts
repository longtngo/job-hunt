import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { ViewCloseReason as CloseReason, ViewFrame, ViewInput, ViewKey } from '@jh/shared';
import type { BrowserContext, CDPSession, Frame, Page, Route } from 'playwright';
import { ProfileService } from '../profile/profile.service';
import { errName, isFeed, isLoggedInPage, LinkedinBrowser, LOGIN_POLL_MS, PHOTO } from '../reader/linkedin-browser';
import { LinkedinLane, within } from '../reader/linkedin-lane';

type End = { state: 'logged-in'; name?: string } | { state: 'closed'; reason: CloseReason };
type Release = (opts?: { stamp?: boolean }) => void;
type View = {
  id: string;
  /** Set when the view opens: its state is 'open' exactly when this is set. */
  open?: { page: Page; cdp: CDPSession };
  checkWarned?: boolean;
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
  feedSince?: number;
  frames: number;
  polls: number;
  lastInputAt?: number;
};

const START = 'https://www.linkedin.com/login';
const DISPOSE_BOUND_MS = 5_000; // closing the view page and its guard: well under 1 s on a healthy Chrome
const IDLE_MS = 10 * 60_000;
const NO_POLL_MS = 3 * 60_000;
const POLL_WAIT_MS = 15_000;
const KEY_CODES: Record<ViewKey, number> = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46, Home: 36, End: 35 };
export const VIEW_COPY = {
  alreadyOpen: 'The LinkedIn browser is already open in another window.',
  notOpen: 'The LinkedIn browser is not open.',
  none: 'No LinkedIn browser view.',
};

/**
 * The live LinkedIn login view (I3, I5, I6, I12): the server's headless Chrome page streamed as JPEG frames that
 * clients pull, and the client's clicks and keys sent back over CDP. At most one view; it holds the LinkedIn lane from
 * the grant until it ends, and ends exactly once (login, DELETE, idle, no poll, shutdown, launch failure, error).
 */
@Injectable()
export class LinkedinViewer {
  private view?: View;
  /** Bumped on every frame and every state change: a poll after N answers at once when seq !== N (also N ahead of
   * seq: the client's N came from before an API restart). Never reset within a process, so a client's
   * `after` from an earlier view never hides a newer one. */
  private seq = 0;
  private waiters = new Set<() => void>();
  private readonly log = new Logger('linkedin-view');
  /** Runs when the view logs in; IntegrationsService wires it to drop a finished task's error. */
  onLogin: () => void = () => undefined;

  constructor(
    private readonly lane: LinkedinLane,
    private readonly browser: LinkedinBrowser,
    private readonly profile: ProfileService,
  ) {}

  get state(): 'none' | 'starting' | 'open' {
    return !this.view || this.view.end ? 'none' : this.view.open ? 'open' : 'starting';
  }

  /** Reserves `starting` synchronously (a second start → 409) and opens the view in the background. */
  start(): void {
    if (this.state !== 'none') throw new ConflictException(VIEW_COPY.alreadyOpen);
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
      v.waiting = this.lane.busy;
      if (v.waiting) this.log.log({ event: 'view-wait', viewId: v.id, holders: this.lane.holderLabels() });
      v.release = await this.lane.acquire('view', v.ac.signal);
      // The grant is a change pollers see (waiting → starting).
      if (v.waiting) {
        v.waiting = false;
        this.bump();
      }
      if (v.end) return await this.dispose(v);
      reason = 'launch-failed';
      const ctx = await this.browser.context();
      reason = 'error';
      if (v.end) return await this.dispose(v);
      // Assigned at once so end() closes it.
      v.page = await ctx.newPage();
      const page = v.page;
      // Ended while the page opened: the lane may have passed on, so nothing more is installed on the shared context.
      if (v.end) return await this.dispose(v);
      page.on('close', () => void this.end(v, 'error'));
      // Any frame's navigation re-checks; only the main frame's URL counts.
      page.on('framenavigated', () => void this.checkLogin(v, page));
      const cdp = (v.cdp = await ctx.newCDPSession(page));
      if (v.end) return await this.dispose(v);
      cdp.on('Page.screencastFrame', (f) => {
        cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
        // A main frame off LinkedIn is being closed by the guard: none of its frames is ever served (I9). A page that
        // reports no URL (crashed) still shows its frame (I12).
        const url = page.url();
        if (v.end || (url !== '' && !shown(url, LINKEDIN_HOSTS))) return;
        v.frame = { jpeg: f.data, path: pathOf(page) };
        v.frames++;
        this.bump();
      });
      // The guard re-checks the view's signal after each of its own awaits, before its route goes on the context.
      v.unguard = await guardNavigation(page, ctx, LINKEDIN_HOSTS, v.ac.signal);
      // Every frame, acked on receipt: Chrome sends a frame only when the page paints, so a throttle (everyNthFrame) can drop
      // the last change before the page goes still, and a still page might never show (sanitize round 2, real Chrome).
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: 1366, maxHeight: 900 });
      // Last check before LinkedIn is contacted: a page still closing could otherwise start loading.
      if (v.end) return await this.dispose(v);
      v.navigated = true;
      await page.goto(START, { waitUntil: 'domcontentloaded' });
      if (v.end) return await this.dispose(v);
      v.open = { page, cdp };
      this.restartIdle(v);
      v.login = setInterval(() => void this.checkLogin(v, page), LOGIN_POLL_MS);
      this.bump();
    } catch (e) {
      // Ended already (an aborted lane wait, a goto on the page DELETE closed): nothing to report, but what arrived
      // after end() (a guard) is freed.
      if (v.end) return await this.dispose(v);
      this.log.warn({ event: 'view-error', viewId: v.id, reason, error: errName(e) });
      await this.end(v, reason);
    }
  }

  private bump(): void {
    this.seq++;
    for (const wake of this.waiters) wake();
    this.waiters.clear();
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
    if (!v) throw new NotFoundException(VIEW_COPY.none);
    if (v.end) return this.answer(v);
    v.polls++;
    this.restartNoPoll(v);
    if (this.seq !== after) return this.answer(v);
    const changed = await new Promise<boolean>((resolve) => {
      const wake = () => {
        clearTimeout(t);
        resolve(true);
      };
      const t = setTimeout(() => {
        this.waiters.delete(wake);
        resolve(false);
      }, POLL_WAIT_MS);
      this.waiters.add(wake);
    });
    return changed ? this.answer(v) : null;
  }

  /** One validated input, to the view page only (I5); 409 unless open. A failed send (page closing) is dropped. */
  async input(e: ViewInput): Promise<void> {
    const v = this.view;
    if (!v || v.end || !v.open) throw new ConflictException(VIEW_COPY.notOpen);
    this.restartIdle(v);
    v.lastInputAt = Date.now();
    const { cdp, page } = v.open;
    try {
      if (e.type === 'click') {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await cdp.send('Input.dispatchMouseEvent', { type: type as 'mousePressed', x: e.x, y: e.y, button: 'left', clickCount: e.clickCount, modifiers: 0 });
        }
      } else if (e.type === 'wheel') {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: e.x, y: e.y, deltaX: e.dx, deltaY: e.dy, modifiers: 0 });
      } else if (e.type === 'key') {
        const key = { key: e.key, code: e.key, windowsVirtualKeyCode: KEY_CODES[e.key], modifiers: 0 };
        // Enter submits a form only with text '\r' (P2).
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key, ...(e.key === 'Enter' && { text: '\r' }) });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
      } else if (e.type === 'text') {
        await cdp.send('Input.insertText', { text: e.text });
      } else if (e.type === 'back') {
        // Only back to a web page: the first LinkedIn page's previous entry is the tab's initial about:blank, which the
        // guard would take for a page sent off LinkedIn and close. A foreign http entry is blocked by the guard as usual.
        const { currentIndex, entries } = await cdp.send('Page.getNavigationHistory');
        if (/^https?:/.test(entries[currentIndex - 1]?.url ?? '')) await page.goBack({ waitUntil: 'commit' });
      } else if (e.type === 'reload') {
        await page.reload({ waitUntil: 'commit' });
      }
    } catch (err) {
      this.log.warn({ event: 'view-error', viewId: v.id, reason: 'input', error: errName(err) });
    }
  }

  /** The logged-in predicate (I6) on the view page: every 2 s and on each navigation. Concurrent calls are safe: the
   * first to pass ends the view synchronously, and the rest see `v.end`. */
  private async checkLogin(v: View, page: Page): Promise<void> {
    try {
      const photo = await page.$(PHOTO);
      const alt = await photo?.getAttribute('alt');
      const hasLiAt = await this.browser.hasSession();
      const u = new URL(page.url());
      const now = Date.now();
      // The photo fallback clock runs from arrival on the feed (P15).
      v.feedSince = isFeed(u.hostname, u.pathname) ? (v.feedSince ?? now) : undefined;
      const onFeedMs = v.feedSince === undefined ? 0 : now - v.feedSince;
      if (v.end || !isLoggedInPage({ host: u.hostname, path: u.pathname, hasLiAt, hasPhoto: photo !== null, onFeedMs })) return;
      // Best effort (nice to have): LinkedIn's own alt text, saved with the login in one UPDATE.
      const name = cleanName(alt);
      this.profile.setLinkedinLogin('ok', 'view', { liAt: hasLiAt }, name);
      this.onLogin();
      await this.end(v, 'login', name ?? undefined);
    } catch (e) {
      // Mid-navigation or closing: the next tick retries. Logged once per view (it repeats every 2 s while navigating).
      if (!v.checkWarned) this.log.warn({ event: 'view-error', viewId: v.id, reason: 'login-check', error: errName(e) });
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
      await this.browser.close();
    }
    const release = v.release;
    v.release = undefined;
    release?.({ stamp: v.navigated });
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

