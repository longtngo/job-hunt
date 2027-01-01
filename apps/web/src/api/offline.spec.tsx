import { act, renderHook } from '@testing-library/react';
import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { server } from '../test/setup';
import { testQueryClient } from '../test/fixtures';
import { askChat, stopWhenHeard, useChats } from '@/features/chat/live';
import { saveWords } from '@/lib/messages';
import { usePatchProfile, useSetStatus } from './hooks';
import { DOWN } from './client';

const wait = (ms = 40) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
afterEach(() => act(() => onlineManager.setOnline(true)));

/** Every write that reaches the network. Offline it is refused at once; `hang` leaves the next one unanswered until `drop`. */
const serve = (path: string) => {
  const got: unknown[] = [];
  let hanging = false;
  let drop = () => undefined as void;
  server.use(http.all(path, async ({ request }) => {
    if (request.method === 'GET') return HttpResponse.json({ jobs: [] });
    got.push(await request.json().catch(() => null));
    if (hanging) { hanging = false; await new Promise<void>((r) => { drop = r; }); return HttpResponse.error(); }
    return onlineManager.isOnline() ? HttpResponse.json({ queued: [], skipped: [], replaced: {} }) : HttpResponse.error();
  }));
  return { got, hang: () => { hanging = true; }, drop: () => drop() };
};
const hook = <T,>(use: () => T) => {
  const qc = testQueryClient();
  return { qc, ...renderHook(use, { wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider> }) };
};
/** What a press ends in, or 'waiting' while it has not ended. */
const ending = (p: Promise<unknown>) => {
  let how: unknown = 'waiting';
  p.then(() => { how = 'sent'; }, (e: Error) => { how = e.message; });
  return () => how;
};

it('a press with no connection fails at once, and the connection coming back sends nothing', async () => {
  const api = serve('*/api/jobs/7/status');
  const { result } = hook(() => useSetStatus());
  act(() => onlineManager.setOnline(false));
  const how = ending(result.current.mutateAsync({ id: 7, status: 'done' }));
  await wait();
  expect(how()).toBe(DOWN);
  act(() => onlineManager.setOnline(true));
  await wait();
  expect(api.got).toHaveLength(1); // the one refused at the press
});

it.each([
  ['a setting', '*/api/profile', () => { const m = usePatchProfile(); return () => m.mutateAsync({ dupAuto: { enabled: false } }); }],
  ['a move of a job', '*/api/jobs/7/status', () => { const m = useSetStatus(); return () => m.mutateAsync({ id: 7, status: 'done' }); }],
  ['follow-up words', '*/api/jobs/7', () => () => saveWords('follow:7', () => fetch(new URL('/api/jobs/7', window.location.origin), { method: 'PATCH', body: '{}' }).then((r) => { if (!r.ok) throw new Error(DOWN); }))],
] as [string, string, () => () => Promise<unknown>][])('%s pressed with no connection behind one still out is not sent when that one ends', async (_n, path, use) => {
  const api = serve(path);
  const { result } = hook(use);
  api.hang();
  const first = ending(result.current());
  await wait();
  act(() => onlineManager.setOnline(false));
  const second = ending(result.current());
  await wait();
  expect(second()).toBe(DOWN);
  act(() => onlineManager.setOnline(true));
  api.drop();
  await wait();
  expect(first()).not.toBe('waiting');
  expect(api.got).toHaveLength(1);
});

it('a question sent with no connection is back in its box at once, and is not sent later', async () => {
  const posts: unknown[] = [];
  server.use(http.all('*/api/jobs/7/chat', async ({ request }) => {
    if (request.method === 'POST') { posts.push(await request.json()); }
    return HttpResponse.error();
  }), http.get('*/api/jobs', () => HttpResponse.json({ jobs: [] })));
  const { qc, result } = hook(() => useChats((all) => all[7]));
  act(() => onlineManager.setOnline(false));
  void askChat(qc, 7, { text: 'What is the pay?' }, 'Acme', () => undefined);
  await wait();
  expect(result.current).toMatchObject({ live: null, draft: 'What is the pay?' });
  act(() => onlineManager.setOnline(true));
  await wait();
  expect(posts).toHaveLength(1);
});

it('Stop of an answer pressed while the chat cannot be read is sent at the press, not when it can', async () => {
  let readable = false;
  server.use(http.get('*/api/jobs/7/chat', () => (readable ? HttpResponse.json({ messages: [], busy: true }) : HttpResponse.error())));
  const { qc } = hook(() => null);
  qc.setQueryData(['chat-live'], { 7: { live: { reading: true } } });
  const stop = vi.fn();
  void stopWhenHeard(qc, 7, stop);
  await wait();
  expect(stop).toHaveBeenCalledOnce();
  readable = true;
  await wait(400);
  expect(stop).toHaveBeenCalledOnce();
});
