import { ConsoleLogger, Logger } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, type DbHandle } from '../db/db';
import type { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService } from '../profile/profile.service';
import { LinkedinBrowser, type PersistentLauncher } from '../reader/linkedin-browser';
import { LinkedinLane } from '../reader/linkedin-lane';
import { IntegrationsService } from './integrations.service';
import type { LinkedinViewer } from './linkedin-viewer';

const noView = { state: 'none', onLogin: () => undefined } as unknown as LinkedinViewer;

// The JSON line each event prints, as the app prints it: ConsoleLogger({ json: true }) on stdout.
let out: string[];
let home: string;
let handle: DbHandle;
const events = () => out.map((l) => JSON.parse(l).message).filter((m) => typeof m === 'object' && m !== null);
beforeEach(async () => {
  out = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => (out.push(String(s)), true));
  Logger.overrideLogger(new ConsoleLogger({ json: true }));
  home = mkdtempSync(join(tmpdir(), 'jh-logging $|[*-'));
  handle = await openDb(home);
});
afterEach(() => {
  Logger.overrideLogger(new ConsoleLogger());
  vi.restoreAllMocks();
  handle.close();
  rmSync(home, { recursive: true, force: true });
});

it('lane: acquire (with who it waited for and how long) and release', async () => {
  let t = 1_000;
  const lane = new LinkedinLane(() => t, () => 0);
  const first = lane.hold('run');
  const second = lane.acquire('view', new AbortController().signal);
  t += 5_000;
  first();
  const releaseView = await second;
  t += 2_000;
  releaseView();
  expect(events()).toEqual([
    { event: 'lane-acquire', label: 'run', waitedMs: 0, holders: [] },
    { event: 'lane-release', label: 'run', heldMs: 5_000 },
    { event: 'lane-acquire', label: 'view', waitedMs: 5_000, holders: ['run'] },
    { event: 'lane-release', label: 'view', heldMs: 2_000 },
  ]);
});

it('chrome-launch says whether the profile has a login; the cookie value is never logged', async () => {
  const launch = (cookies: { name: string; value: string }[]): PersistentLauncher => async () => ({ on: () => undefined, close: async () => undefined, cookies: async () => cookies }) as never;
  const mk = (l: PersistentLauncher) => new LinkedinBrowser({ home, lane: new LinkedinLane(), launch: l, userAgent: async () => 'Chrome/1' });
  await mk(launch([{ name: 'li_at', value: 'SECRET-COOKIE' }])).context();
  await mk(launch([{ name: 'other', value: 'SECRET-COOKIE' }])).context();
  await new Promise((r) => setImmediate(r)); // the launch logs its session read after it returns
  expect(events().filter((e) => e.event === 'chrome-launch')).toEqual([
    { event: 'chrome-launch', session: true },
    { event: 'chrome-launch', session: false },
  ]);
  expect(out.join('')).not.toContain('SECRET');
});

describe('the cookie read right after launch is bounded at 5 s', () => {
  afterEach(() => vi.useRealTimers());
  const slow = (ms: number | null, names: string[]): PersistentLauncher => async () =>
    ({ on: () => undefined, close: async () => undefined, cookies: () => new Promise((r) => ms !== null && setTimeout(() => r(names.map((name) => ({ name, value: 'v' }))), ms)) }) as never;
  const started = (l: PersistentLauncher) => {
    let done = false;
    void new LinkedinBrowser({ home, lane: new LinkedinLane(), launch: l, userAgent: async () => 'Chrome/1' }).context().then(() => (done = true));
    return () => done;
  };

  it('a read that never answers: the launch never waits on it; logged once at 5 s as no session', async () => {
    vi.useFakeTimers();
    const done = started(slow(null, []));
    await vi.advanceTimersByTimeAsync(0);
    expect(done()).toBe(true);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(events().filter((e) => String(e.event).startsWith('chrome'))).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(events().filter((e) => String(e.event).startsWith('chrome'))).toEqual([{ event: 'chrome-launch', session: false, cookies: 'timed-out' }]);
  });

  it('a slow read inside the bound keeps its answer; nothing fires later', async () => {
    vi.useFakeTimers();
    const done = started(slow(4_000, ['li_at']));
    await vi.advanceTimersByTimeAsync(0);
    expect(done()).toBe(true);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(vi.getTimerCount()).toBe(0); // the bound's timer is cleared with the answer
    await vi.advanceTimersByTimeAsync(60_000);
    expect(events().filter((e) => String(e.event).startsWith('chrome'))).toEqual([{ event: 'chrome-launch', session: true }]);
  });

  it('hasSession timing out twice warns once, naming the bound, never a cookie', async () => {
    vi.useFakeTimers();
    let n = 0;
    const l: PersistentLauncher = async () =>
      ({ on: () => undefined, close: async () => undefined, cookies: () => (++n === 1 ? Promise.resolve([{ name: 'li_at', value: 'SECRET-COOKIE' }]) : new Promise(() => undefined)) }) as never;
    const b = new LinkedinBrowser({ home, lane: new LinkedinLane(), launch: l, userAgent: async () => 'Chrome/1' });
    await b.context();
    for (let i = 0; i < 2; i++) {
      const p = b.hasSession();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await p).toBe(false);
    }
    expect(events().filter((e) => e.event === 'cookie-read')).toEqual([{ event: 'cookie-read', outcome: 'timed-out', boundMs: 5_000 }]);
    expect(out.join('')).not.toContain('SECRET');
  });

  it('a read that fails is no session, without the timeout mark', async () => {
    const l: PersistentLauncher = async () => ({ on: () => undefined, close: async () => undefined, cookies: async () => Promise.reject(new Error('gone')) }) as never;
    await new LinkedinBrowser({ home, lane: new LinkedinLane(), launch: l, userAgent: async () => 'Chrome/1' }).context();
    await new Promise((r) => setImmediate(r));
    expect(events().filter((e) => e.event === 'chrome-launch')).toEqual([{ event: 'chrome-launch', session: false }]);
  });
});

it('linkedin-state carries from, to, cause and the read outcome\'s session as liAt; an unchanged state logs nothing', () => {
  const profile = new ProfileService(handle, {} as PipelineService, home);
  profile.addLinkedin();
  profile.setLinkedinLogin('ok', 'check', { liAt: true });
  profile.setLinkedinLogin('ok', 'check', { liAt: true });
  profile.linkedinReadOutcome({ kind: 'wall', wall: 'authwall', session: false });
  expect(events()).toEqual([
    { event: 'linkedin-state', from: 'none', to: 'ok', cause: 'check', liAt: true },
    { event: 'linkedin-state', from: 'ok', to: 'expired', cause: 'read', wall: 'authwall', liAt: false },
  ]);
});

it('a state write that fails logs no state change', () => {
  const profile = new ProfileService(handle, {} as PipelineService, home);
  profile.addLinkedin();
  vi.spyOn(profile as unknown as { store(): void }, 'store').mockImplementation(() => {
    throw new Error('disk full');
  });
  expect(() => profile.setLinkedinLogin('ok', 'check')).toThrow('disk full');
  expect(events()).toEqual([]);
});

it('a Check now that finds the login logs cause check with liAt true (service level)', async () => {
  const profile = new ProfileService(handle, {} as PipelineService, home);
  profile.addLinkedin();
  const svc = new IntegrationsService(profile, new LinkedinLane(), { check: async () => ({ kind: 'ok' }) } as unknown as LinkedinBrowser, { read: async () => ({ text: '' }) }, noView, {} as never, { state: 'none' } as never);
  svc.startTask('check');
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  svc.onModuleDestroy();
  expect(events().filter((e) => e.event === 'linkedin-state')).toEqual([{ event: 'linkedin-state', from: 'none', to: 'ok', cause: 'check', liAt: true }]);
});

it('task: one line per finished task with its outcome, nothing from the page text', async () => {
  const profile = new ProfileService(handle, {} as PipelineService, home);
  profile.addLinkedin();
  const browser = { check: async () => ({ kind: 'ok' }) } as unknown as LinkedinBrowser;
  let fail = false;
  const svc = new IntegrationsService(profile, new LinkedinLane(), browser, {
    read: async () => {
      if (fail) throw new Error('SECRET-PAGE');
      return { text: 'SECRET-PAGE' };
    },
  }, noView, {} as never, { state: 'none' } as never);
  svc.startTask('check');
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  svc.startTask('profile');
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  fail = true;
  svc.startTask('profile');
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  svc.onModuleDestroy();
  expect(events().filter((e) => e.event === 'task')).toEqual([
    { event: 'task', kind: 'check', outcome: 'done' },
    { event: 'task', kind: 'profile', outcome: 'done' },
    { event: 'task', kind: 'profile', outcome: 'failed' },
  ]);
  expect(out.join('')).not.toContain('SECRET');
});

it('task: one stopped by shutdown while it waits for the lane logs stopped', async () => {
  const profile = new ProfileService(handle, {} as PipelineService, home);
  profile.addLinkedin();
  const lane = new LinkedinLane();
  lane.hold('run');
  const svc = new IntegrationsService(profile, lane, {} as LinkedinBrowser, { read: async () => ({ text: '' }) }, noView, {} as never, { state: 'none' } as never);
  svc.startTask('check');
  svc.onModuleDestroy();
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  expect(events().filter((e) => e.event === 'task')).toEqual([{ event: 'task', kind: 'check', outcome: 'stopped' }]);
});

describe('an aborted Check now is not a wedged cookie store', () => {
  afterEach(() => vi.useRealTimers());
  it('abort while its cookie read hangs: no cookie-read timeout is logged (so a later real one still is)', async () => {
    vi.useFakeTimers();
    let n = 0;
    const page = { goto: async () => ({ status: () => 200 }), url: () => 'https://www.linkedin.com/feed/', $: async () => null, isClosed: () => false, close: async () => undefined };
    const l: PersistentLauncher = async () =>
      ({ on: () => undefined, close: async () => undefined, newPage: async () => page, cookies: () => (++n === 1 ? Promise.resolve([]) : new Promise(() => undefined)) }) as never;
    const lane = { withNavigation: <T>(fn: (m: () => void) => Promise<T>) => fn(() => undefined) } as unknown as LinkedinLane;
    const b = new LinkedinBrowser({ home, lane, launch: l, userAgent: async () => 'Chrome/1' });
    const ctl = new AbortController();
    const reason = new Error('shutting down');
    const p = b.check(ctl.signal).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(100);
    expect(n).toBe(2); // the check's own cookie read is the one hanging
    ctl.abort(reason);
    expect(await p).toBe(reason);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events().filter((e) => e.event === 'cookie-read')).toEqual([]);
  });
});
