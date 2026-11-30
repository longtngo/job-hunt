import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { ChatData, ChatInput } from '@jh/shared';
import { api, ApiError, errorText } from './client';
import { useApi } from './hooks';

export const useChat = (jobId: number, opts: { hidden?: boolean; streaming?: boolean } = {}) =>
  useQuery({
    queryKey: ['chat', jobId],
    queryFn: () => api<ChatData>('GET', `jobs/${jobId}/chat`),
    refetchInterval: (q) => (q.state.data?.busy && !opts.streaming && !opts.hidden ? 2000 : false),
    refetchOnWindowFocus: !opts.hidden,
  });

/** Posts one message and feeds the streamed reply to `onText`. A reply that fails or is cut off is told by the refetched rows, not here:
 * the refetch only runs while a `useChat(jobId)` query is mounted; it is awaited before this resolves, on every end including a body read that throws (swallowed). */
// ponytail: raw fetch, not `api`, because the reply is a stream that `api` would buffer whole.
export async function sendChat(qc: QueryClient, jobId: number, input: ChatInput, onText: (chunk: string) => void): Promise<void> {
  try {
    const res = await fetch(new URL(`/api/jobs/${jobId}/chat`, window.location.origin), {
      method: 'POST',
      headers: { 'x-job-hunt': '1', 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new ApiError(res.status, errorText(await res.text().catch(() => ''), res.status));
    try {
      const reader = res.body?.pipeThrough(new TextDecoderStream()).getReader();
      if (reader) for (let r = await reader.read(); !r.done; r = await reader.read()) onText(r.value);
    } catch { /* a cut-off stream: the refetched rows tell what was saved */ }
  } finally {
    await qc.refetchQueries({ queryKey: ['chat', jobId] });
    await qc.invalidateQueries({ queryKey: ['jobs'] }); // awaited: I15's saved-row rule is pinned across this window (a JobsObserver in SideChat.spec)
  }
}

// Stop and clear write no activity event.
export const useStopChat = (jobId: number) => useApi(() => api('POST', `jobs/${jobId}/chat/stop`), ['chat'], undefined, undefined, () => false);
export const useClearChat = (jobId: number) => useApi(() => api('DELETE', `jobs/${jobId}/chat`), ['chat'], undefined, undefined, () => false);
