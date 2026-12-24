import { useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { noLearning, renderWithClient, testQueryClient } from '../../test/fixtures';
import App from '../../app/app';
import { SettingsPage } from '../profile/SettingsPage';
import { FirstRun, PASTE_AFTER_MS } from './FirstRun';

type Auth = { loggedIn: boolean; method: string | null; errors?: number; email?: string; loginOpen?: boolean };
type Browser = { installed: boolean; installing: boolean; percent: number | null; error: 'disk' | 'install' | 'config' | null; freeBytes?: number | null };
let auth: Auth, browser: Browser, resumeFile: string | null, aiPaused: { kind: string; message: string } | undefined;
let posts: { path: string; body?: unknown }[];
let setup: { done: boolean }; // the API's setup flag: a file in its data folder, so it does not depend on the page's origin
const SHELL = { ok: true, version: 't', commit: 't', shell: { apply: { queued: 0, running: false, paused: false } } };
const OPENED = 'https://claude.ai/oauth/authorize?code=1';
const MANUAL = 'https://claude.ai/oauth/manual?x=1';
const post = (path: string, status = 200, body?: object) => http.post(`*/api/${path}`, async ({ request }) => {
  posts.push({ path, body: request.headers.get('content-type')?.includes('json') ? await request.json() : undefined });
  return body ? HttpResponse.json(body, { status }) : new HttpResponse(null, { status });
});
const off = (b: HTMLElement) => b.getAttribute('aria-disabled') === 'true'; // the Button marks disabled with aria-disabled (it stays focusable)
/** One status poll (2 s) on a fake clock; real time still flows so the mocked network answers. */
const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(2100); });
const count = (path: string) => posts.filter((p) => p.path === path).length;

beforeEach(() => {
  auth = { loggedIn: false, method: null, errors: 0 };
  browser = { installed: false, installing: true, percent: 43, error: null };
  resumeFile = null; aiPaused = undefined; posts = [];
  localStorage.clear();
  setup = { done: false };
  server.use(
    http.get('*/api/health', () => HttpResponse.json(SHELL)),
    http.get('*/api/setup', () => HttpResponse.json(setup)),
    http.post('*/api/setup/done', () => { setup = { done: true }; posts.push({ path: 'setup/done' }); return new HttpResponse(null, { status: 204 }); }),
    http.get('*/api/ai/auth', () => HttpResponse.json(auth)),
    http.get('*/api/browser', () => HttpResponse.json(browser)),
    http.get('*/api/profile', () => HttpResponse.json({ preferences: {}, resumeFile, resumeImportedAt: null, version: 1, staleCount: 0, unscoredCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, apply: {}, applyStop: 'unsure', applyReviewAt: 'page', applyKeepOpenMin: 10, toolCalls: 8 })),
    post('ai/auth/login', 200, { url: OPENED, manualUrl: MANUAL }),
    post('ai/auth/login/code', 204), post('ai/auth/login/cancel', 204), post('ai/auth/logout', 204),
    post('browser/install', 202, { installed: false, installing: true, percent: null, error: null }),
  );
  vi.spyOn(window, 'open').mockReturnValue(null);
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const page = (done = vi.fn()) => { renderWithClient(<FirstRun onDone={done} />); return done; };
const heading = (title: string) => screen.findByRole('heading', { name: new RegExp(`^${title}`) });
const card = async (title: string) => (await heading(title)).closest('li') as HTMLElement;
const done = async (title: string) => (await heading(title)).textContent!.endsWith('(done)');
/** The buttons drawn filled: one on the page. */
const filled = () => screen.getAllByRole('button').filter((b) => b.getAttribute('data-variant') === 'default').map((b) => b.textContent);
const signIn = async () => { fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Claude' })); await screen.findByText('Finish signing in in your browser...'); };
/** Runs the 60 s timer the sign-in set, without waiting a minute. The timer is armed by a passive effect, which can land a beat after
 *  the waiting copy is on screen (measured: always, with the CPUs saturated), so firing waits until it has been armed. */
function holdPasteTimer() {
  const real = globalThis.setTimeout;
  const held: (() => void)[] = [];
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...a: unknown[]) => (ms === PASTE_AFTER_MS ? (held.push(fn), 0) : real(fn, ms, ...a))) as never);
  return async () => { await waitFor(() => expect(held.length).toBeGreaterThan(0)); act(() => held.splice(0).forEach((f) => f())); };
}

describe('FirstRun: the setup page', () => {
  it('the delay before the paste box is 60 seconds', () => expect(PASTE_AFTER_MS).toBe(60_000));

  it('opens with the three cards, each with its copy, one filled button, and Go to Inbox off with what is left', async () => {
    page();
    expect(await screen.findByRole('heading', { name: 'Set up job-hunt' })).toBeTruthy();
    expect(screen.getByText('Three things, in any order. The browser downloads by itself while you do the others.')).toBeTruthy();
    const s = await card('Sign in with Claude');
    expect(await done('Sign in with Claude')).toBe(false);
    expect(filled()).toEqual(['Sign in with Claude']);
    expect(within(s).getByText("job-hunt uses your Claude account to read job posts and write your applications. You sign in on Claude's own page, never here.")).toBeTruthy();
    const b = await card('Get the browser ready');
    expect(within(b).getByRole('progressbar')).toBeTruthy();
    expect(within(b).getByText('job-hunt uses its own private browser to fill in applications. It is downloaded once.')).toBeTruthy();
    const r = await card('Add your resume');
    expect(within(r).getByText('or drop it here')).toBeTruthy();
    expect(within(r).getByText('PDF or Word (.docx). job-hunt reads it to work out how well each job fits you.')).toBeTruthy();
    expect(off(screen.getByRole('button', { name: 'Go to Inbox' }))).toBe(true);
    expect(screen.getByText('Still to do: sign in, the browser download, your resume.')).toBeTruthy();
  });

  it('while Apply for me is off: the sign-in and browser copy do not mention applications', async () => {
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled: false })));
    page();
    const b = await card('Get the browser ready');
    expect(await within(b).findByText('job-hunt uses its own private browser to read job posts. It is downloaded once.')).toBeTruthy();
    const s = await card('Sign in with Claude');
    expect(within(s).getByText("job-hunt uses your Claude account to read and score job posts. You sign in on Claude's own page, never here.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/applications/);
  });

  describe('sign in', () => {
    it('signin-waiting: the button opens the returned link and shows the waiting copy and Cancel', async () => {
      page();
      await signIn();
      expect(window.open).toHaveBeenCalledWith(OPENED, '_blank');
      expect(count('ai/auth/login')).toBe(1);
      expect(screen.getByText('A Claude page opened in your browser. Come back here when you are done.')).toBeTruthy();
      expect(await done('Sign in with Claude')).toBe(false);
    });

    it('a link that is not https is never opened, and the code box shows at once', async () => {
      server.use(post('ai/auth/login', 200, { url: `${'java'}script:alert(1)`, manualUrl: 'http://claude.ai/x' }));
      page();
      fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Claude' }));
      expect(await screen.findByLabelText('Code from your browser')).toBeTruthy();
      expect(window.open).not.toHaveBeenCalled();
      expect(screen.queryByRole('link', { name: 'Open the Claude sign-in page' })).toBeNull();
    });

    it('signin-cancelled: Cancel tells the API and offers the button again', async () => {
      page();
      await signIn();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(await screen.findByText('Sign-in was cancelled. Nothing was changed.')).toBeTruthy();
      await waitFor(() => expect(count('ai/auth/login/cancel')).toBe(1));
      expect(screen.getByRole('button', { name: 'Sign in with Claude' })).toBeTruthy();
    });

    it('signin-paste: after 60 s, a box with a link back to the page; Continue sends the trimmed code', async () => {
      const fire = holdPasteTimer();
      page();
      await signIn();
      expect(screen.queryByLabelText('Code from your browser')).toBeNull();
      await fire();
      expect(screen.getByText("Didn't come back? Paste the code from your browser")).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Open the Claude sign-in page' }).getAttribute('href')).toBe(MANUAL);
      const go = screen.getByRole('button', { name: 'Continue' });
      expect(off(go)).toBe(true); // nothing typed
      fireEvent.change(screen.getByLabelText('Code from your browser'), { target: { value: '  k3J9-Qm2x  ' } });
      fireEvent.click(go);
      await waitFor(() => expect(posts.find((p) => p.path === 'ai/auth/login/code')?.body).toEqual({ code: 'k3J9-Qm2x' }));
      expect(await screen.findByRole('button', { name: 'Checking...' })).toBeTruthy();
    });

    it('a wrong code: the paste box stays open with the error; a second identical wrong code shows it again; Start again begins a new sign-in', async () => {
      const fire = holdPasteTimer();
      page();
      await signIn();
      await fire();
      const wrongCode = async (value: string, errors: number) => {
        fireEvent.change(screen.getByLabelText('Code from your browser'), { target: { value } });
        fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
        await screen.findByRole('button', { name: 'Checking...' });
        auth = { loggedIn: false, method: null, errors }; // the same count again: a second identical line still counts
        await poll();
      };
      await wrongCode('bad', 1);
      expect(await screen.findByText("That code didn't work.")).toBeTruthy();
      expect(screen.getByText(/paste it again/)).toBeTruthy();
      expect(within(await card('Sign in with Claude')).getByRole('alert').textContent).toContain('paste it again');
      const again = screen.getByLabelText('Code from your browser') as HTMLInputElement;
      expect(again.value).toBe('bad'); // still there, to fix
      expect(screen.getByRole('button', { name: 'Continue' }).getAttribute('aria-disabled')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Continue' })); // sending clears the error while it is checked
      await screen.findByRole('button', { name: 'Checking...' });
      expect(screen.queryByText("That code didn't work.")).toBeNull();
      auth = { loggedIn: false, method: null, errors: 2 };
      await poll();
      expect(await screen.findByText("That code didn't work.")).toBeTruthy(); // a second identical line is a second refusal
      expect(count('ai/auth/login/code')).toBe(2);
      fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
      await waitFor(() => expect(count('ai/auth/login')).toBe(2));
      expect(await screen.findByText('Finish signing in in your browser...')).toBeTruthy();
      expect(screen.queryByText("That code didn't work.")).toBeNull();
    });

    it('an error line that was already there when the code was sent is not a refusal', async () => {
      auth = { loggedIn: false, method: null, errors: 1 };
      const fire = holdPasteTimer();
      page();
      await signIn();
      await fire();
      fireEvent.change(screen.getByLabelText('Code from your browser'), { target: { value: 'ok-code' } });
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await screen.findByRole('button', { name: 'Checking...' });
      await poll();
      await poll();
      expect(screen.queryByText("That code didn't work.")).toBeNull();
    });

    it('a refusal from the API shows its words, not the wrong-code text', async () => {
      server.use(post('ai/auth/login', 409, { message: 'A sign-in is already open' }));
      page();
      fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Claude' }));
      expect(await screen.findByText('A sign-in is already open')).toBeTruthy();
      expect(screen.queryByText("That code didn't work.")).toBeNull();
      // Try again after the refusal (the API now replaces an open sign-in instead of answering 409) opens a new one.
      server.use(post('ai/auth/login', 200, { url: OPENED, manualUrl: MANUAL }));
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('Finish signing in in your browser...')).toBeTruthy();
      expect(screen.queryByText('A sign-in is already open')).toBeNull();
    });

    it('a code refused with 409 (no sign-in open) shows that message', async () => {
      server.use(post('ai/auth/login/code', 409, { message: 'No sign-in is open' }));
      const fire = holdPasteTimer();
      page();
      await signIn();
      await fire();
      fireEvent.change(screen.getByLabelText('Code from your browser'), { target: { value: 'abc' } });
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      expect(await screen.findByText('No sign-in is open')).toBeTruthy();
    });

    it('a sign-in the API closed on its own (its time cap) drops the waiting and paste steps back to the button', async () => {
      const fire = holdPasteTimer();
      page();
      await signIn();
      auth = { loggedIn: false, method: null, errors: 0, loginOpen: false };
      await poll();
      expect(await screen.findByRole('button', { name: 'Sign in with Claude' })).toBeTruthy();
      expect(screen.queryByText('Finish signing in in your browser...')).toBeNull();
      await fire(); // the paste timer of the dropped sign-in does not bring the box back
      expect(screen.queryByLabelText('Code from your browser')).toBeNull();
    });

    it('the same from the paste box', async () => {
      const fire = holdPasteTimer();
      page();
      await signIn();
      await fire();
      await screen.findByLabelText('Code from your browser');
      auth = { loggedIn: false, method: null, errors: 0, loginOpen: false };
      await poll();
      expect(await screen.findByRole('button', { name: 'Sign in with Claude' })).toBeTruthy();
      expect(screen.queryByLabelText('Code from your browser')).toBeNull();
    });

    it('a status from before the sign-in began (no CLI yet) does not cancel it; one that says open keeps it', async () => {
      auth = { loggedIn: false, method: null, errors: 0, loginOpen: false }; // what the cached status says before login
      let asked = 0;
      server.use(http.get('*/api/ai/auth', () => (asked++, HttpResponse.json(auth))));
      page();
      await screen.findByRole('button', { name: 'Sign in with Claude' });
      await waitFor(() => expect(asked).toBeGreaterThan(0)); // the cache now holds loginOpen false
      auth = { ...auth, loginOpen: true }; // the API answers true once login ran
      await signIn();
      expect(screen.getByText('Finish signing in in your browser...')).toBeTruthy(); // the cached false is older than the sign-in
      await poll();
      expect(screen.getByText('Finish signing in in your browser...')).toBeTruthy();
    });

    it('signin-done: polls while open and turns Done when signed in, even with an old error line (with and without an email)', async () => {
      page();
      await signIn();
      auth = { loggedIn: true, method: 'claude.ai', errors: 3, email: 'sam.rivera@gmail.com' };
      await poll();
      expect(await screen.findByText('Signed in as sam.rivera@gmail.com')).toBeTruthy();
      expect(screen.queryByText("That code didn't work.")).toBeNull();
      expect(await done('Sign in with Claude')).toBe(true);
    });

    it('signed in wins over a new error line, and a later sign-out starts from the button, not the failed state', async () => {
      const fire = holdPasteTimer();
      const qc = testQueryClient();
      render(<QueryClientProvider client={qc}><FirstRun onDone={vi.fn()} /></QueryClientProvider>);
      await signIn();
      await fire();
      fireEvent.change(screen.getByLabelText('Code from your browser'), { target: { value: 'good' } });
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await screen.findByRole('button', { name: 'Checking...' });
      auth = { loggedIn: true, method: 'claude.ai', errors: 5 };
      await poll();
      await screen.findByText('Signed in');
      auth = { loggedIn: false, method: null, errors: 5 }; // signed out elsewhere: a signed-in page is not polled, so the API's sign-in pause is what shows it
      act(() => { qc.setQueryData(['jobs'], { jobs: [], noProfile: false, rejected: [], line: 5, aiPaused: { kind: 'ai_auth', message: 'Not logged in' } }); });
      expect(await screen.findByRole('button', { name: 'Sign in with Claude' })).toBeTruthy();
      expect(screen.queryByText("That code didn't work.")).toBeNull();
    });

    it('signin-done-noemail: just "Signed in"', async () => {
      auth = { loggedIn: true, method: 'claude.ai' };
      page();
      expect(await screen.findByText('Signed in')).toBeTruthy();
      expect(screen.queryByText(/Signed in as/)).toBeNull();
      expect(screen.getByText('Still to do: the browser download, your resume.')).toBeTruthy();
    });
  });

  describe('the browser', () => {
    it('browser-progress: the percent and the size note', async () => {
      page();
      expect(await screen.findByText('43')).toBeTruthy();
      expect(screen.getByText(/% - about 200 MB, one time/)).toBeTruthy();
      expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('43');
    });

    it('starts the download by itself, once, when it is not installed and not running', async () => {
      browser = { installed: false, installing: false, percent: null, error: null };
      // An install that answers "not running, no error" (it ended at once) must not be started over and over.
      server.use(post('browser/install', 202, { installed: false, installing: false, percent: null, error: null }));
      page();
      await waitFor(() => expect(count('browser/install')).toBe(1));
      await new Promise((r) => setTimeout(r, 300));
      expect(count('browser/install')).toBe(1);
    });

    it.each([
      ['already downloading', { installed: false, installing: true, percent: 5, error: null }],
      ['installed', { installed: true, installing: false, percent: null, error: null }],
      ['stopped with an error (waits for Try again)', { installed: false, installing: false, percent: null, error: 'install' }],
    ] as [string, Browser][])('does not start it when %s', async (_n, b) => {
      browser = b;
      page();
      await heading('Get the browser ready');
      await new Promise((r) => setTimeout(r, 100));
      expect(count('browser/install')).toBe(0);
    });

    it('browser-lowdisk: the 900 MB message and Try again, which starts it again', async () => {
      browser = { installed: false, installing: false, percent: null, error: 'disk', freeBytes: 412 * 1024 ** 2 + 5 };
      page();
      expect(await screen.findByText('Needs about 900 MB free. You have 412 MB.')).toBeTruthy();
      expect(screen.getByText(/Empty the Trash or delete files you no longer need, then try again\./)).toBeTruthy();
      expect(within(await card('Get the browser ready')).getByRole('alert')).toBeTruthy();
      fireEvent.click(within(await card('Get the browser ready')).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(count('browser/install')).toBe(1));
    });

    it('low disk without a free-space figure says only what is needed', async () => {
      browser = { installed: false, installing: false, percent: null, error: 'disk', freeBytes: null };
      page();
      expect(await screen.findByText('Needs about 900 MB free.')).toBeTruthy();
    });

    it('browser-failed: "The download stopped" and Try again', async () => {
      browser = { installed: false, installing: false, percent: null, error: 'install' };
      page();
      expect(await screen.findByText('The download stopped.')).toBeTruthy();
      expect(screen.getByText(/Check your internet connection, then try again\./)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(count('browser/install')).toBe(1));
    });

    it('a config error has no Try again (it would fail the same way)', async () => {
      browser = { installed: false, installing: false, percent: null, error: 'config' };
      page();
      expect(await screen.findByText('job-hunt cannot set up its browser.')).toBeTruthy();
      expect(within(await card('Get the browser ready')).queryByRole('button')).toBeNull();
    });

    it('browser-done: "Browser ready"', async () => {
      browser = { installed: true, installing: false, percent: null, error: null };
      page();
      expect(await screen.findByText('Browser ready')).toBeTruthy();
      expect(await done('Get the browser ready')).toBe(true);
    });
  });

  describe('the resume', () => {
    const file = () => new File(['x'], 'Sam_Resume.pdf', { type: 'application/pdf' });
    it('resume-uploading then resume-done: reading its name, then the name of the file and Replace', async () => {
      let release: () => void = () => undefined;
      const held = new Promise<void>((r) => { release = r; });
      server.use(http.post('*/api/profile/resume', async () => { await held; resumeFile = 'Sam_Resume.pdf'; return HttpResponse.json({}); }));
      page();
      fireEvent.change(await screen.findByLabelText('Resume file'), { target: { files: [file()] } });
      expect(await screen.findByText('Reading Sam_Resume.pdf...')).toBeTruthy();
      expect(await done('Add your resume')).toBe(false);
      release();
      expect(await screen.findByText('Sam_Resume.pdf')).toBeTruthy();
      const r = await card('Add your resume');
      expect(await done('Add your resume')).toBe(true);
      expect(within(r).getByRole('button', { name: 'Replace' })).toBeTruthy();
    });

    it('a dropped file is uploaded; a refusal shows inline', async () => {
      server.use(http.post('*/api/profile/resume', () => HttpResponse.json({ message: 'That file is not a PDF or Word document.' }, { status: 400 })));
      page();
      fireEvent.drop(await screen.findByText('or drop it here'), { dataTransfer: { files: [file()] } });
      expect(await screen.findByText('That file is not a PDF or Word document.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Choose file' })).toBeTruthy(); // still empty: try again
    });
  });

  it('Sign out on the setup page asks first, and Stay signed in does nothing', async () => {
    auth = { loggedIn: true, method: 'claude.ai' };
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(screen.getByText('Sign out of Claude?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    expect(count('ai/auth/logout')).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    auth = { loggedIn: false, method: null };
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(count('ai/auth/logout')).toBe(1));
    expect(await screen.findByRole('button', { name: 'Sign in with Claude' })).toBeTruthy();
  });

  it('a read that fails is said on the page, with Try again', async () => {
    let ok = false;
    server.use(
      http.get('*/api/browser', () => (ok ? HttpResponse.json(browser) : new HttpResponse(null, { status: 500 }))),
      http.get('*/api/profile', () => new HttpResponse(null, { status: 500 })),
    );
    page();
    expect(await screen.findByText("Couldn't check the browser.")).toBeTruthy();
    expect(screen.getByText("Couldn't load your resume.")).toBeTruthy();
    ok = true;
    fireEvent.click(within(await card('Get the browser ready')).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText("Couldn't check the browser.")).toBeNull());
  });

  it('a pressed button that goes away leaves focus on its step, not on the page', async () => {
    page();
    const b = await screen.findByRole('button', { name: 'Sign in with Claude' });
    b.focus();
    fireEvent.click(b);
    await screen.findByText('Finish signing in in your browser...');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: /^Sign in with Claude/ })));
  });

  it('a typed code stays while a read that failed is asked again', async () => {
    let gate: Promise<void> = Promise.resolve();
    server.use(http.get('*/api/browser', async () => { await gate; return new HttpResponse(null, { status: 500 }); }));
    const fire = holdPasteTimer();
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><FirstRun onDone={vi.fn()} /></QueryClientProvider>);
    await signIn();
    await fire();
    fireEvent.change(screen.getByLabelText('Code from your browser'), { target: { value: 'typed-code' } });
    let release!: () => void;
    gate = new Promise((r) => { release = r; });
    act(() => { void qc.refetchQueries({ queryKey: ['browser'] }); });
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect((screen.getByLabelText('Code from your browser') as HTMLInputElement).value).toBe('typed-code');
    expect(screen.getByText("Couldn't check the browser.")).toBeTruthy();
    release();
  });

  it('a browser that cannot be set up does not take the filled button: nothing there can be pressed', async () => {
    auth = { loggedIn: true, method: 'claude.ai' };
    browser = { installed: false, installing: false, percent: null, error: 'config' };
    page();
    await screen.findByText('job-hunt cannot set up its browser.');
    expect(filled()).toEqual(['Choose file']);
  });

  it('Stay signed in clears the refusal, so asking again starts clean', async () => {
    auth = { loggedIn: true, method: 'claude.ai' };
    server.use(post('ai/auth/logout', 500, { message: 'No luck' }));
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByText('No luck');
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(screen.getByText('Sign out of Claude?')).toBeTruthy();
    expect(screen.queryByText('No luck')).toBeNull();
  });

  it('Go to Inbox passes focus on to what the app shows', async () => {
    auth = { loggedIn: true, method: 'claude.ai' };
    browser = { installed: true, installing: false, percent: null, error: null };
    resumeFile = 'r.pdf';
    function Host() {
      const [done, setDone] = useState(false);
      return done ? <div data-job-host><h2 data-job-title tabIndex={-1}>The first job</h2></div> : <FirstRun onDone={() => setDone(true)} />;
    }
    renderWithClient(<Host />);
    const go = await screen.findByRole('button', { name: 'Go to Inbox' });
    await waitFor(() => expect(off(go)).toBe(false));
    go.focus();
    fireEvent.click(go);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'The first job' }));
  });

  describe('Go to Inbox', () => {
    it('stays off until all three are done, then calls onDone', async () => {
      auth = { loggedIn: true, method: 'claude.ai' };
      browser = { installed: true, installing: false, percent: null, error: null };
      const done = page();
      await screen.findByText('Browser ready');
      const go = screen.getByRole('button', { name: 'Go to Inbox' });
      expect(off(go)).toBe(true);
      expect(screen.getByText('Still to do: your resume.')).toBeTruthy();
      fireEvent.click(go);
      expect(done).not.toHaveBeenCalled();
    });
    it('all done: on, with no "Still to do" line', async () => {
      auth = { loggedIn: true, method: 'claude.ai' };
      browser = { installed: true, installing: false, percent: null, error: null };
      resumeFile = 'r.pdf';
      const done = page();
      await waitFor(() => expect(off(screen.getByRole('button', { name: 'Go to Inbox' }))).toBe(false));
      expect(screen.queryByText(/Still to do/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Go to Inbox' }));
      expect(done).toHaveBeenCalledOnce();
    });
    it('a sign-in status that errors counts as not signed in', async () => {
      server.use(http.get('*/api/ai/auth', () => HttpResponse.json({ message: 'boom' }, { status: 500 })));
      browser = { installed: true, installing: false, percent: null, error: null };
      resumeFile = 'r.pdf';
      page();
      expect(await screen.findByText('Still to do: sign in.')).toBeTruthy();
    });
  });
});

// The whole App: shell mode decides what shows.
const jobsBody = { jobs: [], noProfile: false, rejected: [], line: 5 };
let qcApp: ReturnType<typeof testQueryClient>;
const renderApp = () => { qcApp = testQueryClient(); return render(<QueryClientProvider client={qcApp}><App /></QueryClientProvider>); };
beforeEach(() => server.use(
  http.get('*/api/jobs', () => HttpResponse.json({ ...jobsBody, ...(aiPaused && { aiPaused }) })),
  http.get('*/api/learning', () => HttpResponse.json(noLearning)),
  http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled: true })),
  http.get('*/api/apply/answers', () => HttpResponse.json([])),
  http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
  http.get('*/api/activity', () => HttpResponse.json({ events: [] })),
  http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: null, profile: null, task: null, view: 'none' } })),
));
const setupDone = () => { setup = { done: true }; };
const ready = () => { auth = { loggedIn: true, method: 'claude.ai' }; browser = { installed: true, installing: false, percent: null, error: null }; };

describe('App: desktop-only pieces', () => {
  // Counted, not stubbed to throw: a throwing handler is swallowed by the query's own error handling and would pass anyway.
  const offShell = () => {
    const asked: string[] = [];
    server.use(
      http.get('*/api/health', () => HttpResponse.json({ ok: true, version: 't', commit: 't' })),
      http.get('*/api/ai/auth', () => { asked.push('ai/auth'); return new HttpResponse(null, { status: 404 }); }),
      http.get('*/api/browser', () => { asked.push('browser'); return new HttpResponse(null, { status: 404 }); }),
    );
    return asked;
  };

  it('off the shell: the Inbox, no setup page, no banner, and /ai/auth and /browser are never asked', async () => {
    const asked = offShell();
    renderApp();
    expect((await screen.findAllByRole('tab')).map((t) => t.textContent).join()).toContain('Inbox');
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.queryByText('Set up job-hunt')).toBeNull();
    expect(screen.queryByText(/job-hunt is paused: sign in to Claude/)).toBeNull();
    expect(screen.queryByText(/needs downloading again/)).toBeNull();
    expect(asked).toEqual([]);
  });

  it('on the shell, before setup is done: the setup page instead of the Inbox', async () => {
    renderApp();
    expect(await screen.findByRole('heading', { name: 'Set up job-hunt' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /Inbox/ })).toBeNull();
  });

  it('Go to Inbox lands on the Inbox with "You\'re all set", and the setup page does not come back on a reload', async () => {
    ready(); resumeFile = 'r.pdf';
    const first = renderApp();
    await waitFor(() => expect(off(screen.getByRole('button', { name: 'Go to Inbox' }))).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Go to Inbox' }));
    const hello = await screen.findByText("You're all set. Add job links to get started.");
    expect(hello.querySelector('svg')).toBeTruthy(); // the check icon, as in the prototype
    expect(screen.getAllByRole('tab').length).toBeGreaterThan(0);
    expect(count('setup/done')).toBe(1);
    first.unmount();
    localStorage.clear(); // as at another origin (the shell's port changed): nothing carries over but what the API keeps
    renderApp();
    await waitFor(() => expect(qcApp.getQueryData(['health'])).toBeTruthy()); // until the health answer is in, the app shows as off the shell
    expect((await screen.findAllByRole('tab')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Set up job-hunt')).toBeNull();
    expect(screen.queryByText("You're all set. Add job links to get started.")).toBeNull();
  });

  it('the setup flag comes from the API, not the page: done on the server with empty localStorage shows no setup page', async () => {
    setupDone();
    expect(localStorage.length).toBe(0);
    renderApp();
    expect((await screen.findAllByRole('tab')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Set up job-hunt')).toBeNull();
  });

  it('a stale localStorage flag from before this change does not skip the setup page', async () => {
    localStorage.setItem('job-hunt-setup-done', '1');
    renderApp();
    expect(await screen.findByRole('heading', { name: 'Set up job-hunt' })).toBeTruthy();
  });

  it('until the API has answered the setup question, neither the setup page nor the Inbox is drawn', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    setupDone();
    server.use(http.get('*/api/setup', async () => { await held; return HttpResponse.json(setup); }));
    renderApp();
    await waitFor(() => expect(qcApp.getQueryData(['health'])).toBeTruthy());
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.queryByRole('heading', { name: 'Set up job-hunt' })).toBeNull();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    release();
    expect((await screen.findAllByRole('tab')).length).toBeGreaterThan(0);
  });

  it('until health has answered, the loading screen shows and no tab bar does (no flash of the full app on the shell)', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    setupDone();
    server.use(http.get('*/api/health', async () => { await held; return HttpResponse.json(SHELL); }));
    renderApp();
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.getByLabelText('Loading')).toBeTruthy();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    release();
    expect((await screen.findAllByRole('tab')).length).toBeGreaterThan(0);
  });

  it('a failing health does not hang the loading screen: the app shows, as off the shell', async () => {
    offShell();
    server.use(http.get('*/api/health', () => HttpResponse.json({ message: 'down' }, { status: 500 })));
    renderApp();
    expect((await screen.findAllByRole('tab', {}, { timeout: 4000 })).length).toBeGreaterThan(0);
    expect(screen.queryByText('Set up job-hunt')).toBeNull();
  });

  it('later-signed-out: after setup, a banner with Sign in that runs the same flow', async () => {
    setupDone();
    renderApp();
    expect(await screen.findByText('job-hunt is paused: sign in to Claude to carry on.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Finish signing in in your browser...')).toBeTruthy();
    expect(window.open).toHaveBeenCalledWith(OPENED, '_blank');
    auth = { loggedIn: true, method: 'claude.ai' };
    await poll();
    await waitFor(() => expect(screen.queryByText(/job-hunt is paused: sign in to Claude/)).toBeNull());
  });

  it('the pause banner for the same sign-out is not shown twice', async () => {
    setupDone(); aiPaused = { kind: 'ai_auth', message: 'Not logged in' };
    renderApp();
    await screen.findByText('job-hunt is paused: sign in to Claude to carry on.');
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  it('an unrelated pause still shows its banner beside the signed-out one', async () => {
    setupDone(); aiPaused = { kind: 'ai_quota', message: 'Limit reached' };
    renderApp();
    await screen.findByText('job-hunt is paused: sign in to Claude to carry on.');
    expect(await screen.findByRole('button', { name: 'Resume' })).toBeTruthy();
  });

  it('later-browser-missing: a banner with Download; later-browser-downloading: progress, then it clears', async () => {
    setupDone(); ready(); browser = { installed: false, installing: false, percent: null, error: null };
    renderApp();
    expect(await screen.findByText("job-hunt's browser needs downloading again (about 200 MB).")).toBeTruthy();
    expect(screen.queryByText('Set up job-hunt')).toBeNull();
    expect(count('browser/install')).toBe(0); // after setup it asks first
    browser = { installed: false, installing: true, percent: 35, error: null };
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    await poll(); // the status is asked every second while it installs
    expect(await screen.findByText('Downloading the browser: 35% - about 200 MB')).toBeTruthy();
    browser = { installed: true, installing: false, percent: null, error: null };
    await poll();
    await waitFor(() => expect(screen.queryByText(/Downloading the browser/)).toBeNull());
  });

  it('a browser banner after a failed download says why and offers Try again; none when all is well', async () => {
    setupDone(); ready(); browser = { installed: false, installing: false, percent: null, error: 'disk' };
    renderApp();
    expect(await screen.findByText("job-hunt's browser needs about 900 MB free to download again.")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('a browser that cannot be set up has no Download or Try again in the banner', async () => {
    setupDone(); ready(); browser = { installed: false, installing: false, percent: null, error: 'config' };
    renderApp();
    expect(await screen.findByText('job-hunt cannot set up its browser. Quit job-hunt and open it again.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Download|Try again/ })).toBeNull();
  });

  it('after setup with everything in order: no banner at all', async () => {
    setupDone(); ready();
    renderApp();
    await screen.findAllByRole('tab');
    await new Promise((r) => setTimeout(r, 200));
    expect(screen.queryAllByRole('status').filter((s) => s.textContent)).toHaveLength(0); // the search's live region is empty
  });
});

describe('Settings: Claude account', () => {
  // The account is on the Accounts page; how to remove the app is on the App page.
  const tab = (page: 'integrations' | 'app' = 'integrations') => renderWithClient(<SettingsPage tab={page} />);
  beforeEach(() => server.use(http.get('*/api/jobs', () => HttpResponse.json(jobsBody)), http.get('*/api/learning', () => HttpResponse.json(noLearning)), http.get('*/api/apply/answers', () => HttpResponse.json([])), http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: null, profile: null, task: null, view: 'none' } }))));

  it('off the shell: no account row and no Remove job-hunt line, and /ai/auth and /browser are never asked', async () => {
    const asked: string[] = [];
    server.use(
      http.get('*/api/health', () => HttpResponse.json({ ok: true, version: 't', commit: 't' })),
      http.get('*/api/ai/auth', () => { asked.push('ai/auth'); return new HttpResponse(null, { status: 404 }); }),
      http.get('*/api/browser', () => { asked.push('browser'); return new HttpResponse(null, { status: 404 }); }),
    );
    tab('app');
    await screen.findByLabelText('Theme');
    cleanup();
    tab();
    await screen.findByText(/^No accounts yet/);
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.queryByText('Claude account')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out of Claude' })).toBeNull();
    expect(screen.queryByText('Remove job-hunt')).toBeNull();
    expect(asked).toEqual([]);
  });

  it.each([[true, 'job-hunt uses this to read jobs and write applications.'], [false, 'job-hunt uses this to read and score job posts.']])('Apply for me enabled=%s: the account card says "%s"', async (enabled, text) => {
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled })));
    auth = { loggedIn: true, method: 'claude.ai' };
    tab();
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it('Open data folder: shown only when the desktop preload exists, and it calls the bridge', async () => {
    const openDataFolder = vi.fn().mockResolvedValue(undefined);
    auth = { loggedIn: true, method: 'claude.ai' };
    tab('app');
    await screen.findByText('Remove job-hunt');
    expect(screen.queryByRole('button', { name: 'Open data folder' })).toBeNull(); // no window.jobHunt
    cleanup();
    (window as unknown as { jobHunt: unknown }).jobHunt = { openDataFolder };
    try {
      tab('app');
      fireEvent.click(await screen.findByRole('button', { name: 'Open data folder' }));
      expect(openDataFolder).toHaveBeenCalledTimes(1);
      expect(await screen.findByText('Opening the folder...')).toBeTruthy();
      openDataFolder.mockResolvedValueOnce('Failed to open path');
      fireEvent.click(screen.getByRole('button', { name: 'Open data folder' }));
      expect(await screen.findByText('Failed to open path')).toBeTruthy(); // the OS's reason is shown
      await new Promise((r) => setTimeout(r, 2200)); // the first click's 2 s clear must not wipe the later error
      expect(screen.getByText('Failed to open path')).toBeTruthy();
    } finally {
      delete (window as unknown as { jobHunt?: unknown }).jobHunt;
    }
  });

  it('settings: Signed in (with the email when there is one), Sign out of Claude asks first, Stay signed in backs out', async () => {
    auth = { loggedIn: true, method: 'claude.ai', email: 'sam.rivera@gmail.com' };
    tab();
    expect(await screen.findByText('Signed in')).toBeTruthy();
    expect(screen.getByText('sam.rivera@gmail.com')).toBeTruthy();
    cleanup();
    tab('app');
    const remove = (await screen.findByText(/^To remove it, first sign out of Claude under Accounts/)).textContent ?? '';
    expect(remove).toMatch(/removes the sign-in from your Keychain.*turn off Start when I log in.*choose Quit job-hunt.*drag job-hunt from Applications to the Trash/); // in this order
    cleanup();
    tab();
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out of Claude' }));
    expect(screen.getByText(/Apply for me will pause until you sign in again\. Your jobs and resume stay\./)).toBeTruthy();
    expect(count('ai/auth/logout')).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    expect(screen.queryByText('Sign out of Claude?')).toBeNull();
    expect(count('ai/auth/logout')).toBe(0);
  });

  it('confirming signs out, and the row turns to Signed out with Sign in with Claude', async () => {
    auth = { loggedIn: true, method: 'claude.ai' };
    tab();
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out of Claude' }));
    server.use(post('ai/auth/logout', 204)); // the real API is signed out after this
    auth = { loggedIn: false, method: null };
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('Signed out')).toBeTruthy();
    expect(count('ai/auth/logout')).toBe(1);
    expect(screen.getByText('Apply for me is paused.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in with Claude' })).toBeTruthy();
  });

  describe('Apply for me off', () => {
    const off = () => server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: false, needsYou: 0 })));
    it('the sign-out question does not mention Apply for me', async () => {
      off();
      auth = { loggedIn: true, method: 'claude.ai' };
      tab();
      fireEvent.click(await screen.findByRole('button', { name: 'Sign out of Claude' }));
      await waitFor(() => expect(screen.getByText(/^Sign out of Claude\?/).closest('p')?.textContent).toBe('Sign out of Claude? Your jobs and resume stay.'));
    });
    it('the signed-out row does not say Apply for me is paused', async () => {
      off();
      auth = { loggedIn: false, method: null };
      tab();
      expect(await screen.findByText('Signed out')).toBeTruthy();
      await waitFor(() => expect(screen.queryByText('Apply for me is paused.')).toBeNull());
    });
  });

  it('a refused sign-out shows the reason and keeps the question open', async () => {
    auth = { loggedIn: true, method: 'claude.ai' };
    server.use(post('ai/auth/logout', 502, { message: 'The sign-out did not finish' }));
    tab();
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out of Claude' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('The sign-out did not finish')).toBeTruthy();
    expect(screen.getByText('Sign out of Claude?')).toBeTruthy();
  });
});
