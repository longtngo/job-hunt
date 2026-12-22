import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { copy, localDay, type JobSummary, type RejectedEntry } from '@jh/shared';
import { server } from '../../test/setup';
import { job, POSTED_BY, testQueryClient, posterStates, renderWithClient } from '../../test/fixtures';
import { toast } from 'sonner';
import { Toaster } from '@/components/ui/sonner';
import { useJobs, useSetStatus } from '@/api/hooks';
import { shortDate } from '@/lib/format';
import { Inbox } from './Inbox';
import { Rail } from './Rail';
import { inboxGroups } from './groups';
import { eventDot } from '@/features/shared/DuplicateNote';

const noop = () => undefined;
const view = (jobs: ReturnType<typeof job>[], p: Partial<React.ComponentProps<typeof Inbox>> = {}) =>
  renderWithClient(<Inbox jobs={jobs} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} {...p} />);
const calls: { method: string; url: string; body: unknown }[] = [];
const record = (method: string) => async ({ request }: { request: Request }) => {
  calls.push({ method, url: new URL(request.url).pathname, body: await request.json() });
  return new HttpResponse(null, { status: 200 });
};
beforeEach(() => {
  localStorage.removeItem('jh.inboxFolded');
  calls.length = 0;
  server.use(
    http.patch('*/api/jobs/:id/status', record('PATCH')), http.post('*/api/jobs/:id/run', record('POST')), http.post('*/api/jobs/:id/apply-again', record('POST')),
    http.post('*/api/jobs/:id/not-duplicate', ({ request }) => {
      calls.push({ method: 'POST', url: new URL(request.url).pathname, body: null });
      return new HttpResponse(null, { status: 202 });
    }),
  );
});

describe('Inbox', () => {
  it('a row\'s 💬 opens that job\'s chat and not the row', () => {
    const onOpen = vi.fn(), onChat = vi.fn();
    view([job(3, { company: 'Acme', hasChat: true })], { onOpen, onChat });
    fireEvent.click(screen.getByRole('button', { name: 'Side chat about Acme' }));
    expect(onChat).toHaveBeenCalledWith(3);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('lists ingested jobs by score descending', () => {
    view([job(1, { score: 4.1 }), job(2, { score: 8.6 }), job(3, { score: 1.5 })]);
    expect(screen.getAllByRole('article').map((a) => a.textContent?.match(/\d\.\d/)?.[0])).toEqual(['8.6', '4.1', '1.5']);
  });

  it('a new job carries a New chip beside the company, outside its text; a viewed one has none', () => {
    view([job(1, { isNew: true }), job(2, { isNew: false })]);
    const [a, b] = screen.getAllByRole('article');
    expect(within(a).getByText('New')).toBeTruthy();
    expect(within(a).getByText('Co1').textContent).toBe('Co1');
    expect(within(b).queryByText('New')).toBeNull();
  });

  it('"<n> researched" counts only jobs whose research ran: a link not skipped, a hand job once Score it ran it, not ratings alone', () => {
    view([
      job(1),
      job(2, { byHand: true, score: null, why: null }), // nobody pressed Score it
      job(3, { byHand: true, score: 6, ratedByYou: 2, why: null }), // your ratings, no AI score
      job(4, { byHand: true, score: 7, why: 'Fits.' }), // Score it ran
      job(5, { researchSkipped: { reason: 'Sales role.' }, why: 'Misfit.' }), // a link whose quick check skipped research
      job(6, { byHand: true, score: 3, why: 'Misfit.', researchSkipped: { reason: 'Sales role.' } }), // Score it, research skipped
    ]);
    expect(screen.getByText('2 researched, best fit first')).toBeTruthy();
    expect(screen.getAllByRole('article')).toHaveLength(6); // every one is still listed
  });

  describe('new counts and Mark all viewed', () => {
    const viewed: unknown[] = [];
    let pending: Promise<void> | null = null;
    let status = 200;
    beforeEach(() => {
      viewed.length = 0; pending = null; status = 200;
      server.use(http.post('*/api/jobs/viewed', async ({ request }) => {
        viewed.push(await request.json());
        await pending;
        return HttpResponse.json({ marked: 1 }, { status });
      }));
    });
    const mark = () => screen.queryByRole('button', { name: 'Mark all viewed' });

    it('To decide says how many are new, and nothing when none are', () => {
      const { unmount } = view([job(1, { isNew: true }), job(2, { isNew: true }), job(3), job(4, { isNew: true, status: 'initialized', progress: { step: 1, label: 'Reading' } })]);
      expect(screen.getByText('3 researched, best fit first · 2 new')).toBeTruthy();
      unmount();
      view([job(1), job(2)]);
      expect(screen.getByText('2 researched, best fit first')).toBeTruthy();
    });

    it('one shown new job gets no button', () => {
      view([job(1, { isNew: true }), job(2)]);
      expect(mark()).toBeNull();
    });

    it('posts exactly the shown new ids (a new job outside the list is left alone)', async () => {
      view([job(1, { isNew: true }), job(2, { isNew: true, status: 'initialized', progress: { step: 1, label: 'Reading' } }), job(3), job(4, { isNew: true, status: 'applied' }), job(5, { isNew: true, status: 'initialized', error: { run: 'read', kind: 'removed', message: 'read failed' } })]);
      fireEvent.click(mark()!);
      await waitFor(() => expect(viewed).toEqual([{ ids: [5, 1, 2] }]));
    });

    // aria-disabled, not disabled: a browser drops focus to <body> when the focused button turns disabled.
    it('is aria-disabled while the POST is pending, and a second press posts nothing', async () => {
      let release!: () => void;
      pending = new Promise((r) => { release = r; });
      view([job(1, { isNew: true }), job(2, { isNew: true })]);
      fireEvent.click(mark()!);
      await waitFor(() => expect(mark()!.getAttribute('aria-disabled')).toBe('true'));
      expect(mark()!.hasAttribute('disabled')).toBe(false);
      fireEvent.click(mark()!);
      release();
      await waitFor(() => expect(mark()!.getAttribute('aria-disabled')).toBeNull());
      expect(viewed).toEqual([{ ids: [1, 2] }]);
    });

    it('two presses in the same tick post once', async () => {
      view([job(1, { isNew: true }), job(2, { isNew: true })]);
      const b = mark()!;
      fireEvent.click(b); fireEvent.click(b);
      await waitFor(() => expect(mark()!.getAttribute('aria-disabled')).toBeNull());
      expect(viewed).toEqual([{ ids: [1, 2] }]);
    });

    it('after a failed request the button can be pressed again', async () => {
      status = 500;
      const err = vi.spyOn(toast, 'error').mockImplementation(() => 0);
      try {
        view([job(1, { isNew: true }), job(2, { isNew: true })]);
        fireEvent.click(mark()!);
        await waitFor(() => expect(err).toHaveBeenCalled());
        await waitFor(() => expect(mark()!.getAttribute('aria-disabled')).toBeNull());
        fireEvent.click(mark()!);
        await waitFor(() => expect(viewed).toHaveLength(2));
      } finally { err.mockRestore(); }
    });

    it('after a failed POST, the button going away later does not move focus', async () => {
      status = 500;
      const err = vi.spyOn(toast, 'error').mockImplementation(() => 0);
      try {
        const qc = testQueryClient();
        const { rerender } = render(<QueryClientProvider client={qc}><div role="tabpanel" data-state="active"><Inbox jobs={[job(1, { isNew: true }), job(2, { isNew: true })]} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /></div></QueryClientProvider>);
        const b = mark()!;
        b.focus();
        fireEvent.click(b);
        await waitFor(() => expect(err).toHaveBeenCalled());
        await waitFor(() => expect(mark()!.getAttribute('aria-disabled')).toBeNull());
        b.blur();
        rerender(<QueryClientProvider client={qc}><div role="tabpanel" data-state="active"><Inbox jobs={[job(1, { isNew: true }), job(2)]} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /></div></QueryClientProvider>);
        expect(mark()).toBeNull();
        expect(document.activeElement).toBe(document.body);
      } finally { err.mockRestore(); }
    });

    it('a failed POST toasts the error', async () => {
      status = 500;
      const err = vi.spyOn(toast, 'error').mockImplementation(() => 0);
      try {
        view([job(1, { isNew: true }), job(2, { isNew: true })]);
        const b = mark()!;
        b.focus();
        fireEvent.click(b);
        await waitFor(() => expect(err).toHaveBeenCalled());
        await waitFor(() => expect(mark()!.getAttribute('aria-disabled')).toBeNull());
        expect(document.activeElement).toBe(b); // a failed POST leaves focus on the button
      } finally { err.mockRestore(); }
    });

    it('after the marks land and the list refetches, focus goes to the To decide heading, not <body>', async () => {
      let marked = false;
      server.use(
        http.get('*/api/jobs', () => HttpResponse.json({ jobs: [job(1, { isNew: !marked }), job(2, { isNew: !marked })], noProfile: false, rejected: [], line: 5 })),
        http.post('*/api/jobs/viewed', () => { marked = true; return HttpResponse.json({ marked: 2 }); }),
      );
      const Live = () => { const q = useJobs(); return q.data ? <Inbox jobs={q.data.jobs} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /> : null; };
      renderWithClient(<div role="tabpanel" data-state="active"><Live /></div>);
      const b = await screen.findByRole('button', { name: 'Mark all viewed' });
      b.focus();
      fireEvent.click(b);
      await waitFor(() => expect(mark()).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'To decide' })));
    });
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

  it('the row text keys on why: a score you made with no AI why and no profile still says "set up your profile"; with a profile it says nothing', () => {
    const r = view([job(1, { score: 6, why: null, ratedByYou: 3 })], { noProfile: true });
    const a = screen.getByRole('article');
    expect(within(a).getByText('No score yet: set up your profile.')).toBeTruthy();
    expect(within(a).getByText('3 of 6 rated by you')).toBeTruthy();
    expect(within(a).getByTestId('score').textContent).toBe('6.0'); // some rated: the tile carries no word
    r.unmount();
    view([job(1, { score: 6, why: null, ratedByYou: 6, scoreYours: true }), job(2, { score: 5, why: 'Close match.' })]);
    const [b, c] = screen.getAllByRole('article');
    expect(within(b).getByTestId('score').textContent).toBe('6.0yours');
    expect(within(b).queryByText(/rated by you|set up your profile|Not scored yet/)).toBeNull();
    expect(within(c).getByText('Close match.').getAttribute('title')).toBe('Close match.');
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

  it('row actions sit in column 2 under the text; the tile spans both rows (phone resets keep the full-width footer)', () => {
    view([job(5)]);
    const article = screen.getByRole('article');
    expect(article.className).toContain('grid-cols-[60px_minmax(0,1fr)]');
    expect(article.className).not.toContain('_auto]');
    const actions = screen.getByRole('button', { name: 'I applied' }).parentElement!;
    for (const c of ['col-start-2', 'flex-wrap', 'max-[700px]:col-span-full', 'max-[700px]:border-t', 'max-[700px]:pt-2.5']) expect(actions.classList.contains(c), c).toBe(true);
    const tile = screen.getByTestId('score');
    expect(tile.classList.contains('row-span-2')).toBe(true);
    expect(tile.classList.contains('max-[700px]:row-span-1')).toBe(true);
  });

  it('I applied PATCHes status applied with no dialog', async () => {
    view([job(5)]);
    fireEvent.click(screen.getByRole('button', { name: 'I applied' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/5/status', body: { status: 'applied', from: 'ingested', today: localDay() } }]));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('I applied on a job with no company names its link in the toast', async () => {
    renderWithClient(<><Inbox jobs={[job(5, { company: null })]} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /><Toaster /></>);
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
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/5/status', body: { status: 'done', from: 'ingested', outcome: 'Abandoned', note: 'too far' } }]));
  });

  it('a whitespace-padded note is trimmed; a blank note is not sent', async () => {
    view([job(5)]);
    fireEvent.click(screen.getByRole('button', { name: 'Pass' }));
    fireEvent.change(await screen.findByLabelText('Note (optional)'), { target: { value: '  too far \n' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pass' }));
    await waitFor(() => expect(calls[0]?.body).toEqual({ status: 'done', from: 'ingested', outcome: 'Abandoned', note: 'too far' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pass' }));
    fireEvent.change(await screen.findByLabelText('Note (optional)'), { target: { value: '   ' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pass' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].body).toEqual({ status: 'done', from: 'ingested', outcome: 'Abandoned' });
  });

  it('shows the working group with progress text and each waiting copy', () => {
    view([
      job(1, { status: 'initialized', score: null, progress: { step: 3, label: 'Researching company' } }),
      job(2, { status: 'initialized', score: null, progress: { step: 4, label: 'Scoring', waiting: copy.waiting.linkedinPacing(4) } }),
      job(4, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading', waiting: copy.waiting.claudePaused } }),
      job(6, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading', waiting: copy.waiting.linkedinBusy } }),
    ]);
    expect(screen.getByRole('heading', { name: 'Being read and researched' }).parentElement!.textContent).toBe('Being read and researched4');
    expect(screen.getByText('Step 3 of 4: Researching company')).toBeTruthy();
    for (const w of [copy.waiting.linkedinPacing(4), copy.waiting.claudePaused, copy.waiting.linkedinBusy]) expect(screen.getByText(w)).toBeTruthy();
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

  it('a hand job counts the steps that run: "Step 1 of 3", and the bar fills by that count', () => {
    view([job(1, { status: 'initialized', score: null, progress: { step: 2, at: 1, of: 3, label: 'Researching company' } })]);
    const running = screen.getAllByRole('article')[0];
    expect(within(running).getByText('Step 1 of 3: Researching company')).toBeTruthy();
    expect(running.querySelector('i')!.getAttribute('style')).toContain('width: 18%'); // 1 of 3, less the 15% the bar leaves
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
    const headings = screen.getAllByRole('heading', { name: /^(To decide|Needs your attention|Being read and researched)$/ }).map((h) => h.textContent);
    expect(headings).toEqual(['Needs your attention', 'To decide', 'Being read and researched']);
    expect(screen.getAllByRole('article').map((a) => within(a).getByText(/^Co\d$/).textContent)).toEqual(['Co2', 'Co4', 'Co5', 'Co1', 'Co3', 'Co6']);
  });

  it('an Inbox holding only failed jobs is not "Inbox clear"', () => {
    view([job(2, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } })]);
    expect(screen.queryByText('Inbox clear')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Needs your attention' })).toBeTruthy();
  });

  it('no attention group when nothing failed; a queued job with no progress yet stays in the working group', () => {
    view([job(1, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' } }), job(2, { status: 'initialized', score: null })]);
    expect(screen.queryByText(/Needs your attention/)).toBeNull();
    expect(screen.getByRole('heading', { name: 'Being read and researched' }).parentElement!.textContent).toBe('Being read and researched2');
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

  it('a job whose research failed offers Archive beside Retry (not read-failed, being-read or ingested ones); it archives that job only and Undo shows; it waits while Retry is out', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(http.patch('*/api/jobs/:id', record('PATCH')), http.post('*/api/jobs/:id/run', async () => { await gate; return new HttpResponse(null, { status: 200 }); }));
    renderWithClient(<><Inbox jobs={[
      job(7, { status: 'initialized', score: null, error: { run: 'research', kind: 'unknown', message: 'boom' } }),
      job(8, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } }),
      job(9, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' } }),
      job(10, { error: { run: 'research', kind: 'unknown', message: 'boom' } }),
    ]} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /><Toaster /></>);
    const art = (id: number) => within(document.querySelector(`article[data-job-id="${id}"]`) as HTMLElement);
    expect([7, 8, 9, 10].map((id) => art(id).queryByRole('button', { name: 'Archive' }) != null)).toEqual([true, false, false, false]);
    fireEvent.click(art(7).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(art(7).getByRole('button', { name: 'Archive' }).ariaDisabled).toBe('true'));
    release();
    await waitFor(() => expect(art(7).getByRole('button', { name: 'Archive' }).ariaDisabled).not.toBe('true'));
    fireEvent.click(art(7).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toEqual([{ method: 'PATCH', url: '/api/jobs/7', body: { archived: true } }]));
    const t = (await screen.findByText(/^Archived /)).closest('li') as HTMLElement;
    expect(within(t).getByRole('button', { name: 'Undo' })).toBeTruthy();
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

  const ref = (o: object = {}) => ({ id: 1, company: 'CircleCI', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Staff Engineer', history: [{ kind: 'applied' as const, at: '2026-12-04T12:00:00Z' }, { kind: 'done' as const, outcome: 'Rejected' as const, at: '2026-12-06T12:00:00Z' }], ...o });
  const card = (id: number) => {
    const c = document.querySelector(`article[data-job-id="${id}"]`);
    if (!c) throw new Error(`no card ${id}`);
    return within(c as HTMLElement);
  };

  it('a possible duplicate waits under "Needs your attention", says which job it looks like, and offers Not the same job', async () => {
    const onOpen = vi.fn();
    view([
      job(1, { status: 'ingested', company: 'Acme, Inc.', title: 'Senior Engineer' }),
      job(2, { status: 'initialized', score: null, company: 'ACME inc', duplicateOf: ref({ company: 'Acme, Inc.', title: 'Senior Engineer', status: 'ingested', history: [] }) }),
      job(3, { status: 'initialized', score: null }),
    ], { onOpen });
    const headings = screen.getAllByRole('heading', { name: /^(To decide|Needs your attention|Being read and researched)$/ }).map((h) => h.textContent);
    expect(headings).toEqual(['Needs your attention', 'To decide', 'Being read and researched']);
    const dup = card(2);
    expect(dup.getByText(/^Looks like the same role as/)).toBeTruthy();
    expect(dup.queryByText(/already on your board/)).toBeNull();
    expect(card(1).queryByText(/Looks like the same role/)).toBeNull();
    expect(dup.queryByRole('button', { name: 'Open the other' })).toBeNull();
    fireEvent.click(dup.getByRole('button', { name: 'Acme, Inc. - Senior Engineer' }));
    expect(onOpen.mock.calls).toEqual([[1]]);
    fireEvent.click(dup.getByRole('button', { name: 'Different' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/2/not-duplicate', body: null }]));
    expect(onOpen.mock.calls).toEqual([[1]]); // neither the link nor the button opens the row itself
  });

  // The note is a sentence: a job with no client found is named by its post, never by a label ("posted by …", "Client not named").
  it.each([
    ['a poster', { company: 'Ladders', companySource: 'poster', via: ['Ladders', 'Dice'] }, 'the Ladders → Dice post'],
    ['a client not named', { company: 'Client not named', companySource: 'notNamed', via: ['Ladders'] }, 'the Ladders post'],
    ['a found client', { company: 'Turing', companySource: 'client', via: ['Ladders'] }, 'Turing'],
  ] as const)('the copy note names another job whose company is %s by its post, or a found client by its name', (_l, other, name) => {
    view([job(2, { status: 'initialized', score: null, duplicateOf: ref({ title: 'Eng', history: [], ...other, via: [...other.via] }) })]);
    expect(screen.getByRole('button', { name: `${name} - Eng` })).toBeTruthy();
  });

  it('a copy of a rejected job: grey note, name link, history, Apply for me off, Same and Different, no Apply anyway?', async () => {
    const onOpen = vi.fn();
    view([job(2, { status: 'initialized', score: null, duplicateOf: ref(), blockedBy: ref(), copyBlock: true, matchedBy: 'title' })], { onOpen });
    const c = card(2);
    expect(c.getByText(/^Looks like the same role as/)).toBeTruthy();
    fireEvent.click(c.getByRole('button', { name: 'CircleCI - Staff Engineer' }));
    expect(onOpen.mock.calls).toEqual([[1]]);
    expect(c.getByText(`You applied on ${shortDate('2026-12-04T12:00:00Z')} · Rejected on ${shortDate('2026-12-06T12:00:00Z')}`)).toBeTruthy();
    expect(c.getByText('Apply for me is off for this job.')).toBeTruthy();
    expect(c.queryByRole('button', { name: 'Apply for me' })).toBeNull();
    expect(c.queryByText(/already on your board/)).toBeNull();
    expect(c.queryByRole('button', { name: 'Apply anyway?' })).toBeNull(); // Apply anyway? lives in the job's sheet only
    expect(within(c.getByRole('button', { name: 'Different' }).parentElement!).getAllByRole('button').map((b) => b.textContent)).toEqual(['Same', 'Different']);
  });

  it('a stopped copy offers Same and Different (no Apply anyway?) in its bottom row, and no I applied or Pass', async () => {
    view([job(2, { status: 'initialized', score: null, duplicateOf: ref(), blockedBy: ref(), copyBlock: true })]);
    const c = card(2);
    for (const k of ['row-span-2', 'max-[700px]:row-span-1']) expect(c.getByTestId('score').classList.contains(k)).toBe(true); // the tile runs both rows
    expect(c.queryByRole('button', { name: 'Pass' })).toBeNull();
    expect(c.queryByRole('button', { name: 'I applied' })).toBeNull();
    fireEvent.click(c.getByRole('button', { name: 'Different' }));
    await waitFor(() => expect(calls).toContainEqual({ method: 'POST', url: '/api/jobs/2/not-duplicate', body: null }));
    expect(c.queryByRole('button', { name: 'Apply anyway?' })).toBeNull();
  });

  it('the note\'s buttons and lines carry the colours: dark buttons, red off line, green override line, foreground history; Apply anyway? disables while in flight', async () => {
    const onOpenKey = vi.fn();
    view([job(2, { status: 'initialized', score: null, duplicateOf: ref(), copyBlock: true }), job(6, { status: 'ingested', matchFailed: true }), job(7, { status: 'ingested', copyBlock: true }), job(5, { status: 'ingested', duplicateOf: ref(), applyAgain: true })], { onOpen: onOpenKey });
    const c = card(2);
    expect(c.getByText('Apply for me is off for this job.').className).toContain('text-lo');
    expect(c.getByText(/^You applied on/).parentElement?.className).toContain('text-foreground');
    expect(card(7).getByText('Apply for me is off for this job.').className).toContain('text-lo');
    expect(card(6).getByRole('button', { name: 'Check again' }).parentElement?.className).toContain('text-foreground');
    expect(card(5).getByText(/You chose to apply again\./).className).toContain('text-hi');
    expect(card(5).getByRole('button', { name: 'Undo' }).className).toContain('max-sm:min-h-0!');
    expect(c.getByRole('button', { name: 'CircleCI - Staff Engineer' }).tagName).toBe('SPAN'); // inline, so it wraps inside the sentence
    fireEvent.keyDown(c.getByRole('button', { name: 'CircleCI - Staff Engineer' }), { key: 'Enter' });
    expect(onOpenKey.mock.calls).toEqual([[1]]); // keyboard opens it too, and not the row
    server.use(http.post('*/api/jobs/:id/apply-again', async () => { await new Promise((r) => setTimeout(r, 300)); return new HttpResponse(null, { status: 200 }); }));
    fireEvent.click(card(7).getByRole('button', { name: 'Apply anyway?' }));
    fireEvent.click(card(7).getByRole('button', { name: 'Confirm?' }));
    await waitFor(() => expect((card(7).getAllByRole('button').find((b) => /Apply anyway|Confirm/.test(b.textContent ?? '')) as HTMLButtonElement).getAttribute('aria-disabled')).toBe('true'));
  });

  describe('copies waiting in Needs your attention (confident duplicates)', () => {
    const waiting = (id: number, o: Partial<JobSummary> = {}) => job(id, { status: 'initialized', score: null, duplicateOf: ref({ history: [{ kind: 'inbox' as const, at: '2026-12-09T12:00:00Z' }] }), matchedBy: 'ai', matchConfidence: 61, matchReason: 'Both are data platform roles, but the earlier one leads a team.', url: 'https://www.linkedin.com/jobs/9', ...o });
    const withProfile = (jobs: JobSummary[], dupAuto?: { enabled: boolean; min: number }) => {
      const qc = testQueryClient();
      if (dupAuto) qc.setQueryData(['profile'], { dupAuto });
      return render(<QueryClientProvider client={qc}><Inbox jobs={jobs} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /></QueryClientProvider>);
    };

    it('an unsure copy: the tile says 61% unsure, the note names the job, its state, the confidence, your line and the AI reason; buttons in the bottom row', () => {
      withProfile([waiting(2)], { enabled: true, min: 85 });
      const c = card(2);
      expect(c.getByTestId('score').getAttribute('aria-label')).toBe('61% unsure');
      const note = c.getByText(/^Not sure this is the same job as/);
      expect(note.textContent).toBe('Not sure this is the same job as CircleCI - Staff Engineer (in your Inbox), 61% sure. Below your 85%, so it waits for you.');
      expect(c.getByText('Both are data platform roles, but the earlier one leads a team.')).toBeTruthy();
      const row = c.getByRole('button', { name: 'Different' }).parentElement!;
      expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Same', 'Different', 'Compare posts']);
      expect(c.queryByRole('button', { name: 'I applied' })).toBeNull();
    });

    it.each([
      ['a same verdict at your line', { matchConfidence: 90 }, '90% same'],
      ['a same verdict under your line', { matchConfidence: 61 }, '61% unsure'],
      ['an unsure verdict', { matchVerdict: 'unsure' as const, matchConfidence: 90 }, '90% unsure'],
    ])('the tile of %s reads "%s"', (_n, o, label) => {
      withProfile([waiting(2, o)], { enabled: true, min: 85 });
      expect(card(2).getByTestId('score').getAttribute('aria-label')).toBe(label);
    });

    it('a waiting copy has the amber left stripe and the board and pay under its title; another card has neither', () => {
      withProfile([waiting(2, { salaryShort: '$150k-$190k' }), job(9, { status: 'ingested' })]);
      const art = document.querySelector('article[data-job-id="2"]')!;
      expect(art.className).toContain('border-l-warning');
      expect(card(2).getByText('LinkedIn · $150k-$190k')).toBeTruthy();
      expect(document.querySelector('article[data-job-id="9"]')!.className).not.toContain('border-l-warning');
    });

    it('the meta line leaves out a pay that is not listed and a missing link', () => {
      withProfile([waiting(2, { salaryShort: copy.notListed, url: '' })]);
      expect(card(2).queryByText(/·/)).toBeNull();
    });

    it('with the switch off the line is not mentioned; with no profile cached it is left out too', () => {
      withProfile([waiting(2)], { enabled: false, min: 85 });
      expect(card(2).getByText(/^Looks like the same job as/).textContent).not.toContain('Below your');
      cleanup();
      withProfile([waiting(2)]);
      expect(card(2).getByText(/^Looks like the same job as/).textContent).not.toContain('Below your');
    });

    it('Compare posts opens the table with the earlier job from the list and Hide comparison closes it', () => {
      const earlier = job(1, { status: 'done', company: 'CircleCI', salaryShort: '$200k' });
      withProfile([waiting(2, { company: 'CircleCI', salaryShort: '$190k' }), earlier]);
      const c = card(2);
      fireEvent.click(c.getByRole('button', { name: 'Compare posts' }));
      expect(c.getByText('$200k')).toBeTruthy();
      expect(c.getByText('$190k')).toBeTruthy();
      expect(c.getByText('New, waiting for you')).toBeTruthy();
      expect(c.getAllByText('In your Inbox')).toHaveLength(2); // the history line and the table's Status cell
      expect(c.getByText("The AI's reason, 61% sure:")).toBeTruthy();
      fireEvent.click(c.getByRole('button', { name: 'Hide comparison' }));
      expect(c.queryByText('Compare the two posts')).toBeNull();
    });

    it('a failed review: "Couldn\'t check this copy" with Check again first, the "!" tile and no Compare posts', async () => {
      withProfile([waiting(3, { matchFailed: true, matchConfidence: undefined, matchReason: undefined, matchedBy: 'title' })]);
      const c = card(3);
      expect(c.getByText("Couldn't check this copy.")).toBeTruthy();
      expect(c.getByTestId('score').textContent).toBe('!');
      expect(c.getByText(/Possibly the same as/).textContent).toBe('Possibly the same as CircleCI - Staff Engineer (in your Inbox)');
      const row = c.getByRole('button', { name: 'Check again' }).parentElement!;
      expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Check again', 'Same', 'Different']);
      server.use(http.post('*/api/jobs/3/run', record('POST')));
      fireEvent.click(c.getByRole('button', { name: 'Check again' }));
      await waitFor(() => expect(calls).toContainEqual({ method: 'POST', url: '/api/jobs/3/run', body: { kind: 'match' } }));
    });

    it('a review that failed wins over a confidence left from before: the failed note, no Compare posts', () => {
      withProfile([waiting(6, { matchFailed: true })]); // matchConfidence 61 stays set
      const c = card(6);
      expect(c.getByText("Couldn't check this copy.")).toBeTruthy();
      expect(c.queryByText(/^Not sure this is the same job/)).toBeNull();
      expect(c.queryByRole('button', { name: 'Compare posts' })).toBeNull();
      expect(c.getByTestId('score').textContent).toBe('!');
    });

    it('a stopped copy whose other job is unreadable has no Apply anyway? on the card (the sheet has it), and no Same or Different', () => {
      withProfile([job(8, { status: 'initialized', score: null, stopped: true, duplicateOf: null, copyBlock: true })]);
      const c = card(8);
      expect(c.queryByRole('button', { name: 'Apply anyway?' })).toBeNull();
      expect(c.queryByRole('button', { name: 'Different' })).toBeNull();
      expect(c.getByText('Apply for me is off for this job.')).toBeTruthy();
    });

    it('an older flag with no confidence keeps today\'s note and the "-" tile, with both buttons in the bottom row', () => {
      withProfile([waiting(4, { matchConfidence: undefined, matchReason: undefined, matchedBy: 'title' })]);
      const c = card(4);
      expect(c.getByTestId('score').textContent).toBe('-');
      expect(c.getByText(copy.copies.lead, { exact: false })).toBeTruthy();
      expect(c.queryByRole('button', { name: 'Compare posts' })).toBeNull();
      expect(c.queryByRole('button', { name: 'Apply anyway?' })).toBeNull();
    });

    it('two waiting copies: Not the same job on one posts for that job only', async () => {
      withProfile([waiting(2), waiting(5)]);
      server.use(http.post('*/api/jobs/:id/not-duplicate', ({ request }) => { calls.push({ method: 'POST', url: new URL(request.url).pathname, body: null }); return new HttpResponse(null, { status: 202 }); }));
      fireEvent.click(card(5).getByRole('button', { name: 'Different' }));
      await waitFor(() => expect(calls.filter((x) => x.url.endsWith('not-duplicate')).map((x) => x.url)).toEqual(['/api/jobs/5/not-duplicate']));
    });

    it('hostile names stay text in the note', () => {
      const bad = '-A $1 | [x] *y*\nz <i>q</i>';
      withProfile([waiting(2, { duplicateOf: ref({ company: bad, title: bad }), matchReason: bad })]);
      const c = card(2);
      expect(document.querySelector('article i:not([aria-hidden])')).toBeNull();
      expect(c.getByText((_, n) => n?.textContent === bad && n.tagName === 'DIV')).toBeTruthy(); // the reason line, verbatim (the default matcher folds the newline)
    });
  });

  it('an Inbox job blocked through blockedBy (no flag) hides Apply for me; copyBlock with no blockedBy still hides it', () => {
    view([job(3, { status: 'ingested', blockedBy: ref(), copyBlock: true }), job(4, { status: 'ingested', copyBlock: true }), job(5, { status: 'ingested', blockedBy: ref() })]);
    for (const id of [3, 4]) expect(card(id).queryByRole('button', { name: 'Apply for me' })).toBeNull();
    expect(card(3).getByText('Apply for me is off for this job.')).toBeTruthy();
    expect(card(4).getByText('Apply for me is off for this job.')).toBeTruthy();
    expect(card(5).getByRole('button', { name: 'Apply for me' })).toBeTruthy(); // a blockedBy alone is only a note
  });

  it('copyBlock with no blocking job named still offers Apply anyway? (no Not the same job)', async () => {
    view([job(4, { status: 'ingested', copyBlock: true }), job(5, { status: 'ingested', copyBlock: true }), job(6, { status: 'ingested', blockedBy: ref(), copyBlock: true })]);
    const c = card(4);
    expect(c.queryByRole('button', { name: 'Different' })).toBeNull();
    fireEvent.click(c.getByRole('button', { name: 'Apply anyway?' }));
    fireEvent.click(c.getByRole('button', { name: 'Confirm?' }));
    await waitFor(() => expect(calls).toContainEqual({ method: 'POST', url: '/api/jobs/4/apply-again', body: { on: true } }));
    expect(calls.filter((x) => x.url.includes('/jobs/5/') || x.url.includes('/jobs/6/'))).toEqual([]); // only the pressed card acts
  });

  it('Apply anyway with no blocking job named: the overridden line and Undo show, and Undo asks to block again; a job never overridden shows neither', async () => {
    // The server's summary after the press: applyAgain on, copyBlock off, still no job named (jobs.service summary).
    let store = [job(4, { status: 'ingested', copyBlock: true }), job(5, { status: 'ingested' })];
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: store, noProfile: false, rejected: [], line: 5 })),
      http.post('*/api/jobs/:id/apply-again', async ({ request, params }) => {
        const { on } = (await request.json()) as { on: boolean };
        calls.push({ method: 'POST', url: new URL(request.url).pathname, body: { on } });
        store = store.map((j) => (j.id === Number(params.id) ? { ...j, applyAgain: on, copyBlock: !on } : j));
        return new HttpResponse(null, { status: 200 });
      }),
    );
    const Live = () => { const q = useJobs(); return q.data ? <Inbox jobs={q.data.jobs} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /> : null; };
    renderWithClient(<Live />);
    const c = await waitFor(() => card(4));
    fireEvent.click(c.getByRole('button', { name: 'Apply anyway?' }));
    fireEvent.click(c.getByRole('button', { name: 'Confirm?' }));
    await waitFor(() => expect(card(4).getByText(/You chose to apply again\./).className).toContain('text-hi'));
    expect(card(4).queryByText('Apply for me is off for this job.')).toBeNull();
    expect(card(4).getByRole('button', { name: 'Apply for me' })).toBeTruthy();
    fireEvent.click(card(4).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls).toContainEqual({ method: 'POST', url: '/api/jobs/4/apply-again', body: { on: false } }));
    await waitFor(() => expect(card(4).getByText('Apply for me is off for this job.')).toBeTruthy());
    expect(card(5).queryByText(/You chose to apply again\./)).toBeNull(); // nothing overridden, nothing blocked: no note
  });

  it('overridden: "You chose to apply again." with Undo; a waiting copy of a set-aside job offers both answers', async () => {
    view([
      job(5, { status: 'ingested', duplicateOf: ref(), blockedBy: ref(), applyAgain: true }),
      job(6, { status: 'initialized', score: null, duplicateOf: ref({ history: [{ kind: 'done', outcome: 'Abandoned', at: '2026-12-05T12:00:00Z' }] }) }),
    ]);
    expect(card(5).getByText(/You chose to apply again\./)).toBeTruthy();
    expect(card(5).queryByRole('button', { name: 'Different' })).toBeNull();
    expect(card(5).getByRole('button', { name: 'Apply for me' })).toBeTruthy();
    fireEvent.click(card(5).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls).toContainEqual({ method: 'POST', url: '/api/jobs/5/apply-again', body: { on: false } }));
    expect(card(6).getByText('Different scores it and lets you apply.')).toBeTruthy();
    expect(card(6).queryByRole('button', { name: 'Apply anyway?' })).toBeNull(); // a waiting copy's card has Same and Different; Apply anyway? is in the sheet
    expect(card(6).getByText(/You set it aside on/)).toBeTruthy();
  });

  it('an AI-judged copy says so; a failed check offers Check again; a similar role shows its sentence and keeps Apply for me', async () => {
    view([
      job(7, { status: 'initialized', score: null, duplicateOf: ref({ title: 'Staff SWE, Delivery' }), matchedBy: 'ai' }),
      job(8, { status: 'ingested', matchFailed: true }),
      job(9, { status: 'ingested', similarApplied: ref({ company: 'Rula', title: 'Senior Engineer, Billing' }) }),
      job(10, { status: 'ingested', similarApplied: ref({ company: 'Rula', title: 'Senior Engineer, Billing', history: [{ kind: 'applied', at: '2026-12-02T12:00:00Z' }] }) }),
    ]);
    expect(card(7).getByText(/^Looks like the same opening as/)).toBeTruthy();
    expect(card(7).getByText(/The title is different; the AI check matched the rest\./)).toBeTruthy();
    expect(card(8).getByText(/Couldn't check for reworded copies\./)).toBeTruthy();
    fireEvent.click(card(8).getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(calls).toContainEqual({ method: 'POST', url: '/api/jobs/8/run', body: { kind: 'match' } }));
    expect(card(9).getByText(/^You were rejected for another Rula role:/)).toBeTruthy();
    expect(card(9).getByText(`- applied ${shortDate('2026-12-04T12:00:00Z')}, rejected ${shortDate('2026-12-06T12:00:00Z')}.`, { exact: false })).toBeTruthy();
    expect(card(9).getByRole('button', { name: 'Apply for me' })).toBeTruthy();
    expect(card(10).getByText(/^You applied for another Rula role:/)).toBeTruthy();
  });

  it('a job ref the server sent without history still renders its notes', () => {
    const { history: _h, ...bare } = ref();
    view([job(2, { status: 'initialized', score: null, duplicateOf: bare as never }), job(3, { status: 'ingested', similarApplied: bare as never })]);
    expect(card(2).getByText(/^Looks like the same role as/)).toBeTruthy();
    expect(card(3).getByText(/^You applied for another CircleCI role:/)).toBeTruthy();
  });

  it('only a flagged, not overridden, Initialized copy is "stopped": an overridden Initialized one is being worked on; a blocked-only note ignores the AI wording', () => {
    view([
      job(2, { status: 'initialized', score: null, duplicateOf: ref(), applyAgain: true }),
      job(3, { status: 'initialized', score: null, duplicateOf: ref() }),
      job(4, { status: 'ingested', blockedBy: ref(), matchedBy: 'ai' }),
    ]);
    expect(screen.getByRole('heading', { name: 'Needs your attention' })).toBeTruthy();
    expect(card(3).getByText('Different scores it and lets you apply.')).toBeTruthy();
    expect(card(2).queryByText('Different scores it and lets you apply.')).toBeNull();
    expect(card(2).queryByRole('button', { name: 'I applied' })).toBeNull();
    expect(card(4).getByText(/^Looks like the same role as/)).toBeTruthy();
  });

  it('overridden with no job named still shows a failed check and Check again; Undo is underlined', () => {
    view([job(4, { status: 'ingested', applyAgain: true, matchFailed: true }), job(5, { status: 'ingested', applyAgain: true })]);
    expect(card(4).getByText(/You chose to apply again\./)).toBeTruthy();
    expect(card(4).getByRole('button', { name: 'Check again' })).toBeTruthy();
    expect(card(4).getByRole('button', { name: 'Undo' }).className).toMatch(/(^| )underline( |$)/); // not just hover:underline
    expect(card(5).queryByRole('button', { name: 'Check again' })).toBeNull(); // the check did not fail
  });

  it('a stopped copy is the server\'s `stopped`, also while the other job is unreadable (duplicateOf null): it waits for you, it is not "working"', () => {
    view([job(2, { status: 'initialized', score: null, duplicateOf: null, stopped: true }), job(3, { status: 'initialized', score: null, duplicateOf: null, stopped: false })]);
    expect(screen.getByRole('heading', { name: 'Needs your attention' })).toBeTruthy();
    expect(inboxGroups([job(2, { status: 'initialized', stopped: true }), job(3, { status: 'initialized' })]).failed.map((j) => j.id)).toEqual([2]);
  });

  it('eventDot: rejected red, applied green, in the Inbox amber, anything else muted', () => {
    expect(['done', 'applied', 'inbox', 'archived'].map((kind) => eventDot({ kind: kind as 'done', outcome: kind === 'done' ? 'Rejected' : undefined }))).toEqual(['bg-lo', 'bg-hi', 'bg-mid', 'bg-muted-foreground']);
    expect(eventDot({ kind: 'done', outcome: 'Abandoned' })).toBe('bg-muted-foreground');
  });

  it('a normal job shows none of the copy notes', () => {
    view([job(1, { status: 'ingested' })]);
    expect(card(1).queryByText(/Apply for me is off|same role|another .* role|Check again/)).toBeNull();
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

  it('the why line shows two lines, not one cut short, and its full text is its tooltip', () => {
    const why = 'Strong TypeScript match, but the role is on-site in Berlin four days a week and the pay band sits below your floor.';
    view([job(1, { why })]);
    const line = within(screen.getByRole('article')).getByText(why);
    expect(line.className).toMatch(/\bline-clamp-2\b/);
    expect(line.className).not.toMatch(/\btruncate\b/);
    expect(line.getAttribute('title')).toBe(why);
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
    expect(screen.getAllByRole('button').filter((b) => b.closest('article')).length).toBe(9); // the 💬 on each row, the snooze clock and chevron, Apply for me, I applied, Pass, Retry, Give PDF or text all sit inside a row
    for (const b of within(screen.getByRole('navigation')).getAllByRole('button')) expect(b.className).toMatch(/(^|\s)max-sm:min-h-10(\s|$)/); // the rail's chips too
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

describe('rail and sections', () => {
  const entry = (jobId: number, eventId = jobId): RejectedEntry => ({ jobId, eventId, score: 3, below: 5, refresh: false, at: '2026-11-20T10:00:00.000Z' });
  const rail = () => within(screen.getByRole('navigation', { name: 'Inbox sections' }));
  const item = (name: string) => rail().getByText(name).closest('button') as HTMLButtonElement;
  const items = () => rail().getAllByRole('button').map((b) => [b.children[0].textContent, b.children[1].textContent, b.getAttribute('aria-disabled')]);
  const raised = () => rail().getAllByRole('button').filter((b) => /\blg:shadow-sm\b/.test(b.className)).map((b) => b.children[0].textContent);
  const heading = (name: string) => screen.queryByRole('heading', { name });
  let scroll: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { scroll = vi.spyOn(Element.prototype, 'scrollIntoView'); });
  afterEach(() => vi.restoreAllMocks());

  it('lists Up next (due), To decide (researched) and Rejected automatically with their counts; the first enabled one is raised', () => {
    view([job(1), job(2), job(3, { status: 'initialized', progress: { step: 1, label: 'Reading' } }), job(4, { status: 'applied', followUpOn: localDay() }), job(5, { status: 'done' })], { rejected: [entry(5)] });
    expect(items()).toEqual([['Up next', '1', null], ['To decide', '2', null], [copy.rejected.title, '1', null]]);
    expect(raised()).toEqual(['Up next']);
    expect(rail().getByRole('button', { name: /Up next/ }).getAttribute('aria-current')).toBeNull();
  });

  it('Up next is aria-disabled (still focusable) when nothing is due; To decide takes the raised look', () => {
    view([job(1)]);
    expect(items()[0]).toEqual(['Up next', '0', 'true']);
    expect(item('Up next').disabled).toBe(false);
    expect(raised()).toEqual(['To decide']);
    fireEvent.click(item('Up next'));
    expect(scroll).not.toHaveBeenCalled();
  });

  it.each([
    ['Up next', 'inbox-upnext'], ['To decide', 'inbox-todecide'], [copy.rejected.title, 'inbox-rejected'],
  ])('clicking %s scrolls #%s to the top and focuses it', (label, id) => {
    view([job(1), job(4, { status: 'applied', followUpOn: localDay() }), job(5, { status: 'done' })], { rejected: [entry(5)] });
    fireEvent.click(item(label));
    const h = document.getElementById(id)!;
    expect(h.tagName).toBe('H2');
    expect(scroll.mock.contexts).toEqual([h]);
    expect(scroll).toHaveBeenCalledWith({ block: 'start' });
    expect(document.activeElement).toBe(h);
  });

  it('sections run Up next, To decide, Rejected automatically', () => {
    view([job(1), job(4, { status: 'applied', followUpOn: localDay() })]);
    const hs = screen.getAllByRole('heading', { level: 2 }).map((h) => h.id);
    expect(hs).toEqual(['inbox-upnext', 'inbox-todecide', 'inbox-rejected']);
  });

  it('with no filter: 0 rejected reads the 0 copy, its rail item enabled; n rejected reads the header and the hint', () => {
    const r = view([job(1)], { line: 6 });
    expect(screen.getByText(copy.rejected.lowEmpty(6))).toBeTruthy();
    expect(screen.getByText(copy.rejected.dupEmpty(85))).toBeTruthy();
    expect(items()[2]).toEqual([copy.rejected.title, '0', null]);
    r.unmount();
    view([job(1), job(5, { status: 'done' }), job(6, { status: 'done' })], { rejected: [entry(5), entry(6)] });
    expect(screen.getByText('2 moved to Done')).toBeTruthy();
    expect(screen.getByText(copy.rejected.hint)).toBeTruthy();
    expect(screen.queryByText(copy.rejected.lowEmpty(5))).toBeNull();
  });

  it('with no filter and nothing to decide: "Inbox clear" stands for To decide, and its rail item goes to it', () => {
    view([job(5, { status: 'done' })], { rejected: [entry(5)] });
    expect(items()[1]).toEqual(['To decide', '0', null]);
    expect(heading('To decide')).toBeNull();
    fireEvent.click(item('To decide'));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Inbox clear' }));
    expect(heading(copy.rejected.title)).toBeTruthy();
  });

  it('under a filter matching only a rejected job: To decide is absent and its rail item disabled; Rejected shows', () => {
    view([job(5, { status: 'done' })], { rejected: [entry(5)], filter: 'co5' });
    expect(heading('To decide')).toBeNull();
    expect(screen.queryByText('Inbox clear')).toBeNull();
    expect(screen.queryByText(/No jobs match/)).toBeNull();
    expect(heading(copy.rejected.title)).toBeTruthy();
    expect(items()).toEqual([['Up next', '0', 'true'], ['To decide', '0', 'true'], [copy.rejected.title, '1', null]]);
    expect(raised()).toEqual([copy.rejected.title]);
    fireEvent.click(item('To decide'));
    expect(scroll).not.toHaveBeenCalled();
  });

  it('under a filter matching only a job to decide: Rejected is absent (no 0 copy) and its rail item disabled', () => {
    view([job(1)], { filter: 'co1' });
    expect(heading('To decide')).toBeTruthy();
    expect(heading(copy.rejected.title)).toBeNull();
    expect(screen.queryByText(copy.rejected.lowEmpty(5))).toBeNull();
    expect(items()[2]).toEqual([copy.rejected.title, '0', 'true']);
  });

  it('under a filter matching only an Up next job: Up next shows alone, To decide and Rejected disabled', () => {
    view([job(4, { status: 'applied', followUpOn: localDay() })], { filter: 'co4' });
    expect(screen.getByRole('region', { name: 'Up next' })).toBeTruthy();
    expect(screen.queryByText(/No jobs match/)).toBeNull();
    expect(items().map((i) => i[2])).toEqual([null, 'true', 'true']);
  });

  it('a filter matching nothing shows "No jobs match" alone: no rail, no section', () => {
    view([job(7, { status: 'applied' })], { filter: 'zzz' });
    expect(screen.getByText(/No jobs match "zzz"/)).toBeTruthy();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryAllByRole('heading')).toEqual([]);
  });

  it('Rail on its own: a disabled item neither scrolls nor moves focus, even when its heading is on the page', () => {
    render(<><h2 id="s1" tabIndex={-1}>One</h2><Rail items={[{ id: 's1', label: 'One', count: 0, disabled: true }]} /></>);
    const b = item('One');
    b.focus();
    fireEvent.click(b);
    expect(scroll).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(b);
  });

  it('no refresh note is left: nothing reads "research refresh lowered"', () => {
    view([job(1), job(5, { status: 'done' })], { rejected: [{ ...entry(5), refresh: true }] });
    expect(document.body.textContent).not.toMatch(/research refresh lowered/);
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });
});

describe('client not named', () => {
  it('an inbox row reads "Client not named · posted by <poster chain>"; a found client reads its plain name', () => {
    view([job(1, { company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders', 'Dice'], score: 9 }), job(2, { company: 'Turing', via: ['Ladders'] })]);
    const [a, b] = screen.getAllByRole('article');
    expect(within(a).getByText('Client not named · posted by Ladders → Dice')).toBeTruthy();
    expect(within(b).getByText('Turing')).toBeTruthy();
  });
});

describe('F2: a poster shown as the company reads "posted by" its chain', () => {
  it.each(posterStates)('the inbox row %s', (_l, o) => {
    view([job(1, o), job(2, { company: 'Turing', companySource: 'client', via: ['Ladders'] })]);
    const rows = screen.getAllByRole('article');
    expect(rows.flatMap((r) => within(r).queryAllByText(POSTED_BY))).toHaveLength(1);
    expect(screen.getByText('Turing')).toBeTruthy(); // control: a found client keeps its plain name
    expect(screen.queryByText('Ladders')).toBeNull();
  });

  it.each(posterStates)('the Applied toast %s', async (_l, o) => {
    renderWithClient(<><Inbox jobs={[job(5, { ...o, error: undefined, progress: undefined })]} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /><Toaster /></>);
    fireEvent.click(screen.getByRole('button', { name: 'I applied' }));
    expect(await screen.findByText('Moved the Ladders → Dice post to Applied.')).toBeTruthy(); // a sentence names the post, never "Moved posted by …"
  });

  it.each(posterStates)('the Pass dialog %s', async (_l, o) => {
    view([job(5, { ...o, error: undefined, progress: undefined })]);
    fireEvent.click(screen.getByRole('button', { name: 'Pass' }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByRole('heading', { name: 'Pass on the Ladders → Dice post?' })).toBeTruthy();
  });

});

describe('a sentence names a client-not-named job by its post', () => {
  it('the Pass dialog reads "Pass on the Ladders post?", not "Pass on Client not named · posted by Ladders?"', async () => {
    view([job(5, { company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders'], error: undefined, progress: undefined })]);
    fireEvent.click(screen.getByRole('button', { name: 'Pass' }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByRole('heading', { name: 'Pass on the Ladders post?' })).toBeTruthy();
  });
});

describe('Up next', () => {
  // The browser's calendar day is Sun, Nov 22 2026 (local noon, so no timezone moves it).
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 22, 12));
    server.use(http.patch('*/api/jobs/:id', record('PATCH')));
    toast.dismiss(); // sonner keeps an earlier test's toasts and shows them in the next Toaster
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
    const region = screen.getByRole('region', { name: 'Up next' });
    expect(screen.getByRole('heading', { name: 'Up next' })).toBeTruthy();
    const items = within(region).getAllByRole('listitem');
    expect(items.map((i) => i.querySelector('[data-testid="up-next-name"]')?.textContent)).toEqual(['Beta - Lead', 'Acme - Engineer']);
    expect(within(items[0]).getByText('Screening')).toBeTruthy();
    expect(within(items[0]).getByText('3 days overdue')).toBeTruthy();
    expect(within(items[1]).getByText('Applied')).toBeTruthy();
    expect(within(items[1]).getByText('Due today')).toBeTruthy();
    expect(within(items[1]).getByText('No reply yet?')).toBeTruthy();
    // Above the attention group.
    expect(region.compareDocumentPosition(screen.getByRole('heading', { name: 'Needs your attention' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a client not named reads "Client not named · posted by <poster>"', () => {
    view([job(1, { followUpOn: '2026-11-22', status: 'applied', company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders'], title: 'Engineer' })]);
    expect(upNextList().getByTestId('up-next-name').textContent).toBe('Client not named · posted by Ladders - Engineer');
  });

  it.each(posterStates)('F2: a poster shown as the company %s reads "posted by" its chain', (_l, o) => {
    view([job(1, { ...o, followUpOn: '2026-11-22', status: 'applied', title: 'Engineer' })]);
    expect(upNextList().getByTestId('up-next-name').textContent).toBe(`${POSTED_BY} - Engineer`);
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

  it('Open opens the job; Dismiss clears the date; +1 week moves it to a week from today', async () => {
    const onOpen = vi.fn();
    vi.setSystemTime(new Date(2026, 11, 28, 12)); // Dec 28: a week on is in the next year
    view([job(7, { status: 'applied', followUpOn: '2026-12-20' })], { onOpen });
    fireEvent.click(upNextList().getByRole('button', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalledWith(7);
    fireEvent.click(upNextList().getByRole('button', { name: 'Dismiss' }));
    fireEvent.click(upNextList().getByRole('button', { name: '+1 week' }));
    await waitFor(() => expect(calls).toEqual([
      { method: 'PATCH', url: '/api/jobs/7', body: { followUpOn: null } },
      { method: 'PATCH', url: '/api/jobs/7', body: { followUpOn: '2027-01-04' } },
    ]));
  });

  it('Abandon asks to confirm, then moves the job to Done as Abandoned with the note; Keep sends nothing', async () => {
    view([job(7, { status: 'applied', followUpOn: '2026-11-20' })]);
    fireEvent.click(upNextList().getByRole('button', { name: 'Abandon' }));
    expect(screen.getByRole('heading', { name: /^Abandon .*\?$/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep in Applied' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls).toEqual([]);
    fireEvent.click(upNextList().getByRole('button', { name: 'Abandon' }));
    // Only Abandoned is on offer here: no outcome radios.
    expect(screen.queryAllByRole('radio')).toEqual([]);
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'No reply' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Abandon' }));
    await waitFor(() => expect(calls).toEqual([
      { method: 'PATCH', url: '/api/jobs/7/status', body: { status: 'done', from: 'applied', outcome: 'Abandoned', note: 'No reply' } },
    ]));
  });

  it('Abandon with a blank note sends no note field at all', async () => {
    view([job(7, { status: 'applied', followUpOn: '2026-11-20' })]);
    fireEvent.click(upNextList().getByRole('button', { name: 'Abandon' }));
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: '   ' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Abandon' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toStrictEqual({ status: 'done', from: 'applied', outcome: 'Abandoned' });
  });

  it('Escape on the Abandon dialog closes it and sends nothing', async () => {
    view([job(7, { status: 'applied', followUpOn: '2026-11-20' })]);
    fireEvent.click(upNextList().getByRole('button', { name: 'Abandon' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls).toEqual([]);
  });

  it('Keep returns focus to the Abandon that opened the dialog, though its click never focused it (Safari)', async () => {
    view([job(7, { status: 'applied', followUpOn: '2026-11-20' })]);
    const abandon = upNextList().getByRole('button', { name: 'Abandon' });
    fireEvent.click(abandon); // a click, not a focus: Safari does not focus a button it was clicked on
    expect(document.activeElement).not.toBe(abandon);
    fireEvent.click(screen.getByRole('button', { name: 'Keep in Applied' }));
    await waitFor(() => expect(document.activeElement).toBe(abandon));
  });

  describe('the Abandon dialog follows its job in Up next', () => {
    const A = (o = {}) => job(7, { status: 'applied', followUpOn: '2026-11-20', company: 'Alpha', ...o });
    const B = (o = {}) => job(8, { status: 'applied', followUpOn: '2026-11-21', company: 'Beta', ...o });
    const mount = (jobs: ReturnType<typeof job>[]) => {
      const qc = testQueryClient();
      const ui = (js: ReturnType<typeof job>[]) => <QueryClientProvider client={qc}><Inbox jobs={js} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /></QueryClientProvider>;
      const r = render(ui(jobs));
      return (js: ReturnType<typeof job>[]) => r.rerender(ui(js));
    };
    const openAbandon = (name: string) => fireEvent.click(within(upNextList().getAllByTestId('up-next-name').find((n) => n.textContent?.startsWith(name))?.closest('li') as HTMLElement).getByRole('button', { name: 'Abandon' }));

    it.each([
      ['the row leaves Up next while others stay', () => [B()]],
      ['the whole list empties', () => []],
    ])('%s: the dialog goes, and does not come back when the job is due again', async (_l, rest) => {
      const show = mount([A(), B()]);
      openAbandon('Alpha');
      expect(screen.getByRole('heading', { name: /^Abandon .*\?$/ })).toBeTruthy();
      show(rest());
      expect(screen.queryByRole('dialog')).toBeNull();
      show([A(), B()]);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(calls).toEqual([]);
    });

    it('a list that merely reorders keeps the dialog, and confirming sends the job it names', async () => {
      const show = mount([A(), B()]);
      openAbandon('Alpha');
      show([A({ followUpOn: '2026-11-22' }), B()]); // Alpha now sorts after Beta
      expect(screen.getByRole('heading', { name: /^Abandon .*\?$/ }).textContent).toContain('Alpha');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Abandon' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/7/status', body: { status: 'done', from: 'applied', outcome: 'Abandoned' } }]));
    });
  });

  it('while a Dismiss request is out, the card\'s other actions are disabled; they come back when it settles', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(http.patch('*/api/jobs/:id', async () => { await gate; return new HttpResponse(null, { status: 200 }); }));
    view([job(7, { status: 'applied', followUpOn: '2026-11-20' })]);
    const b = (name: string) => upNextList().getByRole('button', { name });
    const off = (name: string) => b(name).getAttribute('aria-disabled') === 'true';
    fireEvent.click(b('Dismiss'));
    await waitFor(() => expect(off('Abandon')).toBe(true));
    expect([off('Dismiss'), off('+1 week')]).toEqual([true, true]);
    expect(off('Open')).toBe(false);
    release();
    await waitFor(() => expect(off('Abandon')).toBe(false));
    expect([off('Dismiss'), off('+1 week')]).toEqual([false, false]);
  });

  it('while an Abandon request is out, Dismiss, +1 week and Abandon are disabled: a press on them sends nothing; they come back when it settles', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let hits = 0;
    server.use(http.patch('*/api/jobs/:id/status', async () => { hits++; await gate; return new HttpResponse(null, { status: 200 }); }));
    view([job(7, { status: 'applied', followUpOn: '2026-11-20' }), job(8, { status: 'applied', followUpOn: '2026-11-21' })]);
    fireEvent.click(upNextList().getAllByRole('button', { name: 'Abandon' })[0]);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Abandon' }));
    await waitFor(() => expect(hits).toBe(1));
    const all = (name: string) => upNextList().getAllByRole('button', { name });
    await waitFor(() => expect(['Dismiss', '+1 week', 'Abandon'].every((n) => all(n).every((x) => x.ariaDisabled === 'true'))).toBe(true));
    fireEvent.click(all('Abandon').at(-1) as HTMLElement);
    fireEvent.click(all('Dismiss').at(-1) as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(hits).toBe(1);
    expect(calls).toEqual([]);
    release();
    await waitFor(() => expect(upNextList().getAllByRole('button', { name: 'Abandon' }).map((x) => x.ariaDisabled)).toEqual([null, null]));
    expect(hits).toBe(1);
  });

  const undoIn = async (text: string) => within((await screen.findByText(text)).closest('li') as HTMLElement).getByRole('button', { name: 'Undo' });

  it('Dismiss toasts "Follow-up cleared." and Undo puts back the date and its reason', async () => {
    renderWithClient(<><Inbox jobs={[job(7, { status: 'applied', followUpOn: '2026-11-20', followUpReason: 'No reply yet?' })]} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /><Toaster /></>);
    fireEvent.click(upNextList().getByRole('button', { name: 'Dismiss' }));
    fireEvent.click(await undoIn('Follow-up for Co7 · Engineer cleared.'));
    await waitFor(() => expect(calls).toEqual([
      { method: 'PATCH', url: '/api/jobs/7', body: { followUpOn: null } },
      { method: 'PATCH', url: '/api/jobs/7', body: { followUpOn: '2026-11-20', followUpReason: 'No reply yet?' } },
    ]));
  });

  it('+1 week toasts "Follow-up moved to <day>." and Undo puts back the date (a job with no reason sends none)', async () => {
    renderWithClient(<><Inbox jobs={[job(7, { status: 'applied', followUpOn: '2026-11-20' })]} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /><Toaster /></>);
    fireEvent.click(upNextList().getByRole('button', { name: '+1 week' }));
    fireEvent.click(await undoIn('Follow-up for Co7 · Engineer moved to Sun, Nov 29.'));
    await waitFor(() => expect(calls).toEqual([
      { method: 'PATCH', url: '/api/jobs/7', body: { followUpOn: '2026-11-29' } },
      { method: 'PATCH', url: '/api/jobs/7', body: { followUpOn: '2026-11-20' } },
    ]));
  });

  it('a poster job is named by its post in the Up next toast', async () => {
    renderWithClient(<><Inbox jobs={[job(7, { status: 'applied', followUpOn: '2026-11-20', company: 'Ladders', companySource: 'poster', via: ['Ladders'] })]} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /><Toaster /></>);
    fireEvent.click(upNextList().getByRole('button', { name: 'Dismiss' }));
    expect(await screen.findByText('Follow-up for the Ladders post · Engineer cleared.')).toBeTruthy();
  });

  it('Undo focuses the job\'s Up next row once it is back, unless the user moved focus meanwhile', async () => {
    renderWithClient(<><Inbox jobs={[job(7, { status: 'applied', followUpOn: '2026-11-20' })]} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /><Toaster /></>);
    const row = () => upNextList().getAllByRole('listitem')[0];
    fireEvent.click(upNextList().getByRole('button', { name: '+1 week' }));
    fireEvent.click(await undoIn('Follow-up for Co7 · Engineer moved to Sun, Nov 29.'));
    await waitFor(() => expect(document.activeElement).toBe(row()));
    toast.dismiss();
    fireEvent.click(upNextList().getByRole('button', { name: 'Dismiss' }));
    fireEvent.click(await undoIn('Follow-up for Co7 · Engineer cleared.'));
    const open = upNextList().getByRole('button', { name: 'Open' });
    open.focus();
    await waitFor(() => expect(calls).toHaveLength(4));
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement).toBe(open);
  });

  it('rows carry a follow-up badge: plain when later, amber when due today, red when overdue', () => {
    view([job(1, { followUpOn: '2026-11-25' }), job(2, { followUpOn: '2026-11-22' }), job(3, { followUpOn: '2026-11-21' })]);
    const badge = (id: number) => within(screen.getAllByRole('article').find((a) => a.textContent?.includes(`Co${id}`)) as HTMLElement).getByText(/^Follow up /);
    expect(badge(1).textContent).toBe('Follow up Nov 25');
    expect(badge(1).className).not.toMatch(/text-mid|text-lo/);
    expect(badge(2).className).toMatch(/text-mid/);
    expect(badge(3).className).toMatch(/text-lo/);
  });

  describe('a job added by hand', () => {
    const hand = (o: Partial<JobSummary> = {}) => job(1, { byHand: true, score: null, why: 'A reason', status: 'ingested', ...o });
    it('shows badge, "No score yet." and Score it in place of the why line; Score it posts a score run and does not open the row', async () => {
      const onOpen = vi.fn();
      view([hand()], { onOpen });
      expect(screen.getByText('Added by hand').parentElement?.textContent).toContain('No score yet.'); // one line on the row
      expect(screen.getByText(/No score yet\./)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Score it' }).className).toMatch(/(^|\s)underline(\s|$)/);
      expect(screen.queryByText('A reason')).toBeNull();
      expect(screen.getByTestId('score').textContent).toBe('-no score');
      fireEvent.click(screen.getByRole('button', { name: 'Score it' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'score' } }]));
      expect(onOpen).not.toHaveBeenCalled();
    });
    it.each([
      ['scored', { score: 7 }],
      ['working', { progress: { step: 1, label: 'Reading' } }],
      ['failed', { error: { run: 'score', kind: 'unknown', message: 'x' } }],
    ] as const)('a %s hand job has no hand line', (_l, o) => {
      view([hand(o as never)]);
      expect(screen.queryByText('Added by hand')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Score it' })).toBeNull();
    });
    it('with no profile: "No score yet: set up your profile." and no Score it', () => {
      view([hand()], { noProfile: true });
      expect(screen.getByText('No score yet: set up your profile.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Score it' })).toBeNull();
    });
    it('I11: an unscored hand job lists after the scored ones', () => {
      view([hand({ id: 1 }), job(2, { status: 'ingested', score: 3 }), job(3, { status: 'ingested', score: 8 })]);
      expect([...document.querySelectorAll('article')].map((a) => a.getAttribute('data-job-id'))).toEqual(['3', '2', '1']);
    });
  });
});

describe('Apply for me and Select', () => {
  const posts: unknown[] = [];
  let skip: { id: number; why: string }[] = [];
  let hold: Promise<void> | null = null;
  beforeEach(() => {
    posts.length = 0; skip = []; hold = null;
    server.use(
      http.post('*/api/apply', async ({ request }) => {
        const { ids } = (await request.json()) as { ids: number[] };
        posts.push(ids);
        await hold;
        const out = ids.filter((id) => !skip.some((s) => s.id === id));
        return HttpResponse.json({ queued: out.map((jobId) => ({ jobId, runId: 100 + jobId })), skipped: skip.filter((s) => ids.includes(s.id)) });
      }),
      http.get('*/api/apply/basics', () => HttpResponse.json({ fullName: 'Alex Rivera', email: 'alex@example.com', phone: null, city: null })),
      http.get('*/api/profile', () => HttpResponse.json({ apply: {} })),
      http.put('*/api/profile', () => new HttpResponse(null, { status: 204 })),
    );
  });
  // The App has the profile cached: confirmed basics start at once, anything else asks first.
  const at = (jobs: JobSummary[], p: Partial<React.ComponentProps<typeof Inbox>> = {}, confirmed = true, toasts = false) => {
    const qc = testQueryClient();
    if (confirmed) qc.setQueryData(['profile'], { apply: { basicsConfirmed: true } });
    return render(<QueryClientProvider client={qc}><Inbox jobs={jobs} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} {...p} />{toasts && <Toaster />}</QueryClientProvider>);
  };
  const apply = (name = 'Apply for me') => screen.getByRole('button', { name });
  const box = (company: string) => within(screen.getByText(company).closest('article') as HTMLElement).getByRole('checkbox', { name: 'Select' });

  it('applying job not listed: a job with an open run has left the Inbox', () => {
    at([job(1), job(2, { applying: { runId: 7, state: 'running' } })]);
    expect(screen.getAllByRole('article').map((a) => a.getAttribute('data-job-id'))).toEqual(['1']);
    expect(screen.getByText('1 researched, best fit first')).toBeTruthy();
  });

  it.each(['queued', 'starting', 'running', 'waiting', 'review', 'submitting', 'confirm'] as const)('a %s run keeps its job out of To decide and Up next', (state) => {
    const due = { followUpOn: '2000-01-01', followUpReason: null };
    at([job(1, due), job(2, { ...due, applying: { runId: 7, state } })]);
    expect(screen.getAllByRole('article').map((a) => a.getAttribute('data-job-id'))).toEqual(['1']);
    expect(screen.getAllByTestId('up-next-name').map((e) => e.textContent)).toEqual(['Co1 - Engineer']);
  });

  it('a stopped run puts the job back: listed (in Up next too) with Open run, I applied and Pass, no Apply for me or box', async () => {
    const onOpenRun = vi.fn(), onOpen = vi.fn();
    at([job(1), job(2, { followUpOn: '2000-01-01', applying: { runId: 7, state: 'stopped' } })], { onOpenRun, onOpen });
    expect(screen.getAllByTestId('up-next-name').map((e) => e.textContent)).toEqual(['Co2 - Engineer']);
    const row = document.querySelector('article[data-job-id="2"]') as HTMLElement;
    expect(within(row).queryByRole('button', { name: 'Apply for me' })).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'Open run' }));
    expect(onOpenRun).toHaveBeenCalledWith(7, 2);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(within(row).queryByRole('checkbox')).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'I applied' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/2/status', body: { status: 'applied', from: 'ingested', today: localDay() } }]));
  });

  it('Apply for me POSTs {ids:[id]} and opens the panel on the queued run; the row does not open', async () => {
    const onOpenRun = vi.fn(), onOpen = vi.fn();
    at([job(5)], { onOpenRun, onOpen });
    fireEvent.click(apply());
    await waitFor(() => expect(onOpenRun).toHaveBeenCalledWith(105, 5));
    expect(posts).toEqual([[5]]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('two clicks before the first POST answers send one request', async () => {
    let go: () => void = noop;
    hold = new Promise((r) => { go = r; });
    const onOpenRun = vi.fn();
    at([job(5)], { onOpenRun });
    fireEvent.click(apply());
    fireEvent.click(apply());
    await waitFor(() => expect(posts).toHaveLength(1));
    go();
    await waitFor(() => expect(onOpenRun).toHaveBeenCalledTimes(1));
    expect(posts).toEqual([[5]]);
  });

  it('a skipped job toasts why and opens no run', async () => {
    skip = [{ id: 5, why: 'url-refused' }];
    const onOpenRun = vi.fn();
    at([job(5)], { onOpenRun }, true, true);
    fireEvent.click(apply());
    expect(await screen.findByText("Couldn't start Co5: the agent doesn't open this job's link.")).toBeTruthy();
    expect(onOpenRun).not.toHaveBeenCalled();
    act(() => { toast.dismiss(); });
  });

  it('Select + two ticks → Apply for me (2) posts the ids in best-fit order, opens no run and leaves select mode', async () => {
    const onOpenRun = vi.fn();
    at([job(1, { score: 4 }), job(2, { score: 9 }), job(3, { score: 6 })], { onOpenRun });
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Select' })).toBeNull();
    expect(screen.getByText('0 selected')).toBeTruthy();
    expect(apply('Apply for me (0)').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(box('Co1'));
    fireEvent.click(box('Co2'));
    expect(screen.getByText('2 selected')).toBeTruthy();
    expect(screen.getByText('One at a time, best fit first')).toBeTruthy();
    fireEvent.click(apply('Apply for me (2)'));
    await waitFor(() => expect(posts).toEqual([[2, 1]]));
    await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
    expect(onOpenRun).not.toHaveBeenCalled();
  });

  it('a refusal in a bulk start is named beside the count queued', async () => {
    skip = [{ id: 1, why: 'no-url' }];
    at([job(1), job(2), job(3)], {}, true, true);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    for (const c of ['Co1', 'Co2', 'Co3']) fireEvent.click(box(c));
    fireEvent.click(apply('Apply for me (3)'));
    expect(await screen.findByText("Queued 2; couldn't start Co1: the job has no link to apply on.")).toBeTruthy();
    act(() => { toast.dismiss(); });
  });

  it('a bulk start that queues nothing keeps select mode and the ticks', async () => {
    skip = [{ id: 1, why: 'open' }];
    at([job(1), job(2)]);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(box('Co1'));
    fireEvent.click(apply('Apply for me (1)'));
    await waitFor(() => expect(posts).toEqual([[1]]));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText('1 selected')).toBeTruthy();
  });

  it('on phones the select box has a 40 px hit area (measured in Chrome)', () => {
    at([job(1)]);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(box('Co1').closest('label')?.className).toMatch(/(^|\s)max-sm:size-10(\s|$)/);
  });

  it('an unticked box comes off the count; ticking does not open the job', () => {
    const onOpen = vi.fn();
    at([job(1), job(2)], { onOpen });
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(box('Co1'));
    fireEvent.click(box('Co2'));
    fireEvent.click(box('Co1'));
    expect(screen.getByText('1 selected')).toBeTruthy();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('Clear leaves select mode and sends nothing; Select again starts from none', async () => {
    at([job(1), job(2)]);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(box('Co1'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText(/selected$/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(screen.getByText('0 selected')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(posts).toEqual([]);
  });

  it('C2: a job the agent already applied to shows View application (opens its record) instead of Apply for me, with no box; I applied and Pass stay', () => {
    const onOpen = vi.fn();
    at([job(1, { agentApplied: true }), job(2)], { onOpen });
    const row = document.querySelector('article[data-job-id="1"]') as HTMLElement;
    expect(within(row).queryByRole('button', { name: 'Apply for me' })).toBeNull();
    expect(within(row).getByRole('button', { name: 'I applied' })).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'View application' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(within(row).queryByRole('checkbox')).toBeNull();
    expect(within(document.querySelector('article[data-job-id="2"]') as HTMLElement).queryByRole('button', { name: 'View application' })).toBeNull();
  });

  it('C2: an already-submitted refusal toasts "You already applied to <company> through the agent."', async () => {
    skip = [{ id: 5, why: 'already-submitted' }];
    at([job(5)], {}, true, true);
    fireEvent.click(apply());
    expect(await screen.findByText('You already applied to Co5 through the agent.')).toBeTruthy();
    act(() => { toast.dismiss(); });
  });

  it('a by-hand job with no URL has no Apply for me and no box; I applied and Pass stay', () => {
    at([job(1, { byHand: true, url: '' }), job(2)]);
    const hand = screen.getByText('Co1').closest('article') as HTMLElement;
    expect(within(hand).queryByRole('button', { name: 'Apply for me' })).toBeNull();
    expect(within(hand).getByRole('button', { name: 'I applied' })).toBeTruthy();
    expect(within(hand).getByRole('button', { name: 'Pass' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(within(hand).queryByRole('checkbox')).toBeNull();
    expect(box('Co2')).toBeTruthy();
  });

  it('only To decide rows offer it: a failed read (Needs your attention) or a job being read does not', () => {
    at([job(1, { status: 'initialized', error: { run: 'read', kind: 'removed', message: 'gone' } }), job(2, { status: 'initialized', progress: { step: 1, label: 'Reading' } })]);
    expect(screen.getAllByRole('article')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Apply for me' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Select' })).toBeNull();
  });

  it('in select mode only To decide rows get a box', () => {
    at([job(1, { status: 'initialized', error: { run: 'read', kind: 'removed', message: 'gone' } }), job(2, { status: 'initialized', progress: { step: 1, label: 'Reading' } }), job(3)]);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(screen.getAllByRole('checkbox').map((c) => c.closest('article')?.getAttribute('data-job-id'))).toEqual(['3']);
  });

  it('I applied unchanged: it PATCHes applied and posts nothing to apply', async () => {
    at([job(5)]);
    fireEvent.click(screen.getByRole('button', { name: 'I applied' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/5/status', body: { status: 'applied', from: 'ingested', today: localDay() } }]));
    expect(posts).toEqual([]);
  });

  describe('basics not confirmed', () => {
    it('Apply for me asks for the basics first and posts nothing; Cancel closes it', async () => {
      at([job(5)], {}, false);
      fireEvent.click(apply());
      expect(await screen.findByText('Before the agent starts')).toBeTruthy();
      expect(await screen.findByDisplayValue('Alex Rivera')).toBeTruthy();
      expect(posts).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByText('Before the agent starts')).toBeNull();
    });

    it('4 selected, the best fit refused: one request, 3 queued, the refusal named, the card closed', async () => {
      skip = [{ id: 2, why: 'url-refused' }];
      at([job(1, { score: 4 }), job(2, { score: 9 }), job(3, { score: 6 }), job(4, { score: 5 })], {}, false, true);
      fireEvent.click(screen.getByRole('button', { name: 'Select' }));
      for (const c of ['Co1', 'Co2', 'Co3', 'Co4']) fireEvent.click(box(c));
      fireEvent.click(apply('Apply for me (4)'));
      fireEvent.click(await screen.findByRole('button', { name: 'Save and start' }));
      expect(await screen.findByText("Queued 3; couldn't start Co2: the agent doesn't open this job's link.")).toBeTruthy();
      expect(posts).toEqual([[2, 3, 4, 1]]);
      expect(screen.queryByText('Before the agent starts')).toBeNull();
      expect(screen.queryByRole('checkbox')).toBeNull();
      act(() => { toast.dismiss(); });
    });

    it('every selected job refused: the card stays with the reason, select mode stays', async () => {
      skip = [{ id: 1, why: 'open' }, { id: 2, why: 'not-in-inbox' }];
      at([job(1), job(2)], {}, false);
      fireEvent.click(screen.getByRole('button', { name: 'Select' }));
      fireEvent.click(box('Co1'));
      fireEvent.click(box('Co2'));
      fireEvent.click(apply('Apply for me (2)'));
      fireEvent.click(await screen.findByRole('button', { name: 'Save and start' }));
      expect(await screen.findByText("Couldn't start: the agent is already applying for this job; the job is no longer in the Inbox.")).toBeTruthy();
      expect(screen.getByText('Before the agent starts')).toBeTruthy();
      expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    });

    it('Clear from the Select bar drops its basics card: Select again shows none', async () => {
      at([job(1), job(2)], {}, false);
      fireEvent.click(screen.getByRole('button', { name: 'Select' }));
      fireEvent.click(box('Co1'));
      fireEvent.click(apply('Apply for me (1)'));
      expect(await screen.findByText('Before the agent starts')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
      fireEvent.click(screen.getByRole('button', { name: 'Select' }));
      expect(screen.queryByText('Before the agent starts')).toBeNull();
      expect(posts).toEqual([]);
    });

    it('folding To decide while selecting ends the selection and drops the bulk basics card', async () => {
    at([job(1), job(2)], {}, false);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(box('Co1'));
    fireEvent.click(apply('Apply for me (1)'));
    expect(await screen.findByText('Before the agent starts')).toBeTruthy();
    const t = within(screen.getByRole('heading', { name: 'To decide' })).getByRole('button');
    fireEvent.click(t); fireEvent.click(t);
    expect(screen.queryByText('1 selected')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(screen.queryByText('Before the agent starts')).toBeNull();
    expect(screen.getByText('0 selected')).toBeTruthy();
  });

  it('folding To decide keeps a single row\'s basics card: it is the row\'s, not the Select bar\'s', async () => {
    at([job(1), job(2)], {}, false);
    fireEvent.click(within(screen.getByText('Co1').closest('article') as HTMLElement).getByRole('button', { name: 'Apply for me' }));
    expect(await screen.findByText('Before the agent starts')).toBeTruthy();
    const t = within(screen.getByRole('heading', { name: 'To decide' })).getByRole('button');
    fireEvent.click(t); fireEvent.click(t);
    expect(screen.getByText('Before the agent starts')).toBeTruthy();
  });

  it('Start anyway posts the one job and opens its run', async () => {
      const onOpenRun = vi.fn();
      at([job(5)], { onOpenRun }, false);
      fireEvent.click(apply());
      fireEvent.click(await screen.findByRole('button', { name: 'Save and start' }));
      await waitFor(() => expect(onOpenRun).toHaveBeenCalledWith(105, 5));
      expect(posts).toEqual([[5]]);
      await waitFor(() => expect(screen.queryByText('Before the agent starts')).toBeNull());
    });

    it('Apply for me (2): the basics card starts the best fit, then the rest go to the queue; no run opens', async () => {
      const onOpenRun = vi.fn();
      at([job(1, { score: 4 }), job(2, { score: 9 }), job(3, { score: 6 })], { onOpenRun }, false);
      fireEvent.click(screen.getByRole('button', { name: 'Select' }));
      fireEvent.click(box('Co1'));
      fireEvent.click(box('Co3'));
      fireEvent.click(box('Co2'));
      fireEvent.click(apply('Apply for me (3)'));
      fireEvent.click(await screen.findByRole('button', { name: 'Save and start' }));
      await waitFor(() => expect(posts).toEqual([[2, 3, 1]]));
      await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
      expect(screen.queryByText('Before the agent starts')).toBeNull();
      expect(onOpenRun).not.toHaveBeenCalled();
    });
  });
});

describe('focus after a row action removes its row', () => {
  // A small live server: the list is `store`; I applied and Apply for me change it, so rows leave the way they do in the app.
  let store: JobSummary[];
  let hold: Promise<void> | null;
  let skip: number[];
  let keep: boolean;
  const posts: number[][] = [];
  beforeEach(() => {
    hold = null; skip = []; keep = false; posts.length = 0;
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: store, noProfile: false, rejected: [], line: 5 })),
      http.patch('*/api/jobs/:id/status', async ({ request, params }) => {
        const { status } = (await request.json()) as { status: JobSummary['status'] };
        await hold;
        store = store.map((j) => (j.id === Number(params.id) ? { ...j, status } : j));
        return new HttpResponse(null, { status: 200 });
      }),
      http.post('*/api/apply', async ({ request }) => {
        const { ids } = (await request.json()) as { ids: number[] };
        posts.push(ids);
        await hold;
        const queued = ids.filter((id) => !skip.includes(id));
        if (!keep) store = store.map((j) => (queued.includes(j.id) ? { ...j, applying: { runId: 100 + j.id, state: 'queued' } } : j));
        return HttpResponse.json({ queued: queued.map((jobId) => ({ jobId, runId: 100 + jobId })), skipped: ids.filter((id) => skip.includes(id)).map((id) => ({ id, why: 'open' })) });
      }),
      http.get('*/api/apply/basics', () => HttpResponse.json({ fullName: 'Alex Rivera', email: 'alex@example.com', phone: null, city: null })),
      http.get('*/api/profile', () => HttpResponse.json({ apply: {} })),
      http.put('*/api/profile', () => new HttpResponse(null, { status: 204 })),
    );
  });
  afterEach(() => { act(() => { toast.dismiss(); }); }); // a toast left up would answer the next test's query
  const rows = (...ids: number[]) => ids.map((id) => job(id, { score: 10 - id }));
  const Live = ({ only, filter }: { only?: number[]; filter?: string }) => {
    const q = useJobs();
    return q.data ? <Inbox jobs={q.data.jobs.filter((j) => !only || only.includes(j.id))} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} filter={filter} /> : null;
  };
  const mount = async (jobs: JobSummary[], o: { only?: number[]; filter?: string; around?: React.ReactNode; confirmed?: boolean } = {}) => {
    store = jobs;
    const qc = testQueryClient();
    if (o.confirmed !== false) qc.setQueryData(['profile'], { apply: { basicsConfirmed: true } });
    render(<QueryClientProvider client={qc}>{o.around}<div role="tabpanel" data-state="active"><Live only={o.only} filter={o.filter} /></div><Toaster /></QueryClientProvider>);
    await waitFor(() => expect(document.querySelector('h2[data-focus-home]')).toBeTruthy());
  };
  const art = (id: number) => document.querySelector<HTMLElement>(`article[data-job-id="${id}"]`)!;
  const btn = (id: number, name: string) => within(art(id)).getByRole('button', { name });
  const press = (id: number, name: string) => { const b = btn(id, name); b.focus(); fireEvent.click(b); return b; };
  const focused = (el: () => Element | null) => waitFor(() => expect(document.activeElement).toBe(el()));
  // Long enough for the hand-on's frame loop to run and act (it acts within a few frames of the row going); a "stays put" check waits this out.
  const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 200)));
  const heading = (name: string) => screen.getByRole('heading', { name });
  const gate = () => { let release!: () => void; hold = new Promise<void>((r) => { release = r; }); return release; };

  it('I applied hands focus to the next row, else the previous, else the To decide or Inbox clear heading', async () => {
    await mount(rows(1, 2, 3));
    press(2, 'I applied');
    await focused(() => art(3));
    press(3, 'I applied');
    await focused(() => art(1));
    press(1, 'I applied');
    await focused(() => heading('Inbox clear'));
  });

  it('I applied leaves focus alone when the user moved it before the row went', async () => {
    await mount(rows(1, 2));
    const b = press(1, 'I applied');
    b.blur(); // the user clicked off to blank page, before the list showed the row gone
    await waitFor(() => expect(art(1)).toBeNull());
    await settle();
    expect(document.activeElement).toBe(document.body);
  });

  it('I applied hands focus on without checkVisibility (Safari before 17.4)', async () => {
    const saved = Element.prototype.checkVisibility;
    delete (Element.prototype as { checkVisibility?: unknown }).checkVisibility;
    try {
      await mount(rows(1, 2, 3));
      press(2, 'I applied');
      await focused(() => art(3));
    } finally { Element.prototype.checkVisibility = saved; }
  });

  describe('Snooze on a card', () => {
    beforeEach(() => {
      localStorage.clear();
      server.use(
        http.patch('*/api/jobs/:id/status', async ({ params }) => { store = store.map((j) => (j.id === Number(params.id) ? { ...j, status: 'snoozed' } : j)); return HttpResponse.json({ eventId: 1 }); }),
        http.post('*/api/jobs/:id/status/undo', ({ params }) => { store = store.map((j) => (j.id === Number(params.id) ? { ...j, status: 'ingested' } : j)); return HttpResponse.json({}); }),
      );
    });
    const viaSpecify = async (id: number) => {
      const chevron = btn(id, 'Choose snooze time');
      chevron.focus(); fireEvent.pointerDown(chevron, { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Specify a date…' }));
      return within(await screen.findByRole('dialog', { name: /^Snooze .* until$/ }));
    };

    it('hands focus to the next card', async () => {
      await mount(rows(1, 2, 3));
      press(2, 'Snooze for 1 day');
      await focused(() => art(3));
    });

    it('Undo puts focus on the restored card', async () => {
      await mount(rows(1, 2, 3));
      press(2, 'Snooze for 1 day');
      await focused(() => art(3));
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(art(2)).toBeTruthy());
      await focused(() => art(2));
    });

    it('a refused Undo of the snooze hands focus on again, not <body>', async () => {
      await mount(rows(1, 2, 3));
      press(2, 'Snooze for 1 day');
      await focused(() => art(3));
      const undo = await screen.findByRole('button', { name: 'Undo' });
      server.use(http.post('*/api/jobs/:id/status/undo', () => HttpResponse.json({ message: 'no' }, { status: 409 })));
      act(() => undo.focus());
      fireEvent.click(undo);
      await focused(() => art(3));
    });

    it('Specify: Cancel and Escape go back to that card\'s chevron; a snooze from it hands focus to the next card', async () => {
      await mount(rows(1, 2, 3));
      fireEvent.click((await viaSpecify(2)).getByRole('button', { name: 'Cancel' }));
      await focused(() => btn(2, 'Choose snooze time'));
      await viaSpecify(2);
      fireEvent.keyDown(screen.getByRole('dialog', { name: /^Snooze .* until$/ }), { key: 'Escape' });
      await focused(() => btn(2, 'Choose snooze time'));
      fireEvent.click((await viaSpecify(2)).getByRole('button', { name: 'Snooze' }));
      await focused(() => art(3));
    });
  });

  it('a refused Undo on the I applied toast hands focus on again, not <body>', async () => {
    await mount(rows(1, 2, 3));
    press(2, 'I applied');
    await focused(() => art(3));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    server.use(http.patch('*/api/jobs/:id/status', () => HttpResponse.json({ message: 'no' }, { status: 400 })));
    act(() => undo.focus()); // as a click or a Tab leaves it: the button keeps focus through the toast's exit, then goes, and focus with it
    fireEvent.click(undo);
    await focused(() => art(3));
  });

  it('Undo on the I applied toast focuses the restored row', async () => {
    await mount(rows(1, 2, 3));
    press(2, 'I applied');
    await focused(() => art(3));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(art(2)).toBeTruthy());
    await focused(() => art(2));
  });

  describe('Apply for me', () => {
    it('on one row hands focus to the next row once it is queued', async () => {
      const release = gate();
      await mount(rows(1, 2, 3));
      press(1, 'Apply for me');
      await waitFor(() => expect(posts).toEqual([[1]]));
      expect(document.activeElement).toBe(btn(1, 'Apply for me')); // nothing moves while the POST is out
      release();
      await focused(() => art(2));
    });

    it('a skipped row keeps focus on its button', async () => {
      skip = [1];
      await mount(rows(1, 2));
      const b = press(1, 'Apply for me');
      await waitFor(() => expect(screen.getByText(/Couldn't start Co1/)).toBeTruthy());
      await settle();
      expect(document.activeElement).toBe(b);
    });

    it('with none queued nothing moves, even when focus was already on the page', async () => {
      skip = [1];
      await mount(rows(1, 2));
      fireEvent.click(btn(1, 'Apply for me')); // no focus on the button: <body>, which a hand-on would take
      await waitFor(() => expect(screen.getByText(/Couldn't start Co1/)).toBeTruthy());
      await settle();
      expect(document.activeElement).toBe(document.body);
    });

    it('a row still listed after the refetch is not gone: nothing moves', async () => {
      keep = true;
      await mount(rows(1, 2));
      fireEvent.click(btn(1, 'Apply for me'));
      await waitFor(() => expect(posts).toEqual([[1]]));
      await settle();
      expect(document.activeElement).toBe(document.body);
      // The hand-on keeps looking for the row for 60 frames; unmounting ends it (the row is "gone") before it can act in the next test.
      cleanup(); await settle();
    });

    it('a user who moved focus while the POST was out keeps it where they put it', async () => {
      const release = gate();
      await mount(rows(1, 2));
      const b = press(1, 'Apply for me');
      await waitFor(() => expect(posts).toEqual([[1]]));
      b.blur();
      release();
      await waitFor(() => expect(art(1)).toBeNull());
      await settle();
      expect(document.activeElement).toBe(document.body);
    });

    describe('on selected rows', () => {
      const select = (...ids: number[]) => {
        fireEvent.click(screen.getByRole('button', { name: 'Select' }));
        for (const id of ids) fireEvent.click(within(art(id)).getByRole('checkbox', { name: 'Select' }));
      };
      const bar = (n: number) => screen.getByRole('button', { name: `Apply for me (${n})` });

      it('hands focus to the row after the last queued one; a row between selected ones is not the heir', async () => {
        await mount(rows(1, 2, 3, 4));
        select(1, 3);
        bar(2).focus(); fireEvent.click(bar(2));
        await focused(() => art(4));
      });

      it('a skipped row is a valid heir, and only queued rows count as gone', async () => {
        skip = [2];
        await mount(rows(1, 2, 3));
        select(1, 2);
        bar(2).focus(); fireEvent.click(bar(2)); // the Select bar goes with the run: its button had the focus
        await focused(() => art(2));
        expect(art(1)).toBeNull();
      });

      it('the last row queued goes to the heading', async () => {
        await mount(rows(1, 2));
        select(1, 2);
        bar(2).focus(); fireEvent.click(bar(2));
        await focused(() => heading('Inbox clear'));
      });
    });

    describe('from the basics card', () => {
      const start = async () => { const save = await screen.findByRole('button', { name: 'Save and start' }); save.focus(); fireEvent.click(save); };

      it('queued: focus goes to the heir row though the user was in the card', async () => {
        await mount(rows(1, 2, 3), { confirmed: false });
        fireEvent.click(btn(1, 'Apply for me'));
        await start();
        await focused(() => art(2));
      });

      it('none queued: the card stays and nothing moves', async () => {
        skip = [1];
        await mount(rows(1, 2), { confirmed: false });
        fireEvent.click(btn(1, 'Apply for me'));
        await start();
        await waitFor(() => expect(screen.getByText(/Couldn't start/)).toBeTruthy());
        await settle();
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save and start' }));
      });
    });
  });

  describe('under a filter, the last matching row leaving', () => {
    const filterInput = <input aria-label="Filter" />;
    it('goes to Up next', async () => {
      await mount([...rows(1), job(4, { status: 'applied', followUpOn: localDay() })], { filter: 'f', around: filterInput });
      press(1, 'I applied');
      await focused(() => screen.getByRole('heading', { name: /^Up next/ }));
    });

    it('else the Filter input', async () => {
      await mount(rows(1), { filter: 'f', around: filterInput });
      press(1, 'I applied');
      await focused(() => screen.getByLabelText('Filter'));
    });

    it('else the side panel\'s selected tab (never a main-page tab)', async () => {
      const around = <><div role="tablist"><button role="tab" aria-selected="true">Inbox</button></div><aside><div role="tablist"><button role="tab" aria-selected="false">Run</button><button role="tab" aria-selected="true">Chat</button></div></aside></>;
      await mount(rows(1), { filter: 'f', around });
      press(1, 'I applied');
      await focused(() => screen.getByRole('tab', { name: 'Chat' }));
    });
  });
});

describe('Snoozed section', () => {
  // The browser's calendar day is Sun, Nov 22 2026 (local noon); a snoozed job wakes Tue, Nov 24 at 3:30 PM unless a test says otherwise.
  const snoozedJob = (id: number, o: Partial<JobSummary> = {}) => job(id, { status: 'snoozed', snoozedFrom: 'applied', statusChangedAt: '2026-11-19T12:00:00', snoozeUntil: new Date(2026, 10, 24, 15, 30).toISOString(), ...o });
  const withToaster = (jobs: JobSummary[]) => renderWithClient(<><Inbox jobs={jobs} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /><Toaster /></>);
  const fold = () => within(screen.getByRole('heading', { name: 'Snoozed' })).getByRole('button');
  const open = () => fireEvent.click(fold());
  const patches: { id: string; body: unknown }[] = [];
  let failIds: string[] = [];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 22, 12));
    toast.dismiss();
    patches.length = 0; failIds = [];
    server.use(http.patch('*/api/jobs/:id/status', async ({ request, params }) => {
      patches.push({ id: String(params.id), body: await request.json() });
      return failIds.includes(String(params.id)) ? HttpResponse.json({ error: 'Server is busy.' }, { status: 500 }) : HttpResponse.json({ eventId: 7 });
    }));
  });
  afterEach(() => vi.useRealTimers());

  it('is folded by default and lists snoozed jobs with their badge and meta line, between Being read and Rejected', () => {
    view([snoozedJob(1, { company: 'Acme', title: 'Snoozer' }), job(2, { status: 'initialized', progress: { run: 'read', step: 'x' } as never }), job(3, { status: 'done' })],
      { rejected: [{ jobId: 3, eventId: 3, score: 3, below: 5, refresh: false, at: '2026-11-20T10:00:00.000Z' }] });
    const heads = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(heads.indexOf(copy.rejected.title)).toBeGreaterThan(-1); // the section is there, so "before it" means something
    expect(heads.indexOf('Snoozed')).toBeGreaterThan(heads.indexOf('Being read and researched'));
    expect(heads.indexOf('Snoozed')).toBeLessThan(heads.indexOf(copy.rejected.title));
    expect(fold().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Snoozer')).toBeNull(); // rows hidden while folded
    open();
    const row = screen.getByText('Snoozer').closest('article') as HTMLElement;
    expect(within(row).getByText('Snoozed')).toBeTruthy(); // the badge
    expect(within(row).getByText('Until Tue, Nov 24, 3:30 PM · was Applied')).toBeTruthy();
    const wake = within(row).getByRole('button', { name: 'Wake now, back to Applied' });
    expect(wake.textContent).toBe('Wake now');
  });

  it('no Snoozed section or rail chip when none is snoozed', () => {
    view([job(1)]);
    expect(screen.queryByRole('heading', { name: 'Snoozed' })).toBeNull();
    expect(within(screen.getByRole('navigation', { name: 'Inbox sections' })).queryByText('Snoozed')).toBeNull();
  });

  it('off, the wake line does not name Apply for me', async () => {
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: false, needsYou: 0 })));
    view([snoozedJob(1)]);
    open();
    await waitFor(() => expect(screen.getByText('Snoozed jobs come back on their own at the time shown, or stay until you bring them back. Until then the re-score sweep and auto-dismiss skip them.')).toBeTruthy());
    expect(screen.queryByText(/Until then Apply for me/)).toBeNull();
  });

  it('has a rail chip with the count when jobs are snoozed, and the wake line shows under the header once open', () => {
    view([snoozedJob(1), snoozedJob(2)]);
    expect(within(screen.getByRole('navigation', { name: 'Inbox sections' })).getByText('Snoozed').parentElement?.textContent).toContain('2');
    expect(screen.queryByText('Snoozed jobs come back on their own at the time shown, or stay until you bring them back. Until then Apply for me, the re-score sweep and auto-dismiss skip them.')).toBeNull(); // folded
    open();
    expect(screen.getByText('Snoozed jobs come back on their own at the time shown, or stay until you bring them back. Until then Apply for me, the re-score sweep and auto-dismiss skip them.')).toBeTruthy();
  });

  it('is found under a filter that only a snoozed job matches (no "nothing matches" page)', () => {
    view([snoozedJob(1)], { filter: 'Co1' });
    expect(screen.getByRole('heading', { name: 'Snoozed' })).toBeTruthy();
  });

  it('lists the soonest wake first, a job with no wake time last (and says so), whatever order the list came in', () => {
    view([snoozedJob(1, { title: 'Late', snoozeUntil: new Date(2026, 10, 30, 9).toISOString() }), snoozedJob(2, { title: 'None', snoozeUntil: null }), snoozedJob(3, { title: 'Soon', snoozeUntil: new Date(2026, 10, 23, 9).toISOString() })]);
    open();
    const rows = [...document.querySelectorAll('[aria-labelledby="inbox-snoozed"] article')];
    expect(rows.map((a) => ['Soon', 'Late', 'None'].find((t) => a.textContent?.includes(t)))).toEqual(['Soon', 'Late', 'None']);
    expect((screen.getByText('None').closest('article') as HTMLElement).textContent).toContain('Snoozed, no wake date · was Applied');
  });

  it('Wake now moves the job back and toasts with Undo', async () => {
    withToaster([snoozedJob(1, { company: 'Acme' })]);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Wake now, back to Applied' }));
    expect(await screen.findByText('Moved Acme back to Applied.')).toBeTruthy();
    expect(patches).toMatchObject([{ id: '1', body: { status: 'applied', from: 'snoozed' } }]);
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
  });

  it('snoozedFrom null wakes to To decide', async () => {
    withToaster([snoozedJob(1, { company: 'Acme', snoozedFrom: null })]);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Wake now, back to To decide' }));
    expect(await screen.findByText('Moved Acme back to To decide.')).toBeTruthy();
    expect(patches[0].body).toEqual({ status: 'ingested', from: 'snoozed' });
  });

  it('the Undo on the toast sends the event it was given', async () => {
    const undone: unknown[] = [];
    server.use(http.post('*/api/jobs/:id/status/undo', async ({ request }) => { undone.push(await request.json()); return HttpResponse.json({}); }));
    withToaster([snoozedJob(1, { company: 'Acme' })]);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Wake now, back to Applied' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(undone).toEqual([{ eventId: 7 }]));
  });

  it('a refused Wake now toasts "Couldn\'t move" with Try again, the job stays, and the other snoozed row still resumes', async () => {
    failIds = ['1'];
    withToaster([snoozedJob(1, { company: 'Acme', title: 'One' }), snoozedJob(2, { company: 'Beta', title: 'Two', snoozedFrom: 'screening' })]);
    open();
    fireEvent.click(within(screen.getByText('One').closest('article') as HTMLElement).getByRole('button', { name: 'Wake now, back to Applied' }));
    expect(await screen.findByText(/Couldn't move Acme\. /)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    fireEvent.click(within(screen.getByText('Two').closest('article') as HTMLElement).getByRole('button', { name: 'Wake now, back to Screening' }));
    expect(await screen.findByText('Moved Beta back to Screening.')).toBeTruthy();
    expect(patches.map((p) => p.id)).toEqual(['1', '2']);
    failIds = [];
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(patches.map((p) => p.id)).toEqual(['1', '2', '1']));
  });

  it('a Wake now refused with 409 (the job moved in another tab) toasts the reason with no Try again', async () => {
    server.use(http.patch('*/api/jobs/:id/status', async ({ request, params }) => {
      patches.push({ id: String(params.id), body: await request.json() });
      return HttpResponse.json({ message: 'This job has moved since you opened it.' }, { status: 409 });
    }));
    withToaster([snoozedJob(1, { company: 'Acme' })]);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Wake now, back to Applied' }));
    expect(await screen.findByText("Couldn't move Acme. This job has moved since you opened it.")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(patches).toMatchObject([{ id: '1', body: { status: 'applied', from: 'snoozed' } }]);
  });

  it('Wake now does not open the job; the row opens it', () => {
    const onOpen = vi.fn();
    view([snoozedJob(1, { title: 'One' })], { onOpen });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Wake now, back to Applied' }));
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('One'));
    expect(onOpen).toHaveBeenCalledWith(1);
  });

  it('an optimistic snooze shows "Until <time> · was <where it was>" before the refetch', async () => {
    // The first read says applied; the refetch after the move never answers, so only the optimistic write can show the job here.
    let reads = 0;
    server.use(http.get('*/api/jobs', () => (++reads > 1 ? new Promise<Response>(() => undefined) : HttpResponse.json({ jobs: [job(1, { status: 'applied', company: 'Acme' })], noProfile: false, rejected: [], line: 5 }))));
    let snooze: (() => void) | undefined;
    const Live = () => {
      const q = useJobs();
      const set = useSetStatus();
      snooze = () => void set.mutateAsync({ id: 1, status: 'snoozed', snoozeUntil: new Date(2026, 10, 24, 15, 30).toISOString() });
      return q.data ? <Inbox jobs={q.data.jobs} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /> : null;
    };
    renderWithClient(<Live />);
    await waitFor(() => expect(snooze).toBeDefined());
    await vi.waitFor(() => expect(screen.queryByRole('heading', { name: 'Snoozed' })).toBeNull());
    await act(async () => { snooze!(); });
    await screen.findByRole('heading', { name: 'Snoozed' });
    open();
    expect(screen.getByText('Until Tue, Nov 24, 3:30 PM · was Applied')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Wake now, back to Applied' })).toBeTruthy();
  });

  it('a woken job shows the Woke badge in its row, and a job that has not woken does not', () => {
    view([job(1, { title: 'Woken', wokeAt: '2026-11-22T11:00:00' }), job(2, { title: 'Plain' })]);
    expect(within(screen.getByText('Woken').closest('article') as HTMLElement).getByText('Woke')).toBeTruthy();
    expect(within(screen.getByText('Plain').closest('article') as HTMLElement).queryByText(/^Woke/)).toBeNull();
  });

  it('the x on a Woke badge posts only that job\'s id and does not open the row', async () => {
    const seen: unknown[] = [];
    server.use(http.post('*/api/jobs/wake-seen', async ({ request }) => { seen.push(await request.json()); return HttpResponse.json({ marked: 1 }, { status: 201 }); }));
    const onOpen = vi.fn();
    view([1, 2, 3].map((i) => job(i, { title: `T${i}`, wokeAt: '2026-11-22T11:00:00' })), { onOpen });
    expect(screen.getAllByRole('button', { name: copy.wokeDismiss.aria })).toHaveLength(3);
    fireEvent.click(within(screen.getByText('T2').closest('article') as HTMLElement).getByRole('button', { name: copy.wokeDismiss.aria }));
    await waitFor(() => expect(seen).toEqual([{ ids: [2] }]));
    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe('snooze from a To decide card', () => {
  const patches: { id: string; body: { status: string; snoozeUntil?: string } }[] = [];
  const undone: unknown[] = [];
  let fail = false;
  const card = (id: number) => within(document.querySelector(`article[data-job-id="${id}"]`) as HTMLElement);
  const withToaster = (jobs: JobSummary[], onOpen = noop) => renderWithClient(<><Inbox jobs={jobs} rejected={[]} line={5} selectedId={null} onOpen={onOpen} onAdd={noop} onBoard={noop} /><Toaster /></>);
  const days = (iso?: string) => (new Date(iso!).getTime() - Date.now()) / 86_400_000;
  beforeEach(() => {
    localStorage.clear(); toast.dismiss(); patches.length = 0; undone.length = 0; fail = false;
    server.use(
      http.patch('*/api/jobs/:id/status', async ({ request, params }) => {
        patches.push({ id: String(params.id), body: (await request.json()) as never });
        return fail ? HttpResponse.json({ error: 'Server is busy.' }, { status: 500 }) : HttpResponse.json({ eventId: 9 });
      }),
      http.post('*/api/jobs/:id/status/undo', async ({ request }) => { undone.push(await request.json()); return HttpResponse.json({}); }),
    );
  });
  afterEach(() => { act(() => { toast.dismiss(); }); localStorage.clear(); });

  it('the clock snoozes for the last time without opening the card, and toasts with an Undo that posts its event', async () => {
    const onOpen = vi.fn();
    withToaster([job(1, { company: 'Acme', score: 9 }), job(2, { company: 'Beta', score: 8 })], onOpen);
    fireEvent.click(card(1).getByRole('button', { name: 'Snooze for 1 day' }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0].id).toBe('1');
    expect(patches[0].body).toMatchObject({ status: 'snoozed', from: 'ingested' });
    expect(days(patches[0].body.snoozeUntil)).toBeCloseTo(1, 2);
    expect(onOpen).not.toHaveBeenCalled();
    expect(await screen.findByText(/^Snoozed Acme until /)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(undone).toEqual([{ eventId: 9 }]));
  });

  it('the menu and the Specify dialog name a poster-only job by its post, as the panel does', async () => {
    withToaster([job(1, { company: null, companySource: 'poster', via: ['Dice'] })]);
    fireEvent.pointerDown(card(1).getByRole('button', { name: 'Choose snooze time' }), { button: 0, ctrlKey: false });
    expect(await screen.findByRole('menu', { name: 'Snooze the Dice post for' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Specify a date…' }));
    expect(await screen.findByRole('dialog', { name: 'Snooze the Dice post until' })).toBeTruthy();
  });

  it('a card repeats the time stored since it was drawn (the panel saved a new one)', () => {
    withToaster([job(1), job(2), job(3, { status: 'snoozed', snoozedFrom: 'ingested', snoozeUntil: new Date(Date.now() + 86_400_000).toISOString() })]);
    expect(card(1).getByRole('button', { name: 'Snooze for 1 day' })).toBeTruthy();
    localStorage.setItem('jh.snoozeLast', '"1w"');
    fireEvent.click(within(screen.getByRole('heading', { name: 'Snoozed' })).getByRole('button')); // any re-render of the Inbox
    expect(card(1).getByRole('button', { name: 'Snooze for 1 week' })).toBeTruthy();
  });

  it('the chevron picks a time (1 week), stores it as the new last, and does not open the card', async () => {
    const onOpen = vi.fn();
    withToaster([job(1, { company: 'Acme' }), job(2, { company: 'Beta' })], onOpen);
    fireEvent.pointerDown(card(2).getByRole('button', { name: 'Choose snooze time' }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole('menuitem', { name: /1 week/ }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0].id).toBe('2');
    expect(days(patches[0].body.snoozeUntil)).toBeCloseTo(7, 2);
    expect(localStorage.getItem('jh.snoozeLast')).toBe('"1w"');
    expect(onOpen).not.toHaveBeenCalled();
    expect(await card(1).findByRole('button', { name: 'Snooze for 1 week' })).toBeTruthy();
  });

  it('no wake date: the chevron sends snoozeForever, keeps the last choice timed, and toasts it', async () => {
    withToaster([job(1, { company: 'Acme' }), job(2, { company: 'Beta' })]);
    fireEvent.pointerDown(card(2).getByRole('button', { name: 'Choose snooze time' }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Until I bring it back' }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0].body).toEqual({ status: 'snoozed', from: 'ingested', snoozeForever: true });
    expect(localStorage.getItem('jh.snoozeLast')).toBeNull();
    expect(await screen.findByText('Snoozed Beta, no wake date.')).toBeTruthy();
  });

  it('Specify a date opens the dialog for that job', async () => {
    withToaster([job(1, { company: 'Acme' }), job(2, { company: 'Beta' })]);
    fireEvent.pointerDown(card(2).getByRole('button', { name: 'Choose snooze time' }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Specify a date…' }));
    expect(await screen.findByRole('dialog', { name: /^Snooze Beta until/ })).toBeTruthy();
  });

  it('shows no snooze control on a stopped duplicate, a job still being read, or a snoozed row', () => {
    withToaster([job(1, { score: 9 }), job(2, { status: 'initialized', duplicateOf: { id: 1, company: 'Co1', title: 't' } as never }), job(3, { status: 'initialized', progress: { run: 'read', step: 'x' } as never }), job(4, { status: 'snoozed', snoozedFrom: 'ingested', snoozeUntil: new Date(Date.now() + 86_400_000).toISOString() })]);
    fireEvent.click(within(screen.getByRole('heading', { name: 'Snoozed' })).getByRole('button'));
    expect(screen.getAllByRole('article')).toHaveLength(4);
    expect(screen.getAllByRole('group', { name: 'Snooze' })).toHaveLength(1);
    expect(card(1).getByRole('group', { name: 'Snooze' })).toBeTruthy();
  });

  it('a refused snooze toasts "Couldn\'t snooze" with Try again, and Try again sends it again', async () => {
    fail = true;
    withToaster([job(1, { company: 'Acme' })]);
    fireEvent.click(card(1).getByRole('button', { name: 'Snooze for 1 day' }));
    expect(await screen.findByText(/Couldn't snooze Acme\. /)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1].body.status).toBe('snoozed');
  });
});

describe('moves that carry from', () => {
  // The server refuses (409) a move of a job that is no longer where the view showed it: each button toasts that, with no Try again.
  const stale = 'This job has moved since you opened it.';
  const bodies: unknown[] = [];
  beforeEach(() => {
    bodies.length = 0;
    toast.dismiss();
    server.use(http.patch('*/api/jobs/:id/status', async ({ request }) => { bodies.push(await request.json()); return HttpResponse.json({ message: stale }, { status: 409 }); }));
  });
  const shown = (jobs: JobSummary[]) => renderWithClient(<><Inbox jobs={jobs} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} /><Toaster /></>);
  const refused = async () => { expect(await screen.findByText(stale)).toBeTruthy(); expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull(); };

  it('I applied sends the status the row showed, and a 409 toasts with no Try again', async () => {
    shown([job(5, { status: 'ingested' })]);
    fireEvent.click(screen.getByRole('button', { name: 'I applied' }));
    await refused();
    expect(bodies).toEqual([{ status: 'applied', from: 'ingested', today: localDay() }]);
  });

  it('Pass sends the status the row showed, and a 409 toasts with no Try again', async () => {
    shown([job(5, { status: 'ingested' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Pass' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Pass' }));
    await refused();
    expect(bodies).toEqual([{ status: 'done', from: 'ingested', outcome: 'Abandoned' }]);
  });

  it('Up next Abandon sends the status the row showed, and a 409 toasts with no Try again', async () => {
    shown([job(7, { status: 'screening', followUpOn: '2000-01-01' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Abandon' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Abandon' }));
    await refused();
    expect(bodies).toEqual([{ status: 'done', from: 'screening', outcome: 'Abandoned' }]);
  });
});

describe('inboxGroups snoozed', () => {
  it('no wake date: a snoozed job with no wake time sorts after every dated one, however far out', () => {
    const sn = (id: number, snoozeUntil: string | null) => job(id, { status: 'snoozed', snoozeUntil });
    expect(inboxGroups([sn(1, null), sn(2, '2099-01-01T00:00:00Z'), sn(3, '2026-12-01T00:00:00Z')]).snoozed.map((j) => j.id)).toEqual([3, 2, 1]);
  });
  it('holds only snoozed jobs, soonest wake first with no wake time last; the other groups never hold one', () => {
    const sn = (id: number, snoozeUntil: string | null, o: Partial<JobSummary> = {}) => job(id, { status: 'snoozed', snoozeUntil, ...o });
    // 5 wakes at 01:00Z, 6 at 03:00Z: as text 5 ("...T10:00:00+09:00") sorts after 6, so only a parsed time puts it first.
    const g = inboxGroups([sn(1, '2026-12-01T00:00:00Z'), sn(2, null), sn(6, '2026-11-25T03:00:00Z'), sn(5, '2026-11-25T10:00:00+09:00'), sn(7, null), job(4)]);
    expect(g.snoozed.map((j) => j.id)).toEqual([5, 6, 1, 2, 7]);
    expect([...g.ready, ...g.initial, ...g.failed, ...g.working].map((j) => j.id)).toEqual([4]);
  });
});

describe('Inbox while Apply for me is off', () => {
  const read = (enabled: boolean) => server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled, needsYou: 0 })));
  const ref = (o: object = {}) => ({ id: 1, company: 'CircleCI', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Staff Engineer', history: [{ kind: 'applied' as const, at: '2026-12-04T12:00:00Z' }], ...o });
  const card = (id: number) => within(document.querySelector(`article[data-job-id="${id}"]`) as HTMLElement);
  const rows = () => [job(1), job(2, { applying: { runId: 7, state: 'stopped' } })];
  /** The surface goes once the off read lands (the client starts seeded "on"). */
  const gone = (q: () => unknown) => waitFor(() => expect(q()).toBeNull());

  it('on, Apply for me, Select and Open run show', async () => {
    read(true);
    view(rows());
    expect(card(1).getByRole('button', { name: 'Apply for me' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Select' })).toBeTruthy();
    expect(card(2).getByRole('button', { name: 'Open run' })).toBeTruthy();
  });

  it('off: no Apply for me, Select (so no bulk or basics card) or Open run; I applied stays', async () => {
    read(false);
    view(rows());
    await gone(() => screen.queryByRole('button', { name: 'Select' }));
    expect(screen.queryByRole('button', { name: 'Apply for me' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Apply for me \(/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open run' })).toBeNull();
    expect(card(1).getByRole('button', { name: 'I applied' })).toBeTruthy();
    expect(card(2).getByRole('button', { name: 'I applied' })).toBeTruthy();
  });

  // The two places a card offers it: a block with no job named, a block with the job named. A stopped copy's card (2) offers it in the sheet only.
  const dups = () => [
    job(2, { status: 'initialized', score: null, duplicateOf: ref(), blockedBy: ref(), copyBlock: true }),
    job(7, { status: 'ingested', copyBlock: true }),
    job(8, { status: 'ingested', duplicateOf: ref(), blockedBy: ref(), copyBlock: true }),
  ];
  it('on, the blocked cards offer Apply anyway?; a waiting copy\'s card does not', async () => {
    read(true);
    view(dups());
    for (const id of [7, 8]) expect(card(id).getByRole('button', { name: 'Apply anyway?' })).toBeTruthy();
    expect(card(2).queryByRole('button', { name: 'Apply anyway?' })).toBeNull();
  });
  it('off: no Apply anyway? on any copy; Not the same job and the history line stay', async () => {
    read(false);
    view(dups());
    await gone(() => screen.queryByRole('button', { name: 'Apply anyway?' }));
    expect(card(2).getByRole('button', { name: 'Different' })).toBeTruthy();
    expect(card(8).getByRole('button', { name: 'Different' })).toBeTruthy();
    expect(card(8).getByText(/You applied on/)).toBeTruthy();
  });
});
