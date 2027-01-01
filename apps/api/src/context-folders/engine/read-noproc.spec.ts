import { mkdir, rename, symlink, writeFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { read, readLines } from './read';
import { buildFixture } from './test/fixture';

// The path-comparison fallback used where there is no /proc (macOS): forced here by saying there is none.
vi.mock('./pin', () => ({ hasProc: () => false }));
const bend = vi.hoisted(() => ({ stat: undefined as undefined | ((p: any) => Promise<any>), realpath: undefined as undefined | ((p: any) => Promise<any>) }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  return { ...real, stat: (p: any, ...r: any[]) => (bend.stat ? bend.stat(p) : (real.stat as any)(p, ...r)), realpath: (p: any, ...r: any[]) => (bend.realpath ? bend.realpath(p) : (real.realpath as any)(p, ...r)) };
});

let fx: Awaited<ReturnType<typeof buildFixture>>;
const NF = 'not found';
beforeAll(async () => { fx = await buildFixture(); });
afterAll(() => fx.cleanup());

describe('without /proc', () => {
  it('the opened file must be the one on disk now (dev/ino)', async () => {
    bend.stat = async (p) => { const s = await (await import('node:fs')).promises.stat(p); return Object.assign(Object.create(s), { ino: s.ino + 1 }); };
    try { await expect(read(fx.plain, 'all', 'pub/a.md')).rejects.toThrow(NF); } finally { bend.stat = undefined; }
    expect((await read(fx.plain, 'all', 'pub/a.md')).text).toBe('hello pub/a.md');
  });
  it('the device must match too', async () => {
    bend.stat = async (p) => { const s = await (await import('node:fs')).promises.stat(p); return Object.assign(Object.create(s), { dev: s.dev + 1 }); };
    try { await expect(read(fx.plain, 'all', 'pub/a.md')).rejects.toThrow(NF); } finally { bend.stat = undefined; }
  });
  // readLines directly: read()'s listing gate would refuse first and hide the fallback's own checks
  it('readLines refuses a symlinked folder and a symlinked final file that point inside the root', async () => {
    const R = join(fx.outside, 'inside');
    await mkdir(join(R, 'real'), { recursive: true });
    await writeFile(join(R, 'real/f.md'), 'inside\n');
    await symlink(join(R, 'real'), join(R, 'dirlink'));
    await symlink(join(R, 'real/f.md'), join(R, 'filelink.md'));
    expect(await readLines(R, 'real/f.md')).toEqual(['inside']);
    await expect(readLines(R, 'dirlink/f.md')).rejects.toThrow(NF); // only `rp !== want` catches this one
    await expect(readLines(R, 'filelink.md')).rejects.toThrow(NF); // only O_NOFOLLOW catches this one
  });
  it('O_NOFOLLOW alone refuses a symlinked final file when the path checks are fooled (the link flips back after the open)', async () => {
    const R = join(fx.outside, 'nofollow');
    await mkdir(R, { recursive: true });
    await writeFile(join(R, 'f.md'), 'inside\n');
    await symlink(join(R, 'f.md'), join(R, 'lnk.md'));
    bend.realpath = async (p) => p; // as if the path named the file itself by the time realpath looked
    try { await expect(readLines(R, 'lnk.md')).rejects.toThrow(NF); } finally { bend.realpath = undefined; }
    expect(await readLines(R, 'f.md')).toEqual(['inside']);
  });
  it('readLines refuses through a root swapped for a symlink to another folder', async () => {
    const R = join(fx.outside, 'swr');
    await mkdir(join(R, 's'), { recursive: true });
    await writeFile(join(R, 's/f.md'), 'one\n');
    expect(await readLines(R, 's/f.md')).toEqual(['one']);
    const E = join(fx.outside, 'elsewhere');
    await mkdir(join(E, 's'), { recursive: true });
    await writeFile(join(E, 's/f.md'), 'OUTSIDE\n');
    await rename(R, R + '.old');
    await symlink(E, R);
    await expect(readLines(R, 's/f.md')).rejects.toThrow(NF);
  });
  // A writer shows up 1.5 s late, so an open that waits for one (no O_NONBLOCK) takes >=1.5 s instead of being refused at once.
  it('a FIFO as the final file is refused at once, not after a writer arrives', async () => {
    const R = join(fx.outside, 'fifo-final');
    await mkdir(R, { recursive: true });
    execFileSync('mkfifo', [join(R, 'p.md')]);
    const w = spawn('sh', ['-c', 'sleep 1.5; exec 3>"$1"', 'sh', join(R, 'p.md')], { stdio: 'ignore' });
    try {
      const t0 = Date.now();
      await expect(readLines(R, 'p.md')).rejects.toThrow(NF);
      expect(Date.now() - t0).toBeLessThan(1000);
    } finally { w.kill(); }
  });
  it('closes the fd it opened when a check refuses the file', async () => {
    const R = join(fx.outside, 'fdcount');
    await mkdir(join(R, 'real'), { recursive: true });
    await writeFile(join(R, 'real/f.md'), 'x\n');
    await symlink(join(R, 'real'), join(R, 'dirlink'));
    const before = readdirSync('/proc/self/fd').length;
    for (let i = 0; i < 20; i++) await readLines(R, 'dirlink/f.md').catch(() => undefined); // opens, then the realpath check refuses
    expect(readdirSync('/proc/self/fd').length).toBe(before);
  });
});
