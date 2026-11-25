// Without /proc (macOS) a lock's pid cannot be verified: close() never kills on it (the reviewer's noproc arm).
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { chromePidOf, LinkedinBrowser } from './linkedin-browser';
import type { LinkedinLane } from './linkedin-lane';

vi.mock('node:fs', async (orig) => {
  const m = await orig<typeof import('node:fs')>();
  return { ...m, existsSync: (p: string) => (p === '/proc' ? false : m.existsSync(p)) };
});

afterEach(() => vi.useRealTimers());

it('no /proc: a lock that names a live process (here one that even carries the profile argument) is never killed', async () => {
  const home = mkdtempSync(join(tmpdir(), 'jh-noproc $|[*-x'));
  const dir = join(home, 'chrome-profile');
  mkdirSync(dir);
  const victim = spawn('bash', ['-c', 'sleep 60', `--user-data-dir=${dir}`], { stdio: 'ignore', detached: true });
  const exited = new Promise<string | null>((r) => victim.on('exit', (_c, sig) => r(sig)));
  try {
    await new Promise((r) => setTimeout(r, 200));
    symlinkSync(`${hostname()}-${victim.pid}`, join(dir, 'SingletonLock'));
    expect(chromePidOf(dir)).toBeUndefined();
    const launch = async () => ({ on: () => undefined, newPage: async () => ({}), cookies: async () => [], close: () => new Promise(() => undefined) }) as never;
    const b = new LinkedinBrowser({ home, lane: {} as LinkedinLane, launch, userAgent: async () => 'Chrome/1' });
    await b.context();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const closing = b.close();
    await vi.advanceTimersByTimeAsync(11_000);
    await closing;
    vi.useRealTimers();
    const sig = await Promise.race([exited, new Promise((r) => setTimeout(() => r('alive'), 500))]);
    expect(sig).toBe('alive');
  } finally {
    try { process.kill(-victim.pid!, 'SIGKILL'); } catch { /* gone */ }
    rmSync(home, { recursive: true, force: true });
  }
});
