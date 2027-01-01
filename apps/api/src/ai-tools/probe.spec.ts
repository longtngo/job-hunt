import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { probe, safeToolName } from './probe';

const stub = join(__dirname, 'test/stub-server.mjs');
const ENV = Object.fromEntries(['PATH', 'HOME', 'LANG'].flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]!]])));
const run = (mode: string, env: Record<string, string> = {}, opts?: Parameters<typeof probe>[2]) =>
  probe([process.execPath, stub, mode], { ...ENV, ...env }, opts);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'jh-probe-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Waits (at most 6 s) until `pid` is gone: probe() closes its client in the background, so a test that returns first leaves the stub running. */
const gone = async (pid: number) => {
  const end = Date.now() + 6000;
  while (alive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  expect(alive(pid)).toBe(false);
};

describe('probe', () => {
  it('lists the tools of a working server', async () => {
    const r = await run('ok');
    expect(r).toMatchObject({ ok: true, tools: ['search', 'read', 'list'], tail: '' });
  });
  it('a server that exits reports its stderr, fast', async () => {
    const t = Date.now();
    const r = await run('exit1');
    expect(r.ok).toBe(false);
    expect(r.tail).toContain('boom');
    expect(Date.now() - t).toBeLessThan(2000);
  });
  it('a missing command reports ENOENT', async () => {
    const r = await probe(['/nonexistent/cmd-xyz'], ENV);
    expect(r.ok).toBe(false);
    expect(r.tail).toContain('ENOENT');
  });
  it('refuses a tool name with a comma', async () => {
    const r = await run('badname');
    expect(r.ok).toBe(false);
    expect(r.tail.endsWith('\nTool name not allowed: ok,Read')).toBe(true); // after the stub's own stderr warning
  });
  it('timeoutMs is honoured', async () => {
    const t = Date.now();
    const pidfile = join(dir, 'pid');
    const r = await run('silent', { STUB_PIDFILE: pidfile }, { timeoutMs: 800 });
    expect(r.ok).toBe(false);
    expect(Date.now() - t).toBeLessThan(1500);
    await gone(Number(readFileSync(pidfile, 'utf8')));
  });
  it('a silent server fails at 10-10.5 s by default and its process is gone within 5 s after', async () => {
    const pidfile = join(dir, 'pid');
    const t = Date.now();
    const r = await run('silent', { STUB_PIDFILE: pidfile });
    const ms = Date.now() - t;
    expect(r.ok).toBe(false);
    expect(r.tail).toMatch(/timed out/i);
    expect(ms).toBeGreaterThanOrEqual(10_000);
    expect(ms).toBeLessThan(10_500);
    const pid = Number(readFileSync(pidfile, 'utf8'));
    expect(alive(pid)).toBe(true); // close() runs in the background, not before we return
    await gone(pid);
  }, 25_000);
  it('keeps only the last 2048 bytes of stderr', async () => {
    const r = await probe([process.execPath, '-e', 'process.stderr.write("a".repeat(5000)+"END");process.exit(1)'], ENV);
    expect(r.ok).toBe(false);
    expect(r.tail).toContain('END');
    expect(r.tail.split('\n')[0]).toMatch(/^a+END$/);
    expect(r.tail.split('\n')[0].length).toBe(2048);
  });
});

describe('safeToolName', () => {
  it.each(['search', 'a-b_c', 'x'.repeat(64)])('keeps %s', (n) => expect(safeToolName(n)).toBe(n));
  it('rewrites other characters to _', () => expect(safeToolName('a.b/c')).toBe('a_b_c'));
  it.each(['ok,Read', 'a b', 'a*', '', 'x'.repeat(65), '-a,b'])('refuses %j', (n) => expect(safeToolName(n)).toBeNull());
  it.each(['a\nb', 'a\tb'])('refuses any whitespace, %j', (n) => expect(safeToolName(n)).toBeNull());
});

describe('child environment', () => {
  it('only the given variables reach the server', async () => {
    vi.stubEnv('JH_TEST_SECRET', 'x');
    try {
      const r = await run('env');
      const keys: string[] = JSON.parse(r.tail);
      expect(keys).toContain('PATH');
      expect(keys.filter((k) => !['PATH', 'HOME', 'LANG', 'LOGNAME', 'SHELL', 'TERM', 'USER'].includes(k))).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
