// Back in the live view on real headless Chrome: www.linkedin.com maps to a local HTTPS server on a free port and every other
// name is NOTFOUND, so no LinkedIn host is contacted. The first LinkedIn page's previous entry is the tab's about:blank.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ViewFrame } from '@jh/shared';
import type { ProfileService } from '../profile/profile.service';
import { LinkedinBrowser } from '../reader/linkedin-browser';
import { LinkedinLane } from '../reader/linkedin-lane';
import { LinkedinViewer } from './linkedin-viewer';

// The OS's free port, read once listening: a fixed one collides with any other run of this spec on the machine.
let PORT: number;
// A link to a second LinkedIn page across the top left (the view's click lands at 50,20).
const PAGE = '<!doctype html><a href="/checkpoint/challenge" style="position:absolute;left:0;top:0;width:300px;height:60px;display:block">next</a><input type=password>';

let tmp: string;
let srv: Server;
let browser: LinkedinBrowser;
beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'jh-view-back-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(tmp, 'key.pem'), '-out', join(tmp, 'cert.pem'), '-days', '1', '-subj', '/CN=www.linkedin.com'], { stdio: 'ignore' });
  srv = createServer({ key: readFileSync(join(tmp, 'key.pem')), cert: readFileSync(join(tmp, 'cert.pem')) }, (_q, s) => {
    s.setHeader('content-type', 'text/html');
    s.end(PAGE);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  PORT = (srv.address() as AddressInfo).port;
  browser = new LinkedinBrowser({
    home: join(tmp, 'home'),
    lane: new LinkedinLane(),
    userAgent: async () => 'Mozilla/5.0 Chrome/150',
    launch: (dir, o) =>
      chromium.launchPersistentContext(dir, { ...o, ignoreHTTPSErrors: true, args: [...((o?.args ?? []) as string[]), `--host-resolver-rules=MAP www.linkedin.com 127.0.0.1:${PORT}, MAP * ~NOTFOUND`] }),
  });
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await new Promise((r) => srv?.close(r));
  rmSync(tmp, { recursive: true, force: true });
});

/** Polls the view until `ok` holds on an answer or 5 s pass; the last answer. */
async function until(viewer: LinkedinViewer, ok: (f: ViewFrame) => boolean) {
  let last: ViewFrame | null = null;
  for (const t0 = Date.now(); Date.now() - t0 < 5_000; ) {
    last = (await Promise.race([viewer.frame(0), new Promise<null>((r) => setTimeout(() => r(null), 500))])) ?? last;
    if (last && ok(last)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return last;
}

it('Back on the first LinkedIn page keeps the view open there; after a second page it goes back to the first', { timeout: 60_000 }, async () => {
  const viewer = new LinkedinViewer(new LinkedinLane(), browser, {} as ProfileService);
  viewer.start();
  try {
    expect(await until(viewer, (f) => f.state === 'open' && f.path === '/login')).toMatchObject({ state: 'open', path: '/login' });
    await viewer.input({ type: 'back' });
    await new Promise((r) => setTimeout(r, 1_000));
    expect(await viewer.frame(0)).toMatchObject({ state: 'open', path: '/login' });
    await viewer.input({ type: 'click', x: 50, y: 20, clickCount: 1 });
    expect(await until(viewer, (f) => f.path === '/checkpoint/challenge')).toMatchObject({ state: 'open', path: '/checkpoint/challenge' });
    await viewer.input({ type: 'back' });
    expect(await until(viewer, (f) => f.path === '/login')).toMatchObject({ state: 'open', path: '/login' });
  } finally {
    await viewer.close('delete');
  }
});
