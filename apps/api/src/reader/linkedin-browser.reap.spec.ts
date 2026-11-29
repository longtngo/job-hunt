// Final review C3: a Chrome left on the apply profile by a launch that froze is killed (verified: lock, cmdline, no --type), never by pattern.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, mkdtempSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { LinkedinBrowser } from './linkedin-browser';
import type { LinkedinLane } from './linkedin-lane';

const alive = (pid: number) => {
  try {
    return !readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].startsWith('Z'); // a killed child not yet reaped is a zombie
  } catch {
    return false;
  }
};

for (const reapOrphan of [true, false]) {
  it(`reapOrphan ${reapOrphan}: a launch that fails leaves a Chrome on the profile; ${reapOrphan ? 'it is killed, and a second one before the next launch too' : 'nothing is killed'}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'jh-reap-'));
    const dir = join(home, 'chrome-profile');
    mkdirSync(dir);
    const kids: number[] = [];
    const chrome = async () => {
      const k = spawn('bash', ['-c', 'sleep 60; true', `--user-data-dir=${dir}`], { stdio: 'ignore', detached: true });
      kids.push(k.pid!);
      await new Promise((r) => setTimeout(r, 200));
      try { unlinkSync(join(dir, 'SingletonLock')); } catch { /* none */ }
      symlinkSync(`${hostname()}-${k.pid}`, join(dir, 'SingletonLock'));
      return k.pid!;
    };
    let calls = 0;
    let secondAliveAtLaunch: boolean | undefined;
    let second = 0;
    const launch = async () => {
      if (++calls === 1) {
        await chrome();
        throw new Error('Timeout 60000ms exceeded');
      }
      secondAliveAtLaunch = alive(second);
      return { on: () => undefined, newPage: async () => ({}), cookies: async () => [], close: async () => undefined } as never;
    };
    try {
      const b = new LinkedinBrowser({ home, lane: {} as LinkedinLane, launch, userAgent: async () => 'Chrome/1', reapOrphan });
      await expect(b.context()).rejects.toThrow();
      expect(alive(kids[0])).toBe(!reapOrphan);
      second = await chrome(); // a Chrome appears between launches
      await b.context();
      expect(secondAliveAtLaunch).toBe(!reapOrphan);
      await b.close();
    } finally {
      for (const p of kids) try { process.kill(-p, 'SIGKILL'); } catch { /* gone */ }
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);
}
