import { describe, expect, it, vi } from 'vitest';
import { visibleFiles } from './visible';

const stub = vi.hoisted(() => ({ r: {} as any }));
vi.mock('./rg', () => ({ runRg: async () => stub.r }));
const run = (code: number | null, stderr: string, timedOut = false) => {
  stub.r = { stdout: Buffer.from('a.md\0d/b.md\0'), code, stderr, timedOut };
  return visibleFiles('/unused', 'all');
};
const gone = 'rg: r/d8: No such file or directory (os error 2)\n';
const denied = 'rg: r3/no: Permission denied (os error 13)\n';

describe('visibleFiles on rg exit 2', () => {
  it('accepts a vanished or unreadable directory and keeps the rest of the list', async () => {
    expect(await run(2, gone)).toEqual(['a.md', 'd/b.md']);
    expect(await run(2, gone + denied)).toEqual(['a.md', 'd/b.md']);
    expect(await run(2, 'rg: names with: colons: Permission denied (os error 13)\n')).toEqual(['a.md', 'd/b.md']);
  });
  it('still accepts 0 and 1', async () => {
    expect(await run(0, '')).toEqual(['a.md', 'd/b.md']);
    expect(await run(1, '')).toEqual(['a.md', 'd/b.md']);
  });
  it('fails on any other stderr line, even beside a good one', async () => {
    await expect(run(2, 'rg: regex parse error\n')).rejects.toThrow('rg failed');
    await expect(run(2, gone + 'rg: some other problem\n')).rejects.toThrow('rg failed');
    await expect(run(2, 'rg: x: Permission denied (os error 13) extra\n')).rejects.toThrow('rg failed');
    await expect(run(2, 'warning: rg: x: Permission denied (os error 13)\n')).rejects.toThrow('rg failed');
    await expect(run(2, 'rg: x: Permission denied (os error 5)\n')).rejects.toThrow('rg failed');
  });
  it('fails on code 2 with empty stderr, on a timeout, and on a killed rg', async () => {
    await expect(run(2, '')).rejects.toThrow('rg failed');
    await expect(run(2, '\n')).rejects.toThrow('rg failed');
    await expect(run(2, gone, true)).rejects.toThrow('rg failed');
    await expect(run(null, '')).rejects.toThrow('rg failed');
    await expect(run(null, gone)).rejects.toThrow('rg failed');
    await expect(run(3, '')).rejects.toThrow('rg failed');
  });
});
