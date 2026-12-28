import { execFileSync, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

// ponytail: POSIX only (ps, process groups); the shell runs on macOS and Linux.
// Upgrade path: a Windows port needs taskkill /T instead of process.kill(-pid).

interface ChildRecord {
  pid: number;
  start: string;
  command: string;
}

// In-memory handles of the children this process spawned, with the home their record lives in.
const live = new Map<ChildProcess, string>();

// Real pids are below 2^22 (Linux) / 99999 (macOS); the bound keeps garbage like 1e20 or 2^31 away from process.kill.
export const validPid = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 1 && (n as number) <= 0x3fffffff;

/** `ps` output depends on TZ and locale, so pin both at record time and at check time. */
function ps(field: 'lstart' | 'command', pid: number): string {
  try {
    // -ww: no width truncation, whatever COLUMNS says.
    const { COLUMNS: _columns, ...env } = process.env;
    return execFileSync('ps', ['-ww', '-o', `${field}=`, '-p', String(pid)], {
      env: { ...env, TZ: 'UTC', LC_ALL: 'C' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return ''; // ps exits 1 when the pid does not exist
  }
}

const file = (home: string) => join(home, 'children.json');

function readRecords(home: string): ChildRecord[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file(home), 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is ChildRecord =>
        !!r && validPid(r.pid) && typeof r.start === 'string' && !!r.start && typeof r.command === 'string' && !!r.command,
    );
  } catch {
    return []; // missing or corrupt: nothing we can safely kill
  }
}

const writeRecords = (home: string, records: ChildRecord[]) => writeFileSync(file(home), JSON.stringify(records));

function removeRecord(home: string, pid: number) {
  try {
    writeRecords(home, readRecords(home).filter((r) => r.pid !== pid));
  } catch {
    // The home folder is gone; there is no record left to remove, and this must not throw out of an event handler or a shutdown.
  }
}

function killGroup(pid: number) {
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    // ESRCH: already gone. Anything else (EPERM) cannot be fixed here, and one child must not stop the others from being killed.
  }
}

/** Spawns `cmd` in its own process group and records it so a later API run can reap it if this one dies. */
export function spawnTracked(home: string, cmd: string, args: string[], opts: SpawnOptions): ChildProcess {
  const child = spawn(cmd, args, { ...opts, detached: true });
  const { pid } = child;
  if (pid === undefined) return child; // spawn failed; 'error' is emitted to the caller
  live.set(child, home);
  child.once('exit', () => {
    live.delete(child);
    removeRecord(home, pid);
  });
  const start = ps('lstart', pid);
  const command = ps('command', pid);
  // Empty means the child is already gone; recording it would only invite a pid-reuse mismatch.
  if (start && command) writeRecords(home, [...readRecords(home).filter((r) => r.pid !== pid), { pid, start, command }]);
  return child;
}

/** Kills the children this process started that are still running. */
export function killTracked(): void {
  for (const [child, home] of live) {
    const { pid } = child;
    if (pid === undefined || child.exitCode !== null || child.signalCode !== null) continue;
    killGroup(pid);
    removeRecord(home, pid);
  }
}

/**
 * Kills tracked children on the shutdown signal itself and drops open connections, so a request still in flight
 * cannot hold the server open past the desktop shell's 10 s grace (after which it force-kills and children outlive the app).
 * 'close' and 'exit' stay as backstops for other shutdown paths.
 */
export function killOnShutdown(server: { once(e: 'close', l: () => void): unknown; closeAllConnections(): void }): void {
  server.once('close', killTracked);
  process.once('exit', killTracked);
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.once(sig, () => {
      killTracked();
      server.closeAllConnections();
    });
  }
}

/** Kills children a previous API run left behind, only when the pid still has the recorded start time and command. */
export function reapStale(home: string): void {
  const records = readRecords(home);
  for (const r of records) {
    // Non-empty: a vanished pid makes ps print nothing, which must never "match".
    const start = ps('lstart', r.pid);
    const command = ps('command', r.pid);
    if (start && command && start === r.start && command === r.command) killGroup(r.pid);
  }
  if (records.length) writeRecords(home, []); // home may not exist yet on a first run
}

/** Empties the shell's temp folder; refuses a folder not named job-hunt, a symlink, or one another user owns. */
export function clearShellTmp(tmpRoot = process.env.TMPDIR): void {
  if (!tmpRoot) return;
  const root = resolve(tmpRoot); // strips a trailing slash, which would make lstat follow a symlink
  if (basename(root) !== 'job-hunt') return;
  let names: string[];
  try {
    const st = lstatSync(root);
    // The leaf must not be a link; parents may be (macOS TMPDIR lives under /var -> /private/var).
    if (!st.isDirectory() || st.uid !== process.getuid!() || realpathSync(root) !== join(realpathSync(dirname(root)), 'job-hunt')) {
      // eslint-disable-next-line no-restricted-properties -- runs before Nest and its logger exist; stderr goes to the shell's log
      console.error(`clearShellTmp: refusing ${root} (not a real directory of this user)`);
      return;
    }
    names = readdirSync(root);
  } catch (e) {
    // eslint-disable-next-line no-restricted-properties -- runs before Nest and its logger exist; stderr goes to the shell's log
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`clearShellTmp: could not read ${root}: ${(e as Error).message}`); // ENOENT: nothing to clear
    return; // a temp folder that cannot be cleared must not stop the API from starting
  }
  for (const name of names) {
    try {
      rmSync(join(root, name), { recursive: true, force: true });
    } catch (e) {
      // eslint-disable-next-line no-restricted-properties -- runs before Nest and its logger exist; stderr goes to the shell's log
      console.error(`clearShellTmp: could not remove ${join(root, name)}: ${(e as Error).message}`);
    }
  }
}
