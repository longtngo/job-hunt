import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { JobResumeRow, JobResumeView, JobSummary } from '@jh/shared';
import { detail, job, noLearning, skillsData, testQueryClient } from '../test/fixtures';
import { COMPACT } from '@/lib/use-compact';
import { server } from '../test/setup';
import App from './app';

const JOB_RESUMES = ['resumes', 'jobs'];
const row = (jobId: number, state: JobResumeRow['state']): JobResumeRow => ({ jobId, company: `Co${jobId}`, title: 'Engineer', state, at: '2026-12-31T10:00:00.000Z', outdated: null });
const viewOf = (jobId: number): JobResumeView => ({ jobId, company: `Co${jobId}`, title: 'Engineer', state: 'failed', error: 'Stopped by a restart.', cannot: null, review: null, edited: false, approved: null, sent: null, same: null, undo: null });
let rows: JobResumeRow[];
let on: boolean;

beforeEach(() => {
  on = true;
  rows = [row(1, 'draft'), row(2, 'making')];
  server.use(
    http.get('*/api/career', () => HttpResponse.json({ on, state: 'none', error: null, reading: [], resume: null, linkedin: null, questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 })),
    http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, rejected: [], line: 5, jobs: [1, 2].map((id) => job(id) as JobSummary) })),
    http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id)))),
    http.get('*/api/skills', () => HttpResponse.json(skillsData())),
    http.get('*/api/profile', () => HttpResponse.json({ preferences: {}, resumeFile: null, resumeImportedAt: null, version: 1, staleCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, apply: {}, applyStop: 'unsure', applyReviewAt: 'page', applyKeepOpenMin: 10, toolCalls: 8 })),
    http.get('*/api/learning', () => HttpResponse.json(noLearning)),
    http.get('*/api/apply/answers', () => HttpResponse.json([])),
    http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
    http.get('*/api/activity', () => HttpResponse.json({ events: [] })),
    http.get('*/api/resumes/general', () => HttpResponse.json({ state: 'ready', approvedAt: null })),
    http.get('*/api/resumes/jobs', () => HttpResponse.json(rows)),
    http.get('*/api/resumes/jobs/:id', ({ params }) => HttpResponse.json(viewOf(Number(params.id)))),
  );
});

const renderAt = (url: string) => {
  window.history.replaceState(null, '', url);
  const qc = testQueryClient();
  render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
  /** The list read again, as its own poll does. */
  return { read: (next: JobResumeRow[]) => { rows = next; return act(async () => { await qc.invalidateQueries({ queryKey: JOB_RESUMES, exact: true }); }); } };
};
const press = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };

describe('A job’s resume in the app', () => {
  it('the Resumes tab counts what waits; a run that fails says so, and Show opens that job’s Resume tab', async () => {
    const { read } = renderAt('/?job=1');
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Resumes/ }).textContent).toBe('Resumes 1 to review'));
    expect(screen.getByRole('tab', { name: 'Resume' })).toBeTruthy();
    await read([row(1, 'draft'), row(2, 'failed')]);
    const bar = () => within(document.querySelector<HTMLElement>('[data-message-bar]')!);
    await waitFor(() => expect(bar().getByText('The resume for Co2 was not made.')).toBeTruthy());
    await press(bar().getByRole('button', { name: 'Show' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Resume' }).getAttribute('aria-selected')).toBe('true'));
    expect(await screen.findByText('Stopped by a restart.')).toBeTruthy();
    expect(document.querySelector('[data-resume-of="2"]')).toBeTruthy();
  });

  it('a message about the job on screen goes once its Resume tab is opened', async () => {
    rows = [row(1, 'making')];
    const { read } = renderAt('/?job=1');
    await screen.findByRole('tab', { name: 'Resume' });
    await read([row(1, 'failed')]);
    await waitFor(() => expect(document.querySelector('[data-message-bar]')?.textContent).toContain('The resume for Co1 was not made.'));
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Resume' }));
    await waitFor(() => expect(document.querySelector('[data-message-bar]')?.textContent ?? '').not.toContain('was not made'));
  });

  it('on a phone the count is on the bottom bar', async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    try {
      renderAt('/?tab=board');
      await waitFor(() => expect(screen.getByRole('button', { name: /^Resumes/ }).textContent).toBe('Resumes 1 to review'));
    } finally { window.matchMedia = real; }
  });

  it('with Optimized resumes off a job has no Resume tab', async () => {
    on = false;
    renderAt('/?job=1');
    await screen.findByRole('tab', { name: /^Why/ });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.queryByRole('tab', { name: 'Resume' })).toBeNull();
  });

  it('Open job on the Resumes page lands on the job’s Resume tab', async () => {
    rows = [row(2, 'draft')];
    renderAt('/?tab=resumes');
    await press(await screen.findByRole('button', { name: /Co2/ }));
    await press(await screen.findByRole('button', { name: 'Open job' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Resume' }).getAttribute('aria-selected')).toBe('true'));
  });

  it('a career read that ends has the resumes read again', async () => {
    let reads = 0, lists = 0;
    server.use(
      http.get('*/api/career', () => HttpResponse.json({ on: true, state: ++reads < 2 ? 'running' : 'done', error: null, reading: [], resume: null, linkedin: null, questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 })),
      http.get('*/api/resumes/jobs', () => { lists++; return HttpResponse.json(rows); }),
    );
    rows = [row(1, 'draft')];
    renderAt('/?tab=board');
    await waitFor(() => expect([reads > 1, lists]).toEqual([true, 2]), { timeout: 4000 });
  });
});
