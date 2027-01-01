// The worker's wiring of the fill: what each browser event hands to fill/runs.ts. A menu click, the hotkey and a
// closed tab have no other check that runs without a browser.
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { TEXTS } from './texts';

const runs = vi.hoisted(() => ({ startFill: vi.fn(), forgetTab: vi.fn(async () => undefined), dropQuestions: vi.fn(async () => undefined), targetChanged: vi.fn(), onFillMessage: vi.fn(async () => undefined as unknown) }));
vi.mock('./fill/runs', () => runs);

type Listener = (...args: any[]) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
const listeners: Record<string, Listener> = {};
const event = (name: string) => ({ addListener: (l: Listener) => (listeners[name] = l) });
let droppedAtStart = 0;
const created: Array<{ id: string; contexts: string[] }> = [];

beforeAll(async () => {
  vi.stubGlobal('chrome', {
    storage: { local: { setAccessLevel: async () => undefined, get: async () => ({ showMenu: false }), set: async () => undefined }, session: { get: async () => ({}), set: async () => undefined }, onChanged: event('storage') },
    runtime: { id: 'me', onConnect: event('connect'), onMessage: event('message'), onInstalled: event('installed'), onStartup: event('startup'), lastError: undefined },
    contextMenus: { onClicked: event('menu'), create: (item: (typeof created)[number]) => created.push(item), update: async () => undefined, remove: () => undefined, removeAll: (done: () => void) => done() },
    commands: { onCommand: event('command') },
    action: { onClicked: event('action') },
    tabs: { onRemoved: event('removed'), onActivated: event('activated'), onUpdated: event('updated'), query: async () => [] },
    windows: { onFocusChanged: event('focus') },
  });
  await import('./background');
  droppedAtStart = runs.dropQuestions.mock.calls.length;
});

describe('the fill in the worker', () => {
  it('the menu item is there whatever the send switch says', async () => {
    listeners['installed']({ reason: 'update' });
    expect(created).toContainEqual({ id: 'jh-fill', title: 'Fill the form', contexts: ['page', 'frame', 'editable'] });
    await new Promise((r) => setTimeout(r, 0));
    // No `jh-send`: its switch is off.
    expect(created.map((c) => c.id)).toEqual(['jh-fill', 'jh-open', 'jh-pill', 'jh-site']);
  });

  it('the menu item starts a fill in the clicked frame', () => {
    listeners['menu']({ menuItemId: 'jh-fill', frameId: 4 }, { id: 7 });
    expect(runs.startFill).toHaveBeenLastCalledWith(7, { frameId: 4 });
    runs.startFill.mockClear();
    listeners['menu']({ menuItemId: 'jh-other' }, { id: 7 });
    listeners['menu']({ menuItemId: 'jh-fill' }, undefined);
    expect(runs.startFill).not.toHaveBeenCalled();
  });

  it('the hotkey starts a fill in its tab', () => {
    const manifest = JSON.parse(readFileSync(new URL('../public/manifest.json', import.meta.url), 'utf8'));
    expect(manifest.commands['fill-form'].suggested_key.default).toBe('Alt+Shift+F');
    expect(manifest.permissions).toContain('scripting');
    runs.startFill.mockClear();
    listeners['command']('fill-form', { id: 7 });
    expect(runs.startFill).toHaveBeenCalledWith(7, {});
    runs.startFill.mockClear();
    listeners['command']('other', { id: 7 });
    listeners['command']('fill-form', undefined);
    expect(runs.startFill).not.toHaveBeenCalled();
  });

  it('the toolbar icon starts a fill in its tab, as the menu does in the top document', () => {
    const manifest = JSON.parse(readFileSync(new URL('../public/manifest.json', import.meta.url), 'utf8'));
    expect(manifest.action.default_title).toBe(TEXTS.fillMenu);
    expect(manifest.action.default_popup).toBeUndefined();
    expect(manifest.minimum_chrome_version).toBe('127');
    runs.startFill.mockClear();
    listeners['action']({ id: 7 });
    expect(runs.startFill).toHaveBeenCalledWith(7, {});
    runs.startFill.mockClear();
    listeners['action']({});
    expect(runs.startFill).not.toHaveBeenCalled();
  });

  it('the worker drops the questions of the worker before, and listens for its ask page and tab switches', () => {
    expect(droppedAtStart).toBe(1);
    expect(Object.keys(listeners)).toEqual(expect.arrayContaining(['connect', 'activated']));
  });

  it('a closed tab is forgotten', () => {
    listeners['removed'](7);
    expect(runs.forgetTab).toHaveBeenCalledWith(7);
  });

  it('a fill message goes to the run, and its "no reply" stays no reply', async () => {
    const sender = { id: 'me', frameId: 0 };
    const reply = new Promise((r) => expect(listeners['message']({ type: 'fill-poll', junk: 1 }, sender, r)).toBe(true));
    expect(await reply).toBeUndefined();
    expect(runs.onFillMessage).toHaveBeenCalledWith({ type: 'fill-poll' }, sender);
    runs.onFillMessage.mockClear();
    listeners['message']({ type: 'fill-poll' }, { id: 'another' }, () => undefined);
    expect(runs.onFillMessage).not.toHaveBeenCalled();
  });
});
