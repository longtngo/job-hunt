// The real LinkedinViewer and LinkedinBrowser on real headless Chrome: www.linkedin.com maps to a local HTTPS server on
// a free port and every other name is NOTFOUND, so no LinkedIn host is contacted. Question: does a poller see every change the
// page makes, and a frame of a page that never changes?
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ViewFrame } from '@jh/shared';
import type { ProfileService } from '../profile/profile.service';
import { LinkedinBrowser } from '../reader/linkedin-browser';
import { LinkedinLane } from '../reader/linkedin-lane';
import { LinkedinViewer } from './linkedin-viewer';

// The OS's free port, read once listening: a fixed one collides with any other run of this spec on the machine.
let PORT: number;
const STILL = '<!doctype html><h1>Sign in</h1><form><input name=u><input type=password><button>Sign in</button></form>';
// Changes once, 1 s after load, then stays still; the beacon tells the server when.
const ONCE = `<!doctype html><h1 id=h>Sign in</h1><script>addEventListener('load', () => setTimeout(() => {
  document.getElementById('h').textContent = 'CHANGED ONCE'; document.body.style.background = '#c00'; fetch('/changed');
}, 1000))</script>`;

let tmp: string;
let srv: Server;
let browser: LinkedinBrowser;
let body = STILL;
let changedAt: number | undefined;
/** Runs when the view's guard starts installing its context route. */
let onRoute: (() => void) | undefined;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'jh-view-frames-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(tmp, 'key.pem'), '-out', join(tmp, 'cert.pem'), '-days', '1', '-subj', '/CN=www.linkedin.com'], { stdio: 'ignore' });
  srv = createServer({ key: readFileSync(join(tmp, 'key.pem')), cert: readFileSync(join(tmp, 'cert.pem')) }, (q, s) => {
    if (q.url === '/changed') changedAt = Date.now();
    s.setHeader('content-type', 'text/html');
    s.end(q.url === '/changed' ? '' : body);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  PORT = (srv.address() as AddressInfo).port;
  browser = new LinkedinBrowser({
    home: join(tmp, 'home'),
    lane: new LinkedinLane(),
    userAgent: async () => 'Mozilla/5.0 Chrome/150',
    launch: async (dir, o) => {
      const ctx = await chromium.launchPersistentContext(dir, { ...o, ignoreHTTPSErrors: true, args: [...((o?.args ?? []) as string[]), `--host-resolver-rules=MAP www.linkedin.com 127.0.0.1:${PORT}, MAP * ~NOTFOUND`] });
      const route = ctx.route.bind(ctx);
      ctx.route = (...a: Parameters<typeof route>) => (onRoute?.(), route(...a));
      return ctx;
    },
  });
});
afterAll(async () => {
  await browser?.close();
  await new Promise((r) => srv?.close(r));
  rmSync(tmp, { recursive: true, force: true });
});

/** Polls the view like the client (a poll each 100 ms) for `ms`, recording each new image with its arrival time. */
async function watch(viewer: LinkedinViewer, ms: number, stop?: (frames: { at: number; jpeg: string }[]) => boolean) {
  const frames: { at: number; jpeg: string }[] = [];
  const states: string[] = [];
  const t0 = Date.now();
  let after = 0;
  while (Date.now() - t0 < ms && !stop?.(frames)) {
    const f = (await Promise.race([viewer.frame(after), new Promise((r) => setTimeout(() => r(null), 1000))])) as ViewFrame | null;
    if (f) {
      after = f.seq;
      states.push(f.reason ? `${f.state}:${f.reason}` : f.state);
      if (f.jpeg && f.jpeg !== frames.at(-1)?.jpeg) frames.push({ at: Date.now(), jpeg: f.jpeg });
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return { frames, states, t0 };
}

describe('a view closed while its guard installs (real Chrome)', { timeout: 60_000 }, () => {
  it.each([0, 1, 2, 3])('close 1 ms after the route starts (run %i): no route is left, a new page loads LinkedIn, a new view opens', async () => {
    body = STILL;
    const viewer = new LinkedinViewer(new LinkedinLane(), browser, {} as ProfileService);
    let closing: Promise<void> | undefined;
    onRoute = () => void setTimeout(() => (closing = viewer.close('delete')), 1);
    viewer.start();
    const t0 = Date.now();
    while (!closing && Date.now() - t0 < 10_000) await new Promise((r) => setTimeout(r, 2));
    onRoute = undefined;
    await closing;
    await new Promise((r) => setTimeout(r, 500));
    const page = await browser.page();
    const loaded = await page.goto('https://www.linkedin.com/jobs/view/1').then((r) => r?.status(), (e: Error) => e.message.split('\n')[0]);
    await page.close();
    expect(loaded).toBe(200);
    const next = new LinkedinViewer(new LinkedinLane(), browser, {} as ProfileService);
    next.start();
    const { frames, states } = await watch(next, 8_000, (f) => f.length > 0);
    await next.close('delete');
    expect(states).not.toContain('closed:error');
    expect(frames.length).toBeGreaterThan(0);
  });
});

describe('live view frames on real Chrome', { timeout: 60_000 }, () => {
  it('a still login page yields a frame within 3 s of open', async () => {
    body = STILL;
    const viewer = new LinkedinViewer(new LinkedinLane(), browser, {} as ProfileService);
    viewer.start();
    const { frames, states, t0 } = await watch(viewer, 6_000, (f) => f.length > 0);
    await viewer.close('delete');
    expect(states).not.toContain('closed:error');
    expect(frames[0]?.at - t0).toBeLessThan(3_000);
  });

  it('a page that changes once after load and then stays still: a new image with the change within 500 ms', async () => {
    body = ONCE;
    changedAt = undefined;
    const viewer = new LinkedinViewer(new LinkedinLane(), browser, {} as ProfileService);
    viewer.start();
    const { frames, states } = await watch(viewer, 8_000, () => changedAt !== undefined && Date.now() - changedAt > 1_500);
    await viewer.close('delete');
    expect(states).not.toContain('closed:error');
    expect(changedAt).toBeDefined();
    const before = frames.filter((f) => f.at < changedAt!).at(-1);
    const after = frames.find((f) => f.at >= changedAt!);
    expect(before).toBeDefined();
    expect(after && after.at - changedAt!).toBeLessThan(500);
    expect(after?.jpeg).not.toBe(before?.jpeg);
  });
});
