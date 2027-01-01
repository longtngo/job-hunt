import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { encodeCursor } from './cursor';
import { list } from './list';
import { buildFixture, mkTree } from './test/fixture';

const gone = vi.hoisted(() => ({ name: '' }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  return { ...real, lstat: (p: any, ...r: any[]) => (gone.name && String(p).endsWith(gone.name) ? Promise.reject(Object.assign(new Error('gone'), { code: 'ENOENT' })) : (real.lstat as any)(p, ...r)) };
});

let fx: Awaited<ReturnType<typeof buildFixture>>;
beforeAll(async () => { fx = await buildFixture(); });
afterAll(() => fx.cleanup());

type Entry = Awaited<ReturnType<typeof list>>['entries'][number];
async function pages(root: string, path = '', include: string[] | 'all' = 'all') {
  const out: Entry[][] = [];
  let c: string | undefined;
  for (let i = 0; i < 20; i++) {
    const r = await list(root, include, path, c);
    out.push(r.entries);
    if (!r.next) return out;
    c = r.next;
  }
  throw new Error('no end');
}

describe('list', () => {
  it('the hostile fixture: folders then files, FIFO and symlinks absent, fast', async () => {
    const t0 = Date.now();
    const r = await list(fx.plain, 'all');
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.next).toBeNull();
    expect(r.entries.map((e) => `${e.kind}:${e.name}`)).toEqual(['folder:pub', 'folder:priv', 'folder:inc', 'file:p:12:q.md', 'file:n.md:1:z.md']);
    expect(r.entries.find((e) => e.name === 'pub')).toEqual({ kind: 'folder', name: 'pub', files: 2 });
    expect(r.entries.find((e) => e.name === 'p:12:q.md')).toEqual({ kind: 'file', name: 'p:12:q.md', size: 'hello p:12:q.md\n'.length });
  });
  it('lists a subfolder, and include limits what is seen', async () => {
    expect((await list(fx.plain, 'all', 'pub')).entries).toEqual([{ kind: 'file', name: 'c.txt', size: 16 }, { kind: 'file', name: 'a.md', size: 15 }]);
    expect((await list(fx.plain, ['inc'], '')).entries.map((e) => e.name)).toEqual(['inc']);
    await expect(list(fx.plain, ['inc'], 'pub')).rejects.toThrow('not found');
  });
  it.each(['nope', 'pub/a.md', '../x', '/etc', 'pub/', 'pub/..', 'x\0', 'x'.repeat(1025), '.hidden', 'link-hid', 'node_modules'])('refuses %j', async (p) => {
    await expect(list(fx.plain, 'all', p)).rejects.toThrow('not found');
  });
  it('names are redacted, not the cursor or the count', async () => {
    const t = await mkTree({ 'DCR-4064.md': 'x\n', 'DCR-4065/a.md': 'x\n', 'DCR-4065/b.md': 'x\n' });
    try {
      expect((await list(t.root, 'all')).entries).toEqual([{ kind: 'folder', name: '[hidden]', files: 2 }, { kind: 'file', name: '[hidden].md', size: 2 }]);
    } finally { await t.cleanup(); }
  });
  it('a ticket id followed by a dash in a name is hidden, for a folder and a file', async () => {
    const t = await mkTree({ 'DCR-4064-notes.md': 'x\n', 'DCR-4065-dir/a.md': 'x\n' });
    try { expect((await list(t.root, 'all')).entries.map((e) => e.name)).toEqual(['[hidden]-dir', '[hidden]-notes.md']); } finally { await t.cleanup(); }
  });
  it('250 entries page 100/100/50, complete, numeric descending, folders before files', async () => {
    const files: Record<string, string> = {};
    for (let i = 1; i <= 150; i++) files[`d${i}/x.md`] = 'x\n';
    files['d10/sub/z.md'] = 'z\n';
    for (let i = 1; i <= 100; i++) files[`f${i}.md`] = 'x\n';
    const t = await mkTree(files);
    try {
      const ps = await pages(t.root);
      expect(ps.map((p) => p.length)).toEqual([100, 100, 50]);
      const all = ps.flat();
      expect(all.length).toBe(250);
      expect(new Set(all.map((e) => e.name)).size).toBe(250);
      const names = all.map((e) => e.name);
      expect(names.slice(0, 3)).toEqual(['d150', 'd149', 'd148']);
      expect(names.indexOf('d100')).toBeLessThan(names.indexOf('d99'));
      expect(names.indexOf('d99')).toBeLessThan(names.indexOf('d9'));
      expect(names.indexOf('d1')).toBe(149);
      expect(names[150]).toBe('f100.md'); // files start after the 150 folders
      expect(all.slice(0, 150).every((e) => e.kind === 'folder')).toBe(true);
      expect(all.slice(150).every((e) => e.kind === 'file')).toBe(true);
      expect(all.find((e) => e.name === 'd10')).toEqual({ kind: 'folder', name: 'd10', files: 2 }); // x.md and sub/z.md
      expect(all.find((e) => e.name === 'd9')).toEqual({ kind: 'folder', name: 'd9', files: 1 });
    } finally { await t.cleanup(); }
  });
  it('exactly 100 entries has no next', async () => {
    const t = await mkTree(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`f${i}.md`, 'x\n'])));
    try { expect((await list(t.root, 'all')).next).toBeNull(); } finally { await t.cleanup(); }
  });
  const cur = (o: unknown) => encodeCursor(o as object);
  it.each([['zzz'], ['%%%'], [''], [cur('x')], [cur({ k: 'dir', n: 'a' })], [cur({ k: 'file' })], [cur({ k: 'file', n: 5 })], [cur(null)]])('a cursor that is not ours (%j) is an error', async (c) => {
    await expect(list(fx.plain, 'all', '', c)).rejects.toThrow('bad cursor');
  });
  it('a cursor whose entry was deleted resumes after its place, no repeat, no skip', async () => {
    const t = await mkTree(Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`f${String(i).padStart(3, '0')}.md`, 'x\n'])));
    try {
      const p1 = await list(t.root, 'all');
      expect(p1.entries.length).toBe(100);
      const last = p1.entries[99]!.name; // f050.md
      await rm(join(t.root, last));
      const p2 = await list(t.root, 'all', '', p1.next!);
      expect(p2.next).toBeNull();
      expect(p2.entries.map((e) => e.name)).toEqual(Array.from({ length: 50 }, (_, i) => `f${String(49 - i).padStart(3, '0')}.md`));
    } finally { await t.cleanup(); }
  });
  it('a cursor for a name that never existed still resumes in order', async () => {
    const t = await mkTree({ 'a.md': 'x\n', 'c.md': 'x\n', 'd/x.md': 'x\n' });
    try {
      expect((await list(t.root, 'all', '', cur({ k: 'file', n: 'b.md' }))).entries.map((e) => e.name)).toEqual(['a.md']);
      expect(await list(t.root, 'all', '', cur({ k: 'file', n: '0.md' }))).toEqual({ entries: [], next: null }); // past the last entry: nothing, not a restart
      expect((await list(t.root, 'all', '', cur({ k: 'folder', n: 'zz' }))).entries.map((e) => e.name)).toEqual(['d', 'c.md', 'a.md']); // 'zz' sorts before 'd' (descending)
      expect((await list(t.root, 'all', '', cur({ k: 'folder', n: 'a' }))).entries.map((e) => e.name)).toEqual(['c.md', 'a.md']); // past the last folder: every file still comes after
    } finally { await t.cleanup(); }
  });
  it('a file that vanishes between listing and stat is skipped, the rest stay', async () => {
    const t = await mkTree({ 'a.md': 'x\n', 'gone.md': 'x\n', 'z.md': 'x\n' });
    try {
      gone.name = '/gone.md';
      expect((await list(t.root, 'all')).entries.map((e) => e.name)).toEqual(['z.md', 'a.md']);
    } finally { gone.name = ''; await t.cleanup(); }
  });
});
