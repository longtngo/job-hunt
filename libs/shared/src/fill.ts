// Fill the form (backlog 95): the types the API and the extension share.
import type { Field } from './form-scan';
import type { FormReadOutput } from './apply';
import type { ResumeSource } from './resumes';

/** Why a question is left for the user. `leftWhy` (api fill/policy) takes the first that applies of: cut, trap / ai-use, secret, signature, consent, you, voluntary, pay, other-person, and last the weak signs of consent and you (a consent heading over a choice, a box alone). */
export type LeftWhy = 'you' | 'pay' | 'consent' | 'voluntary' | 'secret' | 'other-person' | 'trap' | 'ai-use' | 'no-answer' | 'too-long' | 'needs-job' | 'cut' | 'ai-failed' | 'no-file' | 'signature' | 'not-seen' | 'refused' | 'busy'
  /** Which resume goes in is a question to the user: nothing that depends on it is filled (backlog 249). */
  | 'needs-resume';

/** A file of the context folders, as the person knows it. `day`: the date in its name or folder, `yyyy-mm-dd`. */
export type FileRef = { title: string; folder: string; day?: string };

export type FillItem = { id: string; required: boolean } & (
  | ({ state: 'fill'; value: string; option?: number; quote?: string } & (
      | { from: 'details' | 'ai'; basis?: never; saved?: never }
      | { from: 'ai'; basis: 'guess'; saved?: never }
      | { from: 'ai'; basis: 'self-id'; answer: string; saved?: never }
      /** The user's saved answer to the question `saved`, to be checked. */
      | { from: 'ai'; basis: 'saved'; saved: string }))
  | { state: 'file'; name: string; base64: string }
  /** An essay that used the context folders (backlog 300): the person reads it, and may change it, before it goes in the page. Sent only to an
   * extension that says it can show one. */
  | { state: 'draft'; value: string; files: FileRef[] }
  | { state: 'pending'; essay: boolean }
  | { state: 'left'; why: LeftWhy; aimed?: true }
  | { state: 'keep' }
);
/** `cut`: its label or option list was truncated or dropped, so the words the rules look for may be missing. */
export type FillField = Field & { cut?: true };
/** Which resume a run uses. `job`: the job's own, also out of date, when one is in the form already. */
export type FillResume = 'job' | 'general';
/** With Optimized resumes on. `used`: the resume in the form and behind its AI answers; `changed`: its record has other words since. `ask`: the
 * job's own is out of date in `what`, a date, title, employer or number, so nothing goes in before the user's choice; `locked`: it was sent,
 * so it cannot be updated. */
export type FillResumeInfo = { used: { source: ResumeSource; name: string | null; changed?: true } } | { ask: { what: string; locked?: true } };
/** `other`: the page is another post of it, not its own link. `line`: what to know before filling a form for it again (backlog 69). */
export type FillJob = { id: number; title: string; company: string; read: 'ready' | 'reading' | 'failed'; standing?: string; other?: true; line?: string };
/** `link`: a job whose company and title are the page's, where it stands and from where: a yes links the page to it. */
export type FillMaybe = { id: number; title: string; company: string; resume?: true; link?: string };
/** What linking a page, or its Undo, came to. `off`: the page is on no job now. `own`: a job's own resume comes in or goes with it. `from`: the title it was moved from. No `change`: the page was on that job already. */
export type FillLinked = { change?: number; own?: true; off?: true; from?: string } | { refused: string };
/** One answer of a form the person submitted (backlog 287), as the page held it at the press; '' for one left empty. `from`: who wrote it, when
 * it was us (`saved`: their own saved answer); `changed`: the person changed that since. Self-ID answers and secrets are never among them. */
export type SentAnswer = { label: string; value: string; long?: true; from?: 'details' | 'ai' | 'saved'; changed?: true };
/** The resume in the form at the press. `ours`: the very file we attached, for the job `of`, from `source`. */
export type SentFile = { name: string; ours?: true; source?: FillResume; of?: number };
/** What the extension says of one send. `key`: its own, made at the press. `confirmed`: who said that it was sent; null: nobody yet. `jobId`: the person's yes to a question about that job. */
export type FillSend = { key: string; pageUrl: string; frameUrl?: string; title?: string; jobId?: number; at: string; confirmed: 'site' | 'user' | null; answers: SentAnswer[]; selfId: number; file?: SentFile };
/** What it came to. `applied`: it moved the job; `kept`: saved, the job stays where it was; `open`: saved, not confirmed. Without `id` nothing was saved: the page is no job's yet. */
export type FillSent = { id: number; job: { id: number; title: string; company: string }; state: 'applied' | 'kept' | 'open'; stage: string; answers: number } | { maybe: FillMaybe } | { none: true };
/** `stage`: where the job is now. `removed`: a job added for this send is out of Job hunt again. */
export type FillUnsent = { stage?: string; removed?: true };
/** A submitted form as the job page shows it. */
export type SentForm = { id: number; at: string; state: 'open' | 'sent'; by?: 'site' | 'user'; /** It moved the job. */ moved?: true; host: string; pageUrl: string; file: string | null; selfId: number; answers: SentAnswer[] };
/** `maybe.resume`: that job has a resume of its own, so what depends on the resume waits for the answer. */
/** Why an outline is not read. `page`: this page was read twice; `form`: this application six times; `long`: more than is sent to an AI at once. */
export type ReadRefused = 'page' | 'form' | 'site' | 'busy' | 'long';
/** A reading of the form's outline (backlog 5), as the extension polls it. */
export type FormReading = { id: string; state: 'reading' } | { id: string; state: 'done'; questions: FormReadOutput['questions']; aimedAtAi: string[] } | { id: string; state: 'failed' } | { refused: ReadRefused };
/** `foldersFailed`: the context folders could not be read, so an essay was written without them. */
export type FillReply = { foldersFailed?: true; resume?: FillResumeInfo; id: string; job: FillJob | null; maybe?: FillMaybe; items: FillItem[] };
