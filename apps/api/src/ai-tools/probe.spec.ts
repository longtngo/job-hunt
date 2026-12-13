import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { probe, reportsEnv, safeToolName } from './probe';

const stub = join(__dirname, 'test/stub-server.mjs');
const roots = realpathSync(mkdtempSync(join(tmpdir(), 'jh-probe-roots-'))); // the stub, like reports-mcp, refuses a --dir that is not a real folder
mkdirSync(join(roots, 'reports'));
mkdirSync(join(roots, 'cents'));
afterAll(() => rmSync(roots, { recursive: true, force: true }));
const run = (mode: string, env: Record<string, string> = {}, opts?: Parameters<typeof probe>[2]) =>
  probe([process.execPath, stub, mode, `--dir=${join(roots, 'reports')}`], { ...reportsEnv(), ...env }, opts);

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
    expect(r.folders).toBeUndefined();
  });
  it('pages the folder listing and keeps folders only', async () => {
    const both = [[{ name: 'atlas', files: 5 }, { name: 'job-hunt', files: 3 }]];
    expect((await run('ok', {}, { roots: ['reports'] })).folders).toEqual(both);
    expect((await run('pages', {}, { roots: ['reports'] })).folders).toEqual(both);
  });
  it('walks each root by path, resending path on every page; an empty or second root gets its own list', async () => {
    const two = (mode: string) => probe([process.execPath, stub, mode, `--dir=${join(roots, 'reports')}`, `--dir=${join(roots, 'cents')}`], reportsEnv(), { roots: ['reports', 'cents'] });
    expect((await two('pages')).folders).toEqual([[{ name: 'atlas', files: 5 }, { name: 'job-hunt', files: 3 }], [{ name: 'atlas', files: 5 }, { name: 'job-hunt', files: 3 }]]);
    const r = await probe([process.execPath, stub, 'ok', `--dir=${join(roots, 'reports')}`], reportsEnv(), { roots: ['nosuch'] });
    expect(r).toMatchObject({ ok: false, tail: expect.stringContaining('list nosuch: not found') }); // a root the server does not know is a failed probe, not someone else's folders
  });
  it('lists the roots concurrently, not one after another', async () => {
    const r = await probe([process.execPath, stub, 'inflight', `--dir=${join(roots, 'reports')}`, `--dir=${join(roots, 'cents')}`], reportsEnv(), { roots: ['reports', 'cents'] });
    expect(r.ok).toBe(true);
    const seen = r.folders?.map((l) => l[0].name);
    expect(seen).toEqual(['inflight-2', 'inflight-2']); // both lists were in flight at once
  });
  it('K-St1: the stub, like reports-mcp, exits 2 on a --dir that is missing or not its own real path', async () => {
    try { symlinkSync(join(roots, 'cents'), join(roots, 'lnk')); } catch { /* exists */ }
    for (const d of [join(roots, 'nope'), join(roots, 'lnk')]) {
      const r = await probe([process.execPath, stub, 'ok', `--dir=${d}`], reportsEnv());
      expect(r.ok).toBe(false);
      expect(r.tail).toContain(`--dir ${d} is not an existing real directory`);
    }
  });
  it('a server that exits reports its stderr, fast', async () => {
    const t = Date.now();
    const r = await run('exit1');
    expect(r.ok).toBe(false);
    expect(r.tail).toContain('boom');
    expect(Date.now() - t).toBeLessThan(2000);
  });
  it('a missing command reports ENOENT', async () => {
    const r = await probe(['/nonexistent/cmd-xyz'], reportsEnv());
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
    const r = await probe([process.execPath, '-e', 'process.stderr.write("a".repeat(5000)+"END");process.exit(1)'], reportsEnv());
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
  it('only the allowed variables reach the server', async () => {
    process.env.JH_TEST_SECRET = 'x';
    const kept = { rg: process.env.RIPGREP_CONFIG_PATH, node: process.env.NODE_OPTIONS };
    process.env.RIPGREP_CONFIG_PATH = '/nonexistent/rg.conf';
    process.env.NODE_OPTIONS = '--no-warnings';
    try {
      expect(Object.keys(reportsEnv())).not.toEqual(expect.arrayContaining(['RIPGREP_CONFIG_PATH']));
      expect(reportsEnv()).not.toHaveProperty('NODE_OPTIONS');
      const r = await run('env');
      expect(r.ok).toBe(true);
      const keys: string[] = JSON.parse(r.tail);
      expect(keys).not.toContain('JH_TEST_SECRET');
      expect(keys).not.toContain('RIPGREP_CONFIG_PATH');
      expect(keys).not.toContain('NODE_OPTIONS');
      expect(keys.filter((k) => !['PATH', 'HOME', 'LANG', 'LOGNAME', 'SHELL', 'TERM', 'USER'].includes(k))).toEqual([]);
    } finally {
      delete process.env.JH_TEST_SECRET;
      for (const [k, v] of [['RIPGREP_CONFIG_PATH', kept.rg], ['NODE_OPTIONS', kept.node]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
});

describe('reportsEnv', () => {
  it('passes PATH, HOME and LANG only', () => {
    const kept = { rg: process.env.RIPGREP_CONFIG_PATH, node: process.env.NODE_OPTIONS };
    process.env.RIPGREP_CONFIG_PATH = '/nonexistent/rg.conf';
    process.env.NODE_OPTIONS = '--no-warnings';
    try {
      expect(Object.keys(reportsEnv()).every((k) => ['PATH', 'HOME', 'LANG'].includes(k))).toBe(true);
    } finally {
      for (const [k, v] of [['RIPGREP_CONFIG_PATH', kept.rg], ['NODE_OPTIONS', kept.node]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
});
