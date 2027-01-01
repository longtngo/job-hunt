// The worker's storage lock (I20). Real Chrome resolves setAccessLevel before a test can watch, so this one loads the
// worker over a fake `chrome` whose lock is held by the test.
import { afterAll, describe, expect, it, vi } from 'vitest';

type Listener = (message: unknown, sender: { id: string }, sendResponse: (reply: unknown) => void) => unknown;

describe('service worker storage lock', () => {
  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('a message touches storage and is answered only after the lock is set', async () => {
    const events: string[] = [];
    let lock: () => void = () => undefined;
    let listener: Listener | undefined;
    const none = { addListener: () => undefined };
    vi.stubGlobal('chrome', {
      runtime: { id: 'jh', onMessage: { addListener: (l: Listener) => (listener = l) }, onInstalled: none, onStartup: none, onConnect: none },
      contextMenus: { onClicked: none },
      windows: { onFocusChanged: none },
      commands: { onCommand: none },
      action: { onClicked: none },
      tabs: { onRemoved: none, onActivated: none, onUpdated: none },
      storage: {
        session: { get: async () => ({}), set: async () => undefined },
        onChanged: none,
        local: {
          get: async () => ({}),
          setAccessLevel: () => new Promise<void>((resolve) => (lock = resolve)),
          set: async () => {
            events.push('write');
          },
        },
      },
    });
    await import('./background');
    const replied = new Promise<void>((resolve) => {
      listener?.({ type: 'pos', x: 1, y: 2 }, { id: 'jh' }, () => {
        events.push('reply');
        resolve();
      });
    });
    await new Promise((resolve) => setImmediate(resolve)); // drains every microtask the message queued
    events.push('locked');
    lock();
    await replied;
    expect(events, 'the worker did not wait for the storage lock').toEqual(['locked', 'write', 'reply']);
  });
});
