import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { JobSummary } from '@jh/shared';
import { toast } from 'sonner';
import { server } from '../test/setup';
import { detail, job, testQueryClient } from '../test/fixtures';
import App from './app';

// The job beside the Inbox's list: which job shows, what that writes, and where it goes after a decision.
let jobs: JobSummary[];
let viewed: number[][];
const before = new Map<number, JobSummary['status']>();
beforeEach(() => {
  localStorage.clear();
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
