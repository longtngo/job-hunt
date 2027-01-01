import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { JobSummary } from '@jh/shared';
import { toast } from '@/lib/messages';
import { server } from '../test/setup';
import { detail, job, testQueryClient } from '../test/fixtures';
import App from './app';

// The job beside the Inbox's list: which job shows, what that writes, and where it goes after a decision.
let jobs: JobSummary[];
let viewed: number[][];
const before = new Map<number, JobSummary['status']>();
beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  viewed = [];
  jobs = [job(1, { company: 'Acme', score: 9, isNew: true }), job(2, { company: 'Beta', score: 8 }), job(3, { company: 'Cyan', score: 7 })];
  const set = (id: number, status: JobSummary['status']) => { jobs = jobs.map((j) => (j.id === id ? { ...j, status } : j)); };
  server.use(
    http.get('*/api/jobs', () => HttpResponse.json({ jobs, noProfile: false, rejected: [], line: 5 })),
    http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id), jobs.find((j) => j.id === Number(params.id))))),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
    http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
    http.get('*/api/profile', () => HttpResponse.json({})),
    http.post('*/api/jobs/viewed', async ({ request }) => { viewed.push(((await request.json()) as { ids: number[] }).ids); return HttpResponse.json({}); }),
    http.patch('*/api/jobs/:id/status', async ({ params, request }) => {
      const id = Number(params.id);
      before.set(id, jobs.find((j) => j.id === id)!.status);
      set(id, ((await request.json()) as { status: JobSummary['status'] }).status);
      return HttpResponse.json({ eventId: 7 });
    }),
    http.post('*/api/jobs/:id/status/undo', ({ params }) => { set(Number(params.id), before.get(Number(params.id))!); return HttpResponse.json(detail(Number(params.id))); }),
  );
});

// Messages live outside the page: one left over would offer a second Undo.
afterEach(() => { act(() => { toast.dismiss(); }); });
let qc: ReturnType<typeof testQueryClient>;
const renderApp = () => render(<QueryClientProvider client={(qc = testQueryClient())}><App /></QueryClientProvider>);
const pane = () => screen.getByRole('region', { name: 'Open job' });
/** The job the pane shows, once it has loaded: its actions name the company. */
const shows = (company: string) => screen.findByRole('toolbar', { name: `Actions for ${company}` });
const row = (id: number) => document.querySelector<HTMLElement>(`article[data-job-id="${id}"]`)!;
const later = () => act(() => new Promise<void>((r) => setTimeout(r, 400))); // past the guard against a second press
const press = async (name: string) => { await later(); const b = within(pane()).getByRole('button', { name }); b.focus(); fireEvent.click(b); };
const stored = (v: 'stay' | 'close') => localStorage.setItem('jh.afterMove', JSON.stringify(v));

it('on arrival the first job shows, with no address and not marked seen until the user presses something in it', async () => {
  renderApp();
  await shows('Acme');
  expect(row(1).getAttribute('aria-current')).toBe('true');
  fireEvent.keyDown(document.body, { key: 'Shift' }); // acting elsewhere on the page is not opening this job
  await later();
  expect(window.location.search).toBe('');
  expect(viewed).toEqual([]);
  fireEvent.pointerDown(within(pane()).getByRole('heading', { level: 2, name: 'Engineer' }));
  await waitFor(() => expect(window.location.search).toBe('?job=1'));
  await waitFor(() => expect(viewed).toEqual([[1]]));
});

it('a job the address names takes focus on its heading', async () => {
  window.history.replaceState(null, '', '/?job=2');
  renderApp();
  await shows('Beta');
  await waitFor(() => expect(document.activeElement).toBe(within(pane()).getByRole('heading', { level: 2, name: 'Engineer' })));
  window.history.replaceState(null, '', '/');
});

it('the default opens the next job after each decision, the one before at the end, and each Undo comes back to its job', async () => {
  renderApp();
  await shows('Acme');
  await press('Pass');
  await shows('Beta');
  expect(window.location.search).toBe('?job=2');
  await press('Pass');
  await shows('Cyan');
  expect(within(pane()).queryByRole('button', { name: 'Next job' })).toBeNull(); // one job left: nothing to step to
  await press('Pass');
  await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
  expect(window.location.search).toBe('');
});

it('Undo returns to the job it brings back', async () => {
  renderApp();
  await shows('Acme');
  await press('I applied');
  await shows('Beta');
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await shows('Acme');
  await waitFor(() => expect(window.location.search).toBe('?job=1'));
  expect(row(1).getAttribute('aria-current')).toBe('true');
});

it('previous and next step through the list, with the place in it', async () => {
  renderApp();
  await shows('Acme');
  const step = () => pane().querySelector('[data-step]')!.textContent;
  expect(step()).toBe('1 of 3');
  expect(within(pane()).getByRole('button', { name: 'Previous job' }).getAttribute('aria-disabled')).toBe('true');
  await press('Next job');
  await shows('Beta');
  expect(step()).toBe('2 of 3');
  await waitFor(() => expect(document.activeElement?.hasAttribute('data-job-title')).toBe(true));
});

it('Stay keeps the decided job, with Next job', async () => {
  stored('stay');
  renderApp();
  await shows('Acme');
  await press('I applied');
  await waitFor(() => expect(within(pane()).getByRole('button', { name: 'Stage: Applied. Change' })).toBeTruthy());
  await waitFor(() => expect(row(1)).toBeNull());
  expect(window.location.search).toBe('?job=1');
  await press('Next job');
  await shows('Beta');
});

it('Close leaves no job, focuses the next row, and J opens it', async () => {
  stored('close');
  renderApp();
  await shows('Acme');
  await press('I applied');
  await screen.findByRole('heading', { name: 'Pick a job' });
  await waitFor(() => expect(document.activeElement).toBe(row(2)));
  fireEvent.keyDown(row(2), { key: 'j' });
  await shows('Beta');
});

it('a job passed from its own row while open moves on the same way, and focus stays in the list', async () => {
  renderApp();
  await shows('Acme');
  fireEvent.click(row(2));
  await shows('Beta');
  const pass = within(row(2)).getByRole('button', { name: 'Pass on Beta' });
  pass.focus();
  fireEvent.click(pass);
  await shows('Cyan');
  await waitFor(() => expect(document.activeElement).toBe(row(3)));
});

it('a refetch that takes the open job out of the list keeps it on screen and offers the next', async () => {
  renderApp();
  await shows('Acme');
  fireEvent.click(row(2));
  await shows('Beta');
  jobs = jobs.map((j) => (j.id === 2 ? { ...j, status: 'applied' } : j));
  await act(() => qc.invalidateQueries({ queryKey: ['jobs'] }));
  await waitFor(() => expect(row(2)).toBeNull());
  await shows('Beta');
  await press('Next job');
  await shows('Cyan'); // the one now where Beta was
});

it('another list closes the job and shows that list\'s first; a search hides the job and brings it back', async () => {
  jobs.push(job(4, { company: 'Dune', status: 'snoozed' }));
  renderApp();
  await shows('Acme');
  fireEvent.click(row(2));
  await shows('Beta');
  const find = screen.getByRole('searchbox', { name: 'Find a job' });
  fireEvent.change(find, { target: { value: 'cyan' } });
  expect(screen.queryByRole('region', { name: 'Open job' })).toBeNull();
  fireEvent.change(find, { target: { value: '' } });
  await shows('Beta');
  fireEvent.click(screen.getByRole('button', { name: 'Snoozed 1' }));
  await shows('Dune');
  expect(window.location.search).toBe('?list=snoozed');
});

it('the divider takes arrow keys and Enter, and the width is remembered', async () => {
  const first = renderApp();
  const divider = () => screen.getByRole('separator', { name: 'Resize the list' });
  await waitFor(() => expect(divider()).toBeTruthy());
  const now = () => Number(divider().getAttribute('aria-valuenow'));
  const normal = now();
  fireEvent.keyDown(divider(), { key: 'ArrowRight' });
  expect(now()).toBe(normal + 16);
  fireEvent.keyDown(divider(), { key: 'ArrowLeft', shiftKey: true });
  expect(now()).toBe(normal + 16 - 64);
  first.unmount();
  renderApp();
  await waitFor(() => expect(now()).toBe(normal - 48));
  fireEvent.keyDown(divider(), { key: 'Enter' }); // a width was set: back to normal
  expect(now()).toBe(normal);
  fireEvent.doubleClick(divider()); // normal: the widest
  expect(now()).toBe(Number(divider().getAttribute('aria-valuemax')));
});

// A held answer: the server does not reply until the test says so.
const gate = () => { let open: () => void = () => undefined; const wait = new Promise<void>((r) => { open = r; }); return { wait, open: () => act(async () => { open(); await new Promise((r) => setTimeout(r, 100)); }) }; };
const title = () => within(pane()).getByRole('heading', { level: 2, name: 'Engineer' });
const undoButton = () => screen.findByRole('button', { name: 'Undo' });
const rejected = () => jobs.map((j) => ({ jobId: j.id, eventId: 100 + j.id, score: 4, refresh: false, at: `2026-11-19T10:00:${String(j.id).padStart(2, '0')}.000Z`, below: 5 }));
const serveFiltered = () => {
  const kept = new Set<number>();
  server.use(
    http.get('*/api/jobs', () => HttpResponse.json({ jobs, noProfile: false, rejected: rejected().filter((e) => !kept.has(e.jobId)), line: 5 })),
    http.post('*/api/jobs/rejected/ok', async ({ request }) => { for (const i of ((await request.json()) as { items: { jobId: number }[] }).items) { kept.add(i.jobId); jobs = jobs.map((j) => (j.id === i.jobId ? { ...j, status: 'done' } : j)); } return HttpResponse.json({}); }),
    http.post('*/api/jobs/rejected/ok/undo', async ({ request }) => { for (const i of ((await request.json()) as { items: { jobId: number }[] }).items) { kept.delete(i.jobId); jobs = jobs.map((j) => (j.id === i.jobId ? { ...j, status: 'ingested' } : j)); } return HttpResponse.json({}); }),
  );
};

it('a press on the row of the open job arms no later move of focus', async () => {
  renderApp();
  await shows('Acme');
  fireEvent.click(row(2));
  await shows('Beta');
  await waitFor(() => expect(document.activeElement).toBe(title()));
  fireEvent.click(row(2)); // already open: nothing renders
  const tab = within(pane()).getByRole('tab', { name: 'Job post' });
  tab.focus();
  await act(() => qc.invalidateQueries({ queryKey: ['jobs'] }));
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a job' }), { target: { value: ' ' } }); // a render of the app
  await later();
  expect(document.activeElement).toBe(tab);
});

it('a Pass answered after the person opened another job moves nothing', async () => {
  const g = gate();
  server.use(http.patch('*/api/jobs/1/status', async () => { await g.wait; return HttpResponse.json({ eventId: 7 }); }));
  renderApp();
  await shows('Acme');
  await press('Pass');
  fireEvent.click(row(3));
  await shows('Cyan');
  await g.open();
  expect(window.location.search).toBe('?job=3');
  await shows('Cyan');
});

it('an Undo answered after the person opened another job moves nothing', async () => {
  const g = gate();
  server.use(http.post('*/api/jobs/1/status/undo', async () => { await g.wait; return HttpResponse.json(detail(1)); }));
  renderApp();
  await shows('Acme');
  await press('Pass');
  await shows('Beta');
  fireEvent.click(await undoButton());
  fireEvent.click(row(3));
  await shows('Cyan');
  await g.open();
  expect(window.location.search).toBe('?job=3');
});

it('Undo after a change of list opens the job in its own list', async () => {
  jobs.push(job(4, { company: 'Dune', status: 'snoozed' }));
  renderApp();
  await shows('Acme');
  await press('Pass');
  await shows('Beta');
  fireEvent.click(screen.getByRole('button', { name: 'Snoozed 1' }));
  await shows('Dune');
  fireEvent.click(await undoButton());
  await shows('Acme');
  expect(window.location.search).toBe('?job=1');
});

it('Undo from another page restores the job and stays there', async () => {
  renderApp();
  await shows('Acme');
  await press('Pass');
  await shows('Beta');
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Searches' }), { button: 0 });
  await waitFor(() => expect(window.location.search).toBe('?tab=searches'));
  fireEvent.click(await undoButton());
  await waitFor(() => expect(jobs[0].status).toBe('ingested'));
  await later();
  expect(window.location.search).toBe('?tab=searches');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('Keep out in Filtered follows "After you decide", and its Undo comes back', async () => {
  serveFiltered();
  window.history.replaceState(null, '', '/?list=filtered');
  renderApp();
  await shows('Cyan'); // newest first
  await press('Keep out');
  await shows('Beta');
  fireEvent.click(await undoButton());
  await shows('Cyan');
});

it('Filtered past its first 20: next draws the row it steps to, and Archive there goes on', async () => {
  jobs = Array.from({ length: 26 }, (_, i) => job(i + 1, { company: `Co${i + 1}`, score: 4 }));
  serveFiltered();
  server.use(http.patch('*/api/jobs/:id', ({ params }) => { jobs = jobs.filter((j) => j.id !== Number(params.id)); return HttpResponse.json({}); }));
  window.history.replaceState(null, '', '/?list=filtered&job=7'); // the 20th: newest first
  renderApp();
  await shows('Co7');
  await press('Next job');
  await shows('Co6');
  await waitFor(() => expect(row(6)).toBeTruthy());
  await later();
  fireEvent.pointerDown(within(pane()).getByRole('button', { name: /^More actions/ }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  await shows('Co5');
});

it('a form left with its job comes back as it was: an interview round, and a company name', async () => {
  renderApp();
  await shows('Acme');
  fireEvent.click(row(1));
  const to = async (name: RegExp) => fireEvent.mouseDown(within(pane()).getByRole('tab', { name }), { button: 0 });
  await to(/^Progress/);
  fireEvent.click(within(pane()).getByRole('button', { name: 'Add a round' }));
  fireEvent.change(within(pane()).getByLabelText('What kind of round'), { target: { value: 'Technical' } });
  await to(/^Company/);
  fireEvent.click(await within(pane()).findByRole('button', { name: /^(Not the company\?|I know the company)$/ }));
  fireEvent.change(within(pane()).getByRole('textbox', { name: 'Company name' }), { target: { value: 'Globex' } });
  fireEvent.click(row(2));
  await shows('Beta');
  fireEvent.click(row(1));
  await shows('Acme');
  await to(/^Progress/);
  expect(within(pane()).getByLabelText<HTMLInputElement>('What kind of round').value).toBe('Technical');
  await to(/^Company/);
  expect(within(pane()).getByRole<HTMLInputElement>('textbox', { name: 'Company name' }).value).toBe('Globex');
});

it('Forward onto a job opened from the results shows the job, not the results', async () => {
  renderApp();
  await shows('Acme');
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a job' }), { target: { value: 'beta' } });
  fireEvent.click(await screen.findByRole('button', { name: /Beta/ }));
  await shows('Beta');
  act(() => window.history.back());
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Open job' })).toBeNull());
  act(() => window.history.forward());
  await shows('Beta');
  expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Find a job' }).value).toBe('');
});

it('a new better job does not take the place of the first one on show', async () => {
  renderApp();
  await shows('Acme');
  jobs = [job(4, { company: 'Dune', score: 10 }), ...jobs];
  await act(() => qc.invalidateQueries({ queryKey: ['jobs'] }));
  await waitFor(() => expect(row(4)).toBeTruthy());
  await shows('Acme');
  expect(row(1).getAttribute('aria-current')).toBe('true');
});

it('the first job stays once the pointer was over it, though it was answered elsewhere', async () => {
  renderApp();
  await shows('Acme');
  fireEvent.pointerMove(title());
  jobs = jobs.map((j) => (j.id === 1 ? { ...j, status: 'applied' } : j));
  await act(() => qc.invalidateQueries({ queryKey: ['jobs'] }));
  await waitFor(() => expect(within(pane()).getByRole('button', { name: 'Stage: Applied. Change' })).toBeTruthy());
  expect(within(pane()).getByRole('button', { name: 'Next job' })).toBeTruthy();
  expect(window.location.search).toBe('');
});

it('Undo of a Pass from the open job\'s own row comes back to it', async () => {
  renderApp();
  await shows('Acme');
  fireEvent.click(row(2));
  await shows('Beta');
  fireEvent.click(within(row(2)).getByRole('button', { name: 'Pass on Beta' }));
  await shows('Cyan');
  fireEvent.click(await undoButton());
  await shows('Beta');
  expect(window.location.search).toBe('?job=2');
});

it('a refused Pass from the open job\'s row stays on it', async () => {
  server.use(http.patch('*/api/jobs/2/status', () => HttpResponse.json({ message: 'no' }, { status: 500 })));
  renderApp();
  await shows('Acme');
  fireEvent.click(row(2));
  await shows('Beta');
  fireEvent.click(within(row(2)).getByRole('button', { name: 'Pass on Beta' }));
  await screen.findByRole('button', { name: 'Try again' });
  await later();
  expect(window.location.search).toBe('?job=2');
});

it('the next job is read ahead, so it shows at the answer though its own read is held up', async () => {
  renderApp();
  await shows('Acme');
  await waitFor(() => expect(qc.getQueryData(['job', 2])).toBeTruthy());
  expect(qc.getQueryState(['job', 3])).toBeUndefined(); // one ahead, not the whole list
  server.use(http.get('*/api/jobs/:id', () => new Promise<never>(() => undefined)));
  await press('Pass');
  await shows('Beta');
});

it('the job read ahead follows the list: a better one that arrives, the one before at the end; kept while a post is read for an hour', async () => {
  renderApp();
  await shows('Acme');
  jobs = [jobs[0], job(4, { company: 'Dune', score: 8.5 }), ...jobs.slice(1)];
  await act(() => qc.invalidateQueries({ queryKey: ['jobs'] }));
  await waitFor(() => expect(qc.getQueryData(['job', 4])).toBeTruthy());
  expect(qc.getQueryCache().find({ queryKey: ['job', 4] })!.gcTime).toBe(3_600_000);
  qc.removeQueries({ queryKey: ['job', 2] });
  fireEvent.click(row(3));
  await shows('Cyan');
  await waitFor(() => expect(qc.getQueryData(['job', 2])).toBeTruthy());
});

// The clock is set by hand: the save is answered `answered` ms after the first press, the second press comes `second` ms after it.
it.each([['press', 80, 351, 1], ['press', 80, 480, 1], ['press', 600, 601, 1], ['press', 80, 700, 2], ['press', 300, 700, 2], ['key', 80, 351, 2]])('a second %s, the save taking %i ms: %i ms after the first it passes %i in all', async (how, answered, second, passed) => {
  let now = 100_000, save!: () => void;
  const saved = new Promise<void>((r) => { save = r; });
  const sent: number[] = [];
  server.use(http.patch('*/api/jobs/:id/status', async ({ params }) => {
    sent.push(Number(params.id));
    await saved;
    jobs = jobs.map((j) => (j.id === Number(params.id) ? { ...j, status: 'done' } : j));
    return HttpResponse.json({ eventId: 7 });
  }));
  renderApp();
  await shows('Acme');
  await waitFor(() => expect(qc.getQueryData(['job', 2])).toBeTruthy());
  await later();
  const clocks = [vi.spyOn(performance, 'now').mockImplementation(() => now), vi.spyOn(Date, 'now').mockImplementation(() => 1.8e12 + now)];
  try {
    const tap = () => fireEvent.click(within(pane()).getByRole('button', { name: 'Pass' }), { detail: how === 'key' ? 0 : 1 });
    tap();
    now += answered;
    save();
    await shows('Beta');
    now = 100_000 + second;
    tap();
    await later();
    expect(sent).toEqual([1, 2].slice(0, passed));
  } finally { clocks.forEach((c) => c.mockRestore()); }
});

it.each(['stay', 'close'] as const)('nothing is read ahead when the setting is %s', async (setting) => {
  stored(setting);
  renderApp();
  await shows('Acme');
  await later();
  expect(qc.getQueryState(['job', 2])).toBeUndefined();
});

it('the job beside the list keeps its 480 px', async () => {
  renderApp();
  await shows('Acme');
  const divider = screen.getByRole('separator', { name: 'Resize the list' });
  fireEvent.keyDown(divider, { key: 'End' });
  expect(Number(divider.getAttribute('aria-valuenow'))).toBe(window.innerWidth - 480);
});

it('Escape in the pane drops a score edit and keeps the job', async () => {
  renderApp();
  await shows('Acme');
  fireEvent.click(row(2));
  await shows('Beta');
  fireEvent.click(within(pane()).getByRole('button', { name: 'Edit scores' }));
  expect(within(pane()).getByRole('button', { name: 'Cancel' })).toBeTruthy();
  fireEvent.keyDown(title(), { key: 'Escape' }); // from the job, outside the edit's own box
  await waitFor(() => expect(within(pane()).getByRole('button', { name: 'Edit scores' })).toBeTruthy());
  expect(window.location.search).toBe('?job=2');
});

const later2 = () => act(() => new Promise<void>((r) => setTimeout(r, 100)));
const tabTo = (name: RegExp) => fireEvent.mouseDown(within(pane()).getByRole('tab', { name }), { button: 0 });
const goTo = async (id: number, company: string) => { fireEvent.click(row(id)); await shows(company); await later2(); };
const round = (o: object = {}) => ({ id: 31, n: 1, kind: 'Screen', scheduledAt: null, people: [], notes: 'old', outcome: null, ...o });

it('Save and move to Inbox, answered after the person opened another job, moves nothing', async () => {
  serveFiltered();
  const g = gate();
  server.use(
    http.put('*/api/jobs/3/scores', async () => { await g.wait; return HttpResponse.json({}); }),
    http.post('*/api/jobs/3/move-back', () => HttpResponse.json({})),
  );
  window.history.replaceState(null, '', '/?list=filtered');
  renderApp();
  await shows('Cyan');
  await later();
  fireEvent.click(within(pane()).getByRole('button', { name: 'Edit scores' }));
  for (const range of pane().querySelectorAll('input[type="range"]')) fireEvent.change(range, { target: { value: '10' } });
  fireEvent.click(within(pane()).getByRole('button', { name: 'Save and move to Inbox' }));
  await goTo(1, 'Acme');
  await g.open();
  expect(window.location.search).toBe('?list=filtered&job=1');
});

it('the icon on the open job\'s row in Filtered follows "After you decide"; another row\'s keeps the open job', async () => {
  serveFiltered();
  server.use(http.post('*/api/jobs/:id/move-back', ({ params }) => { jobs = jobs.map((j) => (j.id === Number(params.id) ? { ...j, status: 'done' } : j)); server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs, noProfile: false, rejected: rejected().filter((e) => jobs.find((j) => j.id === e.jobId)!.status !== 'done'), line: 5 }))); return HttpResponse.json({}); }));
  window.history.replaceState(null, '', '/?list=filtered');
  renderApp();
  await shows('Cyan');
  await goTo(2, 'Beta');
  fireEvent.click(within(row(3)).getByRole('button', { name: 'Move to Inbox: Cyan' }));
  await waitFor(() => expect(row(3)).toBeNull());
  expect(window.location.search).toBe('?list=filtered&job=2');
  fireEvent.click(within(row(2)).getByRole('button', { name: 'Move to Inbox: Beta' }));
  await shows('Acme');
});

it('a round being saved cannot be saved again from another look at the job, and the form closes when it lands', async () => {
  const g = gate();
  let posts = 0;
  server.use(http.post('*/api/jobs/1/rounds', async () => { posts++; await g.wait; return HttpResponse.json({}); }));
  renderApp();
  await shows('Acme');
  await goTo(1, 'Acme');
  tabTo(/^Progress/);
  fireEvent.click(within(pane()).getByRole('button', { name: 'Add a round' }));
  fireEvent.change(within(pane()).getByLabelText('What kind of round'), { target: { value: 'Technical' } });
  fireEvent.click(within(pane()).getByRole('button', { name: 'Save round' }));
  await goTo(2, 'Beta');
  await goTo(1, 'Acme');
  tabTo(/^Progress/);
  const again = within(pane()).getByRole<HTMLButtonElement>('button', { name: 'Saving...' });
  expect(again.disabled || again.getAttribute('aria-disabled') === 'true').toBe(true);
  await g.open();
  await waitFor(() => expect(within(pane()).queryByRole('button', { name: /^(Save round|Saving\.\.\.)$/ })).toBeNull());
  expect(posts).toBe(1);
});

it('a round save that lands while the job is away drops its draft', async () => {
  const g = gate();
  server.use(http.post('*/api/jobs/1/rounds', async () => { await g.wait; return HttpResponse.json({}); }));
  renderApp();
  await shows('Acme');
  await goTo(1, 'Acme');
  tabTo(/^Progress/);
  fireEvent.click(within(pane()).getByRole('button', { name: 'Add a round' }));
  fireEvent.change(within(pane()).getByLabelText('What kind of round'), { target: { value: 'Technical' } });
  fireEvent.click(within(pane()).getByRole('button', { name: 'Save round' }));
  await goTo(2, 'Beta');
  await g.open();
  await goTo(1, 'Acme');
  tabTo(/^Progress/);
  expect(within(pane()).queryByLabelText('What kind of round')).toBeNull();
});

it('an edit keeps only what the person changed: the rest follows the round as it now is', async () => {
  let saved = round();
  server.use(http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id), { ...jobs.find((j) => j.id === Number(params.id)), rounds: Number(params.id) === 1 ? [saved as never] : [] }))));
  renderApp();
  await shows('Acme');
  await goTo(1, 'Acme');
  tabTo(/^Progress/);
  const edit = () => fireEvent.click(within(pane()).getByRole('button', { name: 'Edit round 1' }));
  edit();
  await goTo(2, 'Beta');
  await goTo(1, 'Acme');
  tabTo(/^Progress/);
  expect(within(pane()).queryByLabelText('What kind of round')).toBeNull(); // nothing changed: no draft
  edit();
  fireEvent.change(within(pane()).getByLabelText('What kind of round'), { target: { value: 'Mine' } });
  await goTo(2, 'Beta');
  saved = round({ kind: 'Screen 2', notes: 'changed elsewhere' });
  await act(() => qc.invalidateQueries({ queryKey: ['job'] }));
  await goTo(1, 'Acme');
  tabTo(/^Progress/);
  expect(within(pane()).getByLabelText<HTMLInputElement>('What kind of round').value).toBe('Mine');
  await waitFor(() => expect(within(pane()).getByLabelText<HTMLTextAreaElement>('Notes for round').value).toBe('changed elsewhere'));
});

const companyBox = async () => { tabTo(/^Company/); fireEvent.click(await within(pane()).findByRole('button', { name: /^(Not the company\?|I know the company)$/ })); };
const nameBox = () => within(pane()).queryByRole<HTMLInputElement>('textbox', { name: 'Company name' });

it('a company name saved while the job was away does not come back as an unsaved box', async () => {
  const g = gate();
  server.use(http.post('*/api/jobs/1/run', async () => { await g.wait; return HttpResponse.json({}); }));
  renderApp();
  await shows('Acme');
  await goTo(1, 'Acme');
  await companyBox();
  fireEvent.change(nameBox()!, { target: { value: 'Globex' } });
  fireEvent.click(within(pane()).getByRole('button', { name: 'Save and research' }));
  await goTo(2, 'Beta');
  await g.open();
  await goTo(1, 'Acme');
  tabTo(/^Company/);
  expect(nameBox()).toBeNull();
});

it('closing the company box drops its draft', async () => {
  renderApp();
  await shows('Acme');
  await goTo(1, 'Acme');
  await companyBox();
  fireEvent.change(nameBox()!, { target: { value: 'Globex' } });
  fireEvent.click(within(pane()).getByRole('button', { name: 'Cancel' }));
  await goTo(2, 'Beta');
  await goTo(1, 'Acme');
  tabTo(/^Company/);
  expect(nameBox()).toBeNull();
});

it('the held first job is let go once the person left the Inbox', async () => {
  renderApp();
  await shows('Acme');
  fireEvent.pointerMove(title());
  jobs = jobs.map((j) => (j.id === 1 ? { ...j, status: 'applied' } : j));
  await act(() => qc.invalidateQueries({ queryKey: ['jobs'] }));
  await waitFor(() => expect(row(1)).toBeNull());
  await shows('Acme');
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Searches' }), { button: 0 });
  await later2();
  fireEvent.mouseDown(screen.getByRole('tab', { name: /^Inbox/ }), { button: 0 });
  await shows('Beta');
});

it('the open follow-up closed with the one after it: the next that stays due opens, and Undo comes back to it', async () => {
  const day = '2020-01-0';
  jobs = ['Acme', 'Beta', 'Cyan', 'Delta'].map((company, i) => job(i + 1, { company, status: 'applied', followUpOn: `${day}${i + 1}` }));
  const was = jobs;
  server.use(
    http.post('*/api/jobs/close', async ({ request }) => {
      const ids = ((await request.json()) as { items: { id: number }[] }).items.map((i) => i.id);
      jobs = jobs.map((j) => (ids.includes(j.id) ? { ...j, status: 'done', outcome: 'Abandoned', followUpOn: null } : j));
      return HttpResponse.json({ closed: ids.map((id) => ({ id, eventId: id })), left: [] });
    }),
    http.post('*/api/jobs/close/undo', () => { jobs = was; return HttpResponse.json({ back: [2, 3], left: [] }); }),
  );
  window.history.replaceState(null, '', '/?list=follow&job=2');
  renderApp();
  await shows('Beta');
  fireEvent.click(screen.getByRole('button', { name: 'Select' }));
  for (const id of [2, 3]) fireEvent.click(within(row(id)).getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Close 2' }));
  await shows('Delta');
  await later();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await shows('Beta');
});
