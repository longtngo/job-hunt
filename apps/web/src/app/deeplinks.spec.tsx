import { StrictMode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import type { JobSummary } from '@jh/shared';
import { detail, noLearning, openProfileMenu, testQueryClient } from '../test/fixtures';
import { server } from '../test/setup';
import App from './app';

const job = (id: number): JobSummary => ({
  id, url: `https://x.test/${id}`, status: 'ingested', outcome: null, company: `Co${id}`, companySource: 'post', via: [], title: 'Engineer',
  workMode: 'Remote', location: null, salary: null, salaryShort: null, techs: ['Go'], score: 7, stale: false, unscored: false, dealbreakerHit: false,
  statusChangedAt: '2026-11-01', roundCount: 0, why: null, archived: false, isNew: false, movedBack: false, snoozedFrom: null, snoozeUntil: null, wokeAt: null, byHand: false, ratedByYou: 0, scoreYours: false, researchSkipped: null, duplicateOf: null, similarApplied: null, matchFailed: false, matchedBy: null, applyAgain: false, copyBlock: false, blockedBy: null, followUpOn: null, followUpReason: null, hasChat: false, stopped: false,
});
const JOBS = { noProfile: false, rejected: [], line: 5, jobs: [job(1), job(2)] };
const PROFILE = { preferences: {}, resumeFile: 'r.pdf', resumeImportedAt: null, version: 1, staleCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, apply: {}, applyStop: 'unsure', applyReviewAt: 'page', applyKeepOpenMin: 10, toolCalls: 8 };
// Job 2 is a possible duplicate of job 1.
const OTHER = { id: 1, company: 'Co1', companySource: 'post' as const, via: [], url: 'https://x.test/1', status: 'ingested' as const, archived: false, title: 'Engineer', history: [] };

beforeEach(() => server.use(
  http.get('*/api/jobs', () => HttpResponse.json(JOBS)),
  http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id), { company: `Co${params.id}`, ...(params.id === '2' && { status: 'initialized' as const, duplicateOf: OTHER }) }))),
  http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ messages: [], busy: false })),
  http.get('*/api/profile', () => HttpResponse.json(PROFILE)),
  http.get('*/api/learning', () => HttpResponse.json(noLearning)),
  http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })),
  http.get('*/api/apply/answers', () => HttpResponse.json([])),
  http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
  http.get('*/api/activity', () => HttpResponse.json({ events: [] })),
  http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: null, profile: null, task: null, view: 'none' } })),
));
afterEach(() => vi.restoreAllMocks());

// Apply runs: 7 is Co1's, every other id Co2's. `hold` parks a run's answer until the returned release is called; 404 and 503 answer so.
const AT = '2026-11-28T10:47:00.000Z';
const runBody = (id: number) => ({ id, jobId: id === 7 ? 1 : 2, company: id === 7 ? 'Co1' : 'Co2', title: 'Engineer', score: 7, state: 'stopped', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: AT, endedAt: AT, jobBack: false, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1, appliedBefore: null, savedResume: null });
const gates = new Map<string, { wait: Promise<void>; status: number }>();
const released: (() => void)[] = [];
const hold = (id: number | string, status = 200) => {
  let go!: () => void;
  gates.set(String(id), { wait: new Promise<void>((r) => { go = r; }), status });
  released.push(go);
  return go;
};
beforeEach(() => {
  gates.clear();
  server.use(http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })), http.get('*/api/apply/runs/:id', async ({ params }) => {
    const id = String(params.id);
    const g = gates.get(id);
    await g?.wait;
    const status = g?.status ?? (id === '404' ? 404 : id === '503' ? 503 : 200);
    return status === 200 ? HttpResponse.json(runBody(Number(id))) : HttpResponse.json({ message: 'no' }, { status });
  }));
});
afterEach(() => { released.splice(0).forEach((go) => go()); });

const at = (url: string) => window.history.replaceState(null, '', url);
// The app is served at any path, so `//evil.test/x` is a real path here; a bare-path URL built from it would read as another host.
const weird = (q: string) => at(`${window.location.origin}//evil.test/x${q}`); // absolute: jsdom refuses to set a cross-origin relative one
const renderApp = (qc = testQueryClient()) => render(<StrictMode><QueryClientProvider client={qc}><App /></QueryClientProvider></StrictMode>);
const spies = () => ({ push: vi.spyOn(window.history, 'pushState'), rep: vi.spyOn(window.history, 'replaceState') });
const calls = (s: ReturnType<typeof spies>) => [s.push.mock.calls.length, s.rep.mock.calls.length];
const pick = async (name: RegExp | string) => fireEvent.mouseDown(await screen.findByRole('tab', { name }), { button: 0 });
const selected = (name: RegExp | string) => screen.findByRole('tab', { name, selected: true, hidden: true });
const openJob = async (id: number) => fireEvent.click(await waitFor(() => { const a = document.querySelector(`article[data-job-id="${id}"]`); if (!a) throw new Error('no card'); return a; }));
const dialog = () => screen.findByRole('region', { name: 'Open job' });
/** Job 1 as an application, so it is on the Board (an undecided one opens in the Inbox). */
const onBoard = () => server.use(http.get('*/api/jobs', () => HttpResponse.json({ ...JOBS, jobs: [{ ...job(1), status: 'applied' }, job(2)] })));
/** The browser's Back: the address changes, then popstate. */
const popTo = (url: string) => act(() => { window.history.replaceState(null, '', url); dispatchEvent(new PopStateEvent('popstate')); });
/** The same through the prototype's replaceState, which the history spies do not see: for a test that counts the app's own writes. */
const popQuiet = (url: string) => act(() => { History.prototype.replaceState.call(window.history, null, '', url); dispatchEvent(new PopStateEvent('popstate')); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });
const applyTab = (co: string) => screen.queryByRole('tab', { name: `🌐 Apply: ${co}` });
const chatTab = (co: string) => screen.queryByRole('tab', { name: `💬 Chat: ${co}` });

describe('deep links: tab, section, job and chat in the URL', () => {
  it('clicking Board pushes ?tab=board', async () => {
    renderApp();
    await selected(/^Inbox/);
    const s = spies();
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    expect(calls(s)).toEqual([1, 0]);
  });

  it('avatar → Settings pushes ?tab=settings&section=profile, then picking Apply for me replaces with ?tab=settings&section=apply', async () => {
    renderApp();
    await selected(/^Inbox/);
    const s = spies();
    await openProfileMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Profile & settings' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=settings&section=profile'));
    expect(calls(s)).toEqual([1, 0]);
    await pick('Apply for me');
    await waitFor(() => expect(window.location.search).toBe('?tab=settings&section=apply'));
    expect(calls(s)).toEqual([1, 1]);
  });

  it('opening a job pushes ?job=<id>; opening a possible duplicate from its pane is a new place too', async () => {
    renderApp();
    await selected(/^Inbox/);
    const s = spies();
    await openJob(2);
    await waitFor(() => expect(window.location.search).toBe('?job=2'));
    expect(calls(s)).toEqual([1, 0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Co1 - Engineer' }));
    await waitFor(() => expect(window.location.search).toBe('?job=1'));
    expect(calls(s)).toEqual([2, 0]);
  });

  it('closing the job from ?tab=board&job=1 pushes ?tab=board', async () => {
    onBoard();
    at('/?tab=board&job=1');
    renderApp();
    await dialog();
    const s = spies();
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    expect(calls(s)).toEqual([1, 0]);
  });

  it('a path that starts with //: closing the job leaves the address without ?job, on this origin', async () => {
    onBoard();
    weird('?tab=board&job=1');
    renderApp();
    await dialog();
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    expect(window.location.pathname).toBe('//evil.test/x');
    expect(window.location.origin).toBe('http://localhost:3000');
  });

  it('Back to Inbox from a missing job at ?tab=board&job=9 pushes exactly /', async () => {
    server.use(http.get('*/api/jobs/:id', () => HttpResponse.json({ message: 'no' }, { status: 404 })));
    at('/?tab=board&job=9');
    renderApp();
    await screen.findByText("This job isn't here any more");
    const s = spies();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Inbox' }));
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(s.push.mock.calls.map((c) => c[2])).toEqual([`${window.location.origin}/`]);
    expect(s.rep.mock.calls.length).toBe(0);
  });

  describe('a chat link to a job that is not there', () => {
    const lastClose = (hidden = false) => screen.getAllByRole('button', { name: 'Close', hidden }).pop() as HTMLElement; // the notice's own Close, after the head's
    const missing = () => server.use(http.get('*/api/jobs/:id', ({ params }) => (params.id === '9' ? HttpResponse.json({ message: 'no' }, { status: 404 }) : HttpResponse.json(detail(Number(params.id))))), http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ message: 'no' }, { status: 404 })));
    it('shows the notice with its Close; Close closes that chat tab and the address loses ?chat=', async () => {
      missing();
      at('/?chat=9');
      renderApp();
      expect(await screen.findByRole('heading', { name: "This job isn't here any more" })).toBeTruthy();
      expect(screen.getByText('Job #9')).toBeTruthy();
      expect(window.location.search).toBe('?chat=9');
      fireEvent.click(lastClose());
      await waitFor(() => expect(screen.queryByRole('heading', { name: "This job isn't here any more" })).toBeNull());
      expect(chatTab('Co9')).toBeNull();
      expect(screen.queryByRole('tab', { name: /Chat/ })).toBeNull();
      await waitFor(() => expect(window.location.search).toBe(''));
    });
    it('with another chat open, Close closes the missing job\'s tab and leaves the other', async () => {
      server.use(http.get('*/api/jobs/:id', ({ params }) => params.id === '9' ? HttpResponse.json({ message: 'no' }, { status: 404 }) : HttpResponse.json(detail(Number(params.id), { company: `Co${params.id}` }))), http.get('*/api/jobs/:id/chat', ({ params }) => params.id === '9' ? HttpResponse.json({ message: 'no' }, { status: 404 }) : HttpResponse.json({ messages: [], busy: false })));
      at('/?chat=1');
      renderApp();
      await screen.findByRole('tab', { name: '💬 Chat: Co1' });
      popTo('/?chat=9');
      await screen.findByRole('heading', { name: "This job isn't here any more" });
      expect(screen.getByRole('tab', { name: '💬 Chat: Co1', hidden: true })).toBeTruthy();
      fireEvent.click(lastClose());
      await waitFor(() => expect(screen.queryByRole('heading', { name: "This job isn't here any more" })).toBeNull());
      expect(await screen.findByRole('tab', { name: '💬 Chat: Co1' })).toBeTruthy();
      expect(screen.queryByRole('tab', { name: /Chat: Job 9/ })).toBeNull();
    });
    it('Close closes the tab of the job it names, not whichever tab is active', async () => {
      server.use(http.get('*/api/jobs/:id', ({ params }) => params.id === '9' ? HttpResponse.json({ message: 'no' }, { status: 404 }) : HttpResponse.json(detail(Number(params.id), { company: `Co${params.id}` }))), http.get('*/api/jobs/:id/chat', ({ params }) => params.id === '9' ? HttpResponse.json({ message: 'no' }, { status: 404 }) : HttpResponse.json({ messages: [], busy: false })));
      at('/?chat=9');
      renderApp();
      await screen.findByRole('heading', { name: "This job isn't here any more" });
      popTo('/?chat=1'); // the panel keeps the missing job's tab, now behind chat 1
      await screen.findByRole('tab', { name: '💬 Chat: Co1', selected: true });
      fireEvent.click(lastClose(true)); // the hidden notice's own Close
      await waitFor(() => expect(screen.queryByRole('tab', { name: /Chat: Job 9/, hidden: true })).toBeNull());
      expect(screen.getByRole('tab', { name: '💬 Chat: Co1', selected: true })).toBeTruthy();
    });
    it("with an apply run for the same job also open, Close closes the chat tab and leaves the run's", async () => {
      server.use(http.get('*/api/jobs/:id', ({ params }) => params.id === '9' ? HttpResponse.json({ message: 'no' }, { status: 404 }) : HttpResponse.json(detail(Number(params.id), { company: `Co${params.id}` }))), http.get('*/api/jobs/:id/chat', ({ params }) => params.id === '9' ? HttpResponse.json({ message: 'no' }, { status: 404 }) : HttpResponse.json({ messages: [], busy: false })));
      server.use(http.get('*/api/apply/runs/:id', ({ params }) => HttpResponse.json({ ...runBody(Number(params.id)), jobId: 9, company: 'Co9' }))); // run 5 belongs to the deleted job too
      at('/?run=5');
      renderApp();
      await screen.findByRole('tab', { name: /🌐 Apply/ }); // the run's tab comes first, the chat's after it
      popTo('/?chat=9');
      await screen.findByRole('heading', { name: "This job isn't here any more" });
      fireEvent.click(lastClose());
      await waitFor(() => expect(screen.queryByRole('heading', { name: "This job isn't here any more" })).toBeNull());
      expect(screen.queryByRole('tab', { name: /💬 Chat/, hidden: true })).toBeNull();
      expect(await screen.findByRole('tab', { name: /🌐 Apply: / })).toBeTruthy();
      await waitFor(() => expect(window.location.search).toBe('?run=5'));
    });
    it('Close cancels a run link that is still loading', async () => {
      missing();
      at('/?chat=9');
      renderApp();
      await screen.findByRole('heading', { name: "This job isn't here any more" });
      const go = hold(7);
      popQuiet('/?run=7'); // a pending link hides the panel; its controls are still there
      fireEvent.click(lastClose(true));
      await waitFor(() => expect(window.location.search).toBe(''));
      go();
      await settle();
      expect(applyTab('Co1')).toBeNull();
      expect(window.location.search).toBe('');
    });
  });

  it("opening a job's side chat pushes ?chat=<id>", async () => {
    at('/?job=1');
    renderApp();
    const chat = await screen.findByRole('button', { name: /^Ask about / });
    const s = spies();
    fireEvent.click(chat);
    await waitFor(() => expect(window.location.search).toBe('?job=1&chat=1'));
    expect(calls(s)).toEqual([1, 0]);
    expect(await screen.findByRole('tab', { name: '💬 Chat: Co1' })).toBeTruthy();
  });

  it('reload restores the whole place without a history entry', async () => {
    onBoard();
    at('/?tab=board&job=1&chat=1');
    const s = spies();
    renderApp();
    await selected(/^Board/);
    await dialog();
    expect(await screen.findByRole('tab', { name: '💬 Chat: Co1', hidden: true })).toBeTruthy(); // hidden: the open job dialog is modal
    await settle();
    expect(calls(s)).toEqual([0, 0]);
    expect(window.location.search).toBe('?tab=board&job=1&chat=1');
  });

  it('/ writes nothing on load', async () => {
    const s = spies();
    renderApp();
    await selected(/^Inbox/);
    await settle();
    expect(calls(s)).toEqual([0, 0]);
    expect(window.location.search).toBe('');
  });

  const cleaned = async (q: string, to: string) => {
    at(`/${q}`);
    const s = spies();
    renderApp();
    await waitFor(() => expect(s.rep).toHaveBeenCalledTimes(1));
    await settle();
    expect(calls(s)).toEqual([0, 1]);
    expect(window.location.search).toBe(to);
  };
  it('?tab=xyz is cleaned by one replace to /', () => cleaned('?tab=xyz', ''));
  it('?job=abc is cleaned by one replace to /', () => cleaned('?job=abc', ''));
  it('?tab=settings is completed with its section by one replace', () => cleaned('?tab=settings', '?tab=settings&section=profile'));
  it('?tab=board&section=apply drops the section by one replace', () => cleaned('?tab=board&section=apply', '?tab=board'));

  it('Back restores the previous place and writes nothing', async () => {
    onBoard();
    renderApp();
    await pick(/^Board/);
    await openJob(1);
    await waitFor(() => expect(window.location.search).toBe('?tab=board&job=1'));
    await dialog();
    const s = spies();
    popTo('/?tab=board');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await selected(/^Board/);
    expect(window.location.search).toBe('?tab=board');
    expect(calls(s)).toEqual([0, 1]); // the one replaceState is popTo's own
  });

  it('Back to a hidden-panel place names nothing', async () => {
    onBoard();
    renderApp();
    await pick(/^Board/);
    fireEvent.click(await screen.findByRole('button', { name: 'Side chat about Co1' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=board&chat=1'));
    await screen.findByRole('tab', { name: '💬 Chat: Co1' });
    const s = spies();
    popTo('/');
    await waitFor(() => expect(screen.queryByRole('tab', { name: '💬 Chat: Co1' })).toBeNull());
    await selected(/^Inbox/);
    await settle();
    expect(window.location.search).toBe('');
    expect(calls(s)).toEqual([0, 1]); // popTo's own replaceState
  });

  it('Back and Forward to a chat place show its panel again, writing nothing', async () => {
    onBoard();
    renderApp();
    await pick(/^Board/);
    fireEvent.click(await screen.findByRole('button', { name: 'Side chat about Co1' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=board&chat=1'));
    popTo('/?tab=board');
    await waitFor(() => expect(screen.queryByRole('tab', { name: '💬 Chat: Co1' })).toBeNull());
    const s = spies();
    popTo('/?tab=board&chat=2');
    expect(await screen.findByRole('tab', { name: '💬 Chat: Co2' })).toBeTruthy();
    popTo('/?tab=board&chat=1');
    expect(await screen.findByRole('tab', { name: '💬 Chat: Co1', selected: true })).toBeTruthy();
    await settle();
    expect(window.location.search).toBe('?tab=board&chat=1');
    expect(calls(s)).toEqual([0, 2]); // popTo's own replaceStates
  });

  it('a pushState that throws (Safari limit) still changes the screen, and the next change writes the URL', async () => {
    renderApp();
    await selected(/^Inbox/);
    const push = vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => { throw new DOMException('limit', 'SecurityError'); });
    await pick(/^Board/);
    await selected(/^Board/);
    expect(push).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('');
    await pick(/^Searches/);
    await waitFor(() => expect(window.location.search).toBe('?tab=searches'));
  });
  it('hash popstate then Board writes ?tab=board', async () => {
    renderApp();
    await selected(/^Inbox/);
    const s = spies();
    popQuiet('/#x');
    await settle();
    expect(calls(s)).toEqual([0, 0]); // the #x entry itself: nothing to write
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    expect(window.location.hash).toBe('#x');
    expect(calls(s)).toEqual([1, 0]);
  });

  it('leaving Settings drops the section', async () => {
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ ...JOBS, noProfile: true })));
    renderApp();
    await pick(/^Inbox/);
    await openProfileMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Integrations' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=settings&section=integrations'));
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    // Not through the menu, which names a section itself: the banner only switches the tab, so the reset on leaving is what shows Profile.
    fireEvent.click(await screen.findByRole('button', { name: 'Set up profile' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=settings&section=profile'));
  });

  it('Back into a Settings section shows it, and Back out of it resets the section', async () => {
    at('/?tab=settings&section=integrations');
    renderApp();
    await selected('Integrations');
    popTo('/?tab=board');
    await selected(/^Board/);
    popTo('/?tab=settings&section=apply');
    await selected('Apply for me');
    expect(window.location.search).toBe('?tab=settings&section=apply');
  });

  it('deep link through first run: finishing setup lands on the linked place', async () => {
    onBoard();
    at('/?tab=board&job=1');
    let done = false;
    server.use(
      http.get('*/api/health', () => HttpResponse.json({ ok: true, version: 't', commit: 't', shell: { apply: { queued: 0, running: false, paused: false } } })),
      http.get('*/api/setup', () => HttpResponse.json({ done })),
      http.post('*/api/setup/done', () => { done = true; return new HttpResponse(null, { status: 204 }); }),
      http.get('*/api/ai/auth', () => HttpResponse.json({ loggedIn: true, method: 'claude.ai' })),
      http.get('*/api/browser', () => HttpResponse.json({ installed: true, installing: false, percent: null, error: null })),
    );
    const s = spies();
    renderApp();
    const go = await screen.findByRole('button', { name: 'Go to Inbox' });
    await waitFor(() => expect(go.getAttribute('aria-disabled')).not.toBe('true'));
    expect(window.location.search).toBe('?tab=board&job=1'); // the setup page leaves the link alone
    fireEvent.click(go);
    await selected(/^Board/);
    await dialog();
    expect(window.location.search).toBe('?tab=board&job=1');
    expect(calls(s)).toEqual([0, 0]);
  });

  // The two share one file and run in order: the first leaves the address on ?tab=board, the second sees it reset by test/setup.ts.
  it('tests start at /: a test pushes ?tab=board', async () => {
    renderApp();
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
  });
  it('tests start at /: the next test sees location.search === \'\'', () => {
    expect(window.location.search).toBe('');
    expect(window.location.pathname).toBe('/');
  });
});

describe('deep links: apply-run links', () => {
  const ARUN = { id: 9, jobId: 2, company: 'Co2', title: 'Engineer', score: 7, state: 'waiting', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: AT, endedAt: null, jobBack: false };
  const err = () => vi.spyOn(toast, 'error');
  const NOT_HERE = "The apply run in this link isn't here any more";
  const COULDNT = "Couldn't load the apply run";

  it('run link opens the run with no history entry', async () => {
    const go = hold(7);
    at('/?run=7');
    const len = window.history.length;
    const s = spies();
    renderApp();
    await selected(/^Inbox/);
    await settle();
    expect(window.location.search).toBe('?run=7');
    expect(applyTab('Co1')).toBeNull(); // still loading
    go();
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    await settle();
    expect(window.location.search).toBe('?run=7');
    expect(calls(s)).toEqual([0, 0]);
    expect(window.history.length).toBe(len);
  });

  it('a run link to a missing run is dropped by one replace, with a toast', async () => {
    const t = err();
    at('/?run=404');
    const len = window.history.length;
    const s = spies();
    renderApp();
    await waitFor(() => expect(t).toHaveBeenCalledWith(NOT_HERE));
    await settle();
    expect(window.location.search).toBe('');
    expect(calls(s)).toEqual([0, 1]);
    expect(window.history.length).toBe(len);
    expect(t).toHaveBeenCalledTimes(1);
  });

  it('a path that starts with //: dropping a missing run link still replaces the address, on this origin', async () => {
    err();
    weird('?run=404');
    const s = spies();
    renderApp();
    await waitFor(() => expect(window.location.search).toBe(''));
    await settle();
    for (const url of [...s.rep.mock.calls, ...s.push.mock.calls].map((c) => c[2] as string)) expect(new URL(url, window.location.href).origin).toBe(window.location.origin); // what the app wrote, wherever it resolves
    expect(calls(s)).toEqual([0, 1]);
    expect(window.location.pathname).toBe('//evil.test/x');
    expect(window.location.origin).toBe('http://localhost:3000');
  });

  it('a failed run link keeps the #hash of the address', async () => {
    at('/?run=404#frag');
    renderApp();
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(window.location.hash).toBe('#frag');
  });

  it('opening a run from Applying pushes ?tab=applying&run=<id>', async () => {
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: ARUN, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })));
    renderApp();
    await pick(/^Applying/);
    const show = await screen.findByRole('button', { name: 'Show' });
    const s = spies();
    fireEvent.click(show);
    await waitFor(() => expect(window.location.search).toBe('?tab=applying&run=9'));
    expect(calls(s)).toEqual([1, 0]);
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co2', selected: true })).toBeTruthy();
  });

  it('Back to ?run=8 (fetched after) writes nothing', async () => {
    renderApp();
    await selected(/^Inbox/);
    const go = hold(8);
    const s = spies();
    popQuiet('/?run=8');
    await settle();
    expect(calls(s)).toEqual([0, 0]);
    expect(window.location.search).toBe('?run=8');
    go();
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co2', selected: true })).toBeTruthy();
    await settle();
    expect(window.location.search).toBe('?run=8');
    expect(calls(s)).toEqual([0, 0]);
  });

  it('Back to ?run=404 writes exactly one replace, to /', async () => {
    const t = err();
    renderApp();
    await selected(/^Inbox/);
    const s = spies();
    popQuiet('/?run=404');
    await waitFor(() => expect(window.location.search).toBe(''));
    await settle();
    expect(calls(s)).toEqual([0, 1]);
    expect(t).toHaveBeenCalledWith(NOT_HERE);
    expect(applyTab('Co2')).toBeNull();
  });

  it('a link whose run answers after the URL has left it does not open (the loader checks the address)', async () => {
    const go = hold(7);
    at('/?run=7');
    renderApp();
    await selected(/^Inbox/);
    History.prototype.replaceState.call(window.history, null, '', '/?tab=board'); // the address moved on; no popstate has been handled yet
    go();
    await settle();
    expect(applyTab('Co1')).toBeNull();
  });

  it('I10a: Back to / while ?run=7 loads, release: the panel stays closed', async () => {
    const go = hold(7);
    at('/?run=7');
    const s = spies();
    renderApp();
    await selected(/^Inbox/);
    popQuiet('/');
    go();
    await settle();
    expect(applyTab('Co1')).toBeNull();
    expect(window.location.search).toBe('');
    expect(calls(s)).toEqual([0, 0]);
  });

  it('I10b: opening a side chat while ?run=7 loads, release: the chat stays active', async () => {
    const go = hold(7);
    at('/?job=1&run=7');
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: /^Ask about / }));
    await waitFor(() => expect(window.location.search).toBe('?job=1&chat=1'));
    go();
    await settle();
    expect(await screen.findByRole('tab', { name: '💬 Chat: Co1', selected: true })).toBeTruthy();
    expect(applyTab('Co1')).toBeNull();
    expect(window.location.search).toBe('?job=1&chat=1');
  });

  it('I10c: Board while ?run=7 loads is one push to ?tab=board&run=7, then the run opens', async () => {
    const go = hold(7);
    at('/?run=7');
    renderApp();
    await selected(/^Inbox/);
    const s = spies();
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board&run=7'));
    go();
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    await settle();
    expect(window.location.search).toBe('?tab=board&run=7');
    expect(calls(s)).toEqual([1, 0]);
  });

  describe('I10d: a floating run, then Back to ?run=7 loading', () => {
    const floating = async () => {
      server.use(http.get('*/api/apply', () => HttpResponse.json({ now: ARUN, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })));
      renderApp();
      await pick(/^Applying/);
      fireEvent.click(await screen.findByRole('button', { name: 'Show' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Pop out' }));
      const dock = await screen.findByRole('dialog', { name: 'Apply for me, floating' });
      expect(dock.hasAttribute('data-floating-run')).toBe(true); // what the message bar keeps clear of
      await waitFor(() => expect(window.location.search).toBe('?tab=applying'));
      const go = hold(7);
      popQuiet('/?tab=applying&run=7');
      expect(window.location.search).toBe('?tab=applying&run=7');
      return { go, dock };
    };
    it('Back to panel: the floating run shows, run 7 never opens', async () => {
      const { go } = await floating();
      fireEvent.click(await screen.findByRole('button', { name: 'Back to panel' }));
      await waitFor(() => expect(window.location.search).toBe('?tab=applying&run=9'));
      go();
      await settle();
      expect(await screen.findByRole('tab', { name: '🌐 Apply: Co2', selected: true })).toBeTruthy();
      expect(applyTab('Co1')).toBeNull();
      expect(window.location.search).toBe('?tab=applying&run=9');
    });
    it('close: nothing opens, the URL has no run', async () => {
      const { go, dock } = await floating();
      fireEvent.click(within(dock).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(window.location.search).toBe('?tab=applying'));
      go();
      await settle();
      expect(applyTab('Co1')).toBeNull();
      expect(window.location.search).toBe('?tab=applying');
    });
  });

  it('opening a run by hand while a link loads cancels the link', async () => {
    const go = hold(7);
    at('/?tab=applying&run=7');
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: ARUN, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })));
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Show' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=applying&run=9'));
    go();
    await settle();
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co2', selected: true })).toBeTruthy();
    expect(applyTab('Co1')).toBeNull();
    expect(window.location.search).toBe('?tab=applying&run=9');
  });

  it('below 900 px, a link out of the panel (Manage in Settings → AI tools) cancels the link and floats the panel away', async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q.includes('max-width: 900px') })) as never;
    server.use(http.get('*/api/ai-tools', () => HttpResponse.json({ message: 'no' }, { status: 500 })));
    try {
      at('/?chat=1');
      renderApp();
      await screen.findByRole('tab', { name: '💬 Chat: Co1' });
      const go = hold(7);
      popQuiet('/?run=7');
      // The pending link hides the panel; its controls are still there.
      const contexts = await screen.findByRole('button', { name: /contexts available/, hidden: true });
      if (contexts.getAttribute('aria-expanded') !== 'true') fireEvent.click(contexts);
      fireEvent.click(await screen.findByRole('button', { name: 'Manage in Settings → AI tools', hidden: true }));
      await waitFor(() => expect(window.location.search).toBe('?tab=settings&section=ai-tools'));
      go();
      await settle();
      expect(applyTab('Co1')).toBeNull();
      expect(window.location.search).toBe('?tab=settings&section=ai-tools');
    } finally { window.matchMedia = real; }
  });

  it('closing the side panel while a link loads cancels the link', async () => {
    at('/?chat=1');
    renderApp();
    await screen.findByRole('tab', { name: '💬 Chat: Co1' });
    const go = hold(7);
    popQuiet('/?run=7');
    // The panel is hidden by the pending link, but its controls are still there.
    fireEvent.click(screen.getByRole('button', { name: 'Close the side panel', hidden: true }));
    await waitFor(() => expect(window.location.search).toBe(''));
    go();
    await settle();
    expect(applyTab('Co1')).toBeNull();
    expect(window.location.search).toBe('');
  });

  describe('I13: the URL and the screen name the same panel item', () => {
    const fails = async (id: number, status: number, text: string) => {
      const t = err();
      at('/?chat=1');
      renderApp();
      await screen.findByRole('tab', { name: '💬 Chat: Co1' });
      const go = hold(id, status);
      const s = spies();
      popQuiet(`/?run=${id}`);
      await settle();
      expect(chatTab('Co1')).toBeNull(); // the panel is hidden while the link loads
      expect(window.location.search).toBe(`?run=${id}`);
      go();
      expect(await screen.findByRole('tab', { name: '💬 Chat: Co1', selected: true })).toBeTruthy();
      await waitFor(() => expect(window.location.search).toBe('?chat=1'));
      await settle();
      expect(calls(s)).toEqual([0, 1]);
      expect(t).toHaveBeenCalledWith(text);
      expect(t).toHaveBeenCalledTimes(1);
    };
    it('503: the chat panel is shown again, one replace, "Couldn\'t load"', () => fails(8, 503, COULDNT));
    it('404: the chat panel is shown again, one replace, "isn\'t here any more"', () => fails(8, 404, NOT_HERE));

    it('a panel that was already hidden stays hidden when the link fails', async () => {
      at('/?chat=1');
      renderApp();
      await screen.findByRole('tab', { name: '💬 Chat: Co1' });
      popQuiet('/'); // Back hides the panel
      await waitFor(() => expect(chatTab('Co1')).toBeNull());
      const s = spies();
      popQuiet('/?run=404');
      await waitFor(() => expect(window.location.search).toBe(''));
      await settle();
      expect(chatTab('Co1')).toBeNull();
      expect(calls(s)).toEqual([0, 1]);
    });

    it('a second Back to another run while the first loads keeps what the panel was before', async () => {
      at('/?chat=1');
      renderApp();
      await screen.findByRole('tab', { name: '💬 Chat: Co1' });
      hold(8);
      popQuiet('/?run=8');
      popQuiet('/?run=404');
      await waitFor(() => expect(window.location.search).toBe('?chat=1'));
      expect(await screen.findByRole('tab', { name: '💬 Chat: Co1', selected: true })).toBeTruthy();
    });

    it('a failed link retried by Back/Forward opens once the run answers', async () => {
      const t = err();
      renderApp();
      await selected(/^Inbox/);
      const go = hold(8, 503);
      popQuiet('/?run=8');
      go();
      await waitFor(() => expect(t).toHaveBeenCalledWith(COULDNT));
      await waitFor(() => expect(window.location.search).toBe(''));
      gates.clear();
      popQuiet('/?run=8');
      expect(await screen.findByRole('tab', { name: '🌐 Apply: Co2', selected: true })).toBeTruthy();
      expect(t).toHaveBeenCalledTimes(1);
      expect(window.location.search).toBe('?run=8');
    });
  });

  describe('Board after each popstate arm names that arm\'s panel part (a stale link would add run=7)', () => {
    const pending = async () => { hold(7); at('/?run=7'); renderApp(); await selected(/^Inbox/); await settle(); };
    it('to a chat', async () => {
      await pending();
      popQuiet('/?chat=1');
      expect(await screen.findByRole('tab', { name: '💬 Chat: Co1', selected: true })).toBeTruthy();
      await pick(/^Board/);
      await waitFor(() => expect(window.location.search).toBe('?tab=board&chat=1'));
    });
    it('to a run already in the panel', async () => {
      await pending();
      popQuiet('/?run=8');
      expect(await screen.findByRole('tab', { name: '🌐 Apply: Co2', selected: true })).toBeTruthy();
      popQuiet('/?run=7'); // held again: a new link
      await settle();
      popQuiet('/?run=8'); // 8 is in the panel: reuse it, drop the link to 7
      expect(await screen.findByRole('tab', { name: '🌐 Apply: Co2', selected: true })).toBeTruthy();
      await pick(/^Board/);
      await waitFor(() => expect(window.location.search).toBe('?tab=board&run=8'));
    });
    it('to /', async () => {
      await pending();
      popQuiet('/');
      await pick(/^Board/);
      await waitFor(() => expect(window.location.search).toBe('?tab=board'));
      await settle();
      expect(window.location.search).toBe('?tab=board');
    });
  });

  it('Back to a run already in the panel reuses its tab without waiting for a fetch', async () => {
    at('/?run=8');
    const qc = testQueryClient();
    renderApp(qc);
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co2', selected: true })).toBeTruthy();
    popQuiet('/');
    await waitFor(() => expect(applyTab('Co2')).toBeNull());
    qc.removeQueries({ queryKey: ['apply', 'runs', 8] }); // nothing cached: only a fetch could open it
    hold(8); // a fetch for the link would now stall it
    const s = spies();
    popQuiet('/?run=8');
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co2', selected: true })).toBeTruthy();
    expect(window.location.search).toBe('?run=8');
    expect(calls(s)).toEqual([0, 0]);
  });
});

// Labs: while Apply for me is off, the Applying tab, the Apply section and a run link fall back by replace; a run waiting at
// "Did it go through?" keeps its tab and link. Decided only once the apply read has answered.
describe('deep links while Apply for me is off', () => {
  const sum = (enabled: boolean, confirm: number[] = []) => ({ now: null, queue: [], finished: confirm.map((id) => ({ ...runBody(id), state: 'confirm', jobBack: false })), paused: false, enabled, needsYou: confirm.length });
  // Not seeded as on: the first render is the read still loading.
  const renderOff = () => renderApp(testQueryClient(false));
  const applyIs = (enabled: boolean, confirm: number[] = []) => server.use(http.get('*/api/apply', () => HttpResponse.json(sum(enabled, confirm))));

  it('off: ?tab=applying&run=7 lands on the Inbox and the address is replaced, not pushed', async () => {
    applyIs(false);
    at('/?tab=applying&run=7');
    const s = spies();
    renderOff();
    await selected(/^Inbox/);
    await waitFor(() => expect(window.location.search).toBe(''));
    await settle();
    expect(calls(s)).toEqual([0, 1]);
    expect(applyTab('Co1')).toBeNull();
  });
  it('off: section=apply becomes section=profile by replace', async () => {
    applyIs(false);
    at('/?tab=settings&section=apply');
    const s = spies();
    renderOff();
    await waitFor(() => expect(window.location.search).toBe('?tab=settings&section=profile'));
    await settle();
    expect(calls(s)).toEqual([0, 1]);
  });
  it('off: a run link alone is dropped by replace and no tab piles up for when the switch comes on', async () => {
    applyIs(false);
    at('/?run=7');
    const s = spies();
    const qc = testQueryClient(false);
    renderApp(qc);
    await waitFor(() => expect(window.location.search).toBe(''));
    await settle();
    expect(calls(s)).toEqual([0, 1]);
    applyIs(true);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await settle();
    expect(applyTab('Co1')).toBeNull();
  });
  it('on: the same links are left as they are', async () => {
    at('/?tab=applying&run=7');
    const s = spies();
    renderApp();
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    await settle();
    expect(window.location.search).toBe('?tab=applying&run=7');
    expect(calls(s)).toEqual([0, 0]);
    expect(await selected(/^Applying/)).toBeTruthy();
  });
  it('on: section=apply stays', async () => {
    at('/?tab=settings&section=apply');
    const s = spies();
    renderApp();
    await settle();
    expect(window.location.search).toBe('?tab=settings&section=apply');
    expect(calls(s)).toEqual([0, 0]);
  });
  it('off with a run at "Did it go through?": the Applying tab and that run stay', async () => {
    applyIs(false, [7]);
    at('/?tab=applying&run=7');
    const s = spies();
    renderOff();
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    await settle();
    expect(window.location.search).toBe('?tab=applying&run=7');
    expect(calls(s)).toEqual([0, 0]);
    expect(await selected(/^Applying/)).toBeTruthy();
  });
  it('off with a confirm run 7: a link to run 8 is dropped, the tab stays', async () => {
    applyIs(false, [7]);
    at('/?tab=applying&run=8');
    renderOff();
    const s = spies();
    await waitFor(() => expect(window.location.search).toBe('?tab=applying'));
    expect(await selected(/^Applying/)).toBeTruthy();
    expect(applyTab('Co2')).toBeNull();
    expect(calls(s)).toEqual([0, 1]);
  });
  it('while the apply read loads the address is untouched, then judged when it lands', async () => {
    let go!: () => void;
    const gate = new Promise<void>((r) => { go = r; });
    server.use(http.get('*/api/apply', async () => { await gate; return HttpResponse.json(sum(false)); }));
    at('/?tab=applying&run=7');
    const s = spies();
    renderOff();
    await settle();
    expect(window.location.search).toBe('?tab=applying&run=7');
    expect(calls(s)).toEqual([0, 0]);
    go();
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(calls(s)).toEqual([0, 1]);
  });
  it('loading with the switch on keeps the link and opens the run', async () => {
    let go!: () => void;
    const gate = new Promise<void>((r) => { go = r; });
    server.use(http.get('*/api/apply', async () => { await gate; return HttpResponse.json(sum(true)); }));
    at('/?tab=applying&run=7');
    renderOff();
    await settle();
    expect(window.location.search).toBe('?tab=applying&run=7');
    go();
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    expect(window.location.search).toBe('?tab=applying&run=7');
  });
  it('turning the switch off on such a place cleans the address by replace', async () => {
    at('/?tab=applying&run=7');
    const qc = testQueryClient();
    renderApp(qc);
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    const s = spies();
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await waitFor(() => expect(window.location.search).toBe(''));
    await settle();
    expect(calls(s)).toEqual([0, 1]);
  });
  it('turning the switch off on section=apply cleans it by replace', async () => {
    at('/?tab=settings&section=apply');
    const qc = testQueryClient();
    renderApp(qc);
    await settle();
    const s = spies();
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await waitFor(() => expect(window.location.search).toBe('?tab=settings&section=profile'));
    await settle();
    expect(calls(s)).toEqual([0, 1]);
  });

  // A failed read is not "off": the links are kept, and a later good read judges them.
  it('a failed apply read leaves ?tab=applying&run=7 alone, and a later "on" read opens the run', async () => {
    server.use(http.get('*/api/apply', () => HttpResponse.json({ message: 'down' }, { status: 503 })));
    at('/?tab=applying&run=7');
    const s = spies();
    const qc = testQueryClient(false);
    renderApp(qc);
    await settle();
    await settle();
    expect(window.location.search).toBe('?tab=applying&run=7');
    expect(calls(s)).toEqual([0, 0]);
    applyIs(true);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    expect(window.location.search).toBe('?tab=applying&run=7');
  });
  it('a failed apply read leaves section=apply alone', async () => {
    server.use(http.get('*/api/apply', () => HttpResponse.json({ message: 'down' }, { status: 503 })));
    at('/?tab=settings&section=apply');
    renderApp(testQueryClient(false));
    await settle();
    await settle();
    expect(window.location.search).toBe('?tab=settings&section=apply');
  });
  it('off with a hidden run tab active: the next navigations push, one entry each', async () => {
    at('/?run=7');
    const qc = testQueryClient();
    renderApp(qc);
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await waitFor(() => expect(window.location.search).toBe(''));
    await settle();
    const s = spies();
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    expect(calls(s)).toEqual([1, 0]);
    await pick(/^Inbox/);
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(calls(s)).toEqual([2, 0]);
    // The switch coming back on does not bring the old run back, nor write by itself.
    applyIs(true);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await settle();
    expect(applyTab('Co1')).toBeNull();
    expect(window.location.search).toBe('');
    expect(calls(s)).toEqual([2, 0]);
  });
  it('off: Forward onto a run whose tab is still in the panel is cleaned by replace and shows no panel', async () => {
    at('/?run=7');
    const qc = testQueryClient();
    renderApp(qc);
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    popQuiet('/'); // Back: the panel hides, its tab is kept
    await settle();
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await settle();
    const s = spies();
    act(() => { History.prototype.pushState.call(window.history, null, '', '/?run=7'); dispatchEvent(new PopStateEvent('popstate')); });
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(calls(s)).toEqual([0, 1]);
    expect(applyTab('Co1')).toBeNull();
    expect(document.querySelector('header')?.parentElement?.className).not.toContain('max-[900px]:hidden');
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    expect(calls(s)).toEqual([1, 1]);
  });
  it('off: Back/Forward onto ?tab=applying, ?run=8 or section=apply is cleaned by replace', async () => {
    const qc = testQueryClient();
    renderApp(qc);
    await selected(/^Inbox/);
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await settle();
    const s = spies();
    act(() => { History.prototype.pushState.call(window.history, null, '', '/?tab=applying'); dispatchEvent(new PopStateEvent('popstate')); });
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(calls(s)).toEqual([0, 1]);
    act(() => { History.prototype.pushState.call(window.history, null, '', '/?run=8'); dispatchEvent(new PopStateEvent('popstate')); });
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(calls(s)).toEqual([0, 2]);
    act(() => { History.prototype.pushState.call(window.history, null, '', '/?tab=settings&section=apply'); dispatchEvent(new PopStateEvent('popstate')); });
    await waitFor(() => expect(window.location.search).toBe('?tab=settings&section=profile'));
    expect(calls(s)).toEqual([0, 3]);
  });
  it('the last confirm run answered while on ?tab=applying&run=7: replaced away, then navigation pushes', async () => {
    applyIs(false, [7]);
    at('/?tab=applying&run=7');
    const qc = testQueryClient(false);
    renderApp(qc);
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    const s = spies();
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(calls(s)).toEqual([0, 1]);
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    expect(calls(s)).toEqual([1, 1]);
  });

  it('off with a chat tab and a hidden run tab active: the address names the chat shown, and turning on writes nothing', async () => {
    at('/?chat=2');
    const qc = testQueryClient();
    renderApp(qc);
    await screen.findByRole('tab', { name: '💬 Chat: Co2' });
    popQuiet('/?run=7');
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    const s = spies();
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await waitFor(() => expect(window.location.search).toBe('?chat=2'));
    await settle();
    expect(calls(s)).toEqual([0, 1]);
    expect(applyTab('Co1')).toBeNull();
    expect(await screen.findByRole('tab', { name: '💬 Chat: Co2', selected: true })).toBeTruthy();
    applyIs(true);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await settle();
    expect(window.location.search).toBe('?chat=2');
    expect(calls(s)).toEqual([0, 1]);
    expect(await screen.findByRole('tab', { name: '💬 Chat: Co2', selected: true })).toBeTruthy();
  });
  it('a floating run hidden by the switch stays closed when it comes back on', async () => {
    const open = (enabled: boolean) => server.use(http.get('*/api/apply', () => HttpResponse.json({ now: enabled ? { ...runBody(9), state: 'waiting', endedAt: null, jobId: 2 } : null, queue: [], finished: enabled ? [] : [{ ...runBody(9), jobId: 2 }], paused: false, enabled, needsYou: 0 })));
    open(true);
    const qc = testQueryClient();
    renderApp(qc);
    await pick(/^Applying/);
    fireEvent.click(await screen.findByRole('button', { name: 'Show' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pop out' }));
    await screen.findByRole('dialog', { name: 'Apply for me, floating' });
    open(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Apply for me, floating' })).toBeNull());
    open(true);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await settle();
    expect(screen.queryByRole('dialog', { name: 'Apply for me, floating' })).toBeNull();
  });

  it('off, chat shown: Back onto a run that is not shown replaces, so Forward is kept', async () => {
    at('/?chat=2');
    const qc = testQueryClient();
    renderApp(qc);
    await screen.findByRole('tab', { name: '💬 Chat: Co2', selected: true });
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await settle();
    const s = spies();
    popQuiet('/?run=8');
    await settle();
    expect({ q: window.location.search, c: calls(s) }).toEqual({ q: '?chat=2', c: [0, 1] });
  });
  it('off then on: a run tab hidden in the strip does not come back', async () => {
    at('/?chat=2');
    const qc = testQueryClient();
    renderApp(qc);
    await screen.findByRole('tab', { name: '💬 Chat: Co2' });
    popQuiet('/?run=7');
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await waitFor(() => expect(window.location.search).toBe('?chat=2'));
    applyIs(true);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await settle();
    expect(applyTab('Co1')).toBeNull();
    expect(window.location.search).toBe('?chat=2');
  });
  it('off with only a hidden run tab, a chat opened, then on: the old run does not appear beside it', async () => {
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ ...JOBS, jobs: [{ ...job(1), status: 'applied' }, { ...job(2), status: 'applied' }] })));
    at('/?run=7');
    const qc = testQueryClient();
    renderApp(qc);
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await waitFor(() => expect(window.location.search).toBe(''));
    await pick(/^Board/);
    fireEvent.click(await screen.findByRole('button', { name: 'Side chat about Co2' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=board&chat=2'));
    const s = spies();
    applyIs(true);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await settle();
    expect(applyTab('Co1')).toBeNull();
    expect(calls(s)).toEqual([0, 0]);
  });
  it('off, chat shown, a run tab hidden in the panel: Back onto that run is one replace to the chat', async () => {
    at('/?chat=2');
    const qc = testQueryClient();
    renderApp(qc);
    await screen.findByRole('tab', { name: '💬 Chat: Co2' });
    popQuiet('/?run=7');
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    popQuiet('/?chat=2');
    await screen.findByRole('tab', { name: '💬 Chat: Co2', selected: true });
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await settle();
    const s = spies();
    popQuiet('/?run=7');
    await settle();
    expect({ q: window.location.search, c: calls(s), co1: !!applyTab('Co1') }).toEqual({ q: '?chat=2', c: [0, 1], co1: false });
  });
  it('a run link that lands off while the chat panel waits: the chat shows again at its own address', async () => {
    let go!: () => void;
    const gate = new Promise<void>((r) => { go = r; });
    at('/?chat=2');
    const qc = testQueryClient();
    renderApp(qc);
    await screen.findByRole('tab', { name: '💬 Chat: Co2', selected: true });
    server.use(http.get('*/api/apply', async () => { await gate; return HttpResponse.json(sum(false)); }));
    await act(() => { qc.removeQueries({ queryKey: ['apply'] }); return Promise.resolve(); });
    popQuiet('/?run=8');
    await settle();
    expect(window.location.search).toBe('?run=8');
    go();
    await waitFor(() => expect(window.location.search).toBe('?chat=2'));
    expect(await screen.findByRole('tab', { name: '💬 Chat: Co2', selected: true })).toBeTruthy();
  });
  it('a Back onto a run link while the apply read loads (on) still opens the run', async () => {
    let go!: () => void;
    const gate = new Promise<void>((r) => { go = r; });
    server.use(http.get('*/api/apply', async () => { await gate; return HttpResponse.json(sum(true)); }));
    renderApp(testQueryClient(false));
    await selected(/^Inbox/);
    popQuiet('/?run=7');
    await settle();
    expect(window.location.search).toBe('?run=7');
    go();
    expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true })).toBeTruthy();
    expect(window.location.search).toBe('?run=7');
  });
  it('off with two shown tabs and a hidden run active: one replace, no push, to the tab the panel lands on', async () => {
    at('/?chat=2');
    const qc = testQueryClient();
    renderApp(qc);
    await screen.findByRole('tab', { name: '💬 Chat: Co2' });
    popQuiet('/?run=7');
    await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true });
    popQuiet('/?chat=1');
    await screen.findByRole('tab', { name: '💬 Chat: Co1', selected: true });
    popQuiet('/?run=7');
    await screen.findByRole('tab', { name: '🌐 Apply: Co1', selected: true });
    const s = spies();
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await waitFor(() => expect(window.location.search).toBe('?chat=1'));
    await settle();
    expect(calls(s)).toEqual([0, 1]);
    expect(await screen.findByRole('tab', { name: '💬 Chat: Co1', selected: true })).toBeTruthy();
  });
});
