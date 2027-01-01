import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ToolCall } from '@jh/shared';
import { WorkLog, Working } from './WorkLog';

let n = 0;
const call = (source: string, tool: string, o: Partial<ToolCall> = {}): ToolCall => ({
  id: `c${n++}`, source, sourceName: source === 'web' ? 'Web search' : 'Reports', tool, arg: 'atlas/x.md', status: 'done', ms: 400, ...o,
});
const CALLSBOTH = [call('reports', 'search'), call('reports', 'search'), call('reports', 'read'), call('reports', 'read'), call('web', 'search')];
const SUMMARY = 'Searched your context folders twice, read 2 files, and searched the web once';

describe('WorkLog', () => {
  it('one call renders as its row, the path in code', () => {
    const { container } = render(<WorkLog calls={[call('reports', 'read')]} />);
    expect(screen.getByRole('button', { name: /^Read atlas\/x\.md/ })).toBeTruthy();
    expect(container.querySelector('code')?.textContent).toBe('atlas/x.md');
  });

  it('two or more collapse to the summary, with no list until clicked', () => {
    render(<WorkLog calls={CALLSBOTH} />);
    const head = screen.getByRole('button', { name: new RegExp(SUMMARY) });
    expect(screen.queryByRole('region', { name: 'Tool calls' })).toBeNull();
    fireEvent.click(head);
    expect(screen.getByRole('region', { name: 'Tool calls' })).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1 + CALLSBOTH.length);
  });

  it('the list scrolls', () => {
    render(<WorkLog calls={CALLSBOTH} />);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(SUMMARY) }));
    const list = screen.getByRole('region', { name: 'Tool calls' });
    expect(list.className).toContain('max-h-[18rem]');
    expect(list.className).toContain('overflow-auto');
  });

  it('a failed row has its reason on a second line and a cross; opened, the reason shows once', () => {
    const failed = call('reports', 'read', { status: 'failed', reason: { code: 'timeout', n: 30 } });
    render(<WorkLog calls={[failed]} />);
    const why = 'Your context folders gave no answer in 30 s.';
    expect(screen.getAllByText(why)).toHaveLength(1);
    expect(screen.getByLabelText('Failed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Failed to read/ }));
    expect(screen.getAllByText(why)).toHaveLength(1); // the detail's copy; the row's own line is hidden
    expect(screen.getByText(/Context folders · Read-only · tool read/)).toBeTruthy();
  });

  it('a denied row shows the stop sign and no cross', () => {
    render(<WorkLog calls={[call('reports', 'read', { status: 'denied', ms: null })]} />);
    expect(screen.queryByLabelText('Failed')).toBeNull();
    expect(screen.getByRole('button', { name: /Didn't read/ }).querySelector('svg.lucide-ban')).toBeTruthy();
  });

  it('live: the current verb shines, with the count of calls before it and a spinner', () => {
    const calls = [call('reports', 'read'), call('web', 'search', { status: 'running', ms: null })];
    render(<WorkLog calls={calls} live />);
    expect(screen.getByText(/Searching the web for/).closest('.live-tool-shine')).toBeTruthy();
    expect(screen.getByText('1 done')).toBeTruthy();
    expect(screen.getByLabelText('Running')).toBeTruthy();
  });

  it('live: a failed call before the current one is not counted done', () => {
    const calls = [call('reports', 'read', { status: 'failed', ms: 10 }), call('reports', 'read'), call('web', 'search', { status: 'running', ms: null })];
    render(<WorkLog calls={calls} live />);
    expect(screen.getByText('1 done')).toBeTruthy();
  });

  it('live with one running call counts none done', () => {
    render(<WorkLog calls={[call('web', 'search', { status: 'running', ms: null })]} live />);
    expect(screen.queryByText(/done/)).toBeNull();
  });

  it('the status says what the answer is doing and ticks once a second from startedAt', () => {
    vi.useFakeTimers();
    try {
      render(<Working startedAt={Date.now()} label="Thinking" />);
      expect(screen.getByText('Thinking').parentElement!.textContent).toBe('Thinking, 0s');
      act(() => { vi.advanceTimersByTime(3000); });
      expect(screen.getByText('Thinking').parentElement!.textContent).toBe('Thinking, 3s');
    } finally { vi.useRealTimers(); }
  });
});
