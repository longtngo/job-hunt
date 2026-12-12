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

/** The `matches[].path` of an answered `mcp__reports__search` result; none when the output is not the expected JSON. */
function searchPaths(output: unknown): string[] | undefined {
  const matches = (asJson(output) as { matches?: unknown } | undefined)?.matches;
  const paths = Array.isArray(matches) ? matchPaths(matches) : [];
  return paths.length ? paths : undefined;
}

/** The MCP tool calls of a run (`mcp__<server>__<tool>`) that got a result (a `tool-error` is not one), with the `path` argument when it is a string and, for a reports search, the paths it found. A denied, failed or unanswered call is not a lookup; built-in tools are not listed. */
export function toolCallsOf(steps: { content: Part[] }[]): ToolCall[] {
  const parts = steps.flatMap((s) => s.content);
  const answered = new Map(parts.filter((c) => c.type === 'tool-result').map((c) => [c.toolCallId, c]));
  return parts.flatMap((c) => {
    if (c.type !== 'tool-call' || !c.toolName?.startsWith('mcp__') || !answered.has(c.toolCallId)) return [];
    const path = (c.input as { path?: unknown } | null | undefined)?.path;
    const resultPaths = c.toolName === 'mcp__reports__search' ? searchPaths(answered.get(c.toolCallId)?.output) : undefined;
    return [{ name: c.toolName, ...(typeof path === 'string' && { path }), ...(resultPaths && { resultPaths }) }];
  });
}
