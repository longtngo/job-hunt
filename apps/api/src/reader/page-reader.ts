import { errorMessage, isLinkedinUrl, type ErrorCtx } from '@jh/shared';
import { chromium, type Browser, type Page } from 'playwright';
import type { LinkedinBrowser } from './linkedin-browser';

export type ReaderKind = 'needs_login' | 'linkedin_login' | 'removed' | 'too_little_text' | 'chrome_locked' | 'site_blocked';

/** A page-reading failure the user acts on; its message is already the user-facing text (Ruling R4).
 * `reachedAi`: the AI call ran and answered (the parse said the page is no job posting), so the failure still proves the AI works. */
export class ReaderError extends Error {
  constructor(readonly kind: ReaderKind, readonly ctx: ErrorCtx = {}, readonly reachedAi = false) {
    super(errorMessage(kind, ctx));
    this.name = 'ReaderError';
  }
}

/** A plain failure (normal retry) whose message carries only a host or an HTTP status, never a URL: safe to store (I13). */
export class PlainReadError extends Error {}

export interface PageReader {
  read(url: string, signal: AbortSignal): Promise<{ text: string }>;
}

type HeadlessLauncher = (opts: Parameters<typeof chromium.launch>[0]) => Promise<Browser>;

const MIN_CHARS = 400;
const IDLE_CAP_MS = 20_000;
const SIGN_IN = /\/(log-?in|sign-?in|sign_in|sso|auth|oauth)(\/|$)/i;

type ReadablePage = Pick<Page, 'url' | 'innerText' | '$'>;

/** Ordered checks: removed, then login, then a bot wall (401/403), then other HTTP errors, a 429 rate limit included (plain Error: normal retry), then too little text. */
export async function extract(page: ReadablePage, status: number | undefined, host: string, login: 'needs_login' | 'linkedin_login', signInUrl: boolean) {
  if (status === 404 || status === 410) throw new ReaderError('removed', { status });
  if (signInUrl || (await page.$('input[type=password]'))) throw new ReaderError(login, { host });
  if (status === 401 || status === 403) throw new ReaderError('site_blocked', { status });
  if (status !== undefined && status >= 400) throw new PlainReadError(`HTTP ${status} from ${host}`);
  const text = (await page.innerText('body')).trim();
  if (text.length < MIN_CHARS) throw new ReaderError('too_little_text', { chars: text.length });
  return { text };
}

/** Lazily launched, reset when it dies so the next call relaunches. */
export function lazy<T>(launch: () => Promise<T>, onDeath: (t: T, reset: () => void) => void) {
  let p: Promise<T> | undefined;
  return {
    get: () => {
      if (!p) {
        const mine = launch();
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

  constructor(private readonly opts: { linkedin: LinkedinBrowser; idleCapMs?: number; launchHeadless?: HeadlessLauncher }) {
    const headless = opts.launchHeadless ?? ((o) => chromium.launch(o));
    this.browser = lazy(
      () => headless({ channel: 'chrome', headless: true }),
      (b, reset) => b.on('disconnected', reset),
    );
  }

  read(url: string, signal: AbortSignal): Promise<{ text: string }> {
    return isLinkedinUrl(url) ? this.opts.linkedin.read(url, signal) : this.readHeadless(url, signal);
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

  /** Shutdown: closes the headless browser if it was ever launched (the LinkedIn browser is closed by its owner). */
  async close(): Promise<void> {
    await this.browser
      .take()
      ?.then((x) => x.close())
      .catch(() => undefined);
  }
}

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
  constructor(private readonly pages: Record<string, string> = {}) {}

  async read(url: string, signal: AbortSignal): Promise<{ text: string }> {
    signal.throwIfAborted();
    const u = new URL(url);
    if (u.searchParams.has('login')) throw new ReaderError('needs_login', { host: u.hostname });
    if (u.searchParams.has('removed')) throw new ReaderError('removed', { status: 404 });
    if (u.searchParams.has('tiny')) throw new ReaderError('too_little_text', { chars: 120 });
    if (u.searchParams.has('blocked')) throw new ReaderError('site_blocked', { status: 403 });
    if (u.searchParams.has('linkedin-login')) throw new ReaderError('linkedin_login');
    return { text: this.pages[url] ?? `${FAKE_POST}\nTitle: Engineer, ${u.host}${u.pathname}` };
  }
}
