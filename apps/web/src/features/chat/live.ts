import { createContext } from 'react';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { ChatData, ChatEvent, ChatInput, ChatMessage } from '@jh/shared';
import { sendChat } from '@/api/chat';
import { api, ApiError, notFound } from '@/api/client';
import { toast } from '@/lib/messages';
import { applyEvent, type LiveTrace } from './liveTrace';

/** A reply that is coming: `from` is the newest row's key when it was sent, `q` the question not yet saved (null on a retry), `reading` false
 * once the read of it has ended. */
export type Live = LiveTrace & { from: string; q: string | null; startedAt: number; reading: boolean };
/** What a job's chat holds while the app is open, whether or not it is on screen: the reply coming, one not yet seen, a question half typed. */
export interface ChatState { live: Live | null; ready: false | 'done' | 'failed'; draft: string }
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
export const chatMark = (s: ChatState | undefined): 'wait' | 'ready' | 'failed' | null => (s?.live ? 'wait' : s?.ready === 'failed' ? 'failed' : s?.ready ? 'ready' : null);
export const seenChat = (qc: QueryClient, jobId: number) => { if (qc.getQueryData<Chats>(KEY)?.[jobId]?.ready) putChat(qc, jobId, () => ({ ready: false })); };

/** An event from the wire: an object with a known type and the fields applyEvent reads. Anything else is skipped. */
const known = (e: unknown): e is ChatEvent => {
  const { type, text, call, down } = (e ?? {}) as Record<string, unknown>;
  const obj = (v: unknown) => typeof v === 'object' && v !== null;
  return type === 'text' ? typeof text === 'string' : type === 'call' ? obj(call) && typeof (call as { id?: unknown }).id === 'string' : type === 'down' && obj(down);
};

// The questions still waiting for their answer, so a reload goes on waiting for them.
const ASKED = 'jh.chatAsked';
type Asked = { from: string; about: string; startedAt: number };
function asked(): Partial<Record<string, Asked>> {
  try { return (JSON.parse(sessionStorage.getItem(ASKED) ?? '{}') ?? {}) as Partial<Record<string, Asked>>; } catch { return {}; }
}
function setAsked(jobId: number, a?: Asked) {
  try { sessionStorage.setItem(ASKED, JSON.stringify({ ...asked(), [jobId]: a })); } catch { /* storage unavailable: a reload forgets the question */ }
}

const liveOf = (qc: QueryClient, jobId: number) => qc.getQueryData<Chats>(KEY)?.[jobId]?.live;
const readChat = (jobId: number) => api<ChatData>('GET', `jobs/${jobId}/chat`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The reply is over. One that ended off screen marks its job and says so, with Open. */
function finish(qc: QueryClient, jobId: number, from: string, about: string, open: (jobId: number) => void) {
  setAsked(jobId);
  putChat(qc, jobId, () => ({ live: null }));
  const last = qc.getQueryData<ChatData>(['chat', jobId])?.messages.at(-1);
  if (last?.role !== 'assistant' || rowKey(last) === from || last.outcome === 'stopped') return;
  if (document.querySelector(`[data-chat="${jobId}"]`)) return;
  const failed = last.outcome === 'error';
  putChat(qc, jobId, () => ({ ready: failed ? 'failed' : 'done' }));
  const o = { id: `chat-${jobId}`, waits: true, action: { label: 'Open', onClick: () => open(jobId) } };
  if (failed) toast.error(`No answer about ${about}. The question is kept.`, o);
  else toast(`Answer ready about ${about}`, o);
}

/** Waits for a reply whose read is gone (dropped, or the page was reloaded). */
async function follow(qc: QueryClient, jobId: number, from: string, about: string, open: (jobId: number) => void) {
  const mine = liveOf(qc, jobId)?.startedAt;
  while (mine !== undefined && liveOf(qc, jobId)?.startedAt === mine) {
    try {
      const d = await qc.fetchQuery({ queryKey: ['chat', jobId], queryFn: () => readChat(jobId), staleTime: 0 });
      if (!d.busy) return finish(qc, jobId, from, about, open);
    } catch (e) {
      // The job is gone: nothing is coming. Anything else may pass.
      if (notFound(e)) { setAsked(jobId); return putChat(qc, jobId, () => ({ live: null })); }
    }
    await wait(2000);
  }
}

/** After a reload: marks the jobs still waiting for an answer and says so when it comes. */
export function resumeChats(qc: QueryClient, open: (jobId: number) => void) {
  for (const [id, a] of Object.entries(asked())) {
    const jobId = Number(id);
    if (!a || liveOf(qc, jobId)) continue;
    putChat(qc, jobId, () => ({ live: { from: a.from, q: null, text: '', calls: [], down: [], startedAt: a.startedAt, reading: false } }));
    void follow(qc, jobId, a.from, a.about, open);
  }
}

/** Stop pressed before the server is known to have the question: it is sent once the server has. */
export async function stopWhenHeard(qc: QueryClient, jobId: number, stop: () => void) {
  while (liveOf(qc, jobId)?.reading) {
    const d = await readChat(jobId).catch(() => undefined);
    if (d?.busy) return stop();
    await wait(300);
  }
}

/** Asks and follows the reply for as long as the app is open: the job, the chat and the page may all be left meanwhile. */
export async function askChat(qc: QueryClient, jobId: number, input: ChatInput, about: string, open: (jobId: number) => void) {
  const rows = () => qc.getQueryData<ChatData>(['chat', jobId]);
  const from = rowKey(rows()?.messages.at(-1));
  const q = 'text' in input ? input.text : null;
  const startedAt = Date.now();
  setAsked(jobId, { from, about, startedAt });
  putChat(qc, jobId, () => ({ ready: false, live: { from, q, text: '', calls: [], down: [], startedAt, reading: true } }));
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
  if (refused) { setAsked(jobId); return putChat(qc, jobId, () => ({ live: null })); }
  // A dropped read leaves the server still answering: the partial text stays until a poll sees it done.
  if (!rows()?.busy) return finish(qc, jobId, from, about, open);
  putChat(qc, jobId, (s) => ({ live: s.live ? { ...s.live, reading: false } : null }));
  return follow(qc, jobId, from, about, open);
}

/** A question half typed, kept by job through a reload. */
export const draftStore = {
  get: (jobId: number) => { try { return sessionStorage.getItem(`jh.chatDraft.${jobId}`); } catch { return null; } },
  set: (jobId: number, text: string) => {
    try { if (text) sessionStorage.setItem(`jh.chatDraft.${jobId}`, text); else sessionStorage.removeItem(`jh.chatDraft.${jobId}`); } catch { /* storage unavailable: a reload forgets it */ }
  },
};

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
