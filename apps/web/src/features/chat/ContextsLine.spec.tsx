import { fireEvent, render, screen } from '@testing-library/react';
import type { ChatSource } from '@jh/shared';
import { detail } from '../../test/fixtures';
import { ContextsLine } from './ContextsLine';

const job = detail(1, { title: 'Senior Engineer', score: 7, companyResearch: { research: { facts: [{ key: 'k', value: 'v', asOf: null, sources: [] }] } } as never });
const show = (sources: ChatSource[], over: Partial<Parameters<typeof ContextsLine>[0]> = {}) => {
  const onAdd = vi.fn(); const onManage = vi.fn();
  render(<ContextsLine job={job} resumeFile="cv.pdf" sources={sources} onAdd={onAdd} onManage={onManage} {...over} />);
  return { onAdd, onManage, head: () => screen.getByRole('button', { name: /contexts available/ }) };
};

describe('ContextsLine', () => {
  it('counts contexts, and an unavailable source still counts and shows its sentence', () => {
    const { head } = show([{ key: 'reports', name: 'Reports', scope: ['atlas', 'notes'] }, { key: 'web', name: 'GitHub', scope: [], why: 'test-failed' }]);
    expect(head().textContent).toContain('▸');
    expect(head().textContent).toContain('7 contexts available');
    expect(head().getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(head());
    expect(head().textContent).toContain('▾');
    expect(screen.getByText('2 folders: atlas, notes')).toBeTruthy();
    expect(screen.getByText('Its last test failed. Test it in Settings → AI tools.')).toBeTruthy();
    expect(screen.getAllByText('MCP server')).toHaveLength(2);
    expect(screen.getByText('Used when the post and research do not answer')).toBeTruthy();
    expect(screen.queryByText(/Your reports are not used here/)).toBeNull();
  });
  it('no reports hint', () => {
    const { head } = show([]);
    fireEvent.click(head());
    expect(screen.getByText('Your reports are not used here. Tick Side chat for Reports in Settings → AI tools.')).toBeTruthy();
  });
  it('the other two sentences, custom tool names, and the two footer links', () => {
    const { head, onAdd, onManage } = show([{ key: 'reports', name: 'Reports', scope: [], why: 'off' }, { key: 'c', name: 'GitHub', scope: ['search_issues', 'get_issue'] }, { key: 'd', name: 'Other', scope: [], why: 'custom-off' }]);
    fireEvent.click(head());
    for (const t of ['Off in Settings → AI tools.', 'search_issues, get_issue', 'Custom servers are turned off on this server.']) expect(screen.getByText(t)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Add a source…/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage in Settings → AI tools' }));
    expect([onAdd.mock.calls.length, onManage.mock.calls.length]).toEqual([1, 1]);
  });
  it('Your notes: a row (counted, no detail) only when the job has notes', () => {
    const { head } = show([], { job: { ...job, notes: 'call Sam' } });
    expect(head().textContent).toContain('6 contexts available');
    fireEvent.click(head());
    expect(screen.getByText('Your notes')).toBeTruthy();
  });
  it('no notes row for blank notes, and it is not counted', () => {
    const { head } = show([], { job: { ...job, notes: '  ' } });
    expect(head().textContent).toContain('5 contexts available');
    fireEvent.click(head());
    expect(screen.queryByText('Your notes')).toBeNull();
  });
});
