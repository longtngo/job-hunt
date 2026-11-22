import { errorMessage, isLinkedinUrl, type ErrorCtx } from '@jh/shared';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type { LinkedinLane } from './linkedin-lane';

export type ReaderKind = 'needs_login' | 'linkedin_login' | 'removed' | 'too_little_text' | 'chrome_locked' | 'site_blocked';

/** A page-reading failure the user acts on; its message is already the user-facing text (Ruling R4).
 * `reachedAi`: the AI call ran and answered (the parse said the page is no job posting), so the failure still proves the AI works. */
export class ReaderError extends Error {
  constructor(readonly kind: ReaderKind, readonly ctx: ErrorCtx = {}, readonly reachedAi = false) {
    super(errorMessage(kind, ctx));
    this.name = 'ReaderError';
  }
}

export interface PageReader {
  read(url: string, signal: AbortSignal): Promise<{ text: string }>;
  /** The user's own LinkedIn profile text, through the lane even while it is paused; `loginNeeded` leaves the login page open. */
  readLinkedinProfile(signal: AbortSignal): Promise<{ text: string } | { loginNeeded: true }>;
}

type HeadlessLauncher = (opts: Parameters<typeof chromium.launch>[0]) => Promise<Browser>;
export type PersistentLauncher = (dir: string, opts: Parameters<typeof chromium.launchPersistentContext>[1]) => Promise<BrowserContext>;

const MIN_CHARS = 400;
const IDLE_CAP_MS = 20_000;
const LINKEDIN_BOUND_MS = 120_000; // launch + navigation, not the pacing wait
const LINKEDIN_SETTLE_MS = 2_000;
const LINKEDIN_PROFILE_URL = 'https://www.linkedin.com/in/me/';
const LINKEDIN_AUTH = /\/(authwall|login|checkpoint)(\/|$)/;
const SIGN_IN = /\/(log-?in|sign-?in|sign_in|sso|auth|oauth)(\/|$)/i;
const LOCKED = /ProcessSingleton|profile is already in use/;

type ReadablePage = Pick<Page, 'url' | 'innerText' | '$'>;

/** Ordered checks: removed, then login, then a bot wall (401/403), then other HTTP errors, a 429 rate limit included (plain Error: normal retry), then too little text. */
async function extract(page: ReadablePage, status: number | undefined, host: string, login: 'needs_login' | 'linkedin_login', signInUrl: boolean) {
  if (status === 404 || status === 410) throw new ReaderError('removed', { status });
  if (signInUrl || (await page.$('input[type=password]'))) throw new ReaderError(login, { host });
  if (status === 401 || status === 403) throw new ReaderError('site_blocked', { status });
  if (status !== undefined && status >= 400) throw new Error(`HTTP ${status} from ${host}`);
  const text = (await page.innerText('body')).trim();
  if (text.length < MIN_CHARS) throw new ReaderError('too_little_text', { chars: text.length });
  return { text };
}

/** Lazily launched, reset when it dies so the next call relaunches. */
function lazy<T>(launch: (timeoutMs: number) => Promise<T>, onDeath: (t: T, reset: () => void) => void) {
  let p: Promise<T> | undefined;
  return {
    get: (timeoutMs = 0) => {
      if (!p) {
        const mine = launch(timeoutMs);
        const reset = () => {
          if (p === mine) p = undefined;
        };
        p = mine;
        mine.then((t) => onDeath(t, reset), reset);
      }
      return p;
    },
    take: () => {
      const cur = p;
      p = undefined;
      return cur;
    },
  };
}

export class PlaywrightReader implements PageReader {
  private readonly browser;
  private readonly context;
  private loginPage: Pick<Page, 'close'> | undefined; // the login tab kept open by the last import

  constructor(
    private readonly opts: {
      home: string;
      lane: LinkedinLane;
      idleCapMs?: number;
      launchHeadless?: HeadlessLauncher;
      launchPersistent?: PersistentLauncher;
    },
  ) {
    const headless = opts.launchHeadless ?? ((o) => chromium.launch(o));
    const persistent = opts.launchPersistent ?? ((dir, o) => chromium.launchPersistentContext(dir, o));
    this.browser = lazy(
      () => headless({ channel: 'chrome', headless: true }),
      (b, reset) => b.on('disconnected', reset),
    );
    this.context = lazy(
      (timeout) =>
        persistent(join(opts.home, 'chrome-profile'), { channel: 'chrome', headless: false, timeout }).catch((e: unknown) => {
          throw LOCKED.test(e instanceof Error ? e.message : String(e)) ? new ReaderError('chrome_locked') : e;
        }),
      (c, reset) => c.on('close', reset),
    );
  }

  read(url: string, signal: AbortSignal): Promise<{ text: string }> {
    return isLinkedinUrl(url) ? this.readLinkedin(url, signal) : this.readHeadless(url, signal);
  }

  private async readHeadless(url: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const page = await (await this.browser.get()).newPage();
    const onAbort = () => void page.close().catch(() => undefined);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      // An abort during the launch/newPage awaits above fired before the listener existed.
      signal.throwIfAborted();
      const res = await page.goto(url, { waitUntil: 'load' });
      // Network idle is best effort: pages that poll forever are read once the cap passes.
      await page.waitForLoadState('networkidle', { timeout: this.opts.idleCapMs ?? IDLE_CAP_MS }).catch(() => undefined);
      const redirectedToSignIn = page.url() !== url && SIGN_IN.test(new URL(page.url()).pathname);
      return await extract(page, res?.status(), new URL(url).hostname, 'needs_login', redirectedToSignIn);
    } catch (e) {
      if (signal.aborted) throw signal.reason;
      throw e;
    } finally {
      signal.removeEventListener('abort', onAbort);
      await page.close().catch(() => undefined);
    }
  }

  private readLinkedin(url: string, signal: AbortSignal) {
    return this.opts.lane.withNavigation(async (markStart) => {
      const deadline = Date.now() + LINKEDIN_BOUND_MS;
      const left = () => Math.max(1, deadline - Date.now());
      const ctx = await this.context.get(left());
      // Our own tab per navigation: the window's existing tabs may be the one the user is logging in with.
      const page = await ctx.newPage();
      try {
        markStart();
        const res = await page.goto(url, { waitUntil: 'load', timeout: left() });
        await page.waitForTimeout(LINKEDIN_SETTLE_MS);
        const auth = LINKEDIN_AUTH.test(new URL(page.url()).pathname);
        return await extract(page, res?.status(), new URL(url).hostname, 'linkedin_login', auth);
      } finally {
        await page.close().catch(() => undefined);
      }
    }, signal);
  }

  readLinkedinProfile(signal: AbortSignal) {
    return this.opts.lane.withNavigation(
      async (markStart): Promise<{ text: string } | { loginNeeded: true }> => {
        const deadline = Date.now() + LINKEDIN_BOUND_MS;
        const left = () => Math.max(1, deadline - Date.now());
        const ctx = await this.context.get(left());
        // One login tab at a time: the previous import's is stale once the user asks again.
        await this.loginPage?.close().catch(() => undefined);
        this.loginPage = undefined;
        const page = await ctx.newPage();
        let keepOpen = false; // the user logs in on this very page
        try {
          markStart();
          const res = await page.goto(LINKEDIN_PROFILE_URL, { waitUntil: 'load', timeout: left() });
          await page.waitForTimeout(LINKEDIN_SETTLE_MS);
          const auth = LINKEDIN_AUTH.test(new URL(page.url()).pathname);
          try {
            return await extract(page, res?.status(), 'www.linkedin.com', 'linkedin_login', auth);
          } catch (e) {
            if (!(e instanceof ReaderError && e.kind === 'linkedin_login')) throw e;
            keepOpen = true;
            this.loginPage = page;
            return { loginNeeded: true };
          }
        } finally {
          if (!keepOpen) await page.close().catch(() => undefined);
        }
      },
      signal,
      { bypassPause: true },
    );
  }

  /** Shutdown: closes the headless browser and the LinkedIn window if they were ever launched. */
  async close(): Promise<void> {
    const b = this.browser.take();
    const c = this.context.take();
    await Promise.allSettled([b?.then((x) => x.close()), c?.then((x) => x.close())]);
  }
}

const FAKE_PROFILE = 'Ada Lovelace - Senior Software Engineer. '.repeat(12);
const FAKE_POST = [
  'Acme Corp is hiring a Senior Software Engineer (Remote).',
  'You will design, build and run TypeScript services that help small businesses send invoices and get paid on time.',
  'Requirements: 5+ years of backend experience, strong TypeScript and SQL, experience operating production systems.',
  'Benefits: health insurance, 25 days of paid leave, a yearly learning budget and a home office stipend.',
  'Acme is a 120-person Series B company founded in 2017, backed by well-known investors.',
].join('\n');

/** JOB_HUNT_READER=fake and tests: fixture text by URL, else the stock post titled after the link (so two links are two roles);
 * `?login`, `?removed`, `?tiny` throw their kinds. */
export class FakeReader implements PageReader {
  /** What readLinkedinProfile returns; tests set it. */
  profile: { text: string } | { loginNeeded: true } = { text: FAKE_PROFILE };

  constructor(private readonly pages: Record<string, string> = {}) {}

  async readLinkedinProfile(signal: AbortSignal) {
    signal.throwIfAborted();
    return this.profile;
  }

  async read(url: string, signal: AbortSignal): Promise<{ text: string }> {
    signal.throwIfAborted();
    const u = new URL(url);
    if (u.searchParams.has('login')) throw new ReaderError('needs_login', { host: u.hostname });
    if (u.searchParams.has('removed')) throw new ReaderError('removed', { status: 404 });
    if (u.searchParams.has('tiny')) throw new ReaderError('too_little_text', { chars: 120 });
    if (u.searchParams.has('blocked')) throw new ReaderError('site_blocked', { status: 403 });
    return { text: this.pages[url] ?? `${FAKE_POST}\nTitle: Engineer, ${u.host}${u.pathname}` };
  }
}
