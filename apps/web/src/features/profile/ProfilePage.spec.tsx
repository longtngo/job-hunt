import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import { copy, HOME_CITY_NAMES, LISTED_MAX } from '@jh/shared';
import { server } from '../../test/setup';
import { job, noLearning, renderWithClient, skillsData } from '../../test/fixtures';
import { LeaveDialog, leave } from './leave';
import { MessageBar } from '@/features/shell/MessageBar';
import { ProfilePage, ScoringPage } from './ProfilePage';
import { ApplySettings } from './ApplySettings';
import { useProfile } from '@/api/hooks';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';

/** Stands in for `!`: a lookup that found nothing fails the test naming what was missing, rather than dereferencing null. */
const need = <T,>(v: T | null | undefined, what: string): NonNullable<T> => {
  if (v === null || v === undefined) throw new Error(`no ${what}`);
  return v as NonNullable<T>;
};

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const base = { preferences: { minSalary: '$180k', workMode: 'remote-only', locations: ['NYC', 'Remote'], titles: 'Staff', companySize: '50+', preferredTech: ['TS'], dealbreakers: ['Onsite'], note: 'hi' },
  resumeFile: 'cv.pdf', resumeImportedAt: 1, version: 3, staleCount: 0, unscoredCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false },
  apply: {}, applyStop: 'unsure', applyReviewAt: 'page', applyKeepOpenMin: 10, toolCalls: 8 };
const serve = (p: object = {}) => server.use(http.get('*/api/profile', () => HttpResponse.json({ ...base, ...p })));
/** PATCH's answer: the profile, and what was stored for the fields sent. */
const patched = (stored: Record<string, unknown>, sent: Record<string, unknown>) => ({ ...base, ...stored, replaced: Object.fromEntries(Object.entries(sent).map(([k, v]) => [k, v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).map((f) => [f, (stored[k] as Record<string, unknown> | undefined)?.[f]])) : stored[k] ?? null])) });
const chips = () => screen.getAllByTestId('chip').map((c) => c.textContent);

const serveJobs = (jobs: object[] = []) => server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs, noProfile: false })));

// A save runs on a 300 ms debounce and lands on a promise. A raw sleep lets that work land outside act(...), which React
// warns about; this waits the same time with the act queue open, so the save still happens and is asserted.
const settle = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

/** The Save bar's button. */
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));
/** Waits for the message that says `label` was saved, and gives its Undo. */
const offered = async (label: string) => {
  await waitFor(() => expect(toast).toHaveBeenCalledWith(`Saved: ${label}`, expect.objectContaining({ undo: expect.anything() })));
  return (vi.mocked(toast).mock.calls.find((c) => c[0] === `Saved: ${label}`)![1] as unknown as { undo: { run: () => Promise<unknown> } }).undo.run;
};

beforeEach(() => { localStorage.clear(); vi.mocked(toast.error).mockClear(); vi.mocked(toast).mockClear(); serveJobs(); server.use(http.get('*/api/skills', () => HttpResponse.json(skillsData()))); });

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

  it('the Resume card names the uploaded file, not the one applications get', async () => {
    serve({ applyResume: 'AD-Resume.pdf' });
    renderWithClient(<ProfilePage />);
    const card = within(need((await screen.findByRole('heading', { name: 'Resume' })).closest('section'), 'Resume section'));
    expect(card.getByText('cv.pdf')).toBeTruthy();
    expect(card.queryByText('AD-Resume.pdf')).toBeNull();
  });

  it('first run: empty preferences render with defaults', async () => {
    serve({ preferences: {}, resumeFile: null });
    renderWithClient(<ProfilePage />);
    expect(await screen.findByLabelText('Lowest base salary')).toBeTruthy();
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
    const opts = need(vi.mocked(toast).mock.calls.find((c) => c[0] === copy.staleOk.done), 'Dismiss all toast call')[1] as unknown as { undo: { run: () => Promise<unknown> } };
    void opts.undo.run();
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
    const input = await screen.findByLabelText('Add one');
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

  it('Enter in a preference field saves; with nothing typed it sends nothing', async () => {
    serve();
    const sent: unknown[] = [];
    server.use(http.patch('*/api/profile', async ({ request }) => { sent.push(await request.json()); return HttpResponse.json(base); }));
    renderWithClient(<ProfilePage />);
    const places = await screen.findByLabelText('Places');
    fireEvent.keyDown(places, { key: 'Enter' });
    fireEvent.change(places, { target: { value: 'Berlin' } });
    fireEvent.keyDown(places, { key: 'Enter' });
    await waitFor(() => expect(sent).toEqual([{ preferences: { locations: ['Berlin'] } }]));
  });

  it('the choice being saved shows while it is out, and after a refused first of two, Undo goes back to what was saved and says no value', async () => {
    let saved = 'always';
    const sent: unknown[] = [];
    let refuse!: () => void;
    const held = new Promise<void>((r) => (refuse = r));
    server.use(
      http.get('*/api/profile', () => HttpResponse.json({ ...base, applyStop: saved })),
      http.patch('*/api/profile', async ({ request }) => {
        const b = (await request.json()) as { applyStop: string };
        sent.push(b.applyStop);
        if (sent.length === 1) { await held; return HttpResponse.json({ message: 'no' }, { status: 500 }); }
        const before = saved;
        saved = b.applyStop;
        return HttpResponse.json(patched({ applyStop: before }, b));
      }),
    );
    const Stop = () => { const { data: p } = useProfile(); return p ? <ApplySettings p={p} keep="10" busy={false} onKeep={() => undefined} onKeyDown={() => undefined} /> : null; };
    renderWithClient(<Stop />);
    const stop = (await screen.findByLabelText('Stop so you can check')) as HTMLSelectElement;
    fireEvent.change(stop, { target: { value: 'unsure' } });
    await waitFor(() => expect(sent).toEqual(['unsure']));
    expect(stop.value).toBe('unsure');
    fireEvent.change(stop, { target: { value: 'never' } });
    refuse();
    const undo = await offered('Stop so you can check');
    let said: unknown = 'not yet';
    act(() => { void undo().then((v) => { said = v; }); });
    await waitFor(() => expect(sent).toEqual(['unsure', 'never', 'always']));
    // The message shows a string its Undo resolves to: the replaced value must not be it.
    await waitFor(() => expect(said).toBeUndefined());
  });

  it.each([
    ['Stop so you can check', () => fireEvent.change(screen.getByLabelText('Stop so you can check'), { target: { value: 'never' } }), { applyStop: 'unsure', expect: { applyStop: 'never' } }],
    ['Stop on every page', () => fireEvent.click(screen.getByRole('switch', { name: 'Stop on every page' })), { applyReviewAt: 'page', expect: { applyReviewAt: 'end' } }],
  ])('the Undo of %s names what it expects to replace; refused, the page shows what is stored', async (label, change, body) => {
    let stored = { applyStop: 'unsure', applyReviewAt: 'page' };
    const sent: object[] = [];
    server.use(
      http.get('*/api/profile', () => HttpResponse.json({ ...base, ...stored })),
      http.patch('*/api/profile', async ({ request }) => {
        const b = (await request.json()) as { expect?: object };
        sent.push(b);
        if (b.expect) { stored = { applyStop: 'always', applyReviewAt: 'page' }; return HttpResponse.json({ message: 'This setting was changed somewhere else. Nothing was undone.' }, { status: 409 }); }
        const before = stored;
        stored = { ...stored, ...b };
        return HttpResponse.json({ ...base, ...stored, replaced: before });
      }),
    );
    const Stop = () => { const { data: p } = useProfile(); return p ? <ApplySettings p={p} keep="10" busy={false} onKeep={() => undefined} onKeyDown={() => undefined} /> : null; };
    renderWithClient(<Stop />);
    await screen.findByLabelText('Stop so you can check');
    change();
    const undo = await offered(label);
    let refused = '';
    await act(() => undo().then(() => undefined, (e: Error) => { refused = e.message; }));
    expect(sent[1]).toEqual(body);
    expect(refused).toBe('This setting was changed somewhere else. Nothing was undone.');
    await waitFor(() => expect((screen.getByLabelText('Stop so you can check') as HTMLSelectElement).value).toBe('always'));
  });

  it.each([['Home city', HOME_CITY_NAMES[0]]])('a refused %s is described by its control', async (label, value) => {
    serve();
    server.use(http.patch('*/api/profile', () => HttpResponse.json({ message: 'no' }, { status: 500 })));
    renderWithClient(<ProfilePage />);
    const control = await screen.findByLabelText(label);
    fireEvent.change(control, { target: { value } });
    await screen.findByText("Couldn't save. Your choice was undone.");
    const ids = (control.getAttribute('aria-describedby') ?? '').split(' ');
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toContain("Couldn't save. Your choice was undone.");
  });

  it('Upload resume is the filled button only while there is no Save bar', async () => {
    serve({ resumeFile: null });
    renderWithClient(<ProfilePage />);
    const upload = await screen.findByRole('button', { name: 'Upload resume' });
    expect(upload.getAttribute('data-variant')).toBe('default');
    fireEvent.change(screen.getByLabelText('Places'), { target: { value: 'Berlin' } });
    expect(upload.getAttribute('data-variant')).toBe('outline');
  });

  it('Work mode waits for the Save bar: picking one saves nothing, Save sends it with the rest, Discard puts it back', async () => {
    serve();
    const sent: unknown[] = [];
    server.use(http.patch('*/api/profile', async ({ request }) => { sent.push(await request.json()); return HttpResponse.json(base); }));
    renderWithClient(<ProfilePage />);
    const mode = (await screen.findByLabelText('Work mode')) as HTMLSelectElement;
    fireEvent.change(mode, { target: { value: 'any' } });
    await settle(20);
    expect(sent).toEqual([]);
    expect(mode.value).toBe('any');
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(mode.value).toBe('remote-only');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.change(mode, { target: { value: 'any' } });
    save();
    await waitFor(() => expect(sent).toEqual([{ preferences: { workMode: 'any' } }]));
  });

  it('a re-score of more than 20 jobs asks first: No spends nothing and gives the button back, Yes sends it', async () => {
    serve({ staleCount: 800 });
    let hits = 0;
    server.use(http.post('*/api/jobs/rescore-stale', () => { hits++; return HttpResponse.json({ queued: 800 }); }));
    renderWithClient(<><h2 tabIndex={-1} data-focus-home>Resume and preferences</h2><ProfilePage /></>);
    fireEvent.click(await screen.findByRole('button', { name: 'Re-score 800 jobs' }));
    expect(screen.getByText('Score 800 jobs again? This uses your AI plan.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'No' }));
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    await settle(20);
    expect(hits).toBe(0);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Re-score 800 jobs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Re-score 800 jobs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(hits).toBe(1));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Resume and preferences' }));
  });

  it('20 jobs re-score at the press; 21 ask', async () => {
    serve({ staleCount: 20 });
    let hits = 0;
    server.use(http.post('*/api/jobs/rescore-stale', () => { hits++; return HttpResponse.json({ queued: 20 }); }));
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Re-score 20 jobs' }));
    await waitFor(() => expect(hits).toBe(1));
    expect(screen.queryByText(/This uses your AI plan/)).toBeNull();
    cleanup();
    serve({ unscoredCount: 21 });
    renderWithClient(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Score 21 jobs' }));
    expect(screen.getByText('Score 21 jobs? This uses your AI plan.')).toBeTruthy();
    expect(hits).toBe(1);
  });

  it('Dismiss all leaves focus on the page heading', async () => {
    serve({ staleCount: 3 });
    server.use(http.post('*/api/jobs/stale-ok/all', () => HttpResponse.json({ ids: [1, 2, 3] })));
    renderWithClient(<><h2 tabIndex={-1} data-focus-home>Resume and preferences</h2><ProfilePage /></>);
    fireEvent.click(await screen.findByRole('button', { name: copy.staleOk.all }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Resume and preferences' }));
  });

  it('chips go as what was added and removed; one removed and added back is no change', async () => {
    serve({ preferences: { ...base.preferences, dealbreakers: ['Onsite', 'Travel'] } });
    let body: unknown;
    server.use(http.patch('*/api/profile', async ({ request }) => { body = await request.json(); return HttpResponse.json(base); }));
    renderWithClient(<ProfilePage />);
    const add = (v: string) => { fireEvent.change(screen.getByLabelText('Add one'), { target: { value: v } }); fireEvent.click(screen.getByRole('button', { name: 'Add' })); };
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Travel' }));
    add(' travel ');
    expect(chips()).toEqual(['Onsite×', 'Travel×']);
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Onsite' }));
    add('Crypto');
    add('crypto');
    expect(chips()).toEqual(['Travel×', 'Crypto×']);
    save();
    await waitFor(() => expect(body).toEqual({ preferences: { dealbreakers: { add: ['Crypto'], remove: ['Onsite'] } } }));
  });

  it('typed fields wait for Save, which sends them (the typed dealbreaker included) with the saved work mode', async () => {
    serve();
    let body: unknown;
    server.use(http.patch('*/api/profile', async ({ request }) => { body = await request.json(); return HttpResponse.json(base); }));
    renderWithClient(<ProfilePage />);
    fireEvent.change(await screen.findByLabelText('Places'), { target: { value: ' Berlin, ,Oslo ' } });
    fireEvent.change(screen.getByLabelText('Add one'), { target: { value: 'Crypto' } });
    await settle(30);
    expect(body).toBeUndefined();
    save();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved'));
    expect(body).toEqual({ preferences: { locations: ['Berlin', 'Oslo'], dealbreakers: { add: ['Crypto'], remove: [] } } });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull());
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
    fireEvent.change(await screen.findByLabelText('Places'), { target: { value: 'Berlin' } });
    save();
    expect(await screen.findByText('Could not save.')).toBeTruthy();
    expect(screen.getAllByText('Could not save.')).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('Scoring: the filter line', () => {
  // A profile server that keeps what is PUT, so the refetch after a save shows it.
  const stateful = (autoDismiss = { enabled: false, below: 5, quiet: false }, put?: () => Response | Promise<Response | undefined> | undefined) => {
    const st = { autoDismiss, puts: [] as unknown[] };
    server.use(
      http.get('*/api/profile', () => HttpResponse.json({ ...base, autoDismiss: st.autoDismiss })),
      http.patch('*/api/profile', async ({ request }) => {
        const b = (await request.json()) as { autoDismiss?: Partial<typeof autoDismiss> };
        st.puts.push(b);
        const r = await put?.();
        if (r) return r;
        const before = st.autoDismiss;
        st.autoDismiss = { ...st.autoDismiss, ...b.autoDismiss };
        return HttpResponse.json(patched({ autoDismiss: before }, b));
      }),
    );
    return st;
  };
  const sw = () => screen.getByRole('switch', { name: 'Filter out low scores' });
  const quiet = () => screen.getByRole('switch', { name: 'Do not ask me to confirm' });
  const line = () => screen.getByLabelText('Lowest score to keep, out of 10') as HTMLInputElement;
  const open = async () => { const r = renderWithClient(<ScoringPage />); await screen.findByRole('switch', { name: 'Filter out low scores' }); return r; };
  const below = [job(1, { score: 3 }), job(2, { score: 4.9, status: 'initialized' }), job(3, { score: 4.96 }), job(4, { score: 2, status: 'applied' }), job(5, { score: 1, archived: true }), job(6, { score: null, unscored: true })];
  const failing = () => HttpResponse.json({ message: 'disk full' }, { status: 500 });

  it('off by default: number disabled, "Off. No job is filtered out for its score."', async () => {
    serve();
    await open();
    expect(sw().getAttribute('aria-checked')).toBe('false');
    expect(line().disabled).toBe(true);
    expect(line().value).toBe('5');
    expect(screen.getByText('Off. No job is filtered out for its score.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Filter \d+ now/ })).toBeNull();
  });

  it('a switch acts at once with Undo, which sends the old value back', async () => {
    const st = stateful();
    await open();
    fireEvent.click(sw());
    const undo = await offered('Filter out low scores');
    expect(st.puts).toEqual([{ autoDismiss: { enabled: true } }]);
    expect(sw().getAttribute('aria-checked')).toBe('true');
    expect(line().disabled).toBe(false);
    act(() => { void undo(); });
    await waitFor(() => expect(st.puts[1]).toEqual({ autoDismiss: { enabled: false }, expect: { autoDismiss: { enabled: true } } }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Changed back: Filter out low scores'));
    expect(sw().getAttribute('aria-checked')).toBe('false');
  });

  it('Do not ask me to confirm: off while the filter is off; on, it sends the saved line', async () => {
    const st = stateful();
    await open();
    expect(quiet().getAttribute('aria-disabled')).toBe('true');
    expect(quiet().hasAttribute('disabled')).toBe(false);
    fireEvent.click(quiet());
    expect(st.puts).toEqual([]);
    fireEvent.click(sw());
    await waitFor(() => expect(quiet().getAttribute('aria-disabled')).not.toBe('true'));
    fireEvent.click(quiet());
    await waitFor(() => expect(st.puts[1]).toEqual({ autoDismiss: { quiet: true } }));
  });

  it('a typed line waits for Save: nothing is sent while typing, then one PUT, and the bar goes', async () => {
    const st = stateful({ enabled: true, below: 5, quiet: false });
    await open();
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    fireEvent.change(line(), { target: { value: '7' } });
    fireEvent.blur(line());
    await settle(400);
    expect(st.puts).toEqual([]);
    save();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull());
    expect(st.puts).toEqual([{ autoDismiss: { below: 7 } }]);
    expect(line().value).toBe('7');
  });

  it('a switch pressed with a line typed sends the saved line, and neither it nor its Undo touches the typed text', async () => {
    const st = stateful({ enabled: true, below: 5, quiet: false });
    await open();
    fireEvent.change(line(), { target: { value: '8' } });
    fireEvent.click(quiet());
    const undo = await offered('Do not ask me to confirm');
    expect(st.puts).toEqual([{ autoDismiss: { quiet: true } }]);
    expect(line().value).toBe('8');
    act(() => { void undo(); });
    await waitFor(() => expect(st.puts[1]).toEqual({ autoDismiss: { quiet: false }, expect: { autoDismiss: { quiet: true } } }));
    expect(line().value).toBe('8');
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeTruthy();
  });

  it('while Save is out the fields are read-only, the switches take nothing and focus stays on Save', async () => {
    let release!: () => void;
    const st = stateful({ enabled: true, below: 5, quiet: false }, () => new Promise<undefined>((r) => (release = () => r(undefined))));
    await open();
    fireEvent.change(line(), { target: { value: '8' } });
    const button = screen.getByRole('button', { name: 'Save' });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(button.textContent).toBe('Saving...'));
    expect(document.activeElement).toBe(button);
    expect(line().readOnly).toBe(true);
    expect(sw().getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(sw());
    fireEvent.click(button);
    release();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull());
    expect(st.puts).toHaveLength(1);
  });

  it('a refused Save keeps the typed line and says why in the bar, once', async () => {
    stateful({ enabled: true, below: 5, quiet: false }, failing);
    await open();
    fireEvent.change(line(), { target: { value: '8' } });
    save();
    expect((await screen.findByRole('alert')).textContent).toBe('disk full');
    expect(line().value).toBe('8');
    expect(line().readOnly).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a Save refused after the page has gone says so in a toast', async () => {
    let release!: () => void;
    const st = stateful({ enabled: true, below: 5, quiet: false }, async () => { await new Promise<void>((r) => (release = r)); return failing(); });
    const { unmount } = await open();
    fireEvent.change(line(), { target: { value: '8' } });
    save();
    await waitFor(() => expect(st.puts).toHaveLength(1));
    unmount();
    release();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't save your scoring settings. Nothing was changed.", { id: 'scoring-save' }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('a refused switch goes back by itself and says so on its own row', async () => {
    stateful({ enabled: false, below: 5, quiet: false }, failing);
    await open();
    fireEvent.click(sw());
    expect(await screen.findByText("Couldn't save. Your choice was undone.")).toBeTruthy();
    expect(sw().getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('switch', { name: 'Filter out low scores', description: /Couldn't save\. Your choice was undone\.$/ })).toBe(sw());
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each(['0', '11', '5.5', '-1', ''])('typing %j shows the error, and Save sends nothing and points at the field', async (v) => {
    const st = stateful({ enabled: true, below: 5, quiet: false });
    await open();
    fireEvent.change(line(), { target: { value: v } });
    expect(screen.getByText('Enter a whole number from 1 to 10.')).toBeTruthy();
    expect(line().getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('spinbutton', { name: 'Lowest score to keep, out of 10', description: 'Enter a whole number from 1 to 10.' })).toBe(line());
    save();
    await settle(20);
    expect(st.puts).toEqual([]);
    expect(document.activeElement).toBe(line());
  });

  it('count uses the saved line and lists only Inbox jobs below it', async () => {
    serve({ autoDismiss: { enabled: true, below: 5, quiet: false } });
    serveJobs(below);
    await open();
    // 3 (Inbox) and 4.9 (Inbox, initialized) count; 4.96 shows as 5.0, applied/archived/unscored do not.
    expect(await screen.findByText('2 jobs in your Inbox already score below 5.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Filter 2 now' })).toBeTruthy();
    expect(screen.getByText('Applies to jobs scored from now on, and to re-scores.')).toBeTruthy();
    fireEvent.change(line(), { target: { value: '8' } }); // typed, not saved: no sweep at a line not saved
    expect(screen.queryByRole('button', { name: /Filter \d+ now/ })).toBeNull();
    expect(screen.getByText('Save first to filter jobs already in your Inbox.')).toBeTruthy();
  });

  // Task 21 fix round 2: the server never dismisses a job with an open run, a stopped one included, so the count leaves them out.
  it('count leaves out a job with an open run, a stopped one included', async () => {
    serve({ autoDismiss: { enabled: true, below: 5, quiet: false } });
    serveJobs([job(1, { score: 3 }), job(2, { score: 3, applying: { runId: 2, state: 'running' } }), job(3, { score: 3, applying: { runId: 3, state: 'stopped' } })]);
    await open();
    expect(await screen.findByText('1 job in your Inbox already score below 5.')).toBeTruthy();
  });

  const sweepWorld = (quiet: boolean, moved = 3) => {
    serve({ autoDismiss: { enabled: true, below: 6, quiet } });
    const entry = (jobId: number) => ({ jobId, eventId: 100 + jobId, score: 3, below: 6, refresh: false, at: '2026-12-01T00:00:00Z' });
    let left = below, rejected = [entry(9)]; // filtered before the press: the Undo leaves it
    const sent: string[] = [];
    let release!: () => void;
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: left, rejected, noProfile: false })),
      http.post('*/api/jobs/auto-dismiss', async ({ request }) => {
        sent.push(`sweep ${((await request.json()) as { below: number }).below}`);
        await new Promise<void>((r) => (release = r));
        left = below.slice(3); // what is left scores 5 or more, or is not in the Inbox
        if (!quiet) rejected = [entry(9), ...[1, 2, 3].slice(0, moved).map(entry)];
        return HttpResponse.json({ moved });
      }),
      http.post('*/api/jobs/:id/move-back', async ({ params, request }) => { const b = (await request.json()) as { eventId: number; housekeeping?: boolean }; sent.push(`back ${params.id} ${b.eventId}${b.housekeeping ? '' : ' as an opinion'}`); return HttpResponse.json({}); }),
    );
    return { sent, release: () => release() };
  };
  const said = (text: string) => vi.mocked(toast).mock.calls.find((c) => c[0] === text)?.[1] as unknown as { undo?: { run: () => Promise<unknown> } } | undefined;
  const sweepNow = async () => {
    await open();
    const button = await screen.findByRole('button', { name: 'Filter 3 now' });
    button.focus();
    fireEvent.click(button);
    return button;
  };

  it('Filter N now: says the jobs are in Filtered, keeps focus on the page, and its Undo brings back exactly those', async () => {
    const w = sweepWorld(false);
    await sweepNow();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Filtering…' }).getAttribute('aria-disabled')).toBe('true'));
    w.release();
    await waitFor(() => expect(said('Moved 3 jobs to Filtered')?.undo).toBeTruthy());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Filter out jobs for me' })));
    expect(screen.queryByRole('button', { name: /Filter \d+ now/ })).toBeNull();
    act(() => { void said('Moved 3 jobs to Filtered')!.undo!.run(); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Moved 3 jobs back to your Inbox'));
    expect(w.sent[0]).toBe('sweep 6');
    expect(w.sent.slice(1).sort()).toEqual(['back 1 101', 'back 2 102', 'back 3 103']);
  });

  it('with "Do not ask me to confirm" the jobs are in Finished, counted as the server moved them, with no Undo', async () => {
    const w = sweepWorld(true, 2);
    await sweepNow();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Filtering…' })).toBeTruthy());
    w.release();
    await waitFor(() => expect(said('Moved 2 jobs to Finished as Passed')).toBeTruthy());
    expect(said('Moved 2 jobs to Finished as Passed')!.undo).toBeUndefined();
  });

  it('Undo of the filter when one job was answered meanwhile says how many went back', async () => {
    const w = sweepWorld(false);
    server.use(http.post('*/api/jobs/2/move-back', () => HttpResponse.json({ message: 'no' }, { status: 409 })));
    await sweepNow();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Filtering…' })).toBeTruthy());
    w.release();
    await waitFor(() => expect(said('Moved 3 jobs to Filtered')?.undo).toBeTruthy());
    act(() => { void said('Moved 3 jobs to Filtered')!.undo!.run(); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Moved 2 jobs back to your Inbox'));
    expect(toast.error).toHaveBeenCalledWith("Couldn't bring back 1 job.");
  });

  it('Undo puts back what was stored, not what this page showed', async () => {
    let stored = { enabled: true, below: 5, quiet: false }; // turned on elsewhere; the page still shows it off
    const sent: unknown[] = [];
    server.use(
      http.get('*/api/profile', () => HttpResponse.json({ ...base, autoDismiss: { ...stored, enabled: sent.length ? stored.enabled : false } })),
      http.patch('*/api/profile', async ({ request }) => {
        const b = (await request.json()) as { autoDismiss: Partial<typeof stored> };
        sent.push(b);
        const before = stored;
        stored = { ...stored, ...b.autoDismiss };
        return HttpResponse.json(patched({ autoDismiss: before }, b));
      }),
    );
    await open();
    expect(sw().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw());
    const undo = await offered('Filter out low scores');
    act(() => { void undo(); });
    await waitFor(() => expect(sent).toEqual([{ autoDismiss: { enabled: true } }, { autoDismiss: { enabled: true }, expect: { autoDismiss: { enabled: true } } }]));
  });

  it('Enter in the filter line saves', async () => {
    const st = stateful({ enabled: true, below: 5, quiet: false });
    await open();
    fireEvent.change(line(), { target: { value: '7' } });
    fireEvent.keyDown(line(), { key: 'Enter' });
    await waitFor(() => expect(st.puts).toEqual([{ autoDismiss: { below: 7 } }]));
  });

  it('sweep error shows the message and Try again resends the same line', async () => {
    serve({ autoDismiss: { enabled: true, below: 5, quiet: false } });
    serveJobs(below);
    const posts: unknown[] = [];
    server.use(http.post('*/api/jobs/auto-dismiss', async ({ request }) => { posts.push(await request.json()); return failing(); }));
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'Filter 2 now' }));
    expect(await screen.findByText("Couldn't filter them out: disk full. Nothing was moved.")).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe("Couldn't filter them out: disk full. Nothing was moved."); // announced to screen readers
    expect(toast.error).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(posts).toEqual([{ below: 5 }, { below: 5 }]));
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

  it.each([[409, 'the line changed'], [500, 'disk full']])('a %s after the saved line moved: Try again sweeps nothing and shows the fresh count', async (status, message) => {
    const f = lineMovesTo8(status, message);
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'Filter 2 now' }));
    expect(await screen.findByText(`Couldn't filter them out: ${message}. Nothing was moved.`)).toBeTruthy();
    await waitFor(() => expect(f.gets()).toBe(2)); // the profile is refetched after the failure
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Filter 3 now' })).toBeTruthy();
    expect(screen.queryByText(/Couldn't filter them out/)).toBeNull();
    await settle(20);
    expect(f.posts).toEqual([{ below: 5 }]); // Try again sent nothing
  });

  it('409 before the profile refetch lands: Try again still sweeps nothing', async () => {
    const f = lineMovesTo8(409, 'the line changed');
    const gate = new Promise<void>(() => undefined); // the refetch after the 409 never answers
    let n = 0;
    server.use(http.get('*/api/profile', async () => { if (++n > 1) await gate; return HttpResponse.json({ ...base, autoDismiss: { enabled: true, below: 5, quiet: false } }); }));
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'Filter 2 now' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Filter 2 now' })).toBeTruthy();
    await settle(20);
    expect(f.posts).toEqual([{ below: 5 }]);
  });

  it('a typed line clears an old sweep error', async () => {
    stateful({ enabled: true, below: 5, quiet: false });
    serveJobs(below);
    server.use(http.post('*/api/jobs/auto-dismiss', () => HttpResponse.json({ message: 'the line changed' }, { status: 409 })));
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'Filter 2 now' }));
    expect(await screen.findByText(/Couldn't filter them out/)).toBeTruthy();
    fireEvent.change(line(), { target: { value: '4' } });
    expect(screen.queryByText(/Couldn't filter them out/)).toBeNull();
    save();
    expect(await screen.findByRole('button', { name: 'Filter 1 now' })).toBeTruthy();
  });

  it('no jobs below: no callout, "No Inbox job scores below 5 right now."', async () => {
    serve({ autoDismiss: { enabled: true, below: 5, quiet: false } });
    serveJobs([job(1, { score: 5 }), job(2, { score: 2, status: 'applied' })]);
    await open();
    expect(await screen.findByText('Applies to jobs scored from now on. No Inbox job scores below 5 right now.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Filter \d+ now/ })).toBeNull();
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
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved: Home city', expect.anything()), { timeout: 2000 });
  });

  it('shows the profile home city, and Not set sends { homeCity: null }', async () => {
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
    await screen.findByLabelText('Home city');
    fireEvent.change(city(), { target: { value: 'Boston, MA' } });
    expect(city().disabled).toBe(false);
    await waitFor(() => expect(sent).toBe(1), { timeout: 2000 }); // past the debounce: the PUT is now in flight, held by the gate
    expect(city().disabled).toBe(false);
    expect(city().value).toBe('Boston, MA');
    release();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved: Home city', expect.anything()), { timeout: 2000 });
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
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved: Home city', expect.anything()), { timeout: 2000 });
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
    expect(toast).not.toHaveBeenCalled();
    expect(city().value).toBe('Chicago, IL'); // the first settled: no flash back to Boston or Austin
    gates[1]();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved: Home city', expect.anything()), { timeout: 2000 });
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
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved: Home city', expect.anything()), { timeout: 2000 });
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
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved: Home city', expect.anything()), { timeout: 2000 });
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
    expect(toast).not.toHaveBeenCalled();
    expect(city().value).toBe('Boston, MA');
    gates[1]();
    await waitFor(() => expect(sent).toHaveLength(3), { timeout: 2000 });
    await new Promise((r) => setTimeout(r, 100));
    expect(toast).not.toHaveBeenCalled();
    expect(city().value).toBe('Boston, MA');
    gates[2]();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved: Home city', expect.anything()), { timeout: 2000 });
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
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('a save that fails after leaving Profile', () => {
  it('Dismiss N now toasts once, under its own id, and not while the page shows', async () => {
    serve({ autoDismiss: { enabled: true, below: 5, quiet: false } });
    serveJobs([job(1, { score: 3 })]);
    let release!: () => void;
    server.use(http.post('*/api/jobs/auto-dismiss', async () => { await new Promise<void>((r) => (release = r)); return HttpResponse.json({ message: 'Internal server error' }, { status: 500 }); }));
    const first = renderWithClient(<ScoringPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Filter 1 now' }));
    await waitFor(() => expect(release).toBeTruthy());
    first.unmount();
    release();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't filter the jobs below your line. Nothing was moved.", { id: 'auto-dismiss-sweep' }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  // Each request is held until the page is gone, then fails: its inline error has nowhere to show, so a toast tells.
  const held = (method: 'patch' | 'post', path: string) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const hits: number[] = [];
    server.use(http[method](path, async () => { hits.push(1); await gate; return HttpResponse.json({ message: 'Internal server error' }, { status: 500 }); }));
    return { hits, release };
  };
  const arms: [string, 'patch' | 'post', string, () => Promise<void>, string, string][] = [
    ['Save preferences', 'patch', '*/api/profile', async () => { fireEvent.change(await screen.findByLabelText('Places'), { target: { value: 'Berlin' } }); save(); },
      "Couldn't save your preferences. Nothing was changed.", 'prefs-save'],
    ['the resume upload', 'post', '*/api/profile/resume', async () => { fireEvent.change(await screen.findByLabelText('Resume file'), { target: { files: [new File(['x'], 'a.pdf')] } }); },
      "Couldn't upload your resume. Nothing was changed.", 'resume-upload'],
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
    fireEvent.change(await screen.findByLabelText('Places'), { target: { value: 'Berlin' } });
    save();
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

  it('the stale-scores banner', async () => {
    let stale = 0;
    server.use(http.get('*/api/profile', () => HttpResponse.json({ ...base, staleCount: stale })), http.patch('*/api/profile', () => HttpResponse.json(base)));
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Work mode');
    const before = regions();
    stale = 2;
    fireEvent.change(screen.getByLabelText('Places'), { target: { value: 'Oslo' } });
    save(); // the save refetches the profile
    await screen.findByRole('button', { name: 'Re-score 2 jobs' });
    was(before, /2 jobs/);
  });
});

describe('Score weights', () => {
  // All six as weights: the match off. With it on, Skills is its share ("the skills share" below).
  beforeEach(() => server.use(http.get('*/api/skills', () => HttpResponse.json(skillsData({ mode: 'off' })))));
  const stateful = (scoreWeights?: Record<string, number>, put?: () => Response) => {
    const st = { scoreWeights, puts: [] as unknown[] };
    server.use(
      http.get('*/api/profile', () => HttpResponse.json({ ...base, ...(st.scoreWeights && { scoreWeights: st.scoreWeights }) })),
      http.patch('*/api/profile', async ({ request }) => {
        const b = (await request.json()) as { scoreWeights: Record<string, number> };
        st.puts.push(b);
        const r = put?.();
        if (r) return r;
        st.scoreWeights = { skills: 1, level: 1, location: 1, pay: 1, bonus_equity: 1, culture: 1, ...st.scoreWeights, ...b.scoreWeights };
        return HttpResponse.json({ ...base, scoreWeights: st.scoreWeights });
      }),
    );
    return st;
  };
  const input = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
  const share = (name: string) => input(name).parentElement!.querySelector('output')!.textContent;
  const open = async () => { renderWithClient(<ScoringPage />); await screen.findByLabelText('Skills'); };

  it('nothing stored: six sliders at 1 with their shares, and no Save bar', async () => {
    stateful();
    await open();
    for (const name of ['Skills', 'Level', 'Location', 'Pay', 'Bonus & equity', 'Culture']) {
      expect([input(name).value, share(name)]).toEqual(['1', '17%']);
    }
    const skills = input('Skills');
    expect([skills.min, skills.max, skills.step, skills.type]).toEqual(['0', '5', '0.5', 'range']);
    expect(screen.getByText('Saved scores change as soon as you save.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
  });

  it('a moved slider moves the shares and waits for Save, which sends that weight and nothing else', async () => {
    const st = stateful();
    await open();
    fireEvent.change(input('Skills'), { target: { value: '3' } });
    expect([share('Skills'), share('Pay')]).toEqual(['38%', '13%']);
    await settle(30);
    expect(st.puts).toEqual([]);
    save();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull());
    expect(st.puts).toEqual([{ scoreWeights: { skills: 3 } }]);
    expect(input('Skills').value).toBe('3');
  });

  it('all six at 0 is valid and claims no share', async () => {
    stateful({ skills: 0, level: 0, location: 0, pay: 0, bonus_equity: 0, culture: 0 });
    await open();
    expect([input('Skills').value, share('Skills')]).toEqual(['0', '']);
  });

  it('Discard puts the saved weights back', async () => {
    stateful();
    await open();
    fireEvent.change(input('Skills'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(input('Skills').value).toBe('1');
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
  });

  it('a refused save shows the server\'s message and keeps the moved weight', async () => {
    const st = stateful(undefined, () => HttpResponse.json({ message: 'no weights today' }, { status: 400 }));
    await open();
    fireEvent.change(input('Skills'), { target: { value: '2' } });
    save();
    expect((await screen.findByRole('alert')).textContent).toBe('no weights today');
    expect(input('Skills').value).toBe('2');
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
  const sw = () => screen.getByRole('switch', { name: 'Filter out copies of jobs I have' });
  const min = () => screen.getByLabelText('How sure the AI must be, in %') as HTMLInputElement;
  const toggle = () => screen.getByRole('button', { name: /How your answers compare/ });
  beforeEach(() => { puts.length = 0; });

  it('on at 85 with the note when the profile has no setting (an older API); an old API has no answers either', async () => {
    serve();
    renderWithClient(<ScoringPage />);
    expect((await screen.findByRole('switch', { name: 'Filter out copies of jobs I have' })).getAttribute('aria-checked')).toBe('true');
    expect(min().value).toBe('85');
    expect(screen.getByText('Less sure, or a review that fails, waits in To decide.')).toBeTruthy();
    expect(screen.getByText('Not enough answers yet: 0 of 10 answered')).toBeTruthy();
  });

  it('the switch acts at once; the number waits for Save; off disables the number and says so', async () => {
    stateful({ dupAuto: { enabled: true, min: 85 } });
    renderWithClient(<ScoringPage />);
    await screen.findByRole('switch', { name: 'Filter out copies of jobs I have' });
    expect(screen.getByRole('spinbutton', { name: 'How sure the AI must be, in %' })).toBe(min());
    fireEvent.change(min(), { target: { value: '70' } });
    fireEvent.blur(min());
    await settle(30);
    expect(puts).toEqual([]);
    save();
    await waitFor(() => expect(puts).toEqual([{ dupAuto: { min: 70 } }]));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull());
    expect(min().value).toBe('70');
    fireEvent.click(sw());
    await waitFor(() => expect(puts[1]).toEqual({ dupAuto: { enabled: false } }));
    await waitFor(() => expect(min().disabled).toBe(true));
    expect(screen.getByText('Off. Every copy waits in To decide, as before.')).toBeTruthy();
  });

  it.each(['49', '101', '85.5', ''])('%j is refused with a message and Save sends nothing', async (v) => {
    stateful({ dupAuto: { enabled: true, min: 85 } });
    renderWithClient(<ScoringPage />);
    await screen.findByRole('switch', { name: 'Filter out copies of jobs I have' });
    fireEvent.change(min(), { target: { value: v } });
    expect(screen.getByText('Enter a whole number from 50 to 100.')).toBeTruthy();
    expect(min().getAttribute('aria-invalid')).toBe('true');
    save();
    await settle(20);
    expect(puts).toEqual([]);
  });

  it('a failed switch undoes the change and says so', async () => {
    server.use(http.get('*/api/profile', () => HttpResponse.json({ ...base, dupAuto: { enabled: true, min: 85 } })), http.patch('*/api/profile', () => HttpResponse.json({ message: 'no' }, { status: 500 })));
    renderWithClient(<ScoringPage />);
    await screen.findByRole('switch', { name: 'Filter out copies of jobs I have' });
    fireEvent.click(sw());
    expect(await screen.findByText("Couldn't save. Your choice was undone.")).toBeTruthy();
    expect(sw().getAttribute('aria-checked')).toBe('true');
  });

  it('How your answers compare: collapsed with the total chip; opens to the 10 newest; Load more adds 10; then Showing all', async () => {
    stateful({ dupAuto: { enabled: true, min: 85 }, dupAnswers: answers(23) });
    renderWithClient(<ScoringPage />);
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
    renderWithClient(<ScoringPage />);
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
    renderWithClient(<ScoringPage />);
    fireEvent.click(await screen.findByRole('button', { name: /How your answers compare/ }));
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(screen.getByText('Showing all 10')).toBeTruthy();
  });

  it('under 10 answers: "Not enough answers yet: k of 10 answered", nothing to expand', async () => {
    stateful({ dupAuto: { enabled: true, min: 85 }, dupAnswers: answers(9) });
    renderWithClient(<ScoringPage />);
    expect(await screen.findByText('Not enough answers yet: 9 of 10 answered')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /How your answers compare/ })).toBeNull();
  });

  it('a hostile company and title are text, never markup, and the chip counts every answer', async () => {
    const bad = 'A $1 | [x] *y* -z\nnext <b>bold</b>';
    stateful({ dupAnswers: answers(10, (i) => (i === 0 ? { company: bad, title: bad } : {})) });
    renderWithClient(<ScoringPage />);
    fireEvent.click(await screen.findByRole('button', { name: /How your answers compare/ }));
    const li = need(screen.getAllByRole('listitem').find((x) => x.textContent?.includes('<b>bold</b>')), 'list item holding the hostile text');
    expect(li.querySelector('b b')).toBeNull();
    expect(need(li.querySelector('b'), '<b> element in that item').textContent).toBe(`${bad} - ${bad}`);
  });
});


// A page showing old values must not put them back over changes made elsewhere: every save and choice sends only what was changed.
describe('Lowest base salary', () => {
  const box = () => screen.getByLabelText('Lowest base salary') as HTMLInputElement;
  const open = async () => {
    const sent: unknown[] = [];
    serve();
    server.use(http.patch('*/api/profile', async ({ request }) => { const body = (await request.json()) as Record<string, unknown>; sent.push(body); return HttpResponse.json(patched(base, body)); }));
    renderWithClient(<ProfilePage />);
    await screen.findByLabelText('Lowest base salary');
    return sent;
  };

  it('a text that is no amount is refused at Save: kept, with the reason beside the field, which takes focus', async () => {
    const sent = await open();
    fireEvent.change(box(), { target: { value: 'abc' } });
    save();
    expect(box().getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(box().getAttribute('aria-describedby')!)?.textContent).toContain('Enter a yearly amount');
    await waitFor(() => expect(document.activeElement).toBe(box()));
    expect(box().value).toBe('abc');
    expect(sent).toEqual([]);
    fireEvent.change(box(), { target: { value: '$230k' } });
    expect(box().getAttribute('aria-invalid')).toBeNull();
  });

  it.each(['230000', '230,000', '$230k', '230k', ''])('%j is saved', async (value) => {
    const sent = await open();
    fireEvent.change(box(), { target: { value } });
    save();
    await waitFor(() => expect(sent).toEqual([{ preferences: { minSalary: value } }]));
    expect(box().getAttribute('aria-invalid')).toBeNull();
  });
});

describe('a page whose values are old', () => {
  const stored = { ...base, preferences: base.preferences, autoDismiss: { enabled: true, below: 5, quiet: false }, dupAuto: { enabled: true, min: 85 }, scoreWeights: { skills: 1, level: 1, location: 1, pay: 1, bonus_equity: 1, culture: 1 }, homeCity: null };
  const open = async (page: React.ReactElement, ready: string) => {
    const sent: unknown[] = [];
    server.use(
      http.get('*/api/profile', () => HttpResponse.json(stored)),
      http.patch('*/api/profile', async ({ request }) => { sent.push(await request.json()); return HttpResponse.json(stored); }),
    );
    renderWithClient(page);
    await screen.findByLabelText(ready);
    return sent;
  };
  const sw = (name: string) => screen.getByRole('switch', { name });
  const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  it.each([
    ['a text field', () => { set('Lowest base salary', '90000'); save(); }, { preferences: { minSalary: '90000' } }],
    ['work mode', () => { set('Work mode', 'any'); save(); }, { preferences: { workMode: 'any' } }],
    ['home city', () => set('Home city', HOME_CITY_NAMES[0]), { homeCity: HOME_CITY_NAMES[0] }],
    ['a removed dealbreaker', () => { fireEvent.click(screen.getByRole('button', { name: 'Remove Onsite' })); save(); }, { preferences: { dealbreakers: { add: [], remove: ['Onsite'] } } }],
    ['the note', () => { set('Anything else', 'new'); save(); }, { preferences: { note: 'new' } }],
  ])('%s sends only itself', async (_name, act_, body) => {
    const sent = await open(<ProfilePage />, 'Work mode');
    act_();
    await waitFor(() => expect(sent).toEqual([body]), { timeout: 2000 });
  });

  it.each([
    ['the filter line', () => { set('Lowest score to keep, out of 10', '7'); save(); }, { autoDismiss: { below: 7 } }],
    ['the filter switch', () => fireEvent.click(sw('Filter out low scores')), { autoDismiss: { enabled: false } }],
    ['do not ask', () => fireEvent.click(sw('Do not ask me to confirm')), { autoDismiss: { quiet: true } }],
    ['the copies switch', () => fireEvent.click(sw('Filter out copies of jobs I have')), { dupAuto: { enabled: false } }],
    ['how sure', () => { set('How sure the AI must be, in %', '90'); save(); }, { dupAuto: { min: 90 } }],
    ['one weight', () => { set('Pay', '3'); save(); }, { scoreWeights: { pay: 3 } }],
  ])('%s sends only itself', async (_name, act_, body) => {
    const sent = await open(<ScoringPage />, 'Skills');
    act_();
    await waitFor(() => expect(sent).toEqual([body]));
  });

  it('a value saved elsewhere while another field is typed stays: Save does not send it', async () => {
    let min = '$180k';
    const sent: unknown[] = [];
    server.use(
      http.get('*/api/profile', () => HttpResponse.json({ ...stored, preferences: { ...base.preferences, minSalary: min } })),
      http.patch('*/api/profile', async ({ request }) => { sent.push(await request.json()); return HttpResponse.json({ ...stored, preferences: { ...base.preferences, minSalary: min } }); }),
    );
    renderWithClient(<ProfilePage />);
    fireEvent.change(await screen.findByLabelText('Places'), { target: { value: 'Oslo' } });
    min = '$200k';
    set('Home city', HOME_CITY_NAMES[0]); // its answer brings what is stored now
    await waitFor(() => expect((screen.getByLabelText('Lowest base salary') as HTMLInputElement).value).toBe('$200k'));
    save();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ preferences: { locations: ['Oslo'] } });
  });
});

describe('the re-score question and a second press', () => {
  const stale = (n: number, post?: (seen: number) => Response | undefined) => {
    const st = { n, sent: [] as number[] };
    server.use(
      http.get('*/api/profile', () => HttpResponse.json({ ...base, staleCount: st.n })),
      http.post('*/api/jobs/rescore-stale', async ({ request }) => { const { seen } = (await request.json()) as { seen: number }; st.sent.push(seen); return post?.(seen) ?? HttpResponse.json({ queued: st.n }); }),
    );
    return st;
  };
  const page = () => renderWithClient(<><h2 tabIndex={-1} data-focus-home>Resume and preferences</h2><ProfilePage /></>);
  const press = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }), { detail: 1 });
  const heading = () => screen.getByRole('heading', { name: 'Resume and preferences' });

  it('No stands first, before Yes; Yes and Dismiss all take a finger only once the buttons have stood 800 ms', async () => {
    const st = stale(42);
    let dismissed = 0;
    server.use(http.post('*/api/jobs/stale-ok/all', () => { dismissed++; return HttpResponse.json({ ids: [] }); }));
    page();
    await press('Re-score 42 jobs');
    const buttons = screen.getAllByRole('button').map((b) => b.textContent);
    expect(buttons.indexOf('No')).toBeLessThan(buttons.indexOf('Yes'));
    await press('Yes');
    await settle(20);
    expect(st.sent).toEqual([]);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 801);
    await press('Yes');
    now.mockRestore();
    await press('Dismiss all'); // where Yes just was
    await waitFor(() => expect(st.sent).toEqual([42]));
    await settle(20);
    expect(dismissed).toBe(0);
  });

  it('a re-score of 20 or fewer sends the count seen and leaves focus on the page heading', async () => {
    const st = stale(5);
    page();
    await press('Re-score 5 jobs');
    await waitFor(() => expect(st.sent).toEqual([5]));
    expect(document.activeElement).toBe(heading());
  });

  it('a count that grew elsewhere is refused: the page reads again and asks with the new number', async () => {
    const st = stale(5, (seen) => { if (seen < 42) { st.n = 42; return HttpResponse.json({ message: '42 jobs need a new score now.' }, { status: 409 }); } return undefined; });
    page();
    await press('Re-score 5 jobs');
    expect(await screen.findByText('Score 42 jobs again? This uses your AI plan.')).toBeTruthy();
    expect(toast.error).toHaveBeenCalledWith('42 jobs need a new score now.');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'No' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(st.sent).toEqual([5, 42]));
  });

  it('one job is "1 job"; at none the question closes for good and focus is not lost', async () => {
    const st = stale(42);
    let qc!: QueryClient;
    const Grab = () => { qc = useQueryClient(); return null; };
    renderWithClient(<><h2 tabIndex={-1} data-focus-home>Resume and preferences</h2><ProfilePage /><Grab /></>);
    const count = async (n: number) => { st.n = n; await act(() => qc.invalidateQueries({ queryKey: ['profile'] })); };
    await press('Re-score 42 jobs');
    await count(1);
    expect(await screen.findByText('Score 1 job again? This uses your AI plan.')).toBeTruthy();
    await count(0);
    await waitFor(() => expect(screen.queryByText(/uses your AI plan/)).toBeNull());
    expect(document.activeElement).toBe(heading());
    await count(42);
    expect(await screen.findByRole('button', { name: 'Re-score 42 jobs' })).toBeTruthy();
    expect(screen.queryByText(/uses your AI plan/)).toBeNull();
  });
});

/** GET and PUT /skills, and a PATCH that takes the share: what is stored is what is read. */
const skillsWorld = (settings: Parameters<typeof skillsData>[0] = {}, profile: object = {}) => {
  const st = { settings: skillsData(settings).settings, puts: [] as object[], patches: [] as { skillShare?: number }[], answer: (): Promise<Response | void> | Response | void => undefined };
  server.use(
    http.get('*/api/profile', () => HttpResponse.json({ ...base, ...profile })),
    http.get('*/api/skills', () => HttpResponse.json(skillsData(st.settings))),
    http.put('*/api/skills', async ({ request }) => {
      const body = (await request.json()) as object;
      st.puts.push(body);
      const refused = await st.answer();
      if (refused) return refused;
      st.settings = { ...st.settings, ...body };
      return HttpResponse.json(skillsData(st.settings));
    }),
    http.patch('*/api/profile', async ({ request }) => {
      const body = (await request.json()) as { skillShare?: number };
      st.patches.push(body);
      st.settings.share = body.skillShare ?? st.settings.share;
      return HttpResponse.json(patched({}, body));
    }),
  );
  return st;
};

const slider = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const percents = () => ['skills', 'level', 'location', 'pay', 'bonus_equity', 'culture'].map((k) => document.querySelector(`output[for="weight-${k}"]`)?.textContent);
const move = (name: string, value: number) => fireEvent.change(slider(name), { target: { value: String(value) } });
const HINT = 'The others share what skills leave.';

describe('Scoring: the skills share', () => {
  const open = async () => { renderWithClient(<><h2 tabIndex={-1} data-focus-home>Scoring</h2><ScoringPage /><LeaveDialog /></>); await screen.findByRole('heading', { name: 'What counts most' }); };

  it('the Skills slider is its share, 0 to 100 in steps of 5, and the others show what is left', async () => {
    skillsWorld();
    await open();
    const s = slider('Skills');
    expect([s.min, s.max, s.step, s.value, s.getAttribute('aria-valuetext')]).toEqual(['0', '100', '5', '80', '80%']);
    expect(slider('Level').getAttribute('aria-valuetext')).toBe('1 of 5');
    expect(percents()).toEqual(['80%', '4%', '4%', '4%', '4%', '4%']);
    expect(screen.getByText(HINT)).toBeTruthy();
    expect(screen.queryByText('Saved scores change as soon as you save.')).toBeNull();
    move('Skills', 40);
    expect(s.getAttribute('aria-valuetext')).toBe('40%');
    expect(percents()).toEqual(['40%', '12%', '12%', '12%', '12%', '12%']);
  });

  it('shares what is left by the others\' weights; with all of them at 0, skills are all of the score', async () => {
    skillsWorld({ share: 40 });
    await open();
    move('Level', 4); // the others: 4, 1, 1, 1, 1
    expect(percents()).toEqual(['40%', '30%', '8%', '8%', '8%', '8%']);
    for (const name of ['Level', 'Location', 'Pay', 'Bonus & equity', 'Culture']) move(name, 0);
    expect(percents()).toEqual(['100%', '0%', '0%', '0%', '0%', '0%']);
    expect(slider('Skills').value).toBe('40');
  });

  it('waits for Save, which sends the share with the rest in one PATCH, and then shows what was stored', async () => {
    const st = skillsWorld();
    await open();
    move('Skills', 60);
    move('Level', 2);
    await settle(30);
    expect(st.patches).toEqual([]);
    save();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved'));
    expect(st.patches).toEqual([{ scoreWeights: { level: 2 }, skillShare: 60 }]);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull());
    expect(slider('Skills').value).toBe('60');
  });

  it('a save that did not touch the share sends none', async () => {
    const st = skillsWorld();
    await open();
    move('Level', 2);
    save();
    await waitFor(() => expect(st.patches).toEqual([{ scoreWeights: { level: 2 } }]));
  });

  it('a moved share is asked about on leaving, and Discard puts it back', async () => {
    const st = skillsWorld();
    await open();
    move('Skills', 60);
    const gone = vi.fn();
    act(() => leave(gone));
    expect(screen.getByRole('dialog').textContent).toContain('Scoring changes are not saved.');
    expect(gone).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Stay here' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(slider('Skills').value).toBe('80');
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    expect(st.patches).toEqual([]);
  });

  it('with the match off, Scoring is as it was: Skills is a weight like the others', async () => {
    const st = skillsWorld({ mode: 'off' });
    await open();
    expect([slider('Skills').max, slider('Skills').step, slider('Skills').value, slider('Skills').getAttribute('aria-valuetext')]).toEqual(['5', '0.5', '1', '1 of 5']);
    expect(percents()).toEqual(['17%', '17%', '17%', '17%', '17%', '17%']);
    expect(screen.getByText('Saved scores change as soon as you save.')).toBeTruthy();
    expect(screen.queryByText(HINT)).toBeNull();
    move('Skills', 3);
    save();
    await waitFor(() => expect(st.patches).toEqual([{ scoreWeights: { skills: 3 } }]));
  });

  it('draws no slider before it knows which of the two Skills is', async () => {
    serve();
    let release!: () => void;
    server.use(http.get('*/api/skills', async () => { await new Promise<void>((r) => (release = r)); return HttpResponse.json(skillsData()); }));
    renderWithClient(<ScoringPage />);
    await settle(50);
    expect(screen.queryByRole('heading', { name: 'What counts most' })).toBeNull();
    await act(async () => release());
    expect((await screen.findByLabelText('Skills') as HTMLInputElement).max).toBe('100');
  });

  const broken = () => server.use(http.get('*/api/skills', () => HttpResponse.json({ message: 'no' }, { status: 500 })));

  it('a saved share shows at once, though the skills cannot be read again', async () => {
    skillsWorld();
    await open();
    move('Skills', 60);
    broken();
    save();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved'));
    expect(slider('Skills').value).toBe('60');
    expect(percents()).toEqual(['60%', '8%', '8%', '8%', '8%', '8%']);
  });

  it('a share that could not be loaded is said so, with no Skills weight in its place, and Try again brings it', async () => {
    const st = skillsWorld();
    broken();
    await open();
    expect(screen.queryByLabelText('Skills')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain("Couldn't load your skills.");
    expect(percents().slice(1)).toEqual(['', '', '', '', '']);
    move('Level', 2);
    let release!: () => void;
    server.use(http.get('*/api/skills', async () => { await new Promise<void>((r) => (release = r)); return HttpResponse.json(skillsData(st.settings)); }));
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus();
    fireEvent.click(retry);
    await settle(30);
    expect(slider('Level').value).toBe('2'); // the form stays while it asks
    await act(async () => release());
    await waitFor(() => expect(slider('Skills').max).toBe('100'));
    expect([slider('Skills').value, slider('Level').value]).toEqual(['80', '2']);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    save();
    await waitFor(() => expect(st.patches).toEqual([{ scoreWeights: { level: 2 } }]));
  });

  it('after a save, Filter N now counts the server\'s new scores, never a job the match still owes', async () => {
    const st = skillsWorld({}, { autoDismiss: { enabled: true, below: 7, quiet: false } });
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, jobs: st.settings.share === 80
      ? [job(1, { score: 6 }), job(2, { score: 8 }), job(3, { score: 5, owed: true }), job(4, { score: null, matching: true })]
      : [job(1, { score: 6 }), job(2, { score: 6.5 }), job(3, { score: 5, owed: true }), job(4, { score: null, matching: true })] })));
    await open();
    expect(await screen.findByRole('button', { name: 'Filter 1 now' })).toBeTruthy();
    move('Skills', 60);
    save();
    expect(await screen.findByRole('button', { name: 'Filter 2 now' })).toBeTruthy();
  });
});

describe('Resume: read my skills again', () => {
  const WORDS = 'Read my skills again when I replace it';
  const box = () => screen.getByRole('checkbox', { name: WORDS }) as HTMLInputElement;
  const open = async () => { renderWithClient(<><ProfilePage /><LeaveDialog /></>); await screen.findByRole('checkbox', { name: WORDS }); };
  const said = () => vi.mocked(toast).mock.calls.filter((c) => String(c[0]).startsWith('Saved: skills'));
  const undoOfLast = () => (said().at(-1)![1] as unknown as { undo: { said: string; run: () => Promise<unknown> } }).undo;

  it('sits under the hint and shows the server\'s value; no box before that is known', async () => {
    serve();
    let release!: () => void;
    server.use(http.get('*/api/skills', async () => { await new Promise<void>((r) => (release = r)); return HttpResponse.json(skillsData({ autoResume: false, autoLinkedin: true })); }));
    renderWithClient(<ProfilePage />);
    await screen.findByText('PDF or Word (.docx). Every job is compared with it.');
    await settle(30);
    expect(screen.queryByRole('checkbox')).toBeNull();
    await act(async () => release());
    expect((await screen.findByRole('checkbox', { name: WORDS }) as HTMLInputElement).checked).toBe(false);
    const hint = screen.getByText('PDF or Word (.docx). Every job is compared with it.');
    expect(hint.nextElementSibling!.firstElementChild!.contains(box())).toBe(true);
  });

  it('saves at once, says so with its Undo, and the Undo puts it back', async () => {
    const st = skillsWorld();
    await open();
    expect(box().checked).toBe(true);
    fireEvent.click(box());
    expect(box().checked).toBe(false);
    await waitFor(() => expect(said().map((c) => c[0])).toEqual(['Saved: skills are not read again by themselves']));
    expect(st.puts).toEqual([{ autoResume: false }]);
    expect(undoOfLast().said).toBe('Changed back');
    (document.activeElement as HTMLElement).blur();
    await act(() => undoOfLast().run());
    expect(st.puts).toEqual([{ autoResume: false }, { autoResume: true }]);
    await waitFor(() => expect(box().checked).toBe(true));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Resume' }));
    fireEvent.click(box());
    await waitFor(() => expect(said()).toHaveLength(2));
    fireEvent.click(box());
    await waitFor(() => expect(said().at(-1)![0]).toBe('Saved: skills are read again by themselves'));
  });

  it('shows the value the server has, when it did not take the press', async () => {
    const st = skillsWorld();
    server.use(http.put('*/api/skills', () => HttpResponse.json(skillsData(st.settings))));
    await open();
    fireEvent.click(box());
    await waitFor(() => expect(said()).toHaveLength(1));
    await waitFor(() => expect(box().checked).toBe(true));
  });

  it('a second press before the first is saved goes the way the box then shows', async () => {
    const st = skillsWorld();
    const held: (() => void)[] = [];
    st.answer = () => new Promise<void>((r) => held.push(r));
    await open();
    fireEvent.click(box());
    fireEvent.click(box());
    expect(box().checked).toBe(true);
    await waitFor(() => expect(held).toHaveLength(1));
    expect(st.puts).toEqual([{ autoResume: false }]); // one at a time
    await act(async () => held[0]());
    await waitFor(() => expect(held).toHaveLength(2));
    expect(box().checked).toBe(true); // the first answer (off) does not flash
    await act(async () => held[1]());
    await waitFor(() => expect(said()).toHaveLength(2));
    expect(st.puts).toEqual([{ autoResume: false }, { autoResume: true }]);
    expect(box().checked).toBe(true);
    expect(st.settings.autoResume).toBe(true);
  });

  it('a refused press goes back and says so; the next press clears that', async () => {
    const st = skillsWorld();
    st.answer = () => HttpResponse.json({ message: 'no' }, { status: 500 });
    await open();
    fireEvent.click(box());
    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't save. Your choice was undone.");
    expect(box().checked).toBe(true);
    expect(box().getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
    expect(said()).toHaveLength(0);
    expect(toast.error).not.toHaveBeenCalled(); // said under the box
    st.answer = () => undefined;
    fireEvent.click(box());
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(box().getAttribute('aria-describedby')).toBeNull();
  });

  it('a refused press takes away the "Saved" message of the press before it', async () => {
    const st = skillsWorld();
    await open();
    render(<MessageBar />);
    const bar = () => document.querySelector('[data-message-bar]')?.textContent ?? '';
    fireEvent.click(box());
    await waitFor(() => expect(bar()).toContain('Saved: skills are not read again by themselves'));
    st.answer = () => HttpResponse.json({ message: 'no' }, { status: 500 });
    fireEvent.click(box());
    await screen.findByText("Couldn't save. Your choice was undone.");
    expect(bar()).not.toContain('Saved: skills');
  });

  it('a refused press that a newer one replaced says nothing', async () => {
    const st = skillsWorld();
    const held: ((r?: Response) => void)[] = [];
    st.answer = () => new Promise<Response | void>((r) => held.push(r));
    await open();
    fireEvent.click(box());
    fireEvent.click(box());
    await waitFor(() => expect(held).toHaveLength(1));
    await act(async () => held[0](HttpResponse.json({ message: 'no' }, { status: 500 })));
    await waitFor(() => expect(held).toHaveLength(2));
    await settle(30);
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => held[1]());
    await waitFor(() => expect(said()).toHaveLength(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a press refused after the page is gone is told in a message', async () => {
    const st = skillsWorld();
    let release!: (r: Response) => void;
    st.answer = () => new Promise<Response>((r) => (release = r));
    await open();
    fireEvent.click(box());
    await waitFor(() => expect(st.puts).toHaveLength(1));
    cleanup();
    release(HttpResponse.json({ message: 'no' }, { status: 500 }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(`Couldn't save ${WORDS}. Your choice was undone.`, { id: 'auto-autoResume' }));
  });
});

describe('a double press on a filter chip\'s ×', () => {
  it('takes one chip; after the wait the next goes, and a key press is never held', async () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    serve({ preferences: { ...base.preferences, dealbreakers: ['A', 'B', 'C', 'D'] } });
    renderWithClient(<ProfilePage />);
    await screen.findByRole('button', { name: 'Remove A' });
    const press = (c: string, detail: number) => fireEvent.click(screen.getByRole('button', { name: `Remove ${c}` }), { detail });
    press('A', 1);
    press('B', 1);
    expect(chips()).toEqual(['B×', 'C×', 'D×']);
    now += 801;
    press('B', 1);
    expect(chips()).toEqual(['C×', 'D×']);
    press('C', 0);
    expect(chips()).toEqual(['D×']);
    vi.restoreAllMocks();
  });
});
