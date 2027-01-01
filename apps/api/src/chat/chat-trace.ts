import { EMPTY_TRACE, plural, type ToolCall, type Trace } from '@jh/shared';
import { keyOf, serverFailure } from '../ai/breaker';
import type { Server } from '../ai/models';
import { asJson, foldersOf, matchPaths, readOf } from '../ai/tool-calls';
import { isFileName } from '../context-folders/context-folders';
import { FOLDER_TOOLS, REFUSED } from '../context-folders/folder-tools';

type Reason = NonNullable<ToolCall['reason']>;
const ARG_MAX = 120;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const fail = (code: Reason['code']) => ({ status: 'failed' as const, reason: { code } });

/** A name in the context folders, without the work folder the CLI may put before it. */
const shownPath = (v: unknown) => (typeof v === 'string' ? v.replace(/^.*\/ai-cwd(\/|$)/, '') : '');

/** A running work-log row for a tool call; the argument is a short single-line label, never the whole input. */
export function callOf(id: string, toolName: string, input: unknown, servers: Server[]): ToolCall {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const row = (source: string, sourceName: string, tool: string, arg: string): ToolCall =>
    ({ id, source, sourceName, tool, arg: cut(flat(arg), ARG_MAX), status: 'running', ms: null });
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  if (toolName === 'WebSearch') return row('web', 'Web search', 'search', str(o.query));
  const folders = FOLDER_TOOLS.includes(toolName) && servers.find((s) => s.folders);
  if (folders) {
    if (toolName === 'Grep') return row(folders.key, folders.name, 'search', `"${str(o.pattern)}"`);
    const path = shownPath(o.file_path);
    return row(folders.key, folders.name, isFileName(path) ? 'read' : 'list', path);
  }
  const key = keyOf(toolName, servers.map((s) => s.key));
  if (!key) return row('other', toolName, toolName, '');
  const tool = toolName.slice(`mcp__${key}__`.length);
  const first = Object.values(o).find((v) => typeof v === 'string') as string | undefined;
  return row(key, servers.find((s) => s.key === key)?.name ?? key, tool, first ?? '');
}

/** Why a tool call did not answer. Reads the error to pick a code and returns only the code: the text is never kept (it can hold server stderr or a path). */
export function classify(toolName: string, error: string, ctx: { keys: string[]; down: string[]; earlier: ToolCall[] }): { status: 'failed' | 'denied'; reason: Reason; arg?: string } {
  const key = keyOf(toolName, ctx.keys);
  // The search guard's denial: the row's argument was the query, so it is replaced.
  if (/^PreToolUse:\S+ hook error: JH-PRIVATE/.test(error)) return { status: 'denied', reason: { code: 'private' }, arg: '(blocked: private text)' };
  if (/^PreToolUse:\S+ hook error: JH-BREAKER /.test(error)) {
    const t = ctx.earlier.find((c) => c.source === key && (c.reason?.code === 'timeout' || c.reason?.code === 'closed'))?.reason;
    return { status: 'failed', reason: { code: 'breaker', ...(t && { trip: { code: t.code as 'timeout' | 'closed', n: t.n } }) } };
  }
  if (/^Permission to use \S+ has been denied/.test(error)) return { status: 'denied', reason: { code: 'permission' } };
  if (FOLDER_TOOLS.includes(toolName)) {
    const at = error.indexOf(REFUSED); // after the CLI's own words for a hook's refusal
    if (at < 0) return fail('error');
    error = error.slice(at + REFUSED.length);
    const b = /^Tool budget of (\d+) calls spent/.exec(error);
    if (b) return { status: 'denied', reason: { code: 'budget', n: +b[1] } };
    if (error.startsWith('not found')) return fail('not-found');
    if (error.startsWith('offset must be')) return fail('bad-range');
    if (error.startsWith('query must be') || error.startsWith('search covers') || error === 'bad cursor') return fail('refused');
    return fail('error');
  }
  const f = key && serverFailure(key, error);
  if (f) return { status: 'failed', reason: f };
  if (error.includes('No such tool available')) return key && ctx.down.includes(key) ? fail('closed') : { status: 'denied', reason: { code: 'permission' } };
  return fail('error');
}

const json = (s: unknown): unknown => { try { return JSON.parse(String(s)); } catch { return undefined; } };

/** The outcome of an answered tool call, with a short summary (never the raw output). Anything unreadable is `done` with no result. */
export function resultOf(toolName: string, output: unknown, servers: Server[]): { status: 'done' | 'failed'; result?: ToolCall['result']; reason?: ToolCall['reason'] } {
  const done = (text: string, extra: object = {}) => ({ status: 'done' as const, result: { text, ...extra } });
  if (toolName === 'WebSearch') {
    const s = typeof output === 'string' ? output : '';
    if (/^Web search results for query: .*\n\nWeb search error: /.test(s)) return fail('web-error');
    const links = json(/^Links: (\[.*\])$/m.exec(s)?.[1]);
    if (!Array.isArray(links)) return { status: 'done' };
    const hosts = links.flatMap((l) => { try { return [new URL((l as { url: string }).url).hostname]; } catch { return []; } });
    return hosts.length ? done(plural(hosts.length, 'result'), { hosts }) : { status: 'done' };
  }
  const include = servers.find((s) => s.folders)?.include ?? [];
  const o = asJson(output) as { matches?: { path?: unknown }[]; next?: unknown; timedOut?: unknown } | null | undefined;
  if (toolName === 'Grep' && Array.isArray(o?.matches)) {
    const cut = o.timedOut === true;
    const n = o.matches.length;
    const text = cut && !n ? 'timed out' : `${n}${o.next || cut ? '+' : ''} ${n === 1 && !o.next && !cut ? 'match' : 'matches'}${cut ? ', timed out' : ''}`;
    return done(text, { folders: foldersOf(matchPaths(o.matches), include) });
  }
  const read = toolName === 'Read' ? readOf(output) : null;
  if (read) return done(plural(read.totalLines, 'line'), { folders: foldersOf([read.path], include) });
  return { status: 'done' };
}

/** The stored trace of a message. A missing one is empty; an unreadable one is empty and reported once through `onUnreadable` (the caller logs a code, never the JSON). */
export function parseTrace(raw: string | null, onUnreadable: () => void): Trace {
  if (!raw) return { ...EMPTY_TRACE, calls: [], down: [] };
  const t = json(raw) as Partial<Trace> | null | undefined;
  if (t && t.v === 1 && Array.isArray(t.calls) && Array.isArray(t.down)) return t as Trace;
  onUnreadable();
  return { ...EMPTY_TRACE, calls: [], down: [] };
}
