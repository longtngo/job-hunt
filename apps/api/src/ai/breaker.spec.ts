import { breaker, keyOf, serverFailure } from './breaker';

describe('serverFailure', () => {
  it.each([
    ['reports', 'MCP server "reports" tool "read" timed out after 3s', { code: 'timeout', n: 3 }],
    [
      'reports',
      'MCP server "reports" tool "read" sent no response or progress for 30s; aborting. If this s',
      { code: 'timeout', n: 30 },
    ],
    ['s12', 'MCP server "s12" tool "get" timed out after 30s', { code: 'timeout', n: 30 }],
    ['reports', 'Connection closed', { code: 'closed' }],
    ['reports', 'rg: MCP server "reports" tool "read" timed out after 3s', null],
    ['s12', 'MCP server "reports" tool "read" timed out after 3s', null],
    ['reports', 'Connection closed by peer', null],
  ])('%s / %s', (key, error, want) => {
    expect(serverFailure(key, error)).toEqual(want);
  });
});

describe('keyOf', () => {
  it.each([
    ['mcp__reports__read', ['reports'], 'reports'],
    ['mcp__s3__get', ['reports'], null],
    ['WebSearch', ['reports'], null],
    ['mcp__ghost__search', ['reports'], null],
  ])('%s', (tool, keys, want) => {
    expect(keyOf(tool, keys)).toBe(want);
  });
});

describe('breaker', () => {
  const allowed = ['mcp__reports__read', 'mcp__reports__search', 'mcp__s4__x'];
  const fail = (b: ReturnType<typeof breaker>, tool_name: string, error: string) =>
    (b.PostToolUseFailure![0].hooks[0] as any)({ tool_name, error }, undefined, {});
  const pre = (b: ReturnType<typeof breaker>, tool_name: string) =>
    (b.PreToolUse![0].hooks[0] as any)({ tool_name }, undefined, {});
  const timeout = 'MCP server "reports" tool "read" timed out after 30s';

  it('trips on a timeout and denies the next allowed call', async () => {
    const b = breaker(['reports', 's4'], allowed);
    await fail(b, 'mcp__reports__read', timeout);
    expect(await pre(b, 'mcp__reports__search')).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          'JH-BREAKER reports: this server did not answer earlier in this answer; do not call it again.',
      },
    });
  });

  it('an unlisted tool is not denied by the breaker', async () => {
    const b = breaker(['reports'], allowed);
    await fail(b, 'mcp__reports__read', timeout);
    expect(await pre(b, 'mcp__reports__list')).toEqual({});
  });

  it('another key is untouched', async () => {
    const b = breaker(['reports', 's4'], allowed);
    await fail(b, 'mcp__reports__read', timeout);
    expect(await pre(b, 'mcp__s4__x')).toEqual({});
  });

  it('a refusal does not trip', async () => {
    const b = breaker(['reports'], allowed);
    expect(await fail(b, 'mcp__reports__read', 'not found')).toEqual({});
    expect(await pre(b, 'mcp__reports__search')).toEqual({});
  });

  it('two breakers never share state', async () => {
    const a = breaker(['reports'], allowed);
    const b = breaker(['reports'], allowed);
    await fail(a, 'mcp__reports__read', timeout);
    expect(await pre(b, 'mcp__reports__search')).toEqual({});
  });

  it('both matchers are ^mcp__', () => {
    const b = breaker(['reports'], allowed);
    expect(b.PreToolUse![0].matcher).toBe('^mcp__');
    expect(b.PostToolUseFailure![0].matcher).toBe('^mcp__');
  });
});
