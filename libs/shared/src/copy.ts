import type { ErrorKind, PipelineKind } from './schemas';

/** `notRun`: the blocking prerequisite never ran (or archive cut it), rather than failed. */
export interface ErrorCtx { host?: string; chars?: number; status?: number; prerequisite?: string; notRun?: boolean; message?: string; minutes?: number }

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const banner = {
  ai_auth: () => 'Claude is logged out. Run `claude` in a terminal and log in, then Resume.',
  ai_quota: (message?: string) => ['Claude usage limit reached. Resume when it resets.', message].filter(Boolean).join(' '),
  ai_billing: (message?: string) => `Claude billing problem: ${message ?? 'unknown'}. Fix it, then Resume.`,
  ai_config: (message?: string) => `Claude configuration problem: ${message ?? 'unknown'}. Fix it, then Resume.`,
  ai_cli_missing: () => 'Claude CLI not found. Install Claude Code, then Resume.',
};

const waiting = {
  linkedinPacing: (min: number) => `Waiting for LinkedIn pacing (about ${min} min)`,
  linkedinBusy: 'Waiting for the LinkedIn browser',
  claudePaused: 'Waiting: Claude paused',
  /** A queued run nothing user-visible holds: it waits its turn behind the runs ahead of it. */
  queued: { read: 'Waiting to read the post', screen: 'Waiting for the quick check', research: 'Waiting to research the company', score: 'Waiting to score the fit' },
};

export function errorMessage(kind: ErrorKind, ctx: ErrorCtx = {}): string {
  switch (kind) {
    case 'needs_login': return ctx.host ? `The page needs a login (${ctx.host}).` : 'The page needs a login.';
    case 'too_little_text': return `Page showed only ${ctx.chars ?? 0} characters.`;
    case 'removed': return ctx.status ? `This posting looks removed (HTTP ${ctx.status}).` : 'This link shows no job posting; it may be closed.';
    case 'linkedin_login': return 'LinkedIn asked to sign in. Log in to LinkedIn under Profile & settings, Integrations, then Retry.';
    case 'chrome_locked': return "The app's LinkedIn browser is busy. Try again in a moment.";
    case 'site_blocked': return 'This site blocks automated reading.';
    case 'blocked': return `${cap(ctx.prerequisite ?? 'previous step')} ${ctx.notRun ? 'has not run yet; run it first.' : 'failed earlier; re-run it first.'}`;
    case 'interrupted': return 'Interrupted by restart.';
    case 'ai_timeout': return `Timed out after ${ctx.minutes ?? 5} minutes.`;
    case 'ai_auth': case 'ai_cli_missing': return banner[kind]();
    case 'ai_quota': case 'ai_billing': case 'ai_config': return banner[kind](ctx.message);
    case 'unknown': return ctx.message || 'Something went wrong.';
  }
}

const FAILED: Record<Exclude<PipelineKind, 'read'>, string> = { screen: 'Quick check failed', research: 'Research failed', score: 'Scoring failed' };
/** A failed quick check, research or scoring run; a failed read keeps the reader's own message. */
const runFailed = (run: PipelineKind, message: string): string => (run === 'read' ? message : `${FAILED[run]}: ${message}`);
/** The note on a job whose quick check skipped research; the reason's own closing full stop is dropped so it reads once. */
const researchSkipped = (reason: string): string => `Quick check: ${reason.trim().replace(/\.+$/, '') || 'clear misfit'}. Research skipped.`;

export const copy = {
  runFailed,
  researchSkipped,
  duplicateOf: (company: string, title: string) => `Looks like the same role as ${company} - ${title} (already on your board).`,
  /** The reason on the follow-up a move to Applied sets. */
  followUpDefault: 'No reply yet?',
  /** JobSummary.company when the research done since the read found no client (the card adds "· posted by <posters>"). */
  clientNotNamed: 'Client not named',
  /** A company that is one of the post's posters (companySource 'poster'), wherever the job is named: the posters it came through. */
  postedBy: (chain: string[]) => `posted by ${chain.join(' → ')}`,
  /** The research step's running label: the employer it settled on, else the poster it searches behind, else neither known. */
  researching: {
    client: (name: string) => `Researching ${name}`,
    finding: (poster: string) => `Looking for the client ${poster} is hiring for`,
    company: 'Researching the company',
  },
  /** The Rejected automatically section of the Inbox. */
  rejected: {
    title: 'Rejected automatically',
    header: (n: number, line: number) => `${n} moved to Done below your line of ${line}`,
    okAll: (n: number) => `OK all ${n}`,
    hint: 'OK clears a job from this list; it stays in Done on the Board. OK, Not right, I applied and Pass all teach the scorer.',
    empty: (line: number) => `Nothing rejected automatically. A job whose fit lands below your line of ${line} shows here, so you can confirm it or bring it back.`,
    reason: (score: number, below: number, refresh: boolean) => `Fit ${score.toFixed(1)} is below your line of ${below}${refresh ? ', after a research refresh' : ''}.`,
    movedOn: (at: string) => `Moved to Done ${at}`,
    movedBack: (at: string) => `Moved back by you ${at}`,
    ok: 'OK',
    notRight: 'Not right, move back to To decide',
    change: 'Change scores',
    editTitle: (company: string) => `Your scores for ${company}`,
    editHint: "Click a score to set your own, a whole number 0-10, as in the job's detail. Your scores teach the scorer.",
    clears: (s: string, line: number) => `${s} clears your line of ${line}. Saving moves it back to To decide.`,
    stays: (s: string, line: number) => `${s} is still below your line of ${line}. Saving keeps it here, with your scores.`,
    cancel: 'Cancel',
    saveMove: 'Save and move to To decide',
    saveStay: 'Save my scores',
    okToast: (company: string) => `${company} cleared from Rejected automatically. It stays in Done on the Board.`,
    okAllToast: (n: number) => `Cleared ${n} jobs. They stay in Done on the Board.`,
    backToast: (company: string) => `${company} moved back to To decide.`,
    saveToast: (company: string) => `${company} is back in To decide with your scores.`,
    saveError: "Couldn't save your scores: the server did not answer. Nothing was changed.",
    loadError: "Couldn't load the scores.",
    more: (k: number) => `Show ${k} more`,
  },
  /** The user's own fit scores; `Label` is a SCORE_LABEL. */
  yours: {
    captionOverall: 'You set the overall yourself; it wins over the criteria.',
    captionAi: "The AI's overall. Set any criterion and the overall is recomputed.",
    captionNone: 'No score yet.',
    hint: 'Click a score to set your own, a whole number 0-10.',
    back: "Back to the AI's scores",
    backToast: "Back to the AI's scores.",
    backError: "Couldn't go back to the AI's scores: the server did not answer.",
    undo: 'Undo',
    saving: (label: string) => `Saving your ${label} score…`,
    savingBadge: 'saving…',
    // `above`: the overall box shows a score that is not the AI's (recomputed, or the mean of yours), so the alert points at it.
    error: (n: number, label: string, earlier?: number, above = false) => `Couldn't save your ${n} for ${label}: the server did not answer. ${earlier != null ? `Your earlier ${earlier}` : above ? 'The score above' : "The AI's score"} shows until it saves.`,
    resetError: (label: string) => `Couldn't reset your ${label} score: the server did not answer.`,
    // Toasts for a save that failed once its panel was gone: nothing will retry it, so they name the job and say nothing changed.
    lostError: (n: number, label: string, job: string) => `Couldn't save your ${n} for ${label} on ${job}: the server did not answer. Nothing was changed.`,
    lostResetError: (label: string, job: string) => `Couldn't reset your ${label} score on ${job}: the server did not answer. Nothing was changed.`,
    lostBackError: (job: string) => `Couldn't go back to the AI's scores on ${job}: the server did not answer. Nothing was changed.`,
    notSaved: 'Not saved',
    retry: (n: number) => `Retry ${n}`,
    invalid: 'Enter a whole number from 0 to 10.',
    badge: 'yours',
    ratedOf5: (n: number) => `${n} of 5 rated by you`,
    setOverall: 'Set your overall',
    changeOverall: 'Change your overall',
    clearOverall: 'Clear your overall',
    ai: (n: string) => `AI ${n}`,
    handNoAi: 'No AI score yet: this job was added by hand. Your scores below are the only ones.',
    scoreIt: 'Score it with AI',
    dealbreakerCapped: (list: string) => `Dealbreaker hit: ${list}. The AI's score is capped at 2.`,
  },
  staleProfile: 'This score used an older version of your profile.',
  fitNeedsProfile: 'Fit scores need a profile',
  errorMessage,
  banner,
  waiting,
  notListed: 'Not listed',
  variesByLocation: 'Varies by location',
  notAJobLink: 'Not a job link',
  repeatedAbove: 'Repeated above',
  linkedinReadNote: 'read in your browser, one at a time',
  notScored: 'Not scored yet.',
  unscoredJobs: (n: number) => `${n} ${n === 1 ? 'job has' : 'jobs have'} no score yet.`,
  staleScores: (n: number) => `You changed your profile since ${n} ${n === 1 ? 'score was' : 'scores were'} computed.`,
};
