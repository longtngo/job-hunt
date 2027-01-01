import { breaker, keyOf, serverFailure } from './breaker';

describe('serverFailure', () => {
  it.each([
    ['s9', 'MCP server "s9" tool "read" timed out after 3s', { code: 'timeout', n: 3 }],
    [
      's9',
      'MCP server "s9" tool "read" sent no response or progress for 30s; aborting. If this s',
      { code: 'timeout', n: 30 },
    ],
    ['s12', 'MCP server "s12" tool "get" timed out after 30s', { code: 'timeout', n: 30 }],
    ['s9', 'Connection closed', { code: 'closed' }],
    ['s9', 'rg: MCP server "s9" tool "read" timed out after 3s', null],
    ['s12', 'MCP server "s9" tool "read" timed out after 3s', null],
    ['s9', 'Connection closed by peer', null],
  ])('%s / %s', (key, error, want) => {
    expect(serverFailure(key, error)).toEqual(want);
  });
});

describe('keyOf', () => {
  it.each([
    ['mcp__s9__read', ['s9'], 's9'],
    ['mcp__s3__get', ['s9'], null],
    ['WebSearch', ['s9'], null],
    ['mcp__ghost__search', ['s9'], null],
  ])('%s', (tool, keys, want) => {
    expect(keyOf(tool, keys)).toBe(want);
  });
});

describe('breaker', () => {
  const allowed = ['mcp__s9__read', 'mcp__s9__search', 'mcp__s4__x'];
  const fail = (b: ReturnType<typeof breaker>, tool_name: string, error: string) =>
    (b.PostToolUseFailure![0].hooks[0] as any)({ tool_name, error }, undefined, {});
  const pre = (b: ReturnType<typeof breaker>, tool_name: string) =>
    (b.PreToolUse![0].hooks[0] as any)({ tool_name }, undefined, {});
  const timeout = 'MCP server "s9" tool "read" timed out after 30s';

  it('trips on a timeout and denies the next allowed call', async () => {
    const b = breaker(['s9', 's4'], allowed);
    await fail(b, 'mcp__s9__read', timeout);
    expect(await pre(b, 'mcp__s9__search')).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          'JH-BREAKER s9: this server did not answer earlier in this answer; do not call it again.',
      },
    });
  });

  it('an unlisted tool is not denied by the breaker', async () => {
    const b = breaker(['s9'], allowed);
    await fail(b, 'mcp__s9__read', timeout);
    expect(await pre(b, 'mcp__s9__list')).toEqual({});
  });

  it('another key is untouched', async () => {
    const b = breaker(['s9', 's4'], allowed);
    await fail(b, 'mcp__s9__read', timeout);
    expect(await pre(b, 'mcp__s4__x')).toEqual({});
  });

  it('a refusal does not trip', async () => {
    const b = breaker(['s9'], allowed);
    expect(await fail(b, 'mcp__s9__read', 'not found')).toEqual({});
    expect(await pre(b, 'mcp__s9__search')).toEqual({});
  });

  it('two breakers never share state', async () => {
    const a = breaker(['s9'], allowed);
    const b = breaker(['s9'], allowed);
    await fail(a, 'mcp__s9__read', timeout);
    expect(await pre(b, 'mcp__s9__search')).toEqual({});
  });

  it('both matchers are ^mcp__', () => {
    const b = breaker(['s9'], allowed);
    expect(b.PreToolUse![0].matcher).toBe('^mcp__');
    expect(b.PostToolUseFailure![0].matcher).toBe('^mcp__');
  });
});
