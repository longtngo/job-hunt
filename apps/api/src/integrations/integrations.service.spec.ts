import { HttpException, Logger } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinkedinLoginState } from '@jh/shared';
import { openDb, type DbHandle } from '../db/db';
import type { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService } from '../profile/profile.service';
import type { CheckResult, LinkedinBrowser } from '../reader/linkedin-browser';
import { LinkedinLane } from '../reader/linkedin-lane';
import { ReaderError, type PageReader } from '../reader/page-reader';
import type { ApplyService } from '../apply/apply.service';
import type { CareerService } from '../career/career.service';
import { putCareer, readCareer } from '../career/state';
import type { GreenhouseViewer } from './greenhouse-viewer';
import { COPY, GREENHOUSE_COPY, IntegrationsService } from './integrations.service';
import type { LinkedinViewer } from './linkedin-viewer';

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};
const status = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    if (e instanceof HttpException) return { code: e.getStatus(), message: e.message };
    throw e;
  }
  throw new Error('expected a rejection');
};
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

let home: string;
let handle: DbHandle;
let lane: LinkedinLane;
let profile: ProfileService;
let svc: IntegrationsService;
let log: string[];
let checkResult: () => Promise<CheckResult>;
let readPage: (url: string) => Promise<{ text: string }>;
let session: boolean;
let pageFails: boolean;
let profileDir: boolean;
let sessionAsks: number;
let pageCalls: number;
/** page() or goto never answers (a frozen Chrome). */
let hang: 'page' | 'goto' | 'late-page' | 'late-session' | undefined;
let browser: LinkedinBrowser;
let viewer: { state: 'none' | 'starting' | 'open'; onLogin: () => void };
/** The Greenhouse side: a guard that logs each hold, a context whose self request and cookie delete log whether the hold is open. */
let held: boolean;
let ghLog: string[];
let selfReply: () => Promise<{ status(): number; text(): Promise<string> }>;
let ctxFails: boolean;
let clearFails: boolean;
let grant: Promise<void>;
/** Who the apply browser's guard says holds it (a live run reads 'run'). */
let holders: string[];
let gh: { state: 'none' | 'starting' | 'open'; onLogin: () => void; selfUrl: string; start: () => void };
let applyFake: { loginGuard(): unknown; context(): Promise<unknown>; closeBrowser(): Promise<void> };
/** The context (and so every call under the hold) never answers; `lateAfterMs` makes it answer that much later instead. */
let frozen: boolean;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-integ $|[*-'));
  handle = await openDb(home);
  lane = new LinkedinLane();
  profile = new ProfileService(handle, {} as PipelineService, home);
  log = [];
  checkResult = async () => ({ kind: 'ok' });
  readPage = async (url) => ({ text: `text of ${url}` });
  session = true;
  pageFails = false;
  profileDir = true;
  sessionAsks = 0;
  pageCalls = 0;
  hang = undefined;
  browser = {
    check: async () => {
      log.push(`check busy=${lane.busy}`);
      return checkResult();
    },
    hasProfileDir: () => profileDir,
    hasSession: async () => {
      sessionAsks++;
      if (hang === 'late-session') await new Promise((r) => setTimeout(r, 20_000));
      return session;
    },
    page: async () => {
      pageCalls++;
      if (hang === 'page') return new Promise(() => undefined);
      if (hang === 'late-page') await new Promise((r) => setTimeout(r, 20_000));
      if (pageFails) throw new ReaderError('chrome_locked');
      return {
        goto: async (url: string) => {
          log.push(`goto ${url} busy=${lane.busy}`);
          if (hang === 'goto') await new Promise(() => undefined);
        },
        close: async () => void log.push('page closed'),
      };
    },
    wipe: async () => void log.push(`wipe busy=${lane.busy}`),
  } as unknown as LinkedinBrowser;
  const reader: PageReader = {
    read: async (url) => {
      log.push(`read ${url} busy=${lane.busy}`);
      return readPage(url);
    },
  };
  viewer = { state: 'none', onLogin: () => undefined };
  held = false;
  ghLog = [];
  ctxFails = false;
  frozen = false;
  clearFails = false;
  grant = Promise.resolve();
  holders = [];
  selfReply = async () => ({ status: () => 200, text: async () => '{"id":1}' });
  gh = { state: 'none', onLogin: () => undefined, selfUrl: 'https://self.test/users/self', start: () => void ghLog.push('view start') };
  applyFake = {
    loginGuard: () => ({
      holderLabels: () => holders,
      acquire: async (label: string, signal: AbortSignal) => {
        await Promise.race([grant, new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)))]);
        held = true;
        ghLog.push(`acquire ${label}`);
        return () => {
          held = false;
          ghLog.push(`release ${label}`);
        };
      },
    }),
    closeBrowser: async () => void ghLog.push('closeBrowser'),
    context: async () => {
      if (ctxFails) throw new Error('no chrome');
      if (frozen) return new Promise(() => undefined);
      return {
        request: { get: async (url: string, o: unknown) => (ghLog.push(`get ${url} held=${held} ${JSON.stringify(o)}`), selfReply()) },
        clearCookies: async (o: unknown) => {
          ghLog.push(`clearCookies ${JSON.stringify(o)} held=${held}`);
          if (clearFails) throw new Error('boom');
        },
      };
    },
  };
  svc = new IntegrationsService(profile, lane, browser, reader, viewer as unknown as LinkedinViewer, applyFake as unknown as ApplyService, gh as unknown as GreenhouseViewer);
  svc.onModuleInit();
});
afterEach(() => {
  vi.restoreAllMocks();
  svc.onModuleDestroy();
  handle.close();
  rmSync(home, { recursive: true, force: true });
});

const li = () => svc.get().linkedin;
const runTask = async (kind: 'check' | 'profile') => {
  svc.startTask(kind);
  await flush();
  expect(li().task?.running).toBe(false);
};
const seed = (state: LinkedinLoginState) => {
  profile.addLinkedin();
  profile.setLinkedinLogin(state);
};
const version = () => profile.get().version;

it('GET shape for an empty home', () => {
  expect(svc.get()).toEqual({
    linkedin: { added: false, login: { state: 'none', at: null, readOkAt: null }, profile: null, task: null, view: 'none' },
    greenhouse: { added: false, login: { state: 'none', at: null }, task: null, view: 'none' },
  });
});

it('add → added, login none', () => {
  svc.add();
  expect(li()).toMatchObject({ added: true, login: { state: 'none' }, profile: null });
});

it('sets the read-outcome callback at init: a wall on a read while ok expires the login', () => {
  seed('ok');
  browser.onReadOutcome?.({ kind: 'wall', session: true });
  expect(li().login.state).toBe('expired');
});

describe('check', () => {
  it.each<[LinkedinLoginState, CheckResult, LinkedinLoginState, string | undefined]>([
    ['none', { kind: 'ok' }, 'ok', undefined],
    ['expired', { kind: 'ok' }, 'ok', undefined],
    ['none', { kind: 'wall' }, 'none', undefined],
    ['ok', { kind: 'wall' }, 'expired', undefined],
    ['expired', { kind: 'wall' }, 'expired', undefined],
    ['ok', { kind: 'error', reason: 'network' }, 'ok', COPY.checkNetwork],
    ['expired', { kind: 'error', reason: 'network' }, 'expired', COPY.checkNetwork],
    ['ok', { kind: 'error', reason: 'chrome_locked' }, 'ok', COPY.checkLocked],
    ['ok', { kind: 'error', reason: 'chrome_start' }, 'ok', COPY.checkStart],
    ['none', { kind: 'error', reason: 'unknown' }, 'none', COPY.checkUnknown],
  ])('%s + %o → %s', async (before, result, after, error) => {
    seed(before);
    const at = li().login.at;
    checkResult = async () => result;
    await new Promise((r) => setTimeout(r, 2)); // so a write shows as a new login.at
    await runTask('check');
    expect(li().login.state).toBe(after);
    expect(li().task).toEqual({ kind: 'check', running: false, ...(error && { error }) });
    // An error changes nothing; ok and wall write the state.
    if (result.kind === 'error') expect(li().login.at).toBe(at);
    else expect(li().login.at).toBeGreaterThan(at ?? Infinity);
    expect(log).toEqual(['check busy=true']);
    expect(lane.busy).toBe(false);
  });

  it.each(['check', 'profile'] as const)('a failed write in a %s still shows as a failed task, and the lane is released', async (kind) => {
    seed('none');
    profile.setLinkedinLogin = profile.setLinkedinProfile = () => {
      throw new Error('disk full');
    };
    await runTask(kind);
    expect(li().task).toEqual({ kind, running: false, error: COPY.failed });
    expect(lane.busy).toBe(false);
  });
});

describe('one task at a time, never while a view is open', () => {
  it('second task while one runs → 409; a new one starts once it ends', async () => {
    seed('ok');
    const d = deferred<CheckResult>();
    checkResult = () => d.promise;
    svc.startTask('check');
    await flush();
    for (const kind of ['check', 'profile'] as const) expect(await status(() => svc.startTask(kind))).toEqual({ code: 409, message: COPY.busy });
    expect(li().task).toEqual({ kind: 'check', running: true });
    d.resolve({ kind: 'ok' });
    await flush();
    await runTask('profile');
    expect(li().task).toEqual({ kind: 'profile', running: false });
  });

  it.each(['check', 'profile'] as const)('%s on a never-added integration → 409, nothing runs', async (kind) => {
    expect(await status(() => svc.startTask(kind))).toEqual({ code: 409, message: COPY.notAdded });
    await flush();
    expect(log).toEqual([]);
    expect(li()).toMatchObject({ added: false, task: null });
  });

  it.each(['starting', 'open'] as const)('task, log out, remove while a view is %s → 409, nothing runs', async (view) => {
    seed('ok');
    viewer.state = view;
    expect(svc.get().linkedin.view).toBe(view);
    for (const kind of ['check', 'profile'] as const) expect(await status(() => svc.startTask(kind))).toEqual({ code: 409, message: COPY.viewOpen });
    expect(await status(svc.logout())).toEqual({ code: 409, message: COPY.viewOpen });
    expect(await status(svc.remove())).toEqual({ code: 409, message: COPY.viewOpen });
    await flush();
    expect(log).toEqual([]);
    expect(li()).toMatchObject({ added: true, login: { state: 'ok' }, task: null });
  });
});

describe('profile read', () => {
  it('stores the joined text of both pages, read in order inside the hold, with source linkedin, and bumps the version', async () => {
    seed('ok');
    const v = version();
    await runTask('profile');
    expect(log).toEqual(['read https://www.linkedin.com/in/me/ busy=true', 'read https://www.linkedin.com/in/me/details/experience/ busy=true']);
    expect(profile.linkedinText().text).toBe('text of https://www.linkedin.com/in/me/\n\ntext of https://www.linkedin.com/in/me/details/experience/');
    expect(li().profile).toMatchObject({ source: 'linkedin', chars: profile.linkedinText().text?.length });
    expect(version()).toBe(v + 1);
    expect(li().task).toEqual({ kind: 'profile', running: false });
    expect(lane.busy).toBe(false);
  });

  it('cuts the text to 50,000 characters', async () => {
    seed('ok');
    readPage = async () => ({ text: 'x'.repeat(30_000) });
    await runTask('profile');
    expect(profile.linkedinText().text).toHaveLength(50_000);
    expect(li().profile).toMatchObject({ chars: 50_000, source: 'linkedin' });
  });

  it.each([
    ['a login wall', new ReaderError('linkedin_login'), COPY.readWall],
    ['a network error', new Error('net::ERR_NAME_NOT_RESOLVED'), COPY.readFailed],
    ['too little text', new ReaderError('too_little_text'), COPY.readFailed],
  ])('failed profile read keeps text and source: the first page read, the second failed with %s', async (_, err, copy) => {
    seed('ok');
    profile.setLinkedinProfile('pasted before', 'paste');
    const v = version();
    readPage = async (url) => {
      if (url.includes('experience')) throw err;
      return { text: 'first page' };
    };
    await runTask('profile');
    expect(log).toHaveLength(2);
    expect(profile.linkedinText().text).toBe('pasted before');
    expect(li().profile?.source).toBe('paste');
    expect(version()).toBe(v);
    expect(li().task).toEqual({ kind: 'profile', running: false, error: copy });
    expect(lane.busy).toBe(false);
  });
});

describe('the career record pages', () => {
  const MAIN = ['https://www.linkedin.com/in/me/', 'https://www.linkedin.com/in/me/details/experience/'];
  const CERTS = 'https://www.linkedin.com/in/me/details/certifications/';
  const EDUCATION = 'https://www.linkedin.com/in/me/details/education/';
  const read = () => log.flatMap((l) => (l.startsWith('read ') ? [l.split(' ')[1]] : []));
  /** The pages as the career row holds them, which a write of the profile text clears. */
  const storedPages = () => JSON.parse(readCareer(handle).pagesJson ?? '{}') as Record<string, string>;
  const run = async (on: boolean) => {
    const pages: Record<string, string>[] = [];
    const career = { on: () => on, pages: storedPages, linkedinRead: (p: Record<string, string>) => void (pages.push(p), putCareer(handle, { pagesJson: JSON.stringify(p) })) };
    svc = new IntegrationsService(profile, lane, browser, { read: async (url) => (log.push(`read ${url} busy=${lane.busy}`), readPage(url)) }, viewer as unknown as LinkedinViewer, applyFake as unknown as ApplyService, gh as unknown as GreenhouseViewer, career as unknown as CareerService);
    profile.addLinkedin();
    await runTask('profile');
    return pages;
  };

  it('off: only the two pages of today are read, and nothing is handed over (I8)', async () => {
    expect(await run(false)).toEqual([]);
    expect(read()).toEqual(MAIN);
  });

  it('on: the two more pages are handed over, and the profile text and version are as with it off (I13)', async () => {
    const pages = await run(true);
    expect(read()).toEqual([...MAIN, CERTS, EDUCATION]);
    expect(pages).toEqual([{ certifications: `text of ${CERTS}`, education: `text of ${EDUCATION}` }]);
    expect(profile.linkedinText().text).toBe(`text of ${MAIN[0]}\n\ntext of ${MAIN[1]}`);
    expect(version()).toBe(2); // one bump, as a read of the two pages
  });

  it('a further page is cut at the length limit of the profile text', async () => {
    readPage = async (url) => ({ text: url === CERTS ? 'x'.repeat(50_001) : 'short' });
    const [pages] = await run(true);
    expect(pages.certifications).toHaveLength(50_000);
  });

  it('a page that fails is left out and the other is still read; the task has no error', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    readPage = async (url) => {
      if (url === CERTS) throw new ReaderError('too_little_text');
      return { text: `text of ${url}` };
    };
    expect(await run(true)).toEqual([{ education: `text of ${EDUCATION}` }]);
    expect(li().task?.error).toBeUndefined();
    expect(warn).toHaveBeenCalledWith({ event: 'career-page-skipped', page: 'certifications', kind: 'too_little_text' });
  });

  it('a page that fails keeps the text stored for it before (the other is replaced)', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await run(true);
    readPage = async (url) => {
      if (url === CERTS) throw new ReaderError('too_little_text');
      return { text: `new ${url}` };
    };
    await runTask('profile');
    expect(storedPages()).toEqual({ certifications: `text of ${CERTS}`, education: `new ${EDUCATION}` });
  });

  it('a login wall on a further page: the profile is stored as today, then the wall is reported, and no further page is opened', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    readPage = async (url) => {
      if (url === CERTS) throw new ReaderError('linkedin_login');
      return { text: `text of ${url}` };
    };
    await run(true);
    expect(read()).toEqual([...MAIN, CERTS]);
    expect(profile.linkedinText().text).toContain(MAIN[1]);
    expect(li().task?.error).toBe(COPY.readWall);
  });

  it('a shutdown during a further page stores nothing', async () => {
    readPage = async (url) => {
      if (url !== CERTS) return { text: `text of ${url}` };
      svc.onModuleDestroy();
      throw new Error('aborted');
    };
    expect(await run(true)).toEqual([]);
    expect(profile.linkedinText().text).toBeNull();
  });
});

describe('log out', () => {
  it('waits for a run holding the lane; the run writes first; final state none (I11)', async () => {
    seed('ok');
    const releaseRun = lane.hold('run');
    const out = svc.logout();
    await flush();
    expect(log).toEqual([]);
    // The run's read hits a wall while it still holds the lane.
    browser.onReadOutcome?.({ kind: 'wall', session: false });
    expect(li().login.state).toBe('expired');
    releaseRun();
    await out;
    expect(log).toEqual(['goto https://www.linkedin.com/m/logout busy=true', 'page closed', 'wipe busy=true']);
    expect(li().login.state).toBe('none');
    expect(lane.busy).toBe(false);
  });

  it.each([
    ['log out', true, () => svc.logout(), true],
    ['remove with a session', true, () => svc.remove(), true],
    ['remove without a session', false, () => svc.remove(), false],
  ])('%s: a fresh pacing gap starts at release only after a navigation', async (_, withSession, act, stamped) => {
    seed('ok');
    session = withSession;
    const t = Date.now() + 100_000; // past any gap counted from the lane's creation
    vi.spyOn(Date, 'now').mockReturnValue(t);
    expect(lane.waitMs(t)).toBe(0);
    await act();
    expect(lane.waitMs(t) >= 30_000).toBe(stamped);
  });

  it('Remove then a queued Log out behind a run: stays removed (I11)', async () => {
    seed('ok');
    const releaseRun = lane.hold('run');
    const removed = svc.remove();
    const loggedOut = svc.logout();
    await flush();
    expect(log).toEqual([]);
    releaseRun();
    await Promise.all([removed, loggedOut]);
    expect(log.filter((l) => l.startsWith('wipe'))).toEqual(['wipe busy=true', 'wipe busy=true']);
    expect(li()).toMatchObject({ added: false, login: { state: 'none', at: null } });
  });

  it('clears a finished task and its error; a running task stays', async () => {
    seed('ok');
    checkResult = async () => ({ kind: 'error', reason: 'network' });
    await runTask('check');
    expect(li().task?.error).toBe(COPY.checkNetwork);
    await svc.logout();
    expect(li().task).toBeNull();
    // A running task is not the old error: it stays.
    const releaseRun = lane.hold('run');
    svc.startTask('check');
    svc.loginChanged();
    expect(li().task).toEqual({ kind: 'check', running: true });
    releaseRun();
    await flush();
  });

  it('a view login (the viewer\'s onLogin, wired at init) clears a finished task\'s error', async () => {
    seed('ok');
    checkResult = async () => ({ kind: 'error', reason: 'network' });
    await runTask('check');
    expect(li().task?.error).toBe(COPY.checkNetwork);
    viewer.onLogin();
    expect(li().task).toBeNull();
  });

  it('a new task replaces a finished task\'s error', async () => {
    seed('ok');
    checkResult = async () => ({ kind: 'error', reason: 'network' });
    await runTask('check');
    checkResult = async () => ({ kind: 'ok' });
    await runTask('check');
    expect(li().task).toEqual({ kind: 'check', running: false });
  });

  it('Log out on a never-added home wipes but does not add it', async () => {
    await svc.logout();
    expect(log).toContain('wipe busy=true');
    expect(li()).toMatchObject({ added: false, login: { state: 'none', at: null } });
  });

  it('without a browser profile directory it never starts Chrome: wipes, sets none, and stamps no pacing gap', async () => {
    seed('ok');
    profileDir = false;
    const t = Date.now() + 100_000;
    vi.spyOn(Date, 'now').mockReturnValue(t);
    await svc.logout();
    expect([sessionAsks, pageCalls]).toEqual([0, 0]);
    expect(log).toEqual(['wipe busy=true']);
    expect(li().login.state).toBe('none');
    expect(lane.waitMs(t)).toBe(0);
  });

  it('a browser that cannot start still wipes and logs out', async () => {
    seed('ok');
    pageFails = true;
    await svc.logout();
    expect(log).toEqual(['wipe busy=true']);
    expect(li().login.state).toBe('none');
  });

  it('a failed sign-out logs only the error\'s name (never its text), "error" for a non-Error', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    seed('ok');
    pageFails = true;
    await svc.logout();
    vi.spyOn(browser, 'page').mockRejectedValue('not an Error');
    await svc.logout();
    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      'LinkedIn sign-out failed; wiping the browser profile anyway (ReaderError)',
      'LinkedIn sign-out failed; wiping the browser profile anyway (error)',
    ]);
  });
});

describe('a frozen Chrome at sign-out', () => {
  afterEach(() => vi.useRealTimers());
  it.each([
    ['Log out', 'page', () => svc.logout()],
    ['Log out', 'goto', () => svc.logout()],
    ['Remove', 'page', () => svc.remove()],
    ['Remove', 'goto', () => svc.remove()],
  ] as const)('%s when %s never answers: sign-out is skipped at 15 s, the wipe runs, state is written, the lane frees', async (action, step, act) => {
    seed('ok');
    vi.useFakeTimers();
    hang = step;
    let done = false;
    void act().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(14_999);
    expect([done, log.includes('wipe busy=true'), lane.busy]).toEqual([false, false, true]);
    await vi.advanceTimersByTimeAsync(1);
    expect([done, log.at(-1), lane.busy]).toEqual([true, 'wipe busy=true', false]);
    if (action === 'Log out') expect(li()).toMatchObject({ added: true, login: { state: 'none' } });
    else expect(li().added).toBe(false);
  });

  it('a page that arrives after the bound gave up is closed without navigating', async () => {
    seed('ok');
    vi.useFakeTimers();
    hang = 'late-page';
    const out = svc.logout();
    await vi.advanceTimersByTimeAsync(15_000);
    await out;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(log).toEqual(['wipe busy=true', 'page closed']);
  });

  it('Remove whose session check (a cold Chrome launch) answers after the bound: the abandoned sign-out never opens a page', async () => {
    seed('ok');
    vi.useFakeTimers();
    hang = 'late-session';
    const out = svc.remove();
    await vi.advanceTimersByTimeAsync(15_000);
    await out;
    expect([log, li().added, lane.busy]).toEqual([['wipe busy=true'], false, false]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect([sessionAsks, pageCalls, log]).toEqual([1, 0, ['wipe busy=true']]);
  });

  it('a healthy sign-out leaves no timer', async () => {
    seed('ok');
    vi.useFakeTimers();
    await svc.logout();
    expect(log).toEqual(['goto https://www.linkedin.com/m/logout busy=true', 'page closed', 'wipe busy=true']);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('remove', () => {
  it('signs out, wipes the browser and clears the columns and text', async () => {
    seed('ok');
    profile.setLinkedinProfile('profile text', 'linkedin');
    profile.linkedinReadOutcome({ kind: 'ok', session: true });
    await svc.remove();
    expect(log).toEqual(['goto https://www.linkedin.com/m/logout busy=true', 'page closed', 'wipe busy=true']);
    expect(svc.get().linkedin).toEqual({ added: false, login: { state: 'none', at: null, readOkAt: null }, profile: null, task: null, view: 'none' });
    expect(profile.linkedinText().text).toBeNull();
    expect(lane.busy).toBe(false);
  });

  it('without a browser profile directory it never asks Chrome for a session, and only wipes', async () => {
    seed('ok');
    profileDir = false;
    await svc.remove();
    expect(sessionAsks).toBe(0);
    expect(log).toEqual(['wipe busy=true']);
    expect(li().added).toBe(false);
  });

  it('clears a finished task and its error', async () => {
    seed('ok');
    checkResult = async () => ({ kind: 'error', reason: 'network' });
    await runTask('check');
    expect(li().task?.error).toBe(COPY.checkNetwork);
    await svc.remove();
    expect(li().task).toBeNull();
  });

  it('without a session it only wipes; a browser that cannot start still removes', async () => {
    seed('ok');
    session = false;
    await svc.remove();
    expect(log).toEqual(['wipe busy=true']);
    expect(li().added).toBe(false);
    seed('ok');
    session = true;
    pageFails = true;
    log = [];
    await svc.remove();
    expect(log).toEqual(['wipe busy=true']);
    expect(li().added).toBe(false);
  });

  it.each(['check', 'profile'] as const)('Remove then a queued %s writes nothing (I11)', async (kind) => {
    seed('ok');
    profile.setLinkedinProfile('profile text', 'paste');
    const releaseRun = lane.hold('run');
    const removed = svc.remove();
    svc.startTask(kind);
    await flush();
    expect(log).toEqual([]);
    releaseRun();
    await removed;
    await flush();
    expect(log).toEqual(['goto https://www.linkedin.com/m/logout busy=true', 'page closed', 'wipe busy=true']);
    expect(li()).toMatchObject({ added: false, profile: null, login: { state: 'none', at: null }, task: null });
    expect(lane.busy).toBe(false);
  });
});

it('shutdown stops a queued task without a write', async () => {
  seed('none');
  const releaseRun = lane.hold('run');
  svc.startTask('check');
  await flush();
  svc.onModuleDestroy();
  await flush();
  releaseRun();
  await flush();
  expect(log).toEqual([]);
  expect(li()).toMatchObject({ login: { state: 'none' }, task: { kind: 'check', running: false } });
  expect(li().task?.error).toBeUndefined();
  expect(lane.busy).toBe(false);
});

describe('Greenhouse (design §4 D)', () => {
  const g = () => svc.get().greenhouse;
  const reply = (status: number, body = '{"id":1}') => (selfReply = async () => ({ status: () => status, text: async () => body }));
  const check = async () => {
    svc.greenhouseCheck();
    await flush();
    expect(g().task?.running).toBe(false);
  };
  const seedGh = (state: 'ok' | 'expired' | 'none') => {
    profile.addGreenhouse();
    profile.setGreenhouse(state);
  };

  it('add → added, login none at null, no task; a stored login reads its time as epoch ms', () => {
    svc.greenhouseAdd();
    expect(g()).toEqual({ added: true, login: { state: 'none', at: null }, task: null, view: 'none' });
    seedGh('ok');
    expect(g().login.at).toEqual(expect.any(Number));
  });

  it('adding again keeps a stored login', () => {
    seedGh('ok');
    svc.greenhouseAdd();
    expect(g().login.state).toBe('ok');
  });

  it('a state write on an integration that is not added changes nothing', () => {
    profile.setGreenhouse('ok');
    expect(g()).toMatchObject({ added: false, login: { state: 'none', at: null } });
  });

  it('Check now: a 200 with JSON → ok, inside the hold, with the exact request (accept JSON, no redirects)', async () => {
    seedGh('none');
    await check();
    expect(g().login.state).toBe('ok');
    expect(g().task).toEqual({ running: false });
    expect(ghLog.filter((l) => l.startsWith('get'))).toEqual([`get https://self.test/users/self held=true ${JSON.stringify({ headers: { accept: 'application/json' }, maxRedirects: 0, timeout: 10000 })}`]);
    expect(ghLog.at(-1)).toBe('release check');
  });

  it.each([
    ['none', 401, 'none'],
    ['ok', 401, 'expired'],
    ['expired', 401, 'expired'],
  ] as const)('Check now from %s, a %i answer → %s', async (from, status, to) => {
    seedGh(from);
    reply(status);
    await check();
    expect(g()).toMatchObject({ login: { state: to }, task: { running: false } });
    expect(g().task?.error).toBeUndefined();
  });

  it.each([
    ['a redirect', 302, ''],
    ['not acceptable', 406, ''],
    ['a server error', 500, '{"id":1}'],
    ['a 200 that is not JSON', 200, '<html>sign in</html>'],
    ['a 200 with JSON null', 200, 'null'],
  ])('Check now, %s: the error shows and the stored state does not change', async (_n, status, body) => {
    seedGh('ok');
    const at = g().login.at;
    reply(status, body);
    await check();
    expect(g()).toMatchObject({ login: { state: 'ok', at }, task: { running: false, error: GREENHOUSE_COPY.check } });
  });

  it('Check now when the browser cannot start shows the same error, releases the hold, and a second check then runs', async () => {
    seedGh('ok');
    ctxFails = true;
    await check();
    expect(g().task?.error).toBe(GREENHOUSE_COPY.check);
    expect(ghLog).toEqual(['acquire check', 'release check']);
    ctxFails = false;
    await check();
    expect(g()).toMatchObject({ login: { state: 'ok' }, task: { running: false } });
    expect(g().task?.error).toBeUndefined();
  });

  it('Check now is refused (409) while the view is open, while another check runs, and when not added', async () => {
    seedGh('ok');
    gh.state = 'open';
    expect(await status(() => svc.greenhouseCheck())).toEqual({ code: 409, message: GREENHOUSE_COPY.viewOpen });
    gh.state = 'none';
    let go!: () => void;
    grant = new Promise((r) => (go = r));
    svc.greenhouseCheck();
    expect(await status(() => svc.greenhouseCheck())).toEqual({ code: 409, message: GREENHOUSE_COPY.busy });
    go();
    await flush();
    profile.removeGreenhouse();
    expect(await status(() => svc.greenhouseCheck())).toEqual({ code: 409, message: GREENHOUSE_COPY.notAdded });
  });

  it('a check queued behind the browser, removed meanwhile: no request, no state, the task is dropped', async () => {
    seedGh('ok');
    let go!: () => void;
    grant = new Promise((r) => (go = r));
    svc.greenhouseCheck();
    expect(g().task).toEqual({ running: true });
    profile.removeGreenhouse();
    go();
    await flush();
    expect(ghLog.filter((l) => l.startsWith('get'))).toEqual([]);
    expect(g()).toEqual({ added: false, login: { state: 'none', at: null }, task: null, view: 'none' });
  });

  it('a shutdown while a check waits stops it quietly: no error on the row', async () => {
    seedGh('ok');
    grant = new Promise(() => undefined);
    svc.greenhouseCheck();
    svc.onModuleDestroy();
    await flush();
    expect(g().task).toEqual({ running: false });
  });

  it('a view login drops a finished check\'s error', async () => {
    seedGh('ok');
    reply(500);
    await check();
    expect(g().task?.error).toBe(GREENHOUSE_COPY.check);
    gh.onLogin();
    expect(g().task).toBeNull();
  });

  it('a view login keeps a running check', () => {
    seedGh('ok');
    grant = new Promise(() => undefined);
    svc.greenhouseCheck();
    gh.onLogin();
    expect(g().task).toEqual({ running: true });
  });

  it('Remove drops a finished check\'s error: adding again starts clean', async () => {
    seedGh('ok');
    reply(500);
    await check();
    expect(g().task?.error).toBe(GREENHOUSE_COPY.check);
    await svc.greenhouseRemove();
    svc.greenhouseAdd();
    expect(g().task).toBeNull();
  });

  it('the view needs the integration added (409), then starts it', () => {
    expect(() => svc.greenhouseView()).toThrow(GREENHOUSE_COPY.notAdded);
    svc.greenhouseAdd();
    svc.greenhouseView();
    expect(ghLog).toEqual(['view start']);
  });

  it('Log out: inside the hold, deletes only the cookies whose domain is exactly my.greenhouse.io, sets none', async () => {
    seedGh('ok');
    await svc.greenhouseLogout();
    expect(ghLog).toEqual(['acquire logout', 'clearCookies {"domain":"my.greenhouse.io"} held=true', 'release logout']);
    expect(g().login.state).toBe('none');
  });

  it('Log out and Remove are refused (409) while the view is open, and nothing is deleted', async () => {
    seedGh('ok');
    gh.state = 'starting';
    expect(await status(svc.greenhouseLogout())).toEqual({ code: 409, message: GREENHOUSE_COPY.viewOpen });
    expect(await status(svc.greenhouseRemove())).toEqual({ code: 409, message: GREENHOUSE_COPY.viewOpen });
    expect(ghLog).toEqual([]);
    expect(g().login.state).toBe('ok');
  });

  it('Log out and Remove answer 409 at once while an apply run holds the browser, and never wait for it; a chore or a check does not refuse', async () => {
    seedGh('ok');
    holders = ['run'];
    grant = new Promise(() => undefined); // the run never lets go
    expect(await status(svc.greenhouseLogout())).toEqual({ code: 409, message: GREENHOUSE_COPY.runHolds });
    expect(await status(svc.greenhouseRemove())).toEqual({ code: 409, message: GREENHOUSE_COPY.runHolds });
    expect(ghLog).toEqual([]); // no hold was asked for, nothing deleted
    expect(g()).toMatchObject({ added: true, login: { state: 'ok' } });
    holders = ['chore', 'check'];
    grant = Promise.resolve();
    await svc.greenhouseLogout();
    expect(g().login.state).toBe('none');
  });

  it('Check now answers 409 at once while an apply run holds the browser, and never queues behind it', async () => {
    seedGh('ok');
    holders = ['run'];
    grant = new Promise(() => undefined); // the run never lets go
    let threw: unknown = null;
    try {
      svc.greenhouseCheck();
    } catch (e) {
      threw = e;
    }
    await flush();
    expect(threw).toBeInstanceOf(HttpException);
    expect({ code: (threw as HttpException).getStatus(), message: (threw as HttpException).message }).toEqual({ code: 409, message: GREENHOUSE_COPY.runHolds });
    expect(g().task).toBeNull();
    expect(ghLog).toEqual([]);
    holders = ['chore'];
    grant = Promise.resolve();
    svc.greenhouseCheck();
    await flush();
    expect(ghLog).toContain('acquire check');
  });

  it('a check that gets an unexpected answer logs its coarse cause (status, or a code for a thrown error), never a body, cookie or email', async () => {
    const warns: string[] = [];
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void warns.push(JSON.stringify(m)));
    const per: Record<string, string[]> = {};
    const arms: [string, () => Promise<{ status(): number; text(): Promise<string> }>][] = [
      ['302', async () => ({ status: () => 302, text: async () => 'SECRET-BODY ada@example.com' })],
      ['406', async () => ({ status: () => 406, text: async () => 'x' })],
      ['500', async () => ({ status: () => 500, text: async () => 'x' })],
      ['non-json', async () => ({ status: () => 200, text: async () => 'SECRET-BODY ada@example.com <html>' })],
      ['dns', async () => { throw new Error('apiRequestContext.get: getaddrinfo ENOTFOUND SECRET-HOST ada@example.com'); }],
      ['timeout', async () => { throw Object.assign(new Error('Timeout 10000ms exceeded SECRET'), { name: 'TimeoutError' }); }],
      ['network', async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:9'); }],
      ['class', async () => { throw new RangeError('SECRET-MSG'); }],
    ];
    for (const [k, reply] of arms) {
      seedGh('ok');
      selfReply = reply;
      const n = warns.length;
      svc.greenhouseCheck();
      await flush();
      per[k] = warns.slice(n);
    }
    const ev = (k: string) => per[k].map((w) => JSON.parse(w)).filter((m) => m.event === 'greenhouse-self');
    expect([ev('302'), ev('406'), ev('500')]).toEqual([[{ event: 'greenhouse-self', status: 302 }], [{ event: 'greenhouse-self', status: 406 }], [{ event: 'greenhouse-self', status: 500 }]]);
    expect(ev('non-json')).toEqual([{ event: 'greenhouse-self', status: 200 }]);
    expect([ev('dns'), ev('timeout'), ev('network'), ev('class')]).toEqual([
      [{ event: 'greenhouse-self', code: 'dns' }],
      [{ event: 'greenhouse-self', code: 'timeout' }],
      [{ event: 'greenhouse-self', code: 'network' }],
      [{ event: 'greenhouse-self', code: 'RangeError' }],
    ]);
    expect(warns.join('')).not.toMatch(/SECRET|example\.com/);
    // the expected answers (200 JSON, 401) say nothing
    for (const [st, body] of [[200, '{"id":1}'], [401, '{}']] as const) {
      seedGh('ok');
      selfReply = async () => ({ status: () => st, text: async () => body });
      const n = warns.length;
      svc.greenhouseCheck();
      await flush();
      expect(warns.slice(n).filter((w) => w.includes('greenhouse-self'))).toEqual([]);
    }
  });

  it('Log out of an integration removed while it waited never re-adds it', async () => {
    seedGh('ok');
    let go!: () => void;
    grant = new Promise((r) => (go = r));
    const p = svc.greenhouseLogout();
    profile.removeGreenhouse();
    go();
    await p;
    expect(g().added).toBe(false);
  });

  it('a cookie delete that fails rejects, changes no state, drops no other state, and releases the hold for the next', async () => {
    seedGh('ok');
    seed('ok'); // LinkedIn's login rides along untouched
    clearFails = true;
    await expect(svc.greenhouseLogout()).rejects.toThrow(GREENHOUSE_COPY.logout);
    expect(g().login.state).toBe('ok');
    expect(li().login.state).toBe('ok');
    clearFails = false;
    await svc.greenhouseLogout();
    expect(g().login.state).toBe('none');
    expect(ghLog.filter((l) => l.startsWith('release'))).toEqual(['release logout', 'release logout']);
    expect(li().login.state).toBe('ok');
  });

  it('Remove: deletes the cookies in the hold, then clears the columns and the task; LinkedIn is untouched', async () => {
    seedGh('ok');
    seed('expired');
    await svc.greenhouseRemove();
    expect(ghLog).toEqual(['acquire remove', 'clearCookies {"domain":"my.greenhouse.io"} held=true', 'release remove']);
    expect(g()).toEqual({ added: false, login: { state: 'none', at: null }, task: null, view: 'none' });
    expect(li()).toMatchObject({ added: true, login: { state: 'expired' } });
  });

  it('Remove with a failing cookie delete keeps the integration added', async () => {
    seedGh('ok');
    clearFails = true;
    await expect(svc.greenhouseRemove()).rejects.toThrow(GREENHOUSE_COPY.remove);
    expect(g()).toMatchObject({ added: true, login: { state: 'ok' } });
  });

  it('a Greenhouse check does not touch the LinkedIn lane or task', async () => {
    seedGh('ok');
    await check();
    expect(li().task).toBeNull();
    expect(lane.busy).toBe(false);
  });

  describe('a frozen apply browser cannot hold the login forever', () => {
    const FAKE = { toFake: ['setTimeout', 'clearTimeout'] as ('setTimeout' | 'clearTimeout')[] };
    afterEach(() => vi.useRealTimers());
    const closes = () => ghLog.filter((l) => l === 'closeBrowser').length;

    it('Check now: held at 59 s, at 60 s the browser is closed, the hold released, the row shows the error, the state is unchanged', async () => {
      vi.useFakeTimers(FAKE);
      seedGh('ok');
      frozen = true;
      svc.greenhouseCheck();
      await vi.advanceTimersByTimeAsync(59_000);
      expect([g().task, held, closes()]).toEqual([{ running: true }, true, 0]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(g()).toMatchObject({ login: { state: 'ok' }, task: { running: false, error: GREENHOUSE_COPY.check } });
      expect([held, closes(), ghLog.at(-1)]).toEqual([false, 1, 'release check']);
      expect(ghLog.indexOf('closeBrowser')).toBeLessThan(ghLog.indexOf('release check')); // closed, then released
    });

    it('Log out: at 60 s it rejects with its own error, keeps the state, closes the browser and releases; the next Log out works', async () => {
      vi.useFakeTimers(FAKE);
      seedGh('ok');
      frozen = true;
      const out = status(svc.greenhouseLogout());
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await out).toEqual({ code: 500, message: GREENHOUSE_COPY.logout });
      expect([g().login.state, held, closes()]).toEqual(['ok', false, 1]);
      frozen = false;
      await svc.greenhouseLogout();
      expect(g().login.state).toBe('none');
      expect(closes()).toBe(1);
    });

    it('Remove: the same bound; the integration stays added with its own error', async () => {
      vi.useFakeTimers(FAKE);
      seedGh('ok');
      frozen = true;
      const out = status(svc.greenhouseRemove());
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await out).toEqual({ code: 500, message: GREENHOUSE_COPY.remove });
      expect(g()).toMatchObject({ added: true, login: { state: 'ok' } });
    });

    it('a slow but finishing check (30 s) completes normally: no close, state written', async () => {
      vi.useFakeTimers(FAKE);
      seedGh('none');
      selfReply = () => new Promise((r) => setTimeout(() => r({ status: () => 200, text: async () => '{"id":1}' }), 30_000));
      svc.greenhouseCheck();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(g()).toMatchObject({ login: { state: 'ok' }, task: { running: false } });
      expect(g().task?.error).toBeUndefined();
      expect(closes()).toBe(0);
    });

    it('a check that answers after its bound writes nothing', async () => {
      vi.useFakeTimers(FAKE);
      seedGh('none');
      selfReply = () => new Promise((r) => setTimeout(() => r({ status: () => 200, text: async () => '{"id":1}' }), 90_000));
      svc.greenhouseCheck();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(g()).toMatchObject({ login: { state: 'none' }, task: { running: false, error: GREENHOUSE_COPY.check } });
    });
  });
});
