import { z } from 'zod';

export type ChatRole = 'user' | 'assistant';
export type ChatOutcome = 'done' | 'stopped' | 'error';
export interface ChatMessage { id: number; role: ChatRole; text: string; outcome: ChatOutcome | null; error: string | null; at: string }
export interface ChatData { messages: ChatMessage[]; busy: boolean }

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
};
