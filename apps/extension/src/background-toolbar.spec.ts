// The toolbar icon's right-click menu, and what the worker does with the switch and the hidden sites it flips. Over a
// fake `chrome` whose storage tells of its changes, as Chrome's does.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEXTS } from './texts';

const runs = vi.hoisted(() => ({ startFill: vi.fn(), forgetTab: vi.fn(async () => undefined), dropQuestions: vi.fn(async () => undefined), targetChanged: vi.fn(), onFillMessage: vi.fn() }));
vi.mock('./fill/runs', () => runs);

type Listener = (...args: any[]) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
type Tab = { id: number; url?: string; active?: boolean };
const listeners: Record<string, Listener[]> = {};
const event = (name: string) => ({ addListener: (l: Listener) => (listeners[name] ??= []).push(l) });
const fire = (name: string, ...args: unknown[]) => listeners[name].forEach((l) => l(...args));
let store: Record<string, unknown> = {};
let tab: Tab;
const items: Record<string, { title?: string; enabled?: boolean; contexts?: string[] }> = {};
const told: unknown[] = [];
const notes: string[] = [];
const query = vi.fn(async (q: { active?: boolean }) => (q.active ? [tab] : [tab, { id: 2 }]));
const done = () => new Promise((r) => setTimeout(r, 10));
const click = async (menuItemId: string) => {
  fire('menu', { menuItemId }, tab);
  await done();
};

beforeAll(async () => {
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        setAccessLevel: async () => undefined,
        get: async (keys: string | string[]) => Object.fromEntries([keys].flat().map((k) => [k, store[k]])),
        set: async (values: Record<string, unknown>) => {
          Object.assign(store, values);
          fire('storage', Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { newValue: v }])), 'local');
        },
      },
      session: { get: async () => ({}), set: async () => undefined },
      onChanged: event('storage'),
    },
    runtime: { id: 'me', onConnect: event('connect'), onMessage: event('message'), onInstalled: event('installed'), onStartup: event('startup') },
    contextMenus: {
      onClicked: event('menu'),
      create: ({ id, ...item }: { id: string }) => (items[id] = item),
      update: async (id: string, change: object) => Object.assign(items[id], change),
      remove: () => undefined,
      removeAll: (then: () => void) => then(),
    },
    commands: { onCommand: event('command') },
    action: { onClicked: event('action') },
    notifications: { create: async (_id: string, note: { message: string }) => notes.push(note.message) },
    tabs: {
      onRemoved: event('removed'),
      onActivated: event('activated'),
      onUpdated: event('updated'),
      query,
      sendMessage: async (id: number, m: unknown) => told.push([id, m]),
    },
    windows: { onFocusChanged: event('focus'), WINDOW_ID_NONE: -1 },
  });
  vi.stubGlobal('fetch', async () => new Response('[]'));
  await import('./background');
});

beforeEach(async () => {
  store = {};
  tab = { id: 1, url: 'https://jobs.acme.test/1', active: true };
  fire('installed', { reason: 'update' });
  await done();
  told.length = 0;
  notes.length = 0;
});

const site = () => [items['jh-site'].title, items['jh-site'].enabled];

describe('the toolbar icon menu', () => {
  it('has its three items on the icon', () => {
    expect(['jh-open', 'jh-pill', 'jh-site'].map((id) => [items[id].title, items[id].contexts])).toEqual(
      [TEXTS.menuOpen, TEXTS.menuHideFill, TEXTS.menuHide].map((t) => [t, ['action']]));
  });

  it('hides and shows the site, and every tab asks again', async () => {
    await click('jh-site');
    expect([store['hidden'], site()]).toEqual([['jobs.acme.test'], [TEXTS.menuShow, true]]);
    expect(told).toEqual(expect.arrayContaining([[1, { type: 'hidden' }], [2, { type: 'plus' }]]));
    told.length = 0;
    await click('jh-site');
    expect([store['hidden'], site()]).toEqual([[], [TEXTS.menuHide, true]]);
    expect(told).toContainEqual([2, { type: 'plus' }]);
  });

  it('follows the tab the person is on: switched to, focused, or gone to another page', async () => {
    store['hidden'] = ['jobs.acme.test'];
    fire('activated', { tabId: 1, windowId: 1 });
    await done();
    expect(site()).toEqual([TEXTS.menuShow, true]);
    tab = { id: 1, url: 'chrome://settings', active: true };
    fire('focus', 3);
    await done();
    expect(site()).toEqual([TEXTS.menuHide, false]);
    tab = { id: 1, url: 'https://jobs.acme.test/2', active: true };
    fire('message', { type: 'state' }, { id: 'me', frameId: 0, tab }, () => undefined);
    await done();
    expect(site()).toEqual([TEXTS.menuShow, true]);
  });

  it('follows the active tab to a page with no script of ours', async () => {
    tab = { id: 1, url: 'chrome://settings', active: true };
    fire('updated', 1, { status: 'loading' }, tab);
    await done();
    expect(site()).toEqual([TEXTS.menuHide, false]);
  });

  it('stores nothing for a page that has no site', async () => {
    tab = { id: 1, url: 'chrome://settings', active: true };
    await click('jh-site');
    expect(store['hidden']).toBeUndefined();
  });

  it.each([['a frame', 1, true], ['a background tab', 0, false]])('a state message from %s asks for no title', async (_n, frameId, active) => {
    query.mockClear();
    fire('message', { type: 'state' }, { id: 'me', frameId, tab: { ...tab, active } }, () => undefined);
    await done();
    expect(query).not.toHaveBeenCalled();
  });

  it('keeps the title of the last tab asked for, however late the earlier read is', async () => {
    store['hidden'] = ['jobs.acme.test'];
    const late = { id: 1, url: 'https://jobs.acme.test/1' };
    query.mockImplementationOnce(() => new Promise((r) => setTimeout(() => r([late]), 5)));
    fire('activated', { tabId: 1, windowId: 1 });
    tab = { id: 3, url: 'https://other.test/', active: true };
    fire('activated', { tabId: 3, windowId: 1 });
    await done();
    expect(site()).toEqual([TEXTS.menuHide, true]);
  });

  it('flips the Fill button, and its title and the pages follow the switch', async () => {
    await click('jh-pill');
    expect([store['showFill'], items['jh-pill'].title]).toEqual([false, TEXTS.menuShowFill]);
    expect(told).toContainEqual([2, { type: 'plus' }]);
    const reply = vi.fn();
    fire('message', { type: 'state' }, { id: 'me', tab }, reply);
    await done();
    expect(reply.mock.calls[0][0]).toMatchObject({ fill: false });
    await click('jh-pill');
    expect([store['showFill'], items['jh-pill'].title]).toEqual([true, TEXTS.menuHideFill]);
  });

  it('the corner menu stores the switch too', async () => {
    fire('message', { type: 'show-fill', on: false }, { id: 'me', tab }, () => undefined);
    await done();
    expect(store['showFill']).toBe(false);
  });

  it('says why Open Job hunt did nothing', async () => {
    await click('jh-open');
    expect(notes).toEqual([TEXTS.setAddress]);
  });
});
