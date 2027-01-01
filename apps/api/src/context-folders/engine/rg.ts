import { rgPath } from '@vscode/ripgrep';
import { spawn, type ChildProcess } from 'node:child_process';

// The ripgrep that comes with the app, never one on the PATH. An object so a test can put a stand-in in its place.
export const rg = { path: rgPath };

// No config, no .ignore/.rgignore, no git requirement, 1 MB cap: the same flags on every call.
export const MAX_FILE = 1_048_576; // 1 MB, in bytes
const BASE_FLAGS = ['--no-config', '--no-require-git', '--no-ignore-dot', '--max-filesize', String(MAX_FILE)];

// Every running rg, so the app can stop them on its way out.
const live = new Set<ChildProcess>();
export const killRg = (): void => { for (const c of live) c.kill('SIGKILL'); };

// At most MAX_RG rg children at once, process-wide (about 60 MB each); more calls wait their turn, none is refused.
// A slot passes straight from a finishing run to the first waiter. A run with `front: true` (the `--files` runs of list and read, short) waits in a front queue,
// so it never sits behind queued searches (which can run for seconds); each queue keeps its own order. The timeout starts at spawn, so a queued run does not count its wait.
export const MAX_RG = 4;
let running = 0;
const waiters: (() => void)[] = [];
const frontWaiters: (() => void)[] = [];
const acquire = (front: boolean): Promise<void> => (running < MAX_RG ? (running++, Promise.resolve()) : new Promise((go) => (front ? frontWaiters : waiters).push(go)));
const release = (): void => { const next = frontWaiters.shift() ?? waiters.shift(); if (next) next(); else running--; };

type Opts = { onLine?: (line: Buffer) => boolean | void | Promise<boolean | void>; timeoutMs?: number; deadline?: number; front?: boolean };

// Runs rg with BASE_FLAGS + args, then `.` (the only path), cwd = root, no shell, stdin ignored.
// With onLine, stdout is streamed as \n-separated lines, one at a time (returning
// false kills rg; returning a promise holds the stream, and so rg, until it settles) and `stdout` is not returned; without it, all of stdout is buffered.
// ponytail: stdout is unbounded when onLine is absent; only used for `--files`, which is bounded by the
// tree size. Upgrade path: pass onLine and count bytes.
export async function runRg(root: string, args: string[], opts: Opts): Promise<{ stdout?: Buffer; stderr: string; timedOut: boolean; code: number | null; spawned: boolean; startLeft: number }> {
  await acquire(opts.front === true);
  try {
    // `deadline` (epoch ms) is shared by a call's runs, queue wait included: a run that gets its slot after it spawns nothing and reports a timeout with `spawned: false`; otherwise it gets only the time left.
    if (opts.deadline === undefined) return { ...(await spawnRg(root, args, opts)), spawned: true, startLeft: Infinity };
    const left = opts.deadline - Date.now();
    if (left <= 0) return { stdout: opts.onLine ? undefined : Buffer.alloc(0), stderr: '', timedOut: true, code: null, spawned: false, startLeft: 0 };
    return { ...(await spawnRg(root, args, { ...opts, timeoutMs: Math.min(opts.timeoutMs ?? 20_000, left) })), spawned: true, startLeft: left };
  } finally { release(); }
}

function spawnRg(root: string, args: string[], opts: Opts): Promise<{ stdout?: Buffer; stderr: string; timedOut: boolean; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(rg.path, [...BASE_FLAGS, ...args, '.'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    live.add(child);
    let timedOut = false;
    let stopped = false;
    const chunks: Buffer[] = [];
    let rest: Buffer = Buffer.alloc(0);
    let settled = false;
    // Settles once. After the deadline nothing waits for `read` (a pending onLine may never settle), and the run resolves once rg is gone.
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      live.delete(child);
      clearTimeout(timer);
      resolve({ stdout: opts.onLine ? undefined : Buffer.concat(chunks), stderr, timedOut, code });
    };
    const timer = setTimeout(() => { timedOut = true; stopped = true; child.kill('SIGKILL'); if (child.exitCode !== null || child.signalCode !== null) finish(child.exitCode); }, opts.timeoutMs ?? 20_000);
    const emit = async (line: Buffer) => {
      if (stopped) return;
      if ((await opts.onLine!(line)) === false) { stopped = true; child.kill('SIGKILL'); }
    };
    let stderr = '';
    // ponytail: only the first 64 KB of stderr is kept; more than that is already a failure for every caller
    child.stderr.on('data', (d: Buffer) => { if (stderr.length < 65536) stderr += d.toString(); });
    // One chunk at a time, so a slow onLine slows rg down instead of piling lines up. `read` settles once every line has been handled.
    const read = (async () => {
      try {
        for await (const d of child.stdout) {
          if (!opts.onLine) { chunks.push(d); continue; }
          rest = Buffer.concat([rest, d]);
          // rg ends every line with \n, so there is no unterminated tail to flush
          for (let i = rest.indexOf(10); i >= 0; i = rest.indexOf(10)) {
            const line = rest.subarray(0, i);
            rest = rest.subarray(i + 1);
            await emit(line);
          }
        }
      } catch { /* see below */ } // a killed rg ends the stream early
    })();
    child.on('error', (e) => { live.delete(child); clearTimeout(timer); reject(e); });
    // after the deadline, rg being gone is enough: unread output can keep stdout (and so 'close') open for good
    child.on('exit', (code) => { if (timedOut) finish(code); });
    child.on('close', async (code) => { if (!timedOut) await read; finish(code); });
  });
}
