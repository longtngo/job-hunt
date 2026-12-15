import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import type { utilityProcess } from 'electron';
import type { RestartPolicy } from './restart-policy';

export type ApiFatalKind = 'db-newer' | 'migration-failed' | 'crash-loop' | 'update-installed';
type Child = ReturnType<typeof utilityProcess.fork>;

const STOP_GRACE_MS = 10_000;

/** Feed a stream's lines to `write`; the unterminated tail is flushed at 'end', not lost. */
function pipeLines(stream: NodeJS.ReadableStream | null | undefined, write: (l: string) => void): void {
  if (!stream) return;
  let tail = '';
  stream.on('data', (chunk: Buffer | string) => {
    const lines = (tail + chunk.toString()).split('\n');
    tail = lines.pop() ?? '';
    for (const l of lines) write(l);
  });
  stream.on('end', () => {
    if (tail) write(tail);
    tail = '';
  });
}

export class ApiProcess extends EventEmitter {
  private child: Child | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private stopping: Promise<void> | null = null;
  private restarts = 0;

  constructor(
    private readonly opts: {
      entry: string;
      env: Record<string, string>;
      fork: typeof utilityProcess.fork;
      bundleVersionChanged: () => boolean;
      policy: RestartPolicy;
      log: (l: string) => void;
      /** Receives the child's stdout/stderr lines (the shell writes them to api.log). */
      childLog: (l: string) => void;
    },
  ) {
    super();
  }

  start(): void {
    if (this.child || this.stopping) return;
    const token = randomBytes(32).toString('hex');
    const env: Record<string, string> = { ...this.opts.env, JOB_HUNT_SHELL_TOKEN: token };
    if (this.restarts > 0) env.JOB_HUNT_RESTART = '1';
    const child = this.opts.fork(this.opts.entry, [], { env, stdio: 'pipe', serviceName: 'job-hunt-api' });
    this.child = child;
    this.opts.log(`api start #${this.restarts + 1}`);
    child.once('spawn', () => this.opts.log(`api spawned pid=${child.pid}`)); // pid is undefined until 'spawn'
    pipeLines(child.stdout, this.opts.childLog);
    pipeLines(child.stderr, this.opts.childLog);
    child.on('message', (m: unknown) => {
      if (this.child !== child) return;
      const msg = m as { type?: unknown; port?: unknown } | null;
      const port = msg?.port;
      if (!this.stopping && msg?.type === 'listening' && typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536) {
        this.emit('listening', { port, token });
      }
    });
    // Electron reports a signal death as its number in `code` (SIGTERM 15, SIGKILL 9) and no separate signal.
    child.on('exit', (code: number | null) => {
      if (this.child !== child) return;
      this.child = null;
      this.opts.log(`api exit code=${code}`);
      this.emit('exit', { code });
      if (!this.stopping) this.afterUnexpectedExit(code);
    });
  }

  private afterUnexpectedExit(code: number | null): void {
    // ponytail: positive match on the two known exit codes; everything else is a crash and restarts.
    if (code === 78) return void this.emit('fatal', { kind: 'db-newer' });
    if (code === 79) return void this.emit('fatal', { kind: 'migration-failed' });
    if (this.opts.bundleVersionChanged()) return void this.emit('fatal', { kind: 'update-installed' });
    const next = this.opts.policy.next(performance.now());
    if (next.action === 'give-up') return void this.emit('fatal', { kind: 'crash-loop' });
    this.opts.log(`api restart in ${next.delayMs} ms`);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      // An update can be installed during the delay (up to 30 s): never start the new bundle's API under this old shell.
      if (this.opts.bundleVersionChanged()) return void this.emit('fatal', { kind: 'update-installed' });
      this.restarts++;
      this.start();
    }, next.delayMs);
  }

  stop(): Promise<void> {
    this.stopping ??= this.doStop();
    return this.stopping;
  }

  private async doStop(): Promise<void> {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    const child = this.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill(); // utilityProcess.kill() force-ends: only after the grace period
        resolve();
      }, STOP_GRACE_MS);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      const term = () => {
        const pid = child.pid;
        try {
          // A graceful SIGTERM lets Nest run its shutdown hooks; pid <= 1 would signal init or every process.
          if (typeof pid === 'number' && Number.isInteger(pid) && pid > 1) process.kill(pid, 'SIGTERM');
          else child.kill();
        } catch {
          child.kill(); // already gone or not signalable
        }
      };
      // Before 'spawn' there is no pid and child.kill() does nothing: wait for it (the grace timer bounds the wait).
      if (child.pid === undefined) child.once('spawn', term);
      else term();
    });
  }
}
