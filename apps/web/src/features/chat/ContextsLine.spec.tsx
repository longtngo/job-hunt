import { fireEvent, render, screen } from '@testing-library/react';
import type { ChatSource } from '@jh/shared';
import { detail } from '../../test/fixtures';
import { ContextsLine } from './ContextsLine';

const job = detail(1, { title: 'Senior Engineer', score: 7, companyResearch: { research: { facts: [{ key: 'k', value: 'v', asOf: null, sources: [] }] } } as never });
const show = (sources: ChatSource[], over: Partial<Parameters<typeof ContextsLine>[0]> = {}) => {
  const onAdd = vi.fn(); const onManage = vi.fn();
  render(<ContextsLine job={job} resumeFile="cv.pdf" sources={sources} earlier={[]} onAdd={onAdd} onManage={onManage} {...over} />);
  return { onAdd, onManage, head: () => screen.getByRole('button', { name: /^Uses the post/ }) };
};

describe('ContextsLine', () => {
  it('counts contexts, and an unavailable source still counts and shows its sentence', () => {
    const { head } = show([{ key: 'reports', name: 'Reports', scope: ['reports/atlas', 'reports/notes', 'cents/essays'] }, { key: 'web', name: 'GitHub', scope: [], why: 'test-failed' }]);
    expect(head().textContent).toBe('Uses the post, research, your resume and 4 more');
    expect(head().getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(head());
    expect(head().getAttribute('aria-expanded')).toBe('true');
    for (const t of ['3 folders in 2 context folders', 'reports (2): atlas, notes', 'cents (1): essays']) expect(screen.getByText(t)).toBeTruthy();
    expect(screen.getByText('Its last test failed. Test it in Settings → Chat and AI tools.')).toBeTruthy();
    expect([screen.getAllByText('Read-only').length, screen.getAllByText('MCP server').length]).toEqual([1, 1]);
    expect(screen.getByText('Used when the post and research do not answer')).toBeTruthy();
    expect(screen.queryByText(/Your context folders are not used here/)).toBeNull();
  });
  it('a refused context folder says so, not that a test failed', () => {
    const { head } = show([{ key: 'reports', name: 'Reports', scope: ['reports/atlas'], why: 'refused' }]);
    fireEvent.click(head());
    expect(screen.getByText("A context folder can't be used. Fix it in Settings → Chat and AI tools.")).toBeTruthy();
    expect(screen.queryByText(/last test failed/)).toBeNull();
  });
  it('F5: a root with nothing ticked is listed with (0), and counts in the context folders total', () => {
    const { head } = show([{ key: 'reports', name: 'Reports', scope: ['reports/atlas'], roots: ['reports', 'cents', 'notes'] }]);
    fireEvent.click(head());
    for (const t of ['1 folder in 3 context folders', 'reports (1): atlas', 'cents (0)', 'notes (0)']) expect(screen.getByText(t)).toBeTruthy();
  });
  it('F7: context folders are listed in first-seen order, not sorted', () => {
    const { head } = show([{ key: 'reports', name: 'Reports', scope: ['zeta/a', 'alpha/b', 'zeta/c'] }]);
    fireEvent.click(head());
    const lines = [...screen.getByText(/folders in 2 context folders/).querySelectorAll('span')].map((l) => l.textContent);
    expect(lines).toEqual(['zeta (2): a, c', 'alpha (1): b']);
  });
  it('F5+F7: roots with nothing ticked keep their stored place among the others', () => {
    const { head } = show([{ key: 'reports', name: 'Reports', scope: ['zeta/a'], roots: ['zeta', 'beta', 'alpha'] }]);
    fireEvent.click(head());
    expect([...screen.getByText(/in 3 context folders/).querySelectorAll('span')].map((l) => l.textContent)).toEqual(['zeta (1): a', 'beta (0)', 'alpha (0)']);
  });
  it('groups roots named like prototype keys', () => {
    const { head } = show([{ key: 'reports', name: 'Reports', scope: ['constructor/a', '__proto__/b', 'constructor/c'] }]);
    fireEvent.click(head());
    expect(screen.getByText('constructor (2): a, c')).toBeTruthy();
    expect(screen.getByText('__proto__ (1): b')).toBeTruthy();
  });
  it('no reports hint', () => {
    const { head } = show([]);
    fireEvent.click(head());
    expect(screen.getByText('Your context folders are not used here. Switch on Chat for Context folders in Settings → Chat and AI tools.')).toBeTruthy();
  });
  it('the other two sentences, custom tool names, and the two footer links', () => {
    const { head, onAdd, onManage } = show([{ key: 'reports', name: 'Reports', scope: [], why: 'off' }, { key: 'c', name: 'GitHub', scope: ['search_issues', 'get_issue'] }, { key: 'd', name: 'Other', scope: [], why: 'custom-off' }]);
    fireEvent.click(head());
    for (const t of ['Off in Settings → Chat and AI tools.', 'search_issues, get_issue', 'Custom servers are turned off on this server.']) expect(screen.getByText(t)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Add a source…/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage in Settings → Chat and AI tools' }));
    expect([onAdd.mock.calls.length, onManage.mock.calls.length]).toEqual([1, 1]);
  });
  it('Your notes: a row (counted, no detail) only when the job has notes', () => {
    const { head } = show([], { job: { ...job, notes: 'call Sam' } });
    expect(head().textContent).toBe('Uses the post, research, your resume and 3 more');
    fireEvent.click(head());
    expect(screen.getByText('Your notes')).toBeTruthy();
  });
  it('earlier applications: one counted row, a line per run, the date alone when the title is unknown, the year only when not this one', () => {
    const y = new Date().getFullYear();
    const { head } = show([], { earlier: [{ title: 'Staff Engineer', at: new Date(y, 0, 20, 12).toISOString() }, { title: '', at: new Date(y - 1, 10, 2, 12).toISOString() }] });
    expect(head().textContent).toBe('Uses the post, research, your resume and 3 more');
    fireEvent.click(head());
    const lines = [...screen.getByText('Earlier applications').parentElement!.querySelectorAll(':scope > span > span')].map((l) => l.textContent);
    expect(lines).toEqual(['Staff Engineer, Jan 20', `Nov 2, ${y - 1}`]);
  });
  it('no notes row for blank notes, and it is not counted', () => {
    const { head } = show([], { job: { ...job, notes: '  ' } });
    expect(head().textContent).toBe('Uses the post, research, your resume and 2 more');
    fireEvent.click(head());
    expect(screen.queryByText('Your notes')).toBeNull();
  });
});
