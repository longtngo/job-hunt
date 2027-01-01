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
import type { CareerService } from '../career/career.service';
import { putCareer, readCareer } from '../career/state';
import { COPY, IntegrationsService } from './integrations.service';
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
  svc = new IntegrationsService(profile, lane, browser, reader, viewer as unknown as LinkedinViewer);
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
    svc = new IntegrationsService(profile, lane, browser, { read: async (url) => (log.push(`read ${url} busy=${lane.busy}`), readPage(url)) }, viewer as unknown as LinkedinViewer, career as unknown as CareerService);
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
