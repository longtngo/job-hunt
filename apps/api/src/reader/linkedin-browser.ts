import { Logger } from '@nestjs/common';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { launchOptions } from './browser-launch';
import { sleep, within, type LinkedinLane } from './linkedin-lane';
import type { LaneCard } from '../search/adapters/types';
import { collectCards, collectLinks, errName, extract, lazy, navFailure, PlainReadError, ReaderError } from './page-reader';

export type PersistentLauncher = (dir: string, opts: Parameters<typeof chromium.launchPersistentContext>[1]) => Promise<BrowserContext>;
export type CheckResult = { kind: 'ok' | 'wall' } | { kind: 'error'; reason: 'chrome_locked' | 'chrome_start' | 'network' | 'unknown' };
export type ReadOutcome = { kind: 'ok' | 'wall'; wall?: 'authwall' | 'login' | 'checkpoint' | 'password'; session: boolean };
export type LinkedinBrowserOptions = {
  home: string;
  /** Pacing for LinkedIn pages; read() and check() throw 'no lane' without one (the apply browser reads no LinkedIn). */
  lane?: LinkedinLane;
  /** Profile directory under home. Default 'chrome-profile'. */
  profileDir?: string;
  /** Logger name. Default 'linkedin-browser'. */
  name?: string;
  /** Fake-reader mode: Chrome resolves no host name, so no page reaches the network. */
  offline?: boolean;
  /** With offline: 127.0.0.1 still resolves (a local fixture server). */
  allowLoopback?: boolean;
  serviceWorkers?: 'block';
  /** Runs before each launch, on the profile directory. */
  prepare?: (dir: string) => void;
  /** Runs after each launch, before context() resolves; a throw closes the context and fails the launch. */
  onContext?: (ctx: BrowserContext) => Promise<void>;
  launch?: PersistentLauncher;
  /** Before every launch and after a failed one, kills the verified Chrome still holding the profile (the apply browser: a frozen launch leaves one no pid was recorded for). */
  reapOrphan?: boolean;
  now?: () => number;
  /** The browser's own UA (tests); default: read from a throwaway headless Chrome. */
  userAgent?: () => Promise<string>;
};

const LAUNCH_BOUND_MS = 60_000;
const CLOSE_BOUND_MS = 10_000; // a healthy close takes well under 1 s
const UA_BOUND_MS = 10_000; // a throwaway headless Chrome start and one evaluate: about 1 s
const KILL_WAIT_MS = 1_000; // a SIGKILLed process group is gone within milliseconds
const COOKIE_BOUND_MS = 5_000; // a session read: a local cookie-store read, normally milliseconds
const READ_BOUND_MS = 120_000; // launch + navigation + settle, not the pacing wait
// The whole read's deadline: past READ_BOUND_MS (where goto and the settle cap end) room for every bounded step after
// the settle (the session read, 5 s; the page close in finally, 10 s) plus 5 s for the unbounded in-page queries (the
// wall check, the text and, when asked, the anchor-link query: milliseconds), so a slow page still ends by the settle rule.
const READ_DEADLINE_MS = READ_BOUND_MS + COOKIE_BOUND_MS + CLOSE_BOUND_MS + 5_000;
// Past the launch (bounded on its own): a page, the /feed load and the 5 s login window. Measured: about 6 s in all.
const CHECK_BOUND_MS = 30_000;
const POLL_MS = 500;
const QUIET_MS = 3_000;
const JOB_QUIET_MS = 1_000;
const SETTLE_CAP_MS = 15_000;
const MIN_DESC_CHARS = 400;
export const LOGIN_POLL_MS = 2_000;
const PHOTO_FALLBACK_MS = 5_000;
const FEED = 'https://www.linkedin.com/feed/';
export const PHOTO = 'img.global-nav__me-photo';
const JOB_PATH = /^\/jobs\/view\//;
const LINKEDIN_AUTH = /\/(authwall|login|checkpoint)(\/|$)/;
const LOCKED = /ProcessSingleton|profile is already in use/;
/** Playwright's own words for a Chrome that is not there. */
const NOT_INSTALLED = /executable doesn't exist|distribution '[^']*' is not (found|supported)/i;

/** Chrome could not start (other than a locked profile): never a network error. Its message stays Playwright's. */
export class ChromeStartError extends Error {
  override name = 'ChromeStartError';
}

/**
 * Our own errors keep their message (a host or status at most); anything else, such as a Playwright error that carries
 * the URL with its query or a launch error with Chrome's log, keeps only its name: the run row stores the message (I13).
 */
const storable = (e: unknown) =>
  e instanceof ReaderError || e instanceof PlainReadError ? e
    : e instanceof ChromeStartError ? new PlainReadError("Couldn't start Chrome to read that link.")
    : navFailure(e) ?? new Error(`LinkedIn page could not be read (${errName(e)}).`);

/** A read or check that outlived its one deadline: the body is abandoned, its page closed, the lane released. */
class DeadlineError extends PlainReadError {
  constructor(ms: number) {
    super(`LinkedIn did not answer within ${ms / 1000} s`);
  }
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** An error's name only, never its text (which may carry a URL with its query, I13). */
export { errName };

/**
 * Runs in the page: body text length, and the text length of the section/article around the smallest element whose
 * text is exactly "About the job" (0 if none). The marker may span inline elements (`About <span>the job</span>`), so
 * each text node that is a piece of it climbs to the first ancestor whose whole text is the marker.
 */
function measure() {
  const marker = 'About the job';
  // Compare text with whitespace runs (line breaks, indentation) collapsed, as the page shows it.
  const norm = (t: string | null | undefined) => (t ?? '').replace(/\s+/g, ' ').trim();
  // An element's collapsed text, or null once it has outgrown the marker (stop climbing). Collapsing a prefix never
  // gives more chars than collapsing the whole, so checking a prefix spares the regex over a big ancestor's text (3x
  // faster on a page full of "the"). ponytail: an element over 4096 chars of leading whitespace is collapsed whole.
  const short = (e: Element) => {
    const raw = e.textContent ?? '';
    return norm(raw.slice(0, 4096)).length > marker.length ? null : norm(raw);
  };
  const walk = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT);
  let descChars = 0;
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const piece = norm(n.textContent);
    if (!piece || !marker.includes(piece)) continue;
    let el = n.parentElement;
    // Stop once an ancestor's text outgrows the marker: without it every "the" on the page climbs to <body>.
    let t = el && short(el);
    while (el && t !== null && t !== marker) {
      el = el.parentElement;
      t = el && short(el);
    }
    if (!el || t !== marker) continue;
    const box = el.closest('section, article') as HTMLElement | null;
    descChars = Math.max(descChars, box?.innerText.trim().length ?? 0);
  }
  return { length: document.body?.innerText.length ?? 0, descChars };
}
const CLOSED = /Target page, context or browser has been closed|Target closed|Browser has been closed/;
/** A query that a navigation (a JS redirect after load) cut short: the page is fine, ask again. */
const NAVIGATED = /Execution context was destroyed/;

/**
 * Waits for a LinkedIn page's text to stop growing (I8). Polls every 500 ms comparing body text LENGTH (so text that
 * changes at equal length counts as quiet). A job page (/jobs/view/) is done when its description section has 400+
 * chars and the length has held 1 s; other pages when the length has held 3 s. At the cap (15 s after the call, never
 * past `deadline`) it returns, except a job page without its description, which fails too_little_text.
 */
export async function settle(
  page: Pick<Page, 'url' | 'evaluate'> & Partial<Pick<Page, 'isClosed'>>,
  deadline: number,
  now = () => Date.now(),
  sleep = delay,
  signal?: AbortSignal,
): Promise<void> {
  const cap = Math.min(now() + SETTLE_CAP_MS, deadline);
  let last = -1;
  let since = 0;
  for (;;) {
    // An abort or a closed page/context ends the wait at once instead of holding the lane to the cap.
    signal?.throwIfAborted();
    if (page.isClosed?.()) throw new PlainReadError('The LinkedIn page closed while it loaded');
    const job = JOB_PATH.test(new URL(page.url()).pathname);
    // A page mid-navigation throws "execution context destroyed": count it as a change, never as quiet.
    const { length, descChars } = await page.evaluate(measure).catch((e: unknown) => {
      if (CLOSED.test(messageOf(e))) throw e;
      return { length: -1, descChars: 0 };
    });
    const t = now();
    if (length !== last || length < 0) [last, since] = [length, t];
    const described = descChars >= MIN_DESC_CHARS;
    if (job ? described && t - since >= JOB_QUIET_MS : t - since >= QUIET_MS) return;
    if (t >= cap) {
      if (job && !described) throw new ReaderError('too_little_text', { chars: descChars });
      return;
    }
    await sleep(Math.min(POLL_MS, cap - t));
  }
}

/** Whether a page is LinkedIn's feed. */
export const isFeed = (host: string, path: string) => host === 'www.linkedin.com' && /^\/feed(\/|$)/.test(path);

/** The logged-in predicate (I6), shared by Check now and the live view. */
export function isLoggedInPage(p: { host: string; path: string; hasLiAt: boolean; hasPhoto: boolean; onFeedMs: number }): boolean {
  return isFeed(p.host, p.path) && p.hasLiAt && (p.hasPhoto || p.onFeedMs >= PHOTO_FALLBACK_MS);
}

/** Which login wall a page shows, if any: an auth path, else a password field. */
async function wallOf(page: Pick<Page, 'url' | '$'>): Promise<ReadOutcome['wall']> {
  const m = LINKEDIN_AUTH.exec(new URL(page.url()).pathname);
  if (m) return m[1] as ReadOutcome['wall'];
  return (await page.$('input[type=password]')) ? 'password' : undefined;
}

/** In offline (fake-reader) mode every Chrome this file starts resolves no host name. */
const OFFLINE_ARG = '--host-resolver-rules=MAP * ~NOTFOUND';
const LOOPBACK_ARG = `${OFFLINE_ARG}, EXCLUDE 127.0.0.1`;

/** The UA of a throwaway headless Chrome. Its browser is closed once the lookup settles or gives up at 10 s. */
async function chromeUserAgent(args: string[]): Promise<string> {
  const launching = chromium.launch({ ...launchOptions(), headless: true, args });
  const read = launching.then(async (b) => (await b.newPage()).evaluate(() => navigator.userAgent));
  await within(read, UA_BOUND_MS);
  void launching.then((b) => b.close()).catch(() => undefined);
  return read;
}

/**
 * Rejects with the signal's reason as soon as it aborts, else settles as `p` does. `p` keeps running: its own steps
 * (markStart, a closed page) end it, and the race's subscription handles its late failure.
 */
export function untilAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort = () => undefined as void;
  const aborted = signal.aborted
    ? Promise.reject(signal.reason)
    : new Promise<never>((_, reject) => signal.addEventListener('abort', (onAbort = () => reject(signal.reason)), { once: true }));
  return Promise.race([p, aborted]).finally(() => signal.removeEventListener('abort', onAbort));
}

/**
 * Runs `body` with a signal that aborts on `signal` or at `ms`, and rejects at once on either (a DeadlineError at `ms`),
 * so a Chrome that never answers (a frozen page, a hung renderer) holds nothing past `ms`. The abandoned body ends by
 * its own steps: each re-checks the signal, and an abort closes its page.
 */
function bounded<T>(ms: number, signal: AbortSignal, body: (s: AbortSignal) => Promise<T>): Promise<T> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new DeadlineError(ms)), ms);
  const s = AbortSignal.any([signal, deadline.signal]);
  return untilAborted(body(s), s).finally(() => clearTimeout(timer));
}

/**
 * The pid of the Chrome that holds `dir`, from Chrome's own SingletonLock (a link to "<host>-<pid>"), or undefined
 * unless it is positively that Chrome: this host, and a browser process (per /proc) whose arguments name exactly this
 * profile. No /proc: undefined.
 */
export function chromePidOf(dir: string): number | undefined {
  let target: string;
  try {
    target = readlinkSync(join(dir, 'SingletonLock'));
  } catch {
    return undefined;
  }
  const m = /^(.*)-(\d+)$/.exec(target);
  if (!m || m[1] !== hostname()) return undefined;
  const pid = Number(m[2]);
  // Without /proc (macOS) a stale lock's pid cannot be told from a reused one: never name it.
  if (!existsSync('/proc')) return undefined;
  try {
    const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
    return args.includes(`--user-data-dir=${resolve(dir)}`) && !args.some((a) => a.startsWith('--type=')) ? pid : undefined;
  } catch {
    return undefined;
  }
}

/** The process group of `pid` (field 5 of /proc/<pid>/stat), or undefined. */
function groupOf(pid: number): number | undefined {
  try {
    return Number(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[2]);
  } catch {
    return undefined;
  }
}

/** Whether `pid` still runs (not gone, not a zombie). */
function running(pid: number): boolean {
  try {
    return !readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].startsWith('Z');
  } catch {
    return false;
  }
}

/** Whether any process of group `pgid` still runs (not gone, not a zombie): a SIGKILLed helper stays here until it is scheduled to exit. */
function groupRunning(pgid: number): boolean {
  try {
    return readdirSync('/proc').some((d) => {
      if (!/^\d+$/.test(d)) return false;
      try {
        const f = readFileSync(`/proc/${d}/stat`, 'utf8').split(') ')[1].split(' ');
        return f[0] !== 'Z' && Number(f[2]) === pgid;
      } catch {
        return false; // exited between the listing and the read
      }
    });
  } catch {
    return false;
  }
}

/** The li_at check on one context, bounded at 5 s ('timed-out'); rejects if the read fails or `signal` aborts. */
function sessionOf(c: BrowserContext, signal?: AbortSignal): Promise<boolean | 'timed-out'> {
  signal?.throwIfAborted();
  const read = c.cookies('https://www.linkedin.com').then((cs) => cs.some((k) => k.name === 'li_at'));
  // Bounded first, so the abort subscription below always ends within 5 s.
  const timed = within(read, COOKIE_BOUND_MS).then<boolean | 'timed-out'>((done) => (done ? read : 'timed-out'));
  return signal ? untilAborted(timed, signal) : timed;
}

/**
 * The one headless persistent Chrome on <home>/chrome-profile (I1) that every LinkedIn page goes through: job and
 * interviewer reads, Check now, the profile read and the live view.
 */
export class LinkedinBrowser {
  /** Set once at init (integrations); called synchronously inside the read's lane slot. */
  onReadOutcome?: (o: ReadOutcome) => void;
  private readonly ctx;
  private readonly now: () => number;
  private ua?: Promise<string>;
  /** Each launched context's browser pid (from its lock, right after launch): the only process close() kills. */
  private readonly pids = new WeakMap<BrowserContext, number>();
  /** A launch is in flight (for the close log). */
  private launching = false;
  /** The close in progress: a second close() waits for it instead of returning while a Chrome may still be starting. */
  private closing?: Promise<void>;
  private cookieWarned = false;
  private readonly log: Logger;

  constructor(private readonly opts: LinkedinBrowserOptions) {
    this.log = new Logger(opts.name ?? 'linkedin-browser');
    this.now = opts.now ?? (() => Date.now());
    this.ctx = lazy(
      () => this.launch(),
      (c, reset) => c.on('close', reset),
    );
  }

  private get dir() {
    return join(this.opts.home, this.opts.profileDir ?? 'chrome-profile');
  }

  private async launch(): Promise<BrowserContext> {
    const launcher = this.opts.launch ?? ((dir, o) => chromium.launchPersistentContext(dir, o));
    this.launching = true;
    await this.reap();
    const deadline = this.now() + LAUNCH_BOUND_MS;
    let late = false;
    const launching = (async () => {
      // One extra Chrome start per instance learns the UA; a failed lookup is retried on the next launch.
      const offline = this.opts.offline ? [this.opts.allowLoopback ? LOOPBACK_ARG : OFFLINE_ARG] : [];
      // A lookup that never answers would otherwise be cached and block every later launch: bounded, then retried.
      this.ua ??= (async () => {
        const lookup = (this.opts.userAgent ?? (() => chromeUserAgent(offline)))();
        if (!(await within(lookup, UA_BOUND_MS))) throw new Error(`Chrome's user agent lookup did not finish within ${UA_BOUND_MS / 1000} s`);
        return lookup;
      })().catch((e: unknown) => {
        this.ua = undefined;
        throw e;
      });
      const ua = await this.ua;
      // The bound already fired and a retry may own the profile: never open a second context on it (I1).
      if (late) throw new Error('launch abandoned at the bound');
      this.opts.prepare?.(this.dir);
      const ctx = await launcher(this.dir, {
        ...launchOptions(),
        headless: true,
        viewport: { width: 1366, height: 900 },
        userAgent: ua.replace('HeadlessChrome', 'Chrome'),
        args: ['--disable-blink-features=AutomationControlled', ...offline],
        ...(this.opts.serviceWorkers && { serviceWorkers: this.opts.serviceWorkers }),
        // Playwright's own launch timeout ends at our bound and kills that Chrome: no late success past it.
        timeout: Math.max(1, deadline - this.now()),
      });
      try {
        await this.opts.onContext?.(ctx);
      } catch (e) {
        await ctx.close().catch(() => undefined);
        throw e;
      }
      return ctx;
    })();
    // A launch that finishes after the bound would hold the profile beside the next one (I1): close it.
    launching.then((c) => void (late && c.close().catch(() => undefined)), () => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        late = true;
        reject(new Error(`Chrome did not start within ${LAUNCH_BOUND_MS / 1000} s`));
      }, LAUNCH_BOUND_MS);
    });
    try {
      const c = await Promise.race([launching, bound]);
      const pid = chromePidOf(this.dir);
      if (pid !== undefined) this.pids.set(c, pid);
      // Whether the profile still holds a login: tells a lost session after a restart from a never-made one. Only a log
      // line, so the launch never waits on it: a read that fails is no session, one that hangs is no session at 5 s.
      void sessionOf(c)
        .catch(() => false as const)
        .then((session) => this.log.log({ event: 'chrome-launch', ...(session === 'timed-out' ? { session: false, cookies: session } : { session }) }));
      return c;
    } catch (e) {
      const locked = LOCKED.test(messageOf(e));
      const cause = locked ? 'locked' : late ? 'timed-out' : NOT_INSTALLED.test(messageOf(e)) ? 'not-installed' : 'other';
      // The name only: Playwright's text carries paths and Chrome's own log (I13).
      this.log.warn({ event: 'chrome-launch', outcome: 'failed', cause, error: errName(e) });
      await this.reap();
      throw locked ? new ReaderError('chrome_locked') : new ChromeStartError(messageOf(e));
    } finally {
      this.launching = false;
      clearTimeout(timer);
    }
  }

  context(): Promise<BrowserContext> {
    return this.ctx.get();
  }

  /** A new tab of its own; the caller closes it. */
  async page(): Promise<Page> {
    return (await this.context()).newPage();
  }

  /** Whether <home>/chrome-profile exists (no Chrome start). */
  hasProfileDir(): boolean {
    return existsSync(this.dir);
  }

  /**
   * Whether the profile holds the li_at cookie. Called inside lane holds, so a wedged cookie store answers false at 5 s
   * (logged once per browser) instead of holding the lane; an abort rejects with its reason at once.
   */
  async hasSession(signal?: AbortSignal): Promise<boolean> {
    // Before context(): an aborted caller (an abandoned read, the lane gone to a wipe) never starts Chrome.
    signal?.throwIfAborted();
    const s = await sessionOf(await this.context(), signal);
    if (s !== 'timed-out') return s;
    if (!this.cookieWarned) this.log.warn({ event: 'cookie-read', outcome: 'timed-out', boundMs: COOKIE_BOUND_MS });
    this.cookieWarned = true;
    return false;
  }

  /**
   * Reads one LinkedIn page through the lane, waiting per the settle rule; reports ok / wall to onReadOutcome. The whole
   * read past the pacing wait has one 140 s deadline (a plain read failure); an abort rejects at once with its reason.
   * The body's first step (page()) runs on a live signal; every later Chrome use (hasSession) takes the signal, so an
   * abandoned body never starts Chrome again.
   * `opts.withLinks` (task 9 r1, additive): also collect the page's anchor links (one more in-page query, inside the
   * same deadline). `opts.withCards` likewise adds the search result cards. Off, the read is byte-identical to the
   * plain contract: `{ text }` and no query.
   */
  read(url: string, signal: AbortSignal, opts?: { withLinks?: boolean; withCards?: boolean }): Promise<{ text: string; links?: { href: string; text: string }[]; cards?: LaneCard[] }> {
    const lane = this.opts.lane;
    if (!lane) return Promise.reject(new Error('no lane'));
    // bounded: the deadline or an abort rejects at once even while a frozen Chrome never answers (the body ends when it does).
    return lane.withNavigation((markStart) => bounded(READ_DEADLINE_MS, signal, async (s) => {
      const deadline = this.now() + READ_BOUND_MS;
      const page = await this.page().catch((e: unknown) => Promise.reject(storable(e)));
      const onAbort = () => void within(page.close(), CLOSE_BOUND_MS);
      s.addEventListener('abort', onAbort, { once: true });
      try {
        // Abandoned while the page opened: the lane has moved on, so this page never navigates.
        s.throwIfAborted();
        markStart();
        const res = await page.goto(url, { waitUntil: 'load', timeout: Math.max(1, deadline - this.now()) });
        const status = res?.status();
        let thin: unknown;
        // A settle failure (too little text, closed page, abort) is thrown after the wall check below.
        if (status === undefined || status < 400) await settle(page, deadline, this.now, delay, s).catch((e: unknown) => (thin = e));
        const wall = await wallOf(page);
        let out: { text: string };
        try {
          out = await extract(page, status, new URL(url).hostname, 'linkedin_login', wall !== undefined);
        } catch (e) {
          if (e instanceof ReaderError && e.kind === 'linkedin_login') {
            // With the body's signal: an abandoned read never starts Chrome again (the profile may be wiped) nor reports.
            this.onReadOutcome?.({ kind: 'wall', wall: wall ?? 'password', session: await this.hasSession(s) });
          }
          throw e;
        }
        if (thin) throw thin;
        // Opt-in only (task 9 r1): the flag-off path returns `out` untouched, with no query and no extra object.
        const links = opts?.withLinks === true ? await collectLinks(page) : undefined;
        const cards = opts?.withCards === true ? await collectCards(page) : undefined;
        this.onReadOutcome?.({ kind: 'ok', session: await this.hasSession(s) });
        return { ...out, ...(links === undefined ? {} : { links }), ...(cards === undefined ? {} : { cards }) };
      } catch (e) {
        if (s.aborted) throw s.reason;
        throw storable(e);
      } finally {
        s.removeEventListener('abort', onAbort);
        await within(page.close(), CLOSE_BOUND_MS);
      }
    }), signal);
  }

  /**
   * Check now (call only inside an acquired lane hold): loads /feed/ through the lane and applies the logged-in
   * predicate every 2 s until it holds ('ok'), a login wall shows ('wall'), or 5 s pass on /feed (from load if it never
   * shows) ('error', reason 'unknown': keep state). A locked profile is 'error' / 'chrome_locked', a Chrome that cannot
   * start 'chrome_start', any other failed load 'error' / 'network'. Past the launch (bounded on its own) the check has
   * one 30 s deadline: 'unknown' (could not tell). An abort rejects with its reason.
   */
  async check(signal: AbortSignal): Promise<CheckResult> {
    const lane = this.opts.lane;
    if (!lane) throw new Error('no lane');
    try {
      return await lane.withNavigation((markStart) => untilAborted(this.context(), signal).then(() => bounded(CHECK_BOUND_MS, signal, async (s): Promise<CheckResult> => {
        const page = await this.page();
        const onAbort = () => void within(page.close(), CLOSE_BOUND_MS);
        try {
          // Abandoned while the page opened: the lane has moved on, so this page never navigates.
          s.throwIfAborted();
          markStart();
          // An abort or the deadline closes the page, so a navigation or query in flight ends at once.
          s.addEventListener('abort', onAbort, { once: true });
          await page.goto(FEED, { waitUntil: 'load', timeout: READ_BOUND_MS });
          const t0 = this.now();
          let feedSince: number | undefined;
          for (;;) {
            const t = this.now();
            try {
              if (await wallOf(page)) return { kind: 'wall' };
              const u = new URL(page.url());
              if (isFeed(u.hostname, u.pathname)) feedSince ??= t;
              const hasPhoto = (await page.$(PHOTO)) !== null;
              const hasLiAt = await this.hasSession(s);
              if (isLoggedInPage({ host: u.hostname, path: u.pathname, hasLiAt, hasPhoto, onFeedMs: feedSince === undefined ? 0 : t - feedSince })) return { kind: 'ok' };
            } catch (e) {
              // A JS redirect after load destroyed the query: try again next tick. Anything else, or a closed page, fails the load.
              if (page.isClosed() || !NAVIGATED.test(messageOf(e))) throw e;
            }
            // The photo fallback window runs from arrival on /feed (or from load if the feed never shows). At its end a
            // redirect that landed on a wall path is a wall; anything else is unknown.
            if (t - (feedSince ?? t0) >= PHOTO_FALLBACK_MS) return LINKEDIN_AUTH.test(new URL(page.url()).pathname) ? { kind: 'wall' } : { kind: 'error', reason: 'unknown' };
            await sleep(LOGIN_POLL_MS, s);
          }
        } finally {
          s.removeEventListener('abort', onAbort);
          await within(page.close(), CLOSE_BOUND_MS);
        }
      })), signal);
    } catch (e) {
      if (signal.aborted) throw signal.reason;
      if (e instanceof DeadlineError) return { kind: 'error', reason: 'unknown' };
      if (e instanceof ReaderError && e.kind === 'chrome_locked') return { kind: 'error', reason: 'chrome_locked' };
      return { kind: 'error', reason: e instanceof ChromeStartError ? 'chrome_start' : 'network' };
    }
  }

  /**
   * Closes the context if it was ever launched. A launch still in flight is waited for first (it is bounded at 60 s), so
   * a wipe never deletes the profile under a Chrome that is still starting. A Chrome that does not close within 10 s
   * (frozen) is killed with its whole process group (its helpers would otherwise recreate the profile after a wipe), but
   * only when the profile's lock still names the browser that launch started; then waits (up to 1 s) for it, and for its helpers, to be gone.
   */
  close(): Promise<void> {
    const ctx = this.ctx.take();
    // A settled close stays here harmlessly: awaiting it again returns at once.
    if (ctx) this.closing = Promise.all([this.closing, this.closeContext(ctx)]).then(() => undefined);
    return this.closing ?? Promise.resolve();
  }

  /** Kills the Chrome that holds this profile by the verified check (lock, /proc cmdline naming this profile, a browser process); never by pattern. */
  private async reap(): Promise<void> {
    if (!this.opts.reapOrphan) return;
    const pid = chromePidOf(this.dir);
    if (pid === undefined) return;
    this.log.warn({ event: 'chrome-reap', pid });
    try {
      process.kill(groupOf(pid) === pid ? -pid : pid, 'SIGKILL');
    } catch {
      // Gone already.
    }
    for (let t = 0; t < KILL_WAIT_MS && running(pid); t += 20) await delay(20);
  }

  private async closeContext(ctx: Promise<BrowserContext>): Promise<void> {
    if (this.launching) this.log.log({ event: 'chrome-close', outcome: 'launch in progress' });
    const c = await ctx.catch(() => undefined);
    if (!c || (await within(c.close(), CLOSE_BOUND_MS))) return;
    const pid = chromePidOf(this.dir);
    const ours = pid !== undefined && pid === this.pids.get(c);
    this.log.warn({ event: 'chrome-close', outcome: 'timed-out', boundMs: CLOSE_BOUND_MS, killed: ours, ...(!ours && { why: pid === undefined ? 'no-verified-pid' : 'not-launched-here' }) });
    if (!ours) return;
    // Playwright starts Chrome as a process group leader; anything else gets only its own pid killed.
    const group = groupOf(pid) === pid;
    try {
      process.kill(group ? -pid : pid, 'SIGKILL');
    } catch {
      // Gone already.
    }
    // The leader can be gone while a helper has its SIGKILL pending but has not yet been scheduled to exit (seen under load):
    // wait for the whole group, or a helper could still write into the profile a wipe is about to delete.
    for (let t = 0; t < KILL_WAIT_MS && (group ? groupRunning(pid) : running(pid)); t += 20) await delay(20);
  }

  /** Closes the context and deletes <home>/chrome-profile (Log out, Remove). */
  async wipe(): Promise<void> {
    await this.close();
    await rm(this.dir, { recursive: true, force: true });
  }
}
