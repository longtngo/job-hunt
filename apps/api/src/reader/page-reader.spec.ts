import { chromium } from 'playwright';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startFixtureServer } from '../test/fixture-server';
import { LinkedinLane } from './linkedin-lane';
import { FakeReader, PlaywrightReader, ReaderError, type PersistentLauncher } from './page-reader';

const live = () => new AbortController().signal;
const DESC = 'We build tools for people who build things. '.repeat(46).slice(0, 2000);
const page = (body: string) => `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
};
/** Routes through like the lane but never paces (pacing is lane-tested with a fake clock); counts navigations. */
const passLane = () => {
  const l = {
    navs: 0,
    marks: 0,
    withNavigation: <T>(fn: (markStart: () => void) => Promise<T>, signal: AbortSignal) => (signal.throwIfAborted(), l.navs++, fn(() => void l.marks++)),
  };
  return l as typeof l & LinkedinLane;
};
/** A real lane booted at clock 0, so its first navigation needs no wait. */
const bootedLongAgo = () => {
  let first = true;
  return new LinkedinLane(() => (first ? ((first = false), 0) : Date.now()));
};

// Real Chrome: a launch takes seconds under load, and the default 5 s test timeout expired on a plain read. The "promptly" bounds below stay the guards.
describe('PlaywrightReader headless (real system Chrome, local fixture server)', { timeout: 30_000 }, () => {
  let srv: Awaited<ReturnType<typeof startFixtureServer>>;
  let reader: PlaywrightReader;
  let launches = 0;
  beforeAll(async () => {
    srv = await startFixtureServer({
      '/job': { html: page(`<h1>Engineer</h1><p id="d">${DESC}</p>`) },
      '/-a%20b$%7C%5B*%0A?q=1': { html: page(`<p>${DESC}</p>`) },
      '/gone': { status: 404, html: page(`<p>${DESC}</p>`) },
      '/gone410': { status: 410, html: page('gone') },
      '/login-form': { html: page(`<p>${DESC}</p><form><input type="text"><input type=password></form>`) },
      '/to-login': { location: '/accounts/login?next=/job' },
      '/accounts/login?next=/job': { html: page(`<p>${DESC}</p>`) },
      '/tiny': { html: page('x'.repeat(120)) },
      '/server-error': { status: 500, html: page(`<p>${DESC}</p>`) },
      '/forbidden': { status: 403, html: page(`<p>${DESC}</p>`) },
      '/unauthorized': { status: 401, html: page(`<p>${DESC}</p>`) },
      '/slow-down': { status: 429, html: page(`<p>${DESC}</p>`) },
      '/forbidden-login': { status: 403, html: page(`<p>${DESC}</p><form><input type=password></form>`) },
      '/to-login-403': { location: '/signin/403' },
      '/signin/403': { status: 403, html: page(`<p>${DESC}</p>`) },
      '/hang': { hang: true },
      '/busy': { html: page(`<p>${DESC}</p><script>setInterval(() => fetch('/poll').catch(() => {}), 100)</script>`) },
      '/poll': { hang: true },
    });
    reader = new PlaywrightReader({
      home: '/nonexistent-never-used',
      lane: passLane(),
      idleCapMs: 1500,
      launchHeadless: (o) => (launches++, chromium.launch(o)),
    });
  });
  afterAll(async () => {
    await reader.close();
    await srv.close();
  });

  it('200 page with a 2,000-char description -> its text', async () => {
    const { text } = await reader.read(srv.url('/job'), live());
    expect(text).toContain('Engineer');
    expect(text).toContain(DESC.trim());
  });

  it('hostile path characters survive the round trip', async () => {
    const { text } = await reader.read(srv.url('/-a%20b$%7C%5B*%0A?q=1'), live());
    expect(text.trim()).toBe(DESC.trim());
  });

  it.each([['/gone', 404], ['/gone410', 410]])('%s -> removed with its status', async (path, status) => {
    const e = (await fails(reader.read(srv.url(path), live()))) as ReaderError;
    expect(e).toBeInstanceOf(ReaderError);
    expect(e).toMatchObject({ kind: 'removed', ctx: { status } });
    expect(e.message).toBe(`This posting looks removed (HTTP ${status}).`);
  });

  it('page with <input type=password> -> needs_login naming the host', async () => {
    const e = (await fails(reader.read(srv.url('/login-form'), live()))) as ReaderError;
    expect(e).toMatchObject({ kind: 'needs_login', ctx: { host: '127.0.0.1' }, message: 'The page needs a login (127.0.0.1).' });
  });

  it('redirect to a sign-in URL -> needs_login', async () => {
    expect(await fails(reader.read(srv.url('/to-login'), live()))).toMatchObject({ kind: 'needs_login' });
  });

  it('120-char page -> too_little_text with chars: 120', async () => {
    const e = (await fails(reader.read(srv.url('/tiny'), live()))) as ReaderError;
    expect(e).toMatchObject({ kind: 'too_little_text', ctx: { chars: 120 }, message: 'Page showed only 120 characters.' });
  });

  it.each([['/forbidden', 403], ['/unauthorized', 401]])('%s (HTTP %i, no login) -> site_blocked', async (path) => {
    const e = (await fails(reader.read(srv.url(path), live()))) as ReaderError;
    expect(e).toBeInstanceOf(ReaderError);
    expect(e).toMatchObject({ kind: 'site_blocked', message: 'This site blocks automated reading.' });
  });

  it.each(['/forbidden-login', '/to-login-403'])('%s: a 403 with a password field or sign-in redirect stays needs_login', async (path) => {
    expect(await fails(reader.read(srv.url(path), live()))).toMatchObject({ kind: 'needs_login' });
  });

  it.each([['/server-error', 500], ['/slow-down', 429]])('%s: other HTTP errors, a rate limit included, are not reader kinds (plain error, normal retry)', async (path, code) => {
    const e = await fails(reader.read(srv.url(path), live()));
    expect(e).not.toBeInstanceOf(ReaderError);
    expect(String(e)).toContain(`HTTP ${code}`);
  });

  it('a page whose network never goes idle still reads after the idle cap', async () => {
    const t = Date.now();
    const { text } = await reader.read(srv.url('/busy'), live());
    expect(text).toContain(DESC.trim());
    expect(Date.now() - t).toBeGreaterThanOrEqual(1400);
  });

  it('abort while the page hangs -> rejects with the abort reason, promptly', async () => {
    const ctl = new AbortController();
    const reason = new Error('superseded');
    const t = Date.now();
    setTimeout(() => ctl.abort(reason), 300);
    expect(await fails(reader.read(srv.url('/hang'), ctl.signal))).toBe(reason);
    expect(Date.now() - t).toBeLessThan(5000);
  });

  it('abort while Chrome is still launching -> rejects with the abort reason, promptly', async () => {
    await reader.close(); // the next read must launch, so the abort lands before the page exists
    const ctl = new AbortController();
    const reason = new Error('superseded');
    const t = Date.now();
    const p = reader.read(srv.url('/hang'), ctl.signal);
    setTimeout(() => ctl.abort(reason), 0);
    expect(await fails(p)).toBe(reason);
    expect(Date.now() - t).toBeLessThan(5000);
  });

  it('keeps one browser for every read; close() closes it and the next read relaunches', async () => {
    await reader.close(); // own baseline: no browser, count from zero, whatever ran before
    launches = 0;
    await reader.read(srv.url('/job'), live());
    await reader.read(srv.url('/job'), live());
    expect(launches).toBe(1);
    await reader.close();
    await reader.read(srv.url('/job'), live());
    expect(launches).toBe(2);
    // A read that starts while close() is still running gets a fresh browser, never the closing one.
    const closing = reader.close();
    await reader.read(srv.url('/job'), live());
    await closing;
    expect(launches).toBe(3);
  });
});

// ---- LinkedIn lane: never a real profile; a fake persistent context ------------------------------
function fakeChrome(opts: { password?: boolean; finalUrl?: (url: string) => string; status?: number; body?: string; fail?: string[]; slowMs?: number } = {}) {
  const s = {
    launches: [] as { dir: string; o: Record<string, unknown> }[],
    gotos: [] as { url: string; timeout?: number; at: number }[],
    waits: [] as number[],
    closeHandlers: [] as (() => void)[],
    fail: opts.fail ?? [],
    opened: 0,
    closed: 0,
    userTabTouched: 0,
    launchMs: 0,
  };
  const newFakePage = () => {
    let current = '';
    s.opened++;
    return {
      goto: async (url: string, o: { timeout?: number }) => {
        s.gotos.push({ url, timeout: o.timeout, at: Date.now() });
        current = opts.finalUrl?.(url) ?? url;
        return { status: () => opts.status ?? 200 };
      },
      url: () => current,
      waitForTimeout: async (ms: number) => void s.waits.push(ms),
      innerText: async () => opts.body ?? DESC,
      $: async () => (opts.password ? {} : null),
      close: async () => void s.closed++,
    };
  };
  // The tab the user may be logging in with: the reader must never navigate, read or close it.
  const touch = () => {
    s.userTabTouched++;
    throw new Error('the user tab was used');
  };
  const userTab = { goto: touch, url: touch, waitForTimeout: touch, innerText: touch, $: touch, close: touch };
  const launch: PersistentLauncher = async (dir, o) => {
    s.launches.push({ dir, o: o as Record<string, unknown> });
    const t = Date.now();
    if (opts.slowMs) await new Promise((r) => setTimeout(r, opts.slowMs));
    s.launchMs = Date.now() - t;
    const msg = s.fail.shift();
    if (msg) throw new Error(msg);
    return {
      pages: () => [userTab],
      newPage: async () => newFakePage(),
      on: (_ev: 'close', fn: () => void) => void s.closeHandlers.push(fn),
      close: async () => undefined,
    } as never;
  };
  return Object.assign(s, { launch });
}

describe('PlaywrightReader LinkedIn lane (fake persistent context)', () => {
  let home: string;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'jh-rd $|[*-x\n'));
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const JOB = 'https://www.linkedin.com/jobs/view/123/';
  const mk = (c: ReturnType<typeof fakeChrome>, lane: LinkedinLane = passLane()) =>
    new PlaywrightReader({ home, lane, launchPersistent: c.launch, launchHeadless: () => Promise.reject(new Error('headless must not launch')) });

  it('launches lazily, headed, system Chrome, at <home>/chrome-profile; reuses it; waits 2 s after load', async () => {
    const c = fakeChrome();
    const r = mk(c);
    expect(c.launches).toHaveLength(0);
    expect((await r.read(JOB, live())).text).toBe(DESC);
    await r.read(JOB, live());
    expect(c.launches).toHaveLength(1);
    expect(c.launches[0].dir).toBe(join(home, 'chrome-profile'));
    expect(c.launches[0].o).toMatchObject({ headless: false, channel: 'chrome' });
    expect(c.gotos.map((g) => g.url)).toEqual([JOB, JOB]);
    expect(c.waits).toEqual([2000, 2000]);
  });

  it('opens a new page per navigation and closes it after, success or failure; never the tab the user may log in with', async () => {
    const c = fakeChrome();
    const r = mk(c);
    await r.read(JOB, live());
    await r.read(JOB, live());
    expect(await fails(mk(fakeChrome({ status: 404 })).read(JOB, live()))).toMatchObject({ kind: 'removed' });
    expect(c.opened).toBe(2);
    expect(c.closed).toBe(2);
    expect(c.userTabTouched).toBe(0);
    const bad = fakeChrome({ status: 404 });
    await fails(mk(bad).read(JOB, live()));
    expect([bad.opened, bad.closed, bad.userTabTouched]).toEqual([1, 1, 0]);
  });

  it('relaunches after the window is closed', async () => {
    const c = fakeChrome();
    const r = mk(c);
    await r.read(JOB, live());
    for (const fn of c.closeHandlers) fn();
    await r.read(JOB, live());
    expect(c.launches).toHaveLength(2);
  });

  it('every LinkedIn navigation goes through the lane; headless pages never do', async () => {
    const c = fakeChrome();
    const lane = passLane();
    await mk(c, lane).read(JOB, live());
    await mk(c, lane).read('https://linkedin.com/in/ann', live());
    expect(lane.navs).toBe(2);
    const real = bootedLongAgo();
    real.paused = true;
    expect(await fails(mk(c, real).read(JOB, live()))).toMatchObject({ kind: 'linkedin_login' });
    expect(c.gotos).toHaveLength(2);
    expect(c.launches).toHaveLength(2); // a paused lane never even launches Chrome
  });

  it.each([
    'https://www.linkedin.com/authwall?trk=x',
    'https://www.linkedin.com/login?session_redirect=y',
    'https://www.linkedin.com/checkpoint/lg/login-submit',
    'https://www.linkedin.com/uas/login',
  ])('landing on %s after load -> linkedin_login', async (landed) => {
    const c = fakeChrome({ finalUrl: () => landed });
    expect(await fails(mk(c).read(JOB, live()))).toMatchObject({ kind: 'linkedin_login' });
  });

  it('a job page whose path merely contains "login" text is not an auth page', async () => {
    const c = fakeChrome({ finalUrl: () => 'https://www.linkedin.com/jobs/view/loginext-engineer-123/' });
    expect((await mk(c).read(JOB, live())).text).toBe(DESC);
  });

  it.each(['ProcessSingleton: profile in use', 'The profile is already in use by another Chrome'])(
    'launch failure "%s" -> chrome_locked, and the next read retries the launch',
    async (msg) => {
      const c = fakeChrome({ fail: [msg] });
      const r = mk(c);
      expect(await fails(r.read(JOB, live()))).toMatchObject({ kind: 'chrome_locked', message: 'Close the job-hunt Chrome window, then Retry.' });
      expect((await r.read(JOB, live())).text).toBe(DESC);
      expect(c.launches).toHaveLength(2);
    },
  );

  it('any other launch failure is not chrome_locked', async () => {
    const c = fakeChrome({ fail: ['Executable does not exist'] });
    const e = await fails(mk(c).read(JOB, live()));
    expect(e).not.toBeInstanceOf(ReaderError);
  });

  it('launch + navigation share one 2-minute bound (slow launch leaves less for goto)', async () => {
    const c = fakeChrome({ slowMs: 300 });
    await mk(c).read(JOB, live());
    expect(c.launches[0].o.timeout).toBeLessThanOrEqual(120_000);
    // measured, not the nominal 300: a Node timer can fire 1 ms early by Date.now()
    expect(c.launchMs).toBeGreaterThanOrEqual(250);
    expect(c.gotos[0].timeout).toBeLessThanOrEqual(120_000 - c.launchMs);
    expect(c.gotos[0].timeout).toBeGreaterThan(110_000);
  });

  it('I8: a slow Chrome launch never shortens the next gap; it counts from the previous goto, not the lane slot', async () => {
    vi.useFakeTimers();
    try {
      const c = fakeChrome({ slowMs: 10_000 });
      const r = mk(c, new LinkedinLane(() => Date.now(), () => 0)); // booted now, every gap 30 s
      const both = Promise.all([r.read(JOB, live()), r.read(JOB, live())]);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await both;
      expect(c.launches).toHaveLength(1);
      expect(c.gotos).toHaveLength(2);
      expect(c.gotos[1].at - c.gotos[0].at).toBeGreaterThanOrEqual(30_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('I8: a pause landing during a slow Chrome launch -> no goto, linkedin_login; the page is still closed', async () => {
    vi.useFakeTimers();
    try {
      const c = fakeChrome({ slowMs: 10_000 });
      const lane = new LinkedinLane(() => Date.now(), () => 0);
      const p = fails(mk(c, lane).read(JOB, live()));
      await vi.advanceTimersByTimeAsync(35_000); // gap done at 30 s, launching until 40 s
      expect(c.launches).toHaveLength(1);
      lane.paused = true;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await p).toMatchObject({ kind: 'linkedin_login' });
      expect(c.gotos).toEqual([]);
      expect([c.opened, c.closed]).toEqual([1, 1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('LinkedIn pages get the same removed / tiny checks', async () => {
    expect(await fails(mk(fakeChrome({ status: 404 })).read(JOB, live()))).toMatchObject({ kind: 'removed' });
    expect(await fails(mk(fakeChrome({ body: 'y'.repeat(50) })).read(JOB, live()))).toMatchObject({ kind: 'too_little_text', ctx: { chars: 50 } });
  });
});

describe('PlaywrightReader.readLinkedinProfile (fake persistent context)', () => {
  let home: string;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'jh-rp-'));
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const mk = (c: ReturnType<typeof fakeChrome>, lane: LinkedinLane = passLane()) =>
    new PlaywrightReader({ home, lane, launchPersistent: c.launch, launchHeadless: () => Promise.reject(new Error('no headless')) });

  it('opens /in/me/ and returns the text; closes its page', async () => {
    const c = fakeChrome();
    expect(await mk(c).readLinkedinProfile(live())).toEqual({ text: DESC });
    expect(c.gotos.map((g) => g.url)).toEqual(['https://www.linkedin.com/in/me/']);
    expect(c.waits).toEqual([2000]);
    expect([c.opened, c.closed]).toEqual([1, 1]);
  });

  it.each(['https://www.linkedin.com/authwall?trk=x', 'https://www.linkedin.com/login', 'https://www.linkedin.com/checkpoint/lg/x'])(
    'landing on %s -> loginNeeded and the page stays open for the user',
    async (landed) => {
      const c = fakeChrome({ finalUrl: () => landed });
      expect(await mk(c).readLinkedinProfile(live())).toEqual({ loginNeeded: true });
      expect([c.opened, c.closed]).toEqual([1, 0]);
    },
  );

  it('repeated login_needed imports keep one login tab open, not one per import', async () => {
    const c = fakeChrome({ finalUrl: () => 'https://www.linkedin.com/login' });
    const r = mk(c);
    for (let i = 0; i < 3; i++) expect(await r.readLinkedinProfile(live())).toEqual({ loginNeeded: true });
    expect([c.opened, c.closed, c.opened - c.closed]).toEqual([3, 2, 1]);
  });

  it('a later import that succeeds closes the old login tab too', async () => {
    let landed = 'https://www.linkedin.com/login';
    const c = fakeChrome({ finalUrl: () => landed });
    const r = mk(c);
    await r.readLinkedinProfile(live());
    landed = 'https://www.linkedin.com/in/me/';
    expect(await r.readLinkedinProfile(live())).toEqual({ text: DESC });
    expect(c.opened - c.closed).toBe(0);
  });

  it('a password field on the page -> loginNeeded, page left open', async () => {
    const c = fakeChrome({ password: true });
    expect(await mk(c).readLinkedinProfile(live())).toEqual({ loginNeeded: true });
    expect([c.opened, c.closed]).toEqual([1, 0]);
  });

  it('goes through the lane with bypassPause; a paused real lane still lets it navigate', async () => {
    const real = bootedLongAgo();
    real.paused = true;
    const c = fakeChrome();
    expect(await mk(c, real).readLinkedinProfile(live())).toEqual({ text: DESC });
    expect(real.paused).toBe(true);
    const spy = passLane();
    const seen: unknown[] = [];
    const orig = spy.withNavigation;
    spy.withNavigation = ((fn: never, sig: never, o?: unknown) => (seen.push(o), orig(fn, sig))) as never;
    await mk(fakeChrome(), spy).readLinkedinProfile(live());
    expect(seen).toEqual([{ bypassPause: true }]);
  });

  it('too little text -> too_little_text; page closed', async () => {
    const c = fakeChrome({ body: 'y'.repeat(50) });
    expect(await fails(mk(c).readLinkedinProfile(live()))).toMatchObject({ kind: 'too_little_text' });
    expect([c.opened, c.closed]).toEqual([1, 1]);
  });
});

describe('FakeReader', () => {
  const r = new FakeReader({ 'https://a.com/x': 'custom text' });
  it('returns fixture text by URL, else a default post long enough to parse', async () => {
    expect(await r.read('https://a.com/x', live())).toEqual({ text: 'custom text' });
    expect((await r.read('https://b.com/y', live())).text.length).toBeGreaterThanOrEqual(400);
  });
  it.each([
    ['https://b.com/y?login', { kind: 'needs_login', ctx: { host: 'b.com' } }],
    ['https://b.com/y?removed', { kind: 'removed', ctx: { status: 404 } }],
    ['https://b.com/y?tiny', { kind: 'too_little_text', ctx: { chars: 120 } }],
    ['https://b.com/y?blocked', { kind: 'site_blocked' }],
  ])('%s throws its kind', async (url, want) => {
    expect(await fails(r.read(url, live()))).toMatchObject(want);
  });
  it('an aborted signal rejects with its reason', async () => {
    const ctl = new AbortController();
    const reason = new Error('x');
    ctl.abort(reason);
    expect(await fails(r.read('https://b.com/y', ctl.signal))).toBe(reason);
    expect(await fails(r.readLinkedinProfile(ctl.signal))).toBe(reason);
  });
  it('readLinkedinProfile: default profile text long enough to be real; `profile` is settable per test', async () => {
    const f = new FakeReader();
    expect((await f.readLinkedinProfile(live()) as { text: string }).text.length).toBeGreaterThanOrEqual(400);
    f.profile = { loginNeeded: true };
    expect(await f.readLinkedinProfile(live())).toEqual({ loginNeeded: true });
  });
});
