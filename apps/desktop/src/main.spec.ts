import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The real setTimeout, captured at module scope before the fake timers replace it: it lets main.ts's promise chains settle.
const realSetTimeout = globalThis.setTimeout;
const settle = () => new Promise((r) => realSetTimeout(r, 0));

const state = vi.hoisted(() => ({
  userData: '',
  templates: [] as Array<Array<{ label?: string; enabled?: boolean; type?: string; click?: () => void }>>,
  fetches: [] as string[],
  release: { tag_name: 'v2026.12.27' },
  dialogResponse: 1,
  api: null as EventEmitter | null,
}));

vi.mock('electron', () => {
  const app = {
    getPath: () => state.userData,
    setPath: () => undefined,
    setName: () => undefined,
    commandLine: { hasSwitch: () => true }, // --user-data-dir wins, so pinAppName leaves userData alone
    getVersion: () => '2026.12.27',
    isPackaged: true, // the update wiring is packaged-only
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    on: () => undefined,
    quit: () => undefined,
    relaunch: () => undefined,
    focus: () => undefined,
    exit: () => undefined,
    getLoginItemSettings: () => ({ openAtLogin: false }),
    setLoginItemSettings: () => undefined,
  };
  return {
    app,
    // createMainWindow is mocked in ./window, so this is only the type and smoke's getAllWindows.
    BrowserWindow: class {
      static getAllWindows() {
        return [];
      }
    },
    clipboard: { writeText: () => undefined },
    dialog: { showMessageBox: async () => ({ response: state.dialogResponse }) },
    Menu: {
      buildFromTemplate: (template: unknown) => {
        state.templates.push(template as Array<{ label?: string; enabled?: boolean; type?: string; click?: () => void }>);
        return { items: [] };
      },
    },
    net: {
      fetch: (url: string) => {
        state.fetches.push(url);
        return Promise.resolve(new Response(JSON.stringify(state.release), { status: 200, headers: { 'content-type': 'application/json' } }));
      },
    },
    Notification: class {
      constructor(private readonly o: { title: string; body: string }) {}
      show() { /* recorded by the tray tests only through the menu */ }
    },
    powerSaveBlocker: { start: () => 1, stop: () => undefined, isStarted: () => false },
    session: {
      fromPartition: () => ({
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ shell: { apply: { queued: 0, running: false, paused: false } } }) }),
      }),
    },
    shell: { openExternal: async () => undefined, openPath: async () => '' },
    Tray: class {
      setImage = (): void => undefined;
      setToolTip = (): void => undefined;
      setContextMenu = (): void => undefined;
      destroy = (): void => undefined;
    },
    nativeImage: { createFromPath: () => ({ isEmpty: () => false }) },
    utilityProcess: { fork: () => ({ on: () => undefined, once: () => undefined, send: () => undefined, kill: () => undefined, pid: 1, stdout: null, stderr: null }) },
  };
});

vi.mock('./window', () => ({
  createMainWindow: () => ({
    on: () => undefined,
    loadURL: () => Promise.resolve(),
    show: () => undefined,
    focus: () => undefined,
    hide: () => undefined,
    isMinimized: () => false,
    restore: () => undefined,
    isDestroyed: () => false,
    isVisible: () => true,
    webContents: { session: {}, on: () => undefined, getURL: () => 'http://127.0.0.1/' },
  }),
  denyPermissions: () => undefined,
  harden: () => undefined,
  installShellHeader: () => undefined,
  shellRequestInit: (token: string, init: { method?: string; body?: string }) => ({ ...init, headers: { 'x-job-hunt-shell': token } }),
  trustedHandle: () => undefined,
}));

vi.mock('./power', () => ({
  createApi: () => {
    const api = new EventEmitter();
    Object.assign(api, { start: () => undefined, stop: async () => undefined });
    state.api = api;
    return api;
  },
  makePowerGate: () => ({ apiStarted: () => undefined, apiExited: () => undefined, quit: () => undefined, poll: () => undefined }),
}));

vi.mock('./port-store', () => ({
  listenOnce: async () => 47988,
  loadOrPickPort: async () => ({ port: 47988, changed: false }),
  pickPort: () => 47988,
}));

vi.mock('./app-paths', () => ({
  appPaths: () => ({ apiEntry: '/fake/api/main.js', webDir: '/fake/web', claudeBin: '/fake/claude' }),
  devClaudeBin: () => '/fake/claude',
}));

import { ITEM } from './tray';

function theApp(): EventEmitter {
  if (!state.api) throw new Error('main.ts never started the API');
  return state.api;
}

/** The tray item main.ts offers for a manual check, from the most recent menu built while none was running. */
function checkItem(): { label?: string; enabled?: boolean; click?: () => void } {
  for (let i = state.templates.length - 1; i >= 0; i--) {
    const found = state.templates[i].find((item) => item.label === ITEM.check);
    if (found) return found;
  }
  throw new Error(`no "${ITEM.check}" item in any captured menu`);
}

describe('main.ts: the manual "Check for updates" wiring', () => {
  beforeAll(async () => {
    vi.useFakeTimers();
    state.userData = mkdtempSync(join(tmpdir(), 'jh-main-'));
    await import('./main'); // module scope: requestSingleInstanceLock, whenReady().then(run)
    await settle();
    theApp().emit('listening', { port: 47988, token: 'tok' }); // the API is up: refresh() builds the tray menu
    await settle();
  });

  afterAll(() => {
    vi.useRealTimers();
    rmSync(state.userData, { recursive: true, force: true });
  });

  beforeEach(async () => {
    state.templates = [];
    state.fetches = [];
    state.release = { tag_name: 'v2026.12.27' }; // up to date
    state.dialogResponse = 1;
    theApp().emit('listening', { port: 47988, token: 'tok' }); // a fresh idle menu to click from
    await settle(); // refresh() settles on microtasks: the menu is built before any test clicks it
  });

  it('restarts the schedule, so the pending first check does not also run', async () => {
    await vi.advanceTimersByTimeAsync(10_000); // before the 60 s first check
    checkItem().click?.();
    await settle(); // the manual check: one GitHub answer, then schedule.restart()
    expect(state.fetches).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(51_000); // past 60 s: an uncancelled first check would answer GitHub again
    expect(state.fetches).toHaveLength(1);
  });

  it('offers "Checking for updates..." disabled while the check runs', async () => {
    checkItem().click?.();
    await settle();
    const checking = state.templates.flatMap((t) => t).find((item) => item.label === ITEM.checking);
    expect(checking?.enabled).toBe(false);
  });

  it('claims the one-time notice when it finds a newer version', async () => {
    state.release = { tag_name: 'v2026.12.28' };
    checkItem().click?.();
    await settle();
    expect(readFileSync(join(state.userData, 'update-notified'), 'utf8').trim()).toBe('2026.12.28');
  });
});