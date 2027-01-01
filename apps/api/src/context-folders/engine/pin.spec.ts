import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pinRoots, unpinRoots } from './pin';
import { vi } from 'vitest';

// Lets one test make realpathSync say what a double-swap race would make it say: the root's own path.
const fooled = vi.hoisted(() => ({ on: false, target: '' }));
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>();
  const realpathSync = Object.assign((p: any, ...r: any[]) => (fooled.on && String(p).startsWith('/proc/') ? fooled.target : (real.realpathSync as any)(p, ...r)), { native: real.realpathSync.native });
  return { ...real, realpathSync };
});
import { listIn, readIn, searchIn } from './roots';
import type { Root } from './args';

// Each case: roots `a` and `b` (pinned at "startup"), plus `elsewhere` with a visible file nobody may see.
let base: string;
afterEach(() => rm(base, { recursive: true, force: true }));
async function setup(): Promise<{ roots: Root[]; a: string; b: string; elsewhere: string }> {
  base = await realpath(await mkdtemp(join(tmpdir(), 'rmcp-pin-')));
  const [a, b, elsewhere] = ['a', 'b', 'elsewhere'].map((n) => join(base, n)) as [string, string, string];
  for (const d of [a, b, elsewhere]) await mkdir(join(d, 'pub'), { recursive: true });
  await writeFile(join(a, 'pub/own.md'), 'needle own\n');
  await writeFile(join(b, 'pub/bee.md'), 'needle bee\n');
  await writeFile(join(elsewhere, 'pub/leak.md'), 'needle leak\n');
  return { roots: pinRoots([{ name: 'a', dir: a }, { name: 'b', dir: b }]), a, b, elsewhere };
}
const swap = async (dir: string, to: string) => { await rename(dir, dir + '.old'); await symlink(to, dir); };
const text = (x: unknown) => JSON.stringify(x);

describe('a pinned root', () => {
  it('names the fd through /proc/self, which stays right in a PID namespace that keeps the host /proc', async () => {
    const f = await setup();
    expect(f.roots.map((r) => r.dir)).toEqual([expect.stringMatching(/^\/proc\/self\/fd\/\d+$/), expect.stringMatching(/^\/proc\/self\/fd\/\d+$/)]);
  });

  it.each([['swapped for a symlink', true], ['renamed away', false]])('list and search never leave the original when it is %s', async (_n, link) => {
    const f = await setup();
    if (link) await swap(f.a, f.elsewhere); else await rename(f.a, f.a + '.old');
    const top = await listIn(f.roots, 'all');
    expect(top.entries).toEqual([{ kind: 'folder', name: 'b', files: 1 }, { kind: 'folder', name: 'a', files: 1 }]); // the original, still counted
    expect(text(await listIn(f.roots, 'all', 'a/pub'))).toContain('own.md');
    expect(text(await listIn(f.roots, 'all', 'a/pub'))).not.toContain('leak');
    const hits = await searchIn(f.roots, 'all', 'needle');
    expect(hits.matches.map((m) => m.path).sort()).toEqual(['a/pub/own.md', 'b/pub/bee.md']);
    expect(text(hits)).not.toContain('leak');
    expect((await readIn(f.roots, 'all', 'a/pub/own.md')).text).toBe('needle own');
    await expect(readIn(f.roots, 'all', 'a/pub/leak.md')).rejects.toThrow('not found');
  });

  it('a swap of one root leaves the other root listing and searching as before', async () => {
    const f = await setup();
    await swap(f.a, f.elsewhere);
    expect((await searchIn(f.roots, 'all', 'bee')).matches.map((m) => m.path)).toEqual(['b/pub/bee.md']);
    expect((await readIn(f.roots, 'all', 'b/pub/bee.md')).text).toBe('needle bee');
  });

  it('refuses a root opened outside even when realpath of the fd is fooled back to the root path (double-swap race)', async () => {
    const f = await setup();
    await symlink(f.elsewhere, join(base, 'ln'));
    fooled.target = join(base, 'ln'); // realpath(/proc/pid/fd/N) "walks back" to the path asked for; only the kernel's name for the fd tells the truth
    fooled.on = true;
    try { expect(() => pinRoots([{ name: 'ln', dir: join(base, 'ln') }])).toThrow('changed while starting'); } finally { fooled.on = false; }
  });

  it('refuses a root that is not a plain directory at pin time', async () => {
    const f = await setup();
    await symlink(f.elsewhere, join(base, 'ln'));
    await writeFile(join(base, 'file'), 'x');
    const fds = () => readdirSync('/proc/self/fd').length;
    const before = fds();
    expect(() => pinRoots([{ name: 'ln', dir: join(base, 'ln') }])).toThrow('changed while starting'); // a symlink: the open follows it, the readlink check throws
    expect(fds()).toBe(before); // and the fd it opened is closed again
    expect(() => pinRoots([{ name: 'file', dir: join(base, 'file') }])).toThrow(); // a file, not a directory
    expect(() => pinRoots([{ name: 'gone', dir: join(base, 'gone') }])).toThrow();
  });
});

describe('closing', () => {
  it('unpinRoots closes every fd, and a pin that fails on its second root closes the first one', async () => {
    const f = await setup();
    unpinRoots(f.roots);
    const fds = () => readdirSync('/proc/self/fd').length;
    const before = fds();
    const two = pinRoots([{ name: 'a', dir: f.a }, { name: 'b', dir: f.b }]);
    expect(fds()).toBe(before + 2);
    unpinRoots(two);
    expect(fds()).toBe(before);
    expect(() => pinRoots([{ name: 'a', dir: f.a }, { name: 'gone', dir: join(base, 'gone') }])).toThrow();
    expect(fds()).toBe(before);
  });
});

describe('pinRoots failure handling', () => {
  it('without /proc the root stays unpinned and one stderr line names it', async () => {
    const f = await setup();
    const before = readdirSync('/proc/self/fd').length;
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const out = pinRoots([{ name: 'a', dir: f.a }], { hasProc: false });
      expect(out).toEqual([{ name: 'a', dir: f.a }]);
      expect(readdirSync('/proc/self/fd').length).toBe(before);
      expect(err.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('a'))).toHaveLength(1);
      expect(String(err.mock.calls[0]![0])).toContain('root a');
    } finally { err.mockRestore(); }
  });
});
