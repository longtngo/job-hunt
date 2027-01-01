import { describe, expect, it, vi } from 'vitest';
import { EMPTY_TRACE, type ToolCall } from '@jh/shared';
import { createClaudeCode } from 'ai-sdk-provider-claude-code';
import { callOf, classify, parseTrace, resultOf } from './chat-trace';

const reports = { id: 1, key: 'reports', name: 'Context folders', include: ['reports/atlas'], folders: [{ root: '/h/reports', include: ['atlas'] }], tools: [] } as never;
const s7 = { id: 7, key: 's7', name: 'GitHub', include: [], tools: [] } as never;
const servers = [reports, s7];
const ctx = { keys: ['reports', 's7'], down: [] as string[], earlier: [] as ToolCall[] };

describe('callOf', () => {
  it('names the source and the argument', () => {
    expect(callOf('a', 'WebSearch', { query: 'Fennel Labs' }, servers)).toMatchObject({ id: 'a', status: 'running', ms: null, source: 'web', sourceName: 'Web search', tool: 'search', arg: 'Fennel Labs' });
    expect(callOf('a', 'Grep', { pattern: 'event sourcing' }, servers)).toMatchObject({ source: 'reports', sourceName: 'Context folders', tool: 'search', arg: '"event sourcing"' });
    expect(callOf('a', 'Read', { file_path: 'reports/atlas/x.md' }, servers)).toMatchObject({ source: 'reports', tool: 'read', arg: 'reports/atlas/x.md' });
    expect(callOf('a', 'Read', { file_path: '/h/ai-cwd/reports/atlas/x.md' }, servers)).toMatchObject({ tool: 'read', arg: 'reports/atlas/x.md' }); // as the CLI may give it back
    expect(callOf('a', 'Read', { file_path: 'reports/atlas' }, servers)).toMatchObject({ tool: 'list', arg: 'reports/atlas' });
    expect(callOf('a', 'Read', { file_path: 'x.md' }, [s7])).toMatchObject({ source: 'other' }); // no folders in use
    expect(callOf('a', 'mcp__s7__get_issue', { repo: 'a/b', n: 3 }, servers)).toMatchObject({ source: 's7', sourceName: 'GitHub', tool: 'get_issue', arg: 'a/b' });
    expect(callOf('a', 'mcp__ghost__x', {}, servers)).toMatchObject({ source: 'other', sourceName: 'mcp__ghost__x' });
  });
  it('cuts and flattens args', () => {
    expect(callOf('a', 'WebSearch', { query: 'x'.repeat(500) }, servers).arg.length).toBeLessThanOrEqual(120);
    expect(callOf('a', 'WebSearch', { query: 'a\nb' }, servers).arg).toBe('a b');
  });
});

describe('classify', () => {
  const earlier = [{ source: 's7', reason: { code: 'timeout', n: 30 } }] as ToolCall[];
  it('follows the rule order', () => {
    expect(classify('mcp__s7__x', 'PreToolUse:mcp__s7__x hook error: JH-BREAKER s7: this server did not answer earlier in this answer; do not call it again.', { ...ctx, earlier })).toEqual({ status: 'failed', reason: { code: 'breaker', trip: { code: 'timeout', n: 30 } } });
    expect(classify('WebSearch', 'PreToolUse:WebSearch hook error: JH-PRIVATE: this search held private text.', ctx)).toEqual({ status: 'denied', reason: { code: 'private' }, arg: '(blocked: private text)' });
    expect(classify('WebSearch', 'x PreToolUse:WebSearch hook error: JH-PRIVATE', ctx)).toEqual({ status: 'failed', reason: { code: 'error' } });
    expect(classify('Read', "Permission to use Read has been denied because Claude Code is running in don't ask mode. x", ctx)).toEqual({ status: 'denied', reason: { code: 'permission' } });
    expect(classify('Read', 'PreToolUse:Read hook error: JH-FOLDERS Tool budget of 8 calls spent: answer now from what you have.', ctx)).toEqual({ status: 'denied', reason: { code: 'budget', n: 8 } });
    for (const [e, code] of [['not found', 'not-found'], ['offset must be ≥ 1 and limit 1-400', 'bad-range'], ['query must be 2-200 characters on one line', 'refused'], ['bad cursor', 'refused'], ['search covers a whole folder: search in "reports/atlas"', 'refused'], ['The context folders gave an error.', 'error']] as const)
      expect(classify('Read', `PreToolUse:Read hook error: JH-FOLDERS ${e}`, ctx)).toEqual({ status: 'failed', reason: { code } });
    expect(classify('mcp__s7__x', 'not found', ctx)).toEqual({ status: 'failed', reason: { code: 'error' } });
    expect(classify('mcp__s7__x', 'MCP server "s7" tool "x" timed out after 3s', ctx)).toEqual({ status: 'failed', reason: { code: 'timeout', n: 3 } });
    expect(classify('mcp__s7__x', 'Connection closed', ctx)).toEqual({ status: 'failed', reason: { code: 'closed' } });
    const nt = '<tool_use_error>Error: No such tool available: mcp__s7__x</tool_use_error>';
    expect(classify('mcp__s7__x', nt, { ...ctx, down: ['s7'] })).toEqual({ status: 'failed', reason: { code: 'closed' } });
    expect(classify('mcp__s7__x', nt, ctx)).toEqual({ status: 'denied', reason: { code: 'permission' } });
    expect(classify('Grep', 'something new', ctx)).toEqual({ status: 'failed', reason: { code: 'error' } });
  });
  it('classifies the prefixed not-found message, read only after the mark', () => {
    expect(classify('Read', 'PreToolUse:Read hook error: JH-FOLDERS not found: a path must start with a context folder name (reports); e.g. "reports/<folder>"', ctx))
      .toEqual({ status: 'failed', reason: { code: 'not-found' } });
    expect(classify('Read', 'not found', ctx)).toEqual({ status: 'failed', reason: { code: 'error' } });
  });
  it('matches the error phrases only at the start', () => {
    const err = { status: 'failed', reason: { code: 'error' } };
    expect(classify('mcp__s7__x', 'x Permission to use mcp__s7__x has been denied', ctx)).toEqual(err);
    expect(classify('mcp__s7__x', 'x PreToolUse:mcp__s7__x hook error: JH-BREAKER s7', ctx)).toEqual(err);
    expect(classify('Read', 'x Tool budget of 8 calls spent', ctx)).toEqual(err);
  });
  it('never echoes the error', () => {
    const out = JSON.stringify([
      classify('Grep', '<tool_use_error>Error: No such tool available: x</tool_use_error>', ctx),
      classify('Read', "Permission to use x has been denied because Claude Code is running in don't ask mode.", ctx),
      classify('Read', 'PreToolUse:Read hook error: JH-FOLDERS not found: /x', ctx),
      classify('mcp__s7__x', 'MCP server "s7" tool "x" timed out after 3s', ctx),
      classify('Read', 'MCP server "s7" weird', ctx),
    ]);
    for (const s of ['tool_use_error', "don't ask mode", 'PreToolUse:', 'MCP server "']) expect(out).not.toContain(s);
  });
});

/** What the real provider hands the AI SDK for an MCP result: its own `buildToolResultPart` over the CLI's text blocks. */
const provided = (text: string, max?: number): unknown => {
  const m = createClaudeCode({ defaultSettings: max ? { maxToolResultSize: max } : {} })('sonnet') as unknown as { buildToolResultPart(...a: unknown[]): { result: unknown } };
  return m.buildToolResultPart('1', 'mcp__reports__x', [{ type: 'text', text }], false).result;
};

describe('resultOf with the provider\'s own output shapes', () => {
  const searchText = JSON.stringify({ matches: [{ path: 'reports/atlas/a.md', line: 1, text: 'x' }, { path: 'reports/x/b.md', line: 2, text: 'y' }], next: null, timedOut: false });
  it('an MCP JSON text result arrives as an object, and rows show', () => {
    expect(typeof provided(searchText)).toBe('object');
    expect(resultOf('Grep', provided(searchText), servers)).toEqual({ status: 'done', result: { text: '2 matches', folders: ['reports/atlas'] } });
    expect(resultOf('Read', provided(JSON.stringify({ path: 'reports/atlas/a.md', totalLines: 412, text: 'x' })), servers)).toEqual({ status: 'done', result: { text: '412 lines', folders: ['reports/atlas'] } });
  });
  it('a timed-out search says so, with or without matches', () => {
    const page = (matches: object[], timedOut: boolean) => JSON.stringify({ matches, next: null, timedOut });
    const m = { path: 'reports/atlas/a.md', line: 1, text: 'x' };
    expect(resultOf('Grep', page([], true), servers)).toEqual({ status: 'done', result: { text: 'timed out', folders: [] } });
    expect(resultOf('Grep', page([m, m], true), servers)).toEqual({ status: 'done', result: { text: '2+ matches, timed out', folders: ['reports/atlas'] } });
    expect(resultOf('Grep', page([], false), servers)).toEqual({ status: 'done', result: { text: '0 matches', folders: [] } });
    expect(resultOf('Grep', page([m], false), servers)).toEqual({ status: 'done', result: { text: '1 match', folders: ['reports/atlas'] } });
  });
  it('a plain object and a JSON string read alike', () => {
    expect(resultOf('Grep', JSON.parse(searchText), servers)).toEqual(resultOf('Grep', searchText, servers));
  });
  it('a truncated read stays an object with its count; a truncated non-JSON text is done without a result', () => {
    const big = provided(JSON.stringify({ path: 'reports/atlas/a.md', totalLines: 900, text: 'x'.repeat(500) }), 100);
    expect(JSON.stringify(big)).toContain('truncated');
    expect(resultOf('Read', big, servers)).toEqual({ status: 'done', result: { text: '900 lines', folders: ['reports/atlas'] } });
    const cut = provided('{"matches":[' + 'y'.repeat(500), 100);
    expect(typeof cut).toBe('string');
    expect(resultOf('Grep', cut, servers)).toEqual({ status: 'done' });
  });
  it('WebSearch text stays a string through the provider and is read', () => {
    const web = provided('Web search results for query: "q"\n\nLinks: [{"title":"A","url":"https://a.example/x"}]\n\nx');
    expect(typeof web).toBe('string');
    expect(resultOf('WebSearch', web, servers).result?.text).toBe('1 result');
  });
  it('null, numbers and arrays without matches give no result and never throw', () => {
    for (const o of [null, undefined, 3, true, [], [1], {}, { matches: 'x' }]) expect(resultOf('Grep', o, servers)).toEqual({ status: 'done' });
  });
});

describe('a Read of the context folders', () => {
  const answer = JSON.stringify({ path: 'reports/atlas/a "b".md', totalLines: 900, from: 1, to: 400, next: 401, text: 'x\n'.repeat(9000) });
  it('is read past the line number Claude puts first, whole or cut short by the provider', () => {
    const want = { status: 'done', result: { text: '900 lines', folders: ['reports/atlas'] } };
    expect(resultOf('Read', `1\t${answer}`, servers)).toEqual(want);
    const cut = provided(`1\t${answer}`);
    expect(String(cut).length).toBeLessThan(answer.length);
    expect(resultOf('Read', cut, servers)).toEqual(want);
  });
  it('is done without a result when it is a list, or the stand-in', () => {
    for (const o of ['1\t{"entries":[],"next":null}', '1\tThe context folders gave no answer.\n2\t']) expect(resultOf('Read', o, servers)).toEqual({ status: 'done' });
  });
});

describe('resultOf', () => {
  const search = (n: number, next?: string) => JSON.stringify({ matches: [{ path: 'reports/atlas/a.md' }, { path: 'reports/x/b.md' }].slice(0, n), next });
  it('reports', () => {
    expect(resultOf('Grep', search(2), servers)).toEqual({ status: 'done', result: { text: '2 matches', folders: ['reports/atlas'] } });
    expect(resultOf('Grep', search(2, 'c'), servers).result?.text).toBe('2+ matches');
    expect(resultOf('Grep', search(1), servers).result?.text).toBe('1 match');
    expect(resultOf('Read', JSON.stringify({ totalLines: 1, path: 'reports/atlas/a.md' }), servers).result?.text).toBe('1 line');
    expect(resultOf('WebSearch', 'Web search results for query: "q"\n\nLinks: [{"title":"A","url":"https://a.example/x"}]\n\nx', servers).result?.text).toBe('1 result');
    expect(resultOf('Read', JSON.stringify({ totalLines: 412, path: 'reports/atlas/a.md' }), servers)).toEqual({ status: 'done', result: { text: '412 lines', folders: ['reports/atlas'] } });
  });
  it('web', () => {
    const o = 'Web search results for query: "q"\n\nLinks: [{"title":"A","url":"https://fennellabs.example/blog"},{"title":"B","url":"https://www.infoq.example/x"}]\n\nx';
    expect(resultOf('WebSearch', o, servers)).toEqual({ status: 'done', result: { text: '2 results', hosts: ['fennellabs.example', 'www.infoq.example'] } });
  });
  it('web-error is failed, never done', () => {
    expect(resultOf('WebSearch', 'Web search results for query: "Fennel Labs"\n\nWeb search error: unavailable\n\n\nREMINDER: x', servers)).toEqual({ status: 'failed', reason: { code: 'web-error' } });
  });
  it('garbage is done without a result', () => {
    for (const g of ['nope', null, 5, '{"matches":7}']) for (const t of ['Grep', 'Read', 'WebSearch', 'mcp__s7__x']) expect(resultOf(t, g, servers)).toEqual({ status: 'done' });
  });
  it('keeps every host', () => {
    const links = JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ url: `https://${'h'.repeat(15)}${i}.example/` })));
    expect(resultOf('WebSearch', `Web search results for query: "q"\n\nLinks: ${links}\n\n`, servers).result?.hosts).toHaveLength(12);
  });
});

describe('parseTrace', () => {
  it('empty is the empty trace, silently', () => {
    const f = vi.fn();
    expect(parseTrace(null, f)).toEqual(EMPTY_TRACE);
    expect(parseTrace('', f)).toEqual(EMPTY_TRACE);
    expect(f).not.toHaveBeenCalled();
  });
  it.each(['{', '{"v":2,"calls":[],"down":[]}', '{"v":1,"calls":{},"down":[]}', '{"v":1,"calls":[],"down":null}', '[]', 'null'])('unreadable %s', (raw) => {
    const f = vi.fn();
    expect(parseTrace(raw, f)).toEqual(EMPTY_TRACE);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('round-trips', () => {
    const t = { v: 1, calls: [{ id: 'a', source: 'web', sourceName: 'Web search', tool: 'search', arg: 'q', status: 'done', ms: 5 }], down: [{ key: 'reports', name: 'Reports' }] };
    const f = vi.fn();
    expect(parseTrace(JSON.stringify(t), f)).toEqual(t);
    expect(f).not.toHaveBeenCalled();
  });
});
