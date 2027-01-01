import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pinRoots } from './pin';
import { readLines } from './read';

let base: string;
afterEach(() => rm(base, { recursive: true, force: true }));
async function setup(): Promise<{ R: string; root: string; outside: string }> {
  base = await realpath(await mkdtemp(join(tmpdir(), 'rmcp-walk-')));
  const R = join(base, 'r');
  const outside = join(base, 'outside');
  await mkdir(join(R, 'sub'), { recursive: true });
  await mkdir(outside);
  await writeFile(join(R, 'sub/a.md'), 'pinned\n');
  await writeFile(join(outside, 'o.md'), 'OUTSIDE\n');
  return { R, root: pinRoots([{ name: 'r', dir: R }])[0]!.dir, outside };
}

describe('readLines on a pinned root', () => {
  it.each([true, false])('reads before and after the root is renamed (cache warmed first: %s)', async (warm) => {
    const { R, root } = await setup();
    if (warm) expect(await readLines(root, 'sub/a.md')).toEqual(['pinned']);
    await rename(R, R + '2');
    expect(await readLines(root, 'sub/a.md')).toEqual(['pinned']);
  });

  it.each([true, false])('refuses the stale-cache leak shape (warm: %s)', async (warm) => {
    const { R, root } = await setup();
    if (warm) await readLines(root, 'sub/a.md');
    await rename(R, R + '2');
    await mkdir(join(R, 'sub'), { recursive: true });
    await writeFile(join(R, 'sub/a.md'), 'OUTSIDE PIN\n');
    await rename(join(R + '2', 'sub'), join(R + '2', 'sub.real'));
    await symlink(join(R, 'sub'), join(R + '2', 'sub'));
    await expect(readLines(root, 'sub/a.md')).rejects.toThrow('not found');
  });

  it('refuses a symlinked folder and a symlinked file even when they point inside the root', async () => {
    const { R, root } = await setup();
    await symlink('sub', join(R, 'lnk'));
    await symlink('sub/a.md', join(R, 'f.md'));
    await expect(readLines(root, 'lnk/a.md')).rejects.toThrow('not found');
    await expect(readLines(root, 'f.md')).rejects.toThrow('not found');
    expect(await readLines(root, 'sub/a.md')).toEqual(['pinned']); // control: the real path reads
  });

  it('refuses a FIFO at once', async () => {
    const { R, root } = await setup();
    execFileSync('mkfifo', [join(R, 'pipe.md')]);
    const t0 = Date.now();
    await expect(readLines(root, 'pipe.md')).rejects.toThrow('not found');
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('refuses a FIFO as a middle segment at once, not after a writer arrives', async () => {
    const { R, root } = await setup();
    execFileSync('mkfifo', [join(R, 'pipe')]);
    // a writer 1.5 s late: an open of the middle segment without O_DIRECTORY blocks the whole process until it arrives
    const w = spawn('sh', ['-c', 'sleep 1.5; exec 3>"$1"', 'sh', join(R, 'pipe')], { stdio: 'ignore' });
    try {
      const t0 = Date.now();
      await expect(readLines(root, 'pipe/x.md')).rejects.toThrow('not found');
      expect(Date.now() - t0).toBeLessThan(1000);
    } finally { w.kill(); }
  });

  it('opens each folder below the one above it, not below the root', async () => {
    const { R, root } = await setup();
    await mkdir(join(R, 'a/b/c'), { recursive: true });
    await writeFile(join(R, 'a/b/c/leaf.md'), 'deep\n');
    for (const d of ['b', 'c']) await mkdir(join(R, d), { recursive: true }); // decoys: a walk that restarts at the root finds these
    await writeFile(join(R, 'c/leaf.md'), 'DECOY\n');
    expect(await readLines(root, 'a/b/c/leaf.md')).toEqual(['deep']);
  });

  it('reads hostile names in every segment', async () => {
    const { R, root } = await setup();
    const names = ['a b', 'n\nl', '$x', 'p|q', '[b]', '*', '-lead'];
    for (const n of names) {
      await mkdir(join(R, n));
      await writeFile(join(R, n, `${n}.md`), `body ${JSON.stringify(n)}\n`);
    }
    for (const n of names) expect(await readLines(root, `${n}/${n}.md`)).toEqual([`body ${JSON.stringify(n)}`]);
  });

  it('refuses a missing folder or file, and a nonexistent root, as not found', async () => {
    const { root } = await setup();
    await expect(readLines(root, 'nope/a.md')).rejects.toThrow('not found');
    await expect(readLines(root, 'sub/zz.md')).rejects.toThrow('not found');
    await expect(readLines(join(base, 'gone'), 'a.md')).rejects.toThrow('not found');
  });

  it('closes every fd it opened, on success and on every refusal', async () => {
    const { R, root } = await setup();
    await symlink('sub', join(R, 'lnk'));
    const before = readdirSync('/proc/self/fd').length;
    for (let i = 0; i < 20; i++) for (const p of ['sub/a.md', 'lnk/a.md', 'sub/zz.md', 'nope/a.md']) await readLines(root, p).catch(() => undefined);
    expect(readdirSync('/proc/self/fd').length).toBe(before);
  });
});
