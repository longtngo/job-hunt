import { renderHook } from '@testing-library/react';
import type { JobResumeRow } from '@jh/shared';
import { spoken } from '../../test/toasts';
import { useResumeNews } from './useResumeNews';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const row = (jobId: number, state: JobResumeRow['state'], at = 'a'): JobResumeRow => ({ jobId, company: `Co${jobId}`, title: 'Engineer', state, at, outdated: null });
const said = () => spoken.getHistory().map((m) => m.title);
afterEach(() => { document.body.innerHTML = ''; });

const start = (first: JobResumeRow[] | undefined, reviewing: number | null = null) => {
  const review = vi.fn(), show = vi.fn();
  const hook = renderHook(({ rows }) => useResumeNews(rows, reviewing, review, show), { initialProps: { rows: first } });
  return { review, show, next: (rows: JobResumeRow[]) => hook.rerender({ rows }) };
};

describe('useResumeNews', () => {
  it('says each landing once, with its button; a run still going and what was there at the first read say nothing', () => {
    const before = spoken.getHistory().length;
    const { review, show, next } = start(undefined);
    next([row(1, 'making'), row(2, 'making'), row(3, 'making'), row(4, 'draft'), row(5, 'failed')]);
    expect(said().slice(before)).toEqual([]);
    next([row(1, 'draft'), row(2, 'failed'), row(3, 'making'), row(4, 'draft'), row(5, 'failed')]);
    next([row(1, 'draft', 'b'), row(2, 'failed'), row(3, 'making'), row(4, 'draft'), row(5, 'failed')]);
    expect(said().slice(before)).toEqual(['Resume for Co1 is ready.', 'The resume for Co2 was not made.']);
    const [ready, failed] = spoken.getHistory().slice(before).map((m) => m.action!);
    expect([ready.label, failed.label]).toEqual(['Review', 'Show']);
    ready.onClick();
    failed.onClick();
    expect([review.mock.calls, show.mock.calls]).toEqual([[[1]], [[2]]]);
  });

  it('names the job where the post names no company', () => {
    const before = spoken.getHistory().length;
    const { next } = start([]);
    next([{ ...row(1, 'draft'), company: 'Client not named' }]);
    expect(said().slice(before)).toEqual(['Resume for Engineer is ready.']);
  });

  it('says a run that was over before the list saw it, and a second failure; an Undo or Edit is no news', () => {
    const before = spoken.getHistory().length;
    const { next } = start([row(2, 'failed'), row(3, 'approved')]);
    next([row(1, 'draft'), row(2, 'failed', 'b'), row(3, 'draft', 'b')]);
    expect(said().slice(before)).toEqual(['Resume for Co1 is ready.', 'The resume for Co2 was not made.']);
  });

  it('says nothing of the job whose window or Resume tab is on screen; a tab out of sight does not count', () => {
    document.body.innerHTML = '<div data-resume-of="2"></div><div hidden><div data-resume-of="3"></div></div>';
    const before = spoken.getHistory().length;
    const { next } = start([row(1, 'making'), row(2, 'making'), row(3, 'making')], 1);
    next([row(1, 'draft'), row(2, 'draft'), row(3, 'draft')]);
    expect(said().slice(before)).toEqual(['Resume for Co3 is ready.']);
  });
});
