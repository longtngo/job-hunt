import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { ChatData, ChatEvent, ChatInput } from '@jh/shared';
import { api, ApiError, errorText } from './client';
import { useApi } from './hooks';

export const useChat = (jobId: number, opts: { hidden?: boolean; streaming?: boolean } = {}) =>
  useQuery({
    queryKey: ['chat', jobId],
    queryFn: () => api<ChatData>('GET', `jobs/${jobId}/chat`),
    refetchInterval: (q) => (q.state.data?.busy && !opts.streaming && !opts.hidden ? 2000 : false),
    refetchOnWindowFocus: !opts.hidden,
  });

/** Posts one message and feeds the streamed reply to `onEvent`: NDJSON events, or an older API's plain text as text events. A reply that fails or is cut off is told by the refetched rows, not here:
 * the refetch only runs while a `useChat(jobId)` query is mounted; it is awaited before this resolves, on every end including a body read that throws (swallowed). */
// ponytail: raw fetch, not `api`, because the reply is a stream that `api` would buffer whole.
export async function sendChat(qc: QueryClient, jobId: number, input: ChatInput, onEvent: (e: ChatEvent) => void): Promise<void> {
  try {
    const res = await fetch(new URL(`/api/jobs/${jobId}/chat`, window.location.origin), {
      method: 'POST',
      headers: { 'x-job-hunt': '1', 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new ApiError(res.status, errorText(await res.text().catch(() => ''), res.status));
    try {
      const ndjson = res.headers.get('content-type')?.startsWith('application/x-ndjson');
      // A garbage line is skipped, not fatal; a non-NDJSON reply is plain text, never parsed.
      const line = (l: string) => { if (!l.trim()) return; try { onEvent(JSON.parse(l)); } catch { /* skip */ } };
      const reader = res.body?.getReader();
      const dec = new TextDecoder();
      let buf = '';
      if (reader) {
        for (let r = await reader.read(); !r.done; r = await reader.read()) {
          const t = dec.decode(r.value, { stream: true });
          if (!ndjson) { if (t) onEvent({ type: 'text', text: t }); continue; }
          const lines = (buf + t).split('\n');
          buf = lines.pop()!;
          lines.forEach(line);
        }
        const tail = dec.decode();
        if (ndjson) line(buf + tail);
        else if (tail) onEvent({ type: 'text', text: tail });
      }
    } catch { /* a cut-off stream: the refetched rows tell what was saved */ }
  } finally {
    await qc.refetchQueries({ queryKey: ['chat', jobId] });
    await qc.invalidateQueries({ queryKey: ['jobs'] }); // awaited: I15's saved-row rule is pinned across this window (a JobsObserver in SideChat.spec)
  }
}

// Stop and clear write no activity event.
export const useStopChat = (jobId: number) => useApi(() => api('POST', `jobs/${jobId}/chat/stop`), ['chat'], undefined, undefined, () => false);
// Silent: the Clear box says why it was refused, and the words go with the box.
export const useClearChat = (jobId: number) => useApi(() => api('DELETE', `jobs/${jobId}/chat`), ['chat'], { silent: true }, undefined, () => false);
