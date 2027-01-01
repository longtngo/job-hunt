import type { PostLine } from './ai-text';
import { z } from 'zod';
import { plural, statusLabel } from './copy';
import type { JobRef, Status } from './schemas';

export const APPLY_SLOT_STATES = ['starting', 'running', 'waiting', 'review', 'submitting', 'stopped'] as const;
export const APPLY_OPEN_STATES = [...APPLY_SLOT_STATES, 'queued', 'confirm'] as const;
export const APPLY_STATES = [...APPLY_OPEN_STATES, 'submitted', 'closed'] as const;
export type ApplyState = (typeof APPLY_STATES)[number];
/** The states the runner reports to its host; `submitted` goes through the host's `submitted()` and `closed` through `closed()`. */
export type RunState = Extract<ApplyState, 'running' | 'waiting' | 'review' | 'stopped' | 'confirm'>;
/** A job whose open run is in one of these has left the Inbox for the Applying tab. Stop puts the job back: a `stopped` run's job is in the
 * Inbox (I applied or Pass there closes the run), and so is any state not listed here. */
const APPLY_AWAY_STATES: readonly ApplyState[] = ['starting', 'running', 'waiting', 'review', 'submitting', 'queued', 'confirm'];
export const awayApplying = (j: { applying?: { state: ApplyState } }): boolean => !!j.applying && APPLY_AWAY_STATES.includes(j.applying.state);
/** A job with any open run (the away states and `stopped`) is never auto-dismissed: the user may be finishing a stopped run's form by hand. */
export const protectedApplying = (j: { applying?: { state: ApplyState } }): boolean => !!j.applying && (APPLY_OPEN_STATES as readonly ApplyState[]).includes(j.applying.state);
/** closed: timed-out | closed-by-you | crash | restart | browser | not-sent | removed | job-moved | copy-applied; stopped: by-you | no-apply | unreachable | needs-file | applied-before */
export type ApplyReason = 'timed-out' | 'closed-by-you' | 'crash' | 'restart' | 'browser' | 'not-sent' | 'removed' | 'job-moved' | 'by-you' | 'no-apply' | 'unreachable' | 'needs-file' | 'applied-before' | 'copy-applied' | 'copy-pending';
export type ApplyTurn = 'sign-in' | 'captcha' | 'code' | 'question' | 'not-ready' | 'no-move' | 'stuck';
export const ApplyStop = z.enum(['always', 'unsure', 'never']);
export type ApplyStop = z.infer<typeof ApplyStop>;
/** Review scope (Q-D): every page that sends (`page`), or once before the control that looks final (`end`). */
export const ApplyReviewAt = z.enum(['page', 'end']);
export type ApplyReviewAt = z.infer<typeof ApplyReviewAt>;

const S = z.string().trim().max(300);
export const ApplyDetails = z
  .strictObject({
    fullName: S, email: S, phone: S, city: S, linkedin: S, website: S, earliestStart: S,
    authorizedUs: z.enum(['Yes', 'No']),
    sponsorship: z.enum(['No, now or later', 'Yes']),
    employment: z.enum(['Employed, open to offers', 'Not employed', 'Notice period']),
    gender: z.enum(['Decline to self-identify', 'Male', 'Female', 'Non-binary']),
    race: z.enum(['Decline to self-identify', 'Asian', 'Black or African American', 'Hispanic or Latino', 'White', 'Two or more races']),
    veteran: z.enum(['I am not a protected veteran', 'I am a protected veteran', 'Decline to self-identify']),
    disability: z.enum(['I do not wish to answer', 'Yes', 'No']),
    hispanic: z.enum(['No', 'Yes', 'Decline to answer']),
    pronouns: z.enum(['He/him', 'She/her', 'They/them', 'Decline to answer']),
    orientation: z.enum(['Heterosexual or straight', 'Gay', 'Lesbian', 'Bisexual', 'Asexual', 'Queer', 'Decline to answer']),
    transgender: z.enum(['No', 'Yes', 'Decline to answer']),
    fillSelfId: z.boolean(),
    basicsConfirmed: z.boolean(),
  })
  .partial();
export type ApplyDetails = z.infer<typeof ApplyDetails>;

/** `aimed`: a field aimed at an AI that the agent left alone; `left-blank`: a question about your AI use that you left blank. `drafted`: an essay the agent wrote into the form itself, unseen by you (reviewed as a check). `loose` is kept only for older run records: nothing produces it now. `today`: the day the rule wrote for a field labelled today's date. */
export type FieldSource = 'profile' | 'resume-file' | 'saved' | 'today' | 'asked' | 'essay' | 'essay-edited' | 'drafted' | 'guess' | 'loose' | 'typed' | 'aimed' | 'left-blank';
export const MARKED: Record<FieldSource, 'you answered' | 'check' | 'aimed at AI' | 'left blank' | null> = {
  profile: null, 'resume-file': null, saved: null, today: null,
  asked: 'you answered', essay: 'you answered', 'essay-edited': 'you answered', typed: 'you answered',
  drafted: 'check', guess: 'check', loose: 'check',
  aimed: 'aimed at AI', 'left-blank': 'left blank',
};
/** A source's mark, null when it is none; a source this build does not know is marked check (the safe side). */
export const markOf = (s: FieldSource) => (Object.prototype.hasOwnProperty.call(MARKED, s) ? MARKED[s] : 'check');
/** `savedId`: the saved answer the value came from, when known (older records have none). `you`: the user chose to leave it blank. */
export type SentField = { page: number; label: string; value: string; source: FieldSource; savedId?: number; you?: true };
export type RunStep = { at: string; kind: 'ok' | 'now' | 'you' | 'youstep' | 'bad' | 'ask' | 'sent'; text: string; sub?: string };
/** `rememberable`: false for a secret, voluntary, consent, signature, cut or aimed question, one in another person's section, and a lone box labelled only "Yes": its answer is never remembered; `placeholder`: a select's own empty choice ("Select..."), not among `options`. */
export type Question = { fieldId: string; label: string; kind: 'text' | 'essay' | 'choice'; options: string[]; required: boolean; reason: 'salary' | 'required' | 'essay' | 'voluntary'; context: string | null; draft: string | null; rememberable: boolean; placeholder: string | null; /** MCP report lookups the draft used (0 when none or not drafted). */ lookups: number; /** Report folders the draft read, in the Reports row's include list. */ folders: string[]; /** The question is text aimed at an AI, or asks about your AI use: never answered by the app, never remembered. */ aim?: 'trap' | 'ai-use'; /** Only the user may agree, sign or answer. */ gate?: 'consent' | 'signature' | 'you' };
export type ReviewInfo = { /** The server's name for this page as shown: sent back with the OK, which is refused when another page waits. */ key?: string; page: number; final: boolean; reason: 'always' | 'answered' | 'first' | 'skipped' | 'unread' | 'aimed' | 'after-your-send'; /** A field left blank for AI text or your AI use is required. */ requiredBlank?: true; /** Required controls the agent could not read, by label. */ unread: string[]; answered: number; guessed: number; fields: SentField[]; /** `end`: the earlier pages' sent fields ("Already sent"); `page`: none. */ sentBefore: SentField[] };
export type ApplyRecord = { host: string; pages: number; fields: SentField[]; answered: number; tookControl: number; confirmation: string | null; sent: { method: string; path: string; status: number | null; /** An Ashby autosave or upload: listed, never a send. */ draft?: true }[] };
/** A file the run is asking for: the page's chooser the user opened (`page`) or the field a needs-file stop names (`stop`); `resume` is the resume slot. */
export interface FileAsk { key: string; label: string; resume: boolean; from: 'page' | 'stop'; /** Rises each time the run raises an ask (a new chooser click), so a card can tell a new ask from the one it was dismissed on. */ seq: number }
export interface ApplyRunView {
  id: number; jobId: number; company: string | null; title: string | null; score: number | null;
  state: ApplyState; reason: ApplyReason | null; turn: ApplyTurn | null; pos: number | null; filled: boolean; line: string;
  startedAt: string | null; endedAt: string | null;
  /** The job is ingested and not archived. */
  jobBack: boolean;
  /** The job's current status; null or absent when the job is gone. */
  jobStatus?: Status | null;
  /** The job is archived. */
  jobArchived?: boolean;
  /** Who drives the page (the live run only; absent or 'agent' otherwise). */
  control?: 'agent' | 'user';
  /** A queued run held because a copy of its job awaits "Did it go through?": that job (its company, null while unreadable). Absent otherwise. */
  heldBy?: { company: string | null };
}
export interface ApplyRunDetail extends ApplyRunView {
  /** Ms left, from when this response was built, before the server refuses the card's Undo (a submitted run whose send's move to Applied is still the job's newest event, on a job not archived). Absent or 0: no Undo. A duration, not a deadline, so a skewed client clock cannot matter. Worked out for the run shown only. */
  undoableForMs?: number;
  control: 'agent' | 'user'; steps: RunStep[]; questions: Question[]; review: ReviewInfo | null; closeAt: string | null; keepOpenMin: number;
  /** This run's essay drafts by question, kept from each Take control so you can copy them while you type (latest per question). */
  drafts: { label: string; text: string }[];
  record: ApplyRecord | null; host: string | null; stepOf: { n: number; m: number } | null; page: number;
  /** The post's line aimed at applicants or AI, for the review reminder. */
  postLine?: PostLine | null;
  /** The job already applied to that stopped this run (applied-before, copy-applied); null otherwise. */
  appliedBefore: JobRef | null;
  /** The file field the run is asking the user to fill (a chooser they opened, or a needs-file stop); live run only. */
  ask?: FileAsk | null;
  /** The file name of the profile's saved resume; null when there is none. */
  savedResume: string | null;
  /** The last web page the run was on; null when none was recorded. */
  pageUrl: string | null;
  /** The stopped run this one reopens; null otherwise. */
  reopenOf: number | null;
  /** A reopen's page is loading: nobody can take it yet. */
  opening: boolean;
  /** Why the server would refuse to start this job again, on a stopped or closed run; null otherwise. */
  startBlock: string | null;
  /** At `confirm`: the send in question was the person's own. */
  youSent?: boolean;
}
export interface ApplyData { now: ApplyRunView | null; queue: ApplyRunView[]; finished: ApplyRunView[]; paused: boolean; /** Labs: "Apply for me (Beta)" is on; off refuses every run starter. */ enabled: boolean; /** A sign-in view holds the browser, so no queued run starts (present only then). */ signIn?: true; /** The slot's keep-open close timer is armed (present only then): the queue advances when it fires. */ closing?: true; needsYou: number }
/** What turning Apply for me off did: queued runs closed, and where the live run's stop landed (`confirm`: it may have sent; the client tells the user about `confirm` and any state still closing, and nothing for `closed`, `stopped`, `submitted` or none). */
export type EnabledResult = { removed: number; liveEnd: ApplyState | null };
export type ApplyFrame = { seq: number; runId: number | null; jpeg?: string; path?: string; host?: string };

export const AnswerInput = z.strictObject({ fieldId: z.string().max(20), value: z.string().max(20_000).optional(), remember: z.boolean().optional(), skip: z.literal(true).optional() });
export const SavedAnswerInput = z.strictObject({ question: z.string().trim().min(1).max(500), answer: z.string().trim().min(1).max(5000) });
export type AnswerInput = z.infer<typeof AnswerInput>;
export type SavedAnswerInput = z.infer<typeof SavedAnswerInput>;
/** `lastUsedOn`: the company of the last use. `secret`: the question looks secret (the API's isSecret), so it fills only a question worded the same and never goes to the AI. */
export type SavedAnswer = { id: number; key: string; question: string; answer: string; uses: number; lastUsedOn: string | null; secret: boolean };
/** The model's second opinion that a field's own text addresses an AI. A flag it spells wrong is no flag, never a failed answer. */
const aimedAtAi = z.boolean().optional().catch(undefined);
export const ApplyMapOutput = z.object({ fields: z.array(z.object({ id: z.string(), value: z.string().nullable(), basis: z.enum(['profile', 'resume', 'saved', 'guess', 'unknown']), essay: z.boolean(), saved: z.number().nullable().optional(), quote: z.string().nullable().optional(), aimedAtAi })) });
export const ApplyEssayOutput = z.object({ text: z.string(), aimedAtAi });

/** The run's reason says the post has no usable Apply (no-apply, unreachable, needs-file): stopped for it, the run waits on you; closed with it, it stays "Couldn't apply". */
export const noUsableApply = (r: { reason: string | null }): boolean => r.reason === 'no-apply' || r.reason === 'unreachable' || r.reason === 'needs-file';

/** Runs that wait on the user: waiting, review, confirm, or stopped because the post has no usable Apply. */
export function needsYouOf(r: Pick<ApplyRunView, 'state' | 'reason'>): boolean {
  return r.state === 'waiting' || r.state === 'review' || r.state === 'confirm' || (r.state === 'stopped' && noUsableApply(r));
}

/** "Acme's", and "Northwind Robotics'" for a name ending in s. */
export const possessive = (name: string) => (name ? `${name}'${/s$/i.test(name) ? '' : 's'}` : '');
const notSent = (filled: boolean) => (filled ? 'Not submitted.' : 'Nothing was sent.');
const notSentShort = (filled: boolean) => (filled ? 'not submitted' : 'nothing sent');

const YOU_SENT = 'You sent something on this page while you had control.';

export const applyCopy = {
  notSent,
  pill: { starting: 'Starting', agent: 'Agent has control', wait: 'Waiting for you', you: 'You have control', review: 'Paused before Submit', done: 'Submitted', bad: 'Stopped', notStarted: 'Not started' },
  review: {
    label: (company: string) => `Check this page before it goes to ${company}`,
    bold: (n: number, button: string) => (n ? `Check the ${plural(n, 'marked field')}, then press ${button}.` : `Check what this page sends, then press ${button}.`),
    reasons: {
      always: 'It stops on every page because Settings says Always stop.',
      answered: (a: number, g: number) => `It stopped because ${[a && `you answered ${plural(a, 'question')}`, g && `it guessed ${plural(g, 'field')}`].filter(Boolean).join(' and ')}.`,
      first: (company: string, host: string) => `It stopped because this is your first application to ${company} on ${host}.`,
      skipped: 'It stopped because you left a question blank.',
      unread: "It stopped because part of this page couldn't be read.",
      aimed: 'It stopped for text aimed at AI.',
      'after-your-send': `${YOU_SENT} Check this is not a second application.`,
    },
    requiredBlank: 'You left a required question blank. The form may refuse it.',
    unread: (labels: string[]) => `Part of this page wasn't read: ${labels.join(', ')}${/[.?!:]$/.test(labels.join(', ')) ? '' : '.'} Check it before sending.`,
    tail: (company: string) => `Sending it to ${company} cannot be undone.`,
    send: 'Send this page',
    submit: 'Submit application',
    take: 'Take control to change something',
    stop: "Stop, don't send",
    link: 'Change when it stops',
    table: (n: number) => `What will be sent (${plural(n, 'field')})`,
    /** Review at the end: what earlier pages sent. */
    before: (n: number) => `Already sent (${plural(n, 'field')})`,
  },
  turn: {
    label: (t: ApplyTurn) => (t === 'sign-in' ? 'Your turn · sign in' : 'Your turn'),
    'sign-in': { title: (company: string) => `${possessive(company)} careers site wants you to sign in.`, note: 'The agent never types passwords. Take control, sign in or create the account, then hand back; it carries on from there.' },
    captcha: { title: "The site wants you to prove you're human.", note: 'The agent never solves CAPTCHAs. Take control, solve it, then hand back; it carries on from there.' },
    code: { title: 'The site sent you a code.', note: 'The agent never types codes. Take control, type it, then hand back.' },
    'not-ready': { title: "The form isn't ready.", note: 'A field could not be filled twice. Take control and fill it, then hand back.' },
    'no-move': { title: "The form didn't move on.", note: 'The page may show an error. Take control and fix it, then hand back.' },
    stuck: { title: "The agent can't go on from here.", note: 'Take control and finish this page, then hand back.' },
  },
  /** The error card's line for a stopped run that cannot go on (noUsableApply). */
  couldnt: { 'no-apply': "Couldn't find an Apply button on this page.", unreachable: "Couldn't open the job post.", 'needs-file': "This form asks for a file the agent can't attach." },
  /** The card's line once a post that did not open is there: the live frame has the site's host, not Chrome's error page. */
  loaded: 'The job post has loaded now. Take control or try again.',
  /** The Applying page's line on a queued run held by a copy's pending answer. */
  heldBy: (company: string | null) => `Waiting: did your ${company ?? 'other'} application go through? Answer that first.`,
  confirm: { title: 'Did it go through?', note: 'The agent pressed a button that may have sent your application, but it saw no confirmation page.', yours: YOU_SENT, yes: 'Yes, it was sent', no: 'No' },
  /** `date` is shown for a submitted run only; the row adds its own date after the others. */
  finished: (r: Pick<ApplyRunView, 'state' | 'reason' | 'filled' | 'jobBack' | 'jobStatus' | 'jobArchived'>, date: string): string => {
    const back = r.jobBack ? ' · back in the Inbox' : '';
    if (r.state === 'submitted') return r.jobArchived ? `${date} · archived` : r.jobStatus ? `${date} · now in ${statusLabel(r.jobStatus)}` : date;
    switch (r.reason) {
      case 'closed-by-you': return `Stopped by you, ${notSentShort(r.filled)}${back}`;
      case 'timed-out': return `Timed out, ${notSentShort(r.filled)}${back}`;
      case 'not-sent': return `You said it was not sent${back}`;
      case 'no-apply': return `Couldn't apply · no Apply button${back}`;
      case 'unreachable': return `Couldn't apply · couldn't open the post${back}`;
      case 'needs-file': return `Couldn't apply · needs a file${back}`;
      case 'crash': return `The page stopped responding. ${notSent(r.filled)}${back}`;
      case 'browser': return `Couldn't start the browser.${back}`;
      case 'restart': return `Stopped: the app restarted, ${notSentShort(r.filled)}${back}`;
      case 'removed': return `Removed from the queue${back}`;
      case 'job-moved': return `Removed: the job moved${back}`;
      case 'applied-before': return `Stopped: you already applied to this posting${back}`;
      case 'copy-applied': return `Removed: a copy of a job you already applied to${back}`;
      case 'copy-pending': return 'Stopped: you may already have applied to this posting, so it waits in the queue for your answer'; // queued again: never back in the Inbox
      default: return `Stopped${back}`;
    }
  },
  settings: {
    always: 'Every page is shown to you before it is sent.',
    unsure: 'Forms filled entirely from your profile and saved answers are submitted without stopping. A drafted essay always counts as answered by you.',
    never: 'The agent still stops for sign-ins, CAPTCHAs and questions it cannot answer. It still stops on the first application to an employer.',
  },
  /** `min`: the run's keep-open minutes (Settings, 1-120); the card shows from the last minute, so the form has been idle min - 1 of them. */
  stopped: (filled: boolean, min: number) => [`Stopped. ${notSent(filled)}`, `${filled ? 'The filled form stays open so you can finish it yourself.' : 'Nothing was filled in, so there is nothing to finish here.'} It closes after ${plural(min, 'minute')} without use; any click or key in it restarts the ${plural(min, 'minute')}.`] as const,
  closing: (mmss: string, filled: boolean, min: number) => `Closes in ${mmss}. ${notSent(filled)} The form has had no clicks or keys for ${min > 1 ? plural(min - 1, 'minute') : 'under a minute'}; any use keeps it open another ${plural(min, 'minute')}.`,
  /** [bold, rest] as v3's card shows them. */
  timedOut: (filled: boolean, min: number) => [
    `Closed after ${plural(min, 'minute')} without use. ${notSent(filled)}`,
    `${filled ? '' : 'The site discards what was typed into its form. '}This job keeps the values the agent filled and your answers, so Start over fills the form again in about a minute; the card stays in To decide.`,
  ] as const,
};
