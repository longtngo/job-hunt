import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostileDir } from './test-dir';
import { makeBundleVersionChanged, makeRestart, readBundleVersion, restartAction } from './bundle-version';
import { onApiListening } from './listening';

function bundle(plist: string | null): string {
  const app = join(hostileDir(), 'Job Hunt -1.app');
  mkdirSync(join(app, 'Contents'), { recursive: true });
  if (plist !== null) writeFileSync(join(app, 'Contents', 'Info.plist'), plist);
  return app;
}
const plist = (body: string) =>
  `<?xml version="1.0"?>\n<plist version="1.0"><dict>\n${body}</dict></plist>`;

describe('makeBundleVersionChanged: only the executable inside the bundle counts', () => {
  it.each(['/Applications/job-hunt.app/Contents/MacOS/job-hunt/extra', '/Applications/job-hunt.app/Contents/MacOS/', '/Applications/job-hunt.app/Contents/Resources/x'])(
    'execPath %s is not in a bundle: never read, never changed',
    (execPath) => {
      const read = vi.fn(() => '1.0.0');
      expect(makeBundleVersionChanged(true, execPath, '2.0.0', () => undefined, read)()).toBe(false);
      expect(read).not.toHaveBeenCalled();
    },
  );
});

describe('readBundleVersion', () => {
  it('reads CFBundleShortVersionString, not the neighbouring keys', () => {
    const app = bundle(
      plist(
        '<key>CFBundleVersion</key>\n<string>999</string>\n<key>CFBundleShortVersionString</key>\n\t<string>2026.12.1</string>\n',
      ),
    );
    expect(readBundleVersion(app)).toBe('2026.12.1');
  });
  it('null for a missing path, a missing plist, a missing key and an empty value', () => {
    expect(readBundleVersion(join(hostileDir(), 'nope.app'))).toBeNull();
    expect(readBundleVersion(bundle(null))).toBeNull();
    expect(readBundleVersion(bundle(plist('<key>CFBundleVersion</key><string>1</string>')))).toBeNull();
    expect(readBundleVersion(bundle(plist('<key>CFBundleShortVersionString</key><string> </string>')))).toBeNull();
  });
  it('null for a binary plist', () => {
    expect(readBundleVersion(bundle('bplist00\u0000\u0001'))).toBeNull();
  });
});

describe('makeBundleVersionChanged', () => {
  const exec = '/Applications/My $App |[*] -x.app/Contents/MacOS/job-hunt';
  const seen: string[] = [];
  const logs: string[] = [];
  const reads = (...vs: (string | null)[]) => (p: string) => (seen.push(p), vs.length > 1 ? vs.shift() ?? null : vs[0]);
  const make = (packaged: boolean, path: string, ...vs: (string | null)[]) => makeBundleVersionChanged(packaged, path, '2026.12.1', (l) => logs.push(l), reads(...vs));
  it('true when the plist version differs, reading the bundle dir whatever its characters', () => {
    expect(make(true, exec, '2026.12.1', '2026.12.2')()).toBe(true);
    expect(seen.at(-1)).toBe('/Applications/My $App |[*] -x.app');
  });
  it('false while the version is the same', () => {
    expect(make(true, exec, '2026.12.1', '2026.12.1')()).toBe(false);
  });
  it('an unreadable plist (mid-replace) after a readable start counts as changed', () => {
    expect(make(true, exec, '2026.12.1', null)()).toBe(true);
  });
  it('a plist already unreadable at start never counts as changed, and says so in the log', () => {
    logs.length = 0;
    const changed = make(true, exec, null);
    expect(logs).toHaveLength(1);
    expect(changed()).toBe(false);
  });
  it.each([
    ['unpackaged', false, exec],
    ['exec not in a .app', true, '/usr/bin/job-hunt'],
    ['exec in a .app but not Contents/MacOS', true, '/x/a.app/Contents/Frameworks/h'],
  ])('false: %s, even with a different version', (_n, packaged, path) => {
    expect(make(packaged, path, '2026.12.2')()).toBe(false);
  });
});

describe('restartAction', () => {
  it.each([
    ['update-installed', false, 'relaunch'],
    ['update-installed', true, 'relaunch'],
    ['crash-loop', true, 'relaunch'],
    ['crash-loop', false, 'respawn'],
    ['db-newer', true, 'none'],
    [null, true, 'none'],
  ])('%s, changed=%s -> %s', (fatal, changed, want) => {
    expect(restartAction(fatal, () => changed)).toBe(want);
  });
});

describe('makeRestart: a crash-loop Restart ends on the app, not on the Restarting screen', () => {
  // The same fatal cell main.ts shares between restart() and onApiListening(): the screen the window ends on is what the pair does.
  const world = (initial: string | null, changed = false) => {
    let fatal = initial;
    const calls: string[] = [];
    const restart = makeRestart({
      fatal: () => fatal,
      clearFatal: () => (fatal = null),
      changed: () => changed,
      relaunch: () => calls.push('relaunch'),
      showRestarting: () => calls.push('restarting'),
      startApi: () => calls.push('startApi'),
    });
    const listening = onApiListening({
      fatal: () => fatal as 'crash-loop' | null,
      setToken: () => undefined,
      log: () => undefined,
      loadApp: () => calls.push('loadApp'),
      refresh: () => undefined,
    });
    return { restart, listening, calls, fatal: () => fatal };
  };

  it('respawn: clears the fatal, shows Restarting, starts the API; the new API listening loads the app', () => {
    const w = world('crash-loop');
    w.restart();
    expect(w.fatal()).toBeNull();
    expect(w.calls).toEqual(['restarting', 'startApi']);
    w.listening({ port: 4800, token: 't' });
    expect(w.calls).toEqual(['restarting', 'startApi', 'loadApp']);
  });
  it('relaunch (a newer install): the fatal stays, nothing is started', () => {
    const w = world('crash-loop', true);
    w.restart();
    expect(w.calls).toEqual(['relaunch']);
    expect(w.fatal()).toBe('crash-loop');
  });
  it('no restartable fatal: nothing happens', () => {
    const w = world('db-newer');
    w.restart();
    expect(w.calls).toEqual([]);
    expect(w.fatal()).toBe('db-newer');
  });
});
