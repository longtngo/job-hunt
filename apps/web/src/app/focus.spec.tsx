import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { JobSummary } from '@jh/shared';
import { server } from '../test/setup';
import { detail, job, testQueryClient, openActions } from '../test/fixtures';
import App from './app';

// Focus after a panel, dialog or row control goes away: back to what opened it, else a neighbour, never <body>.
let jobs: JobSummary[];
let details: Record<number, ReturnType<typeof detail>>;
beforeEach(() => {
  localStorage.clear();
  jobs = [job(1, { company: 'Acme', score: 9 }), job(2, { company: 'Beta', score: 8 }), job(3, { company: 'Cyan', score: 7 })];
  details = {};
  server.use(
    http.get('*/api/jobs', () => HttpResponse.json({ jobs, noProfile: false, rejected: [], line: 5 })),
    http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(details[Number(params.id)] ?? detail(Number(params.id), jobs.find((j) => j.id === Number(params.id))))),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
    http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled: true })),
    http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
    http.get('*/api/profile', () => HttpResponse.json({ preferences: {}, resumeFile: null, resumeImportedAt: null, version: 1, staleCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false } })),
    http.patch('*/api/jobs/:id/status', async ({ params, request }) => {
      const b = (await request.json()) as { status: JobSummary['status'] };
      jobs = jobs.map((j) => (j.id === Number(params.id) ? { ...j, status: b.status } : j));
      return HttpResponse.json({});
    }),
    http.patch('*/api/jobs/:id', async ({ params, request }) => {
      const b = (await request.json()) as Partial<JobSummary>;
      const id = Number(params.id);
      details[id] = { ...(details[id] ?? detail(id)), ...b };
      return HttpResponse.json({});
    }),
  );
});

let qc: ReturnType<typeof testQueryClient>;
const renderApp = () => render(<QueryClientProvider client={(qc = testQueryClient())}><App /></QueryClientProvider>);
// The list's row: the job beside it names the company too.
const card = (name: string) => screen.getAllByRole('article').find((a) => within(a).queryByText(name)) as HTMLElement;
const focused = () => document.activeElement;

describe('focus return', () => {
  it('the job beside the list: Enter opens it on its heading, Escape keeps it, Back closes it and focuses its row', async () => {
    renderApp();
    await screen.findByText('Beta');
    card('Beta').focus();
    fireEvent.keyDown(card('Beta'), { key: 'Enter' });
    await waitFor(() => expect(focused()?.hasAttribute('data-job-title')).toBe(true));
    fireEvent.keyDown(focused()!, { key: 'Escape' });
    await new Promise((r) => setTimeout(r, 50));
    expect(window.location.search).toBe('?job=2');
    act(() => window.history.back());
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Pick a job' })).toBeTruthy());
    await waitFor(() => expect(focused()).toBe(card('Beta')));
  });

  it('a passed card leaves the list: focus goes to the next card, and after the last one to the list heading', async () => {
    renderApp();
    await screen.findByText('Beta');
    const passOn = async (name: string) => {
      const b = within(card(name)).getByRole('button', { name: `Pass on ${name}` });
      b.focus();
      fireEvent.click(b);
      await waitFor(() => expect(screen.queryAllByRole('article').some((a) => a.textContent?.includes(name))).toBe(false));
    await new Promise((r) => setTimeout(r, 360)); // longer than the gap that makes two presses one
    };
    await passOn('Beta');
    await waitFor(() => expect(focused()).toBe(card('Cyan')));
    await passOn('Cyan');
    await waitFor(() => expect(focused()).toBe(card('Acme')));
    await passOn('Acme');
    await waitFor(() => expect(focused()).toBe(screen.getByRole('heading', { name: 'Every job has a decision' })));
  });

  it('No follow-up from the "..." menu: focus goes back to its button', async () => {
    jobs = [job(1, { company: 'Acme', status: 'applied', followUpOn: '2099-12-01' })];
    details[1] = detail(1, jobs[0]);
    renderApp();
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Board' }), { button: 0 });
    fireEvent.click(await screen.findByText('Acme'));
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: /^Follow up / }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'No follow-up' }));
    await waitFor(() => expect(focused()).toBe(screen.getByRole('button', { name: /^More actions/ })));
  });

  it('a finished job\'s Clear follow-up, in the menu: focus goes back to the menu\'s button', async () => {
    jobs = [job(1, { company: 'Acme', status: 'done', statusChangedAt: new Date().toISOString(), followUpOn: '2026-12-01' })];
    details[1] = detail(1, jobs[0]);
    renderApp();
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Board' }), { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Finished 1' }));
    fireEvent.click((await screen.findAllByText('Acme'))[0]);
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Clear follow-up' }));
    await waitFor(() => expect(screen.queryByText(/Not in Follow up while/)).toBeNull());
    expect(focused()).toBe(screen.getByRole('button', { name: 'More actions for Acme' }));
  });

  it('a card that leaves in the background later does not pull focus to another card (nothing scrolls the page by itself)', async () => {
    renderApp();
    await screen.findByText('Beta');
    card('Beta').focus();
    fireEvent.keyDown(card('Beta'), { key: 'Enter' });
    await waitFor(() => expect(focused()?.hasAttribute('data-job-title')).toBe(true));
    act(() => window.history.back());
    await waitFor(() => expect(focused()).toBe(card('Beta')));
    jobs = jobs.filter((j) => j.id !== 2);
    await act(() => qc.invalidateQueries({ queryKey: ['jobs'] })); // re-renders without Beta
    await waitFor(() => expect(screen.queryByText('Beta')).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getAllByRole('article')).not.toContain(focused());
  });

  it("the panel opened from Add jobs' duplicate Open (gone with its dialog) hands focus to the job's row on Back", async () => {
    server.use(http.post('*/api/jobs', () => HttpResponse.json({ created: [], new: [], duplicates: [{ url: 'https://x.test/2', id: 2, status: 'ingested' }], archived: [], invalid: [], repeatedInBatch: [] })));
    renderApp();
    await screen.findByText('Beta');
    fireEvent.click(screen.getAllByRole('button', { name: 'Add jobs' })[0]);
    fireEvent.change(await screen.findByLabelText('Job links, one on each line'), { target: { value: 'https://x.test/2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
    const open = await screen.findByRole('button', { name: 'Open' });
    open.focus();
    fireEvent.click(open);
    await waitFor(() => expect(focused()?.hasAttribute('data-job-title')).toBe(true));
    act(() => window.history.back());
    await waitFor(() => expect(focused()).toBe(card('Beta')));
  });

  it('a job already here, opened from one typed by hand, takes focus on its heading though it was read before', async () => {
    server.use(http.post('*/api/jobs/manual', () => HttpResponse.json({ duplicate: { id: 2, company: 'Beta', companySource: 'post', via: [], url: 'https://x.test/2', status: 'ingested', archived: false, title: 'Engineer', history: [], outcome: null, statusChangedAt: '2026-11-01' }, sameLink: false })));
    renderApp();
    await screen.findByText('Beta');
    await waitFor(() => expect(qc.getQueryData(['job', 2])).toBeTruthy());
    fireEvent.click(screen.getAllByRole('button', { name: 'Add jobs' })[0]);
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Type it in' }), { button: 0 });
    fireEvent.change(await screen.findByRole('textbox', { name: 'Company' }), { target: { value: 'Beta' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Job title' }), { target: { value: 'Engineer' } });
    fireEvent.submit(screen.getByRole('textbox', { name: 'Company' }).closest('form')!);
    const open = await screen.findByRole('button', { name: 'Open it' });
    open.focus();
    fireEvent.click(open);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(focused()?.hasAttribute('data-job-title')).toBe(true));
  });
});
