import { realpathSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { redactLine } from './redact';
import { goodText } from './visible';

export type Root = { name: string; dir: string };

export class UsageError extends Error {}

// the reason quotes what it names with JSON.stringify: one line, control characters escaped, never file contents
const fail = (reason: string): never => { throw new UsageError(reason); };
const q = (s: string) => JSON.stringify(s);
const goodChars = (s: string) => s.normalize('NFC') === s && goodText(s);

// '' (a dir of '/') and an empty segment fail GOOD_CHARS (one or more); the same dir has the same name.
// A root is named by its directory's basename; the name is what the AI sees, so it must survive redaction unchanged.
function toRoot(dir: string): Root {
  let ok = false;
  try { ok = realpathSync(dir) === dir && statSync(dir).isDirectory(); } catch { /* unreadable or missing: refused below */ }
  if (!ok) fail(`${q(dir)} is not an existing directory given as its real path (no symlink, no ..)`);
  const name = basename(dir);
  if (!goodChars(name) || name.includes(',') || name.startsWith('.') || name === 'node_modules' || name === '[hidden]' || redactLine(name) !== name) fail(`${q(dir)} has a name that is not allowed (hidden, node_modules, [hidden], a comma, a control or unusual character, not in NFC form, or one redaction would change)`);
  return { name, dir };
}

// A segment of an include entry: one folder under a root, matched against the raw name on disk (visibleFiles does not
// normalize, so no NFC rule here; root names keep it). Same rules as isVisiblePath: GOOD_CHARS, no U+FFFD, not hidden.
const goodSegment = (s: string) => !s.includes('/') && !s.startsWith('.') && s !== 'node_modules' && goodText(s);

/** The folders to open and what is ticked in them (`<root>/<folder>`, or 'all'), checked before any disk is read through them. */
export function parseFolders(dirs: string[], include: string[] | 'all'): { roots: Root[]; include: string[] | 'all' } {
  if (dirs.length < 1 || dirs.length > 10) fail('1 to 10 folders');
  const roots: Root[] = [];
  for (const dir of dirs) {
    const r = toRoot(dir);
    // one root may not be, or sit inside, another; names are unique
    if (roots.some((x) => x.name === r.name || r.dir.startsWith(x.dir + '/') || x.dir.startsWith(r.dir + '/'))) fail(`${q(dir)} has the same name as, equals, contains or sits inside another folder`);
    roots.push(r);
  }
  const badInclude = include === 'all' ? undefined : include.find((i) => !roots.some((r) => i.startsWith(r.name + '/') && goodSegment(i.slice(r.name.length + 1))));
  if (badInclude !== undefined) fail(`include entry ${q(badInclude)} is not <root>/<folder> of a given folder, or its folder name is not allowed (hidden, node_modules, odd characters)`);
  return { roots, include };
}
