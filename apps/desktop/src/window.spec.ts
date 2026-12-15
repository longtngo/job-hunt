import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (e: unknown) => unknown>();
vi.mock('electron', () => ({
  BrowserWindow: class { constructor(public opts: { webPreferences: Record<string, unknown> }) {} },
  shell: { openExternal: vi.fn() },
  ipcMain: { handle: (ch: string, fn: (e: unknown) => unknown) => handlers.set(ch, fn) },
}));

import { SHELL_HEADER, createMainWindow, denyPermissions, harden, installShellHeader, shellRequestInit, trustedHandle } from './window';

const ORIGIN = 'http://127.0.0.1:4801';
const HOSTILE = pathToFileURL('/tmp/a b\n$HOME|[x]*/-crash.html').href; // a screen whose path needs escaping
const SCREENS = [pathToFileURL('/app/screens/restarting.html').href, HOSTILE];

function fakeWin(mainFrame: object = {}) {
  const on: Record<string, (e: { preventDefault(): void }, url: string) => void> = {};
  let open!: (d: { url: string }) => { action: string };
  const win = {
    webContents: {
      mainFrame,
      on: (ev: string, fn: (typeof on)[string]) => void (on[ev] = fn),
      setWindowOpenHandler: (fn: typeof open) => void (open = fn),
    },
  };
  const navigate = (ev: 'will-navigate' | 'will-redirect', url: string) => {
    const e = { prevented: false, preventDefault() { this.prevented = true; } };
    on[ev](e, url);
    return e.prevented;
  };
  return { win: win as never, navigate, open: (url: string) => open({ url }) };
}

describe('installShellHeader', () => {
  const MAIN = { url: `${ORIGIN}/jobs` };
  function setup(token: string | null) {
    let filter: unknown;
    type D = { requestHeaders: Record<string, string>; resourceType?: string; frame?: unknown; webContents?: unknown };
    let listener!: (d: D, cb: (r: object) => void) => void;
    const ses = { webRequest: { onBeforeSendHeaders: (f: unknown, l: typeof listener) => { filter = f; listener = l; } } };
    let current = token;
    installShellHeader(ses as never, 4801, () => current);
    // By default: an xhr made by the main frame, which shows the API origin.
    const send = (o: Partial<D> = {}) => {
      let out: { cancel?: boolean; requestHeaders?: Record<string, string> } = {};
      listener({ requestHeaders: { Accept: 'x' }, resourceType: 'xhr', frame: MAIN, webContents: { mainFrame: MAIN }, ...o }, (r) => (out = r));
      return out;
    };
    return { filter, send, setToken: (t: string | null) => (current = t) };
  }

  it('filters on the API origin only', () => {
    expect(setup('t').filter).toEqual({ urls: ['http://127.0.0.1:4801/*'] });
  });
  it('adds the header and keeps the others; follows a changed token', () => {
    const s = setup('tok-1');
    expect(s.send().requestHeaders).toEqual({ Accept: 'x', [SHELL_HEADER]: 'tok-1' });
    s.setToken('tok-2');
    expect(s.send().requestHeaders?.[SHELL_HEADER]).toBe('tok-2');
  });
  it('main-frame navigation and the API page itself get the token', () => {
    const s = setup('tok');
    expect(s.send({ resourceType: 'mainFrame', frame: null }).requestHeaders?.[SHELL_HEADER]).toBe('tok'); // loading from a local screen
    for (const type of ['xhr', 'script', 'image']) expect(s.send({ resourceType: type }).requestHeaders?.[SHELL_HEADER]).toBe('tok');
  });
  it('an iframe never gets the token: not for its document, and not for what its scripts fetch', () => {
    const s = setup('tok');
    const sub = { url: 'http://127.0.0.1:4802/iframe' }; // another origin, a child frame of the window
    const subOnApi = { url: `${ORIGIN}/x` }; // a child frame on the API origin is still not the main frame
    expect(s.send({ resourceType: 'subFrame' })).toEqual({ cancel: true });
    expect(s.send({ resourceType: 'xhr', frame: sub })).toEqual({ cancel: true });
    expect(s.send({ resourceType: 'xhr', frame: subOnApi })).toEqual({ cancel: true });
  });
  it('the main frame while it shows something other than the API origin, or an unknown requester, gets nothing', () => {
    const s = setup('tok');
    const other = { url: 'file:///app/screens/restarting.html' };
    const blob = { url: `blob:${ORIGIN}/7b0e3c5e-1111-4222-8333-444455556666` };
    expect(s.send({ frame: other, webContents: { mainFrame: other } })).toEqual({ cancel: true });
    expect(s.send({ frame: blob, webContents: { mainFrame: blob } })).toEqual({ cancel: true });
    expect(s.send({ frame: null })).toEqual({ cancel: true });
    expect(s.send({ frame: undefined, webContents: undefined })).toEqual({ cancel: true });
  });
  it('no token (child gone, or not yet listening): the request is cancelled, never sent bare', () => {
    const s = setup(null);
    expect(s.send()).toEqual({ cancel: true });
    s.setToken('t');
    s.setToken(null);
    expect(s.send()).toEqual({ cancel: true });
    s.setToken(''); // an empty token is no token
    expect(s.send()).toEqual({ cancel: true });
  });
});

describe('harden', () => {
  const openExternal = vi.fn();
  beforeEach(() => openExternal.mockClear());

  it.each([
    [`${ORIGIN}/`, false],
    [`${ORIGIN}/jobs?id=1#x`, false],
    [SCREENS[0], false],
    [HOSTILE, false],
    ['https://example.com/', true],
    ['http://127.0.0.1:4802/', true],
    ['http://localhost:4801/', true],
    ['https://127.0.0.1:4801/', true],
    ['http://127.0.0.1:4801.evil.com/', true],
    ['http://127.0.0.1:4801@evil.com/', true],
    [`${SCREENS[0]}?x=1`, true], // only the exact local screen URLs
    [`blob:${ORIGIN}/7b0e3c5e-1111-4222-8333-444455556666`, true], // the API's origin, but not a page it served
    ['file:///etc/passwd', true],
    ['javascript:alert(1)', true],
    ['not a url', true],
    ['', true],
  ])('will-navigate and will-redirect to %s: blocked=%s', (url, blocked) => {
    const w = fakeWin();
    harden(w.win, ORIGIN, SCREENS, openExternal);
    expect(w.navigate('will-navigate', url)).toBe(blocked);
    expect(w.navigate('will-redirect', url)).toBe(blocked);
  });

  it.each([
    ['https://example.com/a b', 'https://example.com/a%20b'],
    ['http://example.com/', 'http://example.com/'],
    [`${ORIGIN}/x`, `${ORIGIN}/x`], // even the app's own origin opens outside, never in a new window
  ])('window.open %s: denied, and handed to the browser as %s', (url, passed) => {
    const w = fakeWin();
    harden(w.win, ORIGIN, SCREENS, openExternal);
    expect(w.open(url)).toEqual({ action: 'deny' });
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(passed);
  });

  it.each(['file:///etc/passwd', 'javascript:alert(1)', 'mailto:a@b.c', 'ftp://x/', 'about:blank', 'not a url', ''])(
    'window.open %s: denied and passed to nothing',
    (url) => {
      const w = fakeWin();
      harden(w.win, ORIGIN, SCREENS, openExternal);
      expect(w.open(url)).toEqual({ action: 'deny' });
      expect(openExternal).not.toHaveBeenCalled();
    },
  );
});

describe('trustedHandle', () => {
  const call = (win: never, frame: unknown, fn = vi.fn(() => 'done')) => {
    handlers.clear();
    trustedHandle(win, ORIGIN, SCREENS, 'jobHunt:x', fn);
    const h = handlers.get('jobHunt:x') as (e: unknown) => unknown;
    return { fn, run: () => h({ senderFrame: frame }) };
  };

  it('answers the main frame on the API origin and on an exact local screen', () => {
    for (const url of [`${ORIGIN}/settings`, SCREENS[0], HOSTILE]) {
      const frame = { url };
      const c = call(fakeWin(frame).win, frame);
      expect(c.run()).toBe('done');
      expect(c.fn).toHaveBeenCalledTimes(1);
    }
  });
  it('refuses a missing frame, a subframe, and any untrusted URL, without running the handler', () => {
    const same = (url: string): [string, unknown, object] => {
      const f = { url }; // the window's own main frame, showing an untrusted URL
      return [url, f, f];
    };
    const cases: [string, unknown, object][] = [
      ['no frame', null, { url: `${ORIGIN}/` }],
      ['no frame and no main frame', null, null as unknown as object],
      ['subframe', { url: `${ORIGIN}/` }, { url: `${ORIGIN}/` }], // a trusted URL, but not the window's mainFrame
      same('https://example.com/'),
      same('file:///tmp/evil.html'),
      same(`${SCREENS[0]}?x`),
      same(''),
      same(`blob:${ORIGIN}/7b0e3c5e-1111-4222-8333-444455556666`),
    ];
    for (const [, frame, mainFrame] of cases) {
      const c = call(fakeWin(mainFrame).win, frame);
      expect(() => c.run()).toThrow('refused');
      expect(c.fn).not.toHaveBeenCalled();
    }
  });
});

describe('denyPermissions', () => {
  it('allows only clipboard-sanitized-write; refuses every other permission request and check', () => {
    let request!: (wc: unknown, p: string, cb: (ok: boolean) => void) => void;
    let check!: (...a: unknown[]) => boolean;
    denyPermissions({ setPermissionRequestHandler: (f: typeof request) => (request = f), setPermissionCheckHandler: (f: typeof check) => (check = f) } as never);
    for (const [p, allowed] of [['clipboard-sanitized-write', true], ['media', false], ['geolocation', false], ['notifications', false], ['clipboard-read', false]] as const) {
      let answer: boolean | undefined;
      request({}, p, (ok) => (answer = ok));
      expect(answer).toBe(allowed);
      expect(check({}, p)).toBe(allowed);
    }
  });
});

describe('migration-failed screen link', () => {
  const html = readFileSync(join(__dirname, 'screens', 'migration-failed.html'), 'utf8');
  const anchors = [...html.matchAll(/<a\s[^>]*>/g)].map((m) => m[0]);
  const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  const openExternal = vi.fn();
  beforeEach(() => openExternal.mockClear());

  it('has one link, to the project releases, that opens a new window (target=_blank)', () => {
    expect(anchors).toHaveLength(1);
    expect(attr(anchors[0], 'href')).toBe('https://github.com/longtngo/job-hunt/releases');
    expect(attr(anchors[0], 'target')).toBe('_blank');
  });
  it('the shell hands that link to the system browser, and would block it as an in-window navigation', () => {
    const href = attr(anchors[0], 'href') as string;
    const w = fakeWin();
    harden(w.win, ORIGIN, SCREENS, openExternal);
    expect(w.open(href)).toEqual({ action: 'deny' });
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(href);
    expect(w.navigate('will-navigate', href)).toBe(true); // which is why target=_blank matters
  });
});

describe('createMainWindow', () => {
  it('the page runs sandboxed and isolated, with no Node, and gets the preload bridge', () => {
    const { webPreferences } = (createMainWindow() as unknown as { opts: { webPreferences: Record<string, unknown> } }).opts;
    expect(webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false });
    expect(String(webPreferences.preload)).toMatch(/preload\.js$/);
  });
});

describe('shellRequestInit', () => {
  it('carries the token and the write header, follows no redirect, and is bounded', () => {
    const i = shellRequestInit('tok', { method: 'POST', body: '{"paused":true}' }, 5000);
    expect(i).toMatchObject({ method: 'POST', body: '{"paused":true}', redirect: 'error', headers: { [SHELL_HEADER]: 'tok', 'x-job-hunt': '1', 'content-type': 'application/json' } });
    expect(i.signal.aborted).toBe(false);
    expect(shellRequestInit('tok', {}, 0).signal.aborted).toBe(false); // a zero bound fires on the next tick, not before
  });
  it('a request with no body says no content type', () => {
    expect(shellRequestInit('tok', {}, 5000).headers).toEqual({ [SHELL_HEADER]: 'tok', 'x-job-hunt': '1' });
  });
  it('the time bound is the given one: the signal is made with exactly timeoutMs and fires on it', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      const i = shellRequestInit('tok', {}, 50);
      expect(timeout).toHaveBeenCalledExactlyOnceWith(50); // a 2x or 0.5x bound fails here, with no clock involved
      expect(i.signal.aborted).toBe(false);
      await new Promise((r) => i.signal.addEventListener('abort', r, { once: true })); // and it does fire (the test timeout is the upper bound)
      expect(i.signal.aborted).toBe(true);
    } finally {
      timeout.mockRestore();
    }
  });
});
