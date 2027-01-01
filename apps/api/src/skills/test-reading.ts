import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ContextFolders, readFolderFile } from '../context-folders/context-folders';
import { UsageError } from '../context-folders/engine/args';

/** Stands in for the context folders' reading: a file's text marked, so a text that did not come through here is told apart.
 * A path with `hide` in it is `not found`, unless a file `unhide` stands beside the root; a file `no-start` there makes the folders
 * not open, `no-rg` makes ripgrep missing. The first read makes `started` there, and then waits for as long as a file `hold` stands. */
export const markedRead = (async (folders: ContextFolders, path: string) => {
  const root = folders[0].root;
  const beside = (name: string) => join(dirname(root), name);
  if (existsSync(beside('no-start'))) throw new UsageError(root);
  if (existsSync(beside('no-rg'))) throw Object.assign(new Error('spawn /x/rg ENOENT'), { code: 'ENOENT' });
  writeFileSync(beside('started'), '');
  while (existsSync(beside('hold'))) await new Promise((r) => setTimeout(r, 10));
  const [, folder] = path.split('/');
  if (!folders[0].include.includes(folder) || (path.includes('hide') && !existsSync(beside('unhide')))) throw new Error('not found');
  return { path, text: `MARKED ${readFileSync(join(root, path.slice(path.indexOf('/') + 1)), 'utf8')}`, from: 1, to: 1, totalLines: 1, next: null };
}) satisfies typeof readFolderFile;
