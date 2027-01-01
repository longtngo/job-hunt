import { FOLDER_TOOLS } from '../context-folders/folder-tools';

type Part = { type: string; toolCallId?: string; toolName?: string; input?: unknown; output?: unknown };
export type ToolCall = { name: string; path?: string; resultPaths?: string[] };

/** The `name/folder` pairs (first two path segments) of `paths`, de-duplicated in first-seen order, limited to `include`. */
export function foldersOf(paths: string[], include: readonly string[]): string[] {
  return [...new Set(paths.map((p) => p.split('/').slice(0, 2).join('/')))].filter((x) => include.includes(x));
}

/** The string `path` of each search match. */
export const matchPaths = (matches: { path?: unknown }[]): string[] => matches.flatMap((m) => (typeof m?.path === 'string' ? [m.path] : []));

/** A tool output as JSON: the provider already parses a JSON text result into an object (kept as is); a string is parsed; anything else, or text that is not JSON, is `undefined`. */
export function asJson(output: unknown): unknown {
  if (typeof output === 'string') { try { return JSON.parse(output); } catch { return undefined; } }
  return typeof output === 'object' ? output ?? undefined : undefined;
}

/** The path and the line count of a Read's answer. Claude puts a line number before it and a long one comes cut short, so it is no JSON: those two stand first in it. */
export function readOf(output: unknown): { path: string; totalLines: number } | null {
  const o = asJson(output) as { path?: unknown; totalLines?: unknown } | undefined; // whole, from the fake model
  if (typeof o?.path === 'string' && typeof o.totalLines === 'number') return { path: o.path, totalLines: o.totalLines };
  const m = typeof output === 'string' ? /^\s*\d+[\t→]\{"path":("(?:[^"\\]|\\.)*"),"totalLines":(\d+)/.exec(output) : null;
  return m && { path: JSON.parse(m[1]) as string, totalLines: Number(m[2]) };
}

/** The `matches[].path` of an answered search of the context folders; none when the output is not the expected JSON. */
function searchPaths(output: unknown): string[] | undefined {
  const matches = (asJson(output) as { matches?: unknown } | undefined)?.matches;
  const paths = Array.isArray(matches) ? matchPaths(matches) : [];
  return paths.length ? paths : undefined;
}

/** The calls of a run to an MCP server (`mcp__<server>__<tool>`) or to the context folders (Claude's Read and Grep) that got a result (a `tool-error` is not one), with the path argument when it is a string and, for a search of the folders, the paths it found. A denied, failed or unanswered call is not a lookup; the web tools are not listed. */
export function toolCallsOf(steps: { content: Part[] }[]): ToolCall[] {
  const parts = steps.flatMap((s) => s.content);
  const answered = new Map(parts.filter((c) => c.type === 'tool-result').map((c) => [c.toolCallId, c]));
  return parts.flatMap((c) => {
    if (c.type !== 'tool-call' || !(c.toolName?.startsWith('mcp__') || FOLDER_TOOLS.includes(c.toolName ?? '')) || !answered.has(c.toolCallId)) return [];
    const input = c.input as { path?: unknown; file_path?: unknown } | null | undefined;
    const path = input?.file_path ?? input?.path;
    const resultPaths = c.toolName === 'Grep' ? searchPaths(answered.get(c.toolCallId)?.output) : undefined;
    return [{ name: c.toolName!, ...(typeof path === 'string' && { path }), ...(resultPaths && { resultPaths }) }];
  });
}
