import { z } from 'zod';
import { Head, type CareerView } from './career';

/** The resume printed from the career record (backlog 246). */
export const Run = z.object({ s: z.string(), b: z.literal(true).optional(), i: z.literal(true).optional() });
export type Run = z.infer<typeof Run>;
export const TextBlock = z.object({ kind: z.enum(['bullet', 'plain', 'label', 'pair']), text: z.string(), runs: z.array(Run), ids: z.array(z.string()) });
export type TextBlock = z.infer<typeof TextBlock>;
/** A job: `lines` is [titleLine, metaLine]. Education: `head.dates` is the year column, `lines` the printed lines beside it. */
export const HeadBlock = z.object({ kind: z.enum(['job', 'education']), id: z.string(), head: Head, lines: z.array(z.string()) });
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
