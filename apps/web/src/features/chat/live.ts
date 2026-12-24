import { createContext } from 'react';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { ChatData, ChatEvent, ChatInput, ChatMessage } from '@jh/shared';
import { sendChat } from '@/api/chat';
import { ApiError } from '@/api/client';
import { toast } from '@/lib/messages';
import { applyEvent, type LiveTrace } from './liveTrace';

/** A reply that is coming: `from` is the newest row's key when it was sent, `q` the question not yet saved (null on a retry), `reading` false
 * once the read of it has ended. */
export type Live = LiveTrace & { from: string; q: string | null; startedAt: number; reading: boolean };
/** What a job's chat holds while the app is open, whether or not it is on screen: the reply coming, one not yet seen, a question half typed. */
export interface ChatState { live: Live | null; ready: boolean; draft: string }
export type Chats = Partial<Record<number, ChatState>>;

const KEY = ['chat-live'];
const NONE: ChatState = { live: null, ready: false, draft: '' };
export const rowKey = (m?: ChatMessage) => (m ? `${m.id}:${m.at}` : '');

export function putChat(qc: QueryClient, jobId: number, change: (s: ChatState) => Partial<ChatState>) {
  qc.setQueryDefaults(KEY, { gcTime: Infinity });
  qc.setQueryData<Chats>(KEY, (all = {}) => ({ ...all, [jobId]: { ...(all[jobId] ?? NONE), ...change(all[jobId] ?? NONE) } }));
}

/** `select` keeps a reader from drawing again on every chunk of an answer. */
export function useChats<T>(select: (all: Chats) => T): T {
  return useQuery({ queryKey: KEY, queryFn: (): Chats => ({}), enabled: false, initialData: {} as Chats, gcTime: Infinity, select }).data as T;
}
export const chatMark = (s: ChatState | undefined): 'wait' | 'ready' | null => (s?.live ? 'wait' : s?.ready ? 'ready' : null);
export const seenChat = (qc: QueryClient, jobId: number) => { if (qc.getQueryData<Chats>(KEY)?.[jobId]?.ready) putChat(qc, jobId, () => ({ ready: false })); };

/** An event from the wire: an object with a known type and the fields applyEvent reads. Anything else is skipped. */
const known = (e: unknown): e is ChatEvent => {
  const { type, text, call, down } = (e ?? {}) as Record<string, unknown>;
  const obj = (v: unknown) => typeof v === 'object' && v !== null;
  return type === 'text' ? typeof text === 'string' : type === 'call' ? obj(call) && typeof (call as { id?: unknown }).id === 'string' : type === 'down' && obj(down);
};

/** Asks and follows the reply for as long as the app is open: the job, the chat and the page may all be left meanwhile. An answer that
 * ends off screen marks its job and says so, with Open. */
export async function askChat(qc: QueryClient, jobId: number, input: ChatInput, about: string, open: (jobId: number) => void) {
  const rows = () => qc.getQueryData<ChatData>(['chat', jobId]);
  const from = rowKey(rows()?.messages.at(-1));
  const q = 'text' in input ? input.text : null;
  putChat(qc, jobId, () => ({ ready: false, live: { from, q, text: '', calls: [], down: [], startedAt: Date.now(), reading: true } }));
  let refused = false;
  try {
    await sendChat(qc, jobId, input, (e) => { if (known(e)) putChat(qc, jobId, (s) => (s.live ? { live: { ...s.live, ...applyEvent(s.live, e) } } : {})); });
  } catch (e) {
    // A refusal (400/404/409) saved nothing: drop the live reply even when another window's keeps the chat busy.
    // A 5xx (a proxy timing out before the first token) may come while the server still answers: the busy rule decides.
    refused = e instanceof ApiError && e.status < 500;
    if (q !== null) putChat(qc, jobId, (s) => ({ draft: s.draft || q }));
    toast.error(e instanceof ApiError ? e.message : "Couldn't send that.");
  }
  // A dropped read leaves the server still answering: the partial text stays until a poll sees it done.
  // ponytail: a reply whose read dropped is marked ready only if its chat is opened; upgrade path: the jobs read carries it.
  const busy = !!rows()?.busy;
  putChat(qc, jobId, (s) => ({ live: busy && !refused && s.live ? { ...s.live, reading: false } : null }));
  const last = rows()?.messages.at(-1);
  if (busy || refused || last?.role !== 'assistant' || rowKey(last) === from || last.outcome === 'stopped') return;
  if (document.querySelector(`[data-chat="${jobId}"]`)) return;
  putChat(qc, jobId, () => ({ ready: true }));
  const o = { id: `chat-${jobId}`, waits: true, action: { label: 'Open', onClick: () => open(jobId) } };
  if (last.outcome === 'error') toast.error(`No answer about ${about}. The question is kept.`, o);
  else toast(`Answer ready about ${about}`, o);
}

const RECENT = 'jh.recentChats';
export function recentChats(): number[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : [];
  } catch { return []; }
}
export function touchChat(jobId: number) {
  try { localStorage.setItem(RECENT, JSON.stringify([jobId, ...recentChats().filter((x) => x !== jobId)].slice(0, 20))); } catch { /* storage unavailable: the order is not kept */ }
}

/** The job whose chat is on screen, for the job's own button (pressed) and its Escape. */
export const ChatOn = createContext<{ on: number | null; close: () => void }>({ on: null, close: () => undefined });
