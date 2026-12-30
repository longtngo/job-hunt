import { bareName, companyKey, rejectName, urlKey, type Client, type ParseOutput, type PostsCall } from '@jh/shared';
import { newestDone, sameBoardOtherPosting, sinceRead, type RunRow } from '../jobs/jobs.service';
import { readOutput, researchOutput } from '../learning/state';
import { privateUrls, type Lookup } from '../search/liveness';

/** A post is kept only when the copy judge says `same` at this confidence or more. */
export const POST_MIN = 70;
export const JUDGE_MS = 30_000;
export const MAX_CANDIDATES = 10;

type Found = PostsCall['posts'][number];

/** The company to search for: the research's client, else the post's own company unless it is a poster or a placeholder. */
export function postsCompany(client: Client | null | undefined, post: ParseOutput): string | null {
  return client?.name ?? (rejectName(bareName(post.companyName), (post.postedBy ?? []).map((p) => p.name), false) ? null : post.companyName);
}

/** A copy carried on after a stop is owed the posts run its research did not queue: a research is done since the newest read, no posts
 * run has been since it (a superseded one aside) and there is a company to search for. `rs`: all the job's runs, oldest first. */
export function postsOwed(rs: RunRow[]): boolean {
  const research = sinceRead(rs, 'research');
  const post = readOutput(newestDone(rs, 'read'));
  return !!post && !!research && !rs.some((r) => r.kind === 'posts' && r.id > research.id && r.state !== 'superseded')
    && postsCompany(researchOutput(research)?.client, post) !== null;
}

// ponytail: no public suffix list in the repo, so a shared host under another second level (x.github.io) reads as github.io.
// Upgrade path: the `tldts` package.
export function registrableDomain(host: string): string {
  const l = host.split('.');
  const n = l.at(-1)!.length === 2 && ['co', 'com', 'org', 'net', 'ac', 'gov', 'edu'].includes(l.at(-2) ?? '') ? 3 : 2;
  return l.slice(-n).join('.');
}

const ATS_HOSTS = ['jobs.ashbyhq.com', 'boards.greenhouse.io', 'job-boards.greenhouse.io', 'jobs.lever.co', 'jobs.smartrecruiters.com', 'apply.workable.com'];

const boardHost = (h: string) => ATS_HOSTS.includes(h) || h.endsWith('.myworkdayjobs.com');

/** The board's name folded to compare: decoded (a broken escape is no board, never a throw), lower case, NFKD, only a-z and 0-9. */
const foldBoard = (s: string): string | null => {
  try { return decodeURIComponent(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/gu, ''); } catch { return null; }
};

/** The company's name in a job board link, folded: the first part of the path (a Greenhouse embed carries it in `for`, a Workable
 * /j/<id> names no board), the first host label on Workday. Null when the link names no board. */
function boardName(u: URL, h: string): string | null {
  if (!boardHost(h)) return null;
  const seg = u.pathname.split('/')[1] ?? '';
  if (h === 'apply.workable.com' && seg === 'j') return null; // a job link, not a board
  if (h === 'boards.greenhouse.io' && seg === 'embed') {
    const f = u.searchParams.get('for');
    return f === null ? null : foldBoard(f);
  }
  return foldBoard(h.endsWith('.myworkdayjobs.com') ? h.split('.')[0] : seg);
}

/** The employer's own post: a job board whose name is the company's, or a domain named after the company. Decided here, never by the model. */
export function isEmployerUrl(url: string, company: string): boolean {
  const u = new URL(url);
  const h = u.hostname.replace(/\.$/, '');
  // Accents fold away; a name holding any other letter never matches a board's a-z name, and is no domain's either.
  const name = companyKey(company).normalize('NFKD').replace(/[\p{M} ]/gu, '');
  if (!/^[a-z0-9]+$/.test(name)) return false;
  if (boardHost(h)) {
    // Equal, or one holds the other with at least three characters on the shorter side ("acmecareers" for Acme).
    const board = boardName(u, h);
    return board !== null && (board === name || (board.includes(name) && name.length >= 3) || (name.includes(board) && board.length >= 3));
  }
  return registrableDomain(h).split('.')[0] === name;
}

/** The search's links worth judging, in its order: http(s), no credentials, a valid key, a public host, one per key, not the job's own link or
 * another posting on its board; of those only the first MAX_CANDIDATES are host-checked. Every other one is in `dropped` with why. Removed and dismissed keys are the store's to skip. */
export async function keepCandidates(
  me: { url: string; urlKey: string },
  cands: Found[],
  lookup?: Lookup,
  signal?: AbortSignal,
): Promise<{ kept: (Found & { urlKey: string })[]; dropped: { url: string; why: string }[] }> {
  const dropped: { url: string; why: string }[] = [];
  const parsed: (Found & { urlKey: string })[] = [];
  for (const c of cands) {
    const k = urlKey(c.url); // invalid covers junk and every scheme but http(s)
    const u = URL.canParse(c.url) ? new URL(c.url) : null;
    if (u && (u.username || u.password)) {
      u.username = u.password = ''; // the output is stored: no credential goes into it
      dropped.push({ url: u.href, why: 'credentials' });
    } else if ('invalid' in k) dropped.push({ url: c.url, why: 'invalid' });
    else parsed.push({ ...c, url: k.canonicalUrl, urlKey: k.key });
  }
  // The cap comes before the host checks, so no DNS budget goes on a link that would be dropped over it.
  const seen = new Set<string>();
  const send: string[] = [];
  const screened = parsed.map((c) => {
    const why = seen.has(c.urlKey) ? 'repeat' : c.urlKey === me.urlKey ? 'own' : sameBoardOtherPosting(me.url, c.url) ? 'same-board'
      : send.length >= MAX_CANDIDATES ? 'over-cap' : null;
    seen.add(c.urlKey);
    if (!why) send.push(c.url);
    return { c, why };
  });
  const { priv, unchecked } = await privateUrls(send, { lookup, signal });
  const kept: (Found & { urlKey: string })[] = [];
  for (const { c, why: screen } of screened) {
    const why = screen ?? (priv.has(c.url) ? 'private' : unchecked.has(c.url) ? 'unchecked' : null);
    if (why) dropped.push({ url: c.url, why });
    else kept.push(c);
  }
  return { kept, dropped };
}

/** A search answer as the judge reads a post. */
export const asParse = (c: Found, company: string): ParseOutput => ({
  companyName: company,
  positionTitle: c.title ?? '',
  location: c.location,
  workMode: (['Remote', 'Hybrid', 'Onsite'] as const).find((m) => m.toLowerCase() === c.workMode?.toLowerCase()) ?? null,
  salary: c.salary,
  technologies: c.technologies ?? [],
  description: c.description ?? '',
  benefits: [],
  companyClaims: [],
});
