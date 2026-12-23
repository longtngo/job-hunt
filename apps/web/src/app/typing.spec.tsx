import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { job, noLearning, testQueryClient, detail } from '../test/fixtures';
import { server } from '../test/setup';
import App from './app';

// Counts the Inbox list's renders: typing in the hand form must not render it (with 5,000 jobs each key cost about 110 ms in a
// production build).
const inbox = vi.hoisted(() => ({ renders: 0 }));
vi.mock('@/features/inbox/Inbox', async (load) => {
  const m = await load<typeof import('@/features/inbox/Inbox')>();
  return { ...m, Inbox: (p: Parameters<typeof m.Inbox>[0]) => { inbox.renders++; return m.Inbox(p); } };
});

beforeEach(() => server.use(
  http.get('*/api/jobs', () => HttpResponse.json({ jobs: [job(1), job(2)], noProfile: false, rejected: [], line: 5 })),
  http.get('*/api/profile', () => HttpResponse.json({ preferences: {}, resumeFile: null, resumeImportedAt: null, version: 1, staleCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false } })),
  http.get('*/api/learning', () => HttpResponse.json(noLearning)),
  http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id)))), // the first job, beside the list
));

it('typing in Add jobs > Enter by hand renders the form, not the list behind it', async () => {
  render(<QueryClientProvider client={testQueryClient()}><App /></QueryClientProvider>);
  await screen.findAllByText('Co1');
  await screen.findByRole('toolbar', { name: /^Actions for/ }); // the job beside the list has loaded
  fireEvent.click(screen.getAllByRole('button', { name: 'Add jobs' })[0]);
  fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Enter by hand' }), { button: 0 });
  const company = await screen.findByLabelText<HTMLInputElement>('Company', { selector: 'input' });
  await waitFor(() => expect(inbox.renders).toBeGreaterThan(0));
  const before = inbox.renders;
  for (const v of ['A', 'Ac', 'Acm']) fireEvent.change(company, { target: { value: v } });
  expect(company.value).toBe('Acm');
  expect(inbox.renders).toBe(before);
});
