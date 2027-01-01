import { z } from 'zod';

export type ChatRole = 'user' | 'assistant';
export type ChatOutcome = 'done' | 'stopped' | 'error';
export type ReasonCode = 'timeout' | 'closed' | 'error' | 'breaker' | 'not-found' | 'bad-range' | 'refused' | 'web-error' | 'budget' | 'permission' | 'private' | 'stopped' | 'answer-timeout' | 'stream-error';
export type ToolCall = {
  id: string; source: string; sourceName: string; tool: string; arg: string;
  status: 'running' | 'done' | 'failed' | 'denied'; ms: number | null;
  result?: { text: string; folders?: string[]; hosts?: string[] };
  reason?: { code: ReasonCode; n?: number; trip?: { code: 'timeout' | 'closed'; n?: number } };
};
export type Trace = { v: 1; calls: ToolCall[]; down: { key: string; name: string }[] };
export const EMPTY_TRACE: Trace = { v: 1, calls: [], down: [] };
/** `roots`: the names of every root of the context folders, ticked or not, in stored order (context folders only). */
export type ChatSource = { key: string; name: string; scope: string[]; roots?: string[]; why?: 'off' | 'test-failed' | 'custom-off' | 'refused' };
export type ChatEvent = { type: 'text'; text: string } | { type: 'call'; call: ToolCall } | { type: 'down'; down: { key: string; name: string } };
export interface ChatMessage { id: number; role: ChatRole; text: string; outcome: ChatOutcome | null; error: string | null; at: string; trace: Trace }
/** `earlier`: the candidate's submitted applications to this company that the chat is told about. */
export interface ChatData { messages: ChatMessage[]; busy: boolean; sources: ChatSource[]; earlier: { title: string; at: string }[] }
/** One earlier application as the chat prompt is given it: the essay answers that were sent. */
export type EarlierApplication = { title: string; at: string; answers: { question: string; answer: string }[] };
export const EARLIER_RUNS_MAX = 3;
export const EARLIER_ANSWER_MAX = 1500;

export const CHAT_TEXT_MAX = 8000;
/** The history budget in characters, including the new question. */
export const CHAT_HISTORY_MAX = 60_000;

/** A new question, or a retry of the last one. Zod's max counts code points; the refine caps UTF-16 units, the unit history is cut in. */
export const ChatInput = z.union([z.strictObject({ text: z.string().trim().min(1).max(CHAT_TEXT_MAX).refine((t) => t.length <= CHAT_TEXT_MAX, `Too long: at most ${CHAT_TEXT_MAX} characters`) }), z.strictObject({ retry: z.literal(true) })]);
export type ChatInput = z.infer<typeof ChatInput>;

/** What the chat prompt is given about the job. */
export type ChatJob = {
  company: string; title: string; location: string | null; workMode: string | null; salary: string | null; technologies: string[]; description: string | null;
  facts: { key: string; value: string | null; asOf: string | null; sources: string[] }[];
  score: { score: number; rationale: string; strengths: string[]; gaps: string[] } | null;
  notes: string; status: string;
  /** Salary figures from outside sites for this title; never in the score prompt. */
  outsidePay: { title: string | null; source: string | null; figure: string; asOf: string | null }[] | null;
};
