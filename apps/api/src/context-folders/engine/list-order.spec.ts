import { describe, expect, it, vi } from 'vitest';
import { list } from './list';

const order = vi.hoisted(() => ({ names: [] as string[] }));
vi.mock('./visible', () => ({ visibleFiles: async () => order.names }));
vi.mock('node:fs/promises', () => ({ lstat: async () => ({ size: 1 }) }));

// "é" as one code point and as e + combining accent: localeCompare calls them equal, the bytes differ.
const nfc = 'é.md';
const nfd = 'é.md';

describe('names the collator calls equal', () => {
  it('control: the collator really calls them equal', () => expect(nfc.localeCompare(nfd, undefined, { numeric: true })).toBe(0));
  it.each([[[nfc, nfd]], [[nfd, nfc]]])('come out in byte order whatever order the listing gave them: %j', async (given) => {
    order.names = given;
    expect((await list('/unused', 'all')).entries.map((e) => e.name)).toEqual([nfc, nfd]);
  });
  it('so a page boundary between them neither repeats nor skips', async () => {
    order.names = [...Array.from({ length: 99 }, (_, i) => `z${String(i).padStart(2, '0')}.md`), nfd, nfc];
    const first = await list('/unused', 'all');
    const second = await list('/unused', 'all', '', first.next!);
    expect([...first.entries, ...second.entries].map((e) => e.name).filter((n) => n === nfc || n === nfd)).toEqual([nfc, nfd]);
  });
});

describe('a folder and a file with the same name', () => {
  it('a page that ends on the file resumes after the file, not after the folder', async () => {
    // a folder "a.md" (holding x.md) and a file "a.md" cannot share a directory on disk; the listing is stubbed
    order.names = ['a.md/x.md', ...Array.from({ length: 98 }, (_, i) => `z${String(i).padStart(2, '0')}.md`), 'a.md', '0.md'];
    const first = await list('/unused', 'all');
    expect(first.entries.length).toBe(100);
    expect(first.entries[99]).toMatchObject({ kind: 'file', name: 'a.md' });
    const second = await list('/unused', 'all', '', first.next!);
    expect(second.entries.map((e) => `${e.kind}:${e.name}`)).toEqual(['file:0.md']);
    expect(second.next).toBeNull();
  });
});
