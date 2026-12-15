import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearShellTmp, killOnShutdown, killTracked, reapStale, spawnTracked } from './children';

// Pass-through by default; the isolation tests below override it.
const realExec = vi.hoisted(() => ({ fn: undefined as unknown }));
vi.mock('node:child_process', async (orig) => {
  const actual = await orig<typeof import('node:child_process')>();
  realExec.fn = actual.execFileSync;
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) };
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (cond: () => boolean, ms = 1000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return cond();
};
const survives = async (pid: number) => !(await until(() => !alive(pid), 300));
const ps = (field: string, pid: number) =>
  execFileSync('ps', ['-o', `${field}=`, '-p', String(pid)], { env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' }, encoding: 'utf8' }).trim();

let home: string;
const started: ChildProcess[] = [];
const records = () => JSON.parse(readFileSync(join(home, 'children.json'), 'utf8')) as { pid: number; start: string; command: string }[];
// Unrelated processes the tests start themselves, cleaned up after.
const plain = (...args: string[]) => {
  const c = spawn('sleep', args, { detached: true, stdio: 'ignore' });
  started.push(c);
  return c;
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'jh-children-'));
});
afterEach(() => {
  for (const c of started.splice(0)) {
    // Only live handles: an exited child's pid may already belong to someone else.
    if (c.exitCode !== null || c.signalCode !== null) continue;
    try {
      process.kill(-c.pid!, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
  killTracked();
  rmSync(home, { recursive: true, force: true });
});

describe('spawnTracked / killTracked', () => {
  it('records the child, then kills it and removes the record', async () => {
    const c = spawnTracked(home, 'sleep', ['30'], { stdio: 'ignore' });
    expect(records()).toEqual([expect.objectContaining({ pid: c.pid, command: 'sleep 30' })]);
    killTracked();
    expect(records()).toEqual([]); // at once: the process may exit before its exit event runs
    expect(await until(() => !alive(c.pid!))).toBe(true);
  });

  it('removes the record when the child exits on its own', async () => {
    const c = spawnTracked(home, 'sleep', ['0.1'], { stdio: 'ignore' });
    await new Promise((r) => c.once('exit', r));
    expect(records()).toEqual([]);
  });

  it('kills the whole process group, not only the child', async () => {
    const c = spawnTracked(home, 'sh', ['-c', 'sleep 30 & echo $! ; wait'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const grandchild = Number(await new Promise<string>((r) => c.stdout!.once('data', (d) => r(String(d)))));
    killTracked();
    expect(await until(() => !alive(grandchild))).toBe(true);
  });

  it('still kills the second child when signalling the first throws ESRCH or EPERM', async () => {
    const a = spawnTracked(home, 'sleep', ['30'], { stdio: 'ignore' });
    const b = spawnTracked(home, 'sleep', ['30'], { stdio: 'ignore' });
    const real = process.kill.bind(process);
    const fail = (code: string) =>
      vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig?: string | number) => {
        if (pid === -a.pid!) throw Object.assign(new Error(code), { code });
        return real(pid, sig);
      }) as typeof process.kill);
    for (const code of ['ESRCH', 'EPERM']) {
      const stub = fail(code);
      killTracked();
      stub.mockRestore();
    }
    expect(await until(() => !alive(b.pid!))).toBe(true);
  });

  it('does not signal a child that has already exited', async () => {
    const a = spawnTracked(home, 'sleep', ['0.05'], { stdio: 'ignore' });
    await new Promise((r) => a.once('exit', r));
    const kill = vi.spyOn(process, 'kill');
    try {
      killTracked();
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  it('skips a child whose handle says it exited, even if its exit event has not run', () => {
    const c = spawnTracked(home, 'sleep', ['30'], { stdio: 'ignore' });
    Object.defineProperty(c, 'exitCode', { value: 0, configurable: true });
    const kill = vi.spyOn(process, 'kill');
    try {
      killTracked();
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
    Object.defineProperty(c, 'exitCode', { value: null, configurable: true, writable: true }); // still really running: afterEach's killTracked reaps it
  });

  it('records hostile arguments and reaps them again (record parsed back matches ps)', async () => {
    const hostile = ['-a b', 'x\ny', '$HOME', 'a|b', '[z]', '*'];
    const c = spawnTracked(home, 'sh', ['-c', 'sleep 30', 'sh', ...hostile], { stdio: 'ignore' });
    started.push(c);
    const [r] = records();
    expect(r.command).toContain('$HOME');
    expect(r.command).toContain('a|b');
    // reapStale acts on the file alone, as after a crash; the child here is still ours but is killed via the record
    reapStale(home);
    expect(await until(() => !alive(c.pid!))).toBe(true);
  });

  it('keeps each home\'s record in its own file, even for a hostile home path', () => {
    const odd = join(home, '-a b\n$|[*');
    mkdirSync(odd);
    const c = spawnTracked(odd, 'sleep', ['30'], { stdio: 'ignore' });
    expect(JSON.parse(readFileSync(join(odd, 'children.json'), 'utf8'))).toHaveLength(1);
    expect(existsSync(join(home, 'children.json'))).toBe(false);
    killTracked();
    expect(c.pid).toBeDefined();
  });

  it('a spawn failure records nothing and does not throw', async () => {
    const c = spawnTracked(home, '/nonexistent/binary', [], { stdio: 'ignore' });
    await new Promise((r) => c.once('error', r));
    expect(existsSync(join(home, 'children.json'))).toBe(false);
  });
});

describe('reapStale', () => {
  const recordFor = (pid: number, over: Partial<{ start: string; command: string }> = {}) => ({
    pid,
    start: ps('lstart', pid),
    command: ps('command', pid),
    ...over,
  });

  it('kills a live process whose start and command both match', async () => {
    const c = plain('31');
    writeFileSync(join(home, 'children.json'), JSON.stringify([recordFor(c.pid!)]));
    reapStale(home);
    expect(await until(() => !alive(c.pid!))).toBe(true);
    expect(records()).toEqual([]);
  });

  it('a null or non-object entry in the file does not hide the valid records after it', async () => {
    const c = plain('36');
    writeFileSync(join(home, 'children.json'), JSON.stringify([null, 7, 'x', recordFor(c.pid!)]));
    reapStale(home);
    expect(await until(() => !alive(c.pid!))).toBe(true);
  });

  it('spares a live process whose recorded start differs (pid reuse)', async () => {
    const c = plain('32');
    writeFileSync(join(home, 'children.json'), JSON.stringify([recordFor(c.pid!, { start: 'Thu Jan  1 00:00:00 1970' })]));
    reapStale(home);
    expect(await survives(c.pid!)).toBe(true);
    expect(records()).toEqual([]);
  });

  it('spares a live process whose recorded command differs', async () => {
    const c = plain('33');
    writeFileSync(join(home, 'children.json'), JSON.stringify([recordFor(c.pid!, { command: 'sleep 99' })]));
    reapStale(home);
    expect(await survives(c.pid!)).toBe(true);
  });

  it('handles several records: a dead one does not stop the live match, a mismatch does not spare it', async () => {
    const dead = plain('0');
    await new Promise((r) => dead.once('exit', r));
    const keep = plain('34');
    const kill = plain('35');
    writeFileSync(
      join(home, 'children.json'),
      JSON.stringify([
        { pid: dead.pid, start: 'x', command: 'sleep 0' },
        recordFor(keep.pid!, { start: 'nope' }),
        recordFor(kill.pid!),
      ]),
    );
    reapStale(home);
    expect(await until(() => !alive(kill.pid!))).toBe(true);
    expect(await survives(keep.pid!)).toBe(true);
  });

  it('ignores a missing, corrupt or malformed file, and never signals pid 1 or 0', () => {
    reapStale(home); // missing; home exists but no file
    expect(existsSync(join(home, 'children.json'))).toBe(false);
    reapStale(join(home, 'no-such-dir')); // must not throw
    // process.kill is stubbed: a guard that failed would otherwise signal pid 0 (our group) or -1 (everyone).
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      for (const bad of [
        '{not json',
        '{"pid":1}',
        JSON.stringify([
          { pid: 1, start: ps('lstart', 1), command: ps('command', 1) },
          { pid: 0, start: '', command: '' },
          { pid: -5, start: 'a', command: 'b' },
          ...[1e20, 4294967297, 2147483648, 0x40000000].map((pid) => ({ pid, start: 'a', command: 'b' })),
        ]),
      ]) {
        writeFileSync(join(home, 'children.json'), bad);
        expect(() => reapStale(home)).not.toThrow();
      }
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  it('never signals a vanished pid recorded with empty start and command', async () => {
    const gone = plain('0');
    await new Promise((r) => gone.once('exit', r));
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      writeFileSync(join(home, 'children.json'), JSON.stringify([{ pid: gone.pid, start: '', command: '' }]));
      reapStale(home);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  it('matches the command whatever COLUMNS is', async () => {
    const long = Array.from({ length: 30 }, (_, i) => String(30 + i));
    const saved = process.env.COLUMNS;
    process.env.COLUMNS = '20';
    try {
      const c = spawnTracked(home, 'sleep', long, { stdio: 'ignore' });
      expect(records()[0].command).toBe(`sleep ${long.join(' ')}`);
      delete process.env.COLUMNS;
      reapStale(home); // a record taken under COLUMNS=20 must still match at check time
      expect(await until(() => !alive(c.pid!))).toBe(true);
    } finally {
      if (saved === undefined) delete process.env.COLUMNS;
      else process.env.COLUMNS = saved;
    }
  });
});

describe('clearShellTmp', () => {
  it('removes nothing outside a folder named job-hunt', () => {
    const dir = join(home, 'x-not-job-hunt');
    mkdirSync(dir);
    writeFileSync(join(dir, 'f'), '');
    clearShellTmp(dir);
    expect(existsSync(join(dir, 'f'))).toBe(true);
    clearShellTmp(''); // empty: refuses, never falls back to the real TMPDIR
  });

  it('with TMPDIR unset it does nothing and does not throw; a job-hunt folder that does not exist yet is quiet', () => {
    const saved = process.env.TMPDIR;
    delete process.env.TMPDIR;
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(() => clearShellTmp()).not.toThrow();
      clearShellTmp(join(home, 'job-hunt')); // never created
      expect(err).not.toHaveBeenCalled();
    } finally {
      err.mockRestore();
      if (saved !== undefined) process.env.TMPDIR = saved;
    }
  });

  it('a job-hunt folder that cannot be read is logged, not thrown (the API must still start)', () => {
    const dir = join(home, 'job-hunt');
    mkdirSync(dir);
    chmodSync(dir, 0o000);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(() => clearShellTmp(dir)).not.toThrow();
      expect(err).toHaveBeenCalledWith(expect.stringContaining('could not read'));
    } finally {
      chmodSync(dir, 0o700);
      err.mockRestore();
    }
  });

  it('removes the files and folders inside <tmp>/job-hunt but keeps the folder', () => {
    const dir = join(home, 'job-hunt');
    mkdirSync(join(dir, '-a b\n$|[*'), { recursive: true });
    writeFileSync(join(dir, '-a b\n$|[*', 'f'), '');
    writeFileSync(join(dir, 'g'), '');
    clearShellTmp(dir);
    expect(existsSync(dir)).toBe(true);
    expect(existsSync(join(dir, 'g'))).toBe(false);
    expect(existsSync(join(dir, '-a b\n$|[*'))).toBe(false);
  });

  it('refuses a job-hunt symlink and deletes nothing behind it', () => {
    const target = join(home, 'fake-home');
    mkdirSync(target);
    writeFileSync(join(target, 'precious'), '');
    mkdirSync(join(home, 'x'));
    const link = join(home, 'x', 'job-hunt');
    symlinkSync(target, link);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      clearShellTmp(link);
      expect(err).toHaveBeenCalled();
    } finally {
      err.mockRestore();
    }
    expect(existsSync(join(target, 'precious'))).toBe(true);
  });

  it('refuses a job-hunt folder owned by someone else', () => {
    const dir = join(home, 'job-hunt');
    mkdirSync(dir);
    writeFileSync(join(dir, 'f'), '');
    const uid = vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      clearShellTmp(dir);
    } finally {
      uid.mockRestore();
      err.mockRestore();
    }
    expect(existsSync(join(dir, 'f'))).toBe(true);
  });
});

// With ps stubbed to report the same start and command for every pid, only the
// guards in front of process.kill (itself stubbed) decide what gets signalled.
describe('reapStale guards in isolation (ps and process.kill stubbed)', () => {
  const signalled = (records: unknown[]) => {
    writeFileSync(join(home, 'children.json'), JSON.stringify(records));
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const exec = vi.mocked(execFileSync).mockReturnValueOnce('same').mockReturnValue('same');
    try {
      reapStale(home);
      return kill.mock.calls.map((c) => c[0]);
    } finally {
      kill.mockRestore();
      exec.mockReset();
      exec.mockImplementation(realExec.fn as typeof execFileSync);
    }
  };
  const rec = (pid: number) => ({ pid, start: 'same', command: 'same' });

  it('control: a sane pid that matches is signalled (as its group)', () => {
    expect(signalled([rec(4242)])).toEqual([-4242]);
  });
  it.each([1, 0, -1, -5, 1e20, 4294967297, 2147483648, 0x40000000, 1.5])('never signals pid %s', (pid) => {
    expect(signalled([rec(pid)])).toEqual([]);
  });
  it('never signals a record with empty start or command', () => {
    expect(signalled([{ pid: 4242, start: '', command: 'same' }, { pid: 4243, start: 'same', command: '' }])).toEqual([]);
  });
  it('never signals when ps prints nothing, even for a record that is empty too', () => {
    writeFileSync(join(home, 'children.json'), JSON.stringify([rec(4242)]));
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const exec = vi.mocked(execFileSync).mockReturnValue('');
    try {
      reapStale(home);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
      exec.mockReset();
      exec.mockImplementation(realExec.fn as typeof execFileSync);
    }
  });

  it('refuses a job-hunt symlink written with a trailing slash too', () => {
    const target = join(home, 'fake-home2');
    mkdirSync(target);
    writeFileSync(join(target, 'precious'), '');
    mkdirSync(join(home, 'y'));
    const link = join(home, 'y', 'job-hunt');
    symlinkSync(target, link);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      clearShellTmp(`${link}/`);
      clearShellTmp(`${link}//`);
      expect(err).toHaveBeenCalledTimes(2);
    } finally {
      err.mockRestore();
    }
    expect(existsSync(join(target, 'precious'))).toBe(true);
  });

  it('clears a real job-hunt folder given with a trailing slash, even under a symlinked parent', () => {
    const real = join(home, 'real-parent');
    mkdirSync(join(real, 'job-hunt'), { recursive: true });
    writeFileSync(join(real, 'job-hunt', 'f'), '');
    symlinkSync(real, join(home, 'parent-link')); // like macOS /var -> /private/var
    clearShellTmp(`${join(home, 'parent-link', 'job-hunt')}/`);
    expect(existsSync(join(real, 'job-hunt', 'f'))).toBe(false);
    expect(existsSync(join(real, 'job-hunt'))).toBe(true);
  });

  it('logs an entry it cannot remove and still removes the others', () => {
    const dir = join(home, 'job-hunt');
    mkdirSync(join(dir, 'a-locked'), { recursive: true });
    writeFileSync(join(dir, 'a-locked', 'x'), '');
    chmodSync(join(dir, 'a-locked'), 0o555); // removing x inside fails with EACCES
    writeFileSync(join(dir, 'b'), '');
    writeFileSync(join(dir, 'c'), '');
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      clearShellTmp(dir);
      expect(err).toHaveBeenCalledWith(expect.stringContaining('a-locked'));
    } finally {
      err.mockRestore();
      chmodSync(join(dir, 'a-locked'), 0o755);
    }
    expect(existsSync(join(dir, 'b'))).toBe(false);
    expect(existsSync(join(dir, 'c'))).toBe(false);
  });
});

describe('killOnShutdown registers every path that must take the tracked children down', () => {
  const handlers = new Map<string, () => void>();
  const server = { once: vi.fn((e: string, l: () => void) => void handlers.set(e, l)), closeAllConnections: vi.fn() };
  beforeEach(() => {
    handlers.clear();
    server.once.mockClear();
    server.closeAllConnections.mockClear();
    // Capture the process-level handlers instead of installing them: no real signal or exit is involved.
    vi.spyOn(process, 'once').mockImplementation(((ev: string, fn: () => void) => (handlers.set(ev, fn), process)) as never);
    killOnShutdown(server);
  });
  afterEach(() => vi.mocked(process.once).mockRestore());

  it.each(['SIGTERM', 'SIGINT'])('%s kills the children first: a closeAllConnections that throws cannot keep them alive', async (sig) => {
    server.closeAllConnections.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    const c = spawnTracked(home, 'sleep', ['38'], { stdio: 'ignore' });
    expect(() => handlers.get(sig)!()).toThrow('boom');
    expect(await until(() => !alive(c.pid!))).toBe(true);
  });

  it.each(['close', 'exit', 'SIGTERM', 'SIGINT'])('%s kills the tracked children', async (path) => {
    expect([...handlers.keys()].sort()).toEqual(['SIGINT', 'SIGTERM', 'close', 'exit']);
    const c = spawnTracked(home, 'sleep', ['37'], { stdio: 'ignore' });
    expect(alive(c.pid!)).toBe(true);
    handlers.get(path)!();
    expect(await until(() => !alive(c.pid!))).toBe(true);
    expect(server.closeAllConnections).toHaveBeenCalledTimes(path.startsWith('SIG') ? 1 : 0);
  });
});
