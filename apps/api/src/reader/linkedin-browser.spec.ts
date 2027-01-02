import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { validPid } from '../shell/children';
import { chromePidOf, isLoggedInPage, LinkedinBrowser, settle, type PersistentLauncher, type ReadOutcome } from './linkedin-browser';
import { LinkedinLane } from './linkedin-lane';
import { anchorLinks, linkedinJobCards, PlainReadError, ReaderError } from './page-reader';

const live = () => new AbortController().signal;
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
};
/** Routes through like the lane but never paces (pacing is lane-tested); aborts like the lane. */
const passLane = () =>
  ({
    withNavigation: <T>(fn: (markStart: () => void) => Promise<T>, signal: AbortSignal) => (signal.throwIfAborted(), fn(() => signal.throwIfAborted())),
  }) as unknown as LinkedinLane;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/150.0.0.0 Safari/537.36';
const LONG = 'x'.repeat(2000);

type FakePage = {
  url?: string;
  status?: number;
  password?: boolean;
  photo?: boolean;
  gotoError?: string;
  /** goto never answers; it rejects once the page is closed. */
  gotoHang?: boolean;
  body?: string;
  /** Chars in the job description section (default: the whole body). */
  desc?: number;
  /** The landed URL as a function of the (fake) time since goto. */
  urlAt?: (ms: number) => string;
  /** `$` throws this message at this (fake) time since goto: a JS redirect destroying the context mid-query. */
  dollarThrows?: (ms: number) => string | undefined;
  /** Where the redirect lands: the URL from the moment `$` throws. */
  redirectTo?: string;
  /** The page is closed by the time `$` throws. */
  closesOnThrow?: boolean;
  /** newPage never answers (a frozen Chrome). */
  newPageHang?: boolean;
  /** newPage fails after this many ms (a Chrome killed while it was frozen). */
  newPageFailsAfter?: number;
  /** newPage answers only after this many ms (a Chrome that froze for a while). */
  newPageAfter?: number;
  /** The renderer hangs: goto answers, every in-page query ($, evaluate) never does. */
  queriesHang?: boolean;
  /** evaluate never answers until the page closes, then fails as Playwright does (a hung settle). */
  evaluateHangsUntilClose?: boolean;
  /** innerText answers after this many ms. */
  innerTextMs?: number;
  /** page.close() lands after this many ms (Chrome takes a moment). */
  closeMs?: number;
  /** goto answers after this many ms. */
  gotoMs?: number;
  /** evaluate's answer as a function of the (fake) time since goto (default: the body's length). */
  measureAt?: (ms: number) => { length: number; descChars: number };
  /** What the anchorLinks query answers (withLinks arms); default []. */
  links?: { href: string; text: string }[];
  /** The anchorLinks query never answers (a hung renderer, mid-read). */
  linksHang?: boolean;
  /** The anchorLinks query throws this message. */
  linksThrow?: string;
  /** What the linkedinJobCards query answers (withCards arms); default []. */
  cards?: unknown[];
  /** The linkedinJobCards query throws this message. */
  cardsThrow?: string;
};
function fakeChrome(page: FakePage = {}, cookies: string[] = []) {
  const s = { launches: [] as { dir: string; o: Record<string, unknown> }[], closeHandlers: [] as (() => void)[], closed: 0, pagesClosed: 0, gotos: 0, linkQueries: 0, cardQueries: 0 };
  const hang = () => new Promise<never>(() => undefined);
  const newPage = () => {
    let current = 'about:blank';
    let redirected: string | undefined;
    let closed = false;
    let at = 0;
    let onClose = () => undefined as void;
    return {
      goto: async (url: string) => {
        s.gotos++;
        if (page.gotoError) throw new Error(page.gotoError);
        if (page.gotoMs) await new Promise((r) => setTimeout(r, page.gotoMs));
        if (page.gotoHang) await new Promise((_, reject) => (onClose = () => reject(new Error('Target page, context or browser has been closed'))));
        current = page.url ?? url;
        at = Date.now();
        return { status: () => page.status ?? 200 };
      },
      url: () => redirected ?? page.urlAt?.(Date.now() - at) ?? current,
      // The anchor-link query is identified by function identity: settle passes its own `measure`, so only
      // collectLinks' anchorLinks lands here (the existing arms never see it).
      evaluate: async (fn?: unknown) => {
        if (fn === anchorLinks) {
          s.linkQueries++;
          if (page.evaluateHangsUntilClose) return new Promise<never>((_, reject) => (onClose = () => reject(new Error('Target page, context or browser has been closed'))));
          if (page.linksThrow !== undefined) throw new Error(page.linksThrow);
          return page.linksHang === true || page.queriesHang ? hang() : (page.links ?? []);
        }
        if (fn === linkedinJobCards) {
          s.cardQueries++;
          if (page.cardsThrow !== undefined) throw new Error(page.cardsThrow);
          return page.cards ?? [];
        }
        return page.evaluateHangsUntilClose
          ? new Promise((_, reject) => (onClose = () => reject(new Error('Target page, context or browser has been closed'))))
          : page.measureAt
            ? page.measureAt(Date.now() - at)
            : (page.queriesHang ? hang() : { length: (page.body ?? LONG).length, descChars: page.desc ?? (page.body ?? LONG).length });
      },
      innerText: async () => (page.innerTextMs && (await new Promise((r) => setTimeout(r, page.innerTextMs))), page.body ?? LONG),
      $: async (sel: string) => {
        if (page.queriesHang) return hang();
        const err = page.dollarThrows?.(Date.now() - at);
        if (err) {
          redirected = page.redirectTo ?? redirected;
          closed ||= !!page.closesOnThrow;
          throw new Error(err);
        }
        return (sel.includes('password') ? page.password : page.photo) ? {} : null;
      },
      isClosed: () => closed,
      close: async () => {
        if (page.closeMs) await new Promise((r) => setTimeout(r, page.closeMs));
        closed = true;
        s.pagesClosed++;
        onClose();
      },
    };
  };
  const launch: PersistentLauncher = async (dir, o) => {
    s.launches.push({ dir, o: o as Record<string, unknown> });
    return {
      newPage: async () =>
        page.newPageFailsAfter !== undefined
          ? new Promise((_, reject) => setTimeout(() => reject(new Error('Target closed')), page.newPageFailsAfter))
          : page.newPageAfter !== undefined
            ? new Promise((r) => setTimeout(() => r(newPage()), page.newPageAfter))
            : page.newPageHang
              ? new Promise(() => undefined)
              : newPage(),
      cookies: async () => cookies.map((name) => ({ name })),
      on: (_ev: 'close', fn: () => void) => void s.closeHandlers.push(fn),
      close: async () => void s.closed++,
    } as never;
  };
  return Object.assign(s, { launch });
}
const mk = (c: { launch: PersistentLauncher }, home = '/nonexistent-never-used') =>
  new LinkedinBrowser({ home, lane: passLane(), launch: c.launch, userAgent: async () => UA });
/** Drives a promise under fake timers until it settles. */
async function drive<T>(p: Promise<T>): Promise<T> {
  let done = false;
  p.then(
    () => (done = true),
    () => (done = true),
  );
  while (!done) await vi.advanceTimersByTimeAsync(250);
  return p;
}

describe('LinkedinBrowser context', () => {
  afterEach(() => vi.useRealTimers());

  it('one launch for concurrent page()', async () => {
    const c = fakeChrome();
    const b = mk(c);
    await Promise.all([b.page(), b.page(), b.hasSession()]);
    expect(c.launches).toHaveLength(1);
  });

  it('closed context relaunches', async () => {
    const c = fakeChrome();
    const b = mk(c);
    await b.page();
    for (const fn of c.closeHandlers) fn();
    await b.page();
    expect(c.launches).toHaveLength(2);
  });

  it('launch options carry the UA override, the automation flag and the viewport; headless system Chrome at <home>/chrome-profile', async () => {
    const c = fakeChrome();
    // A clock that stands still: the launch timeout is the time left of the 60 s bound, which a real clock can shave.
    await new LinkedinBrowser({ home: '/h $|[*-x\n', lane: passLane(), launch: c.launch, userAgent: async () => UA, now: () => 1_000 }).page();
    const o = c.launches[0].o;
    expect(c.launches[0].dir).toBe(join('/h $|[*-x\n', 'chrome-profile'));
    expect(o).toMatchObject({ channel: 'chrome', headless: true, viewport: { width: 1366, height: 900 }, timeout: 60_000 });
    expect(o.args).toContain('--disable-blink-features=AutomationControlled');
    expect(o.userAgent).toBe(UA.replace('HeadlessChrome', 'Chrome'));
    expect(o.userAgent).not.toMatch(/Headless/);
  });

  it('the launch options object, exactly, for the browser every read goes through', async () => {
    const c = fakeChrome();
    await new LinkedinBrowser({ home: '/h', lane: passLane(), launch: c.launch, userAgent: async () => UA, now: () => 1_000 }).page();
    expect(c.launches[0].o).toStrictEqual({
      channel: 'chrome',
      headless: true,
      viewport: { width: 1366, height: 900 },
      userAgent: UA.replace('HeadlessChrome', 'Chrome'),
      args: ['--disable-blink-features=AutomationControlled'],
      timeout: 60_000,
    });
  });

  it('defaults unchanged: chrome-profile, offline resolves no host name, no serviceWorkers option', async () => {
    const c = fakeChrome();
    await new LinkedinBrowser({ home: '/h', lane: passLane(), launch: c.launch, userAgent: async () => UA, offline: true }).page();
    expect(c.launches[0].dir).toBe(join('/h', 'chrome-profile'));
    expect(c.launches[0].o.args).toContain('--host-resolver-rules=MAP * ~NOTFOUND');
    expect(c.launches[0].o.args).not.toContain('--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
    expect(c.launches[0].o).not.toHaveProperty('serviceWorkers');
  });

  it('hung launch fails at the 60 s bound; a launch that lands late is closed; the next call relaunches', async () => {
    vi.useFakeTimers();
    let land!: (c: unknown) => void;
    const lateCtx = { on: () => undefined, close: vi.fn(async () => undefined) };
    const launches: number[] = [];
    const b = new LinkedinBrowser({
      home: '/x',
      lane: passLane(),
      userAgent: async () => UA,
      launch: () => (launches.push(Date.now()), new Promise((r) => (land = r as never))),
    });
    let settled: unknown = 'pending';
    const p = b.page().then(
      () => (settled = 'resolved'),
      (e: Error) => (settled = e.message),
    );
    await vi.advanceTimersByTimeAsync(59_999);
    expect(settled).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(settled).toMatch(/within 60 s/);
    land(lateCtx);
    await vi.advanceTimersByTimeAsync(0);
    expect(lateCtx.close).toHaveBeenCalledOnce();
    void b.page().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(launches).toHaveLength(2);
  });

  it('a UA lookup slower than its 10 s bound never launches, even when it lands; the retry looks up again and opens one context', async () => {
    vi.useFakeTimers();
    let lookups = 0;
    let open = 0;
    let maxOpen = 0;
    const launches: number[] = [];
    const b = new LinkedinBrowser({
      home: '/x',
      lane: passLane(),
      userAgent: () => (++lookups === 1 ? new Promise((r) => setTimeout(() => r(UA), 70_000)) : Promise.resolve(UA)),
      launch: async () => {
        launches.push(Date.now());
        maxOpen = Math.max(maxOpen, ++open);
        return { on: () => undefined, newPage: async () => ({}), cookies: async () => [], close: async () => void open-- } as never;
      },
    });
    const first = b.page().then(
      () => 'resolved',
      (e: Error) => e.message,
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await first).toMatch(/user agent.*10 s/);
    expect(launches).toHaveLength(0);
    await b.page();
    await vi.advanceTimersByTimeAsync(70_000); // the abandoned lookup lands
    expect([launches.length, maxOpen, lookups]).toEqual([1, 1, 2]);
  });

  it('a failed UA lookup is retried on the next launch', async () => {
    let lookups = 0;
    const c = fakeChrome();
    const b = new LinkedinBrowser({
      home: '/x',
      lane: passLane(),
      launch: c.launch,
      userAgent: async () => (++lookups === 1 ? Promise.reject(new Error('chrome missing')) : UA),
    });
    expect(await fails(b.page())).toMatchObject({ message: 'chrome missing' });
    await b.page();
    expect([lookups, c.launches.length]).toEqual([2, 1]);
  });

  it('a launch within the bound is never closed by it', async () => {
    vi.useFakeTimers();
    const c = fakeChrome();
    const b = mk(c);
    await b.page();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(c.closed).toBe(0);
  });

  it('hasProfileDir checks <home>/chrome-profile without launching', async () => {
    const home = mkdtempSync(join(tmpdir(), 'jh-lb-dir $|[*-'));
    try {
      const launch = vi.fn<PersistentLauncher>();
      const b = mk({ launch }, home);
      expect(b.hasProfileDir()).toBe(false);
      mkdirSync(join(home, 'chrome-profile'));
      expect(b.hasProfileDir()).toBe(true);
      expect(launch).not.toHaveBeenCalled();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('hasSession is the li_at cookie', async () => {
    expect(await mk(fakeChrome({}, ['li_at', 'JSESSIONID'])).hasSession()).toBe(true);
    expect(await mk(fakeChrome({}, ['JSESSIONID', 'li_atx'])).hasSession()).toBe(false);
  });

  it('wipe closes the context and deletes <home>/chrome-profile, leaving the rest of home', async () => {
    const home = mkdtempSync(join(tmpdir(), 'jh-lb $|[*-x\n'));
    try {
      mkdirSync(join(home, 'chrome-profile', 'Default'), { recursive: true });
      writeFileSync(join(home, 'chrome-profile', 'Default', 'Cookies'), 'x');
      writeFileSync(join(home, 'keep.db'), 'x');
      const c = fakeChrome();
      const b = mk(c, home);
      await b.page();
      await b.wipe();
      expect(c.closed).toBe(1);
      expect(existsSync(join(home, 'chrome-profile'))).toBe(false);
      expect(existsSync(join(home, 'keep.db'))).toBe(true);
      await b.page();
      expect(c.launches).toHaveLength(2);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// ---- settle: fake page and clock -------------------------------------------------------------------
describe('settle (fake page, fake clock)', () => {
  const JOB = 'https://www.linkedin.com/jobs/view/123/';
  const OTHER = 'https://www.linkedin.com/in/ann/';
  /** `script(t)` gives what the page measures at fake time t; sleep advances the clock. */
  const run = (url: string, script: (t: number) => { length: number; descChars: number }, deadlineIn = 120_000) => {
    let t = 0;
    const polls: number[] = [];
    const page = { url: () => url, evaluate: async () => (polls.push(t), script(t)) } as never;
    const p = settle(page, deadlineIn, () => t, async (ms) => void (t += ms));
    return p.then(
      () => ({ t, polls, error: undefined as unknown }),
      (error: unknown) => ({ t, polls, error }),
    );
  };

  it('a closed page ends the wait with a plain message that read() keeps (no URL in it)', async () => {
    const page = { url: () => JOB, evaluate: async () => ({ length: 1, descChars: 0 }), isClosed: () => true } as never;
    // An advancing clock: without the closed check the loop runs to its cap and fails another way, never hangs.
    let t = 0;
    const e = await fails(settle(page, 120_000, () => t, async (ms) => void (t += ms)));
    expect(e).toBeInstanceOf(PlainReadError);
    expect((e as Error).message).toBe('The LinkedIn page closed while it loaded');
  });

  it('chunks 1.5 s apart -> waits until the last (then 3 s quiet)', async () => {
    const r = await run(OTHER, (t) => ({ length: 1000 + 100 * Math.min(Math.floor(t / 1500), 4), descChars: 0 }));
    expect(r.error).toBeUndefined();
    expect(r.t).toBe(6000 + 3000);
    expect(r.polls.every((p, i) => i === 0 || p - r.polls[i - 1] === 500)).toBe(true);
  });

  it('non-job page quiet 3 s -> returns', async () => {
    const r = await run(OTHER, () => ({ length: 50, descChars: 0 }));
    expect([r.t, r.error]).toEqual([3000, undefined]);
  });

  it('job page: marker in a header, description section < 400 -> waits to the cap -> too_little_text', async () => {
    const r = await run(JOB, () => ({ length: 9000, descChars: 399 }));
    expect(r.t).toBe(15_000);
    expect(r.error).toBeInstanceOf(ReaderError);
    expect(r.error).toMatchObject({ kind: 'too_little_text', ctx: { chars: 399 } });
  });

  it('job page: description section >= 400 then 1 s equal length -> returns', async () => {
    const r = await run(JOB, (t) => (t < 6000 ? { length: 2000, descChars: 0 } : { length: 14_000, descChars: 400 }));
    expect([r.t, r.error]).toEqual([7000, undefined]);
  });

  it('job page: one element changing forever but description >= 400 -> succeeds at the cap', async () => {
    const r = await run(JOB, (t) => ({ length: 14_000 + ((t / 500) % 2), descChars: 5000 }));
    expect([r.t, r.error]).toEqual([15_000, undefined]);
  });

  it('polls that throw (page mid-navigation) never count as quiet', async () => {
    let t = 0;
    const page = {
      url: () => OTHER,
      evaluate: async () => {
        throw new Error('Execution context was destroyed');
      },
    } as never;
    await settle(page, 120_000, () => t, async (ms) => void (t += ms));
    expect(t).toBe(15_000);
  });

  it('an abort between polls rejects with its reason at once', async () => {
    let t = 0;
    const ctl = new AbortController();
    const reason = new Error('superseded');
    const page = {
      url: () => JOB,
      evaluate: async () => {
        if (t === 1000) ctl.abort(reason);
        return { length: t, descChars: 0 };
      },
    } as never;
    expect(await fails(settle(page, 120_000, () => t, async (ms) => void (t += ms), ctl.signal))).toBe(reason);
    expect(t).toBe(1500);
  });

  it.each([
    ['evaluate reports the target closed', { evaluate: async () => Promise.reject(new Error('page.evaluate: Target page, context or browser has been closed')) }],
    ['the page is closed', { evaluate: async () => ({ length: 1, descChars: 0 }), isClosed: () => true }],
  ])('%s -> rejects at once, not at the cap', async (_n, over) => {
    let t = 0;
    const page = { url: () => JOB, ...over } as never;
    const e = await fails(settle(page, 120_000, () => t, async (ms) => void (t += ms)));
    expect(e).not.toBeInstanceOf(ReaderError);
    expect(t).toBe(0);
  });

  it.each([
    ['non-job, never quiet', OTHER, (t: number) => ({ length: t, descChars: 0 }), undefined],
    ['job, no description', JOB, () => ({ length: 9000, descChars: 0 }), 'too_little_text'],
  ])('cap never exceeds the 120 s deadline (%s, 5 s left)', async (_n, url, script, kind) => {
    const r = await run(url, script, 5000);
    expect(r.t).toBe(5000);
    expect((r.error as ReaderError | undefined)?.kind).toBe(kind);
  });
});

// ---- settle's in-page measure on real Chrome (no network: setContent) --------------------------------
describe('settle on real Chrome pages (setContent, no network)', { timeout: 30_000 }, () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  });
  afterAll(() => browser.close());
  const at = async (html: string, url: string) => {
    const page = await browser.newPage();
    await page.setContent(html);
    return { page, view: { url: () => url, evaluate: page.evaluate.bind(page) } as never };
  };
  const JOB = 'https://www.linkedin.com/jobs/view/1/';
  const words = (n: number) => 'word '.repeat(n / 5);

  it('marker in a header with 400+ chars of sidebar after it, empty description section -> too_little_text at the cap', async () => {
    const { page, view } = await at(`<header><h2>About the job</h2></header><aside>${words(2000)}</aside><section></section>`, JOB);
    const e = await fails(settle(view, Date.now() + 2000));
    expect(e).toMatchObject({ kind: 'too_little_text', ctx: { chars: 0 } });
    await page.close();
  });

  it('marker inside a section with a 600-char description -> returns after ~1 s', async () => {
    const { page, view } = await at(`<header>nav</header><section><h2>About the job</h2><p>${words(600)}</p></section>`, JOB);
    const t = Date.now();
    await settle(view, Date.now() + 10_000);
    expect(Date.now() - t).toBeLessThan(3000);
    await page.close();
  });

  it.each([
    ['<h2>About <span>the job</span></h2>'],
    ['<h2><span>About</span> <span>the job</span></h2>'],
    ['<div><h2>\n  About the job\n</h2></div>'],
    ['<h2>\n  <span>About</span>\n  <span>the job</span>\n</h2>'],
    ['<h2>About\n   the job</h2>'],
    ['<h2>About \t the   job</h2>'],
  ])('marker split or wrapped (%s) -> found, returns after ~1 s', async (h) => {
    const { page, view } = await at(`<aside>${words(2000)}</aside><section>${h}<p>${words(600)}</p></section>`, JOB);
    const t = Date.now();
    await settle(view, Date.now() + 10_000);
    expect(Date.now() - t).toBeLessThan(3000);
    await page.close();
  });

  it('pieces of the marker elsewhere on a big page stay cheap to measure', async () => {
    const deep = (inner: string) => '<div>'.repeat(30) + inner + '</div>'.repeat(30);
    const { page, view } = await at(deep(`<p>${words(50_000)}</p>` + '<span>the</span> <b>job</b> '.repeat(3000)), JOB);
    // The work counted in the page, not timed, so load on the machine cannot fail it: the characters each check runs a
    // regex over (replace, replaceAll and split all go through RegExp's Symbol.replace / Symbol.split), per check (one
    // tree walk each; settle may poll more than once before its cap). Measured exactly, one check: 24,686,000 with the
    // prefix check, 444,110,000 collapsing every ancestor whole; climbing unbounded took ~60 s.
    await page.evaluate(() => {
      const w = window as unknown as { scanned: number; checks: number };
      w.scanned = 0;
      w.checks = 0;
      const R = RegExp.prototype as unknown as Record<symbol, (this: RegExp, str: string, ...a: unknown[]) => unknown>;
      for (const sym of [Symbol.replace, Symbol.split]) {
        const real = R[sym];
        R[sym] = function (str, ...a) {
          w.scanned += String(str).length;
          return real.call(this, str, ...a);
        };
      }
      const walker = document.createTreeWalker.bind(document);
      document.createTreeWalker = ((...a: Parameters<typeof walker>) => (w.checks++, walker(...a))) as typeof walker;
    });
    const e = await fails(settle(view, Date.now() + 600));
    expect(e).toMatchObject({ kind: 'too_little_text', ctx: { chars: 0 } });
    const { scanned, checks } = await page.evaluate(() => {
      const w = window as unknown as { scanned: number; checks: number };
      return { scanned: w.scanned, checks: w.checks };
    });
    expect(checks).toBeGreaterThan(0);
    expect(scanned).toBeGreaterThan(0); // the count saw the check run
    expect(scanned / checks).toBeLessThan(50_000_000);
    await page.close();
  });

  it('a page closed while settling -> rejects promptly (not at the cap)', async () => {
    const page = await browser.newPage();
    await page.setContent(`<p>${words(100)}</p>`);
    const view = Object.assign(Object.create(null), { url: () => JOB, evaluate: page.evaluate.bind(page), isClosed: () => page.isClosed() });
    const t = Date.now();
    setTimeout(() => void page.close(), 700);
    const e = await fails(settle(view, Date.now() + 15_000));
    expect(e).not.toBeInstanceOf(ReaderError);
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('a context closed while settling -> rejects promptly', async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.setContent(`<p>${words(100)}</p>`);
    const t = Date.now();
    setTimeout(() => void ctx.close(), 700);
    const e = await fails(settle({ url: () => JOB, evaluate: page.evaluate.bind(page) } as never, Date.now() + 15_000));
    expect(e).not.toBeInstanceOf(ReaderError);
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('description section that is too short -> too_little_text naming its chars', async () => {
    const { page, view } = await at(`<article><h2>About the job</h2><p>${words(100)}</p></article><aside>${words(2000)}</aside>`, JOB);
    expect(await fails(settle(view, Date.now() + 1500))).toMatchObject({ kind: 'too_little_text' });
    await page.close();
  });

  it('the real launch: headless, a UA without "Headless", no webdriver flag, a desktop viewport', async () => {
    const home = mkdtempSync(join(tmpdir(), 'jh-lb-real $|[*-x\n'));
    const lb = new LinkedinBrowser({ home, lane: passLane() });
    try {
      const page = await lb.page();
      const got = await page.evaluate(() => ({ ua: navigator.userAgent, webdriver: navigator.webdriver, w: innerWidth, h: innerHeight }));
      expect(got.ua).toMatch(/ Chrome\/\d+/);
      expect(got.ua).not.toMatch(/Headless/);
      expect(got.webdriver).toBe(false);
      expect([got.w, got.h]).toEqual([1366, 900]);
      expect(existsSync(join(home, 'chrome-profile'))).toBe(true);
    } finally {
      await lb.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('equal length with changing text counts as quiet (non-job page returns after 3 s)', async () => {
    const { page, view } = await at(`<p id="x">aaaa</p><script>setInterval(() => { const x = document.getElementById('x'); x.textContent = x.textContent === 'aaaa' ? 'bbbb' : 'aaaa' }, 100)</script>`, 'https://www.linkedin.com/in/ann/');
    const t = Date.now();
    await settle(view, Date.now() + 10_000);
    expect(Date.now() - t).toBeGreaterThanOrEqual(2900);
    expect(Date.now() - t).toBeLessThan(6000);
    await page.close();
  });
});

// ---- reads: outcome callback ---------------------------------------------------------------------------
describe('LinkedinBrowser.read outcome callback (fake clock)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const JOB = 'https://www.linkedin.com/jobs/view/123/';
  const withOutcomes = (c: ReturnType<typeof fakeChrome>) => {
    const b = mk(c);
    const got: ReadOutcome[] = [];
    b.onReadOutcome = (o) => void got.push(o);
    return { b, got };
  };

  it.each([
    ['https://www.linkedin.com/authwall?trk=x', 'authwall'],
    ['https://www.linkedin.com/uas/login?x', 'login'],
    ['https://www.linkedin.com/checkpoint/challenge/abc', 'checkpoint'],
  ] as const)('wall at %s reports kind %s and the session flag', async (url, wall) => {
    for (const cookies of [['li_at'], []]) {
      const { b, got } = withOutcomes(fakeChrome({ url, body: 'sign in' }, cookies));
      expect(await fails(drive(b.read(JOB, live())))).toMatchObject({ kind: 'linkedin_login' });
      expect(got).toEqual([{ kind: 'wall', wall, session: cookies.length > 0 }]);
    }
  });

  it('a password field is a wall of kind password, on a job page too (the wall wins over the missing description)', async () => {
    for (const url of ['https://www.linkedin.com/in/ann/', JOB]) {
      const { b, got } = withOutcomes(fakeChrome({ password: true, body: 'sign in' }, ['li_at']));
      expect(await fails(drive(b.read(url, live())))).toMatchObject({ kind: 'linkedin_login' });
      expect(got).toEqual([{ kind: 'wall', wall: 'password', session: true }]);
    }
  });

  it('ok reports the session flag', async () => {
    for (const cookies of [['li_at'], []]) {
      const { b, got } = withOutcomes(fakeChrome({}, cookies));
      expect((await drive(b.read(JOB, live()))).text).toBe(LONG);
      expect(got).toEqual([{ kind: 'ok', session: cookies.length > 0 }]);
    }
  });

  it('a non-wall failure (removed, too little text, network) reports nothing', async () => {
    for (const [url, page] of [
      ['https://www.linkedin.com/in/ann/', { status: 404 }],
      ['https://www.linkedin.com/in/ann/', { body: 'tiny' }],
      ['https://www.linkedin.com/in/ann/', { gotoError: 'net::ERR_NAME_NOT_RESOLVED' }],
      [JOB, { desc: 0 }],
    ] as const) {
      const { b, got } = withOutcomes(fakeChrome(page));
      await fails(drive(b.read(url, live())));
      expect(got).toEqual([]);
    }
  });

  it('abort during the settle wait -> rejects with the reason promptly and closes the page', async () => {
    const c = fakeChrome({ desc: 0 });
    const ctl = new AbortController();
    const reason = new Error('superseded');
    const p = mk(c).read(JOB, ctl.signal);
    await vi.advanceTimersByTimeAsync(2000);
    ctl.abort(reason);
    const t = Date.now();
    expect(await fails(drive(p))).toBe(reason);
    expect(Date.now() - t).toBeLessThan(1000);
    expect(c.pagesClosed).toBeGreaterThanOrEqual(1);
  });

  it('abort while the page is still loading -> the page is closed, rejects with the reason', async () => {
    const c = fakeChrome({ gotoHang: true });
    const ctl = new AbortController();
    const reason = new Error('superseded');
    const p = mk(c).read(JOB, ctl.signal);
    await vi.advanceTimersByTimeAsync(1000);
    ctl.abort(reason);
    expect(await fails(drive(p))).toBe(reason);
    expect(c.pagesClosed).toBeGreaterThanOrEqual(1);
  });

  it('a 429 keeps its message (host and status, normal retry); a raw Playwright error keeps only its name or plain words', async () => {
    const e = await fails(drive(mk(fakeChrome({ status: 429, body: 'slow down' })).read(JOB, live())));
    expect(e).not.toBeInstanceOf(ReaderError);
    expect((e as Error).message).toBe('HTTP 429 from www.linkedin.com');
    expect((e as PlainReadError).status).toBe(429); // the still-open check rests LinkedIn on it
    const raw = await fails(drive(mk(fakeChrome({ gotoError: 'net::ERR_FAILED at https://www.linkedin.com/x?token=SECRET-QUERY' })).read(JOB, live())));
    expect((raw as Error).message).toBe("Couldn't open that link: the page could not be loaded.");
    const odd = await fails(drive(mk(fakeChrome({ gotoError: 'something odd at https://www.linkedin.com/x?token=SECRET-QUERY' })).read(JOB, live())));
    expect((odd as Error).message).toBe('LinkedIn page could not be read (Error).');
  });

  it('a 404 job page is removed at once, not held to the settle cap', async () => {
    const c = fakeChrome({ status: 404, body: 'gone' });
    const t = Date.now();
    expect(await fails(drive(mk(c).read(JOB, live())))).toMatchObject({ kind: 'removed' });
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

// ---- reads: opt-in anchor links (task 9 r1, additive) ----------------------------------------------------------
describe('LinkedinBrowser.read withLinks', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const SEARCH = 'https://www.linkedin.com/jobs/search/?keywords=engineer&f_TPR=r86400';
  const LINKS = [
    { href: 'https://www.linkedin.com/jobs/view/4012345678/', text: 'Staff Engineer' },
    { href: 'https://www.linkedin.com/company/acme/', text: 'Acme' },
  ];

  it('flag off: no anchor query runs and the result is exactly the text (the old contract, byte-identical)', async () => {
    const c = fakeChrome({ links: LINKS });
    const r = await drive(mk(c).read(SEARCH, live()));
    expect(r).toEqual({ text: LONG });
    expect(c.linkQueries).toBe(0);
  });

  it('flag on: links come back beside the text, in the page order, and exactly one query ran', async () => {
    const c = fakeChrome({ links: LINKS });
    const r = await drive(mk(c).read(SEARCH, live(), { withLinks: true }));
    expect(r).toEqual({ text: LONG, links: LINKS });
    expect(c.linkQueries).toBe(1);
  });

  it('flag on, a wall: the wall wins before the link query (no links, kind linkedin_login)', async () => {
    const c = fakeChrome({ url: 'https://www.linkedin.com/authwall?trk=x', body: 'sign in', links: LINKS }, ['li_at']);
    expect(await fails(drive(mk(c).read(SEARCH, live(), { withLinks: true })))).toMatchObject({ kind: 'linkedin_login' });
    expect(c.linkQueries).toBe(0);
  });

  it('flag on, a thin page (settle failure): the settle error wins, links never collected', async () => {
    const c = fakeChrome({ desc: 0, links: LINKS });
    expect(await fails(drive(mk(c).read('https://www.linkedin.com/jobs/view/1/', live(), { withLinks: true })))).toMatchObject({ kind: 'too_little_text' });
    expect(c.linkQueries).toBe(0);
  });

  it('flag on, the link query throws: the read fails storably (the message never echoes the error text) and the page closes', async () => {
    const c = fakeChrome({ linksThrow: 'Execution context was destroyed at https://www.linkedin.com/x?token=SECRET-QUERY' });
    const e = await fails(drive(mk(c).read(SEARCH, live(), { withLinks: true })));
    expect((e as Error).message).toBe('LinkedIn page could not be read (Error).');
    expect((e as Error).message).not.toContain('SECRET-QUERY');
    expect(c.pagesClosed).toBe(1);
  });

  it('flag on, the link query hangs: the one 140 s deadline ends the read (no new hang class), the page closes, nothing is reported', async () => {
    const c = fakeChrome({ linksHang: true });
    const { b, got } = (() => { const br = mk(c); const g: ReadOutcome[] = []; br.onReadOutcome = (o) => void g.push(o); return { b: br, got: g }; })();
    const t = Date.now();
    const e = await fails(drive(b.read(SEARCH, live(), { withLinks: true })));
    expect((e as Error).message).toBe('LinkedIn did not answer within 140 s');
    expect(Date.now() - t).toBeGreaterThanOrEqual(140_000);
    expect(c.pagesClosed).toBe(1);
    expect(got).toEqual([]); // the ok report comes after the links: a read that never answers reports nothing
  });
});

// ---- reads: opt-in job cards (withCards, additive) --------------------------------------------------------------
describe('LinkedinBrowser.read withCards', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const SEARCH = 'https://www.linkedin.com/jobs/search/?keywords=engineer&f_TPR=r86400';
  const CARDS = [{ id: '4000000001', title: 'Staff Engineer', company: 'Acme', location: 'Springfield, ST (Remote)', posted: '2 hours ago', salary: null }];

  it('flag off (and withLinks only): no card query runs and the result is exactly the text', async () => {
    const c = fakeChrome({ cards: CARDS });
    expect(await drive(mk(c).read(SEARCH, live()))).toEqual({ text: LONG });
    expect(await drive(mk(c).read(SEARCH, live(), { withLinks: true }))).toEqual({ text: LONG, links: [] });
    expect(await drive(mk(c).read(SEARCH, live(), { withCards: false }))).toEqual({ text: LONG });
    expect(c.cardQueries).toBe(0);
  });

  it('flag on: cards come back beside the text, one query, no link query', async () => {
    const c = fakeChrome({ cards: CARDS });
    expect(await drive(mk(c).read(SEARCH, live(), { withCards: true }))).toEqual({ text: LONG, cards: CARDS });
    expect(c.cardQueries).toBe(1);
    expect(c.linkQueries).toBe(0);
  });

  it('flag on with withLinks: both come back', async () => {
    const c = fakeChrome({ cards: CARDS });
    expect(await drive(mk(c).read(SEARCH, live(), { withCards: true, withLinks: true }))).toEqual({ text: LONG, links: [], cards: CARDS });
  });

  it('flag on, a wall: the wall wins before the card query', async () => {
    const c = fakeChrome({ url: 'https://www.linkedin.com/authwall?trk=x', body: 'sign in', cards: CARDS }, ['li_at']);
    expect(await fails(drive(mk(c).read(SEARCH, live(), { withCards: true })))).toMatchObject({ kind: 'linkedin_login' });
    expect(c.cardQueries).toBe(0);
  });

  it('flag on, the card query throws: the read fails storably and the page closes', async () => {
    const c = fakeChrome({ cardsThrow: 'Execution context was destroyed at https://www.linkedin.com/x?token=SECRET-QUERY' });
    const e = await fails(drive(mk(c).read(SEARCH, live(), { withCards: true })));
    expect((e as Error).message).toBe('LinkedIn page could not be read (Error).');
    expect(c.pagesClosed).toBe(1);
  });
});

// ---- check(): fake page ----------------------------------------------------------------------------------
describe('LinkedinBrowser.check', () => {
  afterEach(() => vi.useRealTimers());
  const FEED = 'https://www.linkedin.com/feed/';

  it('/feed + li_at + photo -> ok, on its own page, closed after', async () => {
    const c = fakeChrome({ url: FEED, photo: true }, ['li_at']);
    expect(await mk(c).check(live())).toEqual({ kind: 'ok' });
    expect(c.pagesClosed).toBe(1);
  });

  it.each(['https://www.linkedin.com/login?session_redirect=x', 'https://www.linkedin.com/authwall', 'https://www.linkedin.com/checkpoint/lg/login-submit'])(
    'auth path %s -> wall',
    async (url) => {
      expect(await mk(fakeChrome({ url }, ['li_at'])).check(live())).toEqual({ kind: 'wall' });
    },
  );

  it('network error -> error, reason network', async () => {
    const c = fakeChrome({ gotoError: 'net::ERR_INTERNET_DISCONNECTED' });
    expect(await mk(c).check(live())).toEqual({ kind: 'error', reason: 'network' });
    expect(c.pagesClosed).toBe(1);
  });

  it('a locked profile -> error, reason chrome_locked', async () => {
    const b = new LinkedinBrowser({
      home: '/x',
      lane: passLane(),
      userAgent: async () => UA,
      launch: () => Promise.reject(new Error('ProcessSingleton: profile in use')),
    });
    expect(await b.check(live())).toEqual({ kind: 'error', reason: 'chrome_locked' });
  });

  // F6: a Chrome that cannot start is not a network error; the cause is logged by kind and error name, never its text.
  describe('Chrome cannot start', () => {
    let warns: unknown[];
    beforeEach(() => {
      warns = [];
      vi.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void warns.push(m));
    });
    afterEach(() => vi.restoreAllMocks());
    const failing = (launch: PersistentLauncher, userAgent = async () => UA) => new LinkedinBrowser({ home: '/x', lane: passLane(), userAgent, launch });

    it.each([
      ['not installed', () => Promise.reject(new Error("browserType.launchPersistentContext: Executable doesn't exist at /secret path/chrome")), 'not-installed', 'Error'],
      ['no such distribution', () => Promise.reject(new Error('Chromium distribution \'chrome\' is not found at /opt/google/chrome/chrome')), 'not-installed', 'Error'],
      ['any other launch error', () => Promise.reject(new TypeError('spawn EACCES /secret path')), 'other', 'TypeError'],
    ] as const)('%s -> error, reason chrome_start; logged by cause and error name only', async (_n, launch, cause, error) => {
      expect(await failing(launch).check(live())).toEqual({ kind: 'error', reason: 'chrome_start' });
      expect(warns).toEqual([{ event: 'chrome-launch', outcome: 'failed', cause, error }]);
      expect(JSON.stringify(warns)).not.toMatch(/secret/);
    });

    it('a real Playwright launch of a Chrome that is not there -> chrome_start, cause not-installed', async () => {
      const home = mkdtempSync(join(tmpdir(), 'jh-nochrome $|[*-'));
      try {
        // The profile goes to the temp home, never the browser's /x.
        const b = failing((_dir, o) =>
          chromium.launchPersistentContext(join(home, 'profile'), { ...o, channel: undefined, executablePath: join(home, 'no-chrome'), args: [...(o?.args ?? []), '--host-resolver-rules=MAP * ~NOTFOUND'] }),
        );
        expect(await b.check(live())).toEqual({ kind: 'error', reason: 'chrome_start' });
        expect(warns).toEqual([{ event: 'chrome-launch', outcome: 'failed', cause: 'not-installed', error: 'Error' }]);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });

    it('a UA lookup that fails -> chrome_start (cause other)', async () => {
      const b = failing(fakeChrome().launch, () => Promise.reject(new Error('no chrome')));
      expect(await b.check(live())).toEqual({ kind: 'error', reason: 'chrome_start' });
      expect(warns).toEqual([{ event: 'chrome-launch', outcome: 'failed', cause: 'other', error: 'Error' }]);
    });

    it('a launch past its 60 s bound -> chrome_start (cause timed-out), at 60 s', async () => {
      vi.useFakeTimers();
      try {
        const r = failing(() => new Promise(() => undefined)).check(live());
        expect(await drive(r)).toEqual({ kind: 'error', reason: 'chrome_start' });
        expect(warns).toEqual([{ event: 'chrome-launch', outcome: 'failed', cause: 'timed-out', error: 'Error' }]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a locked profile stays chrome_locked, logged as cause locked', async () => {
      expect(await failing(() => Promise.reject(new Error('ProcessSingleton: profile in use'))).check(live())).toEqual({ kind: 'error', reason: 'chrome_locked' });
      expect(warns).toEqual([{ event: 'chrome-launch', outcome: 'failed', cause: 'locked', error: 'Error' }]);
    });

    it('a Chrome that cannot start is never blamed on the link, even when its text reads like a closed browser', async () => {
      const e = await fails(failing(() => Promise.reject(new Error('browserType.launchPersistentContext: Target page, context or browser has been closed'))).read('https://www.linkedin.com/jobs/view/1/', live()));
      expect((e as Error).message).toBe("Couldn't start Chrome to read that link.");
    });

    it('a read whose Chrome cannot start says so in plain words, with none of Chrome\'s text (I13)', async () => {
      const e = await fails(failing(() => Promise.reject(new Error("Executable doesn't exist at /secret path"))).read('https://www.linkedin.com/jobs/view/1/', live()));
      expect((e as Error).message).toBe("Couldn't start Chrome to read that link.");
    });
  });

  it('/feed + li_at, no photo -> ok only after 5 s on the feed', async () => {
    vi.useFakeTimers();
    const b = mk(fakeChrome({ url: FEED }, ['li_at']));
    const t = Date.now();
    expect(await drive(b.check(live()))).toEqual({ kind: 'ok' });
    expect(Date.now() - t).toBeGreaterThanOrEqual(5000);
  });

  it('the 5 s count starts on arrival at the feed, not at load, and the window runs from there', async () => {
    vi.useFakeTimers();
    const urlAt = (ms: number) => (ms < 4000 ? 'https://www.linkedin.com/' : FEED);
    const t = Date.now();
    expect(await drive(mk(fakeChrome({ urlAt }, ['li_at'])).check(live()))).toEqual({ kind: 'ok' });
    expect(Date.now() - t).toBeGreaterThanOrEqual(4000 + 5000);
  });

  it('never reaching the feed -> error, reason unknown, about 5 s after load', async () => {
    vi.useFakeTimers();
    const t = Date.now();
    expect(await drive(mk(fakeChrome({ url: 'https://www.linkedin.com/' }, ['li_at'])).check(live()))).toEqual({ kind: 'error', reason: 'unknown' });
    expect(Date.now() - t).toBeLessThan(8000);
  });

  it('/feed without li_at and no wall -> error (unknown keeps the state)', async () => {
    vi.useFakeTimers();
    expect(await drive(mk(fakeChrome({ url: FEED, photo: true })).check(live()))).toEqual({ kind: 'error', reason: 'unknown' });
  });

  it('a password field on a non-auth path (a sign-in form on the page) -> wall at once', async () => {
    vi.useFakeTimers();
    const t = Date.now();
    expect(await drive(mk(fakeChrome({ url: 'https://www.linkedin.com/', password: true }, ['li_at'])).check(live()))).toEqual({ kind: 'wall' });
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('abort rejects with its reason', async () => {
    const ctl = new AbortController();
    const reason = new Error('cancelled');
    ctl.abort(reason);
    expect(await fails(mk(fakeChrome({ url: FEED, photo: true }, ['li_at'])).check(ctl.signal))).toBe(reason);
  });
  const DESTROYED = 'page.$: Execution context was destroyed, most likely because of a navigation';

  it('a JS redirect after load to /authwall (the query in flight is destroyed) -> wall on the next tick, not network', async () => {
    vi.useFakeTimers();
    const c = fakeChrome({ url: FEED, dollarThrows: (ms) => (ms < 1 ? DESTROYED : undefined), redirectTo: 'https://www.linkedin.com/authwall?x=1' }, ['li_at']);
    expect(await drive(mk(c).check(live()))).toEqual({ kind: 'wall' });
    expect(c.pagesClosed).toBe(1);
  });

  it('every query destroyed until the window ends, still on /feed -> error unknown (keeps state), not network', async () => {
    vi.useFakeTimers();
    const t = Date.now();
    expect(await drive(mk(fakeChrome({ url: FEED, dollarThrows: () => DESTROYED }, ['li_at'])).check(live()))).toEqual({ kind: 'error', reason: 'unknown' });
    expect(Date.now() - t).toBeLessThan(8000);
  });

  it('the window ends on a destroyed query whose redirect landed on a wall path -> wall, from the final URL', async () => {
    vi.useFakeTimers();
    const c = fakeChrome({ url: FEED, dollarThrows: (ms) => (ms >= 5000 ? DESTROYED : undefined), redirectTo: 'https://www.linkedin.com/login?r=1' });
    expect(await drive(mk(c).check(live()))).toEqual({ kind: 'wall' });
  });

  it('a destroyed query on a page that has closed -> network (no retry on a dead page)', async () => {
    vi.useFakeTimers();
    const c = fakeChrome({ url: FEED, dollarThrows: () => DESTROYED, closesOnThrow: true }, ['li_at']);
    const t = Date.now();
    expect(await drive(mk(c).check(live()))).toEqual({ kind: 'error', reason: 'network' });
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('any other query error -> network at once', async () => {
    vi.useFakeTimers();
    const t = Date.now();
    expect(await drive(mk(fakeChrome({ url: FEED, dollarThrows: () => 'page.$: Protocol error (DOM.querySelector): boom' }, ['li_at'])).check(live()))).toEqual({ kind: 'error', reason: 'network' });
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

// ---- a wedged cookie store (Chrome hung) never holds a lane holder past the bound, and never past an abort ----------
describe('LinkedinBrowser with a wedged cookie store', () => {
  afterEach(() => vi.useRealTimers());
  const FEED = 'https://www.linkedin.com/feed/';
  /** A context whose cookie reads hang (all, or after the first `answered`), counting the reads. */
  function wedged(answered = 0, page: FakePage = { url: FEED }) {
    const c = fakeChrome(page, ['li_at']);
    let reads = 0;
    const inner = c.launch;
    const launch: PersistentLauncher = async (dir, o) => {
      const ctx = (await inner(dir, o)) as unknown as { cookies: (u: string) => Promise<unknown> };
      const real = ctx.cookies;
      ctx.cookies = (u) => (++reads <= answered ? real(u) : new Promise(() => undefined));
      return ctx as never;
    };
    return Object.assign(c, { launch, reads: () => reads });
  }
  const timing = <T>(p: Promise<T>) => {
    let at: number | undefined;
    const t0 = Date.now();
    void p.then(
      () => (at = Date.now() - t0),
      () => (at = Date.now() - t0),
    );
    return () => at;
  };

  // N2: the outer deadline's slack is sized for the steps after the settle, the slowest being this 5 s cookie bound.
  it('a page loaded at 119.9 s that never goes quiet, on a wedged cookie store: its text (session false at 5 s), not a deadline', async () => {
    vi.useFakeTimers();
    const lane = new LinkedinLane();
    vi.spyOn(lane, 'waitMs').mockReturnValue(0);
    const url = 'https://www.linkedin.com/in/someone/';
    const c = wedged(0, { url, gotoMs: 119_900, measureAt: (t) => ({ length: 2000 + (Math.floor(t / 500) % 2), descChars: 0 }) });
    const b = new LinkedinBrowser({ home: '/nonexistent-never-used', lane, launch: c.launch, userAgent: async () => UA });
    const outcomes: ReadOutcome[] = [];
    b.onReadOutcome = (o) => void outcomes.push(o);
    const out = await drive(b.read(url, live()));
    expect([out.text.length, outcomes]).toEqual([2000, [{ kind: 'ok', session: false }]]);
  });

  it('hasSession answers false at 5 s, not before', async () => {
    vi.useFakeTimers();
    const b = mk(wedged(1));
    await b.context();
    const p = b.hasSession();
    const done = timing(p);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(done()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toBe(false);
    expect(done()).toBe(5_000);
  });

  it('hasSession aborted while Chrome starts never reads the cookie store (sessionOf guard)', async () => {
    const c = fakeChrome({}, ['li_at']);
    let reads = 0;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const launch: PersistentLauncher = async (dir, o) => {
      await held;
      const ctx = (await c.launch(dir, o)) as unknown as { cookies: (u: string) => Promise<unknown> };
      const real = ctx.cookies.bind(ctx);
      ctx.cookies = (u) => (reads++, real(u));
      return ctx as never;
    };
    const b = new LinkedinBrowser({ home: '/nonexistent-never-used', lane: passLane(), launch, userAgent: async () => UA });
    const ctl = new AbortController();
    const reason = new Error('stop');
    const p = fails(b.hasSession(ctl.signal)); // passes hasSession's own check, then waits on the launch
    await new Promise((r) => setTimeout(r, 0));
    ctl.abort(reason);
    release();
    expect(await p).toBe(reason);
    await new Promise((r) => setTimeout(r, 10));
    expect(reads).toBe(1); // the launch's own session log line only
  });

  it('a read that answers inside the bound keeps its answer and leaves no timer', async () => {
    vi.useFakeTimers();
    const b = mk(fakeChrome({}, ['li_at']));
    await b.context();
    expect(await b.hasSession()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hasSession aborts at once with the reason', async () => {
    vi.useFakeTimers();
    const b = mk(wedged(1));
    await b.context();
    const ctl = new AbortController();
    const p = b.hasSession(ctl.signal);
    const err = fails(p);
    await vi.advanceTimersByTimeAsync(100);
    const reason = new Error('stop');
    ctl.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect(await err).toBe(reason);
  });

  it('check honours an abort while the launch\'s own cookie read hangs (the launch never waits on it)', async () => {
    vi.useFakeTimers();
    const c = wedged(0);
    const ctl = new AbortController();
    const err = fails(mk(c).check(ctl.signal));
    await vi.advanceTimersByTimeAsync(1_000);
    const reason = new Error('shutting down');
    ctl.abort(reason);
    await vi.advanceTimersByTimeAsync(10);
    expect(await err).toBe(reason);
  });

  it('check: abort while goto is in flight rejects at once', async () => {
    vi.useFakeTimers();
    const c = fakeChrome({ gotoHang: true }, ['li_at']);
    const ctl = new AbortController();
    const err = fails(mk(c).check(ctl.signal));
    await vi.advanceTimersByTimeAsync(100);
    const reason = new Error('shutting down');
    ctl.abort(reason);
    await vi.advanceTimersByTimeAsync(10);
    let settled = false;
    void err.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    expect(await err).toBe(reason);
  });

  it('check: abort while goto is in flight closes its page at once (a frozen goto never holds it open)', async () => {
    vi.useFakeTimers();
    const c = fakeChrome({ gotoHang: true }, ['li_at']);
    const ctl = new AbortController();
    const err = fails(mk(c).check(ctl.signal));
    await vi.advanceTimersByTimeAsync(100);
    expect(c.pagesClosed).toBe(0);
    ctl.abort(new Error('shutting down'));
    await vi.advanceTimersByTimeAsync(10);
    expect(c.pagesClosed).toBeGreaterThanOrEqual(1);
    await err;
  });

  it('check: an abort in the wait between polls ends that wait too (no poll timer left running)', async () => {
    vi.useFakeTimers();
    const c = fakeChrome({ url: 'https://www.linkedin.com/' }, ['li_at']);
    const ctl = new AbortController();
    const err = fails(mk(c).check(ctl.signal));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(vi.getTimerCount()).toBe(2); // the 2 s poll wait and the check's 30 s deadline
    ctl.abort(new Error('shutting down'));
    await vi.advanceTimersByTimeAsync(0);
    await err;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('check on a wedged cookie store settles (unknown, keeps state) instead of hanging', async () => {
    vi.useFakeTimers();
    const c = wedged(0);
    const p = mk(c).check(live());
    const done = timing(p);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await p).toEqual({ kind: 'error', reason: 'unknown' });
    // Worst case: the first tick's read (5 s), one poll wait (2 s), the next tick's read (5 s).
    expect(done()).toBeLessThanOrEqual(12_000);
    expect(c.pagesClosed).toBe(1);
  });

  it.each([
    ['while a cookie read hangs', 1, 100],
    ['in the wait between polls', Infinity, 1_000],
  ])('check honours an abort %s: rejects with the reason at once and closes its page', async (_n, answered, at) => {
    vi.useFakeTimers();
    const c = wedged(answered, { url: 'https://www.linkedin.com/' });
    const ctl = new AbortController();
    const p = mk(c).check(ctl.signal);
    const err = fails(p);
    await vi.advanceTimersByTimeAsync(at);
    const reason = new Error('shutting down');
    ctl.abort(reason);
    await vi.advanceTimersByTimeAsync(10);
    expect(await err).toBe(reason);
    expect(c.pagesClosed).toBeGreaterThanOrEqual(1);
  });
});

// ---- close: bounded; a frozen Chrome is killed, found by its own lock on this profile ------------------------------
describe('close of a Chrome that never closes', () => {
  afterEach(() => vi.useRealTimers());
  const hung = () => {
    const c = fakeChrome();
    const inner = c.launch;
    const launch: PersistentLauncher = async (dir, o) => Object.assign(await inner(dir, o), { close: () => new Promise(() => undefined) });
    return { launch };
  };
  it('ends at 10 s, not before; with no lock it kills nothing', async () => {
    vi.useFakeTimers();
    const kill = vi.spyOn(process, 'kill');
    const b = mk(hung());
    await b.page();
    let done = false;
    void b.close().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(kill).not.toHaveBeenCalled();
    kill.mockRestore();
  });

  it('a Chrome that closes leaves no timer and is never killed', async () => {
    vi.useFakeTimers();
    const kill = vi.spyOn(process, 'kill');
    const b = mk(fakeChrome());
    await b.page();
    await b.close();
    expect(vi.getTimerCount()).toBe(0);
    expect(kill).not.toHaveBeenCalled();
    kill.mockRestore();
  });

  /** A stand-in Chrome for `dir`: a real process (its own group leader when `detached`) with a child in its group. */
  /**
   * A temp home for one test, with every stand-in process started in it: killed and deleted when the test finishes,
   * however it ends (a timed-out test never reaches its own finally).
   */
  const kills = new Map<string, number[]>();
  const killHome = () => {
    const home = mkdtempSync(join(tmpdir(), 'jh-kill $|[*-x'));
    kills.set(home, []);
    onTestFinished(() => {
      for (const pid of kills.get(home) ?? []) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
      kills.delete(home);
      rmSync(home, { recursive: true, force: true });
    });
    return home;
  };
  const standIn = async (dir: string, detached: boolean) => {
    const kidFile = join(dir, '..', 'kid');
    const p = spawn('bash', ['-c', `sleep 60 & echo $! > "$1"; wait`, `--user-data-dir=${dir}`, kidFile], { stdio: 'ignore', detached });
    const exited = new Promise<string | null>((r) => p.on('exit', (_c, sig) => r(sig)));
    const pids = kills.get(join(dir, '..'));
    pids?.push(detached ? -p.pid! : p.pid!);
    // The shell makes the file first and writes the pid a moment later. Read in between it is empty, so 0, and a kill of 0 is
    // a kill of this whole test run.
    let kid = 0;
    for (const t0 = Date.now(); !validPid(kid); await new Promise((r) => setTimeout(r, 20))) {
      if (Date.now() - t0 > 5_000) throw new Error('the stand-in wrote no pid');
      kid = existsSync(kidFile) ? Number(/^(\d+)\n/.exec(readFileSync(kidFile, 'utf8'))?.[1]) : 0;
    }
    pids?.push(kid);
    return { p, exited, kid };
  };
  const isRunning = (pid: number) => {
    try {
      return !readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].startsWith('Z');
    } catch {
      return false;
    }
  };
  /** Launches (the lock is in place by then), optionally repoints the lock, and closes past the 10 s bound. */
  const closePastBound = async (home: string, after?: () => void) => {
    const b = new LinkedinBrowser({ home, lane: passLane(), launch: hung().launch, userAgent: async () => UA });
    await b.page();
    after?.();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const closing = b.close();
    await vi.advanceTimersByTimeAsync(10_000);
    for (let i = 0; i < 60; i++) await vi.advanceTimersByTimeAsync(20);
    await closing;
    vi.useRealTimers();
  };

  it('at the bound it SIGKILLs the whole process group of the Chrome it launched (its helpers too), and waits for it', async () => {
    const home = killHome();
    const dir = join(home, 'chrome-profile');
    mkdirSync(dir);
    const c = await standIn(dir, true);
    try {
      symlinkSync(`${hostname()}-${c.p.pid}`, join(dir, 'SingletonLock'));
      await closePastBound(home);
      // close()'s 1 s wait for the leader ran on fake timers (no real time), so give the killed group up to 2 s of real
      // time to exit. In production that wait is real: a probe saw no helper outlive its leader (0/300, idle and loaded).
      for (const t0 = Date.now(); Date.now() - t0 < 2_000 && (isRunning(c.p.pid!) || isRunning(c.kid)); ) await new Promise((r) => setTimeout(r, 20));
      expect(isRunning(c.p.pid!)).toBe(false);
      expect(isRunning(c.kid)).toBe(false);
      expect(await c.exited).toBe('SIGKILL');
    } finally {
      for (const pid of [-c.p.pid!, c.kid]) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('a lock naming a process that leads no group of its own: only that pid is killed, never its group', async () => {
    const home = killHome();
    const dir = join(home, 'chrome-profile');
    mkdirSync(dir);
    const c = await standIn(dir, false); // in this test runner's own group
    try {
      symlinkSync(`${hostname()}-${c.p.pid}`, join(dir, 'SingletonLock'));
      await closePastBound(home);
      for (const t0 = Date.now(); Date.now() - t0 < 2_000 && isRunning(c.p.pid!); ) await new Promise((r) => setTimeout(r, 20)); // real time, as above
      expect(isRunning(c.p.pid!)).toBe(false);
      expect(isRunning(c.kid)).toBe(true); // the group (this test runner's) was not signalled
    } finally {
      for (const pid of [c.p.pid!, c.kid]) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('close during a launch still in flight (40 s): waits for it, then closes that Chrome (killing its group past the bound)', async () => {
    const home = killHome();
    const dir = join(home, 'chrome-profile');
    mkdirSync(dir);
    const c = await standIn(dir, true);
    try {
      symlinkSync(`${hostname()}-${c.p.pid}`, join(dir, 'SingletonLock'));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const inner = hung().launch;
      const b = new LinkedinBrowser({ home, lane: passLane(), launch: async (d, o) => (await new Promise((r) => setTimeout(r, 40_000)), inner(d, o)), userAgent: async () => UA });
      void b.context().catch(() => undefined);
      await vi.advanceTimersByTimeAsync(1_000);
      let done = false;
      void b.close().then(() => (done = true));
      await vi.advanceTimersByTimeAsync(38_000); // 39 s: launch still in flight, close waits for it
      expect([done, isRunning(c.p.pid!)]).toEqual([false, true]);
      await vi.advanceTimersByTimeAsync(1_000 + 10_000); // launch lands at 40 s; its close hangs past the 10 s bound
      for (let i = 0; i < 60 && !done; i++) await vi.advanceTimersByTimeAsync(20);
      vi.useRealTimers();
      for (let i = 0; i < 50 && isRunning(c.kid); i++) await new Promise((r) => setTimeout(r, 20)); // signal delivery
      expect([done, isRunning(c.p.pid!), isRunning(c.kid)]).toEqual([true, false, false]);
    } finally {
      vi.useRealTimers();
      for (const pid of [-c.p.pid!, c.kid]) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('a second close while the first waits for a launch in flight waits for it too (shutdown during a slow Log out)', async () => {
    vi.useFakeTimers();
    const c = fakeChrome();
    const inner = c.launch;
    const b = new LinkedinBrowser({ home: '/nonexistent-never-used', lane: passLane(), launch: async (d, o) => (await new Promise((r) => setTimeout(r, 40_000)), inner(d, o)), userAgent: async () => UA });
    void b.context().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    let first = false;
    let second = false;
    void b.close().then(() => (first = true));
    await vi.advanceTimersByTimeAsync(14_000);
    void b.close().then(() => (second = true));
    await vi.advanceTimersByTimeAsync(24_000); // 39 s
    expect([first, second, c.closed]).toEqual([false, false, 0]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect([first, second, c.closed]).toEqual([true, true, 1]);
    await b.close(); // nothing left to close: returns at once
  });

  it('a close of a relaunched context still waits for the previous context\'s slow close (a wipe never runs beside it)', async () => {
    vi.useFakeTimers();
    let n = 0;
    const closedAt: Record<number, number> = {};
    const launch: PersistentLauncher = async () => {
      const id = ++n;
      // The first Chrome takes 3 s to close; the relaunched one closes at once.
      return { newPage: async () => ({}), cookies: async () => [], on: () => undefined, close: () => new Promise<void>((r) => setTimeout(() => ((closedAt[id] = Date.now()), r()), id === 1 ? 3_000 : 0)) } as never;
    };
    const b = new LinkedinBrowser({ home: '/nonexistent-never-used', lane: passLane(), launch, userAgent: async () => UA });
    await b.context();
    const t0 = Date.now();
    void b.close();
    await b.context(); // relaunched while the first still closes
    let second = false;
    void b.close().then(() => (second = true));
    await vi.advanceTimersByTimeAsync(2_999);
    expect(second).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(second).toBe(true);
    expect([n, closedAt[1] - t0]).toEqual([2, 3_000]);
  });

  it('the launcher gets the time left of the 60 s bound as its own timeout', async () => {
    vi.useFakeTimers();
    const c = fakeChrome();
    const b = new LinkedinBrowser({ home: '/x', lane: passLane(), launch: c.launch, userAgent: () => new Promise((r) => setTimeout(() => r(UA), 5_000)) });
    const p = b.context();
    await vi.advanceTimersByTimeAsync(5_000);
    await p;
    expect(c.launches[0].o.timeout).toBe(55_000);
  });

  it('close during a launch that then fails: returns once it fails, kills nothing', async () => {
    vi.useFakeTimers();
    const kill = vi.spyOn(process, 'kill');
    const b = new LinkedinBrowser({ home: '/nonexistent-never-used', lane: passLane(), launch: () => new Promise((_, rej) => setTimeout(() => rej(new Error('no chrome')), 5_000)), userAgent: async () => UA });
    void b.context().catch(() => undefined);
    let done = false;
    void b.close().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(kill).not.toHaveBeenCalled();
    kill.mockRestore();
  });

  it('a lock that names another verified Chrome than the one launched here: nothing is killed', async () => {
    const home = killHome();
    const dir = join(home, 'chrome-profile');
    mkdirSync(dir);
    const first = await standIn(dir, true);
    const second = await standIn(dir, true);
    try {
      symlinkSync(`${hostname()}-${first.p.pid}`, join(dir, 'SingletonLock'));
      await closePastBound(home, () => {
        rmSync(join(dir, 'SingletonLock'));
        symlinkSync(`${hostname()}-${second.p.pid}`, join(dir, 'SingletonLock'));
      });
      expect([isRunning(first.p.pid!), isRunning(second.p.pid!), isRunning(second.kid)]).toEqual([true, true, true]);
    } finally {
      for (const c of [first, second]) for (const pid of [-c.p.pid!, c.kid]) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('the UA lookup is bounded', () => {
  afterEach(() => vi.useRealTimers());
  it('a lookup that never answers fails the launch at 10 s and the next launch looks it up again', async () => {
    vi.useFakeTimers();
    let lookups = 0;
    const c = fakeChrome();
    const b = new LinkedinBrowser({ home: '/x', lane: passLane(), launch: c.launch, userAgent: () => (++lookups === 1 ? new Promise(() => undefined) : Promise.resolve(UA)) });
    const first = fails(b.context());
    await vi.advanceTimersByTimeAsync(9_999);
    expect(c.launches).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await first).toMatchObject({ message: expect.stringMatching(/user agent.*10 s/) });
    await b.context();
    expect([lookups, c.launches.length]).toEqual([2, 1]);
  });

  it('the real lookup closes its throwaway Chrome when it gives up, and when it succeeds', async () => {
    vi.useFakeTimers();
    let closes = 0;
    const browser = (page: unknown) => ({ newPage: async () => page, close: async () => void closes++ });
    const launch = vi.spyOn(chromium, 'launch')
      .mockResolvedValueOnce(browser({ evaluate: () => new Promise(() => undefined) }) as never)
      .mockResolvedValueOnce(browser({ evaluate: async () => UA }) as never);
    const b = new LinkedinBrowser({ home: '/x', lane: passLane(), launch: fakeChrome().launch });
    const first = fails(b.context());
    await vi.advanceTimersByTimeAsync(10_000);
    await first;
    expect(closes).toBe(1);
    await b.context();
    expect([launch.mock.calls.length, closes]).toEqual([2, 2]);
    launch.mockRestore();
  });
});

describe('a Chrome that never opens a page (frozen)', () => {
  afterEach(() => vi.useRealTimers());
  it.each([
    ['check', (b: LinkedinBrowser, s: AbortSignal) => b.check(s)],
    ['read', (b: LinkedinBrowser, s: AbortSignal) => b.read('https://www.linkedin.com/jobs/view/1/', s)],
  ] as const)('%s: an abort rejects with its reason at once, and the lane frees', async (_n, call) => {
    vi.useFakeTimers();
    const lane = new LinkedinLane();
    vi.spyOn(lane, 'waitMs').mockReturnValue(0);
    const b = new LinkedinBrowser({ home: '/nonexistent-never-used', lane, launch: fakeChrome({ newPageHang: true }).launch, userAgent: async () => UA });
    const ctl = new AbortController();
    const err = fails(call(b, ctl.signal));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(lane.busy).toBe(true);
    const reason = new Error('shutting down');
    ctl.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect(await err).toBe(reason);
    expect(lane.busy).toBe(false);
  });
});

// F1: nothing aborts a pipeline read or Check now on a hung Chrome (their signals end only on supersede or shutdown), so
// each holds the lane under one deadline of its own: read 140 s, check 30 s past the launch (bounded at 60 s by itself).
describe('one deadline per read and check: a hung Chrome never holds the lane', () => {
  afterEach(() => vi.useRealTimers());
  const JOB = 'https://www.linkedin.com/jobs/view/1/';
  const run = (page: FakePage) => {
    const lane = new LinkedinLane();
    vi.spyOn(lane, 'waitMs').mockReturnValue(0);
    const c = fakeChrome(page, ['li_at']);
    return { c, lane, b: new LinkedinBrowser({ home: '/nonexistent-never-used', lane, launch: c.launch, userAgent: async () => UA }) };
  };
  /** Settles `p` into a readable state without awaiting it. */
  const track = <T,>(p: Promise<T>) => {
    const st: { done: boolean; value?: T; error?: unknown } = { done: false };
    p.then((value) => Object.assign(st, { done: true, value }), (error: unknown) => Object.assign(st, { done: true, error }));
    return st;
  };
  const granted = (lane: LinkedinLane) => track(lane.acquire('logout', live()));

  it.each([
    ['newPage never answers (frozen)', { newPageHang: true }],
    ['the renderer hangs: goto answers, $ and evaluate never do', { queriesHang: true, url: JOB }],
  ] as const)('read, %s: a plain read failure at 140 s, not before; the lane frees for Log out', async (_n, page) => {
    vi.useFakeTimers();
    const { b, lane } = run(page);
    const r = track(b.read(JOB, live()));
    const logout = granted(lane);
    await vi.advanceTimersByTimeAsync(139_900);
    expect([r.done, logout.done]).toEqual([false, false]);
    await vi.advanceTimersByTimeAsync(100);
    expect(r.error).toBeInstanceOf(PlainReadError);
    expect((r.error as Error).message).toBe('LinkedIn did not answer within 140 s');
    expect(logout.done).toBe(true);
  });

  it.each([
    ['newPage never answers (frozen)', { newPageHang: true }],
    ['the renderer hangs: goto answers, $ and evaluate never do', { queriesHang: true, url: 'https://www.linkedin.com/feed/' }],
  ] as const)('check, %s: could not tell (unknown) at 30 s, not before; the lane frees for Log out', async (_n, page) => {
    vi.useFakeTimers();
    const { b, lane } = run(page);
    const r = track(b.check(live()));
    const logout = granted(lane);
    await vi.advanceTimersByTimeAsync(29_900);
    expect([r.done, logout.done]).toEqual([false, false]);
    await vi.advanceTimersByTimeAsync(100);
    expect(r.value).toEqual({ kind: 'error', reason: 'unknown' });
    expect(logout.done).toBe(true);
  });

  it.each([
    ['read', (b: LinkedinBrowser) => b.read(JOB, live()), 140_000],
    ['check', (b: LinkedinBrowser) => b.check(live()), 30_000],
  ] as const)('%s on a hung renderer: the page it opened is closed at the deadline', async (_n, call, ms) => {
    vi.useFakeTimers();
    const { b, c } = run({ queriesHang: true, url: JOB });
    const r = track<unknown>(call(b));
    await vi.advanceTimersByTimeAsync(ms - 100);
    expect(c.pagesClosed).toBe(0);
    await vi.advanceTimersByTimeAsync(100);
    expect([r.done, c.pagesClosed]).toEqual([true, 1]);
  });

  it.each([
    ['read', (b: LinkedinBrowser) => b.read(JOB, live()), 140_000],
    ['check', (b: LinkedinBrowser) => b.check(live()), 30_000],
  ] as const)('%s: a page that opens after the deadline is closed and never navigates (the lane has moved on)', async (_n, call, ms) => {
    vi.useFakeTimers();
    const { b, c, lane } = run({ newPageAfter: ms + 5_000, url: JOB });
    const r = track<unknown>(call(b));
    await vi.advanceTimersByTimeAsync(ms);
    expect(r.done).toBe(true);
    const next = lane.hold('next holder');
    await vi.advanceTimersByTimeAsync(10_000);
    expect([c.gotos, c.pagesClosed]).toEqual([0, 1]);
    next();
  });

  // N1: the abandoned body runs on. On a login page its wall check touches no page, so it reaches the session read: that
  // must never start Chrome again (Log out / Remove may have just wiped the profile) nor report a late outcome.
  it.each([
    ['read on a login page', (b: LinkedinBrowser) => b.read('https://www.linkedin.com/login', live()), 140_000],
    ['read on a job page', (b: LinkedinBrowser) => b.read(JOB, live()), 140_000],
    ['read whose text answers 1 s past the deadline (the ok path)', (b: LinkedinBrowser) => b.read('https://www.linkedin.com/feed/', live()), 140_000],
    ['check', (b: LinkedinBrowser) => b.check(live()), 30_000],
  ] as const)('%s past its deadline, Chrome closed by a wipe: the abandoned body never starts Chrome or reports', async (_n, call, ms) => {
    vi.useFakeTimers();
    const okPath = _n.includes('ok path');
    const { b, c } = run(
      okPath
        ? { closeMs: 500, innerTextMs: 141_000, url: 'https://www.linkedin.com/feed/' }
        : { closeMs: 500, evaluateHangsUntilClose: true, queriesHang: _n === 'check', url: _n === 'read on a job page' ? JOB : 'https://www.linkedin.com/login' },
    );
    const outcomes: ReadOutcome[] = [];
    b.onReadOutcome = (o) => void outcomes.push(o);
    const r = track<unknown>(call(b));
    await vi.advanceTimersByTimeAsync(ms);
    expect(r.done).toBe(true);
    await b.close(); // Log out / Remove took the lane at the deadline
    await vi.advanceTimersByTimeAsync(20_000);
    expect({ launches: c.launches.length, outcomes }).toEqual({ launches: 1, outcomes: [] });
  });

  it('hasSession with an aborted signal rejects with its reason and starts no Chrome', async () => {
    const c = fakeChrome({}, ['li_at']);
    const ctl = new AbortController();
    const reason = new Error('gone');
    ctl.abort(reason);
    expect(await fails(mk(c).hasSession(ctl.signal))).toBe(reason);
    expect(c.launches).toHaveLength(0);
  });

  // N2: the outer deadline leaves room past the read's own 120 s (goto and settle are cut there), so a slow page still
  // ends by the settle rule (I8): text at the cap, or too_little_text for a job page without its description.
  it.each([
    ['a page that never goes quiet, loaded at 110 s: its text at the cap', 'https://www.linkedin.com/in/someone/', (t: number) => ({ length: 2000 + (Math.floor(t / 500) % 2), descChars: 0 }), 'text'],
    ['a job page without its description, loaded at 110 s: too_little_text', JOB, () => ({ length: 2000, descChars: 0 }), 'too_little_text'],
    ['a page that never goes quiet, loaded at 119.9 s: its text', 'https://www.linkedin.com/in/someone/', (t: number) => ({ length: 2000 + (Math.floor(t / 500) % 2), descChars: 0 }), 'text'],
  ] as const)('%s', async (name, url, measureAt, want) => {
    vi.useFakeTimers();
    const { b } = run({ gotoMs: name.includes('119.9') ? 119_900 : 110_000, url, measureAt });
    const r = track<{ text: string }>(b.read(url, live()));
    for (let i = 0; i < 300 && !r.done; i++) await vi.advanceTimersByTimeAsync(500);
    expect(r.error instanceof ReaderError ? r.error.kind : r.error ? (r.error as Error).message : r.value?.text.length && 'text').toBe(want);
  });

  it('the caller\'s abort still wins over the deadline: rejects with its reason at once', async () => {
    vi.useFakeTimers();
    const { b, lane } = run({ newPageHang: true });
    const ctl = new AbortController();
    const err = fails(b.check(ctl.signal));
    await vi.advanceTimersByTimeAsync(1_000);
    const reason = new Error('shutting down');
    ctl.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect(await err).toBe(reason);
    expect(lane.busy).toBe(false);
  });

  it('check: an abort during a launch that has not answered (outside the deadline) rejects with its reason at once', async () => {
    vi.useFakeTimers();
    const lane = new LinkedinLane();
    vi.spyOn(lane, 'waitMs').mockReturnValue(0);
    const b = new LinkedinBrowser({ home: '/nonexistent-never-used', lane, launch: () => new Promise(() => undefined), userAgent: async () => UA });
    const ctl = new AbortController();
    const err = fails(b.check(ctl.signal));
    await vi.advanceTimersByTimeAsync(1_000);
    const reason = new Error('shutting down');
    ctl.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect(await err).toBe(reason);
    expect(lane.busy).toBe(false);
  });

  it('a healthy read and check finish under their deadlines and leave no timer', async () => {
    vi.useFakeTimers();
    const { b } = run({ url: 'https://www.linkedin.com/feed/', photo: true });
    expect(await drive(b.check(live()))).toEqual({ kind: 'ok' });
    await drive(b.read('https://www.linkedin.com/feed/', live()));
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a body that fails after the abort already answered', () => {
  afterEach(() => vi.useRealTimers());
  it.each([
    ['check', (b: LinkedinBrowser, s: AbortSignal) => b.check(s)],
    ['read', (b: LinkedinBrowser, s: AbortSignal) => b.read('https://www.linkedin.com/jobs/view/1/', s)],
  ] as const)('%s: its late failure is no unhandled rejection', async (_n, call) => {
    vi.useFakeTimers();
    const unhandled: unknown[] = [];
    const on = (e: unknown) => void unhandled.push(e);
    process.on('unhandledRejection', on);
    try {
      const lane = new LinkedinLane();
      vi.spyOn(lane, 'waitMs').mockReturnValue(0);
      const b = new LinkedinBrowser({ home: '/nonexistent-never-used', lane, launch: fakeChrome({ newPageFailsAfter: 2_000 }).launch, userAgent: async () => UA });
      const ctl = new AbortController();
      const err = fails(call(b, ctl.signal));
      await vi.advanceTimersByTimeAsync(1_000);
      ctl.abort(new Error('stop'));
      await err;
      await vi.advanceTimersByTimeAsync(2_000);
      vi.useRealTimers();
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', on);
    }
  });
});

describe('chromePidOf: only positively that Chrome', () => {
  let home: string;
  let dir: string;
  const children: ReturnType<typeof spawn>[] = [];
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'jh-pid $|[*-x\n'));
    dir = join(home, 'chrome-profile');
    mkdirSync(dir);
  });
  afterEach(() => {
    for (const c of children.splice(0)) c.kill('SIGKILL');
    rmSync(home, { recursive: true, force: true });
  });
  /** A real process whose arguments are `args` (a stand-in for Chrome). */
  const proc = async (...args: string[]) => {
    const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', '--', ...args], { stdio: 'ignore' });
    children.push(c);
    await new Promise((r) => setTimeout(r, 300));
    return c.pid!;
  };
  const lock = (target: string) => symlinkSync(target, join(dir, 'SingletonLock'));

  it('the browser process of exactly this profile (hostile path) -> its pid', async () => {
    const pid = await proc(`--user-data-dir=${dir}`);
    lock(`${hostname()}-${pid}`);
    expect(chromePidOf(dir)).toBe(pid);
  });
  it.each([
    ['no lock', null, ['--user-data-dir=PROFILE']],
    ['another host', 'other-host', ['--user-data-dir=PROFILE']],
    ['a lock that is no pid', 'NOPID', ['--user-data-dir=PROFILE']],
    ['a process of another profile', 'HOST', ['--user-data-dir=PROFILE2']],
    ['a process naming this profile only as a prefix of its own', 'HOST', ['--user-data-dir=PROFILE x']],
    ['a renderer of this profile (--type)', 'HOST', ['--type=renderer', '--user-data-dir=PROFILE']],
    ['a process with no profile argument', 'HOST', []],
  ] as const)('%s -> undefined', async (_n, host, args) => {
    const pid = await proc(...args.map((a) => a.replace('PROFILE', dir)));
    if (host === 'NOPID') lock(`${hostname()}-abc`);
    else if (host !== null) lock(`${host === 'HOST' ? hostname() : host}-${pid}`);
    expect(chromePidOf(dir)).toBeUndefined();
  });
});

describe('isLoggedInPage (I6)', () => {
  const ok = { host: 'www.linkedin.com', path: '/feed/', hasLiAt: true, hasPhoto: true, onFeedMs: 0 };
  it.each([
    ['about:blank', { host: '', path: 'blank' }],
    ['/uas/login-submit', { path: '/uas/login-submit' }],
    ['/checkpoint/challenge', { path: '/checkpoint/challenge/x' }],
    ['/login', { path: '/login' }],
    ['other host', { host: 'www.linkedin.com.evil.test' }],
    ['linkedin.com without www', { host: 'linkedin.com' }],
    ['/feedback', { path: '/feedback' }],
    ['/feed without the cookie', { hasLiAt: false }],
    ['/feed + cookie, no photo, 4 999 ms', { hasPhoto: false, onFeedMs: 4999 }],
  ])('%s -> false', (_n, over) => {
    expect(isLoggedInPage({ ...ok, ...over })).toBe(false);
  });
  it.each([
    ['/feed + cookie + photo', {}],
    ['/feed (no slash) + cookie + photo', { path: '/feed' }],
    ['/feed + cookie, no photo, 5 000 ms', { hasPhoto: false, onFeedMs: 5000 }],
  ])('%s -> true', (_n, over) => {
    expect(isLoggedInPage({ ...ok, ...over })).toBe(true);
  });
});

// R3-1: the deadline's slack covers every bounded step after the settle: the cookie read (5 s) and the page close (10 s).
describe('the read deadline leaves room for the cookie read and the page close', () => {
  afterEach(() => vi.useRealTimers());
  it.each([
    ['cookie 5 s + close 0 s', 0],
    ['cookie 5 s + close 9 s', 9_000],
    ['cookie 5 s + close past its 10 s bound', 20_000],
  ])('a page loaded at 119.9 s that never goes quiet, %s: its text, not a deadline', async (_n, closeMs) => {
    vi.useFakeTimers();
    const lane = new LinkedinLane();
    vi.spyOn(lane, 'waitMs').mockReturnValue(0);
    const url = 'https://www.linkedin.com/in/someone/';
    const c = fakeChrome({ url, closeMs, gotoMs: 119_900, measureAt: (t) => ({ length: 2000 + (Math.floor(t / 500) % 2), descChars: 0 }) }, ['li_at']);
    const inner = c.launch;
    const launch: PersistentLauncher = async (dir, o) => Object.assign(await inner(dir, o), { cookies: () => new Promise(() => undefined) }) as never;
    const b = new LinkedinBrowser({ home: '/nonexistent-never-used', lane, launch, userAgent: async () => UA });
    const outcomes: ReadOutcome[] = [];
    b.onReadOutcome = (o) => void outcomes.push(o);
    const r = await drive(b.read(url, live()).then((v) => `text ${v.text.length}`, (e: unknown) => `error: ${(e as Error).message}`));
    expect([r, outcomes]).toEqual(['text 2000', [{ kind: 'ok', session: false }]]);
  });
});
