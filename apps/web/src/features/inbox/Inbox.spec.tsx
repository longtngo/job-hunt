import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { copy } from '@jh/shared';
import { server } from '../../test/setup';
import { job, renderWithClient } from '../../test/fixtures';
import { Toaster } from '@/components/ui/sonner';
import { Inbox } from './Inbox';

const noop = () => undefined;
const view = (jobs: ReturnType<typeof job>[], p: Partial<React.ComponentProps<typeof Inbox>> = {}) =>
  renderWithClient(<Inbox jobs={jobs} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} {...p} />);
const calls: { method: string; url: string; body: unknown }[] = [];
const record = (method: string) => async ({ request }: { request: Request }) => {
  calls.push({ method, url: new URL(request.url).pathname, body: await request.json() });
  return new HttpResponse(null, { status: 200 });
};
beforeEach(() => {
  calls.length = 0;
  server.use(http.patch('*/api/jobs/:id/status', record('PATCH')), http.post('*/api/jobs/:id/run', record('POST')));
});

describe('Inbox', () => {
  it('lists ingested jobs by score descending', () => {
    view([job(1, { score: 4.1 }), job(2, { score: 8.6 }), job(3, { score: 1.5 })]);
    expect(screen.getAllByRole('article').map((a) => a.textContent?.match(/\d\.\d/)?.[0])).toEqual(['8.6', '4.1', '1.5']);
  });

  it('a null score sorts last (no profile) and renders "-"', () => {
    view([job(1, { score: null }), job(2, { score: 0.5 })]);
    const rows = screen.getAllByRole('article');
    expect(within(rows[0]).getByText('Co2')).toBeTruthy();
    expect(within(rows[1]).getByText('-')).toBeTruthy();
  });

  it('a never-scored job (profile exists) says "Not scored yet", not "set up your profile"; no stale badge', () => {
    view([job(1, { score: null, unscored: true }), job(2, { score: null })]);
    const [a] = screen.getAllByRole('article');
    expect(within(a).getByText('Not scored yet.')).toBeTruthy();
    expect(within(a).queryByText('score stale')).toBeNull();
    expect(within(a).queryByText(/set up your profile/)).toBeNull();
    expect(within(a).getByTestId('score').getAttribute('title')).toBe('Not scored yet');
  });

  it('no profile: a no-score job says "set up your profile" with the "No profile yet" tooltip', () => {
    view([job(2, { score: null })], { noProfile: true });
    const b = screen.getByRole('article');
    expect(within(b).getByText('No score yet: set up your profile.')).toBeTruthy();
    expect(within(b).getByTestId('score').getAttribute('title')).toBe('No profile yet');
  });

  it('no score, a profile exists, not unscored (score run failed or not finished): no set-up text and no "No profile yet" tooltip', () => {
    view([job(1, { score: null })]);
    const a = screen.getByRole('article');
    expect(within(a).queryByText(/set up your profile/)).toBeNull();
    expect(within(a).getByTestId('score').getAttribute('title')).not.toBe('No profile yet');
  });

  it('a null score sorts after 0.0', () => {
    view([job(1, { score: null }), job(2, { score: 0 })]);
    expect(within(screen.getAllByRole('article')[0]).getByText('Co2')).toBeTruthy();
  });

  it('a job with no company yet shows its link (host and path) in place of the name', () => {
    view([job(3, { company: null, title: null, score: null, url: 'https://www.acme.example/jobs/42/?ref=x#top' })]);
    expect(within(screen.getByRole('article')).getByText('acme.example/jobs/42')).toBeTruthy();
  });

  it('I applied PATCHes status applied with no dialog', async () => {
    view([job(5)]);
    fireEvent.click(screen.getByRole('button', { name: 'I applied' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/5/status', body: { status: 'applied' } }]));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('I applied on a job with no company names its link in the toast', async () => {
    renderWithClient(<><Inbox jobs={[job(5, { company: null })]} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /><Toaster /></>);
    fireEvent.click(screen.getByRole('button', { name: 'I applied' }));
    const t = (await screen.findByText('Moved x.test/5 to Applied.')).closest('li') as HTMLElement;
    expect(within(t).getByRole('button', { name: 'Undo' })).toBeTruthy();
  });

  it('Pass asks "Pass on <company>?" with no outcome choice (never Accepted); Cancel sends nothing', async () => {
    view([job(5)]);
    fireEvent.click(screen.getByRole('button', { name: 'Pass' }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByRole('heading', { name: 'Pass on Co5?' })).toBeTruthy();
    expect(within(dlg).queryAllByRole('radio')).toEqual([]);
    expect(within(dlg).queryByText('Accepted')).toBeNull();
    expect(within(dlg).queryByRole('button', { name: 'Move to Done' })).toBeNull();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Keep in Inbox' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
  });

  it('Pass then the dialog\'s Pass PATCHes done + Abandoned + note', async () => {
    view([job(5)]);
    fireEvent.click(screen.getByRole('button', { name: 'Pass' }));
    const dlg = await screen.findByRole('dialog');
    fireEvent.change(within(dlg).getByLabelText('Note (optional)'), { target: { value: 'too far' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Pass' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/5/status', body: { status: 'done', outcome: 'Abandoned', note: 'too far' } }]));
  });

  it('a whitespace-padded note is trimmed; a blank note is not sent', async () => {
    view([job(5)]);
    fireEvent.click(screen.getByRole('button', { name: 'Pass' }));
    fireEvent.change(await screen.findByLabelText('Note (optional)'), { target: { value: '  too far \n' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pass' }));
    await waitFor(() => expect(calls[0]?.body).toEqual({ status: 'done', outcome: 'Abandoned', note: 'too far' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pass' }));
    fireEvent.change(await screen.findByLabelText('Note (optional)'), { target: { value: '   ' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pass' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].body).toEqual({ status: 'done', outcome: 'Abandoned' });
  });

  it('shows the working group with progress text and each waiting copy', () => {
    view([
      job(1, { status: 'initialized', score: null, progress: { step: 2, label: 'Researching company' } }),
      job(2, { status: 'initialized', score: null, progress: { step: 3, label: 'Scoring', waiting: copy.waiting.linkedinPacing(4) } }),
      job(3, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading', waiting: copy.waiting.linkedinLogin } }),
      job(4, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading', waiting: copy.waiting.claudePaused } }),
      job(6, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading', waiting: copy.waiting.linkedinBusy } }),
    ]);
    expect(screen.getByText('Being read and researched (5)')).toBeTruthy();
    expect(screen.getByText('Step 2 of 3: Researching company')).toBeTruthy();
    for (const w of [copy.waiting.linkedinPacing(4), copy.waiting.linkedinLogin, copy.waiting.claudePaused, copy.waiting.linkedinBusy]) expect(screen.getByText(w)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'I applied' })).toBeNull();
  });

  it('only a running step has the progress bar; a queued or paused job says it is waiting without one', () => {
    view([
      job(1, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading the post' } }),
      job(2, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading the post', waiting: copy.waiting.queued.read } }),
      job(3, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading the post', waiting: copy.waiting.claudePaused } }),
    ]);
    const [running, queued, paused] = screen.getAllByRole('article');
    expect(within(running).getByText('Step 1 of 3: Reading the post')).toBeTruthy();
    expect(running.querySelector('i')).not.toBeNull();
    expect(within(queued).getByText('Waiting to read the post')).toBeTruthy();
    expect(within(queued).queryByText(/Step 1 of 3/)).toBeNull();
    expect(queued.querySelector('i')).toBeNull();
    expect(within(paused).getByText(copy.waiting.claudePaused)).toBeTruthy();
    expect(paused.querySelector('i')).toBeNull();
  });

  it('failed jobs sit in their own group before the working group, which holds only jobs with progress', () => {
    view([
      job(1, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' } }),
      job(2, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } }),
      job(3, { status: 'initialized', score: null, progress: { step: 2, label: 'Researching company' } }),
      job(4, { status: 'initialized', score: null, error: { run: 'research', kind: 'ai_quota', message: 'x' } }),
      job(5),
      job(6, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' }, error: { run: 'read', kind: 'removed', message: 'old' } }),
    ]);
    const headings = screen.getAllByText(/^(To decide|Needs your attention \(\d\)|Being read and researched \(\d\))$/).map((h) => h.textContent);
    expect(headings).toEqual(['To decide', 'Needs your attention (2)', 'Being read and researched (3)']);
    expect(screen.getAllByRole('article').map((a) => within(a).getByText(/^Co\d$/).textContent)).toEqual(['Co5', 'Co2', 'Co4', 'Co1', 'Co3', 'Co6']);
  });

  it('an Inbox holding only failed jobs is not "Inbox clear"', () => {
    view([job(2, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } })]);
    expect(screen.queryByText('Inbox clear')).toBeNull();
    expect(screen.getByText('Needs your attention (1)')).toBeTruthy();
  });

  it('no attention group when nothing failed; a queued job with no progress yet stays in the working group', () => {
    view([job(1, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' } }), job(2, { status: 'initialized', score: null })]);
    expect(screen.queryByText(/Needs your attention/)).toBeNull();
    expect(screen.getByText('Being read and researched (2)')).toBeTruthy();
  });

  it('failed row shows the error, Retry runs read, Give PDF or text opens detail', async () => {
    const onOpen = vi.fn();
    view([
      job(7, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: copy.errorMessage('removed', { status: 410 }) } }),
      job(8, { status: 'initialized', score: null, error: { run: 'read', kind: 'chrome_locked', message: copy.errorMessage('chrome_locked') } }),
    ], { onOpen });
    expect(screen.getByText('This posting looks removed (HTTP 410).')).toBeTruthy();
    expect(screen.getByText(copy.errorMessage('chrome_locked'))).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0]);
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/7/run', body: { kind: 'read' } }]));
    fireEvent.click(screen.getAllByRole('button', { name: 'Give PDF or text' })[1]);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(8);
  });

  it('a site_blocked row offers Give PDF or text but no Retry; a row failed another way keeps Retry', () => {
    view([
      job(7, { status: 'initialized', score: null, error: { run: 'read', kind: 'site_blocked', message: copy.errorMessage('site_blocked') } }),
      job(8, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: copy.errorMessage('removed') } }),
    ]);
    const [blocked, removed] = screen.getAllByRole('article');
    expect(within(blocked).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(within(blocked).getByRole('button', { name: 'Give PDF or text' })).toBeTruthy();
    expect(within(removed).getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('an ingested job being re-run keeps its score tile and shows the inline progress line', () => {
    view([job(5, { score: 7.5, progress: { step: 3, label: 'Scoring fit' } })]);
    expect(screen.getByText('Step 3 of 3: Scoring fit')).toBeTruthy();
    expect(screen.getByTestId('score').textContent).toContain('7.5');
    expect(screen.queryByLabelText('Working')).toBeNull();
  });

  it('an ingested job with a failed re-run shows the error and Retry but not Give PDF or text', async () => {
    view([job(5, { error: { run: 'read', kind: 'removed', message: 'gone' } })]);
    expect(screen.getByText(copy.runFailed('read', 'gone'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Give PDF or text' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/5/run', body: { kind: 'read' } }]));
  });

  it('an ingested job with a failed re-run keeps its score on the tile', () => {
    view([job(5, { score: 6.5, error: { run: 'research', kind: 'ai_quota', message: 'x' } })]);
    expect(screen.getByTestId('score').textContent).toContain('6.5');
  });

  it('an Initialized job whose read failed shows the failed tile', () => {
    view([job(5, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } })]);
    expect(screen.getByTestId('score').textContent).toBe('!');
  });

  it('row click opens the job; the action buttons do not', () => {
    const onOpen = vi.fn();
    view([job(5)], { onOpen });
    fireEvent.click(screen.getByRole('button', { name: 'I applied' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pass' }));
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Co5'));
    expect(onOpen).toHaveBeenCalledWith(5);
  });

  it('Inbox clear state with Add jobs and Go to Board', () => {
    const onAdd = vi.fn(), onBoard = vi.fn();
    view([job(1, { status: 'applied' })], { onAdd, onBoard });
    expect(screen.getByText('Inbox clear')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add jobs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Go to Board' }));
    expect(onAdd).toHaveBeenCalled();
    expect(onBoard).toHaveBeenCalled();
  });

  it('no working group when nothing is initialized; no "Inbox clear" when only working jobs exist', () => {
    view([job(1, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' } })]);
    expect(screen.queryByText('Inbox clear')).toBeNull();
    expect(screen.getByText('Nothing researched yet.')).toBeTruthy();
  });
});
