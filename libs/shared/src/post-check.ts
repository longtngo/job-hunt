// Still-open check: the shapes, and the pure test of whether a post's visible text says it closed. No I/O here.
import { z } from 'zod';
import { normText } from './learning';
import { isLinkedinUrl } from './url-key';

/** status_events.closed_json. `said` is our own constant, never page text. */
export const ClosedReason = z.union([
  z.object({ code: z.literal('gone'), status: z.int().optional() }),
  z.object({ code: z.enum(['not_accepting', 'removed', 'unavailable']), said: z.string() }),
]);
export type ClosedReason = z.infer<typeof ClosedReason>;

export type PostVerdict =
  | { result: 'closed'; reason: ClosedReason }
  | { result: 'open' }
  | { result: 'unsure'; why: 'no-rule' | 'no-title' | 'no-about' | 'no-apply' };

/** jobs.check_json */
export const JobCheck = z.object({
  result: z.enum(['open', 'closed', 'unsure', 'signed_out', 'blocked', 'error']),
  why: z.string().optional(), status: z.int().optional(), tries: z.int().optional(),
});
export type JobCheck = z.infer<typeof JobCheck>;
export type CheckResult = JobCheck['result'];
/** profile.last_check_json */
export const LastCheck = z.object({ at: z.string(), checked: z.int(), closed: z.int(), failed: z.boolean(), restUntil: z.string().optional() });
export type LastCheck = z.infer<typeof LastCheck>;
export interface ClosedEntry { jobId: number; eventId: number; at: string; reason: ClosedReason; unseen: boolean }
export interface PostCheckData {
  last: LastCheck | null;
  running: { n: number; of: number; minutesLeft: number } | null;
  blocked: { site: string; n: number }[];
  eligible: number;
}

const closed = (code: 'not_accepting' | 'removed' | 'unavailable', said: string): PostVerdict => ({ result: 'closed', reason: { code, said } });

/** LinkedIn's sentence must be the whole line, one final dot allowed. */
const LINKEDIN_CLOSED = ['No longer accepting applications', 'Not currently accepting applications'];
const LINKEDIN_APPLY = ['apply', 'easy apply'];

/** The other sites with a rule. `said` starts the closed line. `titleMeansOpen`: the title on the page, with no closed line, says open. */
const HOSTS: { host: RegExp; closed?: { code: 'removed' | 'unavailable'; said: string }; titleMeansOpen: boolean }[] = [
  { host: /(^|\.)builtin\.com$/, closed: { code: 'removed', said: 'Sorry, this job was removed' }, titleMeansOpen: true },
  { host: /(^|\.)remoteok\.com$/, closed: { code: 'unavailable', said: 'Looks like this career opportunity is no longer available' }, titleMeansOpen: true },
  { host: /(^|\.)dice\.com$/, closed: { code: 'unavailable', said: 'Sorry this job is no longer available' }, titleMeansOpen: false },
  { host: /(^|\.)(ashbyhq\.com|lever\.co|greenhouse\.io)$/, titleMeansOpen: true },
];

/** Whether a text names the title as whole words: a letter or a digit on either side is part of another word ("IT" in "posting"). */
function titleTest(title: string): (text: string) => boolean {
  if (!title) return () => false;
  const whole = new RegExp(`(?<![\\p{L}\\p{N}])${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u');
  return (text) => whole.test(text);
}

/** LinkedIn's line under a post's title: "United States · 1 day ago · 77 people clicked apply", or "... · Over 100 applicants". */
const LINKEDIN_FACTS = /·.*(people clicked apply|applicants?)$/;

/** Where the post starts when no line holds the AI's title: the line right above the facts line, if the AI's title holds that whole line
 * ("Staff Software Engineer, Client Systems" for the page's "Staff Software Engineer"). -1 for none: the page may show another job. */
function shorterTitle(title: string, top: string[]): number {
  const at = top.map((l) => LINKEDIN_FACTS.test(l)).lastIndexOf(true) - 1;
  return at >= 0 && titleTest(top[at])(title) ? at : -1;
}

/** LinkedIn: everything is read between the line holding the title and "About the job", less the people block: it is other people's text. */
function classifyLinkedin(title: string, lines: string[]): PostVerdict {
  const norm = lines.map(normText);
  const about = norm.indexOf('about the job');
  const top = about >= 0 ? norm.slice(0, about) : norm;
  // The FIRST line holding the title: the people block, between the title and "About the job", can name it again, and starting there would
  // lose the closed line or "Apply" above it.
  const named = top.findIndex(titleTest(title));
  const start = named >= 0 ? named : shorterTitle(title, top);
  if (start < 0) return { result: 'unsure', why: 'no-title' };
  if (about < 0) return { result: 'unsure', why: 'no-about' };
  const head = top.slice(start + 1);
  const people = head.findIndex((l) => l.startsWith('people you can reach out to'));
  const between = people < 0 ? head : head.slice(0, people);
  const said = LINKEDIN_CLOSED.find((s) => between.some((l) => l.replace(/\.$/, '') === normText(s)));
  if (said) return closed('not_accepting', said);
  if (between.some((l) => LINKEDIN_APPLY.includes(l))) return { result: 'open' };
  return { result: 'unsure', why: 'no-apply' };
}

const hostname = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/** Only a positive closed sign says closed, and only the site's open sign says open: everything else is unsure. */
export function classifyPost(url: string, title: string | null, text: string): PostVerdict {
  const name = normText(title ?? '');
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (isLinkedinUrl(url)) return classifyLinkedin(name, lines);
  const host = hostname(url);
  const rule = HOSTS.find((h) => h.host.test(host));
  const sign = rule?.closed;
  if (sign && lines.some((l) => normText(l).startsWith(normText(sign.said)))) return closed(sign.code, sign.said);
  if (!rule?.titleMeansOpen) return { result: 'unsure', why: 'no-rule' };
  return titleTest(name)(normText(text)) ? { result: 'open' } : { result: 'unsure', why: 'no-title' };
}
