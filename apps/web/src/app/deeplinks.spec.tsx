import { StrictMode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import type { JobSummary } from '@jh/shared';
import { detail, noLearning, openProfileMenu, skillsData, testQueryClient } from '../test/fixtures';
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
  http.get('*/api/skills', () => HttpResponse.json(skillsData())),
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
const pickPage = async (name: RegExp) => fireEvent.click(await screen.findByRole('button', { name }));
/** The Settings page shown: its row in the list is the current one. */
const onPage = (name: RegExp) => waitFor(() => expect(screen.getByRole('button', { name, hidden: true }).getAttribute('aria-current')).toBe('page'));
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
/** The run open on the Applying page, by its company; the chat beside the job, by its heading. */
const applyRun = (co: string) => screen.queryByText(co, { selector: '[data-run-company]' });
const findRun = (co: string) => screen.findByText(co, { selector: '[data-run-company]' });
const chatOf = (co: string) => screen.queryByRole('heading', { name: new RegExp(`^Ask about ${co}`), hidden: true });
const findChat = (co: string) => screen.findByRole('heading', { name: new RegExp(`^Ask about ${co}`), hidden: true });

describe('deep links: tab, section, job and chat in the URL', () => {
  it('clicking Board pushes ?tab=board', async () => {
    renderApp();
    await selected(/^Inbox/);
    const s = spies();
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    expect(calls(s)).toEqual([1, 0]);
  });

  it('avatar → Settings pushes ?tab=settings&section=profile, then picking Application answers replaces with ?tab=settings&section=apply', async () => {
    renderApp();
    await selected(/^Inbox/);
    const s = spies();
    await openProfileMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Profile & settings' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=settings&section=list'));
    expect(calls(s)).toEqual([1, 0]);
    await pickPage(/^Application answers/);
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

  it('a chat link to a job that is not there shows the notice in the chat; its Close closes the chat and the address loses ?chat=', async () => {
    server.use(http.get('*/api/jobs/:id', () => HttpResponse.json({ message: 'no' }, { status: 404 })), http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ message: 'no' }, { status: 404 })));
    at('/?chat=9');
    renderApp();
    const chat = await screen.findByRole('region', { name: 'Chat' });
    expect(await within(chat).findByRole('heading', { name: "This job isn't here any more" })).toBeTruthy();
    expect(within(chat).getByText('Job #9')).toBeTruthy();
    expect(window.location.search).toBe('?job=9&chat=9');
    // One notice, one button.
    expect(screen.getAllByRole('heading', { name: "This job isn't here any more" })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Back to Inbox' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Close/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Chat' })).toBeNull());
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(screen.queryByText("This job isn't here any more")).toBeNull();
  });

  it("opening a job's side chat pushes ?chat=<id>", async () => {
    at('/?job=1');
    renderApp();
    const chat = within(await dialog()).findByRole('button', { name: /^Ask about / });
    const s = spies();
    fireEvent.click(await chat);
    await waitFor(() => expect(window.location.search).toBe('?job=1&chat=1'));
    expect(calls(s)).toEqual([1, 0]);
    expect(await findChat('Co1')).toBeTruthy();
  });

  it('closing a chat takes its entry out of the way of Back: the job stays, and Back leaves it', async () => {
    at('/?job=1');
    renderApp();
    fireEvent.click(await within(await dialog()).findByRole('button', { name: /^Ask about / }));
    await waitFor(() => expect(window.location.search).toBe('?job=1&chat=1'));
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => popTo('/?job=1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Hide chat' }));
    await waitFor(() => expect(window.location.search).toBe('?job=1'));
    expect(back).toHaveBeenCalledTimes(1);
    expect(chatOf('Co1')).toBeNull();
  });

  it('closing the job closes its chat with it: the next job opens without one', async () => {
    onBoard();
    at('/?tab=board&job=1&chat=1');
    renderApp();
    await findChat('Co1');
    fireEvent.click(within(await dialog()).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(chatOf('Co1')).toBeNull());
    await openJob(1);
    await dialog();
    await settle();
    expect(chatOf('Co1')).toBeNull();
    expect(window.location.search).toBe('?tab=board&job=1');
  });

  it('the chat follows the job, in place of its entry', async () => {
    at('/?job=1&chat=1');
    renderApp();
    await findChat('Co1');
    const s = spies();
    await openJob(2);
    await findChat('Co2');
    await waitFor(() => expect(window.location.search).toBe('?job=2&chat=2'));
    expect(calls(s)).toEqual([0, 1]);
    expect(chatOf('Co1')).toBeNull();
  });

  it('a link to a chat alone opens its job with the chat beside it', async () => {
    at('/?chat=2');
    const s = spies();
    renderApp();
    await findChat('Co2');
    await waitFor(() => expect(window.location.search).toBe('?job=2&chat=2'));
    expect(calls(s)).toEqual([0, 1]);
  });

  it('reload restores the whole place without a history entry', async () => {
    onBoard();
    at('/?tab=board&job=1&chat=1');
    const s = spies();
    renderApp();
    await selected(/^Board/);
    await dialog();
    expect(await findChat('Co1')).toBeTruthy();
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

  it('Back to a place with no chat closes it and writes nothing', async () => {
    onBoard();
    renderApp();
    await pick(/^Board/);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask about Co1' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=board&job=1&chat=1'));
    await findChat('Co1');
    const s = spies();
    popTo('/');
    await waitFor(() => expect(chatOf('Co1')).toBeNull());
    await selected(/^Inbox/);
    await settle();
    expect(window.location.search).toBe('');
    expect(calls(s)).toEqual([0, 1]); // popTo's own replaceState
  });

  it('Back and Forward to a chat place show the chat again, writing nothing', async () => {
    onBoard();
    renderApp();
    await pick(/^Board/);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask about Co1' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=board&job=1&chat=1'));
    popTo('/?tab=board');
    await waitFor(() => expect(chatOf('Co1')).toBeNull());
    const s = spies();
    popTo('/?job=2&chat=2');
    expect(await findChat('Co2')).toBeTruthy();
    popTo('/?tab=board&job=1&chat=1');
    expect(await findChat('Co1')).toBeTruthy();
    await settle();
    expect(window.location.search).toBe('?tab=board&job=1&chat=1');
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
    fireEvent.click(screen.getByRole('menuitem', { name: 'Accounts' }));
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
    await onPage(/^Accounts/);
    popTo('/?tab=board');
    await selected(/^Board/);
    popTo('/?tab=settings&section=apply');
    await onPage(/^Application answers/);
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

  it('run link opens the Applying page on the run with no history entry', async () => {
    const go = hold(7);
    at('/?tab=applying&run=7');
    const len = window.history.length;
    const s = spies();
    renderApp();
    await selected(/^Applying/);
    await settle();
    expect(window.location.search).toBe('?tab=applying&run=7');
    expect(applyRun('Co1')).toBeNull(); // still loading
    go();
    expect(await findRun('Co1')).toBeTruthy();
    expect(window.location.search).toBe('?tab=applying&run=7');
    expect(calls(s)).toEqual([0, 0]);
    expect(window.history.length).toBe(len);
  });

  it('a run address written without its tab is completed by one replace', async () => {
    at('/?run=7');
    const s = spies();
    renderApp();
    await findRun('Co1');
    expect(window.location.search).toBe('?tab=applying&run=7');
    expect(calls(s)).toEqual([0, 1]);
  });

  it('a run link to a missing run is dropped by one replace, with a toast', async () => {
    const t = err();
    at('/?tab=applying&run=404');
    const len = window.history.length;
    const s = spies();
    renderApp();
    await waitFor(() => expect(t).toHaveBeenCalledWith(NOT_HERE));
    await settle();
    expect(window.location.search).toBe('?tab=applying');
    expect(calls(s)).toEqual([0, 1]);
    expect(window.history.length).toBe(len);
    expect(t).toHaveBeenCalledTimes(1);
  });

  it('a path that starts with //: dropping a missing run link still replaces the address, on this origin', async () => {
    err();
    weird('?tab=applying&run=404');
    const s = spies();
    renderApp();
    await waitFor(() => expect(window.location.search).toBe('?tab=applying'));
    await settle();
    for (const url of [...s.rep.mock.calls, ...s.push.mock.calls].map((c) => c[2] as string)) expect(new URL(url, window.location.href).origin).toBe(window.location.origin); // what the app wrote, wherever it resolves
    expect(calls(s)).toEqual([0, 1]);
    expect(window.location.pathname).toBe('//evil.test/x');
    expect(window.location.origin).toBe('http://localhost:3000');
  });

  it('a failed run link keeps the #hash of the address', async () => {
    at('/?tab=applying&run=404#frag');
    renderApp();
    await waitFor(() => expect(window.location.search).toBe('?tab=applying'));
    expect(window.location.hash).toBe('#frag');
  });

  it('opening a run from Applying pushes ?tab=applying&run=<id>', async () => {
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [{ ...ARUN, state: 'closed', reason: 'crash' }], paused: false, enabled: true, needsYou: 0 })));
    renderApp();
    await pick(/^Applying/);
    const show = await screen.findByRole('button', { name: /Co\d\s*Engineer/ });
    const s = spies();
    fireEvent.click(show);
    await waitFor(() => expect(window.location.search).toBe('?tab=applying&run=9'));
    expect(calls(s)).toEqual([1, 0]);
    expect(await findRun('Co2')).toBeTruthy();
  });

  // With room for both, arriving shows the run that is Now; it is no place to go Back to, and closing it keeps it closed.
  it('arriving on Applying shows the Now run by one replace after the tab\'s push; closed, it stays closed', async () => {
    let paused = false;
    server.use(
      http.get('*/api/apply', () => HttpResponse.json({ now: ARUN, queue: [], finished: [], paused, enabled: true, needsYou: 0 })),
      http.post('*/api/apply/pause', () => { paused = true; return new HttpResponse(null, { status: 204 }); }),
    );
    renderApp();
    await selected(/^Inbox/);
    const s = spies();
    await pick(/^Applying/);
    expect(await findRun('Co2')).toBeTruthy();
    await waitFor(() => expect(window.location.search).toBe('?tab=applying&run=9'));
    expect(calls(s)).toEqual([1, 1]);
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Apply for me' })).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=applying'));
    // The list reads again, changed: the run the person closed does not come back.
    fireEvent.click(screen.getByRole('button', { name: 'Pause queue' }));
    expect(await screen.findByRole('button', { name: 'Resume queue' })).toBeTruthy();
    await settle();
    expect(screen.queryByRole('complementary', { name: 'Apply for me' })).toBeNull();
  });
  it('a phone opens no run by itself: the list, with what needs you first', async () => {
    const real = window.matchMedia;
    window.matchMedia = ((m: string) => ({ ...real(m), matches: m.includes('840px') })) as typeof real;
    try {
      server.use(http.get('*/api/apply', () => HttpResponse.json({ now: ARUN, queue: [], finished: [], paused: false, enabled: true, needsYou: 1 })));
      window.history.replaceState(null, '', '/?tab=applying');
      renderApp(testQueryClient(false)); // no seeded read: the first one is the server's
      expect(await screen.findByRole('heading', { name: 'Needs you' })).toBeTruthy();
      await settle();
      expect(screen.queryByRole('complementary', { name: 'Apply for me' })).toBeNull();
      expect(window.location.search).toBe('?tab=applying');
    } finally { window.matchMedia = real; }
  });

  // The link names a job: that is what to show, not a run beside it.
  it('a link to a job on Applying opens no run beside it', async () => {
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: ARUN, queue: [], finished: [], paused: false, enabled: true, needsYou: 1 })));
    window.history.replaceState(null, '', '/?tab=applying&job=1');
    renderApp(testQueryClient(false)); // no seeded read: the first one is the server's
    expect(await screen.findByRole('heading', { name: 'Needs you' })).toBeTruthy();
    await settle();
    expect(screen.queryByRole('complementary', { name: 'Apply for me' })).toBeNull();
  });

  it('Back to ?run=8 (fetched after) writes nothing', async () => {
    renderApp();
    await selected(/^Inbox/);
    const go = hold(8);
    const s = spies();
    popQuiet('/?tab=applying&run=8');
    await settle();
    expect(calls(s)).toEqual([0, 0]);
    expect(window.location.search).toBe('?tab=applying&run=8');
    go();
    expect(await findRun('Co2')).toBeTruthy();
    await settle();
    expect(window.location.search).toBe('?tab=applying&run=8');
    expect(calls(s)).toEqual([0, 0]);
  });

  it('a run link that fails after the person has left does not turn their next place into a replace', async () => {
    const go = hold(404, 404);
    at('/?tab=applying&run=404');
    renderApp();
    await pick(/^Inbox/);
    await waitFor(() => expect(window.location.search).toBe(''));
    go();
    await screen.findByText(NOT_HERE);
    const s = spies();
    await pick('Board');
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    expect(calls(s)).toEqual([1, 0]);
  });

  it('Back to ?run=404 writes exactly one replace, to the page without it', async () => {
    const t = err();
    renderApp();
    await selected(/^Inbox/);
    const s = spies();
    popQuiet('/?tab=applying&run=404');
    await waitFor(() => expect(window.location.search).toBe('?tab=applying'));
    await settle();
    expect(calls(s)).toEqual([0, 1]);
    expect(t).toHaveBeenCalledWith(NOT_HERE);
    expect(applyRun('Co2')).toBeNull();
  });


  it('I10a: Back to / while ?run=7 loads, release: nothing opens', async () => {
    const go = hold(7);
    at('/?tab=applying&run=7');
    const s = spies();
    renderApp();
    await selected(/^Applying/);
    popQuiet('/');
    go();
    await settle();
    expect(applyRun('Co1')).toBeNull();
    expect(window.location.search).toBe('');
    expect(calls(s)).toEqual([0, 0]);
  });


  it('I10c: Board while ?run=7 loads leaves the run behind, in one push', async () => {
    const go = hold(7);
    at('/?tab=applying&run=7');
    renderApp();
    await selected(/^Applying/);
    const s = spies();
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    go();
    await settle();
    expect(applyRun('Co1')).toBeNull();
    expect(window.location.search).toBe('?tab=board');
    expect(calls(s)).toEqual([1, 0]);
  });


  it('opening a run by hand while a link loads cancels the link', async () => {
    const go = hold(7);
    at('/?tab=applying&run=7');
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: ARUN, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })));
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: /Co\d\s*Engineer/ }));
    await waitFor(() => expect(window.location.search).toBe('?tab=applying&run=9'));
    go();
    await settle();
    expect(await findRun('Co2')).toBeTruthy();
    expect(applyRun('Co1')).toBeNull();
    expect(window.location.search).toBe('?tab=applying&run=9');
  });


  it('closing the run while its link loads cancels the link', async () => {
    const go = hold(7);
    at('/?tab=applying&run=7');
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=applying'));
    go();
    await settle();
    expect(applyRun('Co1')).toBeNull();
    expect(window.location.search).toBe('?tab=applying');
  });

  describe('I13: the URL and the screen name the same run', () => {
    it.each([['503', 503, COULDNT], ['404', 404, NOT_HERE]])('%s: the list stays, one replace, and it says why', async (_, status, text) => {
      const t = err();
      renderApp();
      await selected(/^Inbox/);
      const go = hold(8, status);
      const s = spies();
      popQuiet('/?tab=applying&run=8');
      await settle();
      expect(window.location.search).toBe('?tab=applying&run=8');
      go();
      await waitFor(() => expect(window.location.search).toBe('?tab=applying'));
      await settle();
      expect(calls(s)).toEqual([0, 1]);
      expect(t).toHaveBeenCalledWith(text);
      expect(t).toHaveBeenCalledTimes(1);
    });

    it('a failed link retried by Back/Forward opens once the run answers', async () => {
      const t = err();
      renderApp();
      await selected(/^Inbox/);
      const go = hold(8, 503);
      popQuiet('/?tab=applying&run=8');
      go();
      await waitFor(() => expect(t).toHaveBeenCalledWith(COULDNT));
      await waitFor(() => expect(window.location.search).toBe('?tab=applying'));
      gates.clear();
      popQuiet('/?tab=applying&run=8');
      expect(await findRun('Co2')).toBeTruthy();
      expect(t).toHaveBeenCalledTimes(1);
      expect(window.location.search).toBe('?tab=applying&run=8');
    });
  });

  it('leaving a loading run link for / then Board writes no run', async () => {
    hold(7);
    at('/?tab=applying&run=7');
    renderApp();
    await selected(/^Applying/);
    await settle();
    popQuiet('/');
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    await settle();
    expect(window.location.search).toBe('?tab=board');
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
    expect(applyRun('Co1')).toBeNull();
  });
  it('off: section=apply stays, for the saved answers', async () => {
    applyIs(false);
    at('/?tab=settings&section=apply');
    const s = spies();
    renderOff();
    expect(await screen.findByRole('heading', { name: 'Saved answers' })).toBeTruthy();
    await settle();
    expect(window.location.search).toBe('?tab=settings&section=apply');
    expect(screen.queryByRole('heading', { name: 'Apply for me' })).toBeNull();
    expect(calls(s)).toEqual([0, 0]);
  });
  it('off: a run link alone is dropped by replace and no tab piles up for when the switch comes on', async () => {
    applyIs(false);
    at('/?tab=applying&run=7');
    const s = spies();
    const qc = testQueryClient(false);
    renderApp(qc);
    await waitFor(() => expect(window.location.search).toBe(''));
    await settle();
    expect(calls(s)).toEqual([0, 1]);
    applyIs(true);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await settle();
    expect(applyRun('Co1')).toBeNull();
  });
  it('on: the same links are left as they are', async () => {
    at('/?tab=applying&run=7');
    const s = spies();
    renderApp();
    expect(await findRun('Co1')).toBeTruthy();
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
    expect(await findRun('Co1')).toBeTruthy();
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
    expect(applyRun('Co2')).toBeNull();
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
    expect(await findRun('Co1')).toBeTruthy();
    expect(window.location.search).toBe('?tab=applying&run=7');
  });
  it('turning the switch off on such a place cleans the address by replace', async () => {
    at('/?tab=applying&run=7');
    const qc = testQueryClient();
    renderApp(qc);
    expect(await findRun('Co1')).toBeTruthy();
    const s = spies();
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await waitFor(() => expect(window.location.search).toBe(''));
    await settle();
    expect(calls(s)).toEqual([0, 1]);
  });
  it('turning the switch off on section=apply keeps the page', async () => {
    at('/?tab=settings&section=apply');
    const qc = testQueryClient();
    renderApp(qc);
    await settle();
    const s = spies();
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await waitFor(() => expect(window.location.search).toBe('?tab=settings&section=apply'));
    await settle();
    expect(calls(s)).toEqual([0, 0]);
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
    expect(await findRun('Co1')).toBeTruthy();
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
  it('off: Back/Forward onto ?tab=applying or ?run=8 is cleaned by replace, and section=apply stays', async () => {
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
    await settle();
    expect(window.location.search).toBe('?tab=settings&section=apply');
    expect(calls(s)).toEqual([0, 2]);
  });
  it('the last confirm run answered while on ?tab=applying&run=7: replaced away, then navigation pushes', async () => {
    applyIs(false, [7]);
    at('/?tab=applying&run=7');
    const qc = testQueryClient(false);
    renderApp(qc);
    expect(await findRun('Co1')).toBeTruthy();
    const s = spies();
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(calls(s)).toEqual([0, 1]);
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    expect(calls(s)).toEqual([1, 1]);
  });


  it('a run open when the switch goes off closes, does not come back with it, and the next navigations push one entry each', async () => {
    at('/?tab=applying&run=7');
    const qc = testQueryClient();
    renderApp(qc);
    expect(await findRun('Co1')).toBeTruthy();
    applyIs(false);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await waitFor(() => expect(window.location.search).toBe(''));
    await settle();
    const s = spies();
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    expect(calls(s)).toEqual([1, 0]);
    applyIs(true);
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await settle();
    expect(applyRun('Co1')).toBeNull();
    expect(calls(s)).toEqual([1, 0]);
  });
  it('a Back onto a run link while the apply read loads (on) still opens the run', async () => {
    let go!: () => void;
    const gate = new Promise<void>((r) => { go = r; });
    server.use(http.get('*/api/apply', async () => { await gate; return HttpResponse.json(sum(true)); }));
    renderApp(testQueryClient(false));
    await selected(/^Inbox/);
    popQuiet('/?tab=applying&run=7');
    await settle();
    expect(window.location.search).toBe('?tab=applying&run=7');
    go();
    expect(await findRun('Co1')).toBeTruthy();
    expect(window.location.search).toBe('?tab=applying&run=7');
  });
});

// Text typed in Settings and not saved: every way out asks first.
describe('unsaved text in Settings', () => {
  const dialogAsk = () => screen.queryByRole('dialog', { name: 'Save your changes?' });
  const places = () => screen.getByLabelText('Places') as HTMLInputElement;
  const puts: unknown[] = [];
  beforeEach(() => {
    puts.length = 0;
    server.use(http.patch('*/api/profile', async ({ request }) => { puts.push(await request.json()); return HttpResponse.json(PROFILE); }));
  });
  const typed = async () => {
    renderApp();
    await selected(/^Inbox/);
    await openProfileMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Profile & settings' }));
    fireEvent.change(await screen.findByLabelText('Places'), { target: { value: 'Oslo' } });
  };
  const asks = () => screen.findByRole('dialog', { name: 'Save your changes?' });
  const press = (name: string) => fireEvent.click(within(dialogAsk()!).getByRole('button', { name }));
  const WAYS: [string, () => void | Promise<void>][] = [
    ['another page', () => void fireEvent.mouseDown(screen.getByRole('tab', { name: 'Board' }), { button: 0 })],
    ['another settings page', () => pickPage(/^Scoring/)],
    ["the browser's Back", () => act(() => { window.history.back(); })],
  ];

  it.each(WAYS)('%s asks first; Stay here keeps the page and the text', async (_name, leaveBy) => {
    await typed();
    await leaveBy();
    await asks();
    await waitFor(() => expect(window.location.search).toBe('?tab=settings&section=list')); // a Back is taken back first
    press('Stay here');
    await waitFor(() => expect(dialogAsk()).toBeNull());
    expect(places().value).toBe('Oslo');
    expect(window.location.search).toBe('?tab=settings&section=list');
    expect(puts).toEqual([]);
  });

  it.each(WAYS)('%s: Discard goes there and drops the text', async (name, leaveBy) => {
    await typed();
    await leaveBy();
    await asks();
    press('Discard');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull());
    await waitFor(() => expect(window.location.search).not.toBe('?tab=settings&section=list'));
    expect(puts).toEqual([]);
    expect(dialogAsk()).toBeNull();
  });

  const search = () => screen.getByRole('searchbox', { name: 'Find a job' }) as HTMLInputElement;
  it('typing in search keeps every letter and asks nothing until a result is opened', async () => {
    await typed();
    for (const value of ['C', 'Co', 'Co2']) fireEvent.change(search(), { target: { value } });
    expect(search().value).toBe('Co2');
    expect(dialogAsk()).toBeNull();
    fireEvent.click(await waitFor(() => { const a = document.querySelector('[data-search-results] article[data-job-id="2"] button'); if (!a) throw new Error('no result'); return a; }));
    await asks();
    press('Stay here');
    await waitFor(() => expect(dialogAsk()).toBeNull());
    expect(search().value).toBe('Co2');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(places().value).toBe('Oslo');
  });

  it('closing the Add jobs box asks nothing', async () => {
    await typed();
    fireEvent.click(screen.getAllByRole('button', { name: 'Add jobs' })[0]);
    const box = await screen.findByRole('dialog', { name: /Add jobs/ });
    const back = vi.spyOn(window.history, 'back');
    fireEvent.click(within(box).getAllByRole('button', { name: /^(Close|Cancel)/ })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Add jobs/ })).toBeNull());
    expect(back).toHaveBeenCalled();
    await act(() => new Promise((r) => setTimeout(r, 100))); // the popstate of that Back
    expect(dialogAsk()).toBeNull();
    expect(places().value).toBe('Oslo');
  });

  it.each(['row', 'menu'])('pressing the page you are on (%s) asks nothing and keeps the text', async (way) => {
    await typed();
    if (way === 'row') await pickPage(/^Resume and preferences/);
    else { await openProfileMenu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Profile & settings' })); }
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(dialogAsk()).toBeNull();
    expect(places().value).toBe('Oslo');
  });

  it.each(['Discard', 'Save'])('profile menu > Integrations, then %s: focus is not left on nothing', async (answer) => {
    await typed();
    await openProfileMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Accounts' }));
    await asks();
    press(answer);
    await waitFor(() => expect(window.location.search).toBe('?tab=settings&section=integrations'));
    await act(() => new Promise((r) => setTimeout(r, 100)));
    expect(dialogAsk()).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('Stay on "See what the scorer learned" keeps the job beside it open', async () => {
    server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(detail(2, { company: 'Co2', learning: { kind: 'below', rated: 3, deletedGone: null } }))));
    at('/?tab=settings&section=profile&job=2');
    renderApp();
    fireEvent.change(await screen.findByLabelText('Places'), { target: { value: 'Oslo' } });
    await dialog();
    await new Promise((r) => setTimeout(r, 300));
    fireEvent.click(await screen.findByText('See what the scorer learned', undefined, { timeout: 4000 }));
    await asks();
    press('Stay here');
    await waitFor(() => expect(dialogAsk()).toBeNull());
    expect(screen.getByText('See what the scorer learned')).toBeTruthy();
    expect(window.location.search).toContain('job=2');
  });

  it('Stay on "Add a source" leaves no form to open by itself later', async () => {
    server.use(http.get('*/api/ai-tools', () => HttpResponse.json({ servers: [], customAllowed: true, reportsRoot: '/tmp/r' })));
    at('/?tab=settings&section=profile&chat=2');
    renderApp();
    fireEvent.change(await screen.findByLabelText('Places'), { target: { value: 'Oslo' } });
    fireEvent.click(await screen.findByText(/^Uses /, undefined, { timeout: 4000 }));
    fireEvent.click(screen.getByText(/Add a source…/));
    await asks();
    press('Stay here');
    await waitFor(() => expect(dialogAsk()).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await pickPage(/^Chat and AI tools/);
    await onPage(/^Chat and AI tools/);
    await screen.findByRole('button', { name: 'Add a tool' }, { timeout: 4000 });
    await act(() => new Promise((r) => setTimeout(r, 100)));
    expect(screen.queryByRole('heading', { name: 'Add a tool: which kind?' })).toBeNull(); // the add form did not open
  });

  it('Save in the question saves, then goes', async () => {
    await typed();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Board' }), { button: 0 });
    await asks();
    press('Save');
    await selected('Board');
    expect(puts).toHaveLength(1);
  });

  it('a refused Save in the question stays on the page with the text and says why', async () => {
    server.use(http.patch('*/api/profile', () => HttpResponse.json({ message: 'disk full' }, { status: 500 })));
    await typed();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Board' }), { button: 0 });
    await asks();
    press('Save');
    expect(await screen.findByText('disk full')).toBeTruthy();
    await waitFor(() => expect(dialogAsk()).toBeNull());
    expect(places().value).toBe('Oslo');
  });

  it.each([[200, 'goes on by itself'], [500, 'stays with the error']])('leaving while the save is out says Saving and then (%s) %s', async (status) => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    server.use(http.patch('*/api/profile', async () => { await held; return status === 200 ? HttpResponse.json(PROFILE) : HttpResponse.json({ message: 'disk full' }, { status }); }));
    await typed();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Board' }), { button: 0 });
    await asks();
    const buttons = () => within(dialogAsk()!).getAllByRole('button').map((b) => `${b.textContent}${b.matches(':disabled, [aria-disabled="true"]') ? ' (off)' : ''}`);
    expect(buttons()).toEqual(expect.arrayContaining(['Stay here', 'Discard (off)', 'Saving... (off)']));
    expect(within(dialogAsk()!).queryByText(/not saved/)).toBeNull();
    release();
    await waitFor(() => expect(dialogAsk()).toBeNull());
    if (status === 200) await selected('Board');
    else { expect(await screen.findByText('disk full')).toBeTruthy(); expect(places().value).toBe('Oslo'); }
  });

  it('closing the tab asks while there is unsaved text, and not after Discard', async () => {
    await typed();
    const close = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    expect(close()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(close()).toBe(false));
  });
});
