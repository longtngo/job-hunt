import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { server } from '../../test/setup';
import { job, renderWithClient } from '../../test/fixtures';
import { ProfilePage } from './ProfilePage';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const base = { preferences: { minSalary: '$180k', workMode: 'remote-only', locations: ['NYC', 'Remote'], titles: 'Staff', companySize: '50+', preferredTech: ['TS'], dealbreakers: ['Onsite'], note: 'hi' },
  resumeFile: 'cv.pdf', resumeImportedAt: 1, linkedinImportedAt: Date.parse('2026-11-17T12:00:00Z'), linkedinChars: 2140, version: 3, staleCount: 0, unscoredCount: 0, autoDismiss: { enabled: false, below: 5 } };
const serve = (p: object = {}) => server.use(http.get('*/api/profile', () => HttpResponse.json({ ...base, ...p })));
const chips = () => screen.getAllByTestId('chip').map((c) => c.textContent);

const serveJobs = (jobs: object[] = []) => server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs, noProfile: false })));

beforeEach(() => { localStorage.clear(); vi.mocked(toast.error).mockClear(); serveJobs(); });

describe('ProfilePage', () => {
  it('renders the sections from the profile', async () => {
    serve();
    renderWithClient(<ProfilePage />);
    expect(await screen.findByDisplayValue('$180k')).toBeTruthy();
    expect(screen.getByText(/Added Nov 1[78], 2026 \(2140 characters\)/)).toBeTruthy();
    expect(screen.getByText('cv.pdf')).toBeTruthy();
    expect(screen.getByDisplayValue('NYC, Remote')).toBeTruthy();
    expect((screen.getByLabelText('Work mode') as HTMLSelectElement).value).toBe('remote-only');
    expect(chips()).toEqual(['Onsite×']);
    expect(screen.queryByText(/You changed your profile/)).toBeNull();
  });

  it('first run: empty preferences render with defaults', async () => {
    serve({ preferences: {}, resumeFile: null, linkedinImportedAt: null, linkedinChars: 0 });
    renderWithClient(<ProfilePage />);
    expect(await screen.findByLabelText('Minimum base salary')).toBeTruthy();
    expect((screen.getByLabelText('Work mode') as HTMLSelectElement).value).toBe('remote-or-hybrid');
    expect(screen.getByText(/Not added\./)).toBeTruthy();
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

  it('Save PUTs the edited preferences (typed-but-unadded dealbreaker included) and shows Saved', async () => {
    serve();
    let body: unknown;
    server.use(http.put('*/api/profile', async ({ request }) => { body = await request.json(); return HttpResponse.json(base); }));
    renderWithClient(<ProfilePage />);
    fireEvent.change(await screen.findByLabelText('Locations'), { target: { value: ' Berlin, ,Oslo ' } });
    fireEvent.change(screen.getByLabelText('Work mode'), { target: { value: 'any' } });
    fireEvent.change(screen.getByLabelText('New dealbreaker'), { target: { value: 'Crypto' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(body).toEqual({ preferences: { ...base.preferences, locations: ['Berlin', 'Oslo'], workMode: 'any', dealbreakers: ['Onsite', 'Crypto'] } });
  });

  it('the resume picker offers only what the server takes: .pdf and .docx', async () => {
    serve();
    renderWithClient(<ProfilePage />);
    expect((await screen.findByLabelText('Resume file')).getAttribute('accept')).toBe('.pdf,.docx');
  });

  it('LinkedIn is optional: the card says the resume is enough and how to get the PDF; no browser import', async () => {
    serve({ linkedinImportedAt: null, linkedinChars: 0 });
    renderWithClient(<ProfilePage />);
    expect(await screen.findByText(/Optional: your resume is enough/)).toBeTruthy();
    expect(screen.getByText(/More, then Save to PDF/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /from LinkedIn/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it('Upload PDF sends the file to profile/linkedin; an error shows inline with no toast', async () => {
    serve({ linkedinImportedAt: null, linkedinChars: 0 });
    renderWithClient(<ProfilePage />);
    const input = (await screen.findByLabelText('LinkedIn PDF')) as HTMLInputElement;
    expect(input.getAttribute('accept')).toBe('.pdf,.docx');
    // jsdom's FormData is not Node's, so msw cannot parse the multipart body: capture what fetch is given instead.
    const real = globalThis.fetch;
    let got: FormData | undefined;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (u, init) => {
      if (String(u).endsWith('/api/profile/linkedin')) { got = init?.body as FormData; return new Response(JSON.stringify({ message: 'Could not read that file.' }), { status: 400 }); }
      return real(u, init);
    });
    fireEvent.change(input, { target: { files: [new File(['x'], 'Profile.pdf')] } });
    expect(await screen.findByText('Could not read that file.')).toBeTruthy();
    expect((got!.get('file') as File).name).toBe('Profile.pdf');
    expect(toast.error).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('Paste text saves linkedinText; Cancel sends nothing; a blank paste cannot be saved', async () => {
    serve({ linkedinImportedAt: null, linkedinChars: 0 });
    const sent: unknown[] = [];
    server.use(http.put('*/api/profile', async ({ request }) => { sent.push(await request.json()); return HttpResponse.json(base); }));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Paste text' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('LinkedIn profile text')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Paste text' }));
    const box = screen.getByLabelText('LinkedIn profile text');
    fireEvent.change(box, { target: { value: '   ' } });
    expect((screen.getByRole('button', { name: 'Save text' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'Staff engineer at Acme' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save text' }));
    await waitFor(() => expect(sent).toEqual([{ linkedinText: 'Staff engineer at Acme' }]));
    await waitFor(() => expect(screen.queryByLabelText('LinkedIn profile text')).toBeNull());
  });

  it('a paste over 50,000 characters cannot be saved and says why', async () => {
    serve({ linkedinImportedAt: null, linkedinChars: 0 });
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Paste text' }));
    fireEvent.change(screen.getByLabelText('LinkedIn profile text'), { target: { value: 'a'.repeat(50_001) } });
    expect((screen.getByRole('button', { name: 'Save text' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Too long: at most 50,000 characters.')).toBeTruthy();
  });

  it('an upload error clears when a paste then saves, and on Cancel', async () => {
    serve({ linkedinImportedAt: null, linkedinChars: 0 });
    server.use(http.put('*/api/profile', () => HttpResponse.json(base)));
    renderWithClient(<ProfilePage />);
    const input = (await screen.findByLabelText('LinkedIn PDF')) as HTMLInputElement;
    const real = globalThis.fetch;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (u, init) =>
      String(u).endsWith('/api/profile/linkedin') ? new Response(JSON.stringify({ message: 'Could not read that file.' }), { status: 400 }) : real(u, init));
    fireEvent.change(input, { target: { files: [new File(['x'], 'Profile.pdf')] } });
    expect(await screen.findByText('Could not read that file.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Paste text' }));
    fireEvent.change(screen.getByLabelText('LinkedIn profile text'), { target: { value: 'Staff engineer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save text' }));
    await waitFor(() => expect(screen.queryByText('Could not read that file.')).toBeNull());
    fireEvent.change(input, { target: { files: [new File(['x'], 'Profile.pdf')] } });
    expect(await screen.findByText('Could not read that file.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Paste text' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Could not read that file.')).toBeNull();
    spy.mockRestore();
  });

  it('a save error clears when an upload starts; Cancel is disabled while an upload runs (it must not drop it)', async () => {
    serve();
    server.use(http.put('*/api/profile', () => HttpResponse.json({ message: 'Could not save.' }, { status: 500 })));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Paste text' }));
    fireEvent.change(screen.getByLabelText('LinkedIn profile text'), { target: { value: 'Staff engineer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save text' }));
    expect(await screen.findByText('Could not save.')).toBeTruthy();
    let release!: () => void;
    const real = globalThis.fetch;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (u, init) =>
      String(u).endsWith('/api/profile/linkedin') ? new Promise<Response>((r) => (release = () => r(new Response(JSON.stringify(base))))) : real(u, init));
    fireEvent.change(screen.getByLabelText('LinkedIn PDF'), { target: { files: [new File(['x'], 'Profile.pdf')] } });
    await waitFor(() => expect(screen.queryByText('Could not save.')).toBeNull());
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    release();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(false));
    spy.mockRestore();
  });

  it('Remove while the text is shown closes the text panel', async () => {
    serve();
    server.use(http.get('*/api/profile/linkedin-text', () => HttpResponse.json({ text: 'Senior engineer at Acme' })));
    server.use(http.put('*/api/profile', () => { serve({ linkedinImportedAt: null, linkedinChars: 0 }); return HttpResponse.json(base); }));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'View text' }));
    expect(await screen.findByText('Senior engineer at Acme')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByTestId('linkedin-text')).toBeNull());
    confirm.mockRestore();
  });

  it('Remove clears the LinkedIn text after a confirm', async () => {
    serve();
    const sent: unknown[] = [];
    server.use(http.put('*/api/profile', async ({ request }) => { sent.push(await request.json()); return HttpResponse.json(base); }));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(sent).toEqual([{ linkedinText: null }]));
    confirm.mockRestore();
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
    expect((sent!.get('file') as File).name).toBe('new.pdf');
    spy.mockRestore();
  });

  it('resume upload error shows inline', async () => {
    serve();
    server.use(http.post('*/api/profile/resume', () => HttpResponse.json({ message: 'Could not read that file.' }, { status: 400 })));
    renderWithClient(<ProfilePage />);
    fireEvent.change(await screen.findByLabelText('Resume file'), { target: { files: [new File(['x'], 'a.pdf')] } });
    expect(await screen.findByText('Could not read that file.')).toBeTruthy();
  });

  it('View imported text expands a read-only block with the text, and collapses', async () => {
    serve();
    let hits = 0;
    server.use(http.get('*/api/profile/linkedin-text', () => { hits++; return HttpResponse.json({ text: 'Senior engineer at Acme' }); }));
    renderWithClient(<ProfilePage />);
    const btn = await screen.findByRole('button', { name: 'View text' });
    expect(hits).toBe(0); // not fetched until asked
    fireEvent.click(btn);
    const box = (await screen.findByText('Senior engineer at Acme')) as HTMLElement;
    expect(box.closest('[data-testid="linkedin-text"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide text' }));
    expect(screen.queryByText('Senior engineer at Acme')).toBeNull();
  });

  it('an empty profile offers Upload PDF, Paste text and Upload resume, and no LinkedIn text to view', async () => {
    serve({ preferences: {}, resumeFile: null, linkedinImportedAt: null, linkedinChars: 0 });
    renderWithClient(<ProfilePage />);
    expect(await screen.findByRole('button', { name: 'Upload PDF' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Paste text' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Upload resume' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'View text' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Replace/ })).toBeNull();
  });

  it('an added LinkedIn profile offers Replace PDF, and the resume Replace', async () => {
    serve();
    renderWithClient(<ProfilePage />);
    expect(await screen.findByRole('button', { name: 'Replace PDF' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Replace' })).toBeTruthy();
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
    await waitFor(() => expect(screen.getByRole('button', { name: 'Uploading…' }).hasAttribute('disabled')).toBe(true));
    release();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Replace' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('a failed Save shows one notice: inline text, no toast', async () => {
    serve();
    server.use(http.put('*/api/profile', () => HttpResponse.json({ message: 'Could not save.' }, { status: 500 })));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save preferences' }));
    expect(await screen.findByText('Could not save.')).toBeTruthy();
    expect(screen.getAllByText('Could not save.')).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('Done-hide days is read from and persists to localStorage; junk is not stored', async () => {
    localStorage.setItem('jh.doneHideDays', '14');
    serve();
    renderWithClient(<ProfilePage />);
    const days = (await screen.findByLabelText(/Hide finished jobs/)) as HTMLInputElement;
    expect(days.value).toBe('14');
    fireEvent.change(days, { target: { value: '30' } });
    expect(localStorage.getItem('jh.doneHideDays')).toBe('30');
    fireEvent.change(days, { target: { value: '0' } });
    expect(localStorage.getItem('jh.doneHideDays')).toBe('30');
    fireEvent.change(days, { target: { value: '' } });
    expect(localStorage.getItem('jh.doneHideDays')).toBe('30');
  });

  it('a throwing localStorage does not break the page', async () => {
    serve();
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    renderWithClient(<ProfilePage />);
    const days = (await screen.findByLabelText(/Hide finished jobs/)) as HTMLInputElement;
    const errors: unknown[] = [];
    const onError = (e: ErrorEvent) => { errors.push(e.error); e.preventDefault(); };
    window.addEventListener('error', onError); // React reports a throwing handler asynchronously, not out of fireEvent
    fireEvent.change(days, { target: { value: '9' } });
    await new Promise((r) => setTimeout(r, 20));
    window.removeEventListener('error', onError);
    set.mockRestore();
    expect(errors).toEqual([]);
    expect(days.value).toBe('9');
  });
});


describe('Auto-dismiss card', () => {
  // A profile server that keeps what is PUT, so the refetch after a save shows it.
  const stateful = (autoDismiss = { enabled: false, below: 5 }, put?: () => Response | Promise<Response | undefined> | undefined) => {
    const st = { autoDismiss, puts: [] as unknown[] };
    server.use(
      http.get('*/api/profile', () => HttpResponse.json({ ...base, autoDismiss: st.autoDismiss })),
      http.put('*/api/profile', async ({ request }) => {
        const b = (await request.json()) as { autoDismiss: typeof autoDismiss };
        st.puts.push(b);
        const r = await put?.();
        if (r) return r;
        st.autoDismiss = b.autoDismiss;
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

  it('turning on PUTs { autoDismiss: { enabled: true, below: 5 } }', async () => {
    const st = stateful();
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Auto-dismiss low scores' }));
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(st.puts).toEqual([{ autoDismiss: { enabled: true, below: 5 } }]);
    expect(sw().getAttribute('aria-checked')).toBe('true');
    expect(line().disabled).toBe(false);
    expect(screen.getByText('Applies to jobs scored from now on. No Inbox job scores below 5 right now.')).toBeTruthy();
  });

  it('typing 7 PUTs below 7', async () => {
    const st = stateful({ enabled: true, below: 5 });
    renderWithClient(<ProfilePage />);
    fireEvent.change(await screen.findByLabelText('Dismiss below'), { target: { value: '7' } });
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(st.puts).toEqual([{ autoDismiss: { enabled: true, below: 7 } }]);
    expect(line().value).toBe('7');
  });

  it('typing 1 then 10 saves once, 300 ms after the last keystroke', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const st = stateful({ enabled: true, below: 5 });
      renderWithClient(<ProfilePage />);
      fireEvent.change(await screen.findByLabelText('Dismiss below'), { target: { value: '1' } });
      await act(() => vi.advanceTimersByTimeAsync(200));
      fireEvent.change(line(), { target: { value: '10' } });
      expect(line().value).toBe('10');
      await act(() => vi.advanceTimersByTimeAsync(299));
      expect(st.puts).toEqual([]);
      await act(() => vi.advanceTimersByTimeAsync(2));
      await waitFor(() => expect(st.puts).toEqual([{ autoDismiss: { enabled: true, below: 10 } }]));
    } finally {
      vi.useRealTimers();
    }
  });

  it('a line still waiting is saved when the page unmounts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const st = stateful({ enabled: true, below: 5 });
      const { unmount } = renderWithClient(<ProfilePage />);
      fireEvent.change(await screen.findByLabelText('Dismiss below'), { target: { value: '8' } });
      unmount();
      await waitFor(() => expect(st.puts).toEqual([{ autoDismiss: { enabled: true, below: 8 } }]));
    } finally {
      vi.useRealTimers();
    }
  });

  it('turning off while a typed line waits saves both in one PUT', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const st = stateful({ enabled: true, below: 5 });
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
    stateful({ enabled: false, below: 5 }, () => new Promise<undefined>((r) => (release = () => r(undefined))));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Auto-dismiss low scores' }));
    expect(await screen.findByText('Saving…')).toBeTruthy();
    expect((sw() as HTMLButtonElement).disabled).toBe(true);
    expect(sw().getAttribute('aria-checked')).toBe('true'); // shows the change being saved
    release();
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect((sw() as HTMLButtonElement).disabled).toBe(false);
  });

  it.each(['0', '11', '5.5', '-1', ''])('typing %j shows the error and sends nothing', async (v) => {
    const st = stateful({ enabled: true, below: 5 });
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
    expect(st.puts).toEqual([{ autoDismiss: { enabled: true, below: 10 } }]);
  });

  it('save error reverts the switch', async () => {
    const st = stateful({ enabled: false, below: 5 }, () => HttpResponse.json({ message: 'disk full' }, { status: 500 }));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Auto-dismiss low scores' }));
    expect(await screen.findByText('Could not save. Your change was undone.')).toBeTruthy();
    expect(st.puts).toHaveLength(1);
    expect(sw().getAttribute('aria-checked')).toBe('false');
    expect(line().disabled).toBe(true);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('save error reverts the number', async () => {
    stateful({ enabled: true, below: 5 }, () => HttpResponse.json({ message: 'disk full' }, { status: 500 }));
    renderWithClient(<ProfilePage />);
    fireEvent.change(await screen.findByLabelText('Dismiss below'), { target: { value: '7' } });
    expect(await screen.findByText('Could not save. Your change was undone.')).toBeTruthy();
    expect(line().value).toBe('5');
  });

  it('count uses the saved line and lists only Inbox jobs below it', async () => {
    let release!: () => void;
    stateful({ enabled: true, below: 5 }, () => new Promise<undefined>((r) => (release = () => r(undefined))));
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

  it('one job below uses the singular', async () => {
    serve({ autoDismiss: { enabled: true, below: 4 } });
    serveJobs([job(1, { score: 3 })]);
    renderWithClient(<ProfilePage />);
    expect(await screen.findByText('1 job in your Inbox already score below 4.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dismiss 1 now' })).toBeTruthy();
  });

  it('Dismiss N now POSTs { below } and shows the moved count', async () => {
    serve({ autoDismiss: { enabled: true, below: 6 } });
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
    await waitFor(() => expect((screen.getByRole('button', { name: 'Dismissing…' }) as HTMLButtonElement).disabled).toBe(true));
    release();
    expect(await screen.findByText('Moved 3 jobs to Done as Abandoned.')).toBeTruthy();
    expect(posts).toEqual([{ below: 6 }]);
    expect(screen.queryByRole('button', { name: /Dismiss \d+ now/ })).toBeNull();
  });

  it('sweep error shows the message and Try again resends the same line', async () => {
    serve({ autoDismiss: { enabled: true, below: 5 } });
    serveJobs(below);
    const posts: unknown[] = [];
    server.use(http.post('*/api/jobs/auto-dismiss', async ({ request }) => { posts.push(await request.json()); return HttpResponse.json({ message: 'disk full' }, { status: 500 }); }));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 2 now' }));
    expect(await screen.findByText('Could not dismiss them: disk full. Nothing was moved.')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('Could not dismiss them: disk full. Nothing was moved.'); // announced to screen readers
    expect(toast.error).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(posts).toEqual([{ below: 5 }, { below: 5 }]));
  });

  it('an invalid line hides a sweep error and its Try again', async () => {
    serve({ autoDismiss: { enabled: true, below: 5 } });
    serveJobs(below);
    server.use(http.post('*/api/jobs/auto-dismiss', () => HttpResponse.json({ message: 'disk full' }, { status: 500 })));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 2 now' }));
    expect(await screen.findByText(/Could not dismiss them/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Dismiss below'), { target: { value: '0' } });
    expect(screen.getByText('Enter a whole number from 1 to 10.')).toBeTruthy();
    expect(screen.queryByText(/Could not dismiss them/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  // The line moved to 8 elsewhere (another tab) while this page still counted at 5.
  const lineMovesTo8 = (status: number, message: string) => {
    const st = stateful({ enabled: true, below: 5 });
    serveJobs(below);
    let profileGets = 0;
    server.use(http.get('*/api/profile', () => { profileGets++; return HttpResponse.json({ ...base, autoDismiss: st.autoDismiss }); }));
    const posts: unknown[] = [];
    server.use(http.post('*/api/jobs/auto-dismiss', async ({ request }) => { posts.push(await request.json()); st.autoDismiss = { enabled: true, below: 8 }; return HttpResponse.json({ message }, { status }); }));
    return { posts, gets: () => profileGets };
  };

  it('409: the line changed; Try again sweeps nothing and shows the fresh count at the saved line', async () => {
    const f = lineMovesTo8(409, 'the line changed');
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 2 now' }));
    expect(await screen.findByText('Could not dismiss them: the line changed. Nothing was moved.')).toBeTruthy();
    await waitFor(() => expect(f.gets()).toBe(2)); // the profile is refetched after the 409
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('3 jobs in your Inbox already score below 8.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dismiss 3 now' })).toBeTruthy();
    expect(screen.queryByText(/Could not dismiss them/)).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(f.posts).toEqual([{ below: 5 }]); // Try again sent nothing
  });

  it('409 before the profile refetch lands: Try again still sweeps nothing', async () => {
    const f = lineMovesTo8(409, 'the line changed');
    const gate = new Promise<void>(() => undefined); // the refetch after the 409 never answers
    let n = 0;
    server.use(http.get('*/api/profile', async () => { if (++n > 1) await gate; return HttpResponse.json({ ...base, autoDismiss: { enabled: true, below: 5 } }); }));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 2 now' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Dismiss 2 now' })).toBeTruthy(); // error cleared; still the line this page has saved
    expect(screen.queryByText(/Could not dismiss them/)).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(f.posts).toEqual([{ below: 5 }]);
  });

  it('other error after the saved line moved: Try again sweeps nothing and shows the fresh count', async () => {
    const f = lineMovesTo8(500, 'disk full');
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 2 now' }));
    expect(await screen.findByText('Could not dismiss them: disk full. Nothing was moved.')).toBeTruthy();
    await waitFor(() => expect(f.gets()).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Dismiss 3 now' })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    expect(f.posts).toEqual([{ below: 5 }]);
  });

  it('Dismiss N now is disabled while a line save is in flight', async () => {
    let release!: () => void;
    stateful({ enabled: true, below: 5 }, () => new Promise<undefined>((r) => (release = () => r(undefined))));
    serveJobs(below);
    renderWithClient(<ProfilePage />);
    expect(((await screen.findByRole('button', { name: 'Dismiss 2 now' })) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(line(), { target: { value: '8' } });
    expect(await screen.findByText('Saving…')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Dismiss 2 now' }) as HTMLButtonElement).disabled).toBe(true);
    release();
    expect(((await screen.findByRole('button', { name: 'Dismiss 3 now' })) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a new save clears an old sweep error', async () => {
    stateful({ enabled: true, below: 5 });
    serveJobs(below);
    server.use(http.post('*/api/jobs/auto-dismiss', () => HttpResponse.json({ message: 'the line changed' }, { status: 409 })));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 2 now' }));
    expect(await screen.findByText(/Could not dismiss them/)).toBeTruthy();
    fireEvent.change(line(), { target: { value: '4' } });
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(screen.queryByText(/Could not dismiss them/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Dismiss 1 now' })).toBeTruthy();
  });

  it('no jobs below: no callout, "No Inbox job scores below 5 right now."', async () => {
    serve({ autoDismiss: { enabled: true, below: 5 } });
    serveJobs([job(1, { score: 5 }), job(2, { score: 2, status: 'applied' })]);
    renderWithClient(<ProfilePage />);
    expect(await screen.findByText('Applies to jobs scored from now on. No Inbox job scores below 5 right now.')).toBeTruthy();
    expect(screen.queryByText(/in your Inbox already score below/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Dismiss \d+ now/ })).toBeNull();
  });
});
