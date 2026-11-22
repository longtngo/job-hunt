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
  linkedinPaused: 'LinkedIn needs you to log in: open Profile and run the LinkedIn import again.',
};

const waiting = {
  linkedinPacing: (min: number) => `Waiting for LinkedIn pacing (about ${min} min)`,
  linkedinLogin: 'Waiting for LinkedIn login',
  linkedinBusy: 'Waiting for LinkedIn (another page is loading)',
  claudePaused: 'Waiting: Claude paused',
  /** A queued run nothing user-visible holds: it waits its turn behind the runs ahead of it. */
  queued: { read: 'Waiting to read the post', screen: 'Waiting for the quick check', research: 'Waiting to research the company', score: 'Waiting to score the fit' },
};

export function errorMessage(kind: ErrorKind, ctx: ErrorCtx = {}): string {
  switch (kind) {
    case 'needs_login': return ctx.host ? `The page needs a login (${ctx.host}).` : 'The page needs a login.';
    case 'too_little_text': return `Page showed only ${ctx.chars ?? 0} characters.`;
    case 'removed': return ctx.status ? `This posting looks removed (HTTP ${ctx.status}).` : 'This link shows no job posting; it may be closed.';
    case 'linkedin_login': return banner.linkedinPaused;
    case 'chrome_locked': return 'Close the job-hunt Chrome window, then Retry.';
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
  staleProfile: 'This score used an older version of your profile.',
  fitNeedsProfile: 'Fit scores need a profile',
  errorMessage,
  banner,
  waiting,
  notListed: 'Not listed',
  notAJobLink: 'Not a job link',
  repeatedAbove: 'Repeated above',
  linkedinReadNote: 'read in your browser, one at a time',
  notScored: 'Not scored yet.',
  unscoredJobs: (n: number) => `${n} ${n === 1 ? 'job has' : 'jobs have'} no score yet.`,
  staleScores: (n: number) => `You changed your profile since ${n} ${n === 1 ? 'score was' : 'scores were'} computed.`,
  linkedinLoginInWindow: 'Log in in the Chrome window, then click the LinkedIn import button again.',
};
