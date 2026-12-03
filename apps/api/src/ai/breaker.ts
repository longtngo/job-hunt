import type { ClaudeCodeSettings } from 'ai-sdk-provider-claude-code';

const TOOL = /^mcp__(reports|s\d+)__[A-Za-z0-9_-]{1,64}$/;

export function keyOf(tool: string, keys: readonly string[]): string | null {
  const k = TOOL.exec(tool)?.[1];
  return k && keys.includes(k) ? k : null;
}

export function serverFailure(
  key: string,
  error: string,
): { code: 'timeout'; n: number } | { code: 'closed' } | null {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(
    `^MCP server "${esc}" tool "[^"]+" (sent no response or progress for|timed out after) (\\d+)s`,
  ).exec(error);
  if (m) return { code: 'timeout', n: Number(m[2]) };
  return error === 'Connection closed' ? { code: 'closed' } : null;
}

/** One breaker per model instance: a server that timed out or closed is not called again in this answer. */
export function breaker(
  keys: readonly string[],
  allowed: readonly string[],
): NonNullable<ClaudeCodeSettings['hooks']> {
  const tripped = new Set<string>();
  return {
    PostToolUseFailure: [
      {
        matcher: '^mcp__',
        hooks: [
          async (i) => {
            const { tool_name, error } = i as unknown as { tool_name: string; error: string };
            const k = keyOf(tool_name, keys);
            if (k && serverFailure(k, error)) tripped.add(k);
            return {};
          },
        ],
      },
    ],
    PreToolUse: [
      {
        matcher: '^mcp__',
        hooks: [
          async (i) => {
            const { tool_name } = i as unknown as { tool_name: string };
            const k = keyOf(tool_name, keys);
            if (k && tripped.has(k) && allowed.includes(tool_name)) {
              return {
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse' as const,
                  permissionDecision: 'deny' as const,
                  permissionDecisionReason: `JH-BREAKER ${k}: this server did not answer earlier in this answer; do not call it again.`,
                },
              };
            }
            return {};
          },
        ],
      },
    ],
  };
}
