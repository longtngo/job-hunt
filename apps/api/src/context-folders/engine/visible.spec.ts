import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runRg } from './rg';
import { isVisiblePath, visibleFiles } from './visible';
import { buildFixture } from './test/fixture';
import { alive, slowRg } from './test/slow-rg';

let fx: Awaited<ReturnType<typeof buildFixture>>;
beforeAll(async () => { fx = await buildFixture(); });
afterAll(() => fx.cleanup());

const EXPECTED = ['inc/i.md', 'n.md:1:z.md', 'p:12:q.md', 'priv/p.md', 'pub/a.md', 'pub/c.txt'];
const NEVER = ['secret.md', 'snapshots/dump.txt', '.hidden/h.md', 'node_modules/x.md', 'big.md', 'pub/b.MD', 'pub/d.json', 'pipe.md', 'link-out', 'link-hid', 'link-hid/h.md', 'evil.md', 'dir.md', 'dir.md/h.md', 'x\nvis.md', 'priv\ninc/x.md'];

describe.each(['git', 'plain'] as const)('visibleFiles on the %s fixture', (kind) => {
  it("include 'all' is exactly the visible list", async () => {
    const got = await visibleFiles(fx[kind], 'all');
    expect([...got].sort()).toEqual(EXPECTED);
    for (const n of NEVER) expect(got).not.toContain(n);
    expect(got.some((p) => p.includes('�') || /n[\x80-\x8b]/.test(p))).toBe(false);
  });
  it('is unchanged by a ripgrep config that turns ignores off and hidden on', async () => {
    const cfg = join(fx.outside, 'rgrc');
    await writeFile(cfg, '--no-ignore\n--hidden\n');
    const prev = process.env.RIPGREP_CONFIG_PATH;
    process.env.RIPGREP_CONFIG_PATH = cfg;
    try {
      expect([...(await visibleFiles(fx[kind], 'all'))].sort()).toEqual(EXPECTED);
    } finally {
      if (prev === undefined) delete process.env.RIPGREP_CONFIG_PATH; else process.env.RIPGREP_CONFIG_PATH = prev;
    }
  });
  it('include keeps only the named first folders', async () => {
    expect(await visibleFiles(fx[kind], ['pub'])).toEqual(expect.arrayContaining(['pub/a.md', 'pub/c.txt']));
    expect((await visibleFiles(fx[kind], ['pub'])).length).toBe(2);
    expect([...(await visibleFiles(fx[kind], ['pub', 'inc']))].sort()).toEqual(['inc/i.md', 'pub/a.md', 'pub/c.txt']);
    expect(await visibleFiles(fx[kind], [])).toEqual([]);
  });
});

describe('isVisiblePath', () => {
  const ok = (p: string, inc: string[] | 'all' = 'all') => isVisiblePath(p, inc);
  it('accepts the three extensions, lower case only', () => {
    expect(ok('a.md') && ok('a.markdown') && ok('d/a.txt')).toBe(true);
    for (const p of ['a.MD', 'a.Txt', 'a.mdx', 'a', 'a.md.bak', '.md']) expect(ok(p), p).toBe(false);
  });
  it('rejects hidden and node_modules segments anywhere', () => {
    for (const p of ['.a.md', 'd/.h/a.md', 'd/node_modules/a.md', 'node_modules/a.md']) expect(ok(p), p).toBe(false);
    expect(ok('d/node_modules_x/a.md')).toBe(true);
  });
  it('rejects control, bidi and replacement characters', () => {
    for (const c of ['\n', '\t', '\x00', '\x1b', '\x7f', '\x85', '\x9f', '‮', '⁦', '‏', '�', '\u061c', '\u2028', '\u2029', '\u200b', '\ufeff']) expect(ok(`a${c}b.md`), JSON.stringify(c)).toBe(false);
    expect(ok('é ü 日本.md')).toBe(true);
    expect(ok('e\u0301 \u0915\u093f.md')).toBe(true); // combining marks
  });
  it('include matches the whole first segment', () => {
    expect(ok('pub/a.md', ['pub'])).toBe(true);
    expect(ok('pub2/a.md', ['pub'])).toBe(false);
    expect(ok('x/pub/a.md', ['pub'])).toBe(false);
    expect(ok('pub/a.md', [])).toBe(false);
  });
});

describe('hostile but valid names', () => {
  it('are listed intact, rg gets no shell and only the path "."', async () => {
    const d = await mkdtemp(join(tmpdir(), 'rmcp-host-'));
    try {
      const names = [' sp ace.md', '-lead.md', 'a$b|c[d]*e.md', '$(touch pwned).md', '-dir/-x.md'];
      for (const n of names) { await mkdir(join(d, n, '..'), { recursive: true }); await writeFile(join(d, n), 'x\n'); }
      expect([...(await visibleFiles(d, 'all'))].sort()).toEqual([...names].sort());
    } finally { await rm(d, { recursive: true, force: true }); }
  });
});

describe('visibleFiles failure', () => {
  it('an empty tree is []; an unreadable folder is skipped (rg says so on stderr) and the rest is listed', async () => {
    const d = await mkdtemp(join(tmpdir(), 'rmcp-fail-'));
    try {
      expect(await visibleFiles(d, 'all')).toEqual([]);
      await mkdir(join(d, 'ok')); await writeFile(join(d, 'ok/a.md'), 'x');
      await mkdir(join(d, 'locked')); await writeFile(join(d, 'locked/b.md'), 'x');
      await chmod(join(d, 'locked'), 0o000);
      expect(await visibleFiles(d, 'all')).toEqual(['ok/a.md']);
    } finally { await chmod(join(d, 'locked'), 0o700).catch(() => undefined); await rm(d, { recursive: true, force: true }); }
  });
});

describe('runRg', () => {
  it('returns stdout and the exit code', async () => {
    const r = await runRg(fx.plain, ['--files', '--null'], {});
    expect(r.timedOut).toBe(false);
    expect(r.code).toBe(0);
    expect(r.stdout!.toString()).toContain('pub/a.md');
  });
  it('runs from the root, not the process cwd', async () => {
    const r = await runRg(fx.outside, ['--files'], {});
    expect(r.stdout!.toString()).toContain('./o.md');
  });
  it('onLine returning false stops delivery and kills rg', async () => {
    const seen: string[] = [];
    const r = await runRg(fx.plain, ['--files'], { onLine: (l) => { seen.push(l.toString()); return false; } });
    expect(seen.length).toBe(1);
    expect(r.timedOut).toBe(false);
    expect(r.stdout).toBeUndefined();
  });
  it('onLine sees every line when it never stops', async () => {
    let n = 0;
    await runRg(fx.plain, ['--files'], { onLine: () => { n++; } });
    expect(n).toBeGreaterThan(6);
  });
  it('a timeout kills rg and says so', async () => {
    const slow = await slowRg(); // a stand-in rg that sleeps 60 s: only the timer can end it
    let pids: number[] = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // the kill timer fires when the test says, after the stand-in is running
    try {
      const p = runRg(fx.plain, ['--files'], { timeoutMs: 200 });
      await slow.ready();
      vi.advanceTimersByTime(200);
      const r = await p;
      expect(r.timedOut).toBe(true);
      expect(r.code).toBeNull();
    } finally { vi.useRealTimers(); pids = await slow.done(); }
    expect(pids.length).toBe(1);
    expect(pids.some(alive)).toBe(false);
  });
  it('the base flags are in force: ignore files in the parent are not read', async () => {
    const r = await runRg(fx.plain, ['--files', '--null'], {});
    expect(r.stdout!.toString()).toContain('inc/i.md');
  });
});

describe('runRg stderr', () => {
  it('is captured', async () => {
    const d = await mkdtemp(join(tmpdir(), 'rmcp-err-'));
    try {
      await mkdir(join(d, 'locked')); await chmod(join(d, 'locked'), 0o000);
      const r = await runRg(d, ['--files'], {});
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/Permission denied \(os error 13\)/);
    } finally { await chmod(join(d, 'locked'), 0o700); await rm(d, { recursive: true, force: true }); }
  });
});
