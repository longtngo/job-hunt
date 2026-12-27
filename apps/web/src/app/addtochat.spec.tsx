import { StrictMode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { chatBlock } from '@/features/chat/live';
import { detail, testQueryClient } from '../test/fixtures';
import { server } from '../test/setup';
import App from './app';

// The app's part of Add to chat: the run panel is a stand-in with its two buttons.
const block = chatBlock('Why us?', 'Because.');
vi.mock('@/features/applying/ApplyPanel', async (orig) => ({
  ...await orig<typeof import('@/features/applying/ApplyPanel')>(),
  ApplyPanel: ({ onAddToChat }: { onAddToChat: (jobId: number, block: string) => void }) => (
    <>
      <button type="button" data-key="c" data-run-chat="">Ask chat</button>
      <button type="button" onClick={() => onAddToChat(1, block)}>Add to chat</button>
    </>
  ),
}));

it('Add to chat opens the chat with the block, never closes it, and Hide chat goes back to Ask chat', async () => {
  server.use(
    http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, rejected: [], line: 5, jobs: [] })),
    http.get('*/api/jobs/1', () => HttpResponse.json(detail(1))),
    http.get('*/api/jobs/1/chat', () => HttpResponse.json({ messages: [], busy: false, sources: [] })),
    http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })),
    http.get('*/api/apply/runs/7', () => HttpResponse.json({ id: 7, jobId: 1, state: 'waiting', questions: [] })),
    http.get('*/api/profile', () => HttpResponse.json({ resumeFile: 'r.pdf' })),
    http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
  );
  window.history.replaceState(null, '', '/?tab=applying&run=7');
  render(<StrictMode><QueryClientProvider client={testQueryClient()}><App /></QueryClientProvider></StrictMode>);
  const add = await screen.findByRole('button', { name: 'Add to chat' });
  const box = () => screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
  // Until the run is read its job is not known, and there is no chat to open.
  await waitFor(() => { fireEvent.click(add); expect(box().value).toBe(block); });
  fireEvent.click(screen.getByRole('button', { name: 'Add to chat' }));
  await waitFor(() => expect(box().value).toBe(block));
  expect(screen.getByRole('region', { name: 'Chat' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Hide chat' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ask chat' })));
});
