// A frozen Chrome (SIGSTOP on the browser process this test launched) on real headless Chrome. www.linkedin.com maps
// to a local HTTPS server on a free port and every other name is NOTFOUND, so no LinkedIn host is contacted. Question: does an
// abort still end Check now and a read at once, and does close (so wipe and shutdown) finish and free the profile?
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openDb } from '../db/db';
import type { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService } from '../profile/profile.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { LinkedinViewer } from '../integrations/linkedin-viewer';
import { LinkedinBrowser } from './linkedin-browser';
import { LinkedinLane } from './linkedin-lane';

// The OS's free port, read once listening: a fixed one collides with any other run of this spec on the machine.
let PORT: number;
let tmp: string;
let srv: Server;
let home: string;
let b: LinkedinBrowser;
let frozen: number[] = [];

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'jh-frozen-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(tmp, 'key.pem'), '-out', join(tmp, 'cert.pem'), '-days', '1', '-subj', '/CN=www.linkedin.com'], { stdio: 'ignore' });
  srv = createServer({ key: readFileSync(join(tmp, 'key.pem')), cert: readFileSync(join(tmp, 'cert.pem')) }, (_q, s) => {
    s.setHeader('content-type', 'text/html');
    s.end('<!doctype html><p>feed</p>');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  PORT = (srv.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise((r) => srv?.close(r));
  rmSync(tmp, { recursive: true, force: true });
});
beforeEach(async () => {
  home = mkdtempSync(join(tmp, 'home-'));
  // A lane whose first gap is long past: this test is about the browser, not the 30-90 s wait.
  let first = true;
  const lane = new LinkedinLane(() => (first ? ((first = false), Date.now() - 1e7) : Date.now()));
  b = new LinkedinBrowser({
    home,
    lane,
    userAgent: async () => 'Mozilla/5.0 Chrome/150',
    launch: (dir, o) =>
      chromium.launchPersistentContext(dir, { ...o, ignoreHTTPSErrors: true, args: [...((o?.args ?? []) as string[]), `--host-resolver-rules=MAP www.linkedin.com 127.0.0.1:${PORT}, MAP * ~NOTFOUND`] }),
  });
  const p = await b.page();
  await p.goto('https://www.linkedin.com/feed/');
  await p.close();
  // A Chrome launch: about 170 ms idle, past the 10 s default once under a full parallel suite; the file's own 60 s bound.
}, 60_000);
afterEach(async () => {
  // Never leave a stopped process behind: continue and kill only the ones this test stopped.
  for (const pid of frozen) for (const sig of ['SIGCONT', 'SIGKILL'] as const) try { process.kill(pid, sig); } catch { /* gone */ }
  frozen = [];
  await b.close();
});

/** The browser process this test launched, found by /proc scan (not the code under test's lock-file lookup). */
function browserPid(): number {
  const arg = `--user-data-dir=${join(home, 'chrome-profile')}`;
  const pids = execFileSync('ls', ['/proc']).toString().split('\n').filter((x) => /^\d+$/.test(x)).map(Number).filter((pid) => {
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      return cmd.includes(arg) && !cmd.some((a) => a.startsWith('--type='));
    } catch {
      return false;
    }
  });
  expect(pids).toHaveLength(1);
  return pids[0];
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return !readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].startsWith('Z');
  } catch {
    return false;
  }
};
/** Running processes (not zombies) in process group `pgid`, from /proc. */
const groupMembers = (pgid: number) =>
  execFileSync('ls', ['/proc']).toString().split('\n').filter((x) => /^\d+$/.test(x)).map(Number).filter((pid) => {
    try {
      const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
      return f[0] !== 'Z' && Number(f[2]) === pgid;
    } catch {
      return false;
    }
  });
const freeze = () => {
  const pid = browserPid();
  process.kill(pid, 'SIGSTOP');
  frozen.push(pid);
  return pid;
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Whether the profile directory stays gone: Chrome's helpers, if still alive, recreate it within about 200 ms. */
const profileStaysGone = async () => {
  const dir = join(home, 'chrome-profile');
  const seen = [existsSync(dir)];
  await wait(1_500);
  seen.push(existsSync(dir));
  return seen;
};
/** Aborts after `ms` and returns how long the call took to reject, and with what. */
async function abortAfter(call: (s: AbortSignal) => Promise<unknown>, ms: number) {
  const ctl = new AbortController();
  const reason = new Error('shutting down');
  const t0 = Date.now();
  setTimeout(() => ctl.abort(reason), ms);
  const out = await call(ctl.signal).then(
    (v) => ({ v }),
    (e: unknown) => ({ e }),
  );
  return { ms: Date.now() - t0, rejectedWithReason: 'e' in out && out.e === reason };
}

describe('a frozen Chrome', { timeout: 60_000 }, () => {
  it('Check now: an abort 1 s in rejects with the reason at once', async () => {
    freeze();
    const r = await abortAfter((s) => b.check(s), 1_000);
    expect(r.rejectedWithReason).toBe(true);
    expect(r.ms).toBeLessThan(1_500);
  });

  it('a LinkedIn read: an abort 1 s in rejects with the reason at once', async () => {
    freeze();
    const r = await abortAfter((s) => b.read('https://www.linkedin.com/jobs/view/1', s), 1_000);
    expect(r.rejectedWithReason).toBe(true);
    expect(r.ms).toBeLessThan(1_500);
  });

  it('close ends within its 10 s bound by killing that Chrome; wipe then removes the profile and a new page works', async () => {
    const pid = freeze();
    expect(groupMembers(pid).length).toBeGreaterThan(1); // the browser leads a group with its helpers
    const t0 = Date.now();
    await b.close();
    const ms = Date.now() - t0;
    expect(ms).toBeGreaterThanOrEqual(10_000);
    expect(ms).toBeLessThan(12_000);
    // Nothing of that Chrome is left the moment close returns: no helper survives to write into the profile.
    expect(groupMembers(pid)).toEqual([]);
    await b.wipe();
    expect(existsSync(join(home, 'chrome-profile'))).toBe(false);
    const p = await b.page();
    expect((await p.goto('https://www.linkedin.com/feed/'))?.status()).toBe(200);
    await p.close();
  });

  it('the whole Chrome frozen, helpers too: close kills every process of it, so none is left stopped', async () => {
    const pid = browserPid();
    const members = groupMembers(pid);
    expect(members.length).toBeGreaterThan(1);
    for (const m of members) {
      process.kill(m, 'SIGSTOP');
      frozen.push(m);
    }
    await b.close();
    expect(groupMembers(pid)).toEqual([]);
  });

  it('wipe of a frozen Chrome: the profile is gone and stays gone (no helper of that Chrome survives to recreate it)', async () => {
    freeze();
    await b.wipe();
    expect(await profileStaysGone()).toEqual([false, false]);
  });

  it('shutdown with a live view open: the view closes, then the browser, both within their bounds', async () => {
    const lane = new LinkedinLane();
    const viewer = new LinkedinViewer(lane, b, {} as ProfileService);
    viewer.start();
    for (let i = 0; i < 100 && viewer.state !== 'open'; i++) await wait(100);
    expect(viewer.state).toBe('open');
    freeze();
    const t0 = Date.now();
    await viewer.close('shutdown');
    await b.close();
    const totalMs = Date.now() - t0;
    console.log(JSON.stringify({ totalMs, laneBusy: lane.busy }));
    expect(lane.busy).toBe(false);
    expect(totalMs).toBeLessThan(22_000);
  });

  it('Log out: the sign-out is given up at 15 s, the wipe kills that Chrome, the login is none, the lane is free and the profile stays gone', async () => {
    const handle = await openDb(home);
    try {
      const profile = new ProfileService(handle, {} as PipelineService, home);
      profile.addLinkedin();
      profile.setLinkedinLogin('ok', 'check');
      const lane = new LinkedinLane();
      const svc = new IntegrationsService(profile, lane, b, { read: async () => ({ text: '' }) }, { state: 'none' } as unknown as LinkedinViewer);
      const pid = freeze();
      const t0 = Date.now();
      await svc.logout();
      const ms = Date.now() - t0;
      console.log(JSON.stringify({ logoutMs: ms }));
      expect(ms).toBeLessThan(27_000);
      expect([profile.linkedin().login.state, lane.busy, alive(pid)]).toEqual(['none', false, false]);
      expect(await profileStaysGone()).toEqual([false, false]);
    } finally {
      handle.close();
    }
  });

  it('Remove while a cold Chrome launch takes 20 s: one launch only, no Chrome of that profile later, the profile stays gone', { timeout: 120_000 }, async () => {
    // A profile that holds a login, then a fresh browser instance on it whose launch resolves 20 s late.
    // A persistent cookie (with an expiry: a session cookie is not written to disk), confirmed by a fresh instance.
    await (await b.context()).addCookies([{ name: 'li_at', value: 'x', domain: '.www.linkedin.com', path: '/', secure: true, expires: Math.floor(Date.now() / 1000) + 86_400 }]);
    await b.close();
    const check = new LinkedinBrowser({ home, lane: new LinkedinLane(), userAgent: async () => 'Mozilla/5.0 Chrome/150', launch: (dir, o) => chromium.launchPersistentContext(dir, o) });
    expect(await check.hasSession()).toBe(true);
    await check.close();
    let launches = 0;
    const slow = new LinkedinBrowser({
      home,
      lane: new LinkedinLane(),
      userAgent: async () => 'Mozilla/5.0 Chrome/150',
      launch: async (dir, o) => {
        launches++;
        const c = await chromium.launchPersistentContext(dir, { ...o, ignoreHTTPSErrors: true, args: [...((o?.args ?? []) as string[]), `--host-resolver-rules=MAP www.linkedin.com 127.0.0.1:${PORT}, MAP * ~NOTFOUND`] });
        await wait(20_000);
        return c;
      },
    });
    const handle = await openDb(home);
    try {
      const profile = new ProfileService(handle, {} as PipelineService, home);
      profile.addLinkedin();
      profile.setLinkedinLogin('ok', 'check');
      const lane = new LinkedinLane();
      const svc = new IntegrationsService(profile, lane, slow, { read: async () => ({ text: '' }) }, { state: 'none' } as unknown as LinkedinViewer);
      await svc.remove();
      expect([profile.linkedin().added, lane.busy]).toEqual([false, false]);
      await wait(20_000); // past the late launch and any sign-out it would have resumed
      const browsers = execFileSync('ls', ['/proc']).toString().split('\n').filter((x) => /^\d+$/.test(x)).filter((pid) => {
        try {
          return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(join(home, 'chrome-profile'));
        } catch {
          return false;
        }
      });
      console.log(JSON.stringify({ launches, browsers: browsers.length, dir: existsSync(join(home, 'chrome-profile')) }));
      expect([launches, browsers.length, existsSync(join(home, 'chrome-profile'))]).toEqual([1, 0, false]);
    } finally {
      handle.close();
      await slow.close();
    }
  });

  it.each([
    ['Remove', false],
    ['Log out', false],
    ['Log out, then a new launch', true],
    ['Log out with a shutdown close 1 s in', false],
  ] as const)('%s while the first launch lands only after 40 s: one Chrome at a time, the profile ends gone, nothing left running', { timeout: 150_000 }, async (op, reopen) => {
    await (await b.context()).addCookies([{ name: 'li_at', value: 'x', domain: '.www.linkedin.com', path: '/', secure: true, expires: Math.floor(Date.now() / 1000) + 86_400 }]);
    await b.close();
    const profileDir = join(home, 'chrome-profile');
    const pidsOf = () => execFileSync('ls', ['/proc']).toString().split('\n').filter((x) => /^\d+$/.test(x)).filter((pid) => {
      try {
        const a = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
        return a.includes(`--user-data-dir=${profileDir}`) && !a.some((x) => x.startsWith('--type='));
      } catch {
        return false;
      }
    });
    const browsersOf = () => pidsOf().length;
    let most = 0;
    let before: string[] = [];
    let wipedUnderChrome = false;
    const sampler = setInterval(() => {
      const now = pidsOf();
      // There in two looks running: Chrome copies itself to start a helper, and until the copy has become that helper (up to 66 ms
      // measured) it has the browser's own command line.
      most = Math.max(most, now.filter((pid) => before.includes(pid)).length);
      before = now;
      // The wipe must never delete the profile while a Chrome of it still runs.
      if (now.length > 0 && !existsSync(profileDir)) wipedUnderChrome = true;
    }, 200);
    let launches = 0;
    const late = new LinkedinBrowser({
      home,
      lane: new LinkedinLane(),
      userAgent: async () => 'Mozilla/5.0 Chrome/150',
      launch: async (dir, o) => {
        const n = ++launches;
        const c = await chromium.launchPersistentContext(dir, { ...o, ignoreHTTPSErrors: true, args: [...((o?.args ?? []) as string[]), `--host-resolver-rules=MAP www.linkedin.com 127.0.0.1:${PORT}, MAP * ~NOTFOUND`] });
        if (n === 1) await wait(40_000);
        return c;
      },
    });
    const handle = await openDb(home);
    try {
      const profile = new ProfileService(handle, {} as PipelineService, home);
      profile.addLinkedin();
      profile.setLinkedinLogin('ok', 'check');
      const lane = new LinkedinLane();
      const svc = new IntegrationsService(profile, lane, late, { read: async () => ({ text: '' }) }, { state: 'none' } as unknown as LinkedinViewer);
      const done = op === 'Remove' ? svc.remove() : svc.logout();
      if (op.includes('shutdown')) {
        await wait(1_000);
        await late.close();
        expect(browsersOf()).toBe(0); // the shutdown close also waited for the launch, then closed it
      }
      await done;
      expect([existsSync(profileDir), lane.busy]).toEqual([false, false]);
      if (reopen) {
        const p = await late.page();
        expect((await p.goto('https://www.linkedin.com/feed/'))?.status()).toBe(200);
        await p.close();
        await late.wipe();
      }
      await wait(3_000);
      clearInterval(sampler);
      console.log(JSON.stringify({ op, launches, most, wipedUnderChrome, left: browsersOf(), dir: existsSync(profileDir) }));
      expect([most, wipedUnderChrome, browsersOf(), existsSync(profileDir)]).toEqual([1, false, 0, false]);
    } finally {
      clearInterval(sampler);
      handle.close();
      await late.close();
    }
  });

  it('control, not frozen: Check now finishes on its own (unknown at about 5 s), so the arms above wait on Chrome, not the gap', async () => {
    const t0 = Date.now();
    expect(await b.check(new AbortController().signal)).toEqual({ kind: 'error', reason: 'unknown' });
    expect(Date.now() - t0).toBeLessThan(8_000);
  });

  it('a Chrome that is not frozen closes at once, never killed; its wipe stays gone', async () => {
    const pid = browserPid();
    const t0 = Date.now();
    await b.wipe();
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(alive(pid)).toBe(false);
    expect(await profileStaysGone()).toEqual([false, false]);
  });
});
