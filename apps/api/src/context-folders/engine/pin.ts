import { closeSync, constants, existsSync, openSync, readlinkSync } from 'node:fs';
import type { Root } from './args';

// Opens every root and keeps its fd until unpinRoots, which the caller calls once its work with the roots is done; each root's `dir` becomes /proc/self/fd/N, which
// names the directory that was opened, not whatever sits at its path now (a later rename or symlink swap changes nothing).
// rg's cwd and list's lstat go through it, and read walks down from it. It is /proc/self, never /proc/<pid>:
// in a PID namespace that keeps the host /proc, our own pid number names another process there. A spawned child chdirs
// to it before exec while the fd is still open, so /proc/self names the same directory for rg. Node opens fds O_CLOEXEC,
// so rg itself never holds it.
// Without /proc (macOS) the root stays unpinned: one stderr line per root says so, and a swapped root is followed by list/search.
// Any other failure on a system that has /proc throws: a root is never left unpinned by accident.
export const hasProc = (): boolean => existsSync('/proc/self/fd');

const warned = new Set<string>();

export function pinRoots(roots: Root[], deps: { hasProc?: boolean } = {}): Root[] {
  const proc = deps.hasProc ?? hasProc();
  const pinned: Root[] = [];
  try {
    for (const r of roots) {
      const fd = openSync(r.dir, constants.O_RDONLY | constants.O_DIRECTORY); // not a directory or missing: throws
      if (!proc) {
        closeSync(fd);
        if (!warned.has(r.dir)) process.stderr.write(`context folders: no /proc here, so root ${r.name} is not pinned: a folder swapped during a call may be followed\n`);
        warned.add(r.dir);
        pinned.push(r);
        continue;
      }
      const via = `/proc/self/fd/${fd}`;
      pinned.push({ name: r.name, dir: via });
      // args.ts checked the real path a moment ago; a symlink swapped in since would have been followed by the open.
      // readlink is the kernel's own name for the opened directory (a deleted one reads "<dir> (deleted)"); realpath would
      // re-resolve that name as a path, which a double swap can walk back to the root's path
      if (readlinkSync(via) !== r.dir) throw new Error(`root ${r.name} changed while starting`);
    }
  } catch (e) { unpinRoots(pinned); throw e; }
  return pinned;
}

/** Closes what `pinRoots` opened. The roots are dead after it: their number may name another open file. */
export function unpinRoots(pinned: Root[]): void {
  for (const { dir } of pinned) {
    const fd = /^\/proc\/self\/fd\/(\d+)$/.exec(dir)?.[1];
    if (fd) closeSync(Number(fd));
  }
}
