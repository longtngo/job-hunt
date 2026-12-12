import { foldersOf, toolCallsOf } from './tool-calls';

const call = (id: string, toolName: string, input: unknown) => ({ type: 'tool-call', toolCallId: id, toolName, input });
const result = (id: string) => ({ type: 'tool-result', toolCallId: id });
const failed = (id: string) => ({ type: 'tool-error', toolCallId: id });

describe('toolCallsOf', () => {
  it('lists answered MCP calls only, with the path when it is a string', () => {
    const steps = [
      { content: [{ type: 'text' }, call('1', 'mcp__reports__read', { path: 'atlas/x.md' }), result('1')] },
      { content: [call('2', 'WebSearch', { query: 'q' }), result('2'), call('3', 'mcp__reports__search', { path: 3 }), result('3'), call('4', 'mcp__s1__t', null), result('4')] },
    ];
    expect(toolCallsOf(steps)).toEqual([{ name: 'mcp__reports__read', path: 'atlas/x.md' }, { name: 'mcp__reports__search' }, { name: 'mcp__s1__t' }]);
  });
  it('does not count a call that errored or has no result', () => {
    const steps = [{ content: [call('1', 'mcp__reports__read', {}), failed('1'), call('2', 'mcp__beta__x', {}), call('3', 'mcp__reports__list', {}), result('3')] }];
    expect(toolCallsOf(steps)).toEqual([{ name: 'mcp__reports__list' }]);
  });
  it('pairs a result with its call across steps', () => {
    expect(toolCallsOf([{ content: [call('1', 'mcp__reports__read', {})] }, { content: [result('1')] }])).toEqual([{ name: 'mcp__reports__read' }]);
  });
  it('reads search result paths', () => {
    const output = JSON.stringify({ matches: [{ path: 'atlas/a.md', line: 1, text: 'x' }], next: null, timedOut: false });
    const steps = [{ content: [call('1', 'mcp__reports__search', { query: 'q' }), { type: 'tool-result', toolCallId: '1', output }] }];
    expect(toolCallsOf(steps)).toEqual([{ name: 'mcp__reports__search', resultPaths: ['atlas/a.md'] }]);
  });
  it('gives no resultPaths when a search output is not JSON', () => {
    const steps = [{ content: [call('1', 'mcp__reports__search', {}), { type: 'tool-result', toolCallId: '1', output: 'not json' }] }];
    expect(toolCallsOf(steps)).toEqual([{ name: 'mcp__reports__search' }]);
  });
});

describe('toolCallsOf with the provider\'s object output', () => {
  const run = (output: unknown) => toolCallsOf([{ content: [call('1', 'mcp__reports__search', { query: 'q' }), { type: 'tool-result', toolCallId: '1', output }] }]);
  it('reads search paths from an object', () => {
    expect(run({ matches: [{ path: 'atlas/a.md' }, { path: 3 }, { path: 'x/b.md' }], next: null })).toEqual([{ name: 'mcp__reports__search', resultPaths: ['atlas/a.md', 'x/b.md'] }]);
  });
  it('gives none for a truncated string, null, a number or non-array matches, and never throws', () => {
    for (const o of ['{"matches":[...[truncated 9 chars]', null, 7, { matches: 'x' }, { matches: {} }]) expect(run(o)).toEqual([{ name: 'mcp__reports__search' }]);
  });
});

describe('foldersOf', () => {
  it('lists first segments once, in first-seen order, only those included', () => {
    expect(foldersOf(['reports/atlas/a.md', 'reports/x/b.md', 'reports/atlas/c.md', 'reports/[hidden]/d.md', 'reports/job-hunt/e.md'], ['reports/atlas', 'reports/job-hunt'])).toEqual(['reports/atlas', 'reports/job-hunt']);
  });
  it('I7: the first two segments, same folder name in two roots kept apart, only included pairs', () => {
    expect(foldersOf(['reports/scrivener/a.md', 'cents/scrivener/b.md', 'reports/scrivener/c.md', 'reports/atlas/d.md', 'reports/x.md', 'scrivener/e.md'], ['reports/scrivener', 'reports/atlas']))
      .toEqual(['reports/scrivener', 'reports/atlas']);
  });
});
