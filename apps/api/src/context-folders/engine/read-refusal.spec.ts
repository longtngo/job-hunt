import { symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { read } from './read';
import { buildFixture } from './test/fixture';

// A listing that lies: it names every dangerous path as visible. Each guard in read() must still refuse on its own,
// because the real listing only ever hides these by accident of what rg finds.
const listed = vi.hoisted(() => ({ names: [] as string[], opens: 0 }));
vi.mock('./visible', () => ({ visibleFiles: async () => listed.names }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  return { ...real, open: (...a: any[]) => { listed.opens++; return (real.open as any)(...a); } };
});

let fx: Awaited<ReturnType<typeof buildFixture>>;
beforeAll(async () => { fx = await buildFixture(); await symlink('.hidden/h.md', join(fx.plain, 'pub/ln.md')); });
afterAll(() => fx.cleanup());

describe('read() refuses on its own, whatever the listing says', () => {
  it.each(['../x.md', 'pub/../pub/a.md', '/etc/hostname', 'pub/a.md\0', 'x'.repeat(1030) + '.md', '..'])('%j', async (p) => {
    listed.names = [p];
    listed.opens = 0;
    await expect(read(fx.plain, 'all', p)).rejects.toThrow('not found');
    expect(listed.opens).toBe(0); // refused before the disk was touched
  });
  it('the mock does list the file it is asked for (control: the arm can pass)', async () => {
    listed.names = ['pub/a.md'];
    listed.opens = 0;
    expect((await read(fx.plain, 'all', 'pub/a.md')).text).toBe('hello pub/a.md');
    expect(listed.opens).toBe(1);
  });
  it('a symlink listed as visible is refused, even when it points at a file inside the root', async () => {
    listed.names = ['pub/ln.md'];
    await expect(read(fx.plain, 'all', 'pub/ln.md')).rejects.toThrow('not found');
  });
  it('a FIFO listed as visible is refused at once', async () => {
    listed.names = ['pipe.md'];
    const t0 = Date.now();
    await expect(read(fx.plain, 'all', 'pipe.md')).rejects.toThrow('not found');
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it('a symlink to outside the root is refused', async () => {
    listed.names = ['evil.md'];
    await expect(read(fx.plain, 'all', 'evil.md')).rejects.toThrow('not found');
  });
});
