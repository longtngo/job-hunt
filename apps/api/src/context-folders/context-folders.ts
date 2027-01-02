import { basename, isAbsolute, relative } from 'node:path';
import { Logger } from '@nestjs/common';
import type { FileRef } from '@jh/shared';
import { parseFolders, UsageError, type Root } from './engine/args';
import { pinRoots, unpinRoots } from './engine/pin';
import { listIn, openRoots, readIn, searchIn } from './engine/roots';
import { EXTENSIONS } from './engine/visible';

/** The folders a caller may open, and the ones ticked in each (bare names). Nothing else is ever read. */
export type ContextFolders = { root: string; include: string[] }[];
type Found = Awaited<ReturnType<typeof searchIn>>;

const log = new Logger('context-folders'); // tool names, times and counts only: never a path or a text
/** The most lines one read gives. */
const MAX_LINES = 400;

/** How the AI sees a root: by its folder name. */
export const rootName = (root: string): string => basename(root);
/** How the AI sees a folder of a root. */
export const folderKey = (root: string, folder: string): string => `${rootName(root)}/${folder}`;

/** Opens the folders for one piece of work and closes them after it. Their rules are checked each time, so a folder moved or
 * swapped for a link since the last call is refused, and one swapped during the work is not followed. */
async function opened<T>(folders: ContextFolders, all: boolean, work: (roots: Root[], include: string[] | 'all') => Promise<T>): Promise<T> {
  const { roots, include } = parseFolders(folders.map((f) => f.root), all ? 'all' : folders.flatMap((f) => f.include.map((x) => folderKey(f.root, x))));
  const pinned = pinRoots(openRoots(roots, include));
  try {
    return await work(pinned, include);
  } finally {
    unpinRoots(pinned);
  }
}

/** Every folder directly in each root, ticked or not, with its count of readable files, in the order of `roots`. */
export const foldersIn = (roots: string[]): Promise<{ name: string; files: number }[][]> =>
  opened(roots.map((root) => ({ root, include: [] })), true, (pinned, include) => Promise.all(pinned.map(async (r) => {
    const out: { name: string; files: number }[] = [];
    let next: string | null | undefined;
    do {
      const page = await listIn(pinned, include, r.name, next ?? undefined);
      // A name with a hidden part is not the folder's real name: it cannot be ticked.
      for (const e of page.entries) if (e.kind === 'folder' && !e.name.includes('[hidden]')) out.push({ name: e.name, files: e.files });
      next = page.next;
    } while (next);
    return out;
  })));

/** One file's text as the AI may see it, from `offset`, at most `limit` lines. */
export const readFolderFile = (folders: ContextFolders, path: string, offset?: number, limit?: number) =>
  opened(folders, false, (roots, include) => readIn(roots, include, path, offset, limit));

/** The words a refusal is given in: the engine's own, or a plain line for a failure of this computer (its message may hold a path). */
const SAFE = /^(not found|offset must be|query must be|bad cursor|search covers|Tool budget of)/;
export const whyNot = (e: unknown): string => {
  const message = e instanceof Error ? e.message : '';
  return SAFE.test(message) ? message : e instanceof UsageError ? 'The context folders cannot be read.' : 'The context folders gave an error.';
};

/** What of the files reached the AI in one answer, by path; the app's own record, never the AI's word. `title`: a read file's first heading. */
export class FolderUse {
  readonly read = new Map<string, string | undefined>();
  readonly matched = new Set<string>();
  /** Names of files or folders reached it, by a list or a refusal that gives them. */
  listed = false;
  /** A call went wrong for a reason that is not the AI's. */
  failed = false;

  get any(): boolean {
    return this.read.size > 0 || this.matched.size > 0 || this.listed;
  }

  /** The files it read; when it read none, those a search showed a line of. */
  files(): FileRef[] {
    const paths = this.read.size ? [...this.read] : [...this.matched].map((p) => [p, undefined] as const);
    return paths.map(([path, title]) => fileRef(path, title));
  }
}

export function fileRef(path: string, title?: string): FileRef {
  const parts = path.split('/');
  const name = parts.at(-1)!.replace(/\.[^.]+$/, '');
  const day = /(?<!\d)\d{4}-\d\d-\d\d(?!\d)/.exec(name)?.[0] ?? parts.slice(2, -1).find((p) => /^\d{4}-\d\d-\d\d$/.test(p));
  return { title: (title ?? name).slice(0, 200), folder: parts.slice(0, Math.min(2, parts.length - 1)).join('/'), ...(day && { day }) };
}

/** One answer's use of the folders: at most `calls` calls, counted before their work. Pages are whole numbers here; the engine's
 * cursors never leave the app. */
export class FolderSession {
  private used = 0;
  private readonly cursors = new Map<string, string>();

  constructor(private readonly folders: ContextFolders, private readonly calls: number, private readonly use = new FolderUse()) {}

  /** Text in the files of every ticked folder, or of the one `scope` names (`<root>` or `<root>/<folder>`). */
  search(query: string, scope = '', page = 0) {
    return this.call('search', async () => {
      const [root, folder, ...deeper] = scope.split('/');
      const within = this.folders.flatMap((f) => (scope && rootName(f.root) !== root ? [] : [{ ...f, include: f.include.filter((x) => !folder || x === folder) }]));
      if (scope && !within.some((f) => f.include.length)) throw new Error(`not found: no such folder; the folders are ${this.names()}`);
      if (deeper.length) throw new Error(`search covers a whole folder: search in ${JSON.stringify(`${root}/${folder}`)}`);
      const key = JSON.stringify(['search', scope, query]);
      const found: Found = await opened(within, false, (roots, include) => searchIn(roots, include, query, this.cursor(key, page)));
      for (const m of found.matches) this.use.matched.add(m.path);
      return { ...found, next: this.next(key, page, found.next) };
    });
  }

  list(path: string, page = 0) {
    return this.call('list', async () => {
      const key = JSON.stringify(['list', path]);
      const listed = await opened(this.folders, false, (roots, include) => listIn(roots, include, path, this.cursor(key, page)));
      if (listed.entries.length) this.use.listed = true;
      return { ...listed, next: this.next(key, page, listed.next) };
    });
  }

  read(path: string, offset?: number, limit?: number) {
    return this.call('read', async () => {
      const { text, ...page } = await readFolderFile(this.folders, path, offset, limit === undefined ? undefined : Math.min(limit, MAX_LINES));
      this.use.read.set(page.path, (page.from === 1 ? /^# +(\S.*)$/m.exec(text)?.[1].trim() : undefined) ?? this.use.read.get(page.path));
      return { path: page.path, totalLines: page.totalLines, from: page.from, to: page.to, next: page.next, text }; // the chat's trace reads the first two, also from an answer cut short
    });
  }

  private names(): string {
    return this.folders.flatMap((f) => f.include.map((x) => folderKey(f.root, x))).join(', ') || 'none';
  }

  private cursor(key: string, page: number): string | undefined {
    if (page === 0) return undefined;
    const cursor = this.cursors.get(`${page} ${key}`);
    if (cursor === undefined) throw new Error('bad cursor');
    return cursor;
  }

  private next(key: string, page: number, cursor: string | null): number | null {
    if (cursor === null) return null;
    this.cursors.set(`${page + 1} ${key}`, cursor);
    return page + 1;
  }

  private async call<T>(tool: string, work: () => Promise<T>): Promise<T> {
    const t0 = Date.now();
    let ok = false;
    try {
      if (++this.used > this.calls) throw new Error(`Tool budget of ${this.calls} calls spent: answer now from what you have.`);
      const out = await work();
      ok = true;
      return out;
    } catch (e) {
      const said = whyNot(e);
      if (said.startsWith('The context folders')) this.use.failed = true;
      // A name can be a client's. One the AI gave itself counts too: the safe side.
      else if (this.folders.some((f) => [rootName(f.root), ...f.include].some((name) => said.includes(name)))) this.use.listed = true;
      throw e;
    } finally {
      log.log(`tool=${tool} ok=${ok} ms=${Date.now() - t0}`);
    }
  }
}

/** A path as the AI gave it, by folder names: '' is the top. The CLI turns a name into a path under its work folder `cwd`. */
export function nameOf(path: unknown, cwd: string): string {
  if (typeof path !== 'string') return '';
  const p = isAbsolute(path) && (path === cwd || path.startsWith(`${cwd}/`)) ? relative(cwd, path) : path;
  return p.replace(/^(\.\/)+/, '').replace(/^\.$/, '').replace(/(?<=[^/])\/+$/, '');
}
/** Whether a name is a file's (only these are ever readable) or a folder's. ponytail: a folder named like a file (`x.md/`) is not listed by its own name; its files can still be read and searched. */
export const isFileName = (name: string): boolean => EXTENSIONS.some((e) => name.endsWith(e));
