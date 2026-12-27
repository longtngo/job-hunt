import { copy, errorMessage, isLinkedinUrl, type ErrorCtx } from '@jh/shared';
import { Logger } from '@nestjs/common';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type { LaneCard } from '../search/adapters/types';
import { privateHost, within, type Lookup } from '../search/liveness';
import { launchOptions } from './browser-launch';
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
export class PlainReadError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

/** Why a navigation failed, in plain words, by Chrome's net error code or Playwright's timeout; null when the error is not one of those.
 * The raw text carries the URL (with its query) and Chrome's code, so only these words are ever stored or shown (I13). */
const NAV_REASONS: [RegExp, string][] = [
  [/ERR_NAME_NOT_RESOLVED|ERR_NAME_RESOLUTION_FAILED/, "the site's address was not found"],
  [/ERR_CONNECTION_REFUSED/, 'the site refused the connection'],
  [/ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT|Timeout \d+ms exceeded/i, 'the site took too long to answer'],
  [/ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_CONNECTION_ABORTED|ERR_EMPTY_RESPONSE|ERR_HTTP2_PROTOCOL_ERROR/, 'the connection to the site was cut'],
  [/ERR_ABORTED/, 'the page load was interrupted'],
  [/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_NETWORK_ACCESS_DENIED|ERR_ADDRESS_UNREACHABLE|ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED/, 'this computer could not reach the internet or the site'],
  [/ERR_CERT_|ERR_SSL_|ERR_BAD_SSL_CLIENT_AUTH_CERT|SSL_ERROR/, "the site's security certificate is not valid"],
  [/ERR_TOO_MANY_REDIRECTS/, 'the site redirects in a loop'],
  [/ERR_INVALID_URL|Cannot navigate to invalid URL|ERR_UNKNOWN_URL_SCHEME|ERR_UNSAFE_PORT/, 'the link is not a web address this app can open'],
  [/ERR_BLOCKED_BY_|ERR_ACCESS_DENIED/, 'the site blocked the request'],
  [/Target page, context or browser has been closed|browser has been closed/, 'the browser closed before the page loaded'],
  [/ERR_FAILED/, 'the page could not be loaded'],
];
const PLAIN = "Couldn't open that link.";
export function navFailure(e: unknown): PlainReadError | null {
  // The reason is read from the error's own words: the link (and Playwright's call log, which repeats it) can hold a code or a word of its own.
  const text = (e instanceof Error ? e.message : String(e)).split(/\nCall log:/)[0].replace(/\bhttps?:\/\/\S+/gi, '');
  const hit = NAV_REASONS.find(([re]) => re.test(text));
  if (hit) return new PlainReadError(`Couldn't open that link: ${hit[1]}.`);
  return /^page\.(goto|waitFor)|net::ERR_/.test(text) ? new PlainReadError(PLAIN) : null;
}

/** A failure's class name, the only part of it that is safe to log (its message can hold the link). */
export const errName = (e: unknown) => (e instanceof Error ? (/^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'Error') : 'error');

/**
 * A failure's coarse cause, for a log line: `dns`, `timeout`, `network`, `closed`, else its class name. It reads the
 * message to classify and returns only the fixed word, so nothing from the message (a URL, a typed text) is logged.
 */
export const errCode = (e: unknown): string => {
  const m = e instanceof Error ? e.message : '';
  if (/net::ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/.test(m)) return 'dns';
  if (e instanceof Error && e.name === 'TimeoutError') return 'timeout';
  if (/net::ERR_TIMED_OUT|ETIMEDOUT/.test(m)) return 'timeout';
  if (/has been closed|Target closed/.test(m)) return 'closed';
  if (/net::ERR_|ECONN|ENETUNREACH|EHOSTUNREACH|socket hang up/.test(m)) return 'network';
  return errName(e);
};

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return 'unknown';
  }
};

export interface PageReader {
  /** `publicOnly`: no request of the page may reach a private address (a link a search found); LinkedIn pages ignore it. */
  read(url: string, signal: AbortSignal, opts?: { publicOnly?: boolean }): Promise<{ text: string }>;
}

type HeadlessLauncher = (opts: Parameters<typeof chromium.launch>[0]) => Promise<Browser>;

const MIN_CHARS = 400;
const IDLE_CAP_MS = 20_000;
const SIGN_IN = /\/(log-?in|sign-?in|sign_in|sso|auth|oauth)(\/|$)/i;
const LOOKUP_MS = 5_000;

/** Holds every request of `page` in Chrome until its host is known public, and fails it otherwise: a private host, a lookup past
 * LOOKUP_MS, or a scheme with network that is not http(s) (the safe side). Measured in real Chrome: page.route never sees a redirect hop,
 * while a CDP Fetch session at the Request stage sees and stops a 302 hop, a meta refresh, a JS navigation and a subframe before any
 * request is sent. Returns: was a document (the page or a frame) refused, once every check so far has answered. */
async function refusePrivate(page: Page, lookup?: Lookup): Promise<() => Promise<boolean>> {
  const cdp = await page.context().newCDPSession(page);
  const hosts = new Map<string, Promise<boolean>>();
  const pending = new Set<Promise<unknown>>();
  let refused = false;
  const isPrivate = async (raw: string) => {
    const u = new URL(raw);
    if (u.protocol === 'data:' || u.protocol === 'blob:') return false;
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
    const p = hosts.get(u.hostname) ?? within(privateHost(u.hostname, lookup), LOOKUP_MS, true);
    hosts.set(u.hostname, p);
    return p;
  };
  cdp.on('Fetch.requestPaused', (e) => {
    const p = isPrivate(e.request.url).catch(() => true).then((bad) => {
      if (bad && e.resourceType === 'Document') refused = true;
      return cdp.send(bad ? 'Fetch.failRequest' : 'Fetch.continueRequest', bad ? { requestId: e.requestId, errorReason: 'BlockedByClient' } : { requestId: e.requestId });
    }).catch(() => undefined); // the page closed meanwhile
    pending.add(p);
    void p.finally(() => pending.delete(p));
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  return async () => (await Promise.all(pending), refused);
}
const privateLink = () => new ReaderError('removed', { message: copy.search.privateLink });

type ReadablePage = Pick<Page, 'url' | 'innerText' | '$'>;

/** Ordered checks: removed, then login, then a bot wall (401/403), then other HTTP errors, a 429 rate limit included (plain Error: normal retry), then too little text. */
export async function extract(page: ReadablePage, status: number | undefined, host: string, login: 'needs_login' | 'linkedin_login', signInUrl: boolean) {
  if (status === 404 || status === 410) throw new ReaderError('removed', { status });
  if (signInUrl || (await page.$('input[type=password]'))) throw new ReaderError(login, { host });
  if (status === 401 || status === 403) throw new ReaderError('site_blocked', { status });
  if (status !== undefined && status >= 400) throw new PlainReadError(`HTTP ${status} from ${host}`, status);
  const text = (await page.innerText('body')).trim();
  if (text.length < MIN_CHARS) throw new ReaderError('too_little_text', { chars: text.length });
  return { text };
}

/**
 * One anchor's absolute href and its collapsed visible text. Runs INSIDE the page (serialized by evaluate): no
 * Node imports, `document` only. The lane adapters pair job URLs with card text (task 9 r1).
 */
export function anchorLinks(): { href: string; text: string }[] {
  return Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'), (a) => ({ href: a.href, text: (a.textContent ?? '').replace(/\s+/g, ' ').trim() }));
}

/** The page's anchor links in DOM order: one in-page query, governed by the caller's deadline and abort.
 * ponytail: ceiling - a navigation that destroys the execution context fails the read instead of retrying the
 * query (settle already re-reads the text past that point). Upgrade path: retry once on NAVIGATED if live reads
 * ever show the race on a settled page. */
export function collectLinks(page: Pick<Page, 'evaluate'>): Promise<{ href: string; text: string }[]> {
  return page.evaluate(anchorLinks);
}

/**
 * The LinkedIn search result cards, in DOM order. Runs INSIDE the page (serialized by evaluate): no closures, `document`
 * only. The selector keeps only the outer role=button node (an inner div repeats each componentkey); the id is the
 * digits after the key prefix; the title is the clean aria-hidden span (the visible-to-screen-reader span is "Selected,
 * ... (Verified job)"); no generated class name is read. Raw text: the location keeps its "(Remote)" style suffix.
 */
export function linkedinJobCards(): LaneCard[] {
  const PREFIX = 'job-card-component-ref-';
  const norm = (t: string | null | undefined) => (t ?? '').replace(/\s+/g, ' ').trim();
  const out: LaneCard[] = [];
  // The fallback notice: the deepest element that carries the text AND is actually seen (rendered, bigger than a 1px
  // screen-reader clip); cards after it are marked `similar` (not results). A notice the user cannot see (display:none, hidden,
  // sr-only, <script>/<style>/<noscript> data, svg <title>) cuts nothing. A <textarea> value is not a notice either.
  const matches = (e: Element) => /trouble finding exact matches/i.test(e.textContent ?? '');
  const notice = Array.from(document.querySelectorAll('body *:not(textarea)')).find((e) => {
    if (!matches(e) || Array.from(e.children).some(matches)) return false;
    const r = e.getBoundingClientRect();
    return e.checkVisibility({ visibilityProperty: true }) && r.width > 1 && r.height > 1;
  });
  const isPosted = (p: Element) => /^(Posted|Reposted)\s/i.test(norm(p.querySelector(':scope > span')?.textContent));
  for (const el of Array.from(document.querySelectorAll('div[role="button"][componentkey^="job-card-component-ref-"]'))) {
    const id = (el.getAttribute('componentkey') ?? '').slice(PREFIX.length);
    if (!/^\d+$/.test(id)) continue;
    const ps = Array.from(el.querySelectorAll('p'));
    const titleP = ps.find((p) => !isPosted(p) && p.querySelector(':scope > span[aria-hidden="true"]'));
    const title = norm(titleP?.querySelector(':scope > span[aria-hidden="true"]')?.textContent);
    if (!titleP || !title) continue;
    // Company and location come only from the title's own block: the location is a direct <p> after the title, the company the <div> just before it.
    const block = titleP.closest('[data-display-contents]');
    const titleDiv = block && el.contains(block) ? block : null; // a block outside this card is not this card's
    const rest = titleDiv?.parentElement ? Array.from(titleDiv.parentElement.children).slice(Array.from(titleDiv.parentElement.children).indexOf(titleDiv) + 1) : [];
    const li = rest.findIndex((k) => k.tagName === 'P');
    const company = li > 0 ? norm(rest[li - 1].querySelector('p')?.textContent) : '';
    const location = li >= 0 ? norm(rest[li].textContent) : '';
    const postedP = ps.find(isPosted);
    const posted = postedP ? norm(postedP.querySelector(':scope > span[aria-hidden="true"]')?.textContent) || norm(postedP.querySelector(':scope > span')?.textContent) : null;
    const salary = Array.from(el.querySelectorAll('span')).filter((x) => !titleP.contains(x)).map((x) => norm(x.textContent)).find((t) => t.startsWith('$'));
    out.push({ id, title, company: company || null, location: location || null, posted, salary: salary ?? null, ...(notice && notice.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING ? { similar: true as const } : {}) });
  }
  return out;
}

/** The search result cards: one in-page query under the caller's deadline and abort (same ceiling as collectLinks). */
export function collectCards(page: Pick<Page, 'evaluate'>): Promise<LaneCard[]> {
  return page.evaluate(linkedinJobCards);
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
  /** Per browser: its own user agent with "HeadlessChrome" made "Chrome" (some sites answer 403 to the headless one). */
  private readonly agents = new WeakMap<Browser, Promise<string>>();
  private readonly log = new Logger('reader');

  constructor(private readonly opts: { linkedin: LinkedinBrowser; idleCapMs?: number; launchHeadless?: HeadlessLauncher; lookup?: Lookup }) {
    const headless = opts.launchHeadless ?? ((o) => chromium.launch(o));
    this.browser = lazy(
      () => headless({ ...launchOptions(), headless: true }),
      (b, reset) => b.on('disconnected', reset),
    );
  }

  read(url: string, signal: AbortSignal, opts: { publicOnly?: boolean } = {}): Promise<{ text: string }> {
    return isLinkedinUrl(url) ? this.opts.linkedin.read(url, signal) : this.readHeadless(url, signal, !!opts.publicOnly);
  }

  private async readHeadless(url: string, signal: AbortSignal, publicOnly: boolean) {
    signal.throwIfAborted();
    const host = hostOf(url);
    // Whatever fails below is stored and shown as plain words (I13): the raw text holds the link with its query, Chrome's log and paths.
    const plain = (e: unknown, fallback: string, fromNav = true) => {
      if (signal.aborted) return signal.reason;
      if (e instanceof ReaderError || e instanceof PlainReadError) return e;
      // The log names the error and the host only, as the LinkedIn reader's does.
      this.log.warn({ event: 'link-read-failed', host, error: errName(e) });
      return (fromNav ? navFailure(e) : null) ?? new PlainReadError(fallback);
    };
    let context: BrowserContext | undefined;
    let page: Page;
    try {
      const browser = await this.browser.get();
      context = await browser.newContext({ userAgent: await this.agent(browser) });
      page = await context.newPage();
    } catch (e) {
      await context?.close().catch(() => undefined);
      throw plain(e, "Couldn't start Chrome to read that link.", false); // a launch failure is not the link's
    }
    const onAbort = () => void page.close().catch(() => undefined);
    signal.addEventListener('abort', onAbort, { once: true });
    let refused: (() => Promise<boolean>) | undefined;
    try {
      // An abort during the launch/newPage awaits above fired before the listener existed.
      signal.throwIfAborted();
      if (publicOnly) refused = await refusePrivate(page, this.opts.lookup);
      const res = await page.goto(url, { waitUntil: 'load' });
      // Network idle is best effort: pages that poll forever are read once the cap passes.
      await page.waitForLoadState('networkidle', { timeout: this.opts.idleCapMs ?? IDLE_CAP_MS }).catch(() => undefined);
      if (await refused?.()) throw privateLink();
      const redirectedToSignIn = page.url() !== url && SIGN_IN.test(new URL(page.url()).pathname);
      return await extract(page, res?.status(), new URL(url).hostname, 'needs_login', redirectedToSignIn);
    } catch (e) {
      if (signal.aborted) throw signal.reason;
      if (await refused?.()) throw privateLink(); // a refused first URL or redirect hop fails the goto itself
      throw plain(e, PLAIN);
    } finally {
      signal.removeEventListener('abort', onAbort);
      await context.close().catch(() => undefined);
    }
  }

  private agent(browser: Browser): Promise<string> {
    let p = this.agents.get(browser);
    if (!p) {
      p = browser.newPage().then(async (page) => {
        try {
          return (await page.evaluate(() => navigator.userAgent)).replace('HeadlessChrome', 'Chrome');
        } finally {
          await page.close().catch(() => undefined);
        }
      });
      this.agents.set(browser, p);
    }
    return p;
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
 * `?login`, `?removed`, `?tiny` throw their kinds; `?closes` reads once and is removed from then on. */
export class FakeReader implements PageReader {
  private readonly closing = new Set<string>();

  constructor(private readonly pages: Record<string, string> = {}) {}

  async read(url: string, signal: AbortSignal): Promise<{ text: string }> {
    signal.throwIfAborted();
    const u = new URL(url);
    if (u.searchParams.has('login')) throw new ReaderError('needs_login', { host: u.hostname });
    if (u.searchParams.has('removed')) throw new ReaderError('removed', { status: 404 });
    if (u.searchParams.has('tiny')) throw new ReaderError('too_little_text', { chars: 120 });
    if (u.searchParams.has('blocked')) throw new ReaderError('site_blocked', { status: 403 });
    if (u.searchParams.has('linkedin-login')) throw new ReaderError('linkedin_login');
    if (u.searchParams.has('closes')) {
      if (this.closing.has(url)) throw new ReaderError('removed', { status: 404 });
      this.closing.add(url);
    }
    return { text: this.pages[url] ?? `${FAKE_POST}\nTitle: Engineer, ${u.host}${u.pathname}` };
  }
}
