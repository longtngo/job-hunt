import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render as rtl, screen, within } from '@testing-library/react';
import type { ApplyRecord, JobDetail } from '@jh/shared';
import { detail, testQueryClient } from '../../test/fixtures';
import { ApplicationSent } from './ApplicationSent';

// The step-log button reads the Apply for me switch, so every render has a client (on unless a test seeds off).
let qc = testQueryClient();
beforeEach(() => { qc = testQueryClient(); });
const render = (ui: React.ReactElement) => rtl(ui, { wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider> });

// Local 10:47 on Nov 28, so the stamp reads the same in any time zone.
const AT = new Date(2026, 10, 28, 10, 47).toISOString();
const record = (o: Partial<ApplyRecord> = {}): ApplyRecord => ({
  host: 'job-boards.greenhouse.io', pages: 3, answered: 2, tookControl: 1, confirmation: 'Thank you for applying!', sent: [],
  fields: [
    { page: 1, label: 'Email', value: 'alex@example.com', source: 'profile' },
    { page: 2, label: 'What are your salary expectations?', value: '$195,000 base', source: 'asked' },
    { page: 2, label: 'Social security number', value: '(hidden)', source: 'typed' },
    { page: 3, label: 'Gender', value: 'Decline to self-identify', source: 'guess' },
  ],
  ...o,
});
const job = (r: ApplyRecord | null): JobDetail => detail(7, r ? { applyRecord: { runId: 42, at: AT, record: r } } : {});

describe('ApplicationSent', () => {
  it('reads the line, the stamp, the screenshot, the table by page and the record link', () => {
    render(<ApplicationSent d={job(record())} onOpenRun={vi.fn()} />);
    const s = screen.getByRole('region', { name: 'Application sent by the agent' });
    within(s).getByText('Nov 28, 10:47 AM');
    within(s).getByText('Sent to job-boards.greenhouse.io · 3 pages · 4 fields · you answered 2, took control once');
    expect(within(s).getByRole<HTMLImageElement>('img', { name: 'Final page' }).getAttribute('src')).toBe('/api/apply/runs/42/screenshot');
    within(s).getByText('Final page, 10:47 AM');
    expect(within(s).getByRole('link', { name: 'Download the record (JSON)' }).getAttribute('href')).toBe('/api/apply/runs/42/record');
    const p2 = within(s).getByRole('region', { name: 'Page 2' });
    within(p2).getByText('$195,000 base');
    within(p2).getByText('you, this run');
    within(p2).getByText('(hidden)');
    expect(within(p2).queryByText('alex@example.com')).toBeNull();
    within(within(s).getByRole('region', { name: 'Page 1' })).getByText('your profile');
    within(within(s).getByRole('region', { name: 'Page 3' })).getByText('check');
  });

  it('counts took control in times, leaves it out at 0, and singular for one page and field', () => {
    const { rerender } = render(<ApplicationSent d={job(record({ tookControl: 3 }))} onOpenRun={vi.fn()} />);
    screen.getByText('Sent to job-boards.greenhouse.io · 3 pages · 4 fields · you answered 2, took control 3 times');
    rerender(<ApplicationSent d={job(record({ tookControl: 0, pages: 1, answered: 0, fields: [{ page: 1, label: 'Email', value: 'a@b.c', source: 'profile' }] }))} onOpenRun={vi.fn()} />);
    screen.getByText('Sent to job-boards.greenhouse.io · 1 page · 1 field · you answered 0');
  });

  it('shows nothing without applyRecord', () => {
    const { container } = render(<ApplicationSent d={job(null)} onOpenRun={vi.fn()} />);
    expect(container.innerHTML).toBe('');
  });

  it("Open the run's step log opens the run", () => {
    const onOpenRun = vi.fn();
    render(<ApplicationSent d={job(record())} onOpenRun={onOpenRun} />);
    fireEvent.click(screen.getByRole('button', { name: "Open the run's step log" }));
    expect(onOpenRun).toHaveBeenCalledWith(42, 7);
  });

  it('Apply for me off: the step-log button is gone, the rest of the record stays', () => {
    qc.setQueryData(['apply'], { now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled: false });
    render(<ApplicationSent d={job(record())} onOpenRun={vi.fn()} />);
    expect(screen.queryByRole('button', { name: "Open the run's step log" })).toBeNull();
    screen.getByRole('link', { name: 'Download the record (JSON)' });
    screen.getByRole('region', { name: 'Application sent by the agent' });
  });

  it('a run with no screenshot (the route 404s) drops the image and its stamp', () => {
    render(<ApplicationSent d={job(record())} onOpenRun={vi.fn()} />);
    fireEvent.error(screen.getByRole('img', { name: 'Final page' }));
    expect(screen.queryByRole('img', { name: 'Final page' })).toBeNull();
    expect(screen.queryByText('Final page, 10:47 AM')).toBeNull();
  });

  it('renders the API\'s normalized output for a wrong-shaped stored record without throwing', () => {
    render(<ApplicationSent d={job({ host: '', pages: 1, fields: [], answered: 0, tookControl: 0, confirmation: null, sent: [] })} onOpenRun={vi.fn()} />);
    screen.getByRole('region', { name: 'Application sent by the agent' });
  });
});
