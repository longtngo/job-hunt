import { toolCallsOf } from './tool-calls';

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
});
