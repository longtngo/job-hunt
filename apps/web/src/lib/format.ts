import { copy, plural, type JobSummary } from '@jh/shared';

export { plural } from '@jh/shared';

/** A count with its thousands grouped: `41,938`. */
export const count = (n: number) => n.toLocaleString();

/** How long ago a time was: `just now`, `5 minutes ago`, `2 days ago`. `round` picks how a partial unit counts (floor: whole units only). */
export const ago = (ms: number, round: (n: number) => number = Math.floor) => {
  const m = Math.max(0, round((Date.now() - ms) / 60_000));
  const [n, unit] = m < 60 ? [m, 'minute'] : m < 1440 ? [round(m / 60), 'hour'] : [round(m / 1440), 'day'];
  return n === 0 ? 'just now' : `${plural(n, unit)} ago`;
};

/** A file count with its noun: `1 file`, `41,938 files`. */
export const fileCount = (n: number) => `${count(n)} ${n === 1 ? 'file' : 'files'}`;

/** A time of day from an ISO time: `3:05 PM`. */
export const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** Milliseconds as a countdown: `1:05`. */
export const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

export const dateTime = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** A job link as a name: host and path, no scheme, `www.`, query or trailing slash. An unparseable value is shown as typed. */
export function linkLabel(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return url;
  }
}

/** A job's company as the board, the inbox and Up next show it: a client not named adds "posted by" the posters the job came through
 * (with no client, "via" would imply one), and a company that is a poster reads "posted by" them, as the detail header does. */
export const companyLabel = (j: Pick<JobSummary, 'company' | 'companySource' | 'via' | 'url'>) => {
  if (j.companySource === 'poster' && j.via.length) return copy.postedBy(j.via);
  return j.companySource === 'notNamed' && j.via.length ? `${j.company} · ${copy.postedBy(j.via)}` : (j.company ?? linkLabel(j.url));
};

/** The job inside a sentence ("Moved … to Applied.", "Pass on …?"): a job with no client found is named by its post ("the Ladders → Dice
 * post"), since a label such as "posted by Ladders" or "Client not named · posted by Ladders" does not read as a noun. */
export const jobInSentence = (j: Pick<JobSummary, 'company' | 'companySource' | 'via' | 'url'>, start = false) =>
  (j.companySource === 'poster' || j.companySource === 'notNamed') && j.via.length ? `${start ? 'The' : 'the'} ${j.via.join(' → ')} post` : companyLabel(j);

/** A job and its title inside a sentence ("Archived …", "Follow-up for …"): two jobs at one company read apart. */
export const jobAndTitle = (j: Pick<JobSummary, 'company' | 'companySource' | 'via' | 'url' | 'title'>) => `${jobInSentence(j)}${j.title ? ` · ${j.title}` : ''}`;

/** When a chat message was sent: the time today, `yesterday at 4:12 PM`, else a short date and time (`11/30 4:12 PM`, with the year when it is not this one). */
export function formatMessageTime(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const today = new Date(now);
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000);
  if (days === 0) return time;
  if (days === 1) return `yesterday at ${time}`;
  const date = d.toLocaleDateString('en-US', d.getFullYear() === today.getFullYear() ? { month: 'numeric', day: 'numeric' } : { month: 'numeric', day: 'numeric', year: 'numeric' });
  return `${date} ${time}`;
}

const SITES: Record<string, string> = {
  'linkedin.com': 'LinkedIn', 'indeed.com': 'Indeed', 'glassdoor.com': 'Glassdoor', 'dice.com': 'Dice', 'wellfound.com': 'Wellfound',
  'ziprecruiter.com': 'ZipRecruiter', 'theladders.com': 'Ladders', 'greenhouse.io': 'Greenhouse', 'ashbyhq.com': 'Ashby', 'builtin.com': 'Built In',
};
/** The job site's name for the chain and the post comparison: a known site (its host or any subdomain) by brand, else the host without `www.`. */
export function siteName(url: string): string {
  let host: string;
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
  const known = Object.keys(SITES).find((k) => host === k || host.endsWith(`.${k}`));
  return known ? SITES[known] : host;
}
