/* eslint-disable @typescript-eslint/no-explicit-any -- guards over parsed JSON, and a replacer's groups */
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { decodeCursor, encodeCursor } from './cursor';
import { redactLine } from './redact';
import { visibleFiles } from './visible';

const PAGE = 100;
type Entry = { kind: 'folder'; name: string; files: number } | { kind: 'file'; name: string; size: number };

// numeric-aware descending; the byte compare breaks ties between names the collator calls equal (é vs e+accent)
export const desc = (a: string, b: string): number => b.localeCompare(a, undefined, { numeric: true }) || Number(b > a) - Number(b < a);

const guard = (o: any): { k: 'folder' | 'file'; n: string } | undefined => ((o.k === 'folder' || o.k === 'file') && typeof o.n === 'string' ? { k: o.k, n: o.n } : undefined);

// One level of the visible tree: folders then files, each descending, 100 per page. The cursor is the last entry's kind and raw
// (not redacted) name: a position in the order, so it survives that entry, or others, coming and going.
// ponytail: every call re-lists the whole tree through rg; upgrade path: cache visibleFiles for a few seconds.
// A path that could leave the root needs no check here: only listed visible files match the prefix, and none has a `..` or leading `/`.
export async function list(root: string, include: string[] | 'all', path = '', cursor?: string): Promise<{ entries: Entry[]; next: string | null }> {
  const prefix = path === '' ? '' : path + '/';
  const folders = new Map<string, number>();
  const files: string[] = [];
  for (const f of await visibleFiles(root, include)) {
    if (!f.startsWith(prefix)) continue;
    const rest = f.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash < 0) { files.push(rest); continue; }
    const dir = rest.slice(0, slash);
    folders.set(dir, (folders.get(dir) ?? 0) + 1);
  }
  if (path !== '' && !folders.size && !files.length) throw new Error('not found');
  type Key = { k: 'folder' | 'file'; n: string };
  const all: Key[] = [...[...folders.keys()].sort(desc).map((n) => ({ k: 'folder' as const, n })), ...files.sort(desc).map((n) => ({ k: 'file' as const, n }))];
  let start = 0;
  if (cursor !== undefined) {
    const c = decodeCursor(cursor, guard);
    // first entry strictly after the cursor in listing order (folders, then files; each by `desc`), so a deleted entry still resumes
    start = all.findIndex((e) => (e.k === c.k ? desc(e.n, c.n) > 0 : e.k === 'file'));
    if (start < 0) start = all.length;
  }
  const page = all.slice(start, start + PAGE);
  const entries: Entry[] = [];
  for (const { k, n: name } of page) {
    const shown = redactLine(name);
    if (k === 'folder') { entries.push({ kind: 'folder', name: shown, files: folders.get(name)! }); continue; }
    try { entries.push({ kind: 'file', name: shown, size: (await lstat(join(root, prefix, name))).size }); } catch { /* vanished since the listing */ }
  }
  return { entries, next: start + PAGE < all.length ? encodeCursor(page.at(-1)!) : null };
}
