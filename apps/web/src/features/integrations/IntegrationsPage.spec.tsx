import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import type { GreenhouseIntegration, LinkedinIntegration } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient, skillsData, testQueryClient } from '../../test/fixtures';
import { IntegrationsPage } from './IntegrationsPage';
import { LeaveDialog, leave } from '@/features/profile/leave';
import { toast } from '@/lib/messages';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const NOW = Date.now();
const li = (o: Partial<LinkedinIntegration> = {}): LinkedinIntegration => ({
  added: true, login: { state: 'ok', at: NOW - 3_600_000, readOkAt: NOW - 600_000 }, profile: null, task: null, view: 'none', ...o,
});
const read = (): LinkedinIntegration['profile'] => ({ chars: 10937, source: 'linkedin', addedAt: Date.parse('2026-11-22T12:00:00') });
const serve = (o: Partial<LinkedinIntegration> = {}) => server.use(http.get('*/api/integrations', () => HttpResponse.json({ linkedin: li(o) })));
const btn = (name: string) => screen.getByRole('button', { name });
const has = (name: string) => screen.queryByRole('button', { name }) != null;
const login = (state: 'none' | 'ok' | 'expired', at: number | null = NOW) => ({ login: { state, at, readOkAt: state === 'ok' ? NOW - 600_000 : null } });

/** Records every request to the path; answers with the given status and body. */
const spy = (method: 'post' | 'delete' | 'put', path: string, status = 202, body: object = {}) => {
  const hits: unknown[] = [];
  server.use(http[method](path, async ({ request }) => { hits.push(request.headers.get('x-job-hunt') === '1' ? (await request.text()) || 'sent' : 'NO HEADER'); return HttpResponse.json(body, { status }); }));
  return hits;
};

// Log in opens the wizard at step 2, which starts the view: refused here so no poll runs.
const view409 = () => spy('post', '*/api/integrations/linkedin/view', 409, { message: 'The LinkedIn browser is already open in another window.' });

/** The other ways of adding the profile sit in a menu: Replace once there is one. */
const other = async (item: 'Upload a PDF' | 'Paste text') => {
  fireEvent.keyDown(await screen.findByRole('button', { name: /^(Replace|Add it another way)$/ }), { key: 'Enter' });
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
};

describe('IntegrationsPage', () => {
  beforeEach(() => server.use(http.get('*/api/skills', () => HttpResponse.json(skillsData()))));
  const AUTO = 'Read my skills again when this changes';
  const auto = () => screen.queryByRole('checkbox', { name: AUTO }) as HTMLInputElement | null;

  it('a linked profile text has its "read again" box, under what it says, saved at once', async () => {
    serve({ profile: read() });
    let settings = skillsData({ autoLinkedin: false, autoResume: true }).settings;
    const puts: object[] = [];
    server.use(
      http.get('*/api/skills', () => HttpResponse.json(skillsData(settings))),
      http.put('*/api/skills', async ({ request }) => { const body = (await request.json()) as object; puts.push(body); settings = { ...settings, ...body }; return HttpResponse.json(skillsData(settings)); }),
    );
    renderWithClient(<IntegrationsPage />);
    const box = await screen.findByRole('checkbox', { name: AUTO }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByText(/Used for scoring and My skills\.$/).nextElementSibling!.contains(box)).toBe(true);
    fireEvent.click(box);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved: skills are read again by themselves', expect.objectContaining({ id: 'auto-autoLinkedin', undo: expect.anything() })));
    expect(puts).toEqual([{ autoLinkedin: true }]);
    await waitFor(() => expect(auto()!.checked).toBe(true));
  });

  it('with no profile text there is no such box', async () => {
    serve();
    let asked = false;
    server.use(http.get('*/api/skills', () => { asked = true; return HttpResponse.json(skillsData()); }));
    renderWithClient(<IntegrationsPage />);
    await screen.findByText('Not added. Your resume is enough; this adds detail for fit scoring.');
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(asked).toBe(false);
    expect(auto()).toBeNull();
  });

  it('empty: text and a primary Add account that opens the wizard at step 1', async () => {
    serve({ added: false });
    renderWithClient(<IntegrationsPage />);
    expect(await screen.findByText('No accounts yet. Log in to LinkedIn, so the app can read job links there as you.')).toBeTruthy();
    expect(btn('Add account').className).toMatch(/bg-primary/);
    expect(screen.queryByText('LinkedIn')).toBeNull();
    fireEvent.click(btn('Add account'));
    expect(within(screen.getByRole('dialog')).getByText('Step 1 of 2. Which one?')).toBeTruthy();
  });

  it('with LinkedIn added, Add account is an outline button', async () => {
    serve();
    renderWithClient(<IntegrationsPage />);
    await screen.findByText('LinkedIn');
    expect(btn('Add account').className).not.toMatch(/bg-primary/);
    expect(screen.queryByText(/^No accounts yet/)).toBeNull();
    fireEvent.click(btn('Add account'));
    expect(within(screen.getByRole('dialog')).getByText('Already added.')).toBeTruthy();
  });

  it('logged in: chip, checked time, last read ago; Log in again / Check now / Log out', async () => {
    serve({ ...login('ok') });
    const started = view409();
    renderWithClient(<IntegrationsPage />);
    expect((await screen.findByText('Logged in.')).parentElement!.textContent).toMatch(/^Logged in\. Checked .*\. The last page was read 10 minutes ago\.$/);
    expect(has('Log in again') && has('Check now') && has('Log out')).toBe(true);
    expect(has('Log in')).toBe(false);
    fireEvent.click(btn('Log in again'));
    expect(within(screen.getByRole('dialog')).getByText('Log in to LinkedIn')).toBeTruthy();
    await waitFor(() => expect(started).toHaveLength(1));
  });

  it('expired: red callout with the time, Log in is the filled button', async () => {
    serve({ ...login('expired') });
    renderWithClient(<IntegrationsPage />);
    expect(await screen.findByText('Login ran out.')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/LinkedIn signed the app's browser out \(it asked to sign in at .+\)\. LinkedIn job links fail until you log in again\./);
    expect(btn('Log in').className).toMatch(/bg-primary/);
    expect(has('Log in again')).toBe(false);
    expect(has('Check now') && has('Log out')).toBe(true);
    expect(has('Read my profile')).toBe(false); // not logged in
  });

  it('no login: chip, Log in only, and the PDF hint', async () => {
    serve({ ...login('none', null) });
    const started = view409();
    renderWithClient(<IntegrationsPage />);
    expect(await screen.findByText('Not logged in.')).toBeTruthy();
    expect(screen.getByText(/Most LinkedIn links cannot be read without a login/)).toBeTruthy();
    expect(has('Log in again') || has('Check now') || has('Log out') || has('Read my profile')).toBe(false);
    await other('Upload a PDF'); // how to get the PDF
    expect(screen.getByText('More').closest('li')!.textContent).toBe('Press More, then Save to PDF.');
    expect(btn('Choose file')).toBeTruthy();
    fireEvent.click(btn('Log in'));
    expect(within(screen.getByRole('dialog')).getByText('Log in to LinkedIn')).toBeTruthy();
    await waitFor(() => expect(started).toHaveLength(1));
  });

  it('a failed check shows its message; a running check disables Check now', async () => {
    serve({ task: { kind: 'check', running: false, error: "The check couldn't reach LinkedIn (network error). It will be checked on the next LinkedIn read, or click Check now." } });
    const { unmount } = renderWithClient(<IntegrationsPage />);
    expect(await screen.findByText(/The check couldn't reach LinkedIn \(network error\)/)).toBeTruthy();
    unmount();
    serve({ task: { kind: 'check', running: true } });
    renderWithClient(<IntegrationsPage />);
    expect((await screen.findByRole('button', { name: 'Checking…' })).getAttribute('aria-disabled')).toBe('true');
  });

  it('a profile error belongs to the profile part, not the login part', async () => {
    serve({ task: { kind: 'profile', running: false, error: "Couldn't read your profile: LinkedIn asked to sign in. Log in again, or upload a PDF instead." } });
    renderWithClient(<IntegrationsPage />);
    const msg = await screen.findByText(/Couldn't read your profile/);
    expect(msg.closest('div')?.textContent).toContain('Your LinkedIn profile');
    expect(screen.queryByText(/The check couldn't/)).toBeNull();
  });

  it('profile none: not added, Read my profile (logged in), Add it another way, Remove; no View text', async () => {
    serve();
    renderWithClient(<IntegrationsPage />);
    expect(await screen.findByText('Not added. Your resume is enough; this adds detail for fit scoring.')).toBeTruthy();
    expect(has('Read my profile') && has('Add it another way') && has('Remove')).toBe(true);
    expect(has('View text') || has('Read again')).toBe(false);
  });

  it('Remove without profile text: the dialog drops the profile-text clause; Remove sends DELETE', async () => {
    serve({ ...login('none', null) });
    const del = spy('delete', '*/api/integrations/linkedin', 200);
    renderWithClient(<IntegrationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain("Logs the app's browser out of LinkedIn. LinkedIn job links are then read without a login.");
    expect(dialog.textContent).not.toMatch(/profile text|characters|Fit scores/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(del).toEqual(['sent']));
  });

  it.each([['linkedin', 'Read from LinkedIn'], ['pdf', 'Added from a PDF'], ['paste', 'Pasted']] as const)('profile added from %s says "%s" with the date and count', async (source, words) => {
    serve({ profile: { chars: 10937, source, addedAt: Date.parse('2026-11-22T12:00:00') } });
    renderWithClient(<IntegrationsPage />);
    expect(await screen.findByText(new RegExp(`^${words} Nov 22, 2026 \\(10,937 characters\\)\\. Used for scoring and My skills\\.$`))).toBeTruthy();
    expect(has('Read again') && has('View text') && has('Replace') && has('Remove')).toBe(true);
  });

  it('Read my profile and Read again appear only when logged in', async () => {
    serve({ ...login('expired'), profile: read() });
    renderWithClient(<IntegrationsPage />);
    await screen.findByText('Login ran out.');
    expect(has('Read again') || has('Read my profile')).toBe(false);
    expect(has('View text') && has('Remove')).toBe(true);
  });

  it('reading: message, disabled Reading… button', async () => {
    serve({ task: { kind: 'profile', running: true } });
    renderWithClient(<IntegrationsPage />);
    expect(await screen.findByText('Reading your LinkedIn profile. This can take a few minutes because of the pause between LinkedIn visits.')).toBeTruthy();
    expect(btn('Reading…').getAttribute('aria-disabled')).toBe('true');
  });

  it('Check now, Read my profile and Log out POST with the x-job-hunt header', async () => {
    serve();
    const check = spy('post', '*/api/integrations/linkedin/check');
    const prof = spy('post', '*/api/integrations/linkedin/profile/read');
    const out = spy('post', '*/api/integrations/linkedin/logout', 200);
    renderWithClient(<IntegrationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check now' }));
    fireEvent.click(btn('Read my profile'));
    fireEvent.click(btn('Log out'));
    await waitFor(() => expect([check, prof, out].map((h) => h.length)).toEqual([1, 1, 1]));
    expect([check[0], prof[0], out[0]]).toEqual(['sent', 'sent', 'sent']);
  });

  it('Log out refreshes the profile, whose saved name the server clears', async () => {
    serve();
    const out = spy('post', '*/api/integrations/linkedin/logout', 200);
    const qc = testQueryClient();
    const inv = vi.spyOn(qc, 'invalidateQueries');
    render(<QueryClientProvider client={qc}><IntegrationsPage /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Log out' }));
    await waitFor(() => expect(out).toHaveLength(1));
    await waitFor(() => expect(inv).toHaveBeenCalledWith({ queryKey: ['profile'] }));
  });

  it('Check now while a view is open shows the 409 message', async () => {
    serve();
    spy('post', '*/api/integrations/linkedin/check', 409, { message: 'Close the LinkedIn login first.' });
    renderWithClient(<IntegrationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check now' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Close the LinkedIn login first.');
  });

  it('Read my profile 409 shows its message in the profile part', async () => {
    serve();
    spy('post', '*/api/integrations/linkedin/profile/read', 409, { message: 'LinkedIn is busy; try again when the current check finishes.' });
    renderWithClient(<IntegrationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Read my profile' }));
    expect(await screen.findByText('LinkedIn is busy; try again when the current check finishes.')).toBeTruthy();
  });

  it('polls every 2 s while a task runs and stops when it ends', async () => {
    let n = 0;
    server.use(http.get('*/api/integrations', () => HttpResponse.json({ linkedin: li(++n < 2 ? { task: { kind: 'check', running: true } } : {}) })));
    renderWithClient(<IntegrationsPage />);
    expect(await screen.findByRole('button', { name: 'Checking…' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Check now' }, { timeout: 4000 })).toBeTruthy();
    const seen = n;
    await new Promise((r) => setTimeout(r, 2500));
    expect(n).toBe(seen); // no running task: no more polling
  }, 10_000);

  it('Paste text opens a textarea; Save text sends linkedinText; Cancel sends nothing; blank cannot be saved', async () => {
    serve();
    const sent = spy('put', '*/api/profile', 200);
    renderWithClient(<IntegrationsPage />);
    await other('Paste text');
    fireEvent.click(btn('Cancel'));
    expect(screen.queryByLabelText('LinkedIn profile text')).toBeNull();
    await other('Paste text');
    const box = screen.getByLabelText('LinkedIn profile text');
    fireEvent.change(box, { target: { value: '   ' } });
    expect(btn('Save text').getAttribute('aria-disabled')).toBe('true');
    fireEvent.change(box, { target: { value: 'Staff engineer at Acme' } });
    fireEvent.click(btn('Save text'));
    await waitFor(() => expect(sent).toEqual([JSON.stringify({ linkedinText: 'Staff engineer at Acme' })]));
    await waitFor(() => expect(screen.queryByLabelText('LinkedIn profile text')).toBeNull());
  });

  it('text typed in the paste box survives looking at the PDF way, and leaving asks; Save there sends it', async () => {
    serve();
    const sent = spy('put', '*/api/profile', 200);
    renderWithClient(<><IntegrationsPage /><LeaveDialog /></>);
    await other('Paste text');
    fireEvent.change(screen.getByLabelText('LinkedIn profile text'), { target: { value: 'Half typed' } });
    await other('Upload a PDF');
    expect(screen.queryByLabelText('LinkedIn profile text')).toBeNull();
    fireEvent.click(btn('Cancel'));
    expect((screen.getByLabelText('LinkedIn profile text') as HTMLTextAreaElement).value).toBe('Half typed');
    const gone = vi.fn();
    act(() => leave(gone));
    expect(screen.getByRole('dialog').textContent).toContain('LinkedIn profile changes are not saved.');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(gone).toHaveBeenCalledOnce());
    expect(sent).toEqual([JSON.stringify({ linkedinText: 'Half typed' })]);
  });

  it('Paste text and Upload a PDF put focus in what they open', async () => {
    serve();
    renderWithClient(<IntegrationsPage />);
    await other('Paste text');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('LinkedIn profile text')));
    await other('Upload a PDF');
    await waitFor(() => expect(document.activeElement).toBe(btn('Choose file')));
  });

  it('a save that lands closes the box without taking focus from a person working elsewhere', async () => {
    serve();
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    server.use(http.put('*/api/profile', async () => { await gate; return HttpResponse.json({}); }));
    renderWithClient(<IntegrationsPage />);
    await other('Paste text');
    fireEvent.change(screen.getByLabelText('LinkedIn profile text'), { target: { value: 'x' } });
    fireEvent.click(btn('Save text'));
    await waitFor(() => expect(btn('Remove').getAttribute('aria-disabled')).toBe('true')); // waits while the save is out
    fireEvent.click(btn('Remove'));
    expect(screen.queryByRole('dialog')).toBeNull();
    btn('Add account').focus();
    release();
    await waitFor(() => expect(screen.queryByLabelText('LinkedIn profile text')).toBeNull());
    await new Promise((r) => setTimeout(r, 20));
    expect(document.activeElement).toBe(btn('Add account'));
    expect(btn('Remove').getAttribute('aria-disabled')).toBeNull();
  });

  it('a draft is shown again after a PDF was uploaded instead', async () => {
    serve();
    const real = globalThis.fetch;
    const upload = vi.spyOn(globalThis, 'fetch').mockImplementation(async (u, init) => (String(u).endsWith('/api/profile/linkedin') ? new Response('{}', { status: 200 }) : real(u, init)));
    renderWithClient(<IntegrationsPage />);
    await other('Paste text');
    fireEvent.change(screen.getByLabelText('LinkedIn profile text'), { target: { value: 'Half typed' } });
    await other('Upload a PDF');
    fireEvent.change(screen.getByLabelText('LinkedIn PDF'), { target: { files: [new File(['x'], 'Profile.pdf')] } });
    await waitFor(() => expect((screen.getByLabelText('LinkedIn profile text') as HTMLTextAreaElement).value).toBe('Half typed'));
    upload.mockRestore();
  });

  it('Choose file is outline while a Log in is the filled button', async () => {
    serve({ ...login('expired') });
    renderWithClient(<IntegrationsPage />);
    await screen.findByText('Login ran out.');
    await other('Upload a PDF');
    expect(btn('Choose file').getAttribute('data-variant')).toBe('outline');
  });

  it('a paste over 50,000 characters cannot be saved and says why', async () => {
    serve();
    renderWithClient(<IntegrationsPage />);
    await other('Paste text');
    fireEvent.change(screen.getByLabelText('LinkedIn profile text'), { target: { value: 'a'.repeat(50_001) } });
    expect(btn('Save text').getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('Too long: at most 50,000 characters.')).toBeTruthy();
  });

  it('F9: the paste box is invalid and described by Too long only while it is too long', async () => {
    serve();
    renderWithClient(<IntegrationsPage />);
    await other('Paste text');
    const box = screen.getByLabelText('LinkedIn profile text');
    expect(box.hasAttribute('aria-describedby')).toBe(false);
    fireEvent.change(box, { target: { value: 'a'.repeat(50_001) } });
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('textbox', { name: 'LinkedIn profile text', description: 'Too long: at most 50,000 characters.' })).toBe(box);
    fireEvent.change(box, { target: { value: 'short' } });
    expect(box.hasAttribute('aria-describedby')).toBe(false);
    expect(box.hasAttribute('aria-invalid')).toBe(false);
  });

  it('Upload PDF sends the file to profile/linkedin; an error shows inline', async () => {
    serve();
    renderWithClient(<IntegrationsPage />);
    const input = (await screen.findByLabelText('LinkedIn PDF')) as HTMLInputElement;
    expect(input.getAttribute('accept')).toBe('.pdf,.docx');
    // jsdom's FormData is not Node's, so msw cannot parse the multipart body: capture what fetch is given instead.
    const real = globalThis.fetch;
    let got: FormData | undefined;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (u, init) => {
      if (String(u).endsWith('/api/profile/linkedin')) { got = init?.body as FormData; return new Response(JSON.stringify({ message: 'Could not read that file.' }), { status: 400 }); }
      return real(u, init);
    });
    fireEvent.change(input, { target: { files: [new File(['x'], 'Profile.pdf')] } });
    expect(await screen.findByText('Could not read that file.')).toBeTruthy();
    expect((got?.get('file') as File).name).toBe('Profile.pdf');
    fetchSpy.mockRestore();
  });

  it('View text expands the text (fetched only when asked) and Hide text collapses it', async () => {
    serve({ profile: read() });
    let hits = 0;
    server.use(http.get('*/api/profile/linkedin-text', () => { hits++; return HttpResponse.json({ text: 'Senior engineer at Acme' }); }));
    renderWithClient(<IntegrationsPage />);
    const view = await screen.findByRole('button', { name: 'View text' });
    expect(hits).toBe(0);
    fireEvent.click(view);
    expect((await screen.findByText('Senior engineer at Acme')).closest('[data-testid="linkedin-text"]')).toBeTruthy();
    fireEvent.click(btn('Hide text'));
    expect(screen.queryByText('Senior engineer at Acme')).toBeNull();
  });

  it.each([
    ['a profile read', 'profile', 'Fresh profile text'],
    ['a check', 'check', 'Old profile text'],
  ] as const)('open View text: %s ending refetches the text only if it was the profile read', async (_n, kind, shown) => {
    let gets = 0;
    let texts = 0;
    server.use(
      http.get('*/api/integrations', () => HttpResponse.json({ linkedin: li({ profile: read(), task: { kind, running: ++gets < 3 } }) })),
      http.get('*/api/profile/linkedin-text', () => HttpResponse.json({ text: ++texts === 1 ? 'Old profile text' : 'Fresh profile text' })),
    );
    renderWithClient(<IntegrationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'View text' }));
    expect(await screen.findByText('Old profile text')).toBeTruthy();
    await waitFor(() => expect(gets).toBeGreaterThanOrEqual(3), { timeout: 6000 });
    await new Promise((r) => setTimeout(r, 300));
    expect(await screen.findByText(shown)).toBeTruthy();
    expect(texts).toBe(kind === 'profile' ? 2 : 1);
  }, 10_000);

  it('a row that shows no task change never refetches the profile (mount included)', async () => {
    serve({ profile: read() });
    const qc = testQueryClient();
    const inv = vi.spyOn(qc, 'invalidateQueries');
    render(<QueryClientProvider client={qc}><IntegrationsPage /></QueryClientProvider>);
    expect(await screen.findByRole('button', { name: 'View text' })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 100));
    expect(inv).not.toHaveBeenCalled();
  });

  it('Remove opens a dialog with the character count; Cancel sends nothing', async () => {
    serve({ profile: read() });
    const del = spy('delete', '*/api/integrations/linkedin', 200);
    renderWithClient(<IntegrationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Remove LinkedIn?');
    expect(dialog.textContent).toContain("Logs the app's browser out of LinkedIn and removes your LinkedIn profile text (10,937 characters) from the app. Earlier database backups on this server still hold a copy. Fit scores using it become out of date. LinkedIn job links are then read without a login.");
    fireEvent.click(btn('Cancel'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(del).toEqual([]);
  });

  it('Remove in the dialog sends DELETE, closes, and the page shows the empty state', async () => {
    let gone = false;
    server.use(
      http.get('*/api/integrations', () => HttpResponse.json({ linkedin: li(gone ? { added: false, profile: null } : { profile: read() }) })),
      http.delete('*/api/integrations/linkedin', ({ request }) => { gone = request.headers.get('x-job-hunt') === '1'; return new HttpResponse(null, { status: 204 }); }),
    );
    renderWithClient(<IntegrationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText(/^No accounts yet/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Remove refused with a 409 keeps the dialog open and shows the message', async () => {
    serve({ profile: read() });
    spy('delete', '*/api/integrations/linkedin', 409, { message: 'Close the LinkedIn login first.' });
    renderWithClient(<IntegrationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect((await within(screen.getByRole('dialog')).findByRole('alert')).textContent).toBe('Close the LinkedIn login first.');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('Log in through the wizard: on logged-in the page refetches and shows the read offer', async () => {
    let gets = 0;
    server.use(
      http.get('*/api/integrations', () => { gets++; return HttpResponse.json({ linkedin: li(login('none', null)) }); }),
      http.post('*/api/integrations/linkedin/view', () => HttpResponse.json({})),
      http.get('*/api/integrations/linkedin/view/frame', () => HttpResponse.json({ seq: 1, viewId: 'v', state: 'logged-in', name: 'Long Ngo' })),
    );
    renderWithClient(<IntegrationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Log in' }));
    const before = gets;
    expect(await within(screen.getByRole('dialog')).findByText('LinkedIn is connected')).toBeTruthy();
    await waitFor(() => expect(gets).toBeGreaterThan(before));
  });
});

describe('a LinkedIn write that fails after leaving the page', () => {
  beforeEach(() => vi.mocked(toast.error).mockClear());
  const held = (method: 'post' | 'put' | 'delete', path: string) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const hits: number[] = [];
    server.use(http[method](path, async () => { hits.push(1); await gate; return HttpResponse.json({ message: 'Internal server error' }, { status: 500 }); }));
    return { hits, release };
  };
  it.each([
    ['Upload a PDF', 'post', '*/api/profile/linkedin', async () => { fireEvent.change(await screen.findByLabelText('LinkedIn PDF'), { target: { files: [new File(['x'], 'Profile.pdf')] } }); },
      "Couldn't add your LinkedIn PDF. Nothing was changed.", 'linkedin-upload'],
    ['Save text', 'put', '*/api/profile', async () => {
      await other('Paste text');
      fireEvent.change(screen.getByLabelText('LinkedIn profile text'), { target: { value: 'Staff engineer' } });
      fireEvent.click(btn('Save text'));
    }, "Couldn't save your LinkedIn text. Nothing was changed.", 'linkedin-text'],
    ['Read my profile', 'post', '*/api/integrations/linkedin/profile/read', async () => { fireEvent.click(await screen.findByRole('button', { name: 'Read my profile' })); },
      "Couldn't start reading your LinkedIn profile.", 'linkedin-read'],
    ['Check now', 'post', '*/api/integrations/linkedin/check', async () => { fireEvent.click(await screen.findByRole('button', { name: 'Check now' })); },
      "Couldn't check the LinkedIn login.", 'linkedin-check'],
    ['Log out', 'post', '*/api/integrations/linkedin/logout', async () => { fireEvent.click(await screen.findByRole('button', { name: 'Log out' })); },
      "Couldn't log out of LinkedIn.", 'linkedin-logout'],
    ['Remove', 'delete', '*/api/integrations/linkedin', async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    }, "Couldn't remove LinkedIn. Nothing was changed.", 'linkedin-remove'],
  ] as const)('%s toasts once, under its own id', async (_n, method, path, act_, text, id) => {
    serve();
    const h = held(method, path);
    const { unmount } = renderWithClient(<IntegrationsPage />);
    await act_();
    await waitFor(() => expect(h.hits).toHaveLength(1));
    unmount();
    h.release();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(text, { id }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it.each([[400, 'true'], [500, null]])('R1: a failed Save text links the paste box to its error; invalid only when the text was refused (%s)', async (status, invalid) => {
    serve();
    server.use(http.put('*/api/profile', () => HttpResponse.json({ message: 'That text is not allowed.' }, { status })));
    renderWithClient(<IntegrationsPage />);
    await other('Paste text');
    const box = screen.getByLabelText('LinkedIn profile text');
    fireEvent.change(box, { target: { value: 'Staff engineer' } });
    fireEvent.click(btn('Save text'));
    await screen.findByRole('alert');
    expect(screen.getByRole('textbox', { name: 'LinkedIn profile text', description: 'That text is not allowed.' })).toBe(box);
    expect(box.getAttribute('aria-invalid')).toBe(invalid);
  });

  it('R1: an upload error is not the paste box\'s: the box stays unlinked', async () => {
    serve();
    server.use(http.post('*/api/profile/linkedin', () => HttpResponse.json({ message: 'Not a PDF.' }, { status: 400 })));
    renderWithClient(<IntegrationsPage />);
    await other('Paste text');
    fireEvent.change(await screen.findByLabelText('LinkedIn PDF'), { target: { files: [new File(['x'], 'Profile.pdf')] } });
    await screen.findByRole('alert');
    expect(screen.getByLabelText('LinkedIn profile text').hasAttribute('aria-describedby')).toBe(false);
  });

  it('Upload PDF failing on the page shows only the inline error', async () => {
    serve();
    const h = held('post', '*/api/profile/linkedin');
    renderWithClient(<IntegrationsPage />);
    fireEvent.change(await screen.findByLabelText('LinkedIn PDF'), { target: { files: [new File(['x'], 'Profile.pdf')] } });
    await waitFor(() => expect(h.hits).toHaveLength(1));
    h.release();
    expect((await screen.findByRole('alert')).textContent).toBe('Internal server error');
    expect(toast.error).not.toHaveBeenCalled();
  });

  describe('Greenhouse', () => {
    const gh = (o: Partial<GreenhouseIntegration> = {}): GreenhouseIntegration => ({ added: true, login: { state: 'ok', at: NOW }, task: null, view: 'none', ...o });
    const serveBoth = (g?: GreenhouseIntegration, l: Partial<LinkedinIntegration> = {}) => server.use(http.get('*/api/integrations', () => HttpResponse.json(g ? { linkedin: li(l), greenhouse: g } : { linkedin: li(l) })));

    it('an older API without greenhouse, or one not added, shows no Greenhouse row', async () => {
      serveBoth();
      const { unmount } = renderWithClient(<IntegrationsPage />);
      await screen.findByText('LinkedIn');
      expect(screen.queryByText('Greenhouse')).toBeNull();
      unmount();
      serveBoth(gh({ added: false, login: { state: 'none', at: null } }));
      renderWithClient(<IntegrationsPage />);
      await screen.findByText('LinkedIn');
      expect(screen.queryByText('Greenhouse')).toBeNull();
    });

    it('Greenhouse alone: its row shows, the empty state does not, Add account is an outline button', async () => {
      serveBoth(gh(), { added: false });
      renderWithClient(<IntegrationsPage />);
      expect(await screen.findByText('Greenhouse')).toBeTruthy();
      expect(screen.queryByText(/^No accounts yet/)).toBeNull();
      expect(screen.queryByText('LinkedIn')).toBeNull();
      expect(btn('Add account').className).not.toMatch(/bg-primary/);
    });

    it('Log in opens step 2 for Greenhouse and starts its view, not LinkedIn\'s', async () => {
      serveBoth(gh({ login: { state: 'none', at: null } }));
      const started = spy('post', '*/api/integrations/greenhouse/view', 409, { message: 'Add Greenhouse first.' });
      const linkedin = view409();
      renderWithClient(<IntegrationsPage />);
      fireEvent.click(await screen.findByRole('button', { name: 'Log in' }));
      expect(within(screen.getByRole('dialog')).getByText('Log in to Greenhouse')).toBeTruthy();
      await waitFor(() => expect(started).toHaveLength(1));
      expect(linkedin).toHaveLength(0);
    });

    it('a running Greenhouse check is polled every 2 s', async () => {
      let n = 0;
      server.use(http.get('*/api/integrations', () => { n++; return HttpResponse.json({ linkedin: li(), greenhouse: gh({ task: { running: true } }) }); }));
      renderWithClient(<IntegrationsPage />);
      await screen.findByText('Greenhouse');
      await waitFor(() => expect(n).toBeGreaterThanOrEqual(2), { timeout: 4000 });
    });
  });
});
