import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, vi } from 'vitest';
import { ApiProcess } from './api-process';
import { RestartPolicy } from './restart-policy';

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = vi.fn();
  constructor(public pid: number | undefined) {
    super();
  }
}

function setup(over: { changed?: () => boolean; pid?: number | undefined } = {}) {
  const children: FakeChild[] = [];
  const envs: Record<string, string>[] = [];
  const fork = vi.fn((_e: string, _a: string[], o: { env: Record<string, string> }) => {
    envs.push(o.env);
    const c = new FakeChild('pid' in over ? over.pid : 4000 + children.length);
    children.push(c);
    return c;
  });
  const logs: string[] = [];
  const childLogs: string[] = [];
  const api = new ApiProcess({
    entry: 'api.js',
    env: { A: '1' },
    fork: fork as never,
    bundleVersionChanged: over.changed ?? (() => false),
    policy: new RestartPolicy(),
    log: (l) => logs.push(l),
    childLog: (l) => childLogs.push(l),
  });
  const events: Record<string, unknown[]> = { listening: [], fatal: [], exit: [] };
  for (const k of Object.keys(events)) api.on(k, (v) => events[k].push(v));
  return { api, children, envs, fork, logs, childLogs, events };
}

let kill: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  kill = vi.spyOn(process, 'kill').mockImplementation(() => true); // never a real signal
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ApiProcess', () => {
  it('exit 78 and 79 are fatal, with no second fork', () => {
    for (const [code, kind] of [[78, 'db-newer'], [79, 'migration-failed']] as const) {
      const s = setup();
      s.api.start();
      s.children[0].emit('exit', code);
      vi.advanceTimersByTime(60_000);
      expect(s.events.fatal).toEqual([{ kind }]);
      expect(s.fork).toHaveBeenCalledTimes(1);
    }
  });

  it('restarts after 1s, 5s, 30s then gives up with crash-loop; restarts carry JOB_HUNT_RESTART', () => {
    const s = setup();
    s.api.start();
    expect(s.envs[0].JOB_HUNT_RESTART).toBeUndefined();
    s.children[0].emit('exit', 1);
    vi.advanceTimersByTime(999);
    expect(s.fork).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(s.fork).toHaveBeenCalledTimes(2);
    s.children[1].emit('exit', 1);
    vi.advanceTimersByTime(5000);
    expect(s.fork).toHaveBeenCalledTimes(3);
    s.children[2].emit('exit', 1);
    vi.advanceTimersByTime(30_000);
    expect(s.fork).toHaveBeenCalledTimes(4);
    s.children[3].emit('exit', 1);
    vi.advanceTimersByTime(60_000);
    expect(s.fork).toHaveBeenCalledTimes(4);
    expect(s.events.fatal).toEqual([{ kind: 'crash-loop' }]);
    expect(s.envs.slice(1).every((e) => e.JOB_HUNT_RESTART === '1')).toBe(true);
    expect(s.envs.every((e) => e.A === '1')).toBe(true);
  });

  it('emits listening only on a valid message, with that fork\'s token; a new token per fork', () => {
    const s = setup();
    s.api.start();
    expect(s.events.listening).toEqual([]);
    for (const bad of [{ type: 'listening' }, { type: 'listening', port: '80' }, { type: 'listening', port: 0 }, { type: 'listening', port: 70000 }, { type: 'x', port: 80 }, null, 'listening'])
      s.children[0].emit('message', bad);
    expect(s.events.listening).toEqual([]);
    s.children[0].emit('message', { type: 'listening', port: 4801 });
    const t0 = s.envs[0].JOB_HUNT_SHELL_TOKEN;
    expect(t0).toMatch(/^[0-9a-f]{64}$/);
    expect(s.events.listening).toEqual([{ port: 4801, token: t0 }]);
    s.children[0].emit('exit', 1);
    vi.advanceTimersByTime(1000);
    expect(s.envs[1].JOB_HUNT_SHELL_TOKEN).toMatch(/^[0-9a-f]{64}$/);
    expect(s.envs[1].JOB_HUNT_SHELL_TOKEN).not.toBe(t0);
    s.children[0].emit('message', { type: 'listening', port: 4802 }); // stale child is ignored
    expect(s.events.listening).toHaveLength(1);
  });

  it('bundleVersionChanged at exit is fatal update-installed with no respawn', () => {
    const s = setup({ changed: () => true });
    s.api.start();
    s.children[0].emit('exit', 1);
    vi.advanceTimersByTime(60_000);
    expect(s.events.fatal).toEqual([{ kind: 'update-installed' }]);
    expect(s.fork).toHaveBeenCalledTimes(1);
  });

  it('an update installed during the restart delay is fatal update-installed when the timer fires: no fork', () => {
    let changed = false;
    const s = setup({ changed: () => changed });
    s.api.start();
    s.children[0].emit('exit', 1); // not changed yet: a restart is scheduled in 1 s
    vi.advanceTimersByTime(500);
    changed = true;
    vi.advanceTimersByTime(60_000);
    expect(s.events.fatal).toEqual([{ kind: 'update-installed' }]);
    expect(s.fork).toHaveBeenCalledTimes(1);
  });

  it('stop() sends SIGTERM and resolves on exit without force-killing or respawning', async () => {
    const s = setup();
    s.api.start();
    let done = false;
    const p = s.api.stop().then(() => (done = true));
    expect(kill).toHaveBeenCalledWith(4000, 'SIGTERM');
    await Promise.resolve();
    expect(done).toBe(false);
    s.children[0].emit('exit', 0);
    await p;
    vi.advanceTimersByTime(60_000);
    expect(s.children[0].kill).not.toHaveBeenCalled();
    expect(s.fork).toHaveBeenCalledTimes(1);
    expect(s.events.fatal).toEqual([]);
  });

  it('stop() force-kills after 10 s of no exit', async () => {
    const s = setup();
    s.api.start();
    const p = s.api.stop();
    vi.advanceTimersByTime(9999);
    expect(s.children[0].kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await p;
    expect(s.children[0].kill).toHaveBeenCalledTimes(1);
  });

  it('stop() cancels a pending restart; concurrent stops share one SIGTERM', async () => {
    const s = setup();
    s.api.start();
    s.children[0].emit('exit', 1); // restart pending
    await Promise.all([s.api.stop(), s.api.stop()]);
    expect(vi.getTimerCount()).toBe(0); // the restart timer is cleared, not just ignored
    vi.advanceTimersByTime(60_000);
    expect(s.fork).toHaveBeenCalledTimes(1);
    s.api.start(); // a stopped instance stays stopped
    expect(s.fork).toHaveBeenCalledTimes(1);

    const t = setup();
    t.api.start();
    const a = t.api.stop();
    const b = t.api.stop();
    expect(kill).toHaveBeenCalledTimes(1);
    t.children[0].emit('exit', 0);
    await Promise.all([a, b]);
  });

  it('never signals a pid <= 1: falls back to child.kill()', async () => {
    for (const pid of [0, 1, -5, 1.5]) {
      const s = setup({ pid });
      s.api.start();
      void s.api.stop();
      expect(kill).not.toHaveBeenCalled();
      expect(s.children[0].kill).toHaveBeenCalledTimes(1);
    }
  });

  it('stop() before spawn waits for the pid, then SIGTERMs; child.kill() only after 10 s', async () => {
    const s = setup({ pid: undefined });
    s.api.start();
    const p = s.api.stop();
    expect(kill).not.toHaveBeenCalled();
    expect(s.children[0].kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    s.children[0].pid = 4242;
    s.children[0].emit('spawn');
    expect(kill).toHaveBeenCalledWith(4242, 'SIGTERM');
    expect(s.children[0].kill).not.toHaveBeenCalled();
    s.children[0].emit('exit', 15);
    await p;
    expect(s.children[0].kill).not.toHaveBeenCalled();
    expect(s.logs.some((l) => l.includes('pid=4242'))).toBe(true);
  });

  it('stop() of a child that never spawns force-kills after 10 s', async () => {
    const s = setup({ pid: undefined });
    s.api.start();
    const p = s.api.stop();
    vi.advanceTimersByTime(10_000);
    await p;
    expect(s.children[0].kill).toHaveBeenCalledTimes(1);
    expect(kill).not.toHaveBeenCalled();
  });

  it('no listening event once stop() has begun', async () => {
    const s = setup();
    s.api.start();
    const p = s.api.stop();
    s.children[0].emit('message', { type: 'listening', port: 4801 });
    expect(s.events.listening).toEqual([]);
    s.children[0].emit('exit', 15);
    await p;
  });

  it('falls back to child.kill() when SIGTERM throws', async () => {
    kill.mockImplementation(() => {
      throw new Error('ESRCH');
    });
    const s = setup();
    s.api.start();
    void s.api.stop();
    expect(s.children[0].kill).toHaveBeenCalledTimes(1);
  });

  it('stop() with no child resolves; an exit during stop is reported but not acted on', async () => {
    const s = setup();
    await s.api.stop();
    const t = setup();
    t.api.start();
    const p = t.api.stop();
    t.children[0].emit('exit', 1);
    await p;
    expect(vi.getTimerCount()).toBe(0); // no restart scheduled by the exit during stop
    expect(t.events.exit).toEqual([{ code: 1 }]);
    expect(t.events.fatal).toEqual([]);
  });

  it('logs start and exit; child output lines reach childLog, including the unterminated last line at end', async () => {
    const s = setup();
    s.api.start();
    s.children[0].stdout.write('out1\nout2');
    s.children[0].stderr.write('err1\nmigration failed: boom');
    s.children[0].stderr.end();
    s.children[0].stdout.end();
    s.children[0].emit('exit', 79);
    await vi.advanceTimersByTimeAsync(10);
    expect(s.childLogs.sort()).toEqual(['err1', 'migration failed: boom', 'out1', 'out2']);
    expect(s.logs.some((l) => l.includes('start'))).toBe(true);
    expect(s.logs.some((l) => l.includes('code=79'))).toBe(true);
  });

  it('a late exit from a replaced child is ignored', () => {
    const s = setup();
    s.api.start();
    s.children[0].emit('exit', 1);
    vi.advanceTimersByTime(1000);
    s.children[0].emit('exit', 1); // stale duplicate
    expect(s.events.exit).toHaveLength(1);
    vi.advanceTimersByTime(60_000);
    expect(s.fork).toHaveBeenCalledTimes(2); // child 1 still owned, no extra restart
  });

  it('a second child after a crash is independent: restart then a stop of the new child', async () => {
    const s = setup();
    s.api.start();
    s.children[0].emit('exit', 1);
    vi.advanceTimersByTime(1000);
    const p = s.api.stop();
    expect(kill).toHaveBeenCalledWith(4001, 'SIGTERM');
    s.children[1].emit('exit', 0);
    await p;
  });
});

describe('ApiProcess listening, update and double start', () => {
  it('a port that is not a whole number is refused', () => {
    const s = setup();
    s.api.start();
    for (const port of [1.5, 80.25, Number.NaN]) s.children[0].emit('message', { type: 'listening', port });
    expect(s.events.listening).toEqual([]);
  });

  it('an update installed before the exit is seen: fatal at once, no restart is scheduled or logged', () => {
    const s = setup({ changed: () => true });
    s.api.start();
    s.children[0].emit('exit', 1);
    expect(s.events.fatal).toEqual([{ kind: 'update-installed' }]); // before any timer ran
    expect(s.logs.some((l) => l.includes('api restart in'))).toBe(false);
  });

  it('start() while a child is running forks nothing more', () => {
    const s = setup();
    s.api.start();
    s.api.start();
    expect(s.fork).toHaveBeenCalledTimes(1);
  });
});
