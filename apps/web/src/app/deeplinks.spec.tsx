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
const PROFILE = { preferences: {}, resumeFile: 'r.pdf', resumeImportedAt: null, version: 1, staleCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, apply: {}, toolCalls: 8 };
// Job 2 is a possible duplicate of job 1.
const OTHER = { id: 1, company: 'Co1', companySource: 'post' as const, via: [], url: 'https://x.test/1', status: 'ingested' as const, archived: false, title: 'Engineer', history: [] };

beforeEach(() => server.use(
  http.get('*/api/jobs', () => HttpResponse.json(JOBS)),
  http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id), { company: `Co${params.id}`, ...(params.id === '2' && { status: 'initialized' as const, duplicateOf: OTHER }) }))),
  http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ messages: [], busy: false })),
  http.get('*/api/skills', () => HttpResponse.json(skillsData())),
  http.get('*/api/profile', () => HttpResponse.json(PROFILE)),
  http.get('*/api/learning', () => HttpResponse.json(noLearning)),
  http.get('*/api/apply/answers', () => HttpResponse.json([])),
  http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
  http.get('*/api/activity', () => HttpResponse.json({ events: [] })),
  http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: null, profile: null, task: null, view: 'none' } })),
));
afterEach(() => vi.restoreAllMocks());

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

// Text typed in Settings and not saved: every way out asks first.
describe('old links to Apply for me, which is gone', () => {
  const runs = (status: number) => server.use(http.get('*/api/apply/runs/7', () => (status === 200 ? HttpResponse.json({ jobId: 2 }) : HttpResponse.json({ message: 'no' }, { status }))));
  it('its page is the Inbox, by one replace, and nothing is said', async () => {
    at('?tab=applying');
    const s = spies(), err = vi.spyOn(toast, 'error');
    renderApp();
    await selected(/^Inbox/);
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(calls(s)).toEqual([0, 1]);
    expect(err).not.toHaveBeenCalled();
  });
  it.each(['?tab=applying&run=7', '?run=7'])('%s opens the job the run was for', async (q) => {
    runs(200);
    at(q);
    renderApp();
    await within(await dialog()).findAllByText('Co2');
    await waitFor(() => expect(window.location.search).toBe('?job=2'));
  });
  it.each([[404, "The application in this link isn't here any more"], [500, "Couldn't open the application in this link"]])('a run that answers %i leaves the Inbox, and says so', async (status, words) => {
    runs(status);
    at('?tab=applying&run=7');
    const err = vi.spyOn(toast, 'error');
    renderApp();
    await waitFor(() => expect(err).toHaveBeenCalledWith(words));
    expect(window.location.search).toBe('');
    await selected(/^Inbox/);
  });
  /** The answer for the run comes when the test says so. */
  const held = () => {
    let answer!: () => void;
    const gate = new Promise<void>((r) => (answer = r));
    server.use(http.get('*/api/apply/runs/7', async () => { await gate; return HttpResponse.json({ jobId: 2 }); }));
    return answer;
  };
  it('opens its job also when the list has shown its first one meanwhile', async () => {
    const answer = held();
    at('?tab=applying&run=7');
    renderApp();
    await within(await dialog()).findAllByText('Co1');
    answer();
    await waitFor(() => expect(window.location.search).toBe('?job=2'));
  });
  it('leaves someone who moved on where they are', async () => {
    const answer = held();
    at('?tab=applying&run=7');
    renderApp();
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    answer();
    await settle();
    expect(window.location.search).toBe('?tab=board');
  });
  it('Back onto one from another page opens its job too', async () => {
    runs(200);
    renderApp();
    await pick(/^Board/);
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    await popTo('?tab=applying&run=7');
    await waitFor(() => expect(window.location.search).toBe('?job=2'));
  });
});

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
