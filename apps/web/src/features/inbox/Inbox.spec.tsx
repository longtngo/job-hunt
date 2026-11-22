import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { copy, localDay } from '@jh/shared';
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
  server.use(
    http.patch('*/api/jobs/:id/status', record('PATCH')), http.post('*/api/jobs/:id/run', record('POST')),
    http.post('*/api/jobs/:id/not-duplicate', ({ request }) => {
      calls.push({ method: 'POST', url: new URL(request.url).pathname, body: null });
      return new HttpResponse(null, { status: 202 });
    }),
  );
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
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/5/status', body: { status: 'applied', today: localDay() } }]));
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
      job(1, { status: 'initialized', score: null, progress: { step: 3, label: 'Researching company' } }),
      job(2, { status: 'initialized', score: null, progress: { step: 4, label: 'Scoring', waiting: copy.waiting.linkedinPacing(4) } }),
      job(3, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading', waiting: copy.waiting.linkedinLogin } }),
      job(4, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading', waiting: copy.waiting.claudePaused } }),
      job(6, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading', waiting: copy.waiting.linkedinBusy } }),
    ]);
    expect(screen.getByText('Being read and researched (5)')).toBeTruthy();
    expect(screen.getByText('Step 3 of 4: Researching company')).toBeTruthy();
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
    expect(within(running).getByText('Step 1 of 4: Reading the post')).toBeTruthy();
    expect(running.querySelector('i')).not.toBeNull();
    expect(within(queued).getByText('Waiting to read the post')).toBeTruthy();
    expect(within(queued).queryByText(/Step 1 of 4/)).toBeNull();
    expect(queued.querySelector('i')).toBeNull();
    expect(within(paused).getByText(copy.waiting.claudePaused)).toBeTruthy();
    expect(paused.querySelector('i')).toBeNull();
  });

  it('failed jobs sit in their own group above To decide; the working group holds only jobs with progress', () => {
    view([
      job(1, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' } }),
      job(2, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } }),
      job(3, { status: 'initialized', score: null, progress: { step: 3, label: 'Researching company' } }),
      job(4, { status: 'initialized', score: null, error: { run: 'research', kind: 'ai_quota', message: 'x' } }),
      job(5),
      job(6, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' }, error: { run: 'read', kind: 'removed', message: 'old' } }),
    ]);
    const headings = screen.getAllByText(/^(To decide|Needs your attention \(\d\)|Being read and researched \(\d\))$/).map((h) => h.textContent);
    expect(headings).toEqual(['Needs your attention (2)', 'To decide', 'Being read and researched (3)']);
    expect(screen.getAllByRole('article').map((a) => within(a).getByText(/^Co\d$/).textContent)).toEqual(['Co2', 'Co4', 'Co5', 'Co1', 'Co3', 'Co6']);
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

  it('a possible duplicate waits under "Needs your attention", says which job it looks like, and offers Open the other and Not a duplicate', async () => {
    const onOpen = vi.fn();
    view([
      job(1, { status: 'ingested', company: 'Acme, Inc.', title: 'Senior Engineer' }),
      job(2, { status: 'initialized', score: null, company: 'ACME inc', duplicateOf: { id: 1, company: 'Acme, Inc.', title: 'Senior Engineer' } }),
      job(3, { status: 'initialized', score: null }),
    ], { onOpen });
    const headings = screen.getAllByText(/^(To decide|Needs your attention \(\d\)|Being read and researched \(\d\))$/).map((h) => h.textContent);
    expect(headings).toEqual(['Needs your attention (1)', 'To decide', 'Being read and researched (1)']);
    const [dup, original] = screen.getAllByRole('article');
    expect(within(dup).getByText('Looks like the same role as Acme, Inc. - Senior Engineer (already on your board).')).toBeTruthy();
    expect(within(original).queryByText(/Looks like the same role/)).toBeNull();
    fireEvent.click(within(dup).getByRole('button', { name: 'Open the other' }));
    expect(onOpen.mock.calls).toEqual([[1]]);
    fireEvent.click(within(dup).getByRole('button', { name: 'Not a duplicate' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/2/not-duplicate', body: null }]));
    expect(onOpen.mock.calls).toEqual([[1]]); // neither button opens the row itself
  });

  it('the quick check is step 2 of 4, with its bar at that step', () => {
    view([job(1, { status: 'initialized', score: null, progress: { step: 2, label: 'Quick check' } })]);
    const line = screen.getByText('Step 2 of 4: Quick check');
    expect((line.parentElement?.querySelector('i') as HTMLElement).style.width).toBe('35%');
  });

  it('a job whose quick check skipped research says why under its row, and a job that was researched does not', () => {
    view([job(1, { score: 2, why: 'Not a fit.', researchSkipped: { reason: 'Sales role, not engineering.' } }), job(2, { score: 8 })]);
    const [researched, skipped] = screen.getAllByRole('article');
    expect(within(skipped).getByText('Quick check: Sales role, not engineering. Research skipped.')).toBeTruthy();
    expect(within(skipped).getByText('Not a fit.')).toBeTruthy();
    expect(within(researched).queryByText(/Quick check/)).toBeNull();
  });

  it('an ingested job being re-run keeps its score tile and shows the inline progress line', () => {
    view([job(5, { score: 7.5, progress: { step: 4, label: 'Scoring fit' } })]);
    expect(screen.getByText('Step 4 of 4: Scoring fit')).toBeTruthy();
    expect(screen.getByTestId('score').textContent).toContain('7.5');
    expect(screen.queryByLabelText('Working')).toBeNull();
  });

  it('an ingested job with a failed re-read shows the error, Retry, and Give PDF or text (any status)', async () => {
    view([job(5, { error: { run: 'read', kind: 'removed', message: 'gone' } })]);
    expect(screen.getByText(copy.runFailed('read', 'gone'))).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Give PDF or text' })).toBeTruthy();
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

  it('on phones (under 640 px) every row button is at least 40 px tall: the row sets the touch-size class (measured in Chrome)', () => {
    view([job(1), job(2, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } })]);
    for (const a of screen.getAllByRole('article')) expect(a.className).toContain('max-sm:[&_button]:min-h-10');
    expect(screen.getAllByRole('button').length).toBe(4); // I applied, Pass, Retry, Give PDF or text all sit inside a row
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

describe('Up next', () => {
  // The browser's calendar day is Sun, Nov 22 2026 (local noon, so no timezone moves it).
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 22, 12));
    server.use(http.patch('*/api/jobs/:id', record('PATCH')));
  });
  afterEach(() => vi.useRealTimers());
  const upNextList = () => within(screen.getByRole('region', { name: /Up next/ }));

  it('lists every due or overdue job, oldest first, above "Needs your attention", with its status, how late and the reason', () => {
    view([
      job(1, { followUpOn: '2026-11-22', followUpReason: 'No reply yet?', status: 'applied', company: 'Acme', title: 'Engineer' }),
      job(2, { followUpOn: '2026-11-19', status: 'screening', company: 'Beta', title: 'Lead' }),
      job(3, { followUpOn: '2026-11-23' }),
      job(4, { followUpOn: '2026-11-01', status: 'done', outcome: 'Rejected' }),
      job(5, { status: 'initialized', error: { run: 'read', kind: 'removed', message: 'gone' } }),
    ]);
    const region = screen.getByRole('region', { name: 'Up next (2)' });
    expect(screen.getByRole('heading', { name: 'Up next (2)' })).toBeTruthy();
    const items = within(region).getAllByRole('listitem');
    expect(items.map((i) => i.querySelector('[data-testid="up-next-name"]')?.textContent)).toEqual(['Beta - Lead', 'Acme - Engineer']);
    expect(within(items[0]).getByText('Screening')).toBeTruthy();
    expect(within(items[0]).getByText('3 days overdue')).toBeTruthy();
    expect(within(items[1]).getByText('Applied')).toBeTruthy();
    expect(within(items[1]).getByText('Due today')).toBeTruthy();
    expect(within(items[1]).getByText('No reply yet?')).toBeTruthy();
    // Above the attention group.
    expect(region.compareDocumentPosition(screen.getByText('Needs your attention (1)')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is hidden when nothing is due', () => {
    view([job(1, { followUpOn: '2026-11-23' }), job(2)]);
    expect(screen.queryByRole('region', { name: /Up next/ })).toBeNull();
  });

  it('shows even when the Inbox itself is clear', () => {
    view([job(1, { status: 'applied', followUpOn: '2026-11-20' })]);
    expect(screen.getByText('Inbox clear')).toBeTruthy();
    expect(upNextList().getAllByRole('listitem')).toHaveLength(1);
  });

  it('Open opens the job; Done for now clears the date; +1 week moves it to a week from today', async () => {
    const onOpen = vi.fn();
    vi.setSystemTime(new Date(2026, 11, 28, 12)); // Dec 28: a week on is in the next year
    view([job(7, { status: 'applied', followUpOn: '2026-12-20' })], { onOpen });
    fireEvent.click(upNextList().getByRole('button', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalledWith(7);
    fireEvent.click(upNextList().getByRole('button', { name: 'Done for now' }));
    fireEvent.click(upNextList().getByRole('button', { name: '+1 week' }));
    await waitFor(() => expect(calls).toEqual([
      { method: 'PATCH', url: '/api/jobs/7', body: { followUpOn: null } },
      { method: 'PATCH', url: '/api/jobs/7', body: { followUpOn: '2027-01-04' } },
    ]));
  });

  it('rows carry a follow-up badge: plain when later, amber when due today, red when overdue', () => {
    view([job(1, { followUpOn: '2026-11-25' }), job(2, { followUpOn: '2026-11-22' }), job(3, { followUpOn: '2026-11-21' })]);
    const badge = (id: number) => within(screen.getAllByRole('article').find((a) => a.textContent?.includes(`Co${id}`)) as HTMLElement).getByText(/^Follow up /);
    expect(badge(1).textContent).toBe('Follow up Nov 25');
    expect(badge(1).className).not.toMatch(/text-mid|text-lo/);
    expect(badge(2).className).toMatch(/text-mid/);
    expect(badge(3).className).toMatch(/text-lo/);
  });
});
