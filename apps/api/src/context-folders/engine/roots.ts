/* eslint-disable @typescript-eslint/no-explicit-any -- guards over parsed JSON, and a replacer's groups */
import { desc, list } from './list';
import { read } from './read';
import { CALL_MS, checkQuery, isRawPos, searchFrom, type RawPos, type search } from './search';
import type { Root } from './args';
import { decodeCursor, encodeCursor } from './cursor';
import { visibleFiles } from './visible';

// Cursor entry of a root whose search has not started (JSON has no undefined; null means finished).
const NOT_STARTED = 0 as const;
type Inc = string[] | 'all';

// This root's include entries with the `<name>/` prefix stripped.
const own = (r: Root, include: Inc): string[] | 'all' => (include === 'all' ? 'all' : include.filter((e) => e.startsWith(r.name + '/')).map((e) => e.slice(r.name.length + 1)));

// A root with no ticked folder is closed: it is not in this list, so every path under it reads as unknown.
export const openRoots = (roots: Root[], include: Inc): Root[] => roots.filter((r) => include === 'all' || include.some((e) => e.startsWith(r.name + '/')));

// The open root named by the first path segment, and the rest of the path after it ('' when there is none).
function split(roots: Root[], path: string): [Root, string] {
  const slash = path.indexOf('/');
  const r = roots.find((x) => x.name === (slash < 0 ? path : path.slice(0, slash)));
  if (!r) {
    const names = roots.map((x) => x.name);
    // ponytail: every open root is named but only the first is exemplified, and the list is untruncated (args.ts caps --dir at 10 names). Upgrade path: one example per root if a caller still guesses the wrong folder.
    throw new Error(names.length
      ? `not found: a path must start with a context folder name (${names.join(', ')}); e.g. ${JSON.stringify(`${names[0]}/<folder>`)}`
      : 'not found: no context folder is open');
  }
  return [r, slash < 0 ? '' : path.slice(slash + 1)];
}

export async function listIn(roots: Root[], include: Inc, path = '', cursor?: string): Promise<ReturnType<typeof list>> {
  if (path !== '') {
    const [r, rest] = split(roots, path);
    return list(r.dir, own(r, include), rest, cursor);
  }
  if (cursor !== undefined) throw new Error('bad cursor');
  const counted = await Promise.all(roots.map(async (r) => ({ name: r.name, files: (await visibleFiles(r.dir, own(r, include))).length })));
  return { entries: counted.filter((c) => c.files > 0).sort((a, b) => desc(a.name, b.name)).map((c) => ({ kind: 'folder' as const, ...c })), next: null };
}

export async function readIn(roots: Root[], include: Inc, path: string, offset?: number, limit?: number): ReturnType<typeof read> {
  const [r, rest] = split(roots, path);
  return { ...(await read(r.dir, own(r, include), rest, offset, limit)), path };
}

// One share of the page (ceil(30 / active roots) matches) per root with something left, searched concurrently and joined
// in root order, so a root with many matches cannot starve the others and the page stays about 30 matches. The cursor is
// sealed once: [name, raw position | null] pairs (null = finished) read into a Map (never an object keyed by a root name),
// not one sealed cursor per root, so it grows by the position only. The first page has no cursor: every root starts undefined.
export async function searchIn(roots: Root[], include: Inc, query: string, cursor?: string, budgetMs = CALL_MS): ReturnType<typeof search> {
  const deadline = Date.now() + budgetMs; // one deadline for every root, queue wait included
  checkQuery(query); // before any root: with none open, a bad query is still refused
  const ordered = [...roots].sort((a, b) => desc(a.name, b.name));
  const names = new Set(ordered.map((r) => r.name));
  const guard = (o: any): [string, RawPos | null | typeof NOT_STARTED][] | undefined =>
    Array.isArray(o) && o.length === names.size && new Set(o.map((p: any) => p?.[0])).size === o.length &&
    o.every((p: any) => Array.isArray(p) && p.length === 2 && names.has(p[0]) && (p[1] === null || p[1] === NOT_STARTED || isRawPos(p[1]))) ? o : undefined;
  const st = new Map<string, RawPos | null | undefined>(cursor === undefined ? ordered.map((r) => [r.name, undefined]) : decodeCursor(cursor, guard).map(([n, v]) => [n, v === NOT_STARTED ? undefined : v]));
  const live = ordered.filter((r) => st.get(r.name) !== null);
  const per = Math.ceil(30 / live.length); // a page holds about 30 matches in all, shared by the roots still active
  const got = await Promise.all(live.map((r) => searchFrom(r.dir, own(r, include), query, st.get(r.name) ?? undefined, per, deadline, budgetMs)));
  const matches: Awaited<ReturnType<typeof searchFrom>>['matches'] = [];
  let timedOut = false;
  live.forEach((r, i) => {
    const page = got[i]!;
    matches.push(...page.matches.map((m) => ({ ...m, path: `${r.name}/${m.path}` })));
    timedOut ||= page.timedOut;
    if (!page.unspawned) st.set(r.name, page.next); // a root that spawned nothing, or timed out with nothing kept before a fair turn, keeps its position
  });
  return { matches, next: [...st.values()].some((v) => v !== null) ? encodeCursor([...st.entries()].map(([n, v]) => [n, v === undefined ? NOT_STARTED : v])) : null, timedOut };
}
