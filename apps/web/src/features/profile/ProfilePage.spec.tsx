import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { server } from '../../test/setup';
import { renderWithClient } from '../../test/fixtures';
import { ProfilePage } from './ProfilePage';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const base = { preferences: { minSalary: '$180k', workMode: 'remote-only', locations: ['NYC', 'Remote'], titles: 'Staff', companySize: '50+', preferredTech: ['TS'], dealbreakers: ['Onsite'], note: 'hi' },
  resumeFile: 'cv.pdf', resumeImportedAt: 1, linkedinImportedAt: Date.parse('2026-11-17T12:00:00Z'), linkedinChars: 2140, version: 3, staleCount: 0, unscoredCount: 0 };
const serve = (p: object = {}) => server.use(http.get('*/api/profile', () => HttpResponse.json({ ...base, ...p })));
const chips = () => screen.getAllByTestId('chip').map((c) => c.textContent);

beforeEach(() => { localStorage.clear(); vi.mocked(toast.error).mockClear(); });

describe('ProfilePage', () => {
  it('renders the sections from the profile', async () => {
    serve();
    renderWithClient(<ProfilePage />);
    expect(await screen.findByDisplayValue('$180k')).toBeTruthy();
    expect(screen.getByText(/Imported Nov 1[78], 2026 \(2140 characters\)/)).toBeTruthy();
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
    expect(screen.getByText('Not imported yet.')).toBeTruthy();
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

  it('LinkedIn login_needed shows the copy text', async () => {
    serve();
    server.use(http.post('*/api/profile/linkedin/import', () => HttpResponse.json({ state: 'login_needed', message: 'Log in in the Chrome window, then click the LinkedIn import button again.' })));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Re-import from LinkedIn' }));
    expect(await screen.findByText('Log in in the Chrome window, then click the LinkedIn import button again.')).toBeTruthy();
  });

  it('LinkedIn done and 409 busy show inline, with no toast', async () => {
    serve();
    server.use(http.post('*/api/profile/linkedin/import', () => HttpResponse.json({ message: 'LinkedIn is busy reading a page; try again in about 2 min.' }, { status: 409 })));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Re-import from LinkedIn' }));
    expect(await screen.findByText(/LinkedIn is busy/)).toBeTruthy();
    expect(screen.getAllByText(/LinkedIn is busy/)).toHaveLength(1);
    server.use(http.post('*/api/profile/linkedin/import', () => HttpResponse.json({ state: 'done' })));
    fireEvent.click(screen.getByRole('button', { name: 'Re-import from LinkedIn' }));
    expect(await screen.findByText('Imported.')).toBeTruthy();
    expect(screen.queryByText(/LinkedIn is busy/)).toBeNull();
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
    const btn = await screen.findByRole('button', { name: 'View imported text' });
    expect(hits).toBe(0); // not fetched until asked
    fireEvent.click(btn);
    const box = (await screen.findByText('Senior engineer at Acme')) as HTMLElement;
    expect(box.closest('[data-testid="linkedin-text"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide imported text' }));
    expect(screen.queryByText('Senior engineer at Acme')).toBeNull();
  });

  it('an empty profile offers Import and Upload, and no imported text to view', async () => {
    serve({ preferences: {}, resumeFile: null, linkedinImportedAt: null, linkedinChars: 0 });
    renderWithClient(<ProfilePage />);
    expect(await screen.findByRole('button', { name: 'Import from LinkedIn' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Upload resume' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'View imported text' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Re-import|Replace/ })).toBeNull();
  });

  it('an imported profile offers Re-import and Replace', async () => {
    serve();
    renderWithClient(<ProfilePage />);
    expect(await screen.findByRole('button', { name: 'Re-import from LinkedIn' })).toBeTruthy();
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
