import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type LoginItem = { get(): boolean; set(on: boolean): void };

// Electron's login-item API is darwin/win32 only; Linux autostart is an XDG .desktop file.
// Exec value: double-quote the path, escape " ` $ \ for the quoting rule, double every \ (and write
// control newlines as \n) for the string rule that runs first, and write a literal % as %%.
const execArg = (p: string) =>
  `"${p
    .replace(/["`$\\]/g, '\\$&')
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '%%')
    .replace(/\n/g, '\\n')}"`;

export function makeLoginItem(o: {
  platform: NodeJS.Platform;
  appData: string;
  execPath: string;
  electron: LoginItem;
}): LoginItem {
  if (o.platform !== 'linux') return o.electron;
  const file = join(o.appData, 'autostart', 'job-hunt.desktop');
  return {
    get() {
      try {
        const lines = readFileSync(file, 'utf8')
          .split('\n')
          .map((l) => l.trim());
        return (
          !lines.includes('Hidden=true') &&
          !lines.includes('X-GNOME-Autostart-enabled=false')
        );
      } catch {
        return false; // absent or unreadable: not registered
      }
    },
    set(on) {
      if (!on) return rmSync(file, { force: true });
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(
        file,
        `[Desktop Entry]\nType=Application\nName=job-hunt\nExec=${execArg(o.execPath)}\nX-GNOME-Autostart-enabled=true\n`,
      );
    },
  };
}

/** Runs set(on); a failure is logged, never thrown. True only when it succeeded. */
export function guardedSet(
  item: LoginItem,
  on: boolean,
  log: (l: string) => void,
): boolean {
  try {
    item.set(on);
    return true;
  } catch (e) {
    log(`login item failed: ${e instanceof Error ? e.message : e}`);
    return false;
  }
}
