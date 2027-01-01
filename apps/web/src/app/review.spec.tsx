import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { useContext } from 'react';
import type { JobResumeView, JobSummary } from '@jh/shared';
import { OpenJobReview } from '@/features/resumes/open-review';
import { toast } from '@/lib/messages';
import { COMPACT } from '@/lib/use-compact';
import { detail, noLearning, skillsData, testQueryClient } from '../test/fixtures';
import { server } from '../test/setup';
import App from './app';

// Task 8 and 9 open the window by the context from their own pages: stood in for by a button where the Resumes page is.
vi.mock('@/features/resumes/ResumesPage', () => ({ ResumesPage: () => <Opener /> }));
function Opener() {
  const open = useContext(OpenJobReview);
  return <button type="button" onClick={() => open(1)}>Review resume</button>;
}

const job = (id: number) => ({
  id, url: `https://x.test/${id}`, status: 'ingested', outcome: null, company: `Co${id}`, companySource: 'post', via: [], title: 'Engineer',
  workMode: 'Remote', location: null, salary: null, salaryShort: null, techs: ['Go'], score: 7, stale: false, unscored: false, dealbreakerHit: false,
  statusChangedAt: '2026-11-01', roundCount: 0, why: null, archived: false, isNew: false, movedBack: false, snoozedFrom: null, snoozeUntil: null, wokeAt: null, byHand: false, ratedByYou: 0, scoreYours: false, researchSkipped: null, duplicateOf: null, similarApplied: null, matchFailed: false, matchedBy: null, applyAgain: false, copyBlock: false, blockedBy: null, followUpOn: null, followUpReason: null, hasChat: false, stopped: false,
}) as JobSummary;
const VIEW: JobResumeView = {
  jobId: 1, company: 'Quietloom', title: 'Staff Engineer', state: 'draft', error: null, cannot: null, edited: false, approved: null, sent: null, same: null, undo: null,
  review: { state: 'ready', updatedAt: 7, hash: 'h1', contact: null, jobs: [], lists: [], ids: {}, gaps: [], doc: { v: 1, sections: [] }, draft: { terms: [], changes: [], missing: [], jobs: 1, removed: 0 } },
};
const career = (on: boolean) => http.get('*/api/career', () => HttpResponse.json({ on, state: 'none', error: null, reading: [], resume: null, linkedin: null, questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 }));

beforeEach(() => {
  let now = VIEW;
  server.use(
    career(true),
    http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, rejected: [], line: 5, jobs: [job(1), job(2)] })),
    http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id)))),
    http.get('*/api/skills', () => HttpResponse.json(skillsData())),
    http.get('*/api/profile', () => HttpResponse.json({ preferences: {}, resumeFile: null, resumeImportedAt: null, version: 1, staleCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, apply: {}, applyStop: 'unsure', applyReviewAt: 'page', applyKeepOpenMin: 10, toolCalls: 8 })),
    http.get('*/api/learning', () => HttpResponse.json(noLearning)),
    http.get('*/api/apply/answers', () => HttpResponse.json([])),
    http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
    http.get('*/api/activity', () => HttpResponse.json({ events: [] })),
    http.get('*/api/resumes/general', () => HttpResponse.json({ state: 'ready', approvedAt: null })),
    http.get('*/api/resumes/jobs', () => HttpResponse.json([])),
    http.get('*/api/resumes/jobs/1', () => HttpResponse.json(now)),
    http.post('*/api/resumes/jobs/1/approve', () => { now = { ...VIEW, state: 'approved', review: null, undo: { was: 'approve', at: 1 } }; return HttpResponse.json(now); }),
    http.post('*/api/resumes/jobs/1/undo', () => { now = VIEW; return HttpResponse.json(now); }),
  );
});

const renderAt = (url: string) => {
  window.history.replaceState(null, '', url);
  return render(<QueryClientProvider client={testQueryClient()}><App /></QueryClientProvider>);
};
const window_ = () => screen.queryByRole('region', { name: 'Resume for Quietloom' });
const press = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 50)); });

describe('the job’s review window over the app', () => {
  it('a reload on its address opens it over an app out of reach; Back takes the address back', async () => {
    renderAt('/?tab=resumes&review=1');
    expect(await screen.findByRole('region', { name: 'Resume for Quietloom' })).toBeTruthy();
    const under = screen.getByRole('button', { name: 'Review resume', hidden: true });
    expect(under.closest('[inert]')).toBeTruthy();
    await press(screen.getByRole('button', { name: 'Back to Resumes' }));
    await waitFor(() => expect(window_()).toBeNull());
    expect(window.location.search).toBe('?tab=resumes');
    expect(under.closest('[inert]')).toBeNull();
  });

  it('after a reload, Back to the job lands on its Resume tab', async () => {
    renderAt('/?job=1&review=1');
    await press(await screen.findByRole('button', { name: 'Back to Quietloom' }));
    await waitFor(() => expect(window_()).toBeNull());
    expect(screen.getByRole('tab', { name: /^Resume$/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('a reload on a review over the Resumes tab leaves that job to open on Why later', async () => {
    renderAt('/?tab=resumes&review=1');
    await press(await screen.findByRole('button', { name: 'Back to Resumes' }));
    await waitFor(() => expect(window_()).toBeNull());
    await act(async () => { window.history.pushState(null, '', '/?job=1'); window.dispatchEvent(new PopStateEvent('popstate')); });
    expect((await screen.findByRole('tab', { name: /^Why/ })).getAttribute('aria-selected')).toBe('true');
  });

  it('opened from a page it is a new entry: the browser’s Back closes it, and the focus returns to what opened it', async () => {
    renderAt('/?tab=resumes');
    const opener = await screen.findByRole('button', { name: 'Review resume' });
    opener.focus();
    await press(opener);
    await screen.findByRole('region', { name: 'Resume for Quietloom' });
    expect(window.location.search).toBe('?tab=resumes&review=1');
    expect(screen.getByRole('button', { name: 'Back to Resumes' })).toBeTruthy();
    await act(async () => { window.history.back(); });
    await waitFor(() => expect(window_()).toBeNull());
    expect(window.location.search).toBe('?tab=resumes');
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('its own Back goes back over the entry it made, and adds none', async () => {
    renderAt('/?tab=resumes');
    await press(await screen.findByRole('button', { name: 'Review resume' }));
    await screen.findByRole('region', { name: 'Resume for Quietloom' });
    const back = vi.spyOn(window.history, 'back');
    await press(screen.getByRole('button', { name: 'Back to Resumes' }));
    expect(back).toHaveBeenCalledTimes(1);
    back.mockRestore();
    await waitFor(() => expect(window.location.search).toBe('?tab=resumes'));
  });

  it('Approve closes it with the message on screen, whose Undo opens it again', async () => {
    renderAt('/?job=1&review=1');
    await screen.findByRole('region', { name: 'Resume for Quietloom' });
    expect(screen.getByRole('button', { name: 'Back to Quietloom' })).toBeTruthy();
    await screen.findByRole('article', { name: 'Draft resume' });
    await press(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(window_()).toBeNull());
    expect(window.location.search).toBe('?job=1');
    await press(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByRole('region', { name: 'Resume for Quietloom' })).toBeTruthy();
    expect(window.location.search).toBe('?job=1&review=1');
  });

  it('a message is drawn once, by the window', async () => {
    renderAt('/?job=1&review=1');
    await screen.findByRole('article', { name: 'Draft resume' });
    await act(async () => { toast('Said once.'); });
    const bars = [...document.querySelectorAll('[data-message-bar]')];
    expect(bars).toHaveLength(1);
    expect(bars[0].closest('[inert]')).toBeNull();
  });

  it('on a phone the chat or the run page under it draws no second message bar', async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    server.use(http.get('*/api/apply/runs/:id', () => HttpResponse.json({ id: 5, jobId: 1, company: 'Co1', title: 'Engineer', score: 7, state: 'running', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: '2026-11-28T10:00:00.000Z', endedAt: null, jobBack: false, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1, appliedBefore: null, savedResume: null, pageUrl: null, reopenOf: null, opening: false, startBlock: null })), http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })), http.get('*/api/jobs/:id/chat', () => new Promise<never>(() => undefined)));
    try {
      for (const url of ['/?job=1&chat=1&review=1', '/?tab=applying&run=5&review=1']) {
        renderAt(url);
        await screen.findByText('Staff Engineer');
        await act(async () => { toast('Said once.'); });
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        expect([url, document.querySelectorAll('[data-message-bar]').length]).toEqual([url, 1]);
        cleanup();
        toast.dismiss();
      }
    } finally { window.matchMedia = real; }
  });

  it('the job under it takes no Escape and no shortcut', async () => {
    // An applied job beside the Board: one that Escape would close.
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, rejected: [], line: 5, jobs: [{ ...job(1), status: 'applied' }] })), http.get('*/api/jobs/:id', () => HttpResponse.json({ ...detail(1), status: 'applied' })));
    renderAt('/?tab=board&job=1&review=1');
    await screen.findByRole('article', { name: 'Draft resume' });
    await screen.findByRole('region', { name: 'Open job', hidden: true });
    await act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }); });
    await settle();
    expect(window.location.search).toBe('?tab=board&job=1&review=1');
  });

  it('with Optimized resumes off the address drops it', async () => {
    server.use(career(false), http.get('*/api/resumes/jobs/1', () => new Promise<never>(() => undefined)));
    renderAt('/?job=1&review=1');
    await waitFor(() => expect(window.location.search).toBe('?job=1'));
    expect(screen.queryByRole('region', { name: /^Resume/ })).toBeNull();
  });

  it('a change of page under way (Open that job) leaves the window for the other job', async () => {
    server.use(http.get('*/api/resumes/jobs/1', () => HttpResponse.json({ ...VIEW, same: { jobId: 2, title: 'Editor', at: '2026-12-12T12:00:00.000Z', more: 0 } })));
    renderAt('/?job=1&review=1');
    await press(await screen.findByRole('button', { name: 'Open that job' }));
    await waitFor(() => expect(window.location.search).toBe('?job=2'));
    expect(window_()).toBeNull();
  });
});
