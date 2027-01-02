import type { ReactNode } from 'react';
import { type Answer, type JobResumeAsked, type JobResumePut, type ReviewView, type WordingChange, type WordingPut } from '@jh/shared';
import type { As } from '@/api/hooks';
import { ApiError } from '@/api/client';

export type PutChange = WordingPut['changes'][number];
/** An answer as pressed; `skill`: which of a term's options. */
export type Pressed = NonNullable<JobResumePut['answer']>['now'];
/** What one press changes. `was`: the answer the window showed when pressed. `line`: a line that had no change yet. */
export type Patch = { id?: string; set?: (c: WordingChange) => Partial<PutChange>; term?: string; was?: Answer; answer?: Pressed; line?: { lineId: string; text: string }; yes?: JobResumePut['yes'] };

/** What the review window reviews: the general resume's wording (247), or one job's resume (248). */
export type ReviewSource = {
  /** In the drafts' keys, so typed words of one window never show in or block another (J16). */
  key: string;
  title: string;
  /** Under the title; null while there is nothing to say yet. */
  sub: (shown?: ReviewView) => ReactNode;
  back: string;
  view: { data: ReviewView | undefined; isPending: boolean; refetch: () => unknown };
  put: (patch: Patch) => Promise<ReviewView>;
  putting: boolean;
  approve: { mutateAsync: (shown: { updatedAt: number; hash: string }) => Promise<unknown>; isPending: boolean; isSuccess: boolean; error: Error | null; reset: () => void };
  download: { mutate: (as: As) => void; isPending: boolean };
  /** In the window's middle, where there is nothing to review. */
  empty: (close: () => void) => ReactNode;
  /** On top of the notes. */
  boxes?: ReactNode;
  /** `box` and `legend`: the box of terms; `counts`: its badges say how many jobs ask. `none`: the list's heading with no change. */
  words: { box: string; legend: string; counts: boolean; none: string };
  /** A job's draft (248): a press on an unchanged record line opens its editor, and the buttons are named by kind. */
  anyLine: boolean;
  /** A job's draft (250). The heads of Side-by-side, the general resume's first. */
  sides?: [string, string];
  /** "Ask for a change". `out`: one is being made, here or from an earlier window. */
  ask?: { send: (text: string) => Promise<JobResumeAsked>; stop: () => void; out: boolean };
  /** Facts found in the context folders that wait for an answer (backlog 300). */
  waiting?: number;
  /** Where a head is changed; given where `anyLine` is. */
  career?: () => void;
  /** Why Approve is off. */
  why: (view: ReviewView) => string | null;
};

export const conflict = (e: unknown) => e instanceof ApiError && e.status === 409;
export const notSaved = (e: Error) => `Not saved: ${e.message.replace(/\.$/, '')}.`;

const gone = () => new ApiError(409, 'It changed. Look again.');
/** The draft's changes as they stand, with the one set. One that is gone is a refusal: a PUT without it would seem saved. */
export function putChanges(changes: WordingChange[] | undefined, { id, set, term }: Patch, terms: { term: string }[] | undefined): PutChange[] {
  if (!changes || (id !== undefined && !changes.some((c) => c.id === id)) || (term !== undefined && !terms?.some((m) => m.term === term))) throw gone();
  return changes.map((c) => ({ id: c.id, text: c.text, status: c.status, ok: !!c.ask?.ok, checked: c.checked, ...(c.id === id && set!(c)) }));
}
