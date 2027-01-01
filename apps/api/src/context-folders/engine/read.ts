import { closeSync, constants, openSync } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { hasProc } from './pin';
import { newLineState, stepLine } from './redact';
import { MAX_FILE } from './rg';
import { visibleFiles } from './visible';

const MAX_PAGE_BYTES = 40_000;
const NOT_FOUND = 'not found';
const PROC = hasProc(); // decided once

// Refused before any disk access, whatever the listing says.
const refusedPath = (p: string): boolean => p.startsWith('/') || p.includes('\0') || p.length > 1024 || p.split('/').includes('..');

// Opens `path` below `root` and returns the handle, or throws. With /proc: openat semantics. The root is opened as a directory and
// each segment is opened through /proc/self/fd/<parent> with O_NOFOLLOW, so no symlink is followed at any depth and there is no
// path to compare: a rename of the root or of any folder cannot turn into a read outside it. The last segment is O_NONBLOCK so a
// swapped-in FIFO cannot hang the open. Without /proc (macOS): open O_NOFOLLOW, then require realpath(root/path) to equal root/path and to be the same dev/ino. These are
// separate path lookups, so a folder flipped between them can still leak; the README says the server cannot promise more there.
async function openBelow(root: string, path: string): Promise<FileHandle> {
  if (!PROC) {
    const fh = await open(join(root, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = await fh.stat();
      const want = join(root, path); // the root is its own realpath (args.ts), so a root swapped for a symlink makes rp differ
      const rp = await realpath(join(root, path));
      const on = await stat(rp);
      if (rp !== want || on.dev !== st.dev || on.ino !== st.ino) throw new Error(NOT_FOUND);
      return fh;
    } catch (e) { await fh.close(); throw e; }
  }
  const segs = path.split('/');
  const last = segs.pop()!;
  const dirs: number[] = [openSync(root, constants.O_RDONLY | constants.O_DIRECTORY)];
  try {
    for (const seg of segs) dirs.push(openSync(`/proc/self/fd/${dirs.at(-1)}/${seg}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW));
    return await open(`/proc/self/fd/${dirs.at(-1)}/${last}`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } finally { for (const d of dirs) closeSync(d); }
}

// The guarded open + split shared by read and search: the file's lines, or throws 'not found'. `path` must already be a listed path.
export async function readLines(root: string, path: string): Promise<string[]> {
  let body: string;
  try {
    // The listing is only a hint: the file can be swapped for a symlink or its folder re-pointed after rg saw it.
    const fh = await openBelow(root, path);
    try {
      const st = await fh.stat();
      if (!st.isFile() || st.size > MAX_FILE) throw new Error(NOT_FOUND);
      const buf = Buffer.alloc(st.size); // bounded by the size check even if the file grows now
      const { bytesRead } = await fh.read(buf, 0, st.size, 0);
      const got = buf.subarray(0, bytesRead);
      // rg decodes UTF-16/32 (by BOM) before matching, and a UTF-8 re-read of such a file has a NUL between every letter,
      // which defeats every redaction regex: refuse the file, and any file holding a NUL byte, whole.
      if (got.includes(0) || (got[0] === 0xff && got[1] === 0xfe) || (got[0] === 0xfe && got[1] === 0xff)) throw new Error(NOT_FOUND);
      body = got.toString('utf8');
    } finally { await fh.close(); }
  } catch { throw new Error(NOT_FOUND); } // open/stat/realpath failures are all "it is not there to read"
  const lines = body.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

export async function read(root: string, include: string[] | 'all', path: string, offset = 1, limit = 200): Promise<{ path: string; text: string; from: number; to: number; totalLines: number; next: number | null }> {
  if (!Number.isInteger(offset) || !Number.isInteger(limit) || offset < 1 || limit < 1 || limit > 400) throw new Error('offset must be ≥ 1 and limit 1-400');
  if (refusedPath(path) || !(await visibleFiles(root, include)).includes(path)) throw new Error(NOT_FOUND);
  const lines = await readLines(root, path);
  const st = newLineState();
  const out: string[] = [];
  let bytes = 0;
  // from line 1, so a page that starts inside a PEM block or a secret table still hides it; lines before the page only advance the state
  for (let i = 0; i < lines.length && out.length < limit; i++) {
    const t = stepLine(st, lines[i]!, i >= offset - 1);
    if (i < offset - 1) continue;
    bytes += Buffer.byteLength(t) + 1;
    if (bytes > MAX_PAGE_BYTES) break;
    out.push(t);
  }
  const to = offset - 1 + out.length;
  return { path, text: out.join('\n'), from: offset, to, totalLines: lines.length, next: to < lines.length ? to + 1 : null };
}
