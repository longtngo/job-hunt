import type { ComponentProps } from 'react';
import type { DndContext } from '@dnd-kit/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { JobSummary } from '@jh/shared';
import { toast } from '@/lib/messages';
import { server } from '../test/setup';
import { detail, job, testQueryClient } from '../test/fixtures';
import App from './app';

let onDragEnd: NonNullable<ComponentProps<typeof DndContext>['onDragEnd']>;
vi.mock('@dnd-kit/core', async (actual) => {
  const real = await actual<typeof import('@dnd-kit/core')>();
  return { ...real, DndContext: (p: ComponentProps<typeof DndContext>) => { onDragEnd = p.onDragEnd!; return <real.DndContext {...p} />; } };
});

// The job beside the Board and beside Finished: what opens, what stays after a decision, and where old addresses land.
let jobs: JobSummary[];
beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/?tab=board');
  jobs = [
    job(1, { company: 'Acme', status: 'applied', score: 9 }), job(2, { company: 'Beta', status: 'applied', score: 8 }), job(3, { company: 'Cyan', status: 'screening' }),
    job(4, { company: 'Dune', status: 'done', ended: 'rejected', statusChangedAt: '2026-11-03' }), job(5, { company: 'Ever', status: 'done', ended: 'withdrew', statusChangedAt: '2026-11-02' }),
    job(6, { company: 'Fig', status: 'ingested' }), job(7, { company: 'Gum', status: 'snoozed' }),
  ];
  server.use(
    http.get('*/api/jobs', () => HttpResponse.json({ jobs, noProfile: false, rejected: [], line: 5 })),
    http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id), jobs.find((j) => j.id === Number(params.id))))),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
    http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
    http.get('*/api/profile', () => HttpResponse.json({})),
    http.post('*/api/jobs/viewed', () => HttpResponse.json({})),
    http.patch('*/api/jobs/:id/status', async ({ params, request }) => {
      const status = ((await request.json()) as { status: JobSummary['status'] }).status;
      jobs = jobs.map((j) => (j.id === Number(params.id) ? { ...j, status } : j));
      return HttpResponse.json({ eventId: 7 });
    }),
  );
});
afterEach(() => { act(() => { toast.dismiss(); }); window.history.replaceState(null, '', '/'); });
const renderApp = () => render(<QueryClientProvider client={testQueryClient()}><App /></QueryClientProvider>);
const pane = () => screen.getByRole('region', { name: 'Open job' });
const shows = (company: string) => screen.findByRole('toolbar', { name: `Actions for ${company}` });
const card = (id: number) => document.querySelector<HTMLElement>(`article[data-job-id="${id}"]`)!;
const later = () => act(() => new Promise<void>((r) => setTimeout(r, 400))); // past the guard against a second press
const open = async (id: number) => fireEvent.click(await waitFor(() => { expect(card(id)).toBeTruthy(); return card(id); }));
const fromStage = async (item: string | RegExp) => {
  await later();
  fireEvent.pointerDown(within(pane()).getByRole('button', { name: /^Stage: / }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
};

it('no job opens by itself; a card opens beside the Board, and its X and Escape close it back to the card', async () => {
  renderApp();
  await waitFor(() => expect(card(1)).toBeTruthy());
  expect(screen.queryByRole('toolbar')).toBeNull();
  await open(1);
  await shows('Acme');
  expect(window.location.search).toBe('?tab=board&job=1');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('heading', { name: 'Applications' })).toBeTruthy(); // the Board stays in reach beside it
  expect(card(1).getAttribute('aria-current')).toBe('true');
  expect(screen.getByRole('separator', { name: 'Resize the job' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Next job' })).toBeNull();
  fireEvent.click(within(pane()).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(window.location.search).toBe('?tab=board'));
  await waitFor(() => expect(document.activeElement).toBe(card(1)));
  expect(screen.queryByRole('separator')).toBeNull();
  await open(2);
  await shows('Beta');
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => expect(window.location.search).toBe('?tab=board'));
});

it('a move to another stage keeps the job open, though the setting says next', async () => {
  renderApp();
  await open(1);
  await shows('Acme');
  await fromStage(/^Interviewing/);
  await waitFor(() => expect(jobs[0].status).toBe('interviewing'));
  await waitFor(() => expect(within(pane()).getByRole('button', { name: 'Stage: Interviewing. Change' })).toBeTruthy());
  await later();
  expect(window.location.search).toBe('?tab=board&job=1');
});

it('Undo of a stage move from the open job leaves focus on the job, though a message was showing', async () => {
  renderApp();
  await open(1);
  await shows('Acme');
  act(() => { toast('An older message'); });
  server.use(http.post('*/api/jobs/:id/status/undo', ({ params }) => { jobs = jobs.map((j) => (String(j.id) === params.id ? { ...j, status: 'applied' } : j)); return HttpResponse.json({}); }));
  await fromStage(/^Interviewing/);
  const undo = await screen.findByRole('button', { name: 'Undo' });
  await later();
  act(() => undo.focus());
  fireEvent.click(undo);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull(), { timeout: 3000 });
  await later();
  expect(document.activeElement).not.toBe(document.body);
  expect(pane().contains(document.activeElement)).toBe(true);
});

it('finishing the open job follows the setting: the next card of its column', async () => {
  renderApp();
  await open(1);
  await shows('Acme');
  await fromStage('Finish: rejected');
  await shows('Beta');
  expect(window.location.search).toBe('?tab=board&job=2');
});

it('finishing the open job by dragging its card follows the setting too', async () => {
  renderApp();
  await open(1);
  await shows('Acme');
  // jsdom has no layout, so the drop goes through dnd-kit's own handler, as in Board.spec.
  await act(async () => onDragEnd({ active: { id: 1 }, over: { id: 'done' } } as never));
  fireEvent.click(await screen.findByRole('button', { name: 'Rejected' }));
  await shows('Beta');
  expect(window.location.search).toBe('?tab=board&job=2');
});

it('dragging the open job\'s card to another stage keeps it open', async () => {
  renderApp();
  await open(1);
  await shows('Acme');
  await act(async () => onDragEnd({ active: { id: 1 }, over: { id: 'interviewing' } } as never));
  await waitFor(() => expect(jobs[0].status).toBe('interviewing'));
  await later();
  expect(window.location.search).toBe('?tab=board&job=1');
});

it('Undo of a decision made in another column writes no stage into the address and adds no history entry', async () => {
  server.use(http.post('*/api/jobs/:id/status/undo', ({ params }) => {
    jobs = jobs.map((j) => (j.id === Number(params.id) ? { ...j, status: 'screening' } : j));
    return HttpResponse.json({});
  }));
  renderApp();
  await open(3);
  await shows('Cyan');
  await fromStage('Finish: rejected');
  await waitFor(() => expect(jobs[2].status).toBe('done'));
  await later();
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await shows('Cyan');
  await later();
  expect(window.location.search).toBe('?tab=board&job=3');
});

it('arriving at a job\'s address brings its card into view', async () => {
  const seen = vi.spyOn(Element.prototype, 'scrollIntoView');
  window.history.replaceState(null, '', '/?tab=board&job=3');
  renderApp();
  await shows('Cyan');
  await waitFor(() => expect(seen.mock.contexts).toContain(card(3)));
  seen.mockRestore();
});

it('Finished shows its first job beside the list, with the place in it', async () => {
  window.history.replaceState(null, '', '/?tab=board&stage=finished');
  renderApp();
  await shows('Dune');
  expect(screen.getByRole('heading', { name: 'Finished 2' })).toBeTruthy();
  expect(within(pane()).getByText('1 of 2')).toBeTruthy();
  expect(screen.getByRole('separator', { name: 'Resize the list' })).toBeTruthy();
  expect(within(pane()).queryByRole('button', { name: 'Close' })).toBeNull();
});

it.each([
  ['an undecided job', 6, '?job=6'],
  ['a snoozed job', 7, '?list=snoozed&job=7'],
  ['a stage job', 3, '?tab=board&stage=screening&job=3'],
  ['a finished job', 4, '?tab=board&stage=finished&job=4'],
])('an old Board link to %s lands where that job is now', async (_what, id, address) => {
  window.history.replaceState(null, '', `/?tab=board&job=${id}`);
  renderApp();
  await shows(jobs.find((j) => j.id === id)!.company!);
  await waitFor(() => expect(window.location.search).toBe(address));
});

it('a phone shows one list, names it in the address, and opens a job as a page that Back leaves', async () => {
  const real = window.matchMedia;
  window.matchMedia = ((q: string) => ({ ...real(q), matches: q === '(width < 840px), (height < 480px)' || q === '(width < 840px) or (height < 480px)', media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
  try {
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Screening 1' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=board&stage=screening'));
    await open(3);
    await waitFor(() => expect(window.location.search).toBe('?tab=board&stage=screening&job=3'));
    await shows('Cyan'); // loaded: the page's Back is the job's own now
    fireEvent.click(within(pane()).getByRole('button', { name: 'Board' }));
    await waitFor(() => expect(window.location.search).toBe('?tab=board&stage=screening'));
  } finally { window.matchMedia = real; }
});
