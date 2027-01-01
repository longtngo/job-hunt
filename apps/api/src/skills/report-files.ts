import { parseSkillsLine, proseRows } from '@jh/shared';
import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ReportsLink } from '../ai-tools/ai-tools.service';
import { folderKey, rootName } from '../context-folders/context-folders';

/** The report files of the linked, ticked folders: `<root>/<folder>/<yyyy-mm>/<yyyy-mm-dd>/<yyyy-mm-dd>-*.md`. Read only; no symlink is followed at any level. */

/** `path` is `<root name>/<folder>/...` as the AI sees it; `folder` its first two parts. */
export type ReportFile = { path: string; folder: string; day: string; title: string; size: number; hash: string; line: string[] | null };
/** `folders`: the keys of those read whole. A folder that is missing, or that had something unreadable, is not one: nothing of it is known to be gone. */
export type ReportScan = { files: ReportFile[]; folders: string[] };

const MAX_BYTES = 1024 * 1024;
const MONTH = /^\d{4}-\d\d$/;
const DAY = /^\d{4}-\d\d-\d\d$/;
const isReport = (day: string, name: string) => name.startsWith(`${day}-`) && name.endsWith('.md');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
/** The first `# ` heading outside a code fence. */
const heading = (text: string) => {
  for (const row of proseRows(text)) {
    const found = /^# +(\S.*)$/.exec(row)?.[1];
    if (found) return found.trim().slice(0, 200);
  }
  return undefined;
};
const isRealDir = (p: string) => lstat(p).then((s) => s.isDirectory(), () => false);

/** The entries named as reports in a folder's `<yyyy-mm>/<yyyy-mm-dd>` tree; `entries` lists one directory. A symlink is no subfolder. */
async function named(dir: string, entries: (p: string) => Promise<Dirent[]>) {
  const subdirs = async (p: string, shape: RegExp) => (await entries(p)).filter((d) => d.isDirectory() && shape.test(d.name)).map((d) => d.name);
  const out: { month: string; day: string; entry: Dirent }[] = [];
  for (const month of await subdirs(dir, MONTH)) {
    for (const day of await subdirs(join(dir, month), DAY)) {
      for (const entry of await entries(join(dir, month, day))) if (isReport(day, entry.name)) out.push({ month, day, entry });
    }
  }
  return out;
}

/** How many reports each folder shows by its names alone, by folder key: no file is opened. */
export async function countReports(roots: ReportsLink['roots']): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const { root, include } of roots) {
    for (const name of include) {
      const dir = join(root, name);
      if (!(await isRealDir(dir))) continue;
      const found = await named(dir, (p) => readdir(p, { withFileTypes: true }).catch(() => []));
      counts.set(folderKey(root, name), found.filter((f) => f.entry.isFile()).length);
    }
  }
  return counts;
}

type Seen = { size: number; mtimeMs: number; file: ReportFile | null };

export class ReportFiles {
  private seen = new Map<string, Seen>(); // by disk path; texts are not kept
  private last?: { key: string; at?: number; scan: Promise<ReportScan> };

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** One walk at a time. Callers asking for the same folders share it, also for 1 s after it ended. */
  scan(link: Pick<ReportsLink, 'roots'>): Promise<ReportScan> {
    const key = JSON.stringify(link.roots);
    const last = this.last;
    if (last?.key === key && (last.at === undefined || this.now() - last.at < 1000)) return last.scan;
    const before: Promise<unknown> = last?.scan.catch(() => undefined) ?? Promise.resolve();
    const next: NonNullable<ReportFiles['last']> = { key, scan: before.then(() => this.walk(link)).finally(() => (next.at = this.now())) };
    this.last = next;
    return next.scan;
  }

  private async walk(link: Pick<ReportsLink, 'roots'>): Promise<ReportScan> {
    const files: ReportFile[] = [];
    const folders: string[] = [];
    const seen = new Map<string, Seen>();
    for (const { root, include } of link.roots) {
      for (const name of include) {
        const folder = folderKey(root, name);
        const dir = join(root, name);
        if (!(await isRealDir(dir))) continue;
        let whole = true;
        // Gone meanwhile is a removal; anything else leaves the folder's contents unknown.
        const failed = (e: unknown) => { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') whole = false; };
        const entries = (p: string) => readdir(p, { withFileTypes: true }).catch((e: unknown) => (failed(e), []));
        for (const { month, day, entry } of await named(dir, entries)) {
          const abs = join(dir, month, day, entry.name);
          try {
            const st = await lstat(abs);
            if (!st.isFile() || st.size > MAX_BYTES) continue;
            let hit = this.seen.get(abs);
            if (hit?.size !== st.size || hit.mtimeMs !== st.mtimeMs) {
              const bytes = await readFile(abs);
              const text = bytes.toString('utf8');
              const file = bytes.includes(0) ? null : {
                path: `${folder}/${month}/${day}/${entry.name}`, folder, day,
                title: heading(text) ?? entry.name.slice(0, -3),
                size: st.size, hash: sha(bytes), line: parseSkillsLine(text),
              };
              hit = { size: st.size, mtimeMs: st.mtimeMs, file };
            }
            seen.set(abs, hit);
            if (hit.file) files.push(hit.file);
          } catch (e) {
            failed(e);
          }
        }
        // Asked again: a folder moved or removed during the walk gave only some of its files.
        if (whole && (await isRealDir(dir))) folders.push(folder);
      }
    }
    this.seen = seen;
    files.sort((a, b) => b.day.localeCompare(a.day) || a.path.localeCompare(b.path)); // newest first
    return { files, folders };
  }
}

/** Is the file still the scanned one: in a linked, ticked folder, reached through no symlink, with the same bytes. Asked of the disk, not of the last scan. */
export async function stillScanned(link: Pick<ReportsLink, 'roots'>, file: Pick<ReportFile, 'path' | 'hash'>): Promise<boolean> {
  const [rootPart, folder, month, day, name, ...more] = file.path.split('/');
  const root = link.roots.find((r) => rootName(r.root) === rootPart && r.include.includes(folder))?.root;
  if (!root || more.length || !MONTH.test(month) || !DAY.test(day) || !isReport(day, name)) return false;
  let abs = root;
  for (const part of [folder, month, day]) {
    abs = join(abs, part);
    if (!(await isRealDir(abs))) return false;
  }
  abs = join(abs, name);
  try {
    return (await lstat(abs)).isFile() && sha(await readFile(abs)) === file.hash;
  } catch {
    return false;
  }
}
