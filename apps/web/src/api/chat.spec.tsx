import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor, act } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { server } from '../test/setup';
import { api, ApiError } from './client';
import { sendChat, useChat, useClearChat, useStopChat } from './chat';

const wrap = (qc: QueryClient) => ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
const enc = new TextEncoder();
const stream = (chunks: string[], fail = false) =>
  new ReadableStream({
    start(c) { chunks.forEach((x) => c.enqueue(enc.encode(x))); fail ? c.error(new Error('cut')) : c.close(); },
  });
const input = { text: 'hi' } as never;
// SideChat has useChat mounted, so the refetch has a query and a queryFn to run; a bare client has neither.
const chatClient = () => {
  const qc = new QueryClient();
  qc.setQueryDefaults(['chat', 7], { queryFn: () => api('GET', 'jobs/7/chat') });
  qc.setQueryData(['chat', 7], { messages: [], busy: true });
  return qc;
};

describe('sendChat', () => {
  it('posts JSON with the header, feeds chunks, awaits the refetch and refreshes jobs', async () => {
    let seen: { h: string | null; ct: string | null; body: unknown } | undefined;
    let gets = 0;
    server.use(
      http.post('*/api/jobs/7/chat', async ({ request }) => {
        seen = { h: request.headers.get('x-job-hunt'), ct: request.headers.get('content-type'), body: await request.json() };
        return new HttpResponse(stream(['a', 'b']), { headers: { 'content-type': 'text/plain' } });
      }),
      http.get('*/api/jobs/7/chat', () => { gets++; return HttpResponse.json({ messages: [], busy: false }); }),
    );
    const qc = chatClient();
    const jobs = vi.spyOn(qc, 'invalidateQueries');
    const got: string[] = [];
    await sendChat(qc, 7, input, (c) => got.push(c));
    expect(seen).toEqual({ h: '1', ct: 'application/json', body: { text: 'hi' } });
    expect(got.join('')).toBe('ab');
    expect(gets).toBe(1);
    expect(qc.getQueryData(['chat', 7])).toEqual({ messages: [], busy: false });
    expect(jobs).toHaveBeenCalledWith({ queryKey: ['jobs'] });
  });

  it('409 throws ApiError with the message, never calls onText, and still refetches', async () => {
    let gets = 0;
    server.use(
      http.post('*/api/jobs/7/chat', () => HttpResponse.json({ message: 'A reply is still coming.' }, { status: 409 })),
      http.get('*/api/jobs/7/chat', () => { gets++; return HttpResponse.json({ messages: [], busy: true }); }),
    );
    const onText = vi.fn();
    const err = await sendChat(chatClient(), 7, input, onText).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, message: 'A reply is still coming.' });
    expect(onText).not.toHaveBeenCalled();
    expect(gets).toBe(1);
  });

  it('a body read that throws mid-way resolves, keeps the chunks read, and has awaited the refetch', async () => {
    let gets = 0;
    server.use(
      http.post('*/api/jobs/7/chat', () => new HttpResponse(stream(['a'], true))),
      http.get('*/api/jobs/7/chat', async () => { await new Promise((r) => setTimeout(r, 50)); gets++; return HttpResponse.json({ messages: [], busy: false }); }),
    );
    const got: string[] = [];
    await expect(sendChat(chatClient(), 7, input, (c) => got.push(c))).resolves.toBeUndefined();
    expect(gets).toBe(1);
    expect(got.length).toBeLessThanOrEqual(1);
  });
});

describe('chat hooks', () => {
  it('useChat polls every 2s while busy unless streaming', async () => {
    let n = 0;
    server.use(http.get('*/api/jobs/7/chat', () => { n++; return HttpResponse.json({ messages: [], busy: true }); }));
    const a = renderHook(() => useChat(7), { wrapper: wrap(new QueryClient()) });
    await waitFor(() => expect(n).toBeGreaterThanOrEqual(2), { timeout: 5000 });
    a.unmount();
    n = 0;
    const b = renderHook(() => useChat(7, { streaming: true }), { wrapper: wrap(new QueryClient()) });
    await waitFor(() => expect(n).toBe(1));
    await new Promise((r) => setTimeout(r, 2500));
    expect(n).toBe(1);
    b.unmount();
  }, 12000);

  it('a hidden chat tab does not poll while busy', async () => {
    let n = 0;
    server.use(http.get('*/api/jobs/7/chat', () => { n++; return HttpResponse.json({ messages: [], busy: true }); }));
    const h = renderHook(() => useChat(7, { hidden: true }), { wrapper: wrap(new QueryClient()) });
    await waitFor(() => expect(n).toBe(1));
    await new Promise((r) => setTimeout(r, 2500));
    expect(n).toBe(1);
    h.unmount();
  }, 8000);

  it('a reply with no body resolves without onText', async () => {
    server.use(http.post('*/api/jobs/7/chat', () => new HttpResponse(null, { status: 200 })), http.get('*/api/jobs/7/chat', () => HttpResponse.json({ messages: [], busy: false })));
    const onText = vi.fn();
    await expect(sendChat(chatClient(), 7, input, onText)).resolves.toBeUndefined();
    expect(onText).not.toHaveBeenCalled();
  });

  it('stop and clear call their routes and refresh chat and jobs', async () => {
    const calls: string[] = [];
    server.use(
      http.post('*/api/jobs/7/chat/stop', () => { calls.push('stop'); return new HttpResponse(null, { status: 204 }); }),
      http.delete('*/api/jobs/7/chat', () => { calls.push('clear'); return new HttpResponse(null, { status: 204 }); }),
    );
    const qc = new QueryClient();
    const inv = vi.spyOn(qc, 'invalidateQueries');
    const { result } = renderHook(() => ({ s: useStopChat(7), c: useClearChat(7) }), { wrapper: wrap(qc) });
    await act(() => result.current.s.mutateAsync());
    await act(() => result.current.c.mutateAsync());
    expect(calls).toEqual(['stop', 'clear']);
    expect(inv).toHaveBeenCalledWith({ queryKey: ['chat'] });
    expect(inv).toHaveBeenCalledWith({ queryKey: ['jobs'] });
    expect(inv).toHaveBeenCalledWith({ queryKey: ['job'] });
    expect(inv).not.toHaveBeenCalledWith({ queryKey: ['activity'] });
  });
});
