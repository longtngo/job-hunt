import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ApplyRunDetail } from '@jh/shared';
import { toast } from '@/lib/messages';
import { detail, noLearning, testQueryClient } from '../test/fixtures';
import { server } from '../test/setup';
import App from './app';

// What a run tells a person elsewhere, and what it keeps for when they come back. Run 7 is Co1's; `run` is what the server says now.
const AT = '2026-11-28T10:47:00.000Z';
const base = { id: 7, jobId: 1, company: 'Co1', title: 'Engineer', score: 7, state: 'running', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: AT, endedAt: null, jobBack: false, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1, appliedBefore: null, savedResume: null, pageUrl: null, reopenOf: null, opening: false, startBlock: null } as ApplyRunDetail;
const question = { fieldId: 'f1', label: 'Notice period?', kind: 'text', options: [], required: true, reason: 'required', context: null, draft: null, rememberable: true, placeholder: null, lookups: 0, folders: [] } as const;
let run: ApplyRunDetail;
let qc: QueryClient;
const over = (s: string) => s === 'submitted' || s === 'closed';

beforeEach(() => {
  run = base;
  toast.dismiss();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  server.use(
    http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, rejected: [], line: 5, jobs: [] })),
    http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id), { company: `Co${params.id}` }))),
    http.get('*/api/apply', () => HttpResponse.json({ now: over(run.state) ? null : run, queue: [], finished: over(run.state) ? [run] : [], paused: false, enabled: true, needsYou: 0 })),
    http.get('*/api/apply/runs/:id', () => HttpResponse.json(run)),
    http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
    http.delete('*/api/apply/runs/7', () => { run = { ...run, state: 'stopped', reason: 'by-you' }; return new HttpResponse(null, { status: 204 }); }),
    http.get('*/api/apply/answers', () => HttpResponse.json([])),
    http.get('*/api/profile', () => HttpResponse.json({ resumeFile: 'r.pdf' })),
    http.get('*/api/learning', () => HttpResponse.json(noLearning)),
    http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
    http.get('*/api/activity', () => HttpResponse.json({ events: [] })),
    http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: null, profile: null, task: null, view: 'none' } })),
  );
});

const start = (url = '/') => { window.history.replaceState(null, '', url); qc = testQueryClient(false); return render(<QueryClientProvider client={qc}><App /></QueryClientProvider>); };
const move = async (change: Partial<ApplyRunDetail>) => {
  run = { ...run, ...change };
  await act(async () => { await qc.refetchQueries({ queryKey: ['apply'] }); await new Promise((r) => setTimeout(r, 30)); });
};
const loaded = () => waitFor(() => expect(qc.getQueryData(['apply'])).toBeTruthy());
const bar = () => [...document.querySelectorAll('[data-message-bar]')].map((b) => b.textContent).join();
const tab = async (name: RegExp) => fireEvent.mouseDown(await screen.findByRole('tab', { name }), { button: 0 });
const panel = () => screen.findByText('Co1', { selector: '[data-run-company]' });

it.each([
  [{ state: 'waiting', turn: 'question' }, 'Co1: the agent has a question for you.'],
  [{ state: 'waiting', turn: 'sign-in' }, "Co1: Co1's careers site wants you to sign in."],
  [{ state: 'review' }, 'Co1: check the page before it is sent.'],
  [{ state: 'confirm' }, 'Co1: did the application go through?'],
  [{ state: 'submitted' }, 'Application to Co1 submitted.'],
  [{ state: 'stopped', reason: 'no-apply' }, "Co1: Couldn't find an Apply button on this page."],
  [{ state: 'closed', reason: 'crash' }, 'Co1: The page stopped responding.'],
] as const)('a run that comes to %o says so once on another page, and Open shows it', async (change, words) => {
  start();
  await loaded();
  expect(bar()).toBe('');
  await move(change);
  await waitFor(() => expect(bar()).toContain(words));
  fireEvent.click(screen.getByRole('button', { name: 'Open' }));
  expect(await panel()).toBeTruthy();
  toast.dismiss();
  await tab(/^Inbox/);
  await move({});
  expect(bar()).toBe('');
});

it('says nothing of a run that is on screen, of what was already so when the app opened, or of the person\'s own stop', async () => {
  run = { ...base, state: 'review' };
  start();
  await loaded();
  await move({});
  expect(bar()).toBe('');
  await move({ state: 'stopped', reason: 'by-you' });
  expect(bar()).toBe('');
  await move({ state: 'running', reason: null });
  await tab(/^Applying/);
  await move({ state: 'waiting', turn: 'question' });
  expect(bar()).not.toContain('Co1:');
});

it('a typed answer and the open run are there after Expand, after closing the run and after another page', async () => {
  run = { ...base, state: 'waiting', turn: 'question', questions: [question as never] };
  start('/?tab=applying&run=7');
  const box = () => screen.findByRole('textbox', { name: 'Your answer' });
  fireEvent.change(await box(), { target: { value: 'two weeks' } });
  fireEvent.click(screen.getByRole('button', { name: /Expand/ }));
  expect((await box() as HTMLInputElement).value).toBe('two weeks');
  fireEvent.click(screen.getByRole('button', { name: /Show the list/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(await screen.findByRole('button', { name: /Co\d\s*Engineer/ }));
  expect((await box() as HTMLInputElement).value).toBe('two weeks');
  await tab(/^Inbox/);
  expect(screen.queryByText('Co1', { selector: '[data-run-company]' })).toBeNull();
  await tab(/^Applying/);
  expect(await panel()).toBeTruthy();
  expect((await box() as HTMLInputElement).value).toBe('two weeks');
});

it('Back from another page keeps the run open too', async () => {
  start('/?tab=applying&run=7');
  await panel();
  await tab(/^Inbox/);
  await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 50)); });
  expect(await panel()).toBeTruthy();
  await act(async () => { window.history.forward(); await new Promise((r) => setTimeout(r, 50)); });
  await tab(/^Applying/);
  expect(await panel()).toBeTruthy();
});

it('after Stop the focus is in the run, not on nothing', async () => {
  start('/?tab=applying&run=7');
  await panel();
  const stop = within(screen.getByRole('complementary', { name: 'Apply for me' })).getByRole('button', { name: 'Stop' });
  act(() => stop.focus());
  fireEvent.click(stop);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull());
  // The heading, never a button that acts.
  await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-run-title]')));
});

it('the chat opened from a run on a phone has a way back to the application', async () => {
  const real = window.matchMedia;
  window.matchMedia = ((q: string) => ({ ...real(q), media: q, matches: q.includes('839px') || q.includes('1023px'), addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
  try {
    start('/?tab=applying&run=7');
    fireEvent.click(await screen.findByRole('button', { name: 'Ask chat' }));
    expect(await screen.findByRole('button', { name: 'Back to the application' })).toBeTruthy();
  } finally { window.matchMedia = real; }
});

it('the next question in the same field starts empty, not with the last answer', async () => {
  run = { ...base, state: 'waiting', turn: 'question', questions: [question as never] };
  start('/?tab=applying&run=7');
  const box = () => screen.findByRole('textbox', { name: 'Your answer' });
  fireEvent.change(await box(), { target: { value: 'two weeks' } });
  run = { ...run, questions: [{ ...question, label: 'Salary expectation?' } as never] };
  await act(async () => { await qc.refetchQueries({ queryKey: ['apply'] }); await new Promise((r) => setTimeout(r, 30)); });
  await screen.findByText('Salary expectation?');
  expect((await box() as HTMLInputElement).value).toBe('');
});

it('a run that needs the person says so once, however often it is read', async () => {
  start();
  await loaded();
  await move({ state: 'review' });
  await waitFor(() => expect(bar()).toContain('Co1: check the page'));
  act(() => toast.dismiss());
  await move({ line: 'still here' });
  expect(bar()).toBe('');
});
