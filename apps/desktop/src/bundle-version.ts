import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** `CFBundleShortVersionString` of a macOS .app bundle (plain fs, never through asar), or null on any problem. */
export function readBundleVersion(appBundlePath: string): string | null {
  try {
    const xml = readFileSync(join(appBundlePath, 'Contents', 'Info.plist'), 'utf8');
    const m = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(xml);
    return m ? m[1].trim() || null : null;
  } catch {
    return null;
  }
}

const EXEC_RE = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/;

/**
 * Returns a check: true when the installed bundle's version differs from `running`, or its plist cannot be read (mid-replace).
 * False when unpackaged (app.getVersion() is then Electron's) or when execPath is not inside a .app.
 * The plist is read once here: if it was already unreadable at startup, a later unreadable read is "no change" (logged),
 * so a permanently unreadable plist cannot block every respawn.
 */
export function makeBundleVersionChanged(
  packaged: boolean,
  execPath: string,
  running: string,
  log: (l: string) => void,
  read: (appBundlePath: string) => string | null = readBundleVersion,
): () => boolean {
  const bundle = EXEC_RE.exec(execPath)?.[1];
  if (!packaged || !bundle) return () => false;
  const unreadableAtStart = read(bundle) === null;
  if (unreadableAtStart) log(`bundle version unreadable at start: ${bundle}`);
  return () => {
    const onDisk = read(bundle);
    return onDisk === null ? !unreadableAtStart : onDisk !== running;
  };
}

/** What the Restart button does: a newer install on disk (or already flagged) needs the whole app restarted, a crash-loop only a new API process. */
export function restartAction(fatal: string | null, changed: () => boolean): 'relaunch' | 'respawn' | 'none' {
  if (fatal === 'update-installed') return 'relaunch';
  if (fatal !== 'crash-loop') return 'none';
  return changed() ? 'relaunch' : 'respawn';
}

/**
 * The Restart handler. A respawn clears the fatal first: the new API's "listening" shows the app only while no fatal is set,
 * so a fatal left behind would keep the window on the Restarting screen.
 */
export function makeRestart(d: {
  fatal: () => string | null;
  clearFatal: () => void;
  changed: () => boolean;
  relaunch: () => void;
  showRestarting: () => void;
  startApi: () => void;
}): () => void {
  return () => {
    const action = restartAction(d.fatal(), d.changed);
    if (action === 'relaunch') d.relaunch();
    else if (action === 'respawn') {
      d.clearFatal();
      d.showRestarting();
      d.startApi(); // a new ApiProcess: a fresh restart policy
    }
  };
}
