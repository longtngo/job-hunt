/* eslint-disable @typescript-eslint/no-explicit-any -- guards over parsed JSON, and a replacer's groups */
import { decodeCursor, encodeCursor } from './cursor';
import { runRg } from './rg';
import { newLineState, redactPath, stepLine } from './redact';
import { readLines } from './read';
import { EXTENSIONS, isVisiblePath } from './visible';

const PAGE = 30;
type Pos = { path: string; line: number };
type Match = Pos & { text: string };

// The order of `rg --sortr path`: path components compared as bytes, descending; then line ascending.
// Two paths never both exist in one walk when one is a component-prefix of the other (a file cannot also be a folder),
// so rg never orders such a pair. For such a pair this returns only the line difference (0 for equal lines), which is not
// an order. Use `seen` to skip, not this.
export function compareRg(a: Pos, b: Pos): number {
  const x = a.path.split('/');
  const y = b.path.split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const c = Buffer.compare(Buffer.from(y[i]!), Buffer.from(x[i]!));
    if (c) return c;
  }
  return a.line - b.line;
}

// Was `rec` already shown on a page that ended at `after`? A path that is a component-prefix of the cursor path (or the
// other way round), but not the same path, holds content that took the same slot in the walk only after the cursor was
// cut (a file replaced by a same-named folder or back), so it is shown rather than risk skipping it: not seen, whatever its
// line. After a second swap back (file, folder, file or folder, file, folder across page boundaries) the same path:line can be shown again.
export function seen(rec: Pos, after: Pos): boolean {
  const under = (p: string, q: string) => q.startsWith(`${p}/`);
  return !under(rec.path, after.path) && !under(after.path, rec.path) && compareRg(rec, after) <= 0;
}

// A raw position: what a sealed cursor carries ({p, l}); roots.ts seals many of these in one cursor.
export type RawPos = { p: string; l: number };
export const isRawPos = (o: any): o is RawPos => typeof o?.p === 'string' && Number.isInteger(o.l);

// Case-fold one character at a time, the same on both sides, as rg -i does (simple folding): a character whose lowercase is not
// a single character (`İ` becomes `i` plus a combining dot) stays as it is. String.toLowerCase would turn `xİ` into a match for `xi`
// that rg never made, telling the caller the raw line held `xi` somewhere else.
// Known, accepted: rg 15.1 folds with older Unicode tables than Node's, so 56 letters fold differently (for example U+A7CE, new in Unicode 17);
// there rg finds no match where this fold would keep one, or the reverse. A query made of such a letter can differ from rg's view of the line.
const fold = (x: string): string => [...x].map((c) => { const l = c.toLowerCase(); return [...l].length === 1 ? l : c; }).join('');

// One search call's time budget, shared by all its roots and measured from the call's start.
export const CALL_MS = 20_000;
// A root that runs out of time with nothing kept is finished only if its rg started with at least this share of the call's budget left (a fair turn);
// one that started later, or never, keeps its previous position so the next page gives it a full turn.
export const FAIR_TURN = 0.5;

export function checkQuery(query: string): void {
  if (query.length < 2 || query.length > 200 || /[\n\0]/.test(query)) throw new Error('query must be 2-200 characters on one line');
}

export async function search(root: string, include: string[] | 'all', query: string, cursor?: string): Promise<{ matches: Match[]; next: string | null; timedOut: boolean }> {
  const r = await searchFrom(root, include, query, cursor === undefined ? undefined : decodeCursor(cursor, (o) => (isRawPos(o) ? o : undefined)), PAGE);
  return { ...r, next: r.next && encodeCursor(r.next) };
}

// The same search on a raw position (no sealing): roots.ts seals the positions of all its roots in one cursor.
// A page is up to `limit` matches. rg walks single-threaded in `--sortr path` order, so the cursor (the last
// match's path and line) is a position in that order, not an index: a file added or removed between pages
// moves nothing already seen. `limit + 1` are collected so `next` is null exactly when no further match exists.
// ponytail: rg re-walks from the start and skips past the cursor on every page (cost grows with the page number);
// upgrade path: pass the cursor path's directory prefix to rg if page counts get large.
export async function searchFrom(root: string, include: string[] | 'all', query: string, from: RawPos | undefined, limit: number, deadline = Date.now() + CALL_MS, budgetMs = CALL_MS): Promise<{ matches: Match[]; next: RawPos | null; timedOut: boolean; unspawned?: true }> {
  checkQuery(query);
  // One rg run, no --max-count: matches stream in and are filtered as they come, until limit+1 are KEPT (rg is then killed), rg runs
  // out, or the 20 s deadline passes. A hidden match costs only its own line, so the work is linear in raw matches and does not grow
  // with the number of hidden ones. The response (matches, count, page sizes, next, timedOut) is the same whether a hidden value holds the query or not.
  // Accepted, not fixed: wall time grows linearly with the number of hidden copies (for example 340 ms against 56 ms at 50,000 copies).
  const needle = fold(query);
  const kept: Match[] = []; // raw paths: the cursor must name the real file
  let stop = false; // limit+1 kept
  let batch: Match[] = []; // the raw matches of one file so far; rg lists a file's matches together
  const flush = async () => {
    const b = batch;
    batch = [];
    if (b.length) await show(b);
  };
  // Show each matched line as read shows it. A cheap pass over the file tracks only the key-block and table state up to
  // the line; just the matched lines are redacted (same per-line function and 4 KB cap as read).
  async function show(ms: Match[]): Promise<void> {
    let lines: string[];
    try { lines = await readLines(root, ms[0]!.path); } catch { return; } // a file read refuses (NUL bytes, UTF-16 BOM, vanished) has no safe text: its matches are dropped
    const at = new Set(ms.map((m) => m.line));
    const last = Math.max(...at);
    const st = newLineState();
    const text = new Map<number, string>();
    for (let i = 0; i < last && i < lines.length; i++) {
      const t = stepLine(st, lines[i]!, at.has(i + 1));
      if (at.has(i + 1)) text.set(i + 1, t);
    }
    // rg matched the RAW line, so a match is kept only if the query (rg's -F -i: literal, case-folded) is also in the redacted line:
    // otherwise keeping or dropping a hit would tell the caller whether a guess about a hidden value was right.
    // The query is tested only against the text between [hidden] markers, so a query that touches or spans a marker never matches
    // (a part of the marker text such as `den` would otherwise tell the caller the raw line held it).
    // A line past the end (file changed) or hidden whole (key block) has no such text and is dropped.
    for (const m of ms) {
      const t = text.get(m.line);
      if (t !== undefined && t.split('[hidden]').some((seg) => fold(seg).includes(needle))) { m.text = t.trimEnd().slice(0, 300); kept.push(m); }
    }
    if (kept.length > limit) stop = true;
  }
  const r = await runRg(root, ['--type-add', `rep:*.{${EXTENSIONS.map((e) => e.slice(1)).join(',')}}`, '-t', 'rep', '-i', '-F', '--json', '--sortr', 'path', '--', query], {
    deadline,
    async onLine(buf) {
      try { // a throw inside a stream handler would escape the promise
        const ev = JSON.parse(buf.toString());
        if (ev.type !== 'match') return !stop;
        const path: string = ev.data.path.text.replace(/^\.\//, '');
        const rec = { path, line: ev.data.line_number as number };
        if (!isVisiblePath(path, include) || (from && seen(rec, { path: from.p, line: from.l }))) return !stop;
        if (batch.length && batch[0]!.path !== path) await flush();
        batch.push({ ...rec, text: '' }); // text is filled from the whole file in show
      } catch { return !stop; } // unparseable, or a path given as `bytes` (no `.text`: not valid UTF-8, never shown)
      return !stop;
    },
  });
  const fair = r.spawned && r.startLeft >= budgetMs * FAIR_TURN;
  // Never got a slot, or got one with less than a fair turn left and kept nothing: the caller keeps this root's previous position (`from`, or not started).
  if (!r.spawned || (r.timedOut && !kept.length && !fair)) return { matches: [], next: from ?? null, timedOut: true, unspawned: true };
  if (!stop) await flush();
  const { timedOut } = r;
  const page = kept.slice(0, limit);
  // next is the last KEPT match, set when a further kept match exists. A root that hits its deadline before keeping a match ends its paging (next is null);
  // that is signalled by timedOut, as the design intends. A deadline after something was kept also sets next.
  return { matches: page.map((m) => ({ ...m, path: redactPath(m.path) })), next: kept.length > limit || (timedOut && page.length) ? { p: page[page.length - 1]!.path, l: page[page.length - 1]!.line } : null, timedOut };
}
