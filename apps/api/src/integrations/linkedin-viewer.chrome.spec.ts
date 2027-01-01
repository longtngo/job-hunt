// I9 on real headless Chrome. Every name resolves to a local server through --host-resolver-rules; any other name is
// NOTFOUND, so nothing leaves the machine and no LinkedIn host is contacted (the allow list is injected: linkedin.test).
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { guardNavigation } from './linkedin-viewer';
import { listening, port } from '../test/fixture-server';

const A = 'http://www.linkedin.test';
const EV = 'http://evil.test';
const ALLOWED = ['linkedin.test'];
/**
 * How long a guarded case waits for a leak: twice as long as the slowest one took to land unguarded, which runs first on the same
 * machine (up to 0.9 s on a slow one of GitHub's), and never less than this.
 */
const WAIT_MS = 1_500;
let slowest = 0;

const foreign: string[] = [];
const allowedHits: string[] = [];
const thirdParty: string[] = [];
const PAGE = `<!doctype html><style>a,button{position:absolute;left:10px;width:300px;height:30px;display:block}</style>
<a id=same style="top:10px" href="${EV}/same-tab">same</a>
<a id=redir style="top:50px" href="/redir">302</a>
<a id=chain style="top:90px" href="/redir-chain">302 chain</a>
<a id=r307 style="top:130px" href="/redir-307">307</a>
<a id=meta style="top:170px" href="/meta">meta</a>
<a id=blank style="top:210px" href="${EV}/blank-target" target=_blank>blank</a>
<a id=blankredir style="top:250px" href="/redir" target=_blank>blank 302</a>
<button id=wo style="top:290px" onclick="window.open('${EV}/noopener','_blank','noopener')">wo</button>
<button id=wo2 style="top:330px" onclick="window.open('/redir','_blank','noopener')">wo 302</button>
<button id=wo3 style="top:370px" onclick="const w=window.open('about:blank');w.location='${EV}/popup-nav'">wo blank</button>
<button id=loc style="top:410px" onclick="location.href='${EV}/via-location'">location</button>
<a id=suffix style="top:450px" href="http://linkedin.test.evil.test/suffix">suffix</a>
<a id=prefix style="top:490px" href="http://evillinkedin.test/prefix">prefix</a>
<a id=ok style="top:530px" href="/next">next</a>
<a id=okredir style="top:570px" href="/redir-static">static</a>`;
const servers: Server[] = [
  createServer((q, s) => {
    allowedHits.push(`${q.headers.host} ${q.url}`);
    const go = (code: number, location: string) => (s.writeHead(code, { location }), s.end());
    if (q.url === '/redir') return go(302, `${EV}/via-302`);
    if (q.url === '/redir-chain') return go(302, `${A}/redir`);
    if (q.url === '/redir-307') return go(307, `${EV}/via-307`);
    if (q.url === '/redir-static') return go(302, 'http://static.linkedin.test/landed');
    s.setHeader('content-type', 'text/html');
    if (q.url === '/meta') return s.end(`<meta http-equiv=refresh content="0;url=${EV}/via-meta">`);
    if (q.url === '/iframe') return s.end('<iframe src="http://thirdparty.test/frame"></iframe>');
    s.end(PAGE);
  }).listen(0, '127.0.0.1'),
  createServer((q, s) => {
    foreign.push(`${q.method} ${q.headers.host} ${q.url}`);
    s.setHeader('content-type', 'text/html');
    s.end('<p>FOREIGN</p>');
  }).listen(0, '127.0.0.1'),
  createServer((q, s) => {
    thirdParty.push(`${q.headers.host} ${q.url}`);
    s.setHeader('content-type', 'text/html');
    s.end('<p id=tp>third party</p>');
  }).listen(0, '127.0.0.1'),
];
// The OS's free ports, read once listening: fixed ones collide with any other run of this spec on the machine.
const map = () => [
  `www.linkedin.test 127.0.0.1:${port(servers[0])}`,
  `static.linkedin.test 127.0.0.1:${port(servers[0])}`,
  `evil.test 127.0.0.1:${port(servers[1])}`,
  `linkedin.test.evil.test 127.0.0.1:${port(servers[1])}`,
  `evillinkedin.test 127.0.0.1:${port(servers[1])}`,
  `thirdparty.test 127.0.0.1:${port(servers[2])}`,
]
  .map((m) => `MAP ${m}`)
  .concat('MAP * ~NOTFOUND')
  .join(', ');

let ctx: BrowserContext;
let dir: string;
let page: Page;
let unguard: (() => Promise<void>) | undefined;
beforeAll(async () => {
  await listening(servers);
  dir = mkdtempSync(join(tmpdir(), 'jh-i9-'));
  ctx = await chromium.launchPersistentContext(dir, {
    channel: 'chrome',
    headless: true,
    viewport: { width: 1366, height: 900 },
    args: [`--host-resolver-rules=${map()}`, '--disable-blink-features=AutomationControlled'],
  });
}, 30_000);
afterEach(async () => {
  await unguard?.();
  unguard = undefined;
  for (const p of ctx.pages()) await p.close();
});
afterAll(async () => {
  await ctx?.close();
  servers.forEach((s) => s.close());
  rmSync(dir, { recursive: true, force: true });
});

/** A view page on the allowed start page, guarded or not. */
const open = async (guarded: boolean, url = `${A}/`) => {
  page = await ctx.newPage();
  if (guarded) unguard = await guardNavigation(page, ctx, ALLOWED);
  await page.goto(url);
};
/** A left click the way the viewer sends one: CDP input on the view page. */
const click = async (sel: string) => {
  const b = await page.locator(sel).boundingBox();
  if (!b) throw new Error(`no ${sel}`);
  const cdp = await ctx.newCDPSession(page);
  for (const type of ['mousePressed', 'mouseReleased'] as const) {
    await cdp.send('Input.dispatchMouseEvent', { type, x: b.x + 5, y: b.y + 5, button: 'left', clickCount: 1, modifiers: 0 });
  }
  await cdp.detach();
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const LEAKS: [string, string][] = [
  ['link', '#same'],
  ['302', '#redir'],
  ['302 chain', '#chain'],
  ['307', '#r307'],
  ['JS location', '#loc'],
  ['meta refresh', '#meta'],
  ['target=_blank', '#blank'],
  ['window.open noopener', '#wo'],
  ['window.open about:blank then location', '#wo3'],
  ['target=_blank → 302', '#blankredir'],
  ['window.open → 302', '#wo2'],
  ['a host that ends with the allowed name plus more (linkedin.test.evil.test)', '#suffix'],
  ['a host that only ends with the allowed text (evillinkedin.test)', '#prefix'],
];

describe('I9 navigation guard (real headless Chrome)', { timeout: 30_000 }, () => {
  // The battery first runs unguarded: each case must leak, or its guarded 0 would prove nothing.
  describe.each([
    ['unguarded: every case reaches the foreign server', false],
    ['guarded: no case reaches the foreign server', true],
  ])('%s', (_label, guarded) => {
    it.each(LEAKS)('%s', async (_name, sel) => {
      await open(guarded);
      const before = foreign.length;
      const t = Date.now();
      await click(sel);
      if (guarded) {
        await sleep(Math.max(WAIT_MS, 2 * slowest));
        expect(foreign.slice(before)).toEqual([]);
        expect(ctx.pages()).toEqual([page]); // spawned pages are closed
      } else {
        while (foreign.length === before && Date.now() - t < 5_000) await sleep(20);
        expect(foreign.length - before).toBeGreaterThan(0);
        slowest = Math.max(slowest, Date.now() - t);
      }
    });
  });

  it('allowed host navigation still works (same host, and a 302 to another subdomain)', async () => {
    await open(true);
    await Promise.all([page.waitForURL(`${A}/next`), click('#ok')]);
    await Promise.all([page.waitForURL('http://static.linkedin.test/landed'), click('#okredir')]);
    expect(allowedHits).toContain('static.linkedin.test /landed');
    expect(await page.textContent('body')).toContain('next'); // the landed page rendered, not an error page
  });

  it('a third-party iframe on an allowed page still loads', async () => {
    const before = thirdParty.length;
    await open(true, `${A}/iframe`);
    const frame = page.frames().find((f) => f.url() === 'http://thirdparty.test/frame');
    await expect.poll(() => frame?.textContent('#tp').catch(() => null)).toBe('third party');
    expect(thirdParty.slice(before)).toEqual(['thirdparty.test /frame']);
  });

  it('after uninstall, a read in the same context loads a non-LinkedIn page, in a new page and in the old one', async () => {
    await open(true);
    await unguard?.();
    unguard = undefined;
    const before = foreign.length;
    const read = await ctx.newPage();
    const res = await read.goto(`${EV}/read`);
    expect(res?.status()).toBe(200);
    await page.goto(`${EV}/old-page`);
    await sleep(300); // a lingering page listener would close the read's page by now
    expect(read.isClosed()).toBe(false);
    expect(foreign.slice(before).filter((h) => !h.includes("/favicon"))).toEqual(["GET evil.test /read", "GET evil.test /old-page"]);
  });
});
