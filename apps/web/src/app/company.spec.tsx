import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { EMPTY_TRACE, type CompanyInfo, type JobSummary } from '@jh/shared';
import { toast } from '@/lib/messages';
import { server } from '../test/setup';
import { company, detail, job, testQueryClient } from '../test/fixtures';
import App from './app';

// A company's page: its jobs in the list's place, and the way in and out of it, with jsdom's own history (entries, go, popstate).
let jobs: JobSummary[], info: CompanyInfo | number, runs: unknown[], asked = 0, phone = false, narrow = false;
const before = new Map<number, JobSummary>();
const nv = (id: number, o: Partial<JobSummary> = {}) => job(id, { company: 'NVIDIA', companyKey: 'nvidia', title: `Role ${id}`, ...o });
const research = (): CompanyInfo => ({ research: { ...company().research!, own: false }, researchJobId: 10, refreshing: false });
const DUE = { status: 'applied', followUpOn: '2020-01-01' } as const;
beforeEach(() => {
  localStorage.clear();
  phone = narrow = false;
  vi.spyOn(window, 'matchMedia').mockImplementation((media: string) => ({ media, matches: (phone && media.includes('840px')) || (narrow && media.includes('1365px')), addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }) as never);
  window.history.pushState(null, '', '/');
  runs = []; asked = 0; info = research();
  // Inbox: 1 (Acme), 2 (Beta), 12 to decide; 10 and 3 to follow up. NVIDIA in order: 10, 11, 12, 13, 14, then 15 and 16 filtered.
  jobs = [job(1, { company: 'Acme', companyKey: 'acme', score: 9.5 }), job(2, { company: 'Beta', companyKey: 'beta', score: 9 }), job(3, { company: 'Cyan', companyKey: 'cyan', ...DUE }),
    nv(10, { ...DUE }), nv(11, { status: 'applied', score: 8 }), nv(12, { score: 6 }), nv(13, { status: 'done', ended: 'rejected', statusChangedAt: '2026-11-09' }), nv(14, { status: 'done', ended: 'passed' }),
    nv(15, { status: 'done', appMoved: true, statusChangedAt: '2026-11-03' }), nv(16, { status: 'done', appMoved: true })];
  const change = (id: number, o: Partial<JobSummary>) => { jobs = jobs.map((j) => (j.id === id ? { ...j, ...o } : j)); };
  server.use(
    http.get('*/api/jobs', () => HttpResponse.json({ jobs, noProfile: false, rejected: [], line: 5 })),
    http.get('*/api/jobs/:id', ({ params }) => { const j = jobs.find((x) => x.id === Number(params.id)); return j ? HttpResponse.json(detail(j.id, j)) : HttpResponse.json({ message: 'no' }, { status: 404 }); }),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
    http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ messages: [], busy: false })),
    http.get('*/api/companies/:key', () => { asked++; return typeof info === 'number' ? HttpResponse.json({ message: 'no' }, { status: info }) : HttpResponse.json(info); }),
    http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
    http.get('*/api/activity', () => HttpResponse.json({ events: [] })),
    http.get('*/api/profile', () => HttpResponse.json({})),
    http.post('*/api/jobs/viewed', () => HttpResponse.json({})),
    http.post('*/api/jobs/:id/run', async ({ params, request }) => { runs.push([params.id, await request.json()]); if (typeof info === 'object') info = { ...info, refreshing: true }; return HttpResponse.json({}); }),
    http.patch('*/api/jobs/:id/status', async ({ params, request }) => {
      const id = Number(params.id);
      before.set(id, jobs.find((j) => j.id === id)!);
      const { status, outcome } = (await request.json()) as JobSummary;
      change(id, { status, ...(status === 'done' && { outcome, ended: 'passed' as const }), statusChangedAt: new Date().toISOString() });
      return HttpResponse.json({ eventId: 7 });
    }),
    http.post('*/api/jobs/:id/status/undo', ({ params }) => { const j = before.get(Number(params.id))!; change(j.id, { ended: undefined, ...j }); return HttpResponse.json(detail(j.id, j)); }),
  );
});
afterEach(() => { act(() => { toast.dismiss(); }); vi.restoreAllMocks(); });

const at = (q: string) => window.history.replaceState(null, '', q || '/');
const start = (q = '') => { at(q); return render(<QueryClientProvider client={testQueryClient()}><App /></QueryClientProvider>); };
const pane = () => screen.getByRole('region', { name: 'Open job' });
const shows = (id: number) => waitFor(() => expect(document.querySelector('[data-job-view]')?.getAttribute('data-job-view')).toBe(String(id)));
const list = () => screen.findByRole('region', { name: 'Jobs at NVIDIA' });
const gone = () => waitFor(() => expect(document.querySelector('[data-company-list]')).toBeNull());
const url = (q: string) => waitFor(() => expect(decodeURIComponent(window.location.search)).toBe(q));
const row = (id: number) => document.querySelector<HTMLElement>(`[data-company-list] article[data-job-id="${id}"]`)!;
const inList = (id: number) => document.querySelector<HTMLElement>(`[role="tabpanel"] article[data-job-id="${id}"]`)!;
const found = (sel: string, root: () => ParentNode = () => document) => waitFor(() => { const e = root().querySelector<HTMLElement>(sel); if (!e) throw new Error('none'); return e; });
const press = (el: HTMLElement) => { fireEvent.pointerDown(el); el.focus(); fireEvent.click(el); };
const open = async (id: number) => { press(within(row(id)).getByRole('button')); await shows(id); };
const nameLink = () => within(pane()).findByRole('button', { name: 'NVIDIA' });
const wait = (ms = 400) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const act_ = async (name: string) => { await wait(); press(within(pane()).getByRole('button', { name })); };
const out = async (name: string | RegExp) => press(within(await list()).getByRole('button', { name }));
const step = () => pane().querySelector('[data-step]')?.textContent;
const seen = (sel: string) => [...document.querySelectorAll(sel)].filter((e) => !e.closest('[hidden]'));
/** I14, I1: one counter at most, one current row at most, and all the counts agree. */
const sound = () => {
  expect(seen('[data-step]').length).toBeLessThanOrEqual(1);
  expect(seen('article[aria-current="true"], [data-company-list] [aria-current="true"]').length).toBeLessThanOrEqual(1);
};
const pop = (go: () => void) => act(async () => { const p = new Promise((r) => window.addEventListener('popstate', r, { once: true })); go(); await p; });

describe('I1, I14: what the page holds', () => {
  it('header, sections and the step bar agree, and one row is current, in every state', async () => {
    start('/?company=nvidia&job=12');
    await shows(12);
    const l = await list();
    expect(within(l).getByText('7 jobs')).toBeTruthy();
    expect(within(l).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Open 3', 'Finished 4']);
    expect(within(l).getByRole('button', { name: 'Filtered by the app 2' })).toBeTruthy();
    expect(step()).toBe('3 of 7');
    sound();
    press(within(l).getByRole('button', { name: /^About NVIDIA/ }));
    await screen.findByRole('heading', { name: 'About NVIDIA' });
    await waitFor(() => expect(seen('[data-step]')).toHaveLength(0));
    expect(seen('[data-job-host]')).toHaveLength(0);
    sound();
    press(within(l).getByRole('button', { name: /^Filtered by/ }));
    await open(16);
    expect(step()).toBe('7 of 7');
    sound();
  });
  it('one job, and none', async () => {
    start('/?company=beta');
    await screen.findByText('1 job');
    cleanup();
    start('/?company=nobody');
    await screen.findByRole('heading', { name: 'No jobs at this company' });
    press(screen.getByRole('button', { name: 'Go to Inbox' }));
    await gone();
    await url('');
  });
  it('a job being matched spins in its row and shows no number', async () => {
    jobs = jobs.map((j) => (j.id === 12 ? { ...j, score: null, matching: true } : j));
    start('/?company=nvidia');
    await list();
    expect(within(row(12)).getByLabelText('Working')).toBeTruthy();
    expect(within(row(11)).queryByLabelText('Working')).toBeNull();
    expect(within(row(11)).getByTestId('score').textContent).toBe('8.0');
  });
});

describe('I3: out of it, to the exact place', () => {
  it('from a job of Follow up: three jobs, the research, the chat, out; Forward goes in again', async () => {
    start('/?list=follow');
    await shows(3);
    press(inList(10));
    await shows(10);
    const n = window.history.length;
    press(await nameLink());
    await url('?list=follow&company=nvidia&job=10');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('NVIDIA'));
    expect(document.activeElement?.tagName).toBe('H2');
    await shows(10);
    expect(within(pane()).queryByRole('button', { name: 'NVIDIA' })).toBeNull(); // I7
    for (const id of [11, 12, 13]) await open(id);
    press(within(await list()).getByRole('button', { name: /^About/ }));
    await url('?list=follow&company=nvidia&about=1');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('About NVIDIA'));
    await open(12);
    press(await screen.findByRole('button', { name: /^Ask about/ }));
    await url('?list=follow&company=nvidia&job=12&chat=12');
    await screen.findByRole('heading', { name: /^Ask about/ });
    await out('Follow up');
    await url('?list=follow&job=10');
    await gone();
    await shows(10);
    await waitFor(() => expect(document.activeElement?.hasAttribute('data-company-name')).toBe(true));
    expect(window.history.length).toBe(n + 4); // in, the research, a job, its chat: nothing for the way out
    await pop(() => window.history.go(4));
    await url('?list=follow&company=nvidia&job=12&chat=12');
    await out('Follow up'); // and out again from there
    await url('?list=follow&job=10');
  });

  it('from the results: they are up again, and the company has the focus', async () => {
    start('');
    await shows(1);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nvid' } });
    const hit = await found('[data-company-hit="nvidia"]');
    expect(hit.textContent).toBe('NVIDIA7 jobs: 1 follow-up due, 1 applied, 1 in your Inbox, 1 rejected, 1 passed, 2 filtered');
    press(hit);
    await url('?company=nvidia');
    await screen.findByRole('heading', { name: 'About NVIDIA' });
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('NVIDIA'));
    await open(12);
    await out('Search');
    await waitFor(() => expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('nvid'));
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.companyHit).toBe('nvidia'));
    await pop(() => window.history.forward()); // the results do not cover what Forward goes to
    await url('?company=nvidia');
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
    await screen.findByRole('heading', { name: 'About NVIDIA' });
  });

  it.each(['?tab=applying', '?tab=settings&section=integrations'])('from the results over %s, which holds no company: the Inbox under it, and out to those results', async (q) => {
    start(q);
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'nvid' } });
    const hit = await found('[data-company-hit="nvidia"]');
    expect(window.location.search).toBe(q);
    press(hit);
    await url('?company=nvidia');
    await open(11);
    await out('Search');
    await url(q);
    await waitFor(() => expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('nvid'));
    await gone();
  });
  it('another company from a search inside this one: out to those results, then out of this one', async () => {
    jobs = [...jobs, job(20, { company: 'Acme', companyKey: 'acme', title: 'Role 20' })];
    start('?job=12');
    await shows(12);
    press(await nameLink());
    await list();
    await open(11);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'acme' } });
    press(await found('[data-company-hit="acme"]'));
    await url('?company=acme');
    press(within(await screen.findByRole('region', { name: 'Jobs at Acme' })).getByRole('button', { name: 'Search' }));
    await url('?company=nvidia&job=11');
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.companyHit).toBe('acme'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    await out('To decide');
    await url('?job=12');
    await gone();
  });

  const box = () => screen.getByRole('searchbox') as HTMLInputElement;
  const search = () => fireEvent.change(box(), { target: { value: 'nvid' } });
  const hit = () => found('[data-company-hit="nvidia"]');
  const tabTo = (name: RegExp) => press(screen.getByRole('tab', { name }));
  it('the company on show, picked from a search: only the search closes, and Back to it is not covered', async () => {
    start('?tab=activity');
    await screen.findByRole('searchbox');
    search();
    press(await hit());
    await list();
    const n = window.history.length;
    search();
    press(await hit());
    await waitFor(() => expect(box().value).toBe(''));
    expect(window.history.length).toBe(n);
    tabTo(/^Board/);
    await gone();
    await pop(() => window.history.back());
    await url('?tab=activity&company=nvidia');
    await list();
    expect(box().value).toBe('');
  });
  it('nor by a search its entry held from before', async () => {
    start('?company=nvidia');
    await list();
    search();
    press(await found('[data-search-results] article[data-job-id="12"] button'));
    await shows(12);
    await pop(() => window.history.back());
    await waitFor(() => expect(box().value).toBe('nvid'));
    press(await hit());
    await waitFor(() => expect(box().value).toBe(''));
    tabTo(/^Board/);
    await gone();
    await pop(() => window.history.back());
    await url('?company=nvidia');
    expect(box().value).toBe('');
  });
  it.each(['?company=nvidia&job=12', '?company=nvidia&about=1'])('%s, picked from a search: the search stays on the entry left', async (q) => {
    start(q);
    await list();
    search();
    press(await hit());
    await url('?company=nvidia');
    await pop(() => window.history.back());
    await url(q);
    await waitFor(() => expect(box().value).toBe('nvid'));
  });
  it('the results name three companies and say how many there are', async () => {
    jobs = [...jobs, ...['Nova', 'Nutmeg', 'Nimbus'].flatMap((c, i) => [1, 2].map((n) => job(100 + i * 10 + n, { company: c, companyKey: c.toLowerCase() })))];
    start('');
    await shows(1);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'n' } });
    await screen.findByRole('heading', { name: 'Companies, first 3 of 4' });
    expect(document.querySelectorAll('[data-company-hit]')).toHaveLength(3);
  });

  it('the browser\'s Back out of it takes focus from nothing that holds it', async () => {
    start('?job=12');
    await shows(12);
    press(await nameLink());
    await open(11);
    const box = screen.getByRole('searchbox');
    box.focus();
    await pop(() => window.history.back());
    await gone();
    await shows(12);
    await wait(200);
    expect(document.activeElement).toBe(box);
  });

  it('a chat left behind a company opened from the results does not come back with its next job', async () => {
    start('?job=12&chat=12');
    await shows(12);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nvid' } });
    press(await found('[data-company-hit="nvidia"]'));
    await url('?company=nvidia');
    await open(11);
    await wait(100);
    await url('?company=nvidia&job=11');
  });

  it('a double press goes out once', async () => {
    start('?list=follow');
    await shows(3);
    press(inList(10));
    await shows(10);
    await shows(10);
    press(await nameLink());
    const b = within(await list()).getByRole('button', { name: 'Follow up' });
    const go = vi.spyOn(window.history, 'go');
    fireEvent.click(b); fireEvent.click(b);
    expect(go).toHaveBeenCalledTimes(1); // jsdom counts both steps from here; a browser would go twice as far
    await gone();
    await wait(200);
    await url('?list=follow&job=10');
  });

  it('a search cleared since is not where it goes back to', async () => {
    start('?job=1');
    await shows(1);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nvid' } });
    press(await found('[data-search-results] article[data-job-id="12"] button'));
    await shows(12);
    await pop(() => window.history.back());
    await waitFor(() => expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('nvid'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    press(await waitFor(() => inList(12)));
    await shows(12);
    press(await nameLink());
    await out('To decide');
    await gone();
    await shows(12);
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
  });

  it('the first job of the list, never opened, and a reload on the way', async () => {
    jobs = jobs.map((j) => (j.id === 12 ? { ...j, score: 10 } : j));
    start('');
    await shows(12);
    fireEvent.click(await nameLink()); // a screen reader's press: no pointer, no key
    await url('?company=nvidia&job=12');
    expect(window.history.state.jh).toBeUndefined(); // it came with its company: a phone's Back from it is to the company, not to what was under
    await open(13);
    cleanup();
    render(<QueryClientProvider client={testQueryClient()}><App /></QueryClientProvider>);
    await shows(13);
    await out('To decide');
    await url('');
    await gone();
    await shows(12);
  });

  it('a job decided in it, then out: the list goes on from where it was', async () => {
    jobs = jobs.map((j) => (j.id === 12 ? { ...j, score: 10 } : j));
    localStorage.setItem('jh.afterMove', '"stay"');
    start('');
    await shows(12);
    fireEvent.pointerMove(pane()); // over it, which holds it there
    fireEvent.click(await nameLink());
    await url('?company=nvidia&job=12');
    await act_('Pass');
    await waitFor(() => expect(step()).toBe('3 of 7'));
    await out('To decide');
    await gone();
    await shows(1); // the first now, not the third
  });
});

describe('I4: a link opened cold', () => {
  it.each([['?tab=board&company=nvidia&job=12', 'Board', '?tab=board&job=12'], ['?list=snoozed&company=nvidia', 'Snoozed', '?list=snoozed'], ['?tab=board&stage=finished&company=nvidia&about=1', 'Finished', '?tab=board&stage=finished'], ['?tab=activity&company=nvidia&job=12', 'Activity', '?tab=activity&job=12']])('%s: %s, by replace', async (q, words, to) => {
    start(q);
    await list();
    const n = window.history.length;
    await out(words);
    await url(to);
    await gone();
    await wait(100);
    await url(to);
    expect(window.history.length).toBe(n);
  });
});

describe('I5: it is the list', () => {
  it.each(['?company=nvidia&job=12', '?tab=board&company=nvidia&job=12', '?tab=activity&company=nvidia&job=12'])('%s: a decision opens the next of the company, Undo comes back', async (q) => {
    start(q);
    await shows(12);
    await act_('Pass'); // the last open one: the one before it, never 13, which is finished
    await shows(11);
    expect(decodeURIComponent(window.location.search)).toBe(q.replace('12', '11'));
    await wait();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await shows(12);
    await list();
  });
  it('a move to another stage does too, also over the Board', async () => {
    start('?tab=board&company=nvidia&job=12');
    await shows(12);
    await act_('I applied');
    await shows(11);
  });
  it('Close: its research, and focus on the next row', async () => {
    localStorage.setItem('jh.afterMove', '"close"');
    start('?company=nvidia&job=12');
    await shows(12);
    await act_('Pass');
    await screen.findByRole('heading', { name: 'About NVIDIA' });
    await url('?company=nvidia');
    await waitFor(() => expect(document.activeElement).toBe(row(11)));
  });
  it('Stay: the job, at its new place', async () => {
    localStorage.setItem('jh.afterMove', '"stay"');
    start('?company=nvidia&job=13');
    await shows(13);
    expect(step()).toBe('4 of 7');
    await act_('Move back to Inbox'); // open again, so it goes up the list
    await waitFor(() => expect(step()).toBe('3 of 7'));
    await shows(13);
  });
  it.each([false, true])('phone %s: a double press on Pass moves one job', async (small) => {
    phone = small;
    jobs = jobs.map((j) => (j.id === 11 ? { ...j, status: 'ingested' } : j)); // what opens next has a Pass in the same place
    start('?company=nvidia&job=12');
    await shows(12);
    await wait();
    vi.spyOn(performance, 'now').mockReturnValue(performance.now()); // the second press comes at once, however long the next job takes to draw
    press(within(pane()).getByRole('button', { name: 'Pass' }));
    await shows(11);
    press(within(pane()).getByRole('button', { name: 'Pass' }));
    await wait(100);
    expect([11, 12].map((id) => jobs.find((j) => j.id === id)!.status)).toEqual(['ingested', 'done']);
    await shows(11);
  });
});

describe('I5: the last open job', () => {
  const only = () => { jobs = jobs.filter((j) => j.id !== 10 && j.id !== 11); };
  it.each([[false, 'next'], [false, 'close'], [true, 'next'], [true, 'close']])('phone %s, %s: no decided job opens; Undo brings it back in the company', async (small, setting) => {
    phone = small;
    localStorage.setItem('jh.afterMove', JSON.stringify(setting));
    only();
    start('?company=nvidia');
    await list();
    await open(12);
    await act_('Pass');
    await waitFor(() => expect(document.querySelector('[data-job-view]')).toBeNull());
    await url('?company=nvidia');
    if (!small) await screen.findByRole('heading', { name: 'About NVIDIA' });
    expect(within(await list()).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Finished 5']);
    sound();
    await wait();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await shows(12);
    await url('?company=nvidia&job=12');
    expect(step()).toBe('1 of 5');
  });
  it('Stay: it stays, among the finished', async () => {
    localStorage.setItem('jh.afterMove', '"stay"');
    only();
    start('?company=nvidia&job=12');
    await shows(12);
    await act_('Pass');
    await waitFor(() => expect(within(document.querySelector<HTMLElement>('[data-company-list]')!).queryByText('Open')).toBeNull());
    await shows(12);
    expect(row(12).querySelector('[aria-current="true"]')).toBeTruthy();
  });
  it('a finished one moved goes on through all of them', async () => {
    start('?company=nvidia&job=13');
    await shows(13);
    await act_('Move back to Inbox');
    await shows(14);
  });
  it('a poll that changes the order keeps the open job, its row and the number together', async () => {
    const qc = testQueryClient();
    at('?company=nvidia&job=12');
    render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
    await shows(12);
    expect(step()).toBe('3 of 7');
    jobs = jobs.map((j) => (j.id === 12 ? { ...j, score: 9.9 } : j));
    await act(() => qc.invalidateQueries({ queryKey: ['jobs'] }));
    await waitFor(() => expect(step()).toBe('2 of 7'));
    await shows(12);
    sound();
    await act_('Pass');
    await shows(11); // the next open one as the list stands now
  });
});

describe('the way out when the browser does not answer', () => {
  /** An entry whose way back is further than the browser keeps (jsdom keeps every entry of this file, so: further than the file makes). */
  const lost = (q: string) => { window.history.replaceState({ n: 1000, co: { at: 1 } }, '', q); render(<QueryClientProvider client={testQueryClient()}><App /></QueryClientProvider>); };
  it('after a second the company goes where it stands, with the job, adding nothing; the next page is an entry of its own', async () => {
    lost('?list=follow&company=nvidia&job=10&chat=10');
    await shows(10);
    const n = window.history.length;
    await out('Follow up');
    await wait(500);
    await list();
    await out('Follow up'); // held
    await wait(600);
    await gone();
    await url('?list=follow&job=10');
    expect(window.history.length).toBe(n);
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^Board/ }), { button: 0 });
    await url('?tab=board');
    expect(window.history.state.n).toBe(1001);
  });
  it('gone elsewhere within the second: nothing is dropped, and the next step is an entry of its own', async () => {
    lost('?company=nvidia&job=12');
    await shows(12);
    await out('To decide');
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^Board/ }), { button: 0 });
    await url('?tab=board');
    await wait(1100);
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^Inbox/ }), { button: 0 });
    await url('');
    expect(window.history.state.n).toBe(1002);
  });
  it('answered after the second: the company goes where it stands, and the answer still lands on the place it was opened from', async () => {
    start('?job=12');
    await shows(12);
    press(await nameLink());
    await open(11);
    const real = window.history.go.bind(window.history);
    vi.spyOn(window.history, 'go').mockImplementationOnce((n) => void setTimeout(() => real(n), 1400));
    await out('To decide');
    await wait(1100);
    await gone();
    await url('?job=11');
    await wait(600);
    await url('?job=12');
    await shows(12);
    await gone();
  });
  it('only on the same entry, still a company\'s: rewritten as none since, nothing is done to it', async () => {
    lost('?company=nvidia&job=12&chat=12');
    await shows(12);
    await out('To decide');
    window.history.replaceState({ n: 1000 }, ''); // no popstate: only what the entry holds changed
    await wait(1100);
    await list();
    await url('?company=nvidia&job=12&chat=12');
  });
  it('another company entry within the second is left alone, and its way out still works', async () => {
    jobs = [...jobs, job(20, { company: 'Acme', companyKey: 'acme' })];
    lost('?company=nvidia&job=12');
    await shows(12);
    await out('To decide');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'acme' } });
    press(await found('[data-company-hit="acme"]'));
    const acme = () => screen.findByRole('region', { name: 'Jobs at Acme' });
    await acme();
    await wait(1100);
    await acme();
    press(within(await acme()).getByRole('button', { name: 'Search' }));
    await waitFor(() => expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('acme'));
  });
  it('after an unanswered one, the next company\'s way out is pressed as any', async () => {
    lost('?company=nvidia&job=12');
    await shows(12);
    await out('To decide');
    await wait(1100);
    await gone();
    press(await nameLink());
    await list();
    await out('To decide');
    await gone();
  });
  it('answered: a return within the second is left alone', async () => {
    start('?job=12');
    await shows(12);
    press(await nameLink());
    await list();
    await pop(() => void out('To decide'));
    await url('?job=12');
    await pop(() => window.history.forward());
    await wait(1100);
    await list();
    await url('?company=nvidia&job=12');
  });
});

describe('the way out never reloads the page', () => {
  it('a run closed for Apply for me going off owes the next step no history entry: a company is one, and out goes back to it', async () => {
    let enabled = true;
    const run = { id: 900, jobId: 1, company: 'Acme', title: 'Engineer', score: 7, state: 'submitted', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: '2026-11-28T10:47:00.000Z', endedAt: '2026-11-28T10:47:00.000Z', jobBack: false };
    server.use(
      http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [run], paused: false, enabled, needsYou: 0 })),
      http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
      http.get('*/api/apply/runs/900', () => HttpResponse.json({ ...run, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1, appliedBefore: null, savedResume: null })),
    );
    const qc = testQueryClient();
    at('?tab=applying&run=900');
    render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
    await screen.findByRole('complementary', { name: 'Apply for me' });
    press(screen.getByRole('tab', { name: /^Inbox/ }));
    await url('');
    press(await waitFor(() => inList(12)));
    await url('?job=12');
    enabled = false;
    await act(() => qc.invalidateQueries({ queryKey: ['apply'] }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: /^Applying/ })).toBeNull());
    const n = window.history.length;
    press(await nameLink());
    await url('?company=nvidia&job=12');
    expect(window.history.length).toBe(n + 1);
    expect(window.history.state.co.at).toBe(window.history.state.n - 1);
    const go = vi.spyOn(window.history, 'go');
    await out('To decide');
    await gone();
    await url('?job=12');
    expect(go.mock.calls).toEqual([[-1]]);
  });
  it.each([
    ['its own', { n: 2, co: { at: 2 } }],
    ['one above', { n: 2, co: { at: 3 } }],
    ['unnumbered', { co: { at: 1 } }],
  ])('a way out that is not below the entry (%s) is not taken: the company goes where it stands', async (_, state) => {
    window.history.replaceState(state, '', '?company=nvidia&job=12');
    render(<QueryClientProvider client={testQueryClient()}><App /></QueryClientProvider>);
    await shows(12);
    const go = vi.spyOn(window.history, 'go').mockImplementation(() => undefined);
    const forward = vi.spyOn(window.history, 'forward').mockImplementation(() => undefined);
    const n = window.history.length;
    await out('To decide');
    await gone();
    await url('?job=12');
    expect(window.history.length).toBe(n);
    expect(go).not.toHaveBeenCalled();
    expect(forward).not.toHaveBeenCalled();
  });
});

describe('I6: nothing but what is its', () => {
  it('a page pressed, the same one included, leaves it', async () => {
    start('?company=nvidia&job=13');
    await shows(13);
    press(screen.getByRole('tab', { name: /^Inbox/ }));
    await gone();
    await url('');
    await pop(() => window.history.back());
    await list();
    const board = screen.getByRole('tab', { name: /^Board/ });
    fireEvent.mouseDown(board, { button: 0 }); fireEvent.click(board); // as a mouse does: both are heard
    await gone();
    await url('?tab=board');
  });
  it('the job already open, picked from the results, leaves no entry owed to the next step', async () => {
    start('?job=12');
    await shows(12);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nvid' } });
    press(await found('[data-search-results] article[data-job-id="12"] button'));
    await waitFor(() => expect(document.querySelector('[data-search-results]')).toBeNull());
    const n = window.history.length;
    press(await waitFor(() => inList(1)));
    await shows(1);
    await url('?job=1');
    expect(window.history.length).toBe(n);
  });
  it('an address whose job is another company\'s shows the job where it is; one of no job it knows keeps the company', async () => {
    at('?company=nvidia&job=1'); // already in the list under it, so nothing else replaces the entry
    const n = window.history.length;
    render(<QueryClientProvider client={testQueryClient()}><App /></QueryClientProvider>);
    await shows(1);
    await gone();
    await url('?job=1');
    expect(window.history.length).toBe(n); // by replace: a company that does not hold it is no place to go Back to
    cleanup();
    jobs = [...jobs, nv(30, { archived: true })];
    start('?company=nvidia&job=30');
    await list();
    await shows(30);
    await url('?company=nvidia&job=30');
  });
  it.each(['nvidia', 'nobody'])('a link with a job that is not %s\'s, in another list than it names: the company goes and the job is shown in its own', async (key) => {
    start(`?list=follow&company=${key}&job=2`);
    await shows(2);
    await gone();
    await url('?job=2');
  });
  const dup = (of: number) => { jobs = jobs.map((j) => (j.id === 12 ? { ...j, duplicateOf: { ...jobs.find((x) => x.id === of)!, title: `Role ${of}`, history: [] } as never } : j)); };
  const follow = async (name: RegExp) => press((await within(pane()).findAllByRole('button', { name }))[0]);
  it('a link to a job elsewhere leaves by a new entry; Back is the company again', async () => {
    dup(1);
    start('?company=nvidia&job=12');
    await shows(12);
    await follow(/Role 1|Engineer/);
    await shows(1);
    await gone();
    await url('?job=1');
    await pop(() => window.history.back());
    await shows(12);
    await list();
    await out('To decide');
    await url('?job=12');
  });
  it('an answer about a job elsewhere, opened from its message, leaves it', async () => {
    const msg = (id: number, role: string) => ({ id, role, text: 'Because.', outcome: 'done', error: null, at: '2026-11-30T10:00:00.000Z', trace: EMPTY_TRACE });
    server.use(http.get('*/api/jobs/1/chat', () => HttpResponse.json({ messages: [msg(1, 'user'), msg(2, 'assistant')], busy: false, sources: [] })));
    sessionStorage.setItem('jh.chatAsked', JSON.stringify({ 1: { from: '', about: 'Role 1', startedAt: Date.now(), q: 'why' } }));
    start('?company=nvidia&job=12'); // job 1 is in the Inbox list under it
    await shows(12);
    press(await screen.findByRole('button', { name: 'Open' }));
    await shows(1);
    await gone();
    await url('?job=1&chat=1');
  });
  it('a link to a job of it stays', async () => {
    dup(13);
    start('?company=nvidia&job=12');
    await shows(12);
    const n = window.history.length;
    await follow(/Role 13/);
    await shows(13);
    await url('?company=nvidia&job=13');
    expect(window.history.length).toBe(n); // as from its row
  });
  it('an Undo of a job elsewhere brings it back and moves nobody', async () => {
    start('?job=2');
    await shows(2);
    await act_('Pass');
    await shows(12);
    press(await nameLink());
    await list();
    await wait();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(jobs.find((j) => j.id === 2)!.status).toBe('ingested'));
    await wait();
    await url('?company=nvidia&job=12');
    await list();
    expect(document.activeElement).not.toBe(document.body);
  });
  it('an Undo of its job after leaving it', async () => {
    start('?job=12');
    await shows(12);
    press(await nameLink());
    await list();
    await act_('Pass');
    await shows(11);
    await out('To decide');
    await gone();
    await wait();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await shows(12);
    await url('?job=12');
    expect(document.querySelector('[data-company-list]')).toBeNull();
  });
  it('its last job goes while it is open', async () => {
    const qc = testQueryClient();
    at('?company=nvidia&job=12');
    render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
    await shows(12);
    jobs = jobs.filter((j) => j.id < 10);
    await act(() => qc.invalidateQueries({ queryKey: ['jobs'] }));
    await screen.findByRole('heading', { name: 'No jobs at this company' });
    press(screen.getByRole('button', { name: 'Go to Inbox' }));
    await gone();
    await shows(1);
  });
});

describe('I7: when the name is a way in', () => {
  it.each<[string, () => void, boolean]>([
    ['two jobs', () => undefined, true],
    ['one', () => { jobs = jobs.filter((j) => j.id === 12 || j.id < 10); }, false],
    ['two, one archived', () => { jobs = jobs.filter((j) => j.id < 10 || j.id > 11 && j.id < 14).map((j) => (j.id === 13 ? { ...j, archived: true } : j)); }, false],
    ['a poster only', () => { jobs = jobs.map((j) => (j.id > 9 ? { ...j, companyKey: undefined, companySource: 'poster', via: ['NVIDIA'] } : j)); }, false],
  ])('%s', async (_n, set, yes) => {
    set();
    start('?job=12');
    await shows(12);
    expect(!!within(pane()).queryByTitle(/^All 7 jobs at NVIDIA$/)).toBe(yes);
    expect(!!document.querySelector('[data-company-name]')).toBe(yes);
  });
  it('plain words over Applying and Settings, whose address holds no company', async () => {
    server.use(http.get('*/api/apply', () => HttpResponse.json({ enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 })));
    for (const tab of ['applying', 'settings&section=profile']) {
      start(`?tab=${tab}&job=12`);
      await shows(12);
      await within(pane()).findAllByText('NVIDIA');
      expect([window.location.search, !!document.querySelector('[data-company-name]')]).toEqual([`?tab=${tab}&job=12`, false]);
      cleanup();
    }
  });
});

describe('I8, I9, I12: the research', () => {
  const about = () => screen.findByRole('region', { name: 'About NVIDIA' });
  it('its row pressed while it shows adds no entry', async () => {
    start('?company=nvidia');
    await about();
    const n = window.history.length;
    press(within(await list()).getByRole('button', { name: /^About/ }));
    await wait(100);
    await url('?company=nvidia');
    expect(window.history.length).toBe(n);
  });
  it('a double press on Refresh sends one run, on the job the server names', async () => {
    start('?company=nvidia');
    const b = await within(await about()).findByRole('button', { name: 'Refresh' });
    fireEvent.click(b); fireEvent.click(b);
    await within(await about()).findByRole('button', { name: 'Refreshing…' });
    fireEvent.click(within(await about()).getByRole('button', { name: 'Refreshing…' }));
    await wait(100);
    expect(runs).toEqual([['10', { kind: 'research', intent: 'refresh' }]]);
  });
  it('no job for it, no button', async () => {
    info = { ...research(), researchJobId: null };
    start('?company=nvidia');
    await within(await about()).findByText(/^Researched/);
    expect(within(await about()).queryByRole('button', { name: /Refresh|Research$/ })).toBeNull();
  });
  it('none yet, a first one failed, a refresh failed', async () => {
    info = { research: null, researchJobId: 12, refreshing: false };
    start('?company=nvidia');
    press(await within(await about()).findByRole('button', { name: 'Research' }));
    await within(await about()).findByText(/^Researching NVIDIA/);
    expect(runs).toEqual([['12', { kind: 'research' }]]);
    cleanup(); runs = [];
    info = { research: null, researchJobId: 13, refreshing: false, researchError: { message: 'Too slow.', at: '2026-12-01' } };
    start('?company=nvidia');
    await within(await about()).findByText('Research failed: Too slow.');
    press(within(await about()).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(runs).toEqual([['13', { kind: 'research' }]]));
    cleanup();
    info = { ...research(), researchError: { message: 'Too slow.', at: '2026-12-01' } };
    start('?company=nvidia');
    await within(await about()).findByText(/^The last refresh failed: Too slow\./);
    expect(within(await about()).queryByRole('button', { name: 'Refresh' })).toBeNull(); // Try again is the one button
    expect(within(await about()).getByText('Well liked, with slower promotions.')).toBeTruthy();
  });
  it('expired research says so, and opening it asks for nothing', async () => {
    info = { ...research(), research: { ...research().research!, stale: true } };
    start('?company=nvidia');
    await within(await about()).findByText('older than 30 days');
    expect(within(await about()).queryByText(/kept until/)).toBeNull();
    fireEvent.pointerDown(document.body); fireEvent.keyDown(document.body, { key: 'Tab' });
    await wait();
    expect(runs).toEqual([]);
  });
  it('expired research from before Company insights has one control for a new run', async () => {
    info = { ...research(), research: { ...research().research!, stale: true, summaries: null } };
    start('?company=nvidia');
    await within(await about()).findByText(/^Researched before Company insights/);
    expect(within(await about()).getByRole('button', { name: 'Refresh' })).toBeTruthy();
    expect(within(await about()).queryByRole('button', { name: 'Re-run research' })).toBeNull();
  });
  describe('the end of a run asked for here', () => {
    const said = () => document.querySelector('[data-announcer]')!.textContent;
    const qc = testQueryClient();
    const begin = async (q = '?company=nvidia') => { qc.clear(); at(q); render(<QueryClientProvider client={qc}><App /></QueryClientProvider>); await about(); };
    const poll = () => act(() => qc.invalidateQueries({ queryKey: ['company'] }));
    const ended = (o: Partial<CompanyInfo> = {}): CompanyInfo => ({ ...research(), research: { ...research().research!, researchedAt: '2026-12-26T10:00:00.000Z' }, ...o });
    const ask = async (name: string) => { press(await within(await about()).findByRole('button', { name })); await waitFor(() => expect(runs).toHaveLength(1)); await wait(100); expect(said()).toBe(''); };
    it('is said once, and the focus is not lost', async () => {
      info = { research: null, researchJobId: 12, refreshing: false };
      await begin();
      await ask('Research');
      await waitFor(() => expect(document.activeElement?.textContent).toBe('About NVIDIA'));
      info = ended();
      await poll();
      await waitFor(() => expect(said()).toBe('Research on NVIDIA is ready.'));
      act(() => { toast.dismiss(); });
      info = { ...info, researchJobId: 11 }; // drawn again
      await poll(); await wait(100);
      expect(said()).toBe('');
    });
    it('over before the first answer', async () => {
      server.use(http.post('*/api/jobs/:id/run', () => { runs.push(1); info = ended(); return HttpResponse.json({}); }));
      await begin();
      press(await within(await about()).findByRole('button', { name: 'Refresh' }));
      await waitFor(() => expect(said()).toBe('Research on NVIDIA is ready.'));
    });
    const atHeading = () => waitFor(() => expect(document.activeElement?.textContent).toBe('About NVIDIA'));
    const overAtOnce = () => server.use(http.post('*/api/jobs/:id/run', () => { runs.push(1); info = ended(); return HttpResponse.json({}); }));
    it.each([
      ['Research', { research: null, researchJobId: 12, refreshing: false }],
      ['Try again', { ...research(), researchError: { message: 'Too slow.', at: '2026-12-01' } }],
    ] as const)('%s over before the first answer: its button goes, and the heading takes the focus', async (name, first) => {
      info = first;
      overAtOnce();
      await begin();
      press(await within(await about()).findByRole('button', { name }));
      await waitFor(() => expect(said()).toBe('Research on NVIDIA is ready.'));
      await atHeading();
      act(() => { toast.dismiss(); }); // the next test's message is not held behind this one
    });
    it('a refresh that fails later takes its link: the heading takes the focus', async () => {
      await begin();
      const link = await within(await about()).findByRole('button', { name: 'Refresh' });
      press(link);
      await within(await about()).findByRole('button', { name: 'Refreshing…' });
      await wait(100);
      expect(document.activeElement).toBe(link);
      info = { ...research(), researchError: { message: 'Too slow.', at: '2026-12-26' } };
      await poll();
      await atHeading();
      (document.activeElement as HTMLElement).blur(); // the button is dealt with: a later draw calls nothing back
      info = { ...research(), researchError: { message: 'Still slow.', at: '2026-12-27' } };
      await poll();
      await within(await about()).findByText(/Still slow/);
      expect(document.activeElement).toBe(document.body);
      act(() => { toast.dismiss(); }); // the next test's message is not held behind this one
    });
    it('a button that goes takes no focus from what has it by then', async () => {
      info = { research: null, researchJobId: 12, refreshing: false };
      let answer = () => undefined as void;
      server.use(http.post('*/api/jobs/:id/run', async () => { runs.push(1); await new Promise<void>((done) => { answer = done; }); info = ended(); return HttpResponse.json({}); }));
      await begin();
      press(await within(await about()).findByRole('button', { name: 'Research' }));
      await waitFor(() => expect(runs).toHaveLength(1));
      const other = within(await list()).getByRole('button', { name: /^About/ }); // no text box: the message waits for one
      other.focus();
      answer();
      await waitFor(() => expect(said()).toBe('Research on NVIDIA is ready.'));
      await wait(100);
      expect(document.activeElement).toBe(other);
    });
    it('a failure is said as one; an old failure is not the end of a new run', async () => {
      info = { ...research(), researchError: { message: 'Too slow.', at: '2026-12-01' } };
      await begin();
      await ask('Try again');
      info = { ...(info as CompanyInfo), refreshing: false, researchError: { message: 'Too slow.', at: '2026-12-26' } };
      await poll();
      await waitFor(() => expect(said()).toBe('Error: Research on NVIDIA failed.'));
    });
    it('nothing of a request that was refused, nor then of a run from elsewhere', async () => {
      server.use(http.post('*/api/jobs/:id/run', () => { runs.push(1); return HttpResponse.json({ message: 'No' }, { status: 400 }); }));
      await begin();
      press(await within(await about()).findByRole('button', { name: 'Refresh' }));
      await waitFor(() => expect(said()).toContain('No'));
      act(() => { toast.dismiss(); });
      info = ended();
      await poll(); await wait(100);
      expect(said()).toBe('');
    });
    it.each(['Refresh', 'Try again'])('nothing of a run that changed nothing (%s)', async (name) => {
      server.use(http.post('*/api/jobs/:id/run', () => { runs.push(1); return HttpResponse.json({}); }));
      if (name === 'Try again') info = { ...research(), researchError: { message: 'Too slow.', at: '2026-12-01' } };
      await begin();
      press(await within(await about()).findByRole('button', { name }));
      await waitFor(() => expect(runs).toHaveLength(1));
      await poll(); await wait(100);
      expect(said()).toBe('');
    });
    it('nothing of a run asked for elsewhere, nor once the page is left', async () => {
      info = { ...research(), refreshing: true };
      await begin();
      await within(await about()).findByRole('button', { name: 'Refreshing…' });
      info = ended();
      await poll(); await wait(100);
      expect(said()).toBe('');
      await ask('Refresh');
      await open(12);
      info = ended({ research: { ...research().research!, researchedAt: '2026-12-27T10:00:00.000Z' } });
      await poll(); await wait(100);
      press(within(await list()).getByRole('button', { name: /^About/ }));
      await about(); await wait(100);
      expect(said()).toBe('');
    });
  });
  // One research per company: the second job's ask is refused, so it has no run of its own to follow and only the company's poll sees the end.
  describe('a run that ends reads the open job again', () => {
    const reads: number[] = [];
    const n = (id: number) => reads.filter((r) => r === id).length;
    const qc = testQueryClient();
    const poll = async () => { await act(() => qc.invalidateQueries({ queryKey: ['company'] })); await wait(100); };
    const made = (researchedAt: string, stale = false) => ({ ...research().research!, researchedAt, stale });
    const fresh = (): CompanyInfo => ({ ...research(), research: made('2026-12-26T10:00:00') });
    const serve = () => {
      reads.length = 0; qc.clear();
      server.use(
        http.get('*/api/jobs/:id', ({ params }) => { const id = Number(params.id); reads.push(id); const r = (info as CompanyInfo).research; return HttpResponse.json(detail(id, { ...jobs.find((j) => j.id === id), companyResearch: company({ research: r }) })); }),
        http.post('*/api/jobs/:id/run', ({ params }) => { runs.push(params.id); info = { ...(info as CompanyInfo), refreshing: true }; return HttpResponse.json({}); }),
      );
    };
    const run = (q: string) => { at(q); render(<QueryClientProvider client={qc}><App /></QueryClientProvider>); };
    const tab = async () => press(await within(pane()).findByRole('tab', { name: 'Company' }));

    it.each([['wide', 11, 12], ['a phone', 13, 14]])('expired research, %s: the job stepped to shows the new one, read once', async (size, a, b) => {
      phone = size === 'a phone';
      info = { ...research(), research: made('2026-11-01T10:00:00', true) };
      serve();
      let answer = () => undefined as void;
      const held = new Promise<void>((done) => { answer = done; });
      server.use(http.get('*/api/companies/:key', async () => { await held; return HttpResponse.json(info); }));
      run(`?company=nvidia&job=${a}`);
      await shows(a);
      fireEvent.pointerDown(pane()); // someone is there: the stale research is asked for
      await waitFor(() => expect(runs).toEqual([String(a)]));
      await wait(100);
      const early = n(a);
      answer(); // the first answer, with the job already read, is not news
      await within(await list()).findByText(/^Researching|^Researched Nov 1/);
      await wait(100);
      expect(n(a)).toBe(early);
      await open(b);
      await waitFor(() => expect(runs).toEqual([String(a), String(b)]));
      await tab();
      await within(pane()).findByText('older than 30 days');
      await wait(100);
      const before = n(b);
      await poll(); // the same date
      expect(n(b)).toBe(before);
      info = fresh();
      await poll();
      await within(pane()).findByText(/kept until/);
      expect(n(b)).toBe(before + 1);
      await poll(); await poll();
      expect(n(b)).toBe(before + 1);
    });

    it('the first research of a company too', async () => {
      info = { research: null, researchJobId: 12, refreshing: true };
      serve();
      run('?company=nvidia&job=12');
      await shows(12);
      await tab();
      await within(pane()).findByText('Not researched yet');
      await wait(100);
      const before = n(12);
      info = fresh();
      await poll();
      await within(pane()).findByText(/kept until/);
      expect(n(12)).toBe(before + 1);
    });

    it('a page come back to, with the answer it left with, reads nothing', async () => {
      serve();
      run('');
      await found('[role="tabpanel"] article[data-job-id="12"]');
      press(inList(12)); await shows(12);
      press(await nameLink());
      await within(await list()).findByText(/^Researched /);
      await out('To decide');
      await gone();
      press(inList(1)); await shows(1);
      press(inList(12)); await shows(12);
      await wait(100);
      const before = n(12);
      press(await nameLink());
      await list();
      await wait(100);
      expect(n(12)).toBe(before);
    });
  });
  it.each([500, 404])('a %i hides no job, and is not asked for again by itself when it is not there', async (status) => {
    info = status;
    start('?company=nvidia');
    await screen.findByText(/^Couldn't load the research. Your jobs/);
    expect(within(await list()).getAllByRole('article')).toHaveLength(5);
    const n = asked;
    act(() => { focusManager.setFocused(false); focusManager.setFocused(true); }); // the window comes back to the front
    await wait(100);
    expect(asked > n).toBe(status === 500);
    focusManager.setFocused(undefined);
    info = research();
    press(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('Well liked, with slower promotions.');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('About NVIDIA'));
  });
  it('a run that only waits says for what', async () => {
    const waits = (waiting?: string) => { jobs = jobs.map((j) => (j.id === 11 ? { ...j, progress: { step: 3, label: 'Researching NVIDIA', phase: 'researching', ...(waiting && { waiting }) } } : j.id === 12 ? { ...j, progress: { step: 1, label: 'Reading', waiting: 'Waiting for the LinkedIn browser' } } : j)); };
    info = { research: null, researchJobId: 12, refreshing: true };
    waits('Waiting: Claude paused');
    const qc = testQueryClient();
    at('?company=nvidia');
    render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
    await within(await about()).findByText('Waiting: Claude paused.');
    expect(within(await list()).getByRole('button', { name: /^About/ }).textContent).toBe('About NVIDIAWaiting: Claude paused');
    waits();
    await act(() => qc.invalidateQueries({ queryKey: ['jobs'] }));
    await within(await about()).findByText(/^Researching NVIDIA\. This takes/);
    expect(within(await list()).getByRole('button', { name: /^About/ }).textContent).toBe('About NVIDIAResearching');
  });
  it('a refresh that only waits says for what, where its button is', async () => {
    info = { ...research(), refreshing: true };
    jobs = jobs.map((j) => (j.id === 11 ? { ...j, progress: { step: 3, label: 'Researching NVIDIA', phase: 'researching', waiting: 'Waiting: Claude paused' } } : j));
    start('?company=nvidia');
    await within(await about()).findByRole('button', { name: 'Waiting: Claude paused' });
  });
  it('pay is a topic with its facts, and nothing is compared with a post', async () => {
    start('?company=nvidia');
    press(await within(await about()).findByRole('button', { name: /^Benefits & compensation/ }));
    expect(within(await about()).getByText('Soft PTO cap', { selector: 'p' })).toBeTruthy();
    expect(within(await about()).queryByText(/the post/)).toBeNull();
  });
});

describe('a phone', () => {
  beforeEach(() => { phone = true; });
  it('over a page that hides the bottom bar, the company keeps it', async () => {
const one = { id: 1, name: 'S', queries: 'a', sites: 'x.io', everyHours: 24, cap: 15, nextRunAt: null, running: false, last: null, adapters: [] };
    server.use(http.get('*/api/searches', () => HttpResponse.json({ searches: [one] })), http.get('*/api/searches/:id/runs', () => HttpResponse.json({ runs: [], olderCount: 0 })));
    start('?tab=searches&search=1&srun=5&company=nvidia');
    await list();
    await wait(100);
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy();
  });
  it('the list, a job, its next, back on that row; the research; out to the job', async () => {
    start('?job=12');
    await shows(12);
    press(await nameLink());
    await url('?company=nvidia');
    await list();
    expect(screen.queryByRole('banner')?.closest('.hidden')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy();
    await open(14);
    expect(step()).toBe('5 of 7');
    press(within(pane()).getByRole('button', { name: 'Next job' }));
    await shows(15); // a filtered one, folded away until now
    const [back] = within(pane()).getAllByRole('button');
    expect(back.textContent).toBe('NVIDIA');
    press(back);
    await url('?company=nvidia');
    await waitFor(() => expect(document.activeElement).toBe(row(15)));
    press(within(await list()).getByRole('button', { name: /^About/ }));
    await url('?company=nvidia&about=1');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('About NVIDIA'));
    const n = window.history.state.n;
    press(within(screen.getByRole('region', { name: 'About NVIDIA' })).getByRole('button', { name: 'NVIDIA' }));
    await url('?company=nvidia');
    await waitFor(() => expect(window.history.state.n).toBe(n - 1));
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.about).toBeDefined());
    expect(within(await list()).getByRole('button', { name: 'Back' }).getAttribute('title')).toBeNull();
    await out('Back');
    await url('?job=12');
    await shows(12);
    await waitFor(() => expect(document.activeElement?.hasAttribute('data-company-name')).toBe(true));
  });
  it('the name in one of its jobs is a way back to the page under it', async () => {
    start('?job=12');
    await shows(12);
    press(await nameLink());
    const n = window.history.state.n;
    await open(14);
    press(await found('[data-company-name]', pane)); // not the Back beside it, which says the same
    await url('?company=nvidia');
    await waitFor(() => expect(window.history.state.n).toBe(n)); // gone back to it, not opened again on top
    await out('Back');
    await url('?job=12');
  });
  it('an answer about another of its jobs, opened from its message: the job, then the chat, both in the company', async () => {
    const msg = (id: number, role: string) => ({ id, role, text: 'Because.', outcome: 'done', error: null, at: '2026-11-30T10:00:00.000Z', trace: EMPTY_TRACE });
    server.use(http.get('*/api/jobs/13/chat', () => HttpResponse.json({ messages: [msg(1, 'user'), msg(2, 'assistant')], busy: false, sources: [] })));
    sessionStorage.setItem('jh.chatAsked', JSON.stringify({ 13: { from: '', about: 'Role 13', startedAt: Date.now(), q: 'why' } }));
    start('?job=12');
    await shows(12);
    press(await nameLink());
    await list();
    press(await screen.findByRole('button', { name: 'Open' }));
    await url('?company=nvidia&job=13&chat=13');
    expect(window.history.state.co).toEqual({ at: 0 });
    await pop(() => window.history.back());
    await url('?company=nvidia&job=13');
    expect(window.history.state.co).toEqual({ at: 0 });
    await pop(() => window.history.back());
    await out('Back');
    await url('?job=12');
  });
});

describe('the open job\'s row, and the focus', () => {
  const scrolled = (within_ = '[data-company-list]') => {
    const rows: (string | undefined)[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) { if (this.matches('article') && this.closest(within_)) rows.push(this.dataset.jobId); });
    return rows;
  };
  const UNDER = '[role="tabpanel"]';
  it('a poll does not pull the company\'s list back to it', async () => {
    const rows = scrolled();
    const qc = testQueryClient();
    at('?company=nvidia&job=12');
    render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
    await shows(12);
    jobs = jobs.map((j) => (j.id === 12 ? { ...j, score: 9.9 } : j));
    await act(() => qc.invalidateQueries({ queryKey: ['jobs'] }));
    await waitFor(() => expect(step()).toBe('2 of 7'));
    await wait(100);
    expect(rows).toEqual(['12']);
  });
  it.each([12, 11])('the way out from job %i leaves the list under the company where it was', async (id) => {
    const rows = scrolled(UNDER);
    start('?job=12');
    await shows(12);
    press(await nameLink());
    await list();
    if (id !== 12) await open(id);
    rows.length = 0;
    await out('To decide');
    await gone();
    await shows(12);
    await wait(100);
    expect(rows).toEqual([]);
  });
  it.each(['a phone', 'the list stepped aside for the chat'])('%s cannot bring a row into sight: it comes as the company goes', async (how) => {
    if (how === 'a phone') phone = true; else narrow = true;
    const rows = scrolled(UNDER);
    start(how === 'a phone' ? '?job=12' : '?job=12&chat=12');
    await shows(12);
    press(await nameLink());
    await list();
    phone = narrow = false; // turned wide: the next render reads it
    await open(11);
    expect(rows).toEqual([]);
    await out(/^(To decide|Back)$/);
    await gone();
    await waitFor(() => expect(rows).toEqual(['12']));
  });
  it('a job the list under has not shown is brought into sight as the company goes', async () => {
    const rows = scrolled(UNDER);
    start('?company=nvidia&job=12'); // nothing under it has been looked at
    await shows(12);
    await out('To decide');
    await gone();
    await waitFor(() => expect(rows).toEqual(['12']));
  });
  it.each(['?job=12&chat=12', '?company=nvidia&job=12&chat=12'])('%s, the list stepped aside: a search keeps its top', async (q) => {
    narrow = true;
    const rows = scrolled('[data-search-results]');
    start(q);
    await shows(12);
    await screen.findByRole('heading', { name: /^Ask about/ });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'n' } });
    await waitFor(() => expect(document.querySelector('[data-search-results] article[data-job-id="12"]')).toBeTruthy());
    await wait(100);
    expect(rows).toEqual([]);
  });
  it('is brought into sight when its company opens, and when a step reaches a folded one', async () => {
    const rows = scrolled();
    start('?job=14');
    await shows(14);
    press(await nameLink());
    await list();
    await waitFor(() => expect(rows).toEqual(['14']));
    press(within(pane()).getByRole('button', { name: 'Next job' }));
    await shows(15);
    await waitFor(() => expect(rows).toEqual(['14', '15']));
  });
  it('the filtered fold stays open once a step has been in it, and a press still closes it', async () => {
    start('?company=nvidia&job=15');
    await shows(15);
    const fold = () => within(document.querySelector<HTMLElement>('[data-company-list]')!).getByRole('button', { name: /^Filtered by/ });
    press(fold());
    expect([fold().getAttribute('aria-expanded'), row(15)]).toEqual(['false', null]);
    press(fold());
    await open(14);
    expect(row(15)).toBeTruthy();
  });
  it('left on nothing on a phone\'s research, goes to its heading', async () => {
    phone = true;
    start('?company=nvidia&about=1');
    const h = await screen.findByRole('heading', { name: 'About NVIDIA' });
    await waitFor(() => expect(document.activeElement).toBe(h));
    h.blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(h));
  });
  it('an Undo of a follow-up, with another job open, goes to the job\'s row in the company', async () => {
    server.use(http.patch('*/api/jobs/:id', async ({ params, request }) => {
      const body = (await request.json()) as Partial<JobSummary>;
      jobs = jobs.map((j) => (j.id === Number(params.id) ? { ...j, ...body } : j));
      return HttpResponse.json(detail(Number(params.id), jobs.find((j) => j.id === Number(params.id))!));
    }));
    start('?company=nvidia&job=11');
    await shows(11);
    await wait(); // as act_: a press on a job just drawn is not taken
    fireEvent.keyDown(within(pane()).getByRole('button', { name: /^More actions/ }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Set follow-up' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^In 3 days/ }));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    await open(12);
    await wait();
    press(undo);
    await waitFor(() => expect(document.activeElement).toBe(row(11)));
  });
});

describe('what moves with the company, and what stays', () => {
  it('a decision answered after the company has gone moves nobody', async () => {
    let answer = () => undefined as void;
    server.use(http.patch('*/api/jobs/:id/status', () => new Promise<Response>((done) => { answer = () => done(HttpResponse.json({ eventId: 7 })); })));
    window.history.replaceState(null, '', '?company=nvidia&job=12');
    render(<QueryClientProvider client={testQueryClient()}><App /></QueryClientProvider>);
    await shows(12);
    await act_('Pass');
    await out('To decide'); // a link's own: dropped where it stands, with the job
    await gone();
    await act(async () => answer());
    await wait();
    await shows(12);
    await url('?job=12');
  });
  it('over the links that could not be read, their page does not stand where the research does', async () => {
    start('?list=unread&company=nvidia');
    await screen.findByRole('heading', { name: 'About NVIDIA' });
    expect(screen.queryByRole('region', { name: 'Links that could not be read' })).toBeNull();
  });
  it('with the chat open and too little room, its list steps aside', async () => {
    narrow = true;
    start('?company=nvidia&job=12&chat=12');
    await shows(12);
    await screen.findByRole('heading', { name: /^Ask about/ });
    expect((await screen.findByText('7 jobs')).closest('.invisible')).toBeTruthy();
  });
});

describe('a job whose post closed', () => {
  const closing = (id: number, unseen = false) => ({ jobId: id, eventId: 100 + id, at: '2026-11-20T10:00:00.000Z', reason: { code: 'gone' as const, status: 404 }, unseen });
  const shut = { status: 'done', outcome: 'Abandoned', appMoved: true, statusChangedAt: '2026-11-20T10:00:00.000Z' } as const;
  let closed: ReturnType<typeof closing>[], kept: unknown[], seenUpTo: unknown[];
  beforeEach(() => {
    closed = []; kept = []; seenUpTo = [];
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs, noProfile: false, rejected: [], closed, line: 5 })),
      http.post('*/api/jobs/rejected/ok', async ({ request }) => { kept.push(await request.json()); closed = []; return HttpResponse.json({}); }),
      http.post('*/api/post-check/seen', async ({ request }) => { seenUpTo.push(await request.json()); return HttpResponse.json({}); }),
    );
  });
  const close = (id: number) => { jobs = jobs.map((j) => (j.id === id ? { ...j, ...shut } : j)); closed = [closing(id)]; };
  const buttons = (name: string) => within(pane()).queryByRole('button', { name });

  it('stands among the filtered, in those words, and opens with that bar', async () => {
    close(12);
    start('?company=nvidia');
    fireEvent.click(await within(await list()).findByRole('button', { name: /Filtered by the app 3/ }));
    expect(row(12).textContent).toContain('Filtered Nov 20');
    expect(row(12).textContent).not.toMatch(/Rejected|Passed/);
    await open(12);
    await within(pane()).findByText('Post closed.');
    expect(buttons('Keep out')).toBeTruthy();
    expect(buttons('Move to Inbox')).toBeTruthy();
    expect(buttons('Pass')).toBeNull();
  });

  it('closing while the page is open moves its row, not the job, its buttons or its number; Pass goes on to an open one', async () => {
    const qc = testQueryClient();
    at('?company=nvidia&job=12');
    render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
    await shows(12);
    expect(step()).toBe('3 of 7');
    close(12);
    await act(() => qc.invalidateQueries({ queryKey: ['jobs'] }));
    await within(pane()).findByText('Post closed.');
    await waitFor(() => expect(row(12)?.textContent).toContain('Filtered'));
    expect(row(12).querySelector('[aria-current="true"]')).toBeTruthy();
    expect(step()).toBe('3 of 7');
    expect(buttons('Pass')).toBeTruthy();
    expect(buttons('Move to Inbox')).toBeNull();
    await act_('Pass'); // a Keep out: the post is closed
    await shows(11); // 13 to 16 are decided already
    expect(kept).toEqual([{ items: [{ jobId: 12, eventId: 112 }] }]);
  });

  it('a Filtered list under the page has shown nothing: it is marked seen on the way out', async () => {
    jobs = jobs.map((j) => (j.id === 2 ? { ...j, ...shut } : j));
    closed = [closing(2, true)];
    start('?list=filtered&company=nvidia');
    await list();
    await wait();
    expect(seenUpTo).toEqual([]);
    await out('Filtered');
    await waitFor(() => expect(seenUpTo).toEqual([{ upTo: closing(2).at }]));
  });
});
