type Part = { type: string; toolCallId?: string; toolName?: string; input?: unknown };

/** The MCP tool calls of a run (`mcp__<server>__<tool>`) that got a result (a `tool-error` is not one), with the `path` argument when it is a string. A denied, failed or unanswered call is not a lookup; built-in tools are not listed. */
export function toolCallsOf(steps: { content: Part[] }[]): { name: string; path?: string }[] {
  const parts = steps.flatMap((s) => s.content);
  const answered = new Set(parts.filter((c) => c.type === 'tool-result').map((c) => c.toolCallId));
  return parts.flatMap((c) => {
    if (c.type !== 'tool-call' || !c.toolName?.startsWith('mcp__') || !answered.has(c.toolCallId)) return [];
    const path = (c.input as { path?: unknown } | null | undefined)?.path;
    return [typeof path === 'string' ? { name: c.toolName, path } : { name: c.toolName }];
  });
}
