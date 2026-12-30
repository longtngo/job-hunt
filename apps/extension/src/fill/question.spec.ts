// The life of one question over a fake chrome: who may answer it, every way it ends as a "no", the small window in
// full screen, and the popup unset after each end.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (m?: unknown) => void;
const PAGE = 'chrome-extension://me/';

function fakes() {
  const world = {
    popups: new Map<number, string>(),
    opened: [] as number[],
    windows: new Map<number, string>(),
    created: [] as Array<Record<string, unknown>>,
    focused: [] as number[],
    refusal: undefined as string | undefined,
    /** How many opens fail as one does while a popup taken down is still loading. */
    busy: 0,
    active: true,
    nextWindow: 100,
    /** Holds windows.create until released. */
    hold: undefined as undefined | Promise<void>,
  };
  vi.stubGlobal('chrome', {
    runtime: { id: 'me', getURL: (p: string) => PAGE + p },
    action: {
      setPopup: async ({ tabId, popup }: { tabId: number; popup: string }) => void (popup ? world.popups.set(tabId, popup) : world.popups.delete(tabId)),
      openPopup: async ({ windowId }: { windowId: number }) => {
        if (world.refusal) throw new Error(world.refusal);
        if (world.busy-- > 0) throw new Error('Failed to open popup.');
        world.opened.push(windowId);
      },
    },
    tabs: { get: async (id: number) => ({ active: world.active, windowId: id * 10 }) },
    windows: {
      get: async () => ({ left: 100, top: 50, width: 1_000, height: 800 }),
      create: async (o: Record<string, unknown>) => {
        await world.hold;
        const id = world.nextWindow++;
        world.created.push(o);
        world.windows.set(id, o['url'] as string);
        return { id };
      },
      remove: async (id: number) => void world.windows.delete(id),
      update: async (id: number) => void world.focused.push(id),
    },
  });
  return world;
}

/** An ask page's port, as Chrome hands it to the worker. */
function port(url: string, id = 'me') {
  const on: { message: Listener[]; disconnect: Listener[] } = { message: [], disconnect: [] };
  const p = {
    sent: [] as unknown[],
    closed: false,
    sender: { id, url },
    onMessage: { addListener: (l: Listener) => on.message.push(l) },
    onDisconnect: { addListener: (l: Listener) => on.disconnect.push(l) },
    postMessage: (m: unknown) => void p.sent.push(m),
    disconnect: () => void (p.closed = true),
    say: (m: unknown) => on.message.forEach((l) => l(m)),
    leave: () => on.disconnect.forEach((l) => l()),
  };
  return p;
}

let world: ReturnType<typeof fakes>;
let q: typeof import('./question');
let done: ReturnType<typeof vi.fn<(a: string) => void>>;

beforeEach(async () => {
  vi.useFakeTimers();
  world = fakes();
  vi.resetModules();
  q = await import('./question');
  done = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = () => vi.advanceTimersByTimeAsync(10);
const connect = (p: ReturnType<typeof port>) => (q.onAskConnect(p as unknown as chrome.runtime.Port), p);
const ASK = { token: 't1', site: 'job-boards.greenhouse.io', board: 'Acme' };
/** Asked in tab 7, its ask page up. */
async function up(token = 't1', tabId = 7) {
  q.askUser(tabId, { ...ASK, token }, done);
  await settle();
  return connect(port(`${PAGE}ask.html?t=${token}`));
}

describe('the popup', () => {
  it('is set for the tab, opened, told what it asks, and unset once answered', async () => {
    const p = await up();
    expect([world.popups.get(7), world.opened]).toEqual(['ask.html?t=t1', [70]]);
    expect(p.sent).toEqual([{ site: 'job-boards.greenhouse.io', board: 'Acme' }]);
    p.say({ token: 't1', yes: true });
    expect(done.mock.calls).toEqual([['yes']]);
    expect([p.closed, world.popups.size, q.questionOpen(7)]).toEqual([true, 0, false]);
    p.say({ token: 't1', yes: true });
    p.leave();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Not now', (p: ReturnType<typeof port>) => p.say({ token: 't1', yes: false })],
    ['the page gone: Escape, a press elsewhere, an alert', (p: ReturnType<typeof port>) => p.leave()],
    ['a switch to another tab of its window', () => q.tabSwitched({ tabId: 8, windowId: 70 })],
    ['a page that opens no port', () => undefined],
  ])('%s is a no, and unsets the popup', async (name, how) => {
    let p: ReturnType<typeof port> | undefined;
    if (name === 'a page that opens no port') {
      q.askUser(7, ASK, done);
      await vi.advanceTimersByTimeAsync(q.CONNECT_LIMIT_MS - 100);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
    } else p = await up();
    how(p!);
    expect([done.mock.calls, world.popups.size]).toEqual([[['no']], 0]);
  });

  it.each([
    ['once: asked again, and the question stands', 1, [70], []],
    ['twice: refused', 2, [], [['refused']]],
  ])('Chrome failing to open the popup %s', async (_case, busy, opened, answers) => {
    world.busy = busy;
    q.askUser(7, ASK, done);
    await vi.advanceTimersByTimeAsync(q.REOPEN_MS - 100);
    expect([world.opened, done.mock.calls]).toEqual([[], []]);
    await vi.advanceTimersByTimeAsync(200);
    expect([world.opened, done.mock.calls]).toEqual([opened, answers]);
  });

  it('a question taken down while it waits to ask again opens nothing', async () => {
    world.busy = 1;
    q.askUser(7, ASK, done);
    await settle();
    q.closeQuestion(7);
    await vi.advanceTimersByTimeAsync(q.REOPEN_MS * 2);
    expect([world.opened, done.mock.calls]).toEqual([[], []]);
  });

  it('a switch to its own tab, or in another window, is not', async () => {
    await up();
    q.tabSwitched({ tabId: 7, windowId: 70 });
    q.tabSwitched({ tabId: 8, windowId: 80 });
    expect(done).not.toHaveBeenCalled();
  });

  it('a connected page is not dropped by the clock', async () => {
    await up();
    await vi.advanceTimersByTimeAsync(q.CONNECT_LIMIT_MS * 3);
    expect(done).not.toHaveBeenCalled();
  });

  it.each([
    ['another extension', `${PAGE}ask.html?t=t1`, 'other'],
    ['a content script of ours', 'https://acme.test/ask.html?t=t1', 'me'],
    ['another page of ours', `${PAGE}options.html?t=t1`, 'me'],
    ['an old question', `${PAGE}ask.html?t=t0`, 'me'],
    ['an address with more on it', `${PAGE}ask.html?t=t1&x=1`, 'me'],
  ])('%s is not listened to', async (_name, url, id) => {
    q.askUser(7, ASK, done);
    await settle();
    const p = connect(port(url, id));
    p.say({ token: 't1', yes: true });
    expect([p.closed, p.sent, done.mock.calls]).toEqual([true, [], []]);
  });

  it('a second page of the same question is turned away', async () => {
    const first = await up();
    const second = connect(port(`${PAGE}ask.html?t=t1`));
    second.say({ token: 't1', yes: true });
    expect([first.closed, second.closed, done.mock.calls]).toEqual([false, true, []]);
  });

  it.each([[{ token: 't0', yes: true }], [{ yes: true }], [{ token: 't1', yes: 'true' }], [{}], [null]])('%j answers nothing', async (m) => {
    const p = await up();
    p.say(m);
    expect([done.mock.calls, q.questionOpen(7)]).toEqual([[], true]);
  });

  it('closed by the worker, it answers nothing', async () => {
    const p = await up();
    q.closeQuestion(7);
    p.say({ token: 't1', yes: true });
    p.leave();
    expect([done.mock.calls, p.closed, world.popups.size]).toEqual([[], true, 0]);
  });

  it.each(['Cannot show popup for an inactive window.', 'Extension does not have a popup on the active tab.', 'anything else'])(
    '"%s" is a refusal', async (message) => {
      world.refusal = message;
      q.askUser(7, ASK, done);
      await settle();
      expect([done.mock.calls, world.popups.size, world.created]).toEqual([[['refused']], 0, []]);
    });

  it('a tab that is not in front is not asked in another tab\'s popup', async () => {
    world.active = false;
    q.askUser(7, ASK, done);
    await settle();
    expect([done.mock.calls, world.opened, world.popups.size]).toEqual([[['refused']], [], 0]);
  });

  it('a question taken down before Chrome is asked sets and opens nothing', async () => {
    q.askUser(7, ASK, done);
    q.closeQuestion(7);
    await settle();
    expect([world.popups.size, world.opened, done.mock.calls]).toEqual([0, [], []]);
  });

  it('two tabs each have their own', async () => {
    await up('t1', 7);
    const b = await up('t2', 8);
    b.say({ token: 't2', yes: true });
    expect([done.mock.calls, q.questionOpen(7), q.questionOpen(8)]).toEqual([[['yes']], true, false]);
  });
});

describe('full screen: a small window', () => {
  beforeEach(() => (world.refusal = 'Browser window has no toolbar.'));

  it('holds the same page, centred on the browser window, and is closed by the answer', async () => {
    const p = await up();
    expect(world.created).toEqual([{ type: 'popup', url: 'ask.html?t=t1', width: 380, height: 260, focused: true, left: 410, top: 140 }]);
    expect([world.popups.size, p.sent]).toEqual([0, [{ site: ASK.site, board: 'Acme', window: true }]]);
    q.showAgain(7);
    expect(world.focused).toEqual([100]);
    p.say({ token: 't1', yes: true });
    expect([done.mock.calls, world.windows.size]).toEqual([[['yes']], 0]);
  });

  it('is closed when its tab is left', async () => {
    await up();
    q.tabSwitched({ tabId: 9, windowId: 70 });
    expect([done.mock.calls, world.windows.size]).toEqual([[['no']], 0]);
  });

  it('is one at a time: a second tab\'s ends the first', async () => {
    const other = vi.fn();
    q.askUser(7, ASK, other);
    await settle();
    await up('t2', 8);
    expect([other.mock.calls, world.windows.size, q.questionOpen(7)]).toEqual([[['no']], 1, false]);
  });

  it('two asked at once still leave one', async () => {
    const other = vi.fn();
    let release!: () => void;
    world.hold = new Promise((r) => (release = r));
    q.askUser(7, ASK, other);
    q.askUser(8, { ...ASK, token: 't2' }, done);
    await settle();
    release();
    await settle();
    expect([world.windows.size, other.mock.calls.length + done.mock.calls.length]).toEqual([1, 1]);
  });

  it('a window that arrives after the question ended is closed', async () => {
    let release!: () => void;
    world.hold = new Promise((r) => (release = r));
    q.askUser(7, ASK, done);
    await settle();
    q.closeQuestion(7);
    release();
    await settle();
    expect([world.windows.size, world.created.length]).toEqual([0, 1]);
  });
});
