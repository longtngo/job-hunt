// Fill the form (backlog 95): the types the API and the extension share.
import type { Field } from './form-scan';

/** Why a question is left for the user. `leftWhy` (api fill/policy) takes the first that applies of: cut, trap / ai-use, secret, signature, consent, you, voluntary, pay, other-person, and last the weak signs of consent and you (a consent heading over a choice, a box alone). */
export type LeftWhy = 'you' | 'pay' | 'consent' | 'voluntary' | 'secret' | 'other-person' | 'trap' | 'ai-use' | 'no-answer' | 'too-long' | 'needs-job' | 'cut' | 'ai-failed' | 'no-file' | 'signature' | 'not-seen' | 'refused' | 'busy';

export type FillItem = { id: string; required: boolean } & (
  | ({ state: 'fill'; value: string; option?: number; quote?: string } & (
      | { from: 'details' | 'ai'; basis?: never; saved?: never }
      | { from: 'ai'; basis: 'guess'; saved?: never }
      | { from: 'ai'; basis: 'self-id'; answer: string; saved?: never }
      /** The user's saved answer to the question `saved`, to be checked. */
      | { from: 'ai'; basis: 'saved'; saved: string }))
  | { state: 'file'; name: string; base64: string }
  | { state: 'pending'; essay: boolean }
  | { state: 'left'; why: LeftWhy; aimed?: true }
  | { state: 'keep' }
);
/** `cut`: its label or option list was truncated or dropped, so the words the rules look for may be missing. */
export type FillField = Field & { cut?: true };
export type FillReply = { id: string; job: { id: number; title: string; company: string; read: 'ready' | 'reading' | 'failed' } | null; maybe?: { id: number; title: string; company: string }; items: FillItem[] };
