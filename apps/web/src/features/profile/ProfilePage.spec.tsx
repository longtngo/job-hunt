import { StrictMode } from 'react';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import { copy, HOME_CITY_NAMES, LISTED_MAX } from '@jh/shared';
import { server } from '../../test/setup';
import { job, noLearning, renderWithClient } from '../../test/fixtures';
import { readAfterMove } from '../detail/afterMove';
import { ProfilePage } from './ProfilePage';

/** Stands in for `!`: a lookup that found nothing fails the test naming what was missing, rather than dereferencing null. */
const need = <T,>(v: T | null | undefined, what: string): NonNullable<T> => {
  if (v === null || v === undefined) throw new Error(`no ${what}`);
  return v as NonNullable<T>;
};

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const base = { preferences: { minSalary: '$180k', workMode: 'remote-only', locations: ['NYC', 'Remote'], titles: 'Staff', companySize: '50+', preferredTech: ['TS'], dealbreakers: ['Onsite'], note: 'hi' },
  resumeFile: 'cv.pdf', resumeImportedAt: 1, version: 3, staleCount: 0, unscoredCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false },
  apply: {}, applyStop: 'unsure', applyReviewAt: 'page', applyKeepOpenMin: 10, toolCalls: 8 };
const serve = (p: object = {}) => server.use(http.get('*/api/profile', () => HttpResponse.json({ ...base, ...p })));
const chips = () => screen.getAllByTestId('chip').map((c) => c.textContent);

const serveJobs = (jobs: object[] = []) => server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs, noProfile: false })));

// The page's other sections load on mount. A test that ends before they answer leaves their state update outside
// act(...), which React warns about; waiting on what the user sees keeps the run's output clean.
const sectionsLoaded = async () => {
  await screen.findByText(/No saved answers yet/);
  await screen.findByText(copy.learning.zeroTitle);
};

// A save runs on a 300 ms debounce and lands on a promise. A raw sleep lets that work land outside act(...), which React
// warns about; this waits the same time with the act queue open, so the save still happens and is asserted.
const settle = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

// The learning section's own states are in Learning.spec; here it only needs an answer.
const serveLearning = () => server.use(http.get('*/api/learning', () => HttpResponse.json(noLearning)));

// Application details and Saved answers have their own spec (ApplyProfile.spec); here the list only needs an answer.
const serveAnswers = () => server.use(http.get('*/api/apply/answers', () => HttpResponse.json([])));

beforeEach(() => { localStorage.clear(); vi.mocked(toast.error).mockClear(); vi.mocked(toast).mockClear(); serveJobs(); serveLearning(); serveAnswers(); });

describe('ProfilePage', () => {
  it('renders the sections from the profile; no LinkedIn card', async () => {
    serve();
    renderWithClient(<ProfilePage />);
    expect(await screen.findByDisplayValue('$180k')).toBeTruthy();
    expect(within(need(screen.getByRole('heading', { name: 'Resume' }).closest('section'), 'Resume section')).getByText('cv.pdf')).toBeTruthy();
    expect(screen.getByDisplayValue('NYC, Remote')).toBeTruthy();
    expect((screen.getByLabelText('Work mode') as HTMLSelectElement).value).toBe('remote-only');
    expect(chips()).toEqual(['Onsite×']);
    expect(screen.queryByText('LinkedIn profile')).toBeNull();
    expect(screen.queryByLabelText('LinkedIn PDF')).toBeNull();
    expect(screen.queryByText(/You changed your profile/)).toBeNull();
  });

  it('the learning section sits below Auto-dismiss, with the id See what the scorer learned scrolls to', async () => {
    serve();
    renderWithClient(<ProfilePage />);
    const h = await screen.findByRole('heading', { name: 'How the scorer learns from you' });
    expect(h.closest('section')?.id).toBe('learning');
    expect(await screen.findByText(copy.learning.zeroTitle)).toBeTruthy();
    const names = screen.getAllByRole('heading', { level: 2 }).map((x) => x.textContent);
    expect(names.indexOf('How the scorer learns from you')).toBe(names.indexOf('Auto-dismiss') + 1);
  });

  it.each([[false, 'Answers you saved earlier. Essays are never saved.'], [true, 'Answers you gave the agent. It uses them on the next application that asks the same thing, and tells you when it does. Essays are never saved.']])('Apply for me enabled=%s: the Saved answers hint is %s', async (enabled, hint) => {
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled })));
    serve();
    renderWithClient(<ProfilePage />);
    expect(await screen.findByText(hint)).toBeTruthy();
  });

  it.each([[false, 0], [true, 1]])('Apply for me enabled=%s: the Application details heading count is %s, Saved answers always shows', async (enabled, n) => {
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled })));
    serve();
    renderWithClient(<ProfilePage />);
    expect(await screen.findByRole('heading', { name: 'Saved answers' })).toBeTruthy();
    await waitFor(() => expect(screen.queryAllByRole('heading', { name: 'Application details' })).toHaveLength(n));
    expect(screen.queryAllByRole('heading', { name: 'Application details' })).toHaveLength(n);
  });

  it('Application details and Saved answers follow the learning section; the details link goes to Saved answers', async () => {
    serve({ apply: { fullName: 'Alex Rivera' } });
    renderWithClient(<ProfilePage />);
    expect(await screen.findByDisplayValue('Alex Rivera')).toBeTruthy();
    const names = screen.getAllByRole('heading', { level: 2 }).map((x) => x.textContent);
    const at = names.indexOf('How the scorer learns from you');
    expect(names.slice(at + 1, at + 3)).toEqual(['Application details', 'Saved answers']);
    expect(screen.getByRole('heading', { name: 'Saved answers' }).closest('section')?.id).toBe('saved-answers');
    expect(screen.getByRole('link', { name: 'Saved answers' }).getAttribute('href')).toBe('#saved-answers');
    expect(await screen.findByText(/No saved answers yet/)).toBeTruthy();
  });

  it('first run: empty preferences render with defaults', async () => {
    serve({ preferences: {}, resumeFile: null });
    renderWithClient(<ProfilePage />);
    expect(await screen.findByLabelText('Minimum base salary')).toBeTruthy();
    expect((screen.getByLabelText('Work mode') as HTMLSelectElement).value).toBe('remote-or-hybrid');
  });

  it('stale banner re-scores', async () => {
    serve({ staleCount: 9 });
    let hit = false;
    server.use(http.post('*/api/jobs/rescore-stale', () => { hit = true; return HttpResponse.json({ queued: 9 }); }));
    renderWithClient(<ProfilePage />);
    expect(await screen.findByText(/You changed your profile since 9 scores were computed/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Re-score 9 jobs' }));
    await waitFor(() => expect(hit).toBe(true));
  });

  it('jobs never scored get their own wording: no "since scores were computed", button says Score', async () => {
    serve({ unscoredCount: 2 });
    renderWithClient(<ProfilePage />);
    expect(await screen.findByText('2 jobs have no score yet.')).toBeTruthy();
    expect(screen.queryByText(/scores were computed/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Score 2 jobs' })).toBeTruthy();
  });

  it('stale and never-scored together: both lines, one Re-score button over the total', async () => {
    serve({ staleCount: 3, unscoredCount: 1 });
    renderWithClient(<ProfilePage />);
    expect(await screen.findByText(/since 3 scores were computed/)).toBeTruthy();
    expect(screen.getByText(/1 job has no score yet/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Re-score 4 jobs' })).toBeTruthy();
  });

  it('Re-score refetches the profile so the banner clears at once', async () => {
    let queued = false;
    server.use(http.get('*/api/profile', () => HttpResponse.json({ ...base, staleCount: queued ? 0 : 9 })));
    server.use(http.post('*/api/jobs/rescore-stale', () => { queued = true; return HttpResponse.json({ queued: 9 }); }));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Re-score 9 jobs' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Re-score/ })).toBeNull());
  });

  it('Dismiss all posts stale-ok/all and toasts with Undo; with no stale job there is no button', async () => {
    let hit = 0;
    server.use(http.post('*/api/jobs/stale-ok/all', () => { hit++; return HttpResponse.json({ ids: [1, 2, 3] }); }));
    serve({ staleCount: 3 });
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: copy.staleOk.all }));
    await waitFor(() => expect(hit).toBe(1));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(copy.staleOk.done, expect.objectContaining({ undo: expect.anything() })));
    cleanup();
    serve({ staleCount: 0, unscoredCount: 2 });
    renderWithClient(<ProfilePage />);
    await screen.findByRole('button', { name: 'Score 2 jobs' });
    expect(screen.queryByRole('button', { name: copy.staleOk.all })).toBeNull();
  });

  it('Undo of a Dismiss all longer than LISTED_MAX ids posts them LISTED_MAX at a time, in order', async () => {
    const ids = Array.from({ length: 2 * LISTED_MAX + 5 }, (_, i) => i + 1);
    const posted: number[][] = [];
    server.use(
      http.post('*/api/jobs/stale-ok/all', () => HttpResponse.json({ ids })),
      http.post('*/api/jobs/stale-ok/undo', async ({ request }) => { const b = (await request.json()) as { ids: number[] }; posted.push(b.ids); return HttpResponse.json({ ids: b.ids }); }),
    );
    serve({ staleCount: ids.length });
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: copy.staleOk.all }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(copy.staleOk.done, expect.anything()));
    const opts = need(vi.mocked(toast).mock.calls.find((c) => c[0] === copy.staleOk.done), 'Dismiss all toast call')[1] as unknown as { undo: { run: () => void } };
    opts.undo.run();
    await waitFor(() => expect(posted.map((p) => p.length)).toEqual([LISTED_MAX, LISTED_MAX, 5]));
    expect(posted.flat()).toEqual(ids);
  });

  // A request that never answers: the banner must already be gone (optimistic), and a 500 brings it back.
  it('Dismiss all clears the stale line at once, before the response; a 500 brings it back', async () => {
    let fail = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.post('*/api/jobs/stale-ok/all', async () => { await gate; return fail ? new HttpResponse(null, { status: 500 }) : HttpResponse.json({ ids: [] }); }));
    serve({ staleCount: 5 }); // more than the 3 stale jobs the page has loaded: Dismiss all means 0, not 5 minus 3
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs: [job(1, { stale: true }), job(2, { stale: true }), job(3, { stale: true })], noProfile: false })));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: copy.staleOk.all }));
    await waitFor(() => expect(screen.queryByText(/scores were computed/)).toBeNull());
    fail = true;
    release();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(copy.staleOk.failed));
    await waitFor(() => expect(screen.getByText(/since 5 scores were computed/)).toBeTruthy());
  });

  it('Dismiss all that finds nothing left (ids []) toasts "Nothing to dismiss" with no Undo', async () => {
    server.use(http.post('*/api/jobs/stale-ok/all', () => HttpResponse.json({ ids: [] })));
    serve({ staleCount: 2 });
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: copy.staleOk.all }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(copy.staleOk.none));
    expect(toast).not.toHaveBeenCalledWith(copy.staleOk.done, expect.anything());
  });

  it('stale banner uses the singular for one job', async () => {
    serve({ staleCount: 1 });
    renderWithClient(<ProfilePage />);
    expect(await screen.findByRole('button', { name: 'Re-score 1 job' })).toBeTruthy();
  });

  it('dealbreaker chips: Enter adds, trim, case-insensitive dedupe, x removes', async () => {
    serve();
    renderWithClient(<ProfilePage />);
    const input = await screen.findByLabelText('New dealbreaker');
    fireEvent.change(input, { target: { value: '  Defense  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(chips()).toEqual(['Onsite×', 'Defense×']);
    expect((input as HTMLInputElement).value).toBe('');
    fireEvent.change(input, { target: { value: 'onSITE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(chips()).toEqual(['Onsite×', 'Defense×']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Onsite' }));
    expect(chips()).toEqual(['Defense×']);
  });

  it('after a Home city save and then Save preferences, one Saved shows, not two', async () => {
    serve();
    server.use(http.patch('*/api/profile', () => HttpResponse.json(base)));
    renderWithClient(<ProfilePage />);
    await sectionsLoaded();
    fireEvent.change(await screen.findByLabelText('Home city'), { target: { value: HOME_CITY_NAMES[0] } });
    expect(await screen.findByText('Saved', undefined, { timeout: 2000 })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    await waitFor(() => expect(screen.getAllByText('Saved')).toHaveLength(1));
    await settle(50);
    expect(screen.getAllByText('Saved')).toHaveLength(1);
  });

  it('Save PATCHes the edited preferences (typed-but-unadded dealbreaker included) and shows Saved', async () => {
    serve();
    let body: unknown;
    server.use(http.patch('*/api/profile', async ({ request }) => { body = await request.json(); return HttpResponse.json(base); }));
    renderWithClient(<ProfilePage />);
    fireEvent.change(await screen.findByLabelText('Locations'), { target: { value: ' Berlin, ,Oslo ' } });
    fireEvent.change(screen.getByLabelText('Work mode'), { target: { value: 'any' } });
    fireEvent.change(screen.getByLabelText('New dealbreaker'), { target: { value: 'Crypto' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(body).toEqual({ preferences: { locations: ['Berlin', 'Oslo'], workMode: 'any', dealbreakers: { add: ['Crypto'], remove: [] } } });
  });

  it('the resume picker offers only what the server takes: .pdf and .docx', async () => {
    serve();
    renderWithClient(<ProfilePage />);
    expect((await screen.findByLabelText('Resume file')).getAttribute('accept')).toBe('.pdf,.docx');
  });

  it('Replace uploads the file as multipart "file"', async () => {
    serve();
    renderWithClient(<ProfilePage />);
    const input = await screen.findByLabelText('Resume file');
    // jsdom's FormData is not Node's, so msw cannot parse the multipart body: capture what fetch is given instead.
    const real = globalThis.fetch;
    let sent: FormData | undefined;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (u, init) => {
      if (String(u).endsWith('/api/profile/resume')) { sent = init?.body as FormData; return new Response(JSON.stringify(base)); }
      return real(u, init);
    });
    fireEvent.change(input, { target: { files: [new File(['x'], 'new.pdf', { type: 'application/pdf' })] } });
    await waitFor(() => expect(sent).toBeInstanceOf(FormData));
    expect((need(sent, 'resume upload body').get('file') as File).name).toBe('new.pdf');
    spy.mockRestore();
  });

  it('resume upload error shows inline', async () => {
    serve();
    server.use(http.post('*/api/profile/resume', () => HttpResponse.json({ message: 'Could not read that file.' }, { status: 400 })));
    renderWithClient(<ProfilePage />);
    fireEvent.change(await screen.findByLabelText('Resume file'), { target: { files: [new File(['x'], 'a.pdf')] } });
    expect(await screen.findByText('Could not read that file.')).toBeTruthy();
  });

  it('Replace is a real button: focusable, opens the file input, disabled while uploading', async () => {
    serve();
    let release!: () => void;
    server.use(http.post('*/api/profile/resume', async () => { await new Promise<void>((r) => (release = r)); return HttpResponse.json(base); }));
    renderWithClient(<ProfilePage />);
    const btn = (await screen.findByRole('button', { name: 'Replace' })) as HTMLButtonElement;
    const input = screen.getByLabelText('Resume file') as HTMLInputElement;
    btn.focus();
    expect(document.activeElement).toBe(btn);
    const click = vi.spyOn(input, 'click');
    fireEvent.click(btn);
    expect(click).toHaveBeenCalledTimes(1);
    expect(input.hasAttribute('hidden')).toBe(false); // sr-only, not display:none
    expect(input.className).toContain('sr-only');
    fireEvent.change(input, { target: { files: [new File(['x'], 'n.pdf')] } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Uploading…' }).getAttribute('aria-disabled') === 'true').toBe(true));
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Replace' }).getAttribute('aria-disabled')).toBe(null));
  });

  it('a failed Save shows one notice: inline text, no toast', async () => {
    serve();
    server.use(http.patch('*/api/profile', () => HttpResponse.json({ message: 'Could not save.' }, { status: 500 })));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save preferences' }));
    expect(await screen.findByText('Could not save.')).toBeTruthy();
    expect(screen.getAllByText('Could not save.')).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
  });
});


describe('Auto-dismiss card', () => {
  // A profile server that keeps what is PUT, so the refetch after a save shows it.
  const stateful = (autoDismiss = { enabled: false, below: 5, quiet: false }, put?: () => Response | Promise<Response | undefined> | undefined) => {
    const st = { autoDismiss, puts: [] as unknown[] };
    server.use(
      http.get('*/api/profile', () => HttpResponse.json({ ...base, autoDismiss: st.autoDismiss })),
      http.patch('*/api/profile', async ({ request }) => {
        const b = (await request.json()) as { autoDismiss: typeof autoDismiss };
        st.puts.push(b);
        const r = await put?.();
        if (r) return r;
        st.autoDismiss = { ...st.autoDismiss, ...b.autoDismiss };
        return HttpResponse.json({ ...base, autoDismiss: st.autoDismiss });
      }),
    );
    return st;
  };
  const sw = () => screen.getByRole('switch', { name: 'Auto-dismiss low scores' });
  const line = () => screen.getByLabelText('Dismiss below') as HTMLInputElement;
  const below = [job(1, { score: 3 }), job(2, { score: 4.9, status: 'initialized' }), job(3, { score: 4.96 }), job(4, { score: 2, status: 'applied' }), job(5, { score: 1, archived: true }), job(6, { score: null, unscored: true })];

  it('off by default: number disabled, "Off. Nothing is dismissed."', async () => {
    serve();
    renderWithClient(<ProfilePage />);
    expect((await screen.findByRole('switch', { name: 'Auto-dismiss low scores' })).getAttribute('aria-checked')).toBe('false');
    expect(line().disabled).toBe(true);
    expect(line().value).toBe('5');
    expect(screen.getByText('Off. Nothing is dismissed.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Dismiss \d+ now/ })).toBeNull();
  });

  it('turning on PATCHes { autoDismiss: { enabled: true, below: 5, quiet: false } }', async () => {
    const st = stateful();
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Auto-dismiss low scores' }));
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(st.puts).toEqual([{ autoDismiss: { enabled: true } }]);
    expect(sw().getAttribute('aria-checked')).toBe('true');
    expect(line().disabled).toBe(false);
    expect(screen.getByText('Applies to jobs scored from now on. No Inbox job scores below 5 right now.')).toBeTruthy();
  });

  it('Skip confirmation: disabled while auto-dismiss is off; on, clicking PATCHes quiet: true with the current line', async () => {
    const st = stateful();
    renderWithClient(<ProfilePage />);
    const quiet = () => screen.getByRole('switch', { name: 'Skip confirmation for auto-dismissed jobs' }) as HTMLButtonElement;
    await screen.findByRole('switch', { name: 'Auto-dismiss low scores' });
    expect(quiet().getAttribute('aria-disabled')).toBe('true');
    expect(quiet().hasAttribute('disabled')).toBe(false);
    fireEvent.click(quiet());
    expect(quiet().getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Jobs dismissed for a low score go straight to Finished instead of waiting under Filtered.')).toBeTruthy();
    expect(quiet().getAttribute('aria-describedby')).toBe(screen.getByText(/^Jobs dismissed for a low score/).id);
    fireEvent.click(sw());
    await waitFor(() => expect(quiet().getAttribute('aria-disabled')).toBeNull());
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(st.puts).toEqual([{ autoDismiss: { enabled: true } }]);
    fireEvent.click(quiet());
    await waitFor(() => expect(st.puts).toEqual([{ autoDismiss: { enabled: true } }, { autoDismiss: { quiet: true } }]));
    await waitFor(() => expect(quiet().getAttribute('aria-checked')).toBe('true'));
  });

  it('typing 7 PATCHes below 7', async () => {
    const st = stateful({ enabled: true, below: 5, quiet: false });
    renderWithClient(<ProfilePage />);
    fireEvent.change(await screen.findByLabelText('Dismiss below'), { target: { value: '7' } });
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(st.puts).toEqual([{ autoDismiss: { below: 7 } }]);
    expect(line().value).toBe('7');
  });

  it('typing 1 then 10 saves once, 300 ms after the last keystroke', async () => {
    const st = stateful({ enabled: true, below: 5, quiet: false });
    renderWithClient(<ProfilePage />);
    const field = await screen.findByLabelText('Dismiss below');
    // The debounce runs on a clock only this test moves: one that also followed the wall clock fired the save early under load.
    vi.useFakeTimers();
    try {
      fireEvent.change(field, { target: { value: '1' } });
      await act(() => vi.advanceTimersByTimeAsync(200));
      fireEvent.change(line(), { target: { value: '10' } });
      expect(line().value).toBe('10');
      await act(() => vi.advanceTimersByTimeAsync(299));
      expect(st.puts).toEqual([]);
      await act(() => vi.advanceTimersByTimeAsync(2));
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(st.puts).toEqual([{ autoDismiss: { below: 10 } }]));
    await new Promise((r) => setTimeout(r, 400)); // a save of the first keystroke would have landed by now
    expect(st.puts).toHaveLength(1);
  });

  it('a line still waiting is saved when the page unmounts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const st = stateful({ enabled: true, below: 5, quiet: false });
      const { unmount } = renderWithClient(<ProfilePage />);
      fireEvent.change(await screen.findByLabelText('Dismiss below'), { target: { value: '8' } });
      unmount();
      await waitFor(() => expect(st.puts).toEqual([{ autoDismiss: { below: 8 } }]));
    } finally {
      vi.useRealTimers();
    }
  });

  describe('a failed line save', () => {
    const failing = () => {
      return stateful({ enabled: true, below: 5, quiet: false }, () => HttpResponse.json({ message: 'Internal server error' }, { status: 500 })).puts;
    };
    it('after leaving the page shows the global error', async () => {
      const sent = failing();
      const { unmount } = renderWithClient(<ProfilePage />);
      fireEvent.change(await screen.findByLabelText('Dismiss below'), { target: { value: '8' } });
      unmount();
      await waitFor(() => expect(sent).toHaveLength(1), { timeout: 2000 });
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't save your auto-dismiss setting. Your change was undone.", { id: 'auto-dismiss-save' }));
      expect(toast.error).toHaveBeenCalledTimes(1);
    });

    it('only the newest save toasts: an older one failing after leaving stays quiet', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      let n = 0;
      const st = stateful({ enabled: true, below: 5, quiet: false }, async () => { if (++n === 1) { await gate; return HttpResponse.json({ message: 'Internal server error' }, { status: 500 }); } });
      const { unmount } = renderWithClient(<ProfilePage />);
      fireEvent.change(await screen.findByLabelText('Dismiss below'), { target: { value: '8' } });
      await waitFor(() => expect(st.puts).toHaveLength(1), { timeout: 2000 });
      fireEvent.change(screen.getByLabelText('Dismiss below'), { target: { value: '6' } });
      unmount();
      await new Promise((r) => setTimeout(r, 500)); // the 6 debounce fires and queues behind the held 8
      release();
      await waitFor(() => expect(st.puts).toHaveLength(2), { timeout: 2000 });
      await new Promise((r) => setTimeout(r, 200));
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('leaving and returning: the old card\'s held save failing stays quiet once a newer card saved', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      let n = 0;
      const st = stateful({ enabled: true, below: 5, quiet: false }, async () => { if (++n === 1) { await gate; return HttpResponse.json({ message: 'Internal server error' }, { status: 500 }); } });
      const first = renderWithClient(<ProfilePage />);
      fireEvent.change(await screen.findByLabelText('Dismiss below'), { target: { value: '8' } });
      await waitFor(() => expect(st.puts).toHaveLength(1), { timeout: 2000 });
      first.unmount();
      renderWithClient(<ProfilePage />);
      fireEvent.change(await screen.findByLabelText('Dismiss below'), { target: { value: '6' } });
      await waitFor(() => expect(st.puts).toHaveLength(2), { timeout: 2000 });
      release();
      await new Promise((r) => setTimeout(r, 300));
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('while mounted (StrictMode) shows only the inline error', async () => {
      failing();
      renderWithClient(<StrictMode><ProfilePage /></StrictMode>);
      fireEvent.change(await screen.findByLabelText('Dismiss below'), { target: { value: '8' } });
      expect(await screen.findByText("Couldn't save. Your change was undone.", undefined, { timeout: 2000 })).toBeTruthy();
      expect(toast.error).not.toHaveBeenCalled();
    });
  });

  it('turning off while a typed line waits saves both in one PATCH', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const st = stateful({ enabled: true, below: 5, quiet: false });
      renderWithClient(<ProfilePage />);
      fireEvent.change(await screen.findByLabelText('Dismiss below'), { target: { value: '8' } });
      fireEvent.click(screen.getByRole('switch', { name: 'Auto-dismiss low scores' }));
      await act(() => vi.advanceTimersByTimeAsync(400));
      await waitFor(() => expect(st.puts).toEqual([{ autoDismiss: { enabled: false, below: 8 } }]));
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows Saving… and disables the switch while the save is in flight', async () => {
    let release!: () => void;
    stateful({ enabled: false, below: 5, quiet: false }, () => new Promise<undefined>((r) => (release = () => r(undefined))));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Auto-dismiss low scores' }));
    expect(await screen.findByText('Saving…')).toBeTruthy();
    expect(sw().getAttribute('aria-disabled')).toBe('true');
    expect(sw().getAttribute('aria-checked')).toBe('true'); // shows the change being saved
    fireEvent.click(sw()); // a press while saving is refused
    expect(sw().getAttribute('aria-checked')).toBe('true');
    release();
    expect(await screen.findByText('Saved', undefined, { timeout: 2000 })).toBeTruthy();
    expect(sw().getAttribute('aria-disabled')).toBe(null);
  });

  it.each(['0', '11', '5.5', '-1', ''])('typing %j shows the error and sends nothing', async (v) => {
    const st = stateful({ enabled: true, below: 5, quiet: false });
    serveJobs(below);
    renderWithClient(<ProfilePage />);
    expect(await screen.findByRole('button', { name: 'Dismiss 2 now' })).toBeTruthy();
    fireEvent.change(line(), { target: { value: v } });
    expect(screen.getByText('Enter a whole number from 1 to 10.')).toBeTruthy();
    expect(line().getAttribute('aria-invalid')).toBe('true');
    expect(line().value).toBe(v);
    expect(screen.queryByRole('button', { name: /Dismiss \d+ now/ })).toBeNull(); // no callout
    await new Promise((r) => setTimeout(r, 20));
    expect(st.puts).toEqual([]);
    fireEvent.change(line(), { target: { value: '10' } }); // a valid value clears the error and saves
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(line().getAttribute('aria-invalid')).toBe('false');
    expect(st.puts).toEqual([{ autoDismiss: { below: 10 } }]);
  });

  it('save error reverts the switch', async () => {
    const st = stateful({ enabled: false, below: 5, quiet: false }, () => HttpResponse.json({ message: 'disk full' }, { status: 500 }));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Auto-dismiss low scores' }));
    expect(await screen.findByText("Couldn't save. Your change was undone.")).toBeTruthy();
    expect(st.puts).toHaveLength(1);
    expect(sw().getAttribute('aria-checked')).toBe('false');
    expect(line().disabled).toBe(true);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('save error reverts the number', async () => {
    stateful({ enabled: true, below: 5, quiet: false }, () => HttpResponse.json({ message: 'disk full' }, { status: 500 }));
    renderWithClient(<ProfilePage />);
    fireEvent.change(await screen.findByLabelText('Dismiss below'), { target: { value: '7' } });
    expect(await screen.findByText("Couldn't save. Your change was undone.")).toBeTruthy();
    expect(line().value).toBe('5');
  });

  it('F9: the line field is described by its error text while invalid, and by nothing once valid', async () => {
    stateful({ enabled: true, below: 5, quiet: false });
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Dismiss below');
    expect(line().hasAttribute('aria-describedby')).toBe(false); // nothing wrong yet
    fireEvent.change(line(), { target: { value: '0' } });
    expect(screen.getByRole('spinbutton', { name: 'Dismiss below', description: 'Enter a whole number from 1 to 10.' })).toBe(line());
    expect(sw().hasAttribute('aria-describedby')).toBe(false); // the number's own text is not the switch's
    fireEvent.change(line(), { target: { value: '7' } });
    expect(screen.getByRole('spinbutton', { name: 'Dismiss below', description: '' })).toBe(line()); // valid: no message, no link to Saving…
  });

  it("F9: a failed save is in the description of the number it undid and of the switch", async () => {
    stateful({ enabled: true, below: 5, quiet: false }, () => HttpResponse.json({ message: 'disk full' }, { status: 500 }));
    renderWithClient(<ProfilePage />);
    fireEvent.change(await screen.findByLabelText('Dismiss below'), { target: { value: '7' } });
    await screen.findByText("Couldn't save. Your change was undone.");
    expect(screen.getByRole('spinbutton', { name: 'Dismiss below', description: "Couldn't save. Your change was undone." })).toBe(line());
    expect(screen.getByRole('switch', { name: 'Auto-dismiss low scores', description: "Couldn't save. Your change was undone." })).toBe(sw());
  });

  it('R2: with a failed save showing and the number then invalid, the switch is not described by the number text', async () => {
    stateful({ enabled: true, below: 5, quiet: false }, () => HttpResponse.json({ message: 'disk full' }, { status: 500 }));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Auto-dismiss low scores' }));
    await screen.findByText("Couldn't save. Your change was undone.");
    expect(sw().getAttribute('aria-describedby')).toBeTruthy(); // a save error: described
    fireEvent.change(line(), { target: { value: '0' } });
    expect(screen.getByText('Enter a whole number from 1 to 10.')).toBeTruthy();
    expect(sw().hasAttribute('aria-describedby')).toBe(false); // the status line now says the number's text, not the save's
  });

  it('R2: the Skip confirmation switch is described by the hint and the save error, and by the hint alone once the number is invalid', async () => {
    stateful({ enabled: true, below: 5, quiet: false }, () => HttpResponse.json({ message: 'disk full' }, { status: 500 }));
    renderWithClient(<ProfilePage />);
    const quiet = () => screen.getByRole('switch', { name: 'Skip confirmation for auto-dismissed jobs' }) as HTMLButtonElement;
    await screen.findByRole('switch', { name: 'Skip confirmation for auto-dismissed jobs' });
    fireEvent.click(quiet());
    await screen.findByText("Couldn't save. Your change was undone.");
    // Both ids are useId()'s, so they come from the live DOM, never hardcoded.
    const hint = screen.getByText(/^Jobs dismissed for a low score/);
    const status = need(screen.getByText("Couldn't save. Your change was undone.").closest('[role="status"]'), 'save error status line');
    expect(quiet().getAttribute('aria-describedby')).toBe(`${hint.id} ${status.id}`);
    // ponytail: a regex, not the whole joined string - it proves the announced description ends with the error; the attribute line above is the pin for both ids and their order.
    expect(screen.getByRole('switch', { name: 'Skip confirmation for auto-dismissed jobs', description: /Couldn't save\. Your change was undone\.$/ })).toBe(quiet());
    fireEvent.change(line(), { target: { value: '0' } });
    expect(quiet().getAttribute('aria-describedby')).toBe(hint.id); // the status line now says the number's text, not the save's
  });

  it('count uses the saved line and lists only Inbox jobs below it', async () => {
    let release!: () => void;
    stateful({ enabled: true, below: 5, quiet: false }, () => new Promise<undefined>((r) => (release = () => r(undefined))));
    serveJobs(below);
    renderWithClient(<ProfilePage />);
    // 3 (Inbox) and 4.9 (Inbox, initialized) count; 4.96 shows as 5.0, applied/archived/unscored do not.
    expect(await screen.findByText('2 jobs in your Inbox already score below 5.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dismiss 2 now' })).toBeTruthy();
    expect(screen.getByText('Applies to jobs scored from now on, and to re-scores.')).toBeTruthy();
    fireEvent.change(line(), { target: { value: '8' } }); // typed, not saved yet: the count stays on the saved 5
    expect(await screen.findByText('Saving…')).toBeTruthy();
    expect(screen.getByText('2 jobs in your Inbox already score below 5.')).toBeTruthy();
    release();
    expect(await screen.findByText('3 jobs in your Inbox already score below 8.')).toBeTruthy();
  });

  // Task 21 fix round 2: the server never dismisses a job with an open run, a stopped one included, so the count leaves them out.
  it('count leaves out a job with an open run, a stopped one included', async () => {
    serve({ autoDismiss: { enabled: true, below: 5, quiet: false } });
    serveJobs([job(1, { score: 3 }), job(2, { score: 3, applying: { runId: 2, state: 'running' } }), job(3, { score: 3, applying: { runId: 3, state: 'stopped' } })]);
    renderWithClient(<ProfilePage />);
    expect(await screen.findByText('1 job in your Inbox already score below 5.')).toBeTruthy();
  });

  it('one job below uses the singular', async () => {
    serve({ autoDismiss: { enabled: true, below: 4, quiet: false } });
    serveJobs([job(1, { score: 3 })]);
    renderWithClient(<ProfilePage />);
    expect(await screen.findByText('1 job in your Inbox already score below 4.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dismiss 1 now' })).toBeTruthy();
  });

  it('Dismiss N now POSTs { below } and shows the moved count', async () => {
    serve({ autoDismiss: { enabled: true, below: 6, quiet: false } });
    let left = below;
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs: left, noProfile: false })));
    const posts: unknown[] = [];
    let release!: () => void;
    server.use(http.post('*/api/jobs/auto-dismiss', async ({ request }) => {
      posts.push(await request.json());
      await new Promise<void>((r) => (release = r));
      left = below.slice(3); // what is left scores 5 or more, or is not in the Inbox
      return HttpResponse.json({ moved: 3 });
    }));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 3 now' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dismissing…' }).getAttribute('aria-disabled')).toBe('true'));
    release();
    expect(await screen.findByText('Moved 3 jobs to Finished as Abandoned.')).toBeTruthy();
    expect(posts).toEqual([{ below: 6 }]);
    expect(screen.queryByRole('button', { name: /Dismiss \d+ now/ })).toBeNull();
  });

  it('sweep error shows the message and Try again resends the same line', async () => {
    serve({ autoDismiss: { enabled: true, below: 5, quiet: false } });
    serveJobs(below);
    const posts: unknown[] = [];
    server.use(http.post('*/api/jobs/auto-dismiss', async ({ request }) => { posts.push(await request.json()); return HttpResponse.json({ message: 'disk full' }, { status: 500 }); }));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 2 now' }));
    expect(await screen.findByText("Couldn't dismiss them: disk full. Nothing was moved.")).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe("Couldn't dismiss them: disk full. Nothing was moved."); // announced to screen readers
    expect(toast.error).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(posts).toEqual([{ below: 5 }, { below: 5 }]));
  });

  it('an invalid line hides a sweep error and its Try again', async () => {
    serve({ autoDismiss: { enabled: true, below: 5, quiet: false } });
    serveJobs(below);
    server.use(http.post('*/api/jobs/auto-dismiss', () => HttpResponse.json({ message: 'disk full' }, { status: 500 })));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 2 now' }));
    expect(await screen.findByText(/Couldn't dismiss them/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Dismiss below'), { target: { value: '0' } });
    expect(screen.getByText('Enter a whole number from 1 to 10.')).toBeTruthy();
    expect(screen.queryByText(/Couldn't dismiss them/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  // The line moved to 8 elsewhere (another tab) while this page still counted at 5.
  const lineMovesTo8 = (status: number, message: string) => {
    const st = stateful({ enabled: true, below: 5, quiet: false });
    serveJobs(below);
    let profileGets = 0;
    server.use(http.get('*/api/profile', () => { profileGets++; return HttpResponse.json({ ...base, autoDismiss: st.autoDismiss }); }));
    const posts: unknown[] = [];
    server.use(http.post('*/api/jobs/auto-dismiss', async ({ request }) => { posts.push(await request.json()); st.autoDismiss = { enabled: true, below: 8, quiet: false }; return HttpResponse.json({ message }, { status }); }));
    return { posts, gets: () => profileGets };
  };

  it('409: the line changed; Try again sweeps nothing and shows the fresh count at the saved line', async () => {
    const f = lineMovesTo8(409, 'the line changed');
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 2 now' }));
    expect(await screen.findByText("Couldn't dismiss them: the line changed. Nothing was moved.")).toBeTruthy();
    await waitFor(() => expect(f.gets()).toBe(2)); // the profile is refetched after the 409
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('3 jobs in your Inbox already score below 8.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dismiss 3 now' })).toBeTruthy();
    expect(screen.queryByText(/Couldn't dismiss them/)).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(f.posts).toEqual([{ below: 5 }]); // Try again sent nothing
  });

  it('409 before the profile refetch lands: Try again still sweeps nothing', async () => {
    const f = lineMovesTo8(409, 'the line changed');
    const gate = new Promise<void>(() => undefined); // the refetch after the 409 never answers
    let n = 0;
    server.use(http.get('*/api/profile', async () => { if (++n > 1) await gate; return HttpResponse.json({ ...base, autoDismiss: { enabled: true, below: 5, quiet: false } }); }));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 2 now' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Dismiss 2 now' })).toBeTruthy(); // error cleared; still the line this page has saved
    expect(screen.queryByText(/Couldn't dismiss them/)).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(f.posts).toEqual([{ below: 5 }]);
  });

  it('other error after the saved line moved: Try again sweeps nothing and shows the fresh count', async () => {
    const f = lineMovesTo8(500, 'disk full');
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 2 now' }));
    expect(await screen.findByText("Couldn't dismiss them: disk full. Nothing was moved.")).toBeTruthy();
    await waitFor(() => expect(f.gets()).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Dismiss 3 now' })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    expect(f.posts).toEqual([{ below: 5 }]);
  });

  it('Dismiss N now is disabled while a line save is in flight', async () => {
    let release!: () => void;
    stateful({ enabled: true, below: 5, quiet: false }, () => new Promise<undefined>((r) => (release = () => r(undefined))));
    serveJobs(below);
    renderWithClient(<ProfilePage />);
    expect((await screen.findByRole('button', { name: 'Dismiss 2 now' })).getAttribute('aria-disabled')).toBe(null);
    fireEvent.change(line(), { target: { value: '8' } });
    expect(await screen.findByText('Saving…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dismiss 2 now' }).getAttribute('aria-disabled')).toBe('true');
    release();
    expect((await screen.findByRole('button', { name: 'Dismiss 3 now' })).getAttribute('aria-disabled')).toBe(null);
  });

  it('a new save clears an old sweep error', async () => {
    stateful({ enabled: true, below: 5, quiet: false });
    serveJobs(below);
    server.use(http.post('*/api/jobs/auto-dismiss', () => HttpResponse.json({ message: 'the line changed' }, { status: 409 })));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 2 now' }));
    expect(await screen.findByText(/Couldn't dismiss them/)).toBeTruthy();
    fireEvent.change(line(), { target: { value: '4' } });
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(screen.queryByText(/Couldn't dismiss them/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Dismiss 1 now' })).toBeTruthy();
  });

  it('no jobs below: no callout, "No Inbox job scores below 5 right now."', async () => {
    serve({ autoDismiss: { enabled: true, below: 5, quiet: false } });
    serveJobs([job(1, { score: 5 }), job(2, { score: 2, status: 'applied' })]);
    renderWithClient(<ProfilePage />);
    expect(await screen.findByText('Applies to jobs scored from now on. No Inbox job scores below 5 right now.')).toBeTruthy();
    expect(screen.queryByText(/in your Inbox already score below/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Dismiss \d+ now/ })).toBeNull();
  });
});

describe('Home city', () => {
  const city = () => screen.getByLabelText('Home city') as HTMLSelectElement;
  const puts = (put?: () => Response) => {
    const sent: unknown[] = [];
    server.use(http.patch('*/api/profile', async ({ request }) => { sent.push(await request.json()); return put ? put() : HttpResponse.json({ ...base, homeCity: 'Austin, TX' }); }));
    return sent;
  };

  it('a list with Not set first, saved on change with only { homeCity }', async () => {
    serve({ homeCity: null });
    const sent = puts();
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    expect([...city().options].map((o) => o.text)).toEqual(['Not set', ...HOME_CITY_NAMES]);
    expect(city().value).toBe('');
    expect(screen.getByText('Picks the band when a salary is split by location.')).toBeTruthy();
    fireEvent.change(city(), { target: { value: 'Austin, TX' } });
    await waitFor(() => expect(sent).toEqual([{ homeCity: 'Austin, TX' }]), { timeout: 2000 });
    expect(await screen.findByText('Saved', undefined, { timeout: 2000 })).toBeTruthy();
  });

  it('shows the profile home city, and Not set PATCHes { homeCity: null }', async () => {
    serve({ homeCity: 'Austin, TX' });
    const sent = puts();
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    expect(city().value).toBe('Austin, TX');
    fireEvent.change(city(), { target: { value: '' } });
    await waitFor(() => expect(sent).toEqual([{ homeCity: null }]), { timeout: 2000 });
  });

  it('while the save is in flight the select shows the new city', async () => {
    serve({ homeCity: 'Austin, TX' });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let sent = 0;
    server.use(http.patch('*/api/profile', async () => { sent++; await gate; return HttpResponse.json({ ...base, homeCity: 'Boston, MA' }); }));
    renderWithClient(<ProfilePage />);
    await sectionsLoaded();
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    expect(city().disabled).toBe(false);
    await waitFor(() => expect(sent).toBe(1), { timeout: 2000 }); // past the debounce: the PUT is now in flight, held by the gate
    expect(city().disabled).toBe(false);
    expect(city().value).toBe('Boston, MA');
    release();
    expect(await screen.findByText('Saved', undefined, { timeout: 2000 })).toBeTruthy();
  });

  it('no flash back: after a save the select keeps the new city while the profile refetch is still on its way', async () => {
    let stored = 'Austin, TX';
    let hold: Promise<void> | null = null;
    let release!: () => void;
    server.use(
      http.get('*/api/profile', async () => { const c = stored; if (hold) await hold; return HttpResponse.json({ ...base, homeCity: c }); }),
      http.patch('*/api/profile', async ({ request }) => {
        stored = ((await request.json()) as { homeCity: string }).homeCity;
        hold = new Promise<void>((r) => (release = r)); // the refetch after this save waits
        return HttpResponse.json({ ...base, homeCity: stored });
      }),
    );
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    expect(city().value).toBe('Austin, TX');
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    await waitFor(() => expect(hold).not.toBeNull(), { timeout: 2000 });
    for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r, 40)); expect(city().value).toBe('Boston, MA'); }
    hold = null; release();
    expect(await screen.findByText('Saved', undefined, { timeout: 2000 })).toBeTruthy();
    expect(city().value).toBe('Boston, MA');
  });

  it('a failed save shows the undo copy, not the server text, and keeps the saved value', async () => {
    serve({ homeCity: 'Austin, TX' });
    puts(() => HttpResponse.json({ message: 'Internal server error' }, { status: 500 }));
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: HOME_CITY_NAMES.find((n) => n !== 'Austin, TX') } });
    expect(await screen.findByText("Couldn't save. Your choice was undone.", undefined, { timeout: 2000 })).toBeTruthy();
    expect(screen.queryByText('Internal server error')).toBeNull();
    expect(city().value).toBe('Austin, TX');
    expect(screen.getByRole('button', { name: 'Save preferences' }).getAttribute('aria-disabled')).toBe(null);
  });

  it('three quick changes send one PUT with the last city, and the select stays enabled and focused', async () => {
    serve({ homeCity: null });
    const sent = puts();
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    city().focus();
    for (const v of ['Boston, MA', 'Chicago, IL', 'Austin, TX']) {
      fireEvent.change(city(), { target: { value: v } });
      expect(city().disabled).toBe(false);
      expect(document.activeElement).toBe(city());
      expect(city().value).toBe(v);
    }
    expect(sent).toEqual([]);
    await waitFor(() => expect(sent).toEqual([{ homeCity: 'Austin, TX' }]), { timeout: 2000 });
    await new Promise((r) => setTimeout(r, 600));
    expect(sent).toEqual([{ homeCity: 'Austin, TX' }]);
    expect(document.activeElement).toBe(city());
  });

  it('a second choice made while the first save is in flight waits for it: sent in order, last choice shown and saved', async () => {
    let stored = 'Austin, TX'; // the server's city: the GET after a save returns what the last PUT stored
    server.use(http.get('*/api/profile', () => HttpResponse.json({ ...base, homeCity: stored })));
    const sent: unknown[] = [];
    const gates: (() => void)[] = [];
    server.use(http.patch('*/api/profile', async ({ request }) => {
      const body = (await request.json()) as { homeCity: string };
      sent.push(body);
      await new Promise<void>((r) => gates.push(r));
      stored = body.homeCity;
      return HttpResponse.json({ ...base, homeCity: body.homeCity });
    }));
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    await waitFor(() => expect(sent).toEqual([{ homeCity: 'Boston, MA' }]), { timeout: 2000 });
    fireEvent.change(city(), { target: { value: 'Chicago, IL' } });
    await settle(500); // past the debounce, first PUT still held
    expect(sent).toEqual([{ homeCity: 'Boston, MA' }]); // the second is queued, not sent
    expect(city().value).toBe('Chicago, IL');
    gates[0]();
    await waitFor(() => expect(sent).toEqual([{ homeCity: 'Boston, MA' }, { homeCity: 'Chicago, IL' }]), { timeout: 2000 });
    await new Promise((r) => setTimeout(r, 100)); // the first has settled; the second is still held
    expect(screen.queryByText('Saved')).toBeNull();
    expect(city().value).toBe('Chicago, IL'); // the first settled: no flash back to Boston or Austin
    gates[1]();
    expect(await screen.findByText('Saved', undefined, { timeout: 2000 })).toBeTruthy();
    await waitFor(() => expect(city().value).toBe('Chicago, IL'));
  });

  it('the error is hidden once a new choice is waiting', async () => {
    serve({ homeCity: 'Austin, TX' });
    const sent = puts(() => HttpResponse.json({ message: 'Internal server error' }, { status: 500 }));
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    expect(await screen.findByText("Couldn't save. Your choice was undone.", undefined, { timeout: 2000 })).toBeTruthy();
    fireEvent.change(city(), { target: { value: 'Chicago, IL' } });
    expect(screen.queryByText("Couldn't save. Your choice was undone.")).toBeNull();
    await waitFor(() => expect(sent).toHaveLength(2), { timeout: 2000 }); // let the second save finish inside this test
    expect(await screen.findByText("Couldn't save. Your choice was undone.")).toBeTruthy(); // its own failure shows again
  });

  it('a failed first save does not stop the queued second one', async () => {
    serve({ homeCity: 'Austin, TX' });
    const sent: { homeCity: string }[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.patch('*/api/profile', async ({ request }) => {
      const body = (await request.json()) as { homeCity: string };
      sent.push(body);
      if (sent.length === 1) { await gate; return HttpResponse.json({ message: 'Internal server error' }, { status: 500 }); }
      return HttpResponse.json({ ...base, homeCity: body.homeCity });
    }));
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    await waitFor(() => expect(sent).toHaveLength(1), { timeout: 2000 });
    fireEvent.change(city(), { target: { value: 'Chicago, IL' } });
    await settle(500);
    release();
    await waitFor(() => expect(sent.map((b) => b.homeCity)).toEqual(['Boston, MA', 'Chicago, IL']), { timeout: 2000 });
    expect(await screen.findByText('Saved', undefined, { timeout: 2000 })).toBeTruthy();
  });

  it('only the newest choice toasts: an older save failing after leaving stays quiet', async () => {
    serve({ homeCity: 'Austin, TX' });
    const sent: { homeCity: string }[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.patch('*/api/profile', async ({ request }) => {
      const body = (await request.json()) as { homeCity: string };
      sent.push(body);
      if (sent.length === 1) { await gate; return HttpResponse.json({ message: 'Internal server error' }, { status: 500 }); }
      return HttpResponse.json({ ...base, homeCity: body.homeCity });
    }));
    const { unmount } = renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    await waitFor(() => expect(sent).toHaveLength(1), { timeout: 2000 });
    fireEvent.change(city(), { target: { value: 'Chicago, IL' } });
    unmount();
    await new Promise((r) => setTimeout(r, 500)); // Chicago's debounce fires and queues behind Boston
    release();
    await waitFor(() => expect(sent).toHaveLength(2), { timeout: 2000 });
    await new Promise((r) => setTimeout(r, 200));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('leaving and returning: the old card\'s held save failing is not the newest, so no toast beside the new Saved', async () => {
    serve({ homeCity: 'Austin, TX' });
    const sent: { homeCity: string }[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.patch('*/api/profile', async ({ request }) => {
      const body = (await request.json()) as { homeCity: string };
      sent.push(body);
      if (sent.length === 1) { await gate; return HttpResponse.json({ message: 'Internal server error' }, { status: 500 }); }
      return HttpResponse.json({ ...base, homeCity: body.homeCity });
    }));
    const first = renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    await waitFor(() => expect(sent).toHaveLength(1), { timeout: 2000 });
    first.unmount();
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: 'Chicago, IL' } });
    await waitFor(() => expect(sent).toHaveLength(2), { timeout: 2000 });
    release();
    expect(await screen.findByText('Saved', undefined, { timeout: 2000 })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 200));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('picking A, B, A: the first A failing after leaving does not toast, the last A is the newest', async () => {
    serve({ homeCity: 'Austin, TX' });
    const sent: { homeCity: string }[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.patch('*/api/profile', async ({ request }) => {
      const body = (await request.json()) as { homeCity: string };
      sent.push(body);
      if (sent.length === 1) { await gate; return HttpResponse.json({ message: 'Internal server error' }, { status: 500 }); }
      return HttpResponse.json({ ...base, homeCity: body.homeCity });
    }));
    const { unmount } = renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    await waitFor(() => expect(sent).toHaveLength(1), { timeout: 2000 });
    fireEvent.change(city(), { target: { value: 'Chicago, IL' } });
    await settle(500);
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    unmount();
    await new Promise((r) => setTimeout(r, 500));
    release();
    await waitFor(() => expect(sent).toHaveLength(3), { timeout: 2000 });
    await new Promise((r) => setTimeout(r, 200));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('picking A, B, A on the page: no Saved and no flash of B until the last save settles', async () => {
    serve({ homeCity: 'Austin, TX' });
    const sent: { homeCity: string }[] = [];
    const gates: (() => void)[] = [];
    server.use(http.patch('*/api/profile', async ({ request }) => {
      const body = (await request.json()) as { homeCity: string };
      sent.push(body);
      await new Promise<void>((r) => gates.push(r));
      return HttpResponse.json({ ...base, homeCity: body.homeCity });
    }));
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    await waitFor(() => expect(sent).toHaveLength(1), { timeout: 2000 });
    fireEvent.change(city(), { target: { value: 'Chicago, IL' } });
    await settle(500);
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    await settle(500); // all three queued; the first PUT still held
    gates[0]();
    await waitFor(() => expect(sent).toHaveLength(2), { timeout: 2000 });
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByText('Saved')).toBeNull();
    expect(city().value).toBe('Boston, MA');
    gates[1]();
    await waitFor(() => expect(sent).toHaveLength(3), { timeout: 2000 });
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByText('Saved')).toBeNull();
    expect(city().value).toBe('Boston, MA');
    gates[2]();
    expect(await screen.findByText('Saved', undefined, { timeout: 2000 })).toBeTruthy();
  });

  it('two newest-choice failures after leaving reuse one toast id, so they replace rather than stack', async () => {
    serve({ homeCity: 'Austin, TX' });
    const sent = puts(() => HttpResponse.json({ message: 'Internal server error' }, { status: 500 }));
    for (const [i, v] of ['Boston, MA', 'Chicago, IL'].entries()) {
      const { unmount } = renderWithClient(<ProfilePage />);
      await screen.findByLabelText('Home city');
      fireEvent.change(city(), { target: { value: v } });
      unmount();
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(i + 1), { timeout: 2000 });
    }
    expect(sent).toHaveLength(2);
    expect(vi.mocked(toast.error).mock.calls.map((c) => c[1])).toEqual([{ id: 'home-city-save' }, { id: 'home-city-save' }]);
  });

  it('the inline error is an alert with the undo copy', async () => {
    serve({ homeCity: 'Austin, TX' });
    puts(() => HttpResponse.json({ message: 'Internal server error' }, { status: 500 }));
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    expect((await screen.findByRole('alert', undefined, { timeout: 2000 })).textContent).toBe("Couldn't save. Your choice was undone.");
  });

  it('a save that fails after leaving the page shows the global error', async () => {
    serve({ homeCity: 'Austin, TX' });
    const sent = puts(() => HttpResponse.json({ message: 'Internal server error' }, { status: 500 }));
    const { unmount } = renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    unmount(); // before the 300 ms debounce: the save still runs
    await waitFor(() => expect(sent).toHaveLength(1), { timeout: 2000 });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't save your Home city. Your choice was undone.", { id: 'home-city-save' }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('under StrictMode a mounted failure shows only the inline error', async () => {
    serve({ homeCity: 'Austin, TX' });
    puts(() => HttpResponse.json({ message: 'Internal server error' }, { status: 500 }));
    renderWithClient(<StrictMode><ProfilePage /></StrictMode>);
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    expect(await screen.findByText("Couldn't save. Your choice was undone.", undefined, { timeout: 2000 })).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('an older save succeeds and the newest fails: only the undo error, never Saved', async () => {
    serve({ homeCity: 'Austin, TX' });
    const sent: { homeCity: string }[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.patch('*/api/profile', async ({ request }) => {
      const body = (await request.json()) as { homeCity: string };
      sent.push(body);
      if (sent.length === 1) { await gate; return HttpResponse.json({ ...base, homeCity: body.homeCity }); }
      return HttpResponse.json({ message: 'Internal server error' }, { status: 500 });
    }));
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    await waitFor(() => expect(sent).toHaveLength(1), { timeout: 2000 });
    fireEvent.change(city(), { target: { value: 'Chicago, IL' } });
    await settle(500);
    release();
    expect(await screen.findByText("Couldn't save. Your choice was undone.", undefined, { timeout: 2000 })).toBeTruthy();
    expect(screen.queryByText('Saved')).toBeNull();
  });
});

describe('a save that fails after leaving Profile', () => {
  // Each request is held until the page is gone, then fails: its inline error has nowhere to show, so a toast tells.
  const held = (method: 'patch' | 'post', path: string) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const hits: number[] = [];
    server.use(http[method](path, async () => { hits.push(1); await gate; return HttpResponse.json({ message: 'Internal server error' }, { status: 500 }); }));
    return { hits, release };
  };
  const arms: [string, 'patch' | 'post', string, () => Promise<void>, string, string][] = [
    ['Save preferences', 'patch', '*/api/profile', async () => { fireEvent.click(await screen.findByRole('button', { name: 'Save preferences' })); },
      "Couldn't save your preferences. Nothing was changed.", 'prefs-save'],
    ['the resume upload', 'post', '*/api/profile/resume', async () => { fireEvent.change(await screen.findByLabelText('Resume file'), { target: { files: [new File(['x'], 'a.pdf')] } }); },
      "Couldn't upload your resume. Nothing was changed.", 'resume-upload'],
    ['Dismiss N now', 'post', '*/api/jobs/auto-dismiss', async () => { fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 1 now' })); },
      "Couldn't dismiss the jobs below your line. Nothing was moved.", 'auto-dismiss-sweep'],
  ];
  it.each(arms)('%s toasts once, under its own id', async (_n, method, path, act_, text, id) => {
    serve({ autoDismiss: { enabled: true, below: 5, quiet: false } });
    serveJobs([job(1, { score: 3 })]);
    const h = held(method, path);
    const { unmount } = renderWithClient(<ProfilePage />);
    await act_();
    await waitFor(() => expect(h.hits).toHaveLength(1));
    unmount();
    h.release();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(text, { id }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it.each(arms)('%s failing on the page shows only the inline error', async (_n, method, path, act_) => {
    serve({ autoDismiss: { enabled: true, below: 5, quiet: false } });
    serveJobs([job(1, { score: 3 })]);
    const h = held(method, path);
    renderWithClient(<StrictMode><ProfilePage /></StrictMode>);
    await act_();
    await waitFor(() => expect(h.hits).toHaveLength(1));
    h.release();
    await screen.findByText(/Internal server error/);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('two saves failing at once both toast, each under its own id', async () => {
    serve();
    const prefs = held('patch', '*/api/profile');
    const resume = held('post', '*/api/profile/resume');
    const { unmount } = renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save preferences' }));
    fireEvent.change(screen.getByLabelText('Resume file'), { target: { files: [new File(['x'], 'a.pdf')] } });
    await waitFor(() => expect([prefs.hits.length, resume.hits.length]).toEqual([1, 1]));
    unmount();
    prefs.release(); resume.release();
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    expect(vi.mocked(toast.error).mock.calls.map((c) => c[1])).toEqual(expect.arrayContaining([{ id: 'prefs-save' }, { id: 'resume-upload' }]));
  });
});

describe('status lines are mounted before their text arrives (some screen readers skip a region inserted already filled)', () => {
  const regions = () => screen.queryAllByRole('status');
  /** The region now holding `text` was already on the page in `before`. */
  const was = (before: HTMLElement[], text: string | RegExp) => expect(before).toContain(screen.getByText(text).closest('[role="status"]'));

  it('Home city Saved', async () => {
    serve({ homeCity: null });
    server.use(http.patch('*/api/profile', () => HttpResponse.json({ ...base, homeCity: 'Austin, TX' })));
    renderWithClient(<ProfilePage />);
    const before = (await screen.findByLabelText('Home city'), regions());
    fireEvent.change(screen.getByLabelText('Home city'), { target: { value: 'Austin, TX' } });
    await screen.findByText('Saved', undefined, { timeout: 2000 });
    was(before, 'Saved');
  });

  it('Save preferences Saved', async () => {
    serve();
    server.use(http.patch('*/api/profile', () => HttpResponse.json(base)));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save preferences' }));
    const before = regions();
    await screen.findByText('Saved');
    was(before, 'Saved');
  });

  it('the Auto-dismiss line status, and the moved count', async () => {
    serve({ autoDismiss: { enabled: true, below: 5, quiet: false } });
    serveJobs([job(1, { score: 3 })]);
    server.use(http.post('*/api/jobs/auto-dismiss', () => { serveJobs([]); return HttpResponse.json({ moved: 1 }); }));
    // Typing the line back to 5 arms the card's debounce, so it PATCHes the line; the reply is the profile with it saved.
    server.use(http.patch('*/api/profile', () => HttpResponse.json({ ...base, autoDismiss: { enabled: true, below: 5, quiet: false } })));
    renderWithClient(<ProfilePage />);
    await screen.findByRole('button', { name: 'Dismiss 1 now' });
    const before = regions();
    fireEvent.change(screen.getByLabelText('Dismiss below'), { target: { value: '0' } });
    was(before, 'Enter a whole number from 1 to 10.');
    fireEvent.change(screen.getByLabelText('Dismiss below'), { target: { value: '5' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 1 now' }, { timeout: 2000 }));
    await screen.findByText('Moved 1 job to Finished as Abandoned.');
    was(before, 'Moved 1 job to Finished as Abandoned.');
  });

  it('the stale-scores banner', async () => {
    let stale = 0;
    server.use(http.get('*/api/profile', () => HttpResponse.json({ ...base, staleCount: stale })), http.patch('*/api/profile', () => HttpResponse.json(base)));
    renderWithClient(<ProfilePage />);
    await screen.findByRole('button', { name: 'Save preferences' });
    const before = regions();
    stale = 2;
    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' })); // the save refetches the profile
    await screen.findByRole('button', { name: 'Re-score 2 jobs' });
    was(before, /2 jobs/);
  });
});

describe('Score weights card', () => {
  // A profile server that keeps what is PUT, so the refetch after a save shows it. below: 6 is the line every new
  // profile mock reads (the sites still held at 5 are deferred, not swept).
  const stateful = (scoreWeights?: Record<string, number>, put?: () => Response) => {
    const st = { scoreWeights, puts: [] as unknown[] };
    server.use(
      http.get('*/api/profile', () => HttpResponse.json({ ...base, autoDismiss: { enabled: false, below: 6, quiet: false }, ...(st.scoreWeights && { scoreWeights: st.scoreWeights }) })),
      http.patch('*/api/profile', async ({ request }) => {
        const b = (await request.json()) as { scoreWeights: Record<string, number> };
        st.puts.push(b);
        const r = put?.();
        if (r) return r;
        st.scoreWeights = { skills: 1, level: 1, location: 1, pay: 1, bonus_equity: 1, culture: 1, ...st.scoreWeights, ...b.scoreWeights };
        return HttpResponse.json({ ...base, autoDismiss: { enabled: false, below: 6, quiet: false }, scoreWeights: st.scoreWeights });
      }),
    );
    return st;
  };
  // Scoped to the card, so a label elsewhere on the page cannot answer for one of the six.
  const card = () => need(screen.getByRole('heading', { name: 'Score weights' }).closest('section'), 'Score weights card');
  const input = (name: string) => within(card()).getByLabelText(name) as HTMLInputElement;
  const saves = () => screen.getByRole('button', { name: 'Save weights' });
  // The page is a skeleton until the profile lands, so every arm waits for the card's own save button first.
  const open = async () => { renderWithClient(<ProfilePage />); await screen.findByRole('button', { name: 'Save weights' }); };

  it('nothing stored: six inputs at 1, each criterion\'s share, and the straight-away line', async () => {
    stateful();
    await open();
    for (const name of ['Skills', 'Level', 'Location', 'Pay', 'Bonus & equity', 'Culture']) expect(input(name).value).toBe('1');
    const skills = input('Skills');
    expect([skills.min, skills.max, skills.step, skills.type]).toEqual(['0', '5', '0.5', 'number']);
    expect(within(card()).getAllByText('17% of the score')).toHaveLength(6); // 1 of 6 each
    expect(screen.getByText('Changes apply to the scores straight away.')).toBeTruthy();
    // No stale banner: a weight is not an AI input, so nothing is marked stale and nothing is re-scored.
    expect(within(card()).queryByText(/stale/i)).toBeNull();
    expect(screen.queryByText(/Re-score/)).toBeNull();
  });

  it('the stored weights are what the inputs show', async () => {
    stateful({ skills: 2.5, level: 1, location: 1, pay: 0, bonus_equity: 1, culture: 1 });
    await open();
    expect(input('Skills').value).toBe('2.5');
    expect(input('Pay').value).toBe('0');
    expect(within(card()).getByText('38% of the score')).toBeTruthy(); // 2.5 of 6.5
    expect(within(card()).getByText('0% of the score')).toBeTruthy();
  });

  it('changing a weight PATCHes that key alone, moves the share, and saves', async () => {
    const st = stateful();
    await open();
    fireEvent.change(input('Skills'), { target: { value: '3' } });
    expect(within(card()).getByText('38% of the score')).toBeTruthy(); // 3 of 8
    expect(within(card()).getAllByText('13% of the score')).toHaveLength(5); // 1 of 8 each
    fireEvent.click(saves());
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(st.puts).toEqual([{ scoreWeights: { skills: 3 } }]);
    expect(input('Skills').value).toBe('3'); // the refetch shows what was stored
  });

  it('a cleared input fails the save with its own error and sends nothing', async () => {
    const st = stateful();
    await open();
    await sectionsLoaded();
    fireEvent.change(input('Skills'), { target: { value: '' } });
    expect(screen.getByRole('alert').textContent).toBe('Enter a number from 0 to 5 for each criterion, in steps of 0.5.');
    expect(input('Skills').getAttribute('aria-invalid')).toBe('true');
    expect(within(card()).queryByText(/% of the score/)).toBeNull(); // no share is claimed for a draft that will not save
    fireEvent.click(saves());
    await new Promise((r) => setTimeout(r, 50)); // a save that was going to be made would have landed by now
    expect(st.puts).toEqual([]); // an empty field is never stored as 0, and no partial map goes out
    // The same wait sees the request once one is made, so the empty expectation above is not a wait that cannot fire.
    fireEvent.change(input('Skills'), { target: { value: '2' } });
    fireEvent.click(saves());
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(st.puts).toEqual([{ scoreWeights: { skills: 2 } }]);
  });

  // A3: main's per-field convention (93c118456) — only the field the schema refused is marked invalid and described by the
  // error, and the five valid weights beside it are left alone. The control fixes the field and sees the mark clear, so the
  // probe reports a miss as well as a hit.
  it('only the cleared weight is marked invalid and described by the error; the other five are left alone', async () => {
    stateful();
    await open();
    fireEvent.change(input('Skills'), { target: { value: '' } });
    const alertId = screen.getByRole('alert').id;
    expect(alertId).toBeTruthy(); // the error is named, so the refused field can point at it
    expect(input('Skills').getAttribute('aria-invalid')).toBe('true'); // the field the schema refused
    expect(input('Skills').getAttribute('aria-describedby')).toBe(alertId); // and described by it
    for (const name of ['Level', 'Location', 'Pay', 'Bonus & equity', 'Culture']) {
      expect(input(name).hasAttribute('aria-invalid')).toBe(false); // a valid weight is not marked
      expect(input(name).hasAttribute('aria-describedby')).toBe(false); // and not described
    }
    // control: fixing the field clears the mark and the description, so the probe is not stuck reporting a hit
    fireEvent.change(input('Skills'), { target: { value: '2' } });
    expect(input('Skills').hasAttribute('aria-invalid')).toBe(false);
    expect(input('Skills').hasAttribute('aria-describedby')).toBe(false);
  });

  // A3: main's per-field convention (93c118456), with TWO refused fields at once — every refused field is marked and
  // described, not only the first. The control fixes one of the two and sees only its mark clear while the other stays,
  // so the probe reports a miss as well as a hit.
  it('with two weights cleared, both are marked invalid and described by the error; the other four are left alone', async () => {
    stateful();
    await open();
    fireEvent.change(input('Skills'), { target: { value: '' } });
    fireEvent.change(input('Pay'), { target: { value: '' } });
    const alertId = screen.getByRole('alert').id;
    expect(alertId).toBeTruthy(); // the error is named, so the refused fields can point at it
    expect(input('Skills').getAttribute('aria-invalid')).toBe('true'); // the first field the schema refused
    expect(input('Skills').getAttribute('aria-describedby')).toBe(alertId);
    expect(input('Pay').getAttribute('aria-invalid')).toBe('true'); // the second refused field is marked too, not only the first
    expect(input('Pay').getAttribute('aria-describedby')).toBe(alertId);
    for (const name of ['Level', 'Location', 'Bonus & equity', 'Culture']) {
      expect(input(name).hasAttribute('aria-invalid')).toBe(false); // a valid weight is not marked
      expect(input(name).hasAttribute('aria-describedby')).toBe(false); // and not described
    }
    // control: fixing one refused field clears only its mark; the other stays until it is fixed too
    fireEvent.change(input('Pay'), { target: { value: '1' } });
    expect(input('Pay').hasAttribute('aria-invalid')).toBe(false);
    expect(input('Pay').hasAttribute('aria-describedby')).toBe(false);
    expect(input('Skills').getAttribute('aria-invalid')).toBe('true');
    expect(input('Skills').getAttribute('aria-describedby')).toBe(alertId);
  });

  it('a typed 0.3 is refused by the card and never sent', async () => {
    const st = stateful();
    await open();
    await sectionsLoaded();
    fireEvent.change(input('Pay'), { target: { value: '0.3' } }); // the step attribute holds nothing: the schema is the holder
    expect(screen.getByRole('alert').textContent).toBe('Enter a number from 0 to 5 for each criterion, in steps of 0.5.');
    fireEvent.click(saves());
    await new Promise((r) => setTimeout(r, 50));
    expect(st.puts).toEqual([]);
    // The same wait sees the request once one is made, so the empty expectation is not a wait that cannot fire.
    fireEvent.change(input('Pay'), { target: { value: '1.5' } });
    fireEvent.click(saves());
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(st.puts).toHaveLength(1);
  });

  it('all six at 0 is valid and claims no share', async () => {
    const st = stateful({ skills: 0, level: 0, location: 0, pay: 0, bonus_equity: 0, culture: 0 });
    await open();
    expect(input('Skills').value).toBe('0');
    expect(screen.queryByRole('alert')).toBeNull(); // a valid set: no error line
    expect(within(card()).queryByText(/% of the score/)).toBeNull(); // nothing to divide by: no share is claimed
    fireEvent.click(saves());
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(st.puts).toEqual([{ scoreWeights: {} }]); // nothing changed
  });

  it('a refused save shows the server\'s message and keeps the typed weights', async () => {
    const st = stateful(undefined, () => HttpResponse.json({ message: 'scoreWeights.skills: Invalid number: must be a multiple of 0.5' }, { status: 400 }));
    await open();
    fireEvent.change(input('Skills'), { target: { value: '2' } });
    fireEvent.click(saves());
    expect(await screen.findByRole('alert', undefined, { timeout: 2000 })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('scoreWeights.skills: Invalid number: must be a multiple of 0.5');
    expect(screen.queryByText('Saved')).toBeNull();
    expect(input('Skills').value).toBe('2'); // the draft is kept, so the user can fix it
    expect(st.puts).toHaveLength(1);
  });
});

describe('Auto-dismiss card: copies and the track record', () => {
  const day = 86_400_000;
  const answers = (n: number, o: (i: number) => object = () => ({})) =>
    Array.from({ length: n }, (_, i) => ({ jobId: i + 1, otherId: 100 + i, title: `Title ${i + 1}`, company: `Co${i + 1}`, confidence: 90 + (i % 5), same: i !== 3, at: new Date(Date.UTC(2026, 11, 14, 12) - i * day).toISOString(), ...o(i) }));
  const puts: { dupAuto?: { enabled: boolean; min: number } }[] = [];
  const stateful = (p: object = {}) => {
    const st = { ...base, ...p } as Record<string, unknown>;
    server.use(
      http.get('*/api/profile', () => HttpResponse.json(st)),
      http.patch('*/api/profile', async ({ request }) => {
        const b = (await request.json()) as { dupAuto?: { enabled: boolean; min: number } };
        puts.push(b);
        if (b.dupAuto) st.dupAuto = { ...(st.dupAuto as object), ...b.dupAuto };
        return HttpResponse.json(st);
      }),
    );
  };
  const sw = () => screen.getByRole('switch', { name: 'Move copies automatically' });
  const min = () => screen.getByLabelText('Move copies when the AI is at least') as HTMLInputElement;
  const toggle = () => screen.getByRole('button', { name: /How your answers compare/ });
  beforeEach(() => { puts.length = 0; });

  it('on at 85 with the note when the profile has no setting (an older API); an old API has no answers either', async () => {
    serve();
    renderWithClient(<ProfilePage />);
    expect((await screen.findByRole('switch', { name: 'Move copies automatically' })).getAttribute('aria-checked')).toBe('true');
    expect(min().value).toBe('85');
    expect(screen.getByText('Less sure, or a review that fails, waits in To decide.')).toBeTruthy();
    expect(screen.getByText('Not enough answers yet: 0 of 10 answered')).toBeTruthy();
  });

  it('the switch saves dupAuto and the number saves on blur and on Enter; off disables the number and says so', async () => {
    stateful({ dupAuto: { enabled: true, min: 85 } });
    renderWithClient(<ProfilePage />);
    await screen.findByRole('switch', { name: 'Move copies automatically' });
    fireEvent.change(min(), { target: { value: '70' } });
    fireEvent.blur(min());
    await waitFor(() => expect(puts).toEqual([{ dupAuto: { min: 70 } }]));
    await waitFor(() => expect(min().value).toBe('70'));
    fireEvent.change(min(), { target: { value: '90' } });
    fireEvent.keyDown(min(), { key: 'Enter' });
    await waitFor(() => expect(puts[1]).toEqual({ dupAuto: { min: 90 } }));
    fireEvent.click(sw());
    await waitFor(() => expect(puts[2]).toEqual({ dupAuto: { enabled: false } }));
    await waitFor(() => expect(min().disabled).toBe(true));
    expect(screen.getByText('Off. Every copy waits in To decide, as before.')).toBeTruthy();
  });

  it('the number is named by its visible label, and a save says Saving… then Saved', async () => {
    stateful({ dupAuto: { enabled: true, min: 85 } });
    renderWithClient(<ProfilePage />);
    await screen.findByRole('switch', { name: 'Move copies automatically' });
    expect(screen.getByRole('spinbutton', { name: 'Move copies when the AI is at least' })).toBe(min());
    server.use(http.patch('*/api/profile', async () => { await new Promise((r) => setTimeout(r, 200)); return HttpResponse.json({ ...base, dupAuto: { enabled: false, min: 85 } }); })); // slow, so the pending line shows
    fireEvent.click(sw());
    expect(await screen.findByText('Saving…')).toBeTruthy();
    expect(await screen.findByText('Saved')).toBeTruthy();
  });

  it.each(['49', '101', '85.5', ''])('%j is refused with a message and sends nothing', async (v) => {
    stateful({ dupAuto: { enabled: true, min: 85 } });
    renderWithClient(<ProfilePage />);
    await screen.findByRole('switch', { name: 'Move copies automatically' });
    fireEvent.change(min(), { target: { value: v } });
    fireEvent.blur(min());
    expect(await screen.findByText('Enter a whole number from 50 to 100.')).toBeTruthy();
    expect(min().getAttribute('aria-invalid')).toBe('true');
    expect(puts).toEqual([]);
  });

  it('a failed save undoes the change and says so', async () => {
    server.use(http.get('*/api/profile', () => HttpResponse.json({ ...base, dupAuto: { enabled: true, min: 85 } })), http.patch('*/api/profile', () => HttpResponse.json({ message: 'no' }, { status: 500 })));
    renderWithClient(<ProfilePage />);
    await screen.findByRole('switch', { name: 'Move copies automatically' });
    fireEvent.click(sw());
    expect(await screen.findByText("Couldn't save. Your change was undone.")).toBeTruthy();
    expect(sw().getAttribute('aria-checked')).toBe('true');
  });

  it('How your answers compare: collapsed with the total chip; opens to the 10 newest; Load more adds 10; then Showing all', async () => {
    stateful({ dupAuto: { enabled: true, min: 85 }, dupAnswers: answers(23) });
    renderWithClient(<ProfilePage />);
    const t = await screen.findByRole('button', { name: /How your answers compare/ });
    expect(t.getAttribute('aria-expanded')).toBe('false');
    expect(within(t).getByText('23 checked, 22 right')).toBeTruthy();
    expect(screen.queryByText('Co1 - Title 1')).toBeNull();
    fireEvent.click(t);
    expect(t.getAttribute('aria-expanded')).toBe('true');
    const rows = () => screen.getAllByRole('listitem').filter((li) => li.textContent?.includes(' - Title '));
    expect(rows()).toHaveLength(10);
    expect(within(rows()[0]).getByText('Co1 - Title 1')).toBeTruthy(); // newest first
    expect(within(rows()[0]).getByText('AI said the same job, 90% sure · Dec 14')).toBeTruthy();
    expect(within(rows()[0]).getByText('You agreed')).toBeTruthy();
    expect(within(rows()[3]).getByText('You disagreed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(rows()).toHaveLength(20);
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(rows()).toHaveLength(23);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(screen.getByText('Showing all 23')).toBeTruthy();
    fireEvent.click(t);
    expect(screen.queryByText('Showing all 23')).toBeNull();
  });

  // ponytail: the row filter is copied from the 23-answer spec above, not shared; upgrade: lift one `rows` into the describe if a third spec needs it.
  it('exactly 11 answers show Load more once, then Showing all 11', async () => {
    stateful({ dupAuto: { enabled: true, min: 85 }, dupAnswers: answers(11) });
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: /How your answers compare/ }));
    const rows = () => screen.getAllByRole('listitem').filter((li) => li.textContent?.includes(' - Title '));
    expect(rows()).toHaveLength(10);
    expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(rows()).toHaveLength(11);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(screen.getByText('Showing all 11')).toBeTruthy();
  });

  it('exactly 10 answers open with no Load more, straight to Showing all 10', async () => {
    stateful({ dupAuto: { enabled: true, min: 85 }, dupAnswers: answers(10) });
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: /How your answers compare/ }));
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(screen.getByText('Showing all 10')).toBeTruthy();
  });

  it('under 10 answers: "Not enough answers yet: k of 10 answered", nothing to expand', async () => {
    stateful({ dupAuto: { enabled: true, min: 85 }, dupAnswers: answers(9) });
    renderWithClient(<ProfilePage />);
    expect(await screen.findByText('Not enough answers yet: 9 of 10 answered')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /How your answers compare/ })).toBeNull();
  });

  it('a hostile company and title are text, never markup, and the chip counts every answer', async () => {
    const bad = 'A $1 | [x] *y* -z\nnext <b>bold</b>';
    stateful({ dupAnswers: answers(10, (i) => (i === 0 ? { company: bad, title: bad } : {})) });
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: /How your answers compare/ }));
    const li = need(screen.getAllByRole('listitem').find((x) => x.textContent?.includes('<b>bold</b>')), 'list item holding the hostile text');
    expect(li.querySelector('b b')).toBeNull();
    expect(need(li.querySelector('b'), '<b> element in that item').textContent).toBe(`${bad} - ${bad}`);
  });
});

describe('Job detail card: after moving a job', () => {
  const show = async () => { serve(); renderWithClient(<ProfilePage />); return screen.findByRole('radiogroup', { name: 'After moving a job' }); };
  it('defaults to Go to the next job; a stored Stay still wins', async () => {
    await show();
    expect(screen.getByRole('radio', { name: 'Go to the next job' }).getAttribute('aria-checked')).toBe('true');
    cleanup();
    localStorage.setItem('jh.afterMove', '"stay"');
    await show();
    expect((screen.getByRole('radio', { name: 'Stay on the job' }) as HTMLButtonElement).getAttribute('aria-checked')).toBe('true');
  });
  it('choosing Go to the next job stores it', async () => {
    await show();
    fireEvent.click(screen.getByRole('radio', { name: 'Close the job' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Go to the next job' }));
    expect(readAfterMove()).toBe('next');
    expect(screen.getByRole('radio', { name: 'Go to the next job' }).getAttribute('aria-checked')).toBe('true');
  });
  it('a stored close shows Close checked', async () => {
    localStorage.setItem('jh.afterMove', '"close"');
    await show();
    expect(screen.getByRole('radio', { name: 'Close the job' }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('two pages open: each keeps the other\'s change', () => {
  type Obj = Record<string, unknown>;
  const groups = ['preferences', 'autoDismiss', 'dupAuto', 'scoreWeights'];
  const weights = { skills: 1, level: 1, location: 1, pay: 1, bonus_equity: 1, culture: 1 };
  // The server's two writes: PUT replaces each thing sent, PATCH merges inside it. `theirs` is the other page saving after this one opened.
  const open = async () => {
    const st: Obj = structuredClone({ ...base, homeCity: null, dupAuto: { enabled: true, min: 85 }, scoreWeights: weights });
    const theirs = (group: string, change: Obj) => { st[group] = { ...(st[group] as Obj), ...change }; };
    server.use(
      http.get('*/api/profile', () => HttpResponse.json(st)),
      http.put('*/api/profile', async ({ request }) => { Object.assign(st, await request.json()); return HttpResponse.json(st); }),
      http.patch('*/api/profile', async ({ request }) => {
        for (const [k, v] of Object.entries((await request.json()) as Obj)) {
          if (!groups.includes(k)) { st[k] = v; continue; }
          const { dealbreakers: chip, ...fields } = v as { dealbreakers?: { add: string[]; remove: string[] } };
          theirs(k, fields);
          if (chip) theirs(k, { dealbreakers: [...(st[k] as { dealbreakers: string[] }).dealbreakers.filter((c) => !chip.remove.includes(c)), ...chip.add] });
        }
        return HttpResponse.json(st);
      }),
    );
    renderWithClient(<ProfilePage />);
    await sectionsLoaded();
    return { st, theirs };
  };
  const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const flip = (name: string) => fireEvent.click(screen.getByRole('switch', { name }));

  it('preferences and chips, also on the second save', async () => {
    const { st, theirs } = await open();
    theirs('preferences', { minSalary: '$200k', dealbreakers: ['Onsite', 'Travel'] });
    type('Locations', 'Oslo');
    type('New dealbreaker', 'Crypto');
    press('Remove Onsite');
    press('Save preferences');
    await screen.findByText('Saved');
    expect(st.preferences).toEqual({ ...base.preferences, minSalary: '$200k', locations: ['Oslo'], dealbreakers: ['Travel', 'Crypto'] });
    theirs('preferences', { locations: ['Rome'], dealbreakers: ['Travel'] }); // what this page saved is changed again elsewhere
    type('Target titles and level', 'Principal');
    press('Save preferences');
    await waitFor(() => expect(st.preferences).toMatchObject({ titles: 'Principal' }));
    expect(st.preferences).toMatchObject({ minSalary: '$200k', locations: ['Rome'], dealbreakers: ['Travel'] });
  });

  it('home city', async () => {
    const { st, theirs } = await open();
    theirs('preferences', { minSalary: '$200k' });
    type('Home city', 'Austin, TX');
    await waitFor(() => expect(st.homeCity).toBe('Austin, TX'), { timeout: 2000 });
    expect(st.preferences).toMatchObject({ minSalary: '$200k' });
  });

  it.each([
    ['filter switch', 'autoDismiss', { below: 8 }, () => flip('Auto-dismiss low scores'), { enabled: true, below: 8, quiet: false }],
    ['copies switch', 'dupAuto', { min: 95 }, () => flip('Move copies automatically'), { enabled: false, min: 95 }],
  ])('%s', async (_n, group, change, act_, expected) => {
    const { st, theirs } = await open();
    theirs(group, change);
    act_();
    await waitFor(() => expect(st[group]).toEqual(expected));
  });

  it('the filter line leaves the switches alone; the copies number leaves the copies switch alone', async () => {
    const { st, theirs } = await open();
    flip('Auto-dismiss low scores');
    await waitFor(() => expect(st.autoDismiss).toMatchObject({ enabled: true }));
    await screen.findByText('Saved');
    theirs('autoDismiss', { quiet: true });
    theirs('dupAuto', { enabled: false });
    type('Dismiss below', '7');
    type('Move copies when the AI is at least', '70');
    fireEvent.blur(screen.getByLabelText('Move copies when the AI is at least'));
    await waitFor(() => expect(st.dupAuto).toEqual({ enabled: false, min: 70 }), { timeout: 2000 });
    await waitFor(() => expect(st.autoDismiss).toEqual({ enabled: true, below: 7, quiet: true }), { timeout: 2000 });
  });

  it('weights, also on the second save', async () => {
    const { st, theirs } = await open();
    theirs('scoreWeights', { pay: 3 });
    type('Skills', '2');
    press('Save weights');
    await waitFor(() => expect(st.scoreWeights).toEqual({ ...weights, pay: 3, skills: 2 }));
    await screen.findByText('Saved');
    theirs('scoreWeights', { skills: 4 });
    type('Level', '0.5');
    press('Save weights');
    await waitFor(() => expect(st.scoreWeights).toEqual({ ...weights, pay: 3, skills: 4, level: 0.5 }));
  });
});

describe('a refused switch with a number saved behind it', () => {
  it.each([
    ['filter', () => screen.getByRole('switch', { name: 'Skip confirmation for auto-dismissed jobs' }), () => fireEvent.change(screen.getByLabelText('Dismiss below'), { target: { value: '7' } }),
      "Couldn't save your auto-dismiss switch. Your change was undone.", 'auto-dismiss-switch'],
    ['copies', () => screen.getByRole('switch', { name: 'Move copies automatically' }), () => { const n = screen.getByLabelText('Move copies when the AI is at least'); fireEvent.change(n, { target: { value: '70' } }); fireEvent.blur(n); },
      "Couldn't save your copies switch. Your change was undone.", 'dup-auto-switch'],
  ])('%s: still says the switch was undone', async (_n, sw, typeNumber, text, id) => {
    serve({ autoDismiss: { enabled: true, below: 5, quiet: false }, dupAuto: { enabled: true, min: 85 } });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let n = 0;
    server.use(http.patch('*/api/profile', async () => {
      if (++n > 1) return HttpResponse.json(base);
      await gate;
      return HttpResponse.json({ message: 'boom' }, { status: 500 });
    }));
    renderWithClient(<ProfilePage />);
    await sectionsLoaded();
    fireEvent.click(sw());
    await waitFor(() => expect(n).toBe(1));
    typeNumber();
    await settle(500); // past the line's debounce: the number is queued behind the held switch
    release();
    await waitFor(() => expect(n).toBe(2));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(text, { id }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});
