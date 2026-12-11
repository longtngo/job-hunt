import { ConsoleLogger, HttpException, Logger } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, type DbHandle } from '../db/db';
import type { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService } from '../profile/profile.service';
import { PHOTO, type LinkedinBrowser } from '../reader/linkedin-browser';
import { LinkedinLane } from '../reader/linkedin-lane';
import type { ApplyService } from '../apply/apply.service';
import type { Gate } from '../apply/gate';
import { GreenhouseViewer } from './greenhouse-viewer';
import { allowedHost, cleanName, guardNavigation, LINKEDIN_HOSTS, LinkedinViewer, LoginViewer, type ViewSite } from './linkedin-viewer';

const flush = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};
describe('cleanName', () => {
  it.each([
    ['  Ada\n Lovelace ', 'Ada Lovelace'],
    ['\u202eAda\u200b', 'Ada'],
    ['\u2066A\u2069\u200eb\u200f\u061c\u2060\ufeffc\u202a', 'Abc'],
    ['Zo\u200de', 'Zo\u200de'],
    ['\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645', '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645'],
    ['   ', null],
    ['\u200b\u202e', null],
    ['', null],
    [null, null],
    [undefined, null],
    ['x'.repeat(300), 'x'.repeat(200)],
    ['a'.repeat(199) + '\u{1F642}\u{1F642}', 'a'.repeat(199) + '\u{1F642}'],
  ])('%j -> %j', (alt, want) => expect(cleanName(alt)).toBe(want));
});

const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const code = async (f: () => unknown) => {
  try {
    await f();
  } catch (e) {
    if (e instanceof HttpException) return e.getStatus();
    throw e;
  }
  throw new Error('expected a rejection');
};
const gate = () => {
  let open!: () => void;
  const promise = new Promise<void>((r) => (open = r));
  return { promise, open };
};

type Sent = { page: number; method: string; params?: Record<string, unknown> };
/** A fake Chrome context: pages with a CDP session each, recording every send and goto with the page id. */
function fakeChrome() {
  const s = {
    sends: [] as Sent[],
    gotos: [] as { page: number; url: string }[],
    pages: [] as ReturnType<typeof makePage>[],
    launches: 0,
    launchError: undefined as Error | undefined,
    newPageGate: undefined as Promise<void> | undefined,
    gotoGate: undefined as Promise<void> | undefined,
    gotoError: undefined as Error | undefined,
    screencastGate: undefined as Promise<void> | undefined,
    /** The nth newCDPSession (from 1) answers only once `promise` opens. */
    cdpSessionGate: undefined as { n: number; promise: Promise<void> } | undefined,
    /** This CDP command answers only once `promise` opens. */
    sendGate: undefined as { method: string; promise: Promise<void> } | undefined,
    cdpSessions: 0,
    newPageError: undefined as Error | undefined,
    cookie: false,
    photoAlt: null as string | null,
    queryError: undefined as Error | undefined,
    routeGate: undefined as Promise<void> | undefined,
    /** route() registers its handler, then throws this (a page closed while it was in flight). */
    routeError: undefined as Error | undefined,
    /** The CDP command that throws, as Chrome does when the page closes mid-install. */
    cdpError: undefined as { method: string; error: Error } | undefined,
    detaches: 0,
    browserCloses: 0,
    /** page.close() never answers (a frozen Chrome). */
    pageCloseHangs: false,
    /** Guard install/uninstall and gotos in order, with whether the lane was held at each uninstall. */
    events: [] as string[],
    routes: 0,
  };
  const ctxPage = new Set<(p: unknown) => void>();
  const handlers = new Set<unknown>();
  const makePage = (id: number) => {
    const on: Record<string, ((a?: unknown) => void)[]> = {};
    const cdpOn: Record<string, (a: unknown) => void> = {};
    const p = {
      id,
      closed: false,
      current: 'about:blank',
      url: () => p.current,
      on: (ev: string, fn: (a?: unknown) => void) => void (on[ev] ??= []).push(fn),
      off: (ev: string, fn: (a?: unknown) => void) => void (on[ev] = (on[ev] ?? []).filter((f) => f !== fn)),
      emit: (ev: string, a?: unknown) => on[ev]?.forEach((f) => f(a)),
      main: { url: () => p.current },
      mainFrame: () => p.main,
      /** The page navigates by itself (a link, a form post): main-frame navigation event. */
      navigate: (url: string) => {
        p.current = url;
        p.history = [...p.history.slice(0, p.index + 1), url];
        p.index = p.history.length - 1;
        p.emit('framenavigated', p.main);
      },
      /** The tab's history, starting at its initial about:blank, and the current entry. */
      history: ['about:blank'],
      index: 0,
      /** A subframe of the page commits `url`; the main frame stays where it is. */
      navigateSubframe: (url: string) => p.emit('framenavigated', { url: () => url }),
      goto: async (url: string) => {
        s.gotos.push({ page: id, url });
        s.events.push('goto');
        await s.gotoGate;
        if (s.gotoError) throw s.gotoError;
        if (p.closed) throw new Error('Target page, context or browser has been closed');
        p.current = url;
        p.history = [...p.history.slice(0, p.index + 1), url];
        p.index = p.history.length - 1;
      },
      goBack: async () => {
        s.sends.push({ page: id, method: 'goBack' });
        if (p.index === 0) return;
        p.current = p.history[--p.index];
        p.emit('framenavigated', p.main);
      },
      reload: async () => void s.sends.push({ page: id, method: 'reload' }),
      $: async (sel: string) => {
        if (s.queryError) throw s.queryError;
        return sel === PHOTO && s.photoAlt !== null ? { getAttribute: async (a: string) => (a === 'alt' ? s.photoAlt : null) } : null;
      },
      close: async () => {
        if (s.pageCloseHangs) return new Promise<void>(() => undefined);
        if (p.closed) return;
        p.closed = true;
        s.events.push('close');
        p.emit('close');
      },
      cdp: {
        send: async (method: string, params?: Record<string, unknown>) => {
          s.sends.push({ page: id, method, params });
          if (method === 'Page.startScreencast') await s.screencastGate;
          if (s.sendGate?.method === method) await s.sendGate.promise;
          if (s.cdpError?.method === method) throw s.cdpError.error;
          if (p.closed) throw new Error('Target closed');
          if (method === 'Page.getNavigationHistory') return { currentIndex: p.index, entries: p.history.map((url) => ({ url })) };
        },
        on: (ev: string, fn: (a: unknown) => void) => void (cdpOn[ev] = fn),
        detach: async () => void s.detaches++,
      },
      /** Chrome sends a screencast frame. */
      frame: (data: string, sessionId: number) => cdpOn['Page.screencastFrame']?.({ data, sessionId, metadata: {} }),
    };
    return p;
  };
  const ctx = {
    newPage: async () => {
      if (s.newPageError) throw s.newPageError;
      const p = makePage(s.pages.length);
      s.pages.push(p);
      await s.newPageGate;
      ctxPage.forEach((f) => f(p));
      return p;
    },
    newCDPSession: async (p: ReturnType<typeof makePage>) => {
      if (++s.cdpSessions === s.cdpSessionGate?.n) await s.cdpSessionGate.promise;
      return p.cdp;
    },
    on: (_ev: 'page', fn: (p: unknown) => void) => void ctxPage.add(fn),
    off: (_ev: 'page', fn: (p: unknown) => void) => void ctxPage.delete(fn),
    // Like Playwright: route registers its handler first; unroute of a handler never registered is a no-op.
    route: async (_url: string, h: unknown) => {
      handlers.add(h);
      s.routes++;
      s.events.push('route');
      await s.routeGate;
      if (s.routeError) throw s.routeError;
    },
    unroute: async (_url: string, h: unknown) => {
      if (!handlers.delete(h)) return;
      s.routes--;
      s.events.push(`unroute (lane busy: ${lane.busy})`);
    },
    listeners: () => ctxPage.size,
    /** Chrome reports a page (again, or late). */
    emitPage: (p: unknown) => ctxPage.forEach((f) => f(p)),
  };
  const browser = {
    context: async () => {
      s.launches++;
      if (s.launchError) throw s.launchError;
      return ctx;
    },
    hasSession: async () => s.cookie,
    close: async () => {
      s.browserCloses++;
      s.events.push(`browser close (lane busy: ${lane.busy})`);
    },
  } as unknown as LinkedinBrowser;
  return Object.assign(s, { ctx, browser });
}

let home: string;
let handle: DbHandle;
let profile: ProfileService;
let lane: LinkedinLane;
let chrome: ReturnType<typeof fakeChrome>;
let viewer: LinkedinViewer;
let releases: number;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-view $|[*-'));
  handle = await openDb(home);
  profile = new ProfileService(handle, {} as PipelineService, home);
  vi.useFakeTimers();
  lane = new LinkedinLane();
  // Count effective releases of the view's holds (the lane's release is idempotent; a double call would hide here).
  const acquire = lane.acquire.bind(lane);
  releases = 0;
  vi.spyOn(lane, 'acquire').mockImplementation(async (label, signal) => {
    const release = await acquire(label, signal);
    return (o) => {
      releases++;
      release(o);
    };
  });
  chrome = fakeChrome();
  viewer = new LinkedinViewer(lane, chrome.browser, profile);
});
afterEach(async () => {
  await viewer.close('shutdown');
  vi.useRealTimers();
  vi.restoreAllMocks();
  handle.close();
  rmSync(home, { recursive: true, force: true });
});

const view = () => chrome.pages[0];
/** The server's current seq: a poll with it waits for the next change. */
const seqNow = () => (viewer as unknown as { seq: number }).seq;
/** Starts a view and lets it reach open (lane free, launch instant). */
const openView = async () => {
  viewer.start();
  await flush();
  expect(viewer.state).toBe('open');
  return chrome.pages.at(-1)!;
};
/** A second view after the first ended: starts, opens, navigates, and the lane is the view's alone. */
const secondViewWorks = async () => {
  chrome.gotoGate = undefined;
  chrome.newPageGate = undefined;
  chrome.launchError = undefined;
  chrome.gotoError = undefined;
  chrome.newPageError = undefined;
  chrome.screencastGate = undefined;
  chrome.queryError = undefined;
  const before = chrome.gotos.length;
  const p = await openView();
  expect(p.closed).toBe(false);
  expect(chrome.gotos.slice(before)).toEqual([{ page: p.id, url: 'https://www.linkedin.com/login' }]);
  expect(lane.busy).toBe(true);
  await viewer.close('delete');
  expect(lane.busy).toBe(false);
};

describe('lifecycle (I3)', () => {
  it('opens on the login page inside a lane hold, with the screencast at the agreed settings (every frame)', async () => {
    const p = await openView();
    expect(chrome.gotos).toEqual([{ page: 0, url: 'https://www.linkedin.com/login' }]);
    expect(lane.busy).toBe(true);
    expect(chrome.sends).toContainEqual({ page: p.id, method: 'Page.startScreencast', params: { format: 'jpeg', quality: 60, maxWidth: 1366, maxHeight: 900 } });
  });

  it('a second start while starting or open → 409', async () => {
    const run = lane.hold('run');
    viewer.start();
    expect(await code(() => viewer.start())).toBe(409);
    run();
    await flush();
    expect(viewer.state).toBe('open');
    expect(await code(() => viewer.start())).toBe(409);
    expect(chrome.pages).toHaveLength(1);
  });

  it('the LinkedIn view passes LinkedIn\'s hosts and no other site\'s: a Greenhouse page is closed by its guard, LinkedIn\'s own stays', async () => {
    const p = await openView();
    p.navigate('https://www.linkedin.com/feed/');
    await flush();
    expect(p.closed).toBe(false);
    p.navigate('https://my.greenhouse.io/users/sign_in');
    await flush();
    expect(p.closed).toBe(true);
  });

  it('login closes once: one login write, one release, terminal logged-in with the name from the photo alt', async () => {
    const set = vi.spyOn(profile, 'setLinkedinLogin');
    const p = await openView();
    chrome.cookie = true;
    chrome.photoAlt = '  Ada\n Lovelace ';
    p.navigate('https://www.linkedin.com/feed/');
    p.navigate('https://www.linkedin.com/feed/?trk=x');
    await flush();
    expect(viewer.state).toBe('none'); // on the navigation, not the 2 s poll
    await advance(2_000);
    await advance(2_000);
    expect(set.mock.calls).toEqual([['ok', 'view', { liAt: true }, 'Ada Lovelace']]);
    expect(profile.get().name).toBe('Ada Lovelace');
    expect(profile.linkedin()).toMatchObject({ added: true, login: { state: 'ok' } });
    expect(releases).toBe(1);
    expect(lane.busy).toBe(false);
    expect(p.closed).toBe(true);
    expect(await viewer.frame(0)).toMatchObject({ state: 'logged-in', name: 'Ada Lovelace' });
    expect(viewer.state).toBe('none');
  });

  it('a second login whose photo alt is blank clears the name and the frame has no name', async () => {
    const set = vi.spyOn(profile, 'setLinkedinLogin');
    for (const alt of ['Ada', '  ']) {
      const p = await openView();
      chrome.cookie = true;
      chrome.photoAlt = alt;
      p.navigate('https://www.linkedin.com/feed/');
      await flush();
      await advance(2_000);
      await advance(2_000);
    }
    expect(set.mock.calls).toEqual([['ok', 'view', { liAt: true }, 'Ada'], ['ok', 'view', { liAt: true }, null]]);
    expect(profile.get().name).toBeNull();
    expect(await viewer.frame(0)).not.toHaveProperty('name');
  });

  it('DELETE twice → one release', async () => {
    await openView();
    await Promise.all([viewer.close('delete'), viewer.close('delete')]);
    await viewer.close('delete');
    expect(releases).toBe(1);
    expect(lane.busy).toBe(false);
    expect(await viewer.frame(0)).toMatchObject({ state: 'closed', reason: 'delete' });
    await secondViewWorks();
  });

  it('DELETE while waiting for the lane → no page opened, lane free once the run releases; a second view works', async () => {
    const run = lane.hold('run');
    viewer.start();
    await flush();
    expect(viewer.state).toBe('starting');
    await viewer.close('delete');
    expect(viewer.state).toBe('none');
    run();
    await flush();
    expect([chrome.launches, chrome.pages.length, lane.busy]).toEqual([0, 0, false]);
    await secondViewWorks();
  });

  it('DELETE in the same step as the lane grant → no page, no goto, lane free; a second view works', async () => {
    const run = lane.hold('run');
    viewer.start();
    await flush();
    run(); // grants the view's acquire synchronously
    await viewer.close('delete');
    await flush();
    expect([chrome.launches, chrome.pages.length, chrome.gotos.length, lane.busy, releases]).toEqual([0, 0, 0, false, 1]);
    await secondViewWorks();
  });

  it('DELETE during the Chrome launch → lane free at once, no page; a second view works', async () => {
    const launch = gate();
    const real = chrome.browser.context.bind(chrome.browser);
    vi.spyOn(chrome.browser, 'context').mockImplementationOnce(async () => (await launch.promise, real()));
    viewer.start();
    await flush();
    await viewer.close('delete');
    expect(lane.busy).toBe(false);
    launch.open();
    await flush();
    expect([chrome.pages.length, chrome.gotos.length, releases]).toEqual([0, 0, 1]);
    await secondViewWorks();
  });

  it('DELETE during newPage → that page is closed when it arrives, no goto, lane free; a second view works', async () => {
    const g = gate();
    chrome.newPageGate = g.promise;
    viewer.start();
    await flush();
    expect(chrome.pages).toHaveLength(1);
    await viewer.close('delete');
    expect(lane.busy).toBe(false);
    g.open();
    await flush();
    expect(view().closed).toBe(true);
    expect(chrome.gotos).toEqual([]);
    expect(releases).toBe(1);
    await secondViewWorks();
  });

  it('DELETE during the screencast start (page still closing) → no goto, lane free; a second view works', async () => {
    const g = gate();
    chrome.screencastGate = g.promise;
    viewer.start();
    await flush();
    vi.spyOn(view(), 'close').mockImplementationOnce(async () => undefined); // Chrome has not closed it yet
    await viewer.close('delete');
    g.open();
    await flush();
    expect([chrome.gotos, lane.busy, releases]).toEqual([[], false, 1]);
    await secondViewWorks();
  });

  it('the lane gap restarts at close only when the view navigated', async () => {
    await advance(91_000); // past the boot gap
    const run = lane.hold('run');
    viewer.start();
    await flush();
    run(); // granted, then closed before any navigation
    await viewer.close('delete');
    await flush();
    expect(releases).toBe(1);
    expect(lane.waitMs(Date.now())).toBe(0);
    await openView();
    await viewer.close('delete');
    expect(lane.waitMs(Date.now())).toBeGreaterThanOrEqual(30_000);
  });

  it('DELETE during goto (page still closing, goto then succeeds) → page closed, lane free, nothing left running; a second view works', async () => {
    const g = gate();
    chrome.gotoGate = g.promise;
    viewer.start();
    await flush();
    expect(chrome.gotos).toHaveLength(1);
    vi.spyOn(view(), 'close').mockImplementationOnce(async () => undefined); // Chrome has not closed it yet
    await viewer.close('delete');
    g.open();
    await flush();
    expect([view().closed, lane.busy, releases, viewer.state]).toEqual([true, false, 1, 'none']);
    expect(vi.getTimerCount()).toBe(0); // no login poll or idle clock left behind by the ended view
    await secondViewWorks();
  });

  it('launch failure → closed launch-failed, lane free; a second view works', async () => {
    chrome.launchError = new Error('Chrome did not start within 60 s');
    viewer.start();
    await flush();
    expect(await viewer.frame(0)).toMatchObject({ state: 'closed', reason: 'launch-failed' });
    expect([lane.busy, releases, chrome.pages.length]).toEqual([false, 1, 0]);
    await secondViewWorks();
  });

  it('a failed goto (network) → closed error, page closed, lane free; a second view works', async () => {
    chrome.gotoError = new Error('net::ERR_NAME_NOT_RESOLVED at https://www.linkedin.com/login?x=1');
    viewer.start();
    await flush();
    expect(await viewer.frame(0)).toMatchObject({ state: 'closed', reason: 'error' });
    expect([view().closed, lane.busy, releases]).toEqual([true, false, 1]);
    await secondViewWorks();
  });

  it('the view page closing by itself (Chrome crash) → closed error, lane free', async () => {
    const p = await openView();
    await p.close();
    await flush();
    expect(await viewer.frame(0)).toMatchObject({ state: 'closed', reason: 'error' });
    expect([lane.busy, releases]).toEqual([false, 1]);
  });

  it('idle: 10 min without input counts from open, not from the start request, and each input restarts it', async () => {
    const run = lane.hold('run');
    viewer.start();
    // An 11 min lane wait (longer than the idle bound), polled every minute.
    for (let i = 0; i < 11; i++) {
      await advance(60_000);
      void viewer.frame(seqNow());
    }
    run();
    await flush();
    expect(viewer.state).toBe('open');
    for (let i = 0; i < 9; i++) {
      await advance(60_000);
      void viewer.frame(seqNow());
    }
    await advance(59_999);
    void viewer.frame(seqNow());
    expect(viewer.state).toBe('open');
    await viewer.input({ type: 'text', text: 'a' });
    await advance(60_000);
    void viewer.frame(seqNow());
    expect(viewer.state).toBe('open'); // 11 min after open, 1 min after the input
    for (let i = 0; i < 8; i++) {
      await advance(60_000);
      void viewer.frame(seqNow());
    }
    await advance(59_999);
    expect(viewer.state).toBe('open');
    await advance(1);
    expect(await viewer.frame(0)).toMatchObject({ state: 'closed', reason: 'idle' });
    expect(lane.busy).toBe(false);
  });

  it('no-poll: an abandoned lane wait ends 3 min after the start request, the queue entry leaves, and a second view works', async () => {
    const run = lane.hold('run');
    viewer.start();
    await advance(179_999);
    expect(viewer.state).toBe('starting');
    await advance(1);
    expect(viewer.state).toBe('none');
    expect((lane as unknown as { waiters: unknown[] }).waiters).toHaveLength(0); // left the queue at once
    run();
    await flush();
    expect([lane.busy, chrome.launches, chrome.pages.length]).toEqual([false, 0, 0]);
    expect(await viewer.frame(0)).toMatchObject({ state: 'closed', reason: 'no-poll' });
    await secondViewWorks();
  });

  it('no-poll: each poll restarts the 3 min clock, also while open and when answered at once', async () => {
    await openView();
    await advance(120_000);
    void viewer.frame(seqNow());
    await advance(120_000);
    expect(await viewer.frame(0)).toMatchObject({ state: 'open' }); // answered at once
    await advance(179_999);
    expect(viewer.state).toBe('open');
    await advance(1);
    expect(viewer.state).toBe('none');
    expect(await viewer.frame(0)).toMatchObject({ state: 'closed', reason: 'no-poll' });
  });

  it('shutdown closes the view and releases the lane', async () => {
    const p = await openView();
    await viewer.close('shutdown');
    expect([p.closed, lane.busy, viewer.state]).toEqual([true, false, 'none']);
    expect(await viewer.frame(0)).toMatchObject({ state: 'closed', reason: 'shutdown' });
    expect(chrome.sends.map((x) => x.method)).toContain('Page.stopScreencast');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('close() with no view is a no-op; frame() before any view → 404', async () => {
    await viewer.close('delete');
    expect(await code(() => viewer.frame(0))).toBe(404);
  });
});

describe('frames (I12)', () => {
  it('holds the newest frame only and acks each to Chrome on receipt', async () => {
    const p = await openView();
    const { seq } = (await viewer.frame(0))!;
    p.frame('AAA', 1);
    p.frame('BBB', 2);
    expect(chrome.sends.filter((x) => x.method === 'Page.screencastFrameAck')).toEqual([
      { page: p.id, method: 'Page.screencastFrameAck', params: { sessionId: 1 } },
      { page: p.id, method: 'Page.screencastFrameAck', params: { sessionId: 2 } },
    ]);
    expect(await viewer.frame(seq)).toMatchObject({ jpeg: 'BBB', path: '/login', state: 'open' });
    p.current = 'https://www.linkedin.com/checkpoint/x?token=secret#h';
    p.frame('CCC', 3);
    expect(await viewer.frame(seq + 1)).toMatchObject({ jpeg: 'CCC', path: '/checkpoint/x' });
    p.current = ''; // a crashed page reports no URL: the frame still shows, the handler never throws
    p.frame('DDD', 4);
    expect(await viewer.frame(seq + 2)).toMatchObject({ jpeg: 'DDD', path: '' });
  });

  it('a poll after N answers at once when newer, else waits up to 15 s for one, else null', async () => {
    const p = await openView();
    const first = (await viewer.frame(0))!;
    let got: unknown = 'pending';
    void viewer.frame(first.seq).then((f) => (got = f));
    await advance(14_999);
    expect(got).toBe('pending');
    await advance(1);
    expect(got).toBeNull();
    got = 'pending';
    void viewer.frame(first.seq).then((f) => (got = f));
    await advance(5_000);
    p.frame('CCC', 1);
    await flush();
    expect(got).toMatchObject({ jpeg: 'CCC', seq: first.seq + 1 });
    // Not newer than what the client has: waits again.
    got = 'pending';
    void viewer.frame(first.seq + 1).then((f) => (got = f));
    await flush();
    expect(got).toBe('pending');
  });

  it('a poll whose `after` is ahead of the server (API restarted, seq counted again from 0) answers the newest frame at once', async () => {
    const p = await openView();
    p.frame('NEWEST', 1);
    const f = await viewer.frame(seqNow() + 1000);
    expect(f).toMatchObject({ seq: seqNow(), jpeg: 'NEWEST', state: 'open' });
  });

  it('a waiting poll wakes on a state change (waiting → starting → open, open → closed)', async () => {
    const run = lane.hold('run');
    viewer.start();
    const s0 = (await viewer.frame(0))!;
    expect(s0).toMatchObject({ state: 'starting', waiting: true });
    let got: { state: string; seq: number } | null | undefined;
    void viewer.frame(s0.seq).then((f) => (got = f));
    run();
    await flush();
    // The grant wakes it first (waiting dropped); the next poll answers open.
    expect(got).toMatchObject({ state: 'starting' });
    expect(await viewer.frame(got!.seq)).toMatchObject({ state: 'open' });
    const s1 = (await viewer.frame(0))!;
    got = undefined;
    void viewer.frame(s1.seq).then((f) => (got = f));
    await flush();
    expect(got).toBeUndefined();
    await viewer.close('delete');
    await flush();
    expect(got).toMatchObject({ state: 'closed', reason: 'delete', viewId: s1.viewId });
  });

  it('queued behind another holder → starting with waiting; a waiting poll wakes on the grant (waiting → starting → open)', async () => {
    const run = lane.hold('run');
    const g = gate();
    chrome.gotoGate = g.promise;
    viewer.start();
    const s0 = (await viewer.frame(0))!;
    expect(s0).toMatchObject({ state: 'starting', waiting: true });
    let got: Record<string, unknown> | null | undefined;
    void viewer.frame(s0.seq).then((f) => (got = f));
    await flush();
    expect(got).toBeUndefined();
    run();
    await flush();
    expect(got).toMatchObject({ state: 'starting' });
    expect(got).not.toHaveProperty('waiting');
    g.open();
    await flush();
    expect(await viewer.frame(0)).toMatchObject({ state: 'open' });
    expect(await viewer.frame(0)).not.toHaveProperty('waiting');
  });

  it('a free lane → starting without waiting', async () => {
    chrome.gotoGate = gate().promise;
    viewer.start();
    await flush();
    const f = (await viewer.frame(0))!;
    expect(f.state).toBe('starting');
    expect(f).not.toHaveProperty('waiting');
  });

  it('a stalled poller never slows another: the other gets every new frame at once, whichever polled first', async () => {
    const p = await openView();
    let seq = (await viewer.frame(0))!.seq;
    const track = (q: Promise<unknown>) => {
      const st = { value: 'pending' as unknown };
      void q.then((v) => (st.value = v));
      return st;
    };
    for (const data of ['F1', 'F2', 'F3']) {
      // The other poller waits first; a stalled one (it never reads its answer nor polls again) arrives after it.
      const other = track(viewer.frame(seq));
      const stalled = track(viewer.frame(seq));
      await flush();
      expect([other.value, stalled.value]).toEqual(['pending', 'pending']);
      p.frame(data, 1);
      await flush(); // no clock moves: answered on the frame, not at the 15 s timeout
      expect(other.value).toMatchObject({ jpeg: data });
      seq = (other.value as { seq: number }).seq;
    }
  });

  it('after close, every poll answers the terminal state with that view id at once, whatever `after` is', async () => {
    await openView();
    const { viewId } = (await viewer.frame(0))!;
    await viewer.close('idle');
    for (const after of [0, 10 ** 9]) expect(await viewer.frame(after)).toEqual({ seq: expect.any(Number), state: 'closed', reason: 'idle', viewId });
    await advance(60 * 60_000);
    expect(await viewer.frame(0)).toMatchObject({ state: 'closed', viewId });
  });

  it('a frame from a closed view page is acked but never shown', async () => {
    const p = await openView();
    await viewer.close('delete');
    const { seq } = (await viewer.frame(0))!;
    p.frame('LATE', 9);
    expect(await viewer.frame(0)).toEqual({ seq, state: 'closed', reason: 'delete', viewId: expect.any(String) });
    expect(chrome.sends.at(-1)).toMatchObject({ method: 'Page.screencastFrameAck', params: { sessionId: 9 } });
  });
});

describe('input (I5)', () => {
  it('without an open view → 409 (none, starting, closed)', async () => {
    expect(await code(() => viewer.input({ type: 'back' }))).toBe(409);
    const run = lane.hold('run');
    viewer.start();
    await flush();
    expect(await code(() => viewer.input({ type: 'text', text: 'x' }))).toBe(409);
    run();
    await flush();
    await viewer.close('delete');
    expect(await code(() => viewer.input({ type: 'back' }))).toBe(409);
    expect(chrome.sends.filter((x) => x.method.startsWith('Input.') || x.method === 'goBack')).toEqual([]);
  });

  it('a click is sent as left button, modifiers 0, press then release', async () => {
    const p = await openView();
    await viewer.input({ type: 'click', x: 10, y: 20, clickCount: 2 });
    expect(chrome.sends.filter((x) => x.method === 'Input.dispatchMouseEvent')).toEqual(
      ['mousePressed', 'mouseReleased'].map((type) => ({
        page: p.id,
        method: 'Input.dispatchMouseEvent',
        params: { type, x: 10, y: 20, button: 'left', clickCount: 2, modifiers: 0 },
      })),
    );
  });

  it('Enter carries text \\r; other keys carry none; text, wheel, back and reload reach the page', async () => {
    const p = await openView();
    p.navigate('https://www.linkedin.com/checkpoint/challenge'); // Back has a LinkedIn page to go to
    await viewer.input({ type: 'key', key: 'Enter' });
    await viewer.input({ type: 'key', key: 'Backspace' });
    await viewer.input({ type: 'text', text: 'pässwörd' });
    await viewer.input({ type: 'wheel', x: 1, y: 2, dx: 0, dy: 120 });
    await viewer.input({ type: 'back' });
    await viewer.input({ type: 'reload' });
    const sent = chrome.sends.filter((x) => x.method.startsWith('Input.') || x.method === 'goBack' || x.method === 'reload');
    expect(sent).toEqual([
      { page: p.id, method: 'Input.dispatchKeyEvent', params: { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0, text: '\r' } },
      { page: p.id, method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0 } },
      { page: p.id, method: 'Input.dispatchKeyEvent', params: { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, modifiers: 0 } },
      { page: p.id, method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, modifiers: 0 } },
      { page: p.id, method: 'Input.insertText', params: { text: 'pässwörd' } },
      { page: p.id, method: 'Input.dispatchMouseEvent', params: { type: 'mouseWheel', x: 1, y: 2, deltaX: 0, deltaY: 120, modifiers: 0 } },
      { page: p.id, method: 'goBack' },
      { page: p.id, method: 'reload' },
    ]);
  });

  it('input reaches only the view page, never another page of the context', async () => {
    await chrome.ctx.newPage(); // a reader page that existed before the view
    const p = await openView();
    await viewer.input({ type: 'text', text: 'x' });
    await viewer.input({ type: 'click', x: 1, y: 1, clickCount: 1 });
    const pages = new Set(chrome.sends.filter((x) => x.method.startsWith('Input.')).map((x) => x.page));
    expect([...pages]).toEqual([p.id]);
  });

  it('an input of an unknown type (past the validator) sends nothing', async () => {
    await openView();
    const before = chrome.sends.length;
    await viewer.input({ type: 'zoom' } as unknown as Parameters<LinkedinViewer['input']>[0]);
    expect(chrome.sends.slice(before)).toEqual([]);
  });

  it('a send that fails (page closing) does not reject the input, and its warning never carries the typed text (I13)', async () => {
    const out: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((x) => (out.push(String(x)), true));
    Logger.overrideLogger(new ConsoleLogger({ json: true }));
    try {
      const p = await openView();
      p.closed = true; // sends now throw
      await expect(viewer.input({ type: 'text', text: 'SECRET-TYPED pässwörd' })).resolves.toBeUndefined();
    } finally {
      Logger.overrideLogger(new ConsoleLogger());
    }
    const events = out.map((l) => JSON.parse(l).message);
    expect(events).toContainEqual({ event: 'view-error', viewId: expect.any(String), reason: 'input', error: 'Error', code: 'closed' });
    expect(out.join('')).not.toMatch(/SECRET|p\\u00e4ssw|pässw/);
  });
});

describe('login detection (I6)', () => {
  it('the 2 s poll detects a login without a navigation event, not before 2 s', async () => {
    const p = await openView();
    chrome.cookie = true;
    chrome.photoAlt = 'Ada';
    p.current = 'https://www.linkedin.com/feed/'; // an in-page transition: no framenavigated
    await advance(1_999);
    expect(viewer.state).toBe('open');
    await advance(1);
    expect(await viewer.frame(0)).toMatchObject({ state: 'logged-in', name: 'Ada' });
  });

  it('a login runs onLogin once (it drops a finished task\'s error)', async () => {
    const onLogin = vi.fn();
    viewer.onLogin = onLogin;
    const p = await openView();
    await advance(10_000);
    expect(onLogin).not.toHaveBeenCalled();
    chrome.cookie = true;
    chrome.photoAlt = 'Ada';
    p.current = 'https://www.linkedin.com/feed/';
    await advance(2_000);
    expect(onLogin).toHaveBeenCalledTimes(1);
  });

  it('no photo: 5 s on the feed with the cookie counts, without a name; the clock starts on arrival at the feed', async () => {
    const p = await openView();
    chrome.cookie = true;
    await advance(10_000); // on the login page: never
    expect(viewer.state).toBe('open');
    p.navigate('https://www.linkedin.com/feed/');
    await advance(4_000);
    expect(viewer.state).toBe('open');
    await advance(2_000);
    const f = await viewer.frame(0);
    expect(f).toMatchObject({ state: 'logged-in' });
    expect(f).not.toHaveProperty('name');
  });

  it('no photo: leaving the feed restarts the 5 s clock', async () => {
    const p = await openView();
    chrome.cookie = true;
    p.navigate('https://www.linkedin.com/feed/');
    await advance(4_000);
    p.navigate('https://www.linkedin.com/mynetwork/');
    await flush();
    p.navigate('https://www.linkedin.com/feed/');
    await advance(4_000);
    expect(viewer.state).toBe('open');
    await advance(2_000);
    expect(viewer.state).toBe('none');
  });

  it.each([
    ['login-submit', 'https://www.linkedin.com/uas/login-submit', true, 'Ada'],
    ['checkpoint', 'https://www.linkedin.com/checkpoint/challenge/x', true, 'Ada'],
    ['another host', 'https://linkedin.com/feed/', true, 'Ada'],
    ['feed without the cookie', 'https://www.linkedin.com/feed/', false, 'Ada'],
  ])('never on %s', async (_n, url, cookie, alt) => {
    const p = await openView();
    chrome.cookie = cookie;
    chrome.photoAlt = alt;
    p.navigate(url);
    await advance(20_000);
    void viewer.frame(0);
    expect(viewer.state).toBe('open');
  });
});

describe('spawned pages', () => {
  it('a page opened while the view is open is closed; one opened after it closed is left alone', async () => {
    const p = await openView();
    const popup = await chrome.ctx.newPage();
    await flush();
    chrome.ctx.emitPage(p); // the view page's own event, arriving late
    await flush();
    expect([popup.closed, p.closed, viewer.state]).toEqual([true, false, 'open']);
    await viewer.close('delete');
    const later = await chrome.ctx.newPage();
    await flush();
    expect(later.closed).toBe(false);
  });
});

describe('navigation guard wiring (I9; the guard itself: linkedin-viewer.chrome.spec.ts)', () => {
  it('is installed before the first goto and removed when the view ends, after the page closes and before the lane frees', async () => {
    const p = await openView();
    expect(chrome.sends.filter((x) => x.method === 'Fetch.enable')).toEqual([
      { page: p.id, method: 'Fetch.enable', params: { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }] } },
    ]);
    await viewer.close('delete');
    expect(p.closed).toBe(true);
    expect(chrome.events).toEqual(['route', 'goto', 'close', 'unroute (lane busy: true)']);
    expect([chrome.routes, lane.busy]).toEqual([0, false]);
  });

  // F3: a main frame can reach a document no request shows (a subframe's blob:, about:blank); the guard closes the page.
  it.each(['blob:http://evil.test/0d6c', 'data:text/html,<h1>x', 'about:blank', 'about:srcdoc', 'file:///etc/passwd', 'http://evil.test/', 'https://linkedin.com.evil.test/', 'file://www.linkedin.com/etc/passwd', 'not a url'])(
    'the main frame commits %s after LinkedIn: the view page closes, the view ends error, the lane frees',
    async (url) => {
      const p = await openView();
      p.navigate('https://www.linkedin.com/checkpoint/challenge');
      await flush();
      expect(p.closed).toBe(false);
      p.navigate(url);
      await flush();
      expect([p.closed, viewer.state, lane.busy]).toEqual([true, 'none', false]);
      expect(await viewer.frame(0)).toMatchObject({ state: 'closed', reason: 'error' });
    },
  );

  it.each([
    ['Chrome\'s own error page (a blocked hop)', 'chrome-error://chromewebdata/'],
    ['a LinkedIn subdomain over https', 'https://static.licdn.com/x'],
    ['about:blank before the first LinkedIn page', 'about:blank'],
  ])('the main frame commits %s: the view stays open', async (_n, url) => {
    const p = await openView();
    p.navigate(url);
    await flush();
    expect([p.closed, viewer.state]).toEqual([false, 'open']);
  });

  // N5: between a foreign commit and the close landing, Chrome still paints that document: none of it is served.
  it.each(['blob:https://evil.test/0d6c', 'data:text/html,x', 'https://evil.test/x', 'about:blank'])(
    'frames painted after the main frame commits %s (close not landed yet) are never served',
    async (url) => {
      const p = await openView();
      p.frame('LINKEDIN', 1);
      const { seq } = (await viewer.frame(0))!;
      vi.spyOn(p, 'close').mockImplementationOnce(async () => undefined); // Chrome has not closed it yet
      p.navigate(url);
      p.frame('FOREIGN', 2);
      await flush();
      expect(await viewer.frame(0)).toMatchObject({ seq, jpeg: 'LINKEDIN', path: '/login' });
    },
  );

  it('frames of Chrome\'s own error page (a blocked hop) are served', async () => {
    const p = await openView();
    p.navigate('chrome-error://chromewebdata/');
    p.frame('ERRORPAGE', 1);
    expect(await viewer.frame(0)).toMatchObject({ jpeg: 'ERRORPAGE', state: 'open' });
  });

  // N3: Back on the first LinkedIn page would land on the tab's initial about:blank, which the guard closes.
  it('Back on the first LinkedIn page does nothing: no goBack, the view stays open', async () => {
    const p = await openView();
    await viewer.input({ type: 'back' });
    await flush();
    expect([chrome.sends.filter((x) => x.method === 'goBack'), p.closed, viewer.state, p.current]).toEqual([[], false, 'open', 'https://www.linkedin.com/login']);
  });

  it('Back from a second LinkedIn page goes back to the first and the view stays open; a second Back does nothing', async () => {
    const p = await openView();
    p.navigate('https://www.linkedin.com/checkpoint/challenge');
    await viewer.input({ type: 'back' });
    await viewer.input({ type: 'back' });
    await flush();
    expect([chrome.sends.filter((x) => x.method === 'goBack').length, p.current, p.closed, viewer.state]).toEqual([1, 'https://www.linkedin.com/login', false, 'open']);
  });

  it('Back to a foreign http entry still goes (the guard blocks the load itself)', async () => {
    const p = await openView();
    // A foreign link was blocked (its entry stays), then the user went on to the feed.
    [p.history, p.index] = [['about:blank', 'https://www.linkedin.com/login', 'http://evil.test/x', 'https://www.linkedin.com/feed/'], 3];
    await viewer.input({ type: 'back' });
    expect(chrome.sends.filter((x) => x.method === 'goBack')).toHaveLength(1);
  });

  it('a subframe that commits a blob: document leaves the view open (only the main frame counts)', async () => {
    const p = await openView();
    p.navigateSubframe('blob:http://evil.test/0d6c');
    await flush();
    expect([p.closed, viewer.state]).toEqual([false, 'open']);
  });

  it('a view ended while its guard installs still removes it, and the next view works', async () => {
    const g = gate();
    chrome.routeGate = g.promise; // ended after the route is in, before the guard returns
    viewer.start();
    await flush();
    await viewer.close('delete');
    g.open();
    await flush();
    expect([chrome.routes, lane.busy, chrome.gotos]).toEqual([0, false, []]);
    chrome.routeGate = undefined;
    await secondViewWorks();
    expect(chrome.routes).toBe(0);
  });
});

// F2: a view ended while its page opened (or while its guard was on the way in) must install nothing once the lane has
// passed on: the guard's context route would abort the next holder's /feed load and its page listener close its page.
describe('a view ended before its guard is in installs nothing after the lane moved on (I9)', () => {
  // Past newPage, end() closes the view page, but Chrome may not have closed it yet when the next step answers.
  it.each([
    ['newPage', () => { const g = gate(); chrome.newPageGate = g.promise; return g; }, false],
    ['the view\'s CDP session', () => { const g = gate(); chrome.cdpSessionGate = { n: 1, promise: g.promise }; return g; }, true],
    ['the guard\'s CDP session', () => { const g = gate(); chrome.cdpSessionGate = { n: 2, promise: g.promise }; return g; }, true],
    ['Page.enable', () => { const g = gate(); chrome.sendGate = { method: 'Page.enable', promise: g.promise }; return g; }, true],
    ['Fetch.enable', () => { const g = gate(); chrome.sendGate = { method: 'Fetch.enable', promise: g.promise }; return g; }, true],
  ])('ended during %s: no route, no page listener, the next holder keeps its page; the next view works', async (_n, arm, closeLags) => {
    const routeHolders: string[][] = [];
    const route = chrome.ctx.route;
    chrome.ctx.route = async (u: string, h: unknown) => (routeHolders.push(lane.holderLabels()), route(u, h));
    const pageListeners = chrome.ctx.listeners();
    const g = arm();
    viewer.start();
    await flush();
    expect(chrome.pages).toHaveLength(1);
    if (closeLags) vi.spyOn(view(), 'close').mockImplementationOnce(async () => undefined);
    const checkGranted = lane.acquire('check', new AbortController().signal);
    await viewer.close('delete');
    const releaseCheck = await checkGranted;
    expect(lane.holderLabels()).toEqual(['check']);
    const [sessionsAtEnd, sendsAtEnd] = [chrome.cdpSessions, chrome.sends.length];
    g.open(); // the dead view's step answers
    await flush();
    // Past the end nothing more starts on the dead page: no CDP session, no command but stopping the screencast.
    expect([chrome.cdpSessions - sessionsAtEnd, chrome.sends.slice(sendsAtEnd).map((x) => x.method).filter((m) => m !== 'Page.stopScreencast')]).toEqual([0, []]);
    const checkPage = (await chrome.ctx.newPage()) as unknown as { closed: boolean };
    await flush();
    expect({ routeHolders, routes: chrome.routes, listeners: chrome.ctx.listeners(), checkPageClosed: checkPage.closed, viewPageClosed: view().closed, gotos: chrome.gotos })
      .toEqual({ routeHolders: [], routes: 0, listeners: pageListeners, checkPageClosed: false, viewPageClosed: true, gotos: [] });
    releaseCheck();
    chrome.ctx.route = route;
    chrome.cdpSessionGate = undefined;
    chrome.sendGate = undefined;
    await secondViewWorks();
  });
});

describe('a guard install that throws part way leaves nothing behind (I9)', () => {
  const closedErr = () => new Error('Target page, context or browser has been closed');
  it.each([
    ['Page.enable', (c: typeof chrome) => (c.cdpError = { method: 'Page.enable', error: closedErr() })],
    ['Fetch.enable', (c: typeof chrome) => (c.cdpError = { method: 'Fetch.enable', error: closedErr() })],
    ['context.route (handler already registered)', (c: typeof chrome) => (c.routeError = closedErr())],
  ])('%s throws: no route, no page listener, the CDP session detached; the view ends error; the next view works', async (_n, arm) => {
    const pageListeners = chrome.ctx.listeners();
    arm(chrome);
    viewer.start();
    await flush();
    expect(viewer.state).toBe('none');
    expect((await viewer.frame(0))).toMatchObject({ state: 'closed', reason: 'error' });
    expect([chrome.routes, chrome.ctx.listeners(), chrome.detaches, lane.busy, chrome.gotos]).toEqual([0, pageListeners, 1, false, []]);
    chrome.cdpError = undefined;
    chrome.routeError = undefined;
    await secondViewWorks();
  });
});

describe('guardNavigation classifies each paused request (I9)', () => {
  /** guardNavigation on a bare fake context: emits Fetch.requestPaused / Page.frameAttached and records the verdicts. */
  async function guarded() {
    const on: Record<string, (e: unknown) => void> = {};
    const verdicts: { id: string; method: string }[] = [];
    const cdp = { on: (ev: string, fn: (e: unknown) => void) => void (on[ev] = fn), send: async (method: string, params?: { requestId?: string }) => void (params?.requestId && verdicts.push({ id: params.requestId, method })), detach: async () => undefined };
    const ctx = { newCDPSession: async () => cdp, route: async () => undefined, unroute: async () => undefined, on: () => undefined, off: () => undefined };
    const page = { on: () => undefined, off: () => undefined }; // the main-frame commit watch (not under test here)
    await guardNavigation(page as never, ctx as never, ['linkedin.com']);
    const paused = async (requestId: string, url: string, frameId = 'main') => {
      on['Fetch.requestPaused']({ requestId, frameId, request: { url } });
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    return { paused, attached: (frameId: string, parentFrameId?: string) => on['Page.frameAttached']({ frameId, parentFrameId }), verdicts };
  }

  it('main frame: LinkedIn continues, another host fails, a URL it cannot parse fails (closed, not open)', async () => {
    const g = await guarded();
    await g.paused('a', 'https://www.linkedin.com/feed/');
    await g.paused('b', 'https://evil.test/');
    await g.paused('c', 'not a url');
    expect(g.verdicts).toEqual([
      { id: 'a', method: 'Fetch.continueRequest' },
      { id: 'b', method: 'Fetch.failRequest' },
      { id: 'c', method: 'Fetch.failRequest' },
    ]);
  });

  it('only a frame attached under a parent counts as a subframe (may load any host)', async () => {
    const g = await guarded();
    g.attached('sub', 'main');
    g.attached('top'); // no parent: a main frame
    await g.paused('a', 'https://thirdparty.test/', 'sub');
    await g.paused('b', 'https://evil.test/', 'top');
    expect(g.verdicts).toEqual([
      { id: 'a', method: 'Fetch.continueRequest' },
      { id: 'b', method: 'Fetch.failRequest' },
    ]);
  });
});

describe('a frozen Chrome at view end', () => {
  it('the page close that never answers: at 5 s the browser is closed (which drops the guard), then the lane is freed', async () => {
    await openView();
    chrome.pageCloseHangs = true;
    let done = false;
    void viewer.close('shutdown').then(() => (done = true));
    await vi.advanceTimersByTimeAsync(4_999);
    expect([done, chrome.browserCloses, lane.busy]).toEqual([false, 0, true]);
    await vi.advanceTimersByTimeAsync(1);
    expect([done, chrome.browserCloses, lane.busy]).toEqual([true, 1, false]);
    expect(chrome.events.at(-1)).toBe('browser close (lane busy: true)');
  });

  it('a healthy end never closes the browser and leaves no timer', async () => {
    await openView();
    await viewer.close('delete');
    expect([chrome.browserCloses, lane.busy]).toEqual([0, false]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('allowedHost (I9)', () => {
  it('admits LinkedIn hosts and their subdomains, nothing that only resembles them', () => {
    const ok = ['linkedin.com', 'www.linkedin.com', 'media.licdn.com', 'static.licdn.com'];
    const no = ['linkedin.com.evil.test', 'evillinkedin.com', 'www.linkedin.com.', 'licdn.com.', 'linkedin.co', 'xlicdn.com', 'evil.test', ''];
    expect(ok.filter((h) => !allowedHost(h, LINKEDIN_HOSTS))).toEqual([]);
    expect(no.filter((h) => allowedHost(h, LINKEDIN_HOSTS))).toEqual([]);
  });
});

describe('logging (I13)', () => {
  it('JSON logs never carry frames, typed text or URL queries, and still tell the story', async () => {
    const out: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => (out.push(String(s)), true));
    Logger.overrideLogger(new ConsoleLogger({ json: true }));
    const p = await openView();
    p.frame('SECRET-FRAME-BASE64', 1);
    await viewer.input({ type: 'text', text: 'SECRET-TYPED' });
    chrome.cookie = true;
    chrome.photoAlt = 'Ada';
    p.navigate('https://www.linkedin.com/feed/?trk=SECRET-QUERY');
    await advance(2_000);
    await advance(2_000);
    await viewer.close('delete');
    chrome.gotoError = new Error('boom at http://127.0.0.1:3530/x?token=SECRET-QUERY');
    viewer.start();
    await flush();
    Logger.overrideLogger(new ConsoleLogger());
    const text = out.join('');
    expect(text).not.toMatch(/SECRET/);
    const events = out.map((l) => JSON.parse(l).message).filter((m) => typeof m === 'object');
    expect(events).toContainEqual({ event: 'linkedin-state', from: 'none', to: 'ok', cause: 'view', liAt: true });
    expect(events).toContainEqual(expect.objectContaining({ event: 'view-end', reason: 'login', frames: 1, sinceInputMs: expect.any(Number) }));
    expect(events).toContainEqual(expect.objectContaining({ event: 'view-error', reason: 'error', error: 'Error' }));
    expect(events).toContainEqual(expect.objectContaining({ event: 'view-end', reason: 'error' }));
  });

  it('a failed input logs only the error name, never its text (which can carry what was typed)', async () => {
    const warns: string[] = [];
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void warns.push(JSON.stringify(m)));
    await openView();
    chrome.cdpError = { method: 'Input.insertText', error: new TypeError('insertText failed for SECRET-TYPED at https://x/?q=SECRET-QUERY') };
    await viewer.input({ type: 'text', text: 'SECRET-TYPED' });
    const logged = warns.filter((w) => w.includes('"input"'));
    expect(logged).toHaveLength(1);
    expect(JSON.parse(logged[0])).toMatchObject({ event: 'view-error', reason: 'input', error: 'TypeError' });
    expect(warns.join('')).not.toMatch(/SECRET/);
  });

  it('each view-error site adds a coarse code beside the class name, never the message', async () => {
    const warns: string[] = [];
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void warns.push(JSON.stringify(m)));
    const events = () => warns.map((w) => JSON.parse(w)).filter((m) => m?.event === 'view-error');
    // start: a goto that cannot resolve the host
    chrome.gotoError = new Error('page.goto: net::ERR_NAME_NOT_RESOLVED at https://www.linkedin.com/login?x=SECRET-Q');
    viewer.start();
    await flush();
    expect(events()).toContainEqual(expect.objectContaining({ reason: 'error', error: 'Error', code: 'dns' }));
    await viewer.close('delete');
    chrome.gotoError = undefined;
    // login-check: a timeout
    await openView();
    chrome.queryError = Object.assign(new Error('Timeout 30000ms exceeded SECRET'), { name: 'TimeoutError' });
    await advance(2_000);
    expect(events()).toContainEqual(expect.objectContaining({ reason: 'login-check', error: 'TimeoutError', code: 'timeout' }));
    chrome.queryError = undefined;
    await viewer.close('delete');
    // input: a closed page
    const p = await openView();
    p.closed = true;
    await viewer.input({ type: 'text', text: 'SECRET-TYPED' });
    expect(events()).toContainEqual(expect.objectContaining({ reason: 'input', code: 'closed' }));
    expect(warns.join('')).not.toMatch(/SECRET/);
  });

  it('a failing login check is logged once per view, however often it fails', async () => {
    const warns: string[] = [];
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void warns.push(JSON.stringify(m)));
    await openView();
    chrome.queryError = new Error('Execution context was destroyed');
    await advance(10_000);
    expect(warns.filter((w) => w.includes('login-check'))).toHaveLength(1);
    await viewer.close('delete');
    await openView();
    await advance(2_000);
    expect(warns.filter((w) => w.includes('login-check'))).toHaveLength(2); // the next view logs its own
  });

  it('a DELETE during the lane wait is an end, not a warning', async () => {
    const warns: string[] = [];
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void warns.push(JSON.stringify(m)));
    const run = lane.hold('run');
    viewer.start();
    await flush();
    await viewer.close('delete');
    await flush();
    run();
    expect(warns).toEqual([]);
  });
});

describe('a second site on the same viewer (I21)', () => {
  const GH = 'https://my.greenhouse.io/users/sign_in';
  let apply: ReturnType<typeof fakeChrome>;
  let held: number;
  let busy: boolean;
  let ended: number;
  let inputs: string[];
  let loggedIn: boolean;
  let gh: LoginViewer;
  const site = (over: Partial<ViewSite> = {}): ViewSite => ({
    name: 'greenhouse',
    start: GH,
    hosts: ['greenhouse.io'],
    guard: {
      get busy() {
        return busy;
      },
      acquire: async () => {
        held++;
        return () => void held--;
      },
    },
    browser: apply.browser,
    onEnd: () => void ended++,
    onInput: (t) => void inputs.push(t),
    checkLogin: async () => ({ ok: loggedIn, name: loggedIn ? 'Gus' : undefined, liAt: loggedIn }),
    ...over,
  });
  beforeEach(() => {
    apply = fakeChrome();
    [held, ended, inputs, busy, loggedIn] = [0, 0, [], false, false];
    gh = new LoginViewer(site());
  });
  afterEach(() => gh.close('shutdown'));
  const open = async (v: LoginViewer) => {
    v.start();
    await flush();
    expect(v.state).toBe('open');
  };

  it('each instance holds its own view: ending one leaves the other open, and each answers its own frames', async () => {
    await open(viewer);
    await open(gh);
    expect(apply.gotos).toEqual([{ page: 0, url: GH }]);
    expect(chrome.gotos).toEqual([{ page: 0, url: 'https://www.linkedin.com/login' }]);
    await gh.close('delete');
    expect([gh.state, viewer.state]).toEqual(['none', 'open']);
    expect(await viewer.frame(0)).toMatchObject({ state: 'open' });
    expect(await gh.frame(0)).toMatchObject({ state: 'closed', reason: 'delete' });
    expect(lane.busy).toBe(true);
  });

  it('frames are served only for the site\'s own hosts', async () => {
    await open(gh);
    apply.pages[0].frame('GH-JPEG', 1);
    expect(await gh.frame(0)).toMatchObject({ jpeg: 'GH-JPEG', path: '/users/sign_in' });
    apply.pages[0].current = 'https://www.linkedin.com/feed/';
    apply.pages[0].frame('OFF-SITE', 2);
    expect((await gh.frame(0))?.jpeg).toBe('GH-JPEG');
  });

  it('the navigation guard is installed with the site\'s hosts: its own pages stay, others are closed', async () => {
    await open(gh);
    const p = apply.pages[0];
    p.navigate('https://boards.greenhouse.io/x');
    await flush();
    expect(p.closed).toBe(false);
    p.navigate('https://evil.test/');
    await flush();
    expect(p.closed).toBe(true);
  });

  it('copy names its own site', async () => {
    await open(gh);
    expect(await code(() => gh.start())).toBe(409);
    await gh.close('delete');
    await expect(gh.input({ type: 'text', text: 'x' })).rejects.toThrow('The Greenhouse browser is not open.');
    await expect(viewer.input({ type: 'text', text: 'x' })).rejects.toThrow('The LinkedIn browser is not open.');
  });

  it('a Greenhouse view never closes its browser, even when the page close hangs (its browser has no close); the guard is still released', async () => {
    gh = new LoginViewer(site({ browser: { context: () => apply.browser.context() } }));
    await open(gh);
    apply.pageCloseHangs = true;
    void gh.close('shutdown');
    await vi.advanceTimersByTimeAsync(5_000);
    expect([apply.browserCloses, held, ended]).toEqual([0, 0, 1]);
  });

  describe('the shipped GreenhouseViewer', () => {
    const real = () => {
      const calls: string[] = [];
      const closeBrowser = vi.fn(async () => undefined);
      const guard = { busy: false, holderLabels: () => [] as string[], acquire: async () => () => undefined };
      const applyFake = { loginGuard: () => guard, context: async () => apply.ctx, closeBrowser } as unknown as ApplyService;
      const gate = { reset: () => calls.push('reset'), armUser: () => calls.push('armUser'), noteUserAction: (t: string) => calls.push(`input ${t}`), closeUser: () => calls.push('closeUser') } as unknown as Gate;
      const v = new GreenhouseViewer(applyFake, gate, { setGreenhouse: () => undefined } as unknown as ProfileService, { start: GH, hosts: ['greenhouse.io'] });
      return { v, calls, closeBrowser };
    };

    it('ending the view never closes the shared apply browser, even when the page close hangs (I21)', async () => {
      const { v, closeBrowser } = real();
      await open(v);
      apply.pageCloseHangs = true;
      void v.close('shutdown');
      await vi.advanceTimersByTimeAsync(5_000);
      expect([closeBrowser.mock.calls.length, apply.browserCloses, v.state]).toEqual([0, 0, 'none']);
    });

    it('opening resets the gate before it arms the user window, input is forwarded, and the end closes the window (I12)', async () => {
      const { v, calls } = real();
      await open(v);
      expect(calls).toEqual(['reset', 'armUser']);
      await v.input({ type: 'text', text: 'x' });
      await v.close('delete');
      expect(calls.at(-1)).toBe('closeUser');
      expect(calls.filter((c) => c === 'reset')).toHaveLength(1);
    });

    it('a failing self check on the 2 s poll logs its coarse cause once per view, never a body', async () => {
      const warns: string[] = [];
      vi.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void warns.push(JSON.stringify(m)));
      const { v } = real();
      (apply.ctx as unknown as { request: unknown }).request = { get: async () => ({ status: () => 500, text: async () => 'SECRET-BODY' }) };
      await open(v);
      await advance(10_000);
      expect(warns.filter((w) => w.includes('greenhouse-self')).map((w) => JSON.parse(w))).toEqual([{ event: 'greenhouse-self', status: 500 }]);
      expect(warns.join('')).not.toMatch(/SECRET/);
      await v.close('delete');
      await open(v);
      await advance(2_000);
      expect(warns.filter((w) => w.includes('greenhouse-self'))).toHaveLength(2); // the next view logs its own
    });
  });

  it('a browser that can close is closed on the same hang', async () => {
    gh = new LoginViewer(site());
    await open(gh);
    apply.pageCloseHangs = true;
    void gh.close('shutdown');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(apply.browserCloses).toBe(1);
  });

  it('onEnd runs exactly once on each way an opened view ends (close, idle, launch failure), before the grant is released', async () => {
    const heldAtEnd: number[] = [];
    gh = new LoginViewer(site({ onEnd: () => void heldAtEnd.push(held) }));
    await open(gh);
    await gh.close('delete');
    await gh.close('delete'); // a second close of an ended view
    expect(heldAtEnd).toEqual([1]);
    await open(gh);
    // A poller keeps the no-poll clock alive, so only the idle timer (10 min without input) can end the view.
    for (let i = 0; i < 6 && gh.state !== 'none'; i++) {
      void gh.frame(1e9);
      await advance(2 * 60_000);
    }
    expect(await gh.frame(0)).toMatchObject({ state: 'closed', reason: 'idle' });
    expect(heldAtEnd).toEqual([1, 1]);
    apply.launchError = new Error('boom');
    gh.start();
    await flush();
    expect([gh.state, heldAtEnd]).toEqual(['none', [1, 1, 1]]);
  });

  it('a view that never opened never runs onEnd: closed while queued, or a grant that fails', async () => {
    let grant!: (r: () => void) => void;
    let refuse!: (e: Error) => void;
    const g = (signal: AbortSignal) =>
      new Promise<() => void>((ok, no) => {
        grant = ok;
        refuse = no;
        signal.addEventListener('abort', () => no(signal.reason));
      });
    // closed while queued: the guard honours the abort, nothing is granted late
    gh = new LoginViewer(site({ guard: { busy: true, acquire: async (_l, signal) => (held++, (await g(signal).finally(() => held--), () => undefined)) } }));
    gh.start();
    await flush();
    expect(held).toBe(1);
    await gh.close('delete');
    await flush();
    expect([gh.state, ended, apply.launches, apply.pages.length]).toEqual(['none', 0, 0, 0]);
    expect(held).toBe(0);
    // a non-abort rejection
    gh = new LoginViewer(site({ guard: { busy: true, acquire: (_l, signal) => g(signal) } }));
    gh.start();
    await flush();
    refuse(new Error('gate down'));
    await flush();
    expect([gh.state, ended]).toEqual(['none', 0]);
    // a grant that arrives after the close is released, not used
    let late = 0;
    gh = new LoginViewer(site({ guard: { busy: true, acquire: () => new Promise((ok) => (grant = ok)) } }));
    gh.start();
    await flush();
    await gh.close('delete');
    grant(() => void late++);
    await flush();
    expect([late, ended, apply.launches]).toEqual([1, 0, 0]);
  });

  it('a throwing onOpen ends the view as an error, and onEnd still runs once', async () => {
    gh = new LoginViewer(
      site({
        onOpen: () => {
          throw new Error('gate');
        },
      }),
    );
    gh.start();
    await flush();
    expect([gh.state, ended, held]).toEqual(['none', 1, 0]);
    expect(await gh.frame(0)).toMatchObject({ state: 'closed', reason: 'error' });
  });

  it('a throwing onInput is logged and the input dropped, not raised', async () => {
    const warns: string[] = [];
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void warns.push(JSON.stringify(m)));
    gh = new LoginViewer(
      site({
        onInput: () => {
          throw new Error('gate');
        },
      }),
    );
    await open(gh);
    await expect(gh.input({ type: 'text', text: 'x' })).resolves.toBeUndefined();
    expect(warns.some((w) => w.includes('"reason":"input"'))).toBe(true);
    expect(gh.state).toBe('open');
  });

  it('onEnd runs on a no-poll end', async () => {
    await open(gh);
    await advance(3 * 60_000 + 1);
    expect([gh.state, ended]).toEqual(['none', 1]);
  });

  it('onEnd runs on a login, and onLogin gets the name once', async () => {
    const names: (string | undefined)[] = [];
    gh = new LoginViewer(site({ onLogin: (l) => void names.push(l.name) }));
    await open(gh);
    loggedIn = true;
    await advance(2_000);
    await advance(2_000);
    expect([gh.state, ended, names]).toEqual(['none', 1, ['Gus']]);
    expect(await gh.frame(0)).toMatchObject({ state: 'logged-in', name: 'Gus' });
  });

  it('a throwing onEnd is logged, not raised, and the view is still ended', async () => {
    const warns: string[] = [];
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void warns.push(JSON.stringify(m)));
    gh = new LoginViewer(
      site({
        onEnd: () => {
          throw new Error('gate');
        },
      }),
    );
    await open(gh);
    await gh.close('delete');
    expect(gh.state).toBe('none');
    expect(warns.some((w) => w.includes('on-end'))).toBe(true);
    expect(warns.map((w) => JSON.parse(w)).find((m) => m?.reason === 'on-end')).toMatchObject({ error: 'Error', code: 'Error' });
  });

  it('forwards each input type to onInput, only for an input that reached the open view', async () => {
    await expect(gh.input({ type: 'text', text: 'x' })).rejects.toThrow();
    expect(inputs).toEqual([]);
    await open(gh);
    await gh.input({ type: 'text', text: 'x' });
    await gh.input({ type: 'wheel', x: 1, y: 2, dx: 0, dy: 120 });
    expect(inputs).toEqual(['text', 'wheel']);
  });

  it('a busy guard shows the waiting state until the grant, not a 409', async () => {
    let grant!: () => void;
    const g = new Promise<void>((r) => (grant = r));
    busy = true;
    gh = new LoginViewer(
      site({
        guard: {
          get busy() {
            return busy;
          },
          acquire: async () => (await g, () => undefined),
        },
      }),
    );
    gh.start();
    await flush();
    expect(await gh.frame(0)).toMatchObject({ state: 'starting', waiting: true });
    busy = false;
    grant();
    await flush();
    expect(gh.state).toBe('open');
  });
});
