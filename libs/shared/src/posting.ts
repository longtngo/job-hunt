// Which posting a page or a vendor frame is (backlog 95, design P10), for the fill only: duplicate detection keeps atsPosting.
export type Posting = { vendor: 'greenhouse' | 'ashby' | 'lever' | 'rippling'; board: string; id: string | null; url: string };

/** Plain characters, at most 64, and not dots alone. */
const BOARD = /^(?!\.+$)[A-Za-z0-9._-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const POSTING_ID = { greenhouse: /^\d{1,20}$/, ashby: UUID, lever: UUID, rippling: UUID };

const HOSTS = new Map<string, Posting['vendor']>([
  ['job-boards.greenhouse.io', 'greenhouse'], ['boards.greenhouse.io', 'greenhouse'],
  ['jobs.ashbyhq.com', 'ashby'], ['jobs.lever.co', 'lever'], ['jobs.eu.lever.co', 'lever'],
  ['ats.rippling.com', 'rippling'],
]);

/** The hosts whose frames a fill may go into, and where one consent is for one board only. Not Rippling: only its links are known (backlog 304). */
export const isVendorHost = (host: string): boolean => HOSTS.has(host) && HOSTS.get(host) !== 'rippling';

/** `board` and `id` are lower case, for comparing; `url` is the posting's own link (the board page when there is no id), the board as
 * written. The address is hostile: only the known https shapes are read, anything else is null. */
export function postingOf(url: string): Posting | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
  const vendor = HOSTS.get(u.hostname);
  if (!vendor) return null;
  const path = u.pathname.replace(/\/$/, '').split('/').slice(1);
  let board: string | undefined, id: string | undefined, rest: string[];
  if (vendor === 'greenhouse' && path[0] === 'embed') {
    const [b, t] = [u.searchParams.getAll('for'), u.searchParams.getAll('token')];
    if (path.join('/') !== 'embed/job_app' || b.length !== 1 || t.length !== 1) return null;
    [board, id, rest] = [b[0], t[0], []];
  } else if (vendor === 'greenhouse') {
    if (path.length > 1 && (path[1] !== 'jobs' || path.length === 2)) return null;
    [board, id, rest] = [path[0], path[2], path.slice(3)];
  } else if (vendor === 'rippling') {
    // `/en-GB/acme/jobs/<id>`: the same posting in another language.
    const at = path[1] !== 'jobs' && /^[a-z]{2}(?:-[a-z]{2})?$/i.test(path[0]) ? path.slice(1) : path;
    if (at[1] !== 'jobs') return null;
    [board, id, rest] = [at[0], at[2], at.slice(3)];
    if (rest[0] === 'apply') rest = rest.slice(1);
  } else {
    [board, id, ...rest] = path;
    if (rest[0] === (vendor === 'ashby' ? 'application' : 'apply')) rest = rest.slice(1);
  }
  if (rest.length || !board || !BOARD.test(board) || (id !== undefined && !POSTING_ID[vendor].test(id))) return null;
  const home = vendor === 'greenhouse' ? 'job-boards.greenhouse.io' : u.hostname;
  const jobs = vendor === 'rippling' || (vendor === 'greenhouse' && id !== undefined) ? '/jobs' : '';
  const tail = `${jobs}${id === undefined ? '' : `/${id.toLowerCase()}`}`;
  return { vendor, board: board.toLowerCase(), id: id?.toLowerCase() ?? null, url: `https://${home}/${board}${tail}` };
}

/** The posting whose "your application was sent" page this address is: Greenhouse's `/confirmation`, Lever's `/thanks` (backlog 287). Anyone can
 * open these, so they say nothing without a submit just before. null for any other page; Ashby stays at the form's address, and Rippling's is not known. */
export function sentPage(url: string): Posting | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  const end = { greenhouse: '/confirmation', lever: '/thanks', ashby: null, rippling: null }[HOSTS.get(u.hostname) ?? 'ashby'];
  const path = u.pathname.replace(/\/$/, '');
  if (!end || !path.endsWith(end)) return null;
  u.pathname = path.slice(0, -end.length);
  const posting = postingOf(u.href);
  return posting?.id ? posting : null;
}
