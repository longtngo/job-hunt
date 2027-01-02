import { z } from 'zod';
import { Head, type CareerView } from './career';
import type { FigureAsk, Gap, WordingChange, WordingDraft, WordingView } from './wording';

/** The resume printed from the career record (backlog 246). */
export const Run = z.object({ s: z.string(), b: z.literal(true).optional(), i: z.literal(true).optional() });
export type Run = z.infer<typeof Run>;
export const TextBlock = z.object({ kind: z.enum(['bullet', 'plain', 'label', 'pair']), text: z.string(), runs: z.array(Run), ids: z.array(z.string()) });
export type TextBlock = z.infer<typeof TextBlock>;
/** A job: `lines` is [titleLine, metaLine]. Education: `head.dates` is the year column, `lines` the printed lines beside it.
 * A certification (backlog 298): the same, with one line, `name` or `name, issuer`. */
export const HeadBlock = z.object({ kind: z.enum(['job', 'education', 'certification']), id: z.string(), head: Head, lines: z.array(z.string()) });
export type HeadBlock = z.infer<typeof HeadBlock>;
export type Block = TextBlock | HeadBlock;
export const ResumeDoc = z.object({ v: z.literal(1), sections: z.array(z.object({ title: z.string(), blocks: z.array(z.union([TextBlock, HeadBlock])) })) });
export type ResumeDoc = z.infer<typeof ResumeDoc>;

export type GeneralView = {
  state: 'not-read' | 'reading' | 'printing' | 'ready' | 'check-failed' | 'unmatched' | 'chrome-failed';
  /** The words an error state shows. */
  reason: string | null;
  /** Its one button: Open My career / Open Application answers / Try again. */
  action: 'career' | 'profile' | 'again' | null;
  /** Set when state is ready. */
  check: { pages: number } | null;
  /** The print hash of what is shown; the reading view is fetched by it. */
  hash: string | null;
  /** ISO. */
  approvedAt: string | null;
  changed: boolean;
  /** The words are the approved copy's, the ready print is not: the template or the upload's bold and italics differ. */
  looks: boolean;
  uploadedName: string | null;
  generalName: string;
  career: CareerView['state'];
};

/** The states of a `GeneralView` that pass by themselves, so the page waits on them. */
export type WorkState = Extract<GeneralView['state'], 'printing' | 'reading'>;
export const working = (state: GeneralView['state'] | undefined): state is WorkState => state === 'printing' || state === 'reading';

/** A resume for one job (backlog 248). */
/** `sent`: the job's own resume went to the employer, and is locked (backlog 249). */
export type JobResumeState = 'none' | 'making' | 'failed' | 'draft' | 'approved' | 'sent';

/** What the review window reads; 247's view fits it, but for `gaps`. */
export type ReviewView = Pick<WordingView, 'state' | 'updatedAt' | 'doc' | 'contact' | 'hash' | 'ids' | 'jobs' | 'lists'> & { gaps: Gap[]; draft: ReviewDraft | null; /** A job's draft: the general resume, for Side-by-side (backlog 250). */ general?: ResumeDoc };
/** A job's draft as shown: an open question about a new figure says what Yes would do. */
export type ReviewDraft = Omit<WordingDraft, 'changes'> & { changes: (Omit<WordingChange, 'ask'> & { ask?: { words: string[]; ok: boolean; figure?: FigureAsk } })[] };

/** Made for this job, the approved general one, or the uploaded file. */
export type ResumeSource = 'job' | 'general' | 'uploaded';

/** Why an approved copy no longer matches the record; `serious`: a head, a figure or the contact line. */
export type Outdated = { serious: boolean; what: string };

export type JobResumeView = {
  /** `failed` because the stored draft cannot be read: only Delete gets past it. */
  unreadable?: true;
  jobId: number;
  company: string;
  title: string;
  /** `draft` wins over `approved`: an approved copy with a newer draft is `draft` with `approved` set. */
  state: JobResumeState;
  error: string | null;
  cannot: { reason: string | null; action: 'career' | null } | null;
  review: ReviewView | null;
  /** The waiting draft differs from the approved copy's: Keep has something to drop. */
  edited: boolean;
  approved: {
    at: string;
    /** `doc`, `draft` and `contact` are null for a stored copy that cannot be read. */
    doc: ResumeDoc | null;
    draft: WordingDraft | null;
    ids: Record<string, string>;
    contact: WordingView['contact'];
    gaps: Gap[];
    outdated: Outdated | null;
    /** The clean-up deleted its file (backlog 251); a download makes it again. */
    cleaned?: true;
  } | null;
  /** What went out for this job, as it was then; also a general or uploaded resume, whatever the state. `copy` null: only the file can be had. */
  sent: {
    id: number;
    at: string;
    source: ResumeSource;
    name: string;
    cleaned?: true;
    copy: { doc: ResumeDoc; contact: NonNullable<WordingView['contact']>; draft: WordingDraft | null; ids: Record<string, string>; gaps: Gap[] } | null;
  } | null;
  /** The latest other job of this company that was applied to, and how many more there are. */
  same: { jobId: number; title: string; at: string; more: number } | null;
  /** What Undo must send back. */
  undo: { was: 'approve' | 'keep'; at: number } | null;
  /** An "Ask for a change" is out (backlog 250). */
  asking?: true;
  /** The context folders are being looked in for this resume (backlog 300). */
  looking?: true;
  /** They can be looked in: the switch is on and they are in use. */
  folders?: true;
};

/** The answer to an "Ask for a change". `show`: the change it is about; `done`: the draft changed. */
export type JobResumeAsked = { view: JobResumeView; said: string; show: string | null; done: boolean };

export type JobResumeRow = { jobId: number; company: string; title: string; state: Exclude<JobResumeState, 'none'>; at: string; outdated: Outdated | null; /** Its job is Done. */ done?: true };

/** Days after a job is Done until its resumes' files are deleted (backlog 251). */
export const CLEAN_DAYS = z.number().int().min(1).max(3650);
/** A resume of a Done job, which Purge now would delete. */
export type PurgeJob = { jobId: number; company: string; title: string; sent: boolean };
/** `key`: the list as shown; Purge now deletes that one or none. */
export type ResumeCleanup = { days: number; purge: { key: string; jobs: PurgeJob[] } };
