import { endedWord, plainWords, siteName, statusLabel, type JobPick, type JobPicks, type JobRef } from '@jh/shared';

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** Where a job stands, in the picker's words: "To decide", "Applied Dec 22", "Post closed Dec 30". */
export function standingWord(o: JobRef): string {
  const last = (kind: JobRef['history'][number]['kind']) => o.history.filter((i) => i.kind === kind).at(-1);
  const archived = last('archived'), done = last('done'), applied = last('applied');
  if (o.archived && archived) return `Archived ${day(archived.at)}`;
  if (o.status === 'done' && done) return `${done.closed ? 'Post closed' : endedWord(done.ended)} ${day(done.at)}`;
  if (o.status === 'applied' && applied) return `Applied ${day(applied.at)}`;
  return o.status === 'initialized' || o.status === 'ingested' ? 'To decide' : statusLabel(o.status);
}

/** What the user should know before they fill a form for it again; undefined for a job with nothing to say. */
export function beforeYouFill(o: JobRef): string | undefined {
  const applied = o.history.find((i) => i.kind === 'applied');
  if (applied) return `You applied to this job ${day(applied.at)}.`;
  const closed = o.status === 'done' ? o.history.filter((i) => i.kind === 'done').at(-1) : undefined;
  return closed?.closed ? `Its first post closed ${day(closed.at)}.` : undefined;
}

export const pickOf = (o: JobRef): JobPick => ({ id: o.id, title: o.title, company: o.company ?? 'Client not named', standing: standingWord(o), site: o.url ? siteName(o.url) : 'Added by hand' });

/** What the picker knows of the page or the job it is opened for. `title`: a page's whole title, or a job's own. `board`: the name in the posting's address. */
export type About = { title: string | null; board?: string | null; key?: string | null };

/** Words of a page title that are no part of the job's. */
const AROUND = new Set(['at', 'job', 'jobs', 'application', 'for', 'careers', 'career', 'apply', 'hiring', 'is', 'the', 'a', 'and', 'of', 'in']);
const squashed = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '');

/** Same company: its key, its name in the page's title, or the posting's board named as it ("harbor" for Harbor AI). */
function sameCompany(key: string | null, { title, board, key: mine }: About): boolean {
  if (!key) return false;
  if (mine !== undefined) return key === mine;
  const name = squashed(key), b = squashed((board ?? '').toLowerCase());
  if (b.length >= 3 && (name === b || (b.length >= 4 && name.startsWith(b)) || (name.length >= 4 && b.startsWith(name)))) return true;
  return name.length >= 3 && ` ${plainWords(title)} `.includes(` ${key} `);
}

/** How much two titles say the same, 0 to 1: shared words over all words, the company's and the page's own words aside. */
function closeness(job: string, about: string, company: string): number {
  const theirs = new Set(company.split(' '));
  const words = (s: string) => new Set(plainWords(s).split(' ').filter((w) => w && !AROUND.has(w) && !theirs.has(w)));
  const [a, b] = [words(job), words(about)];
  const shared = [...a].filter((w) => b.has(w)).length;
  return shared ? shared / (a.size + b.size - shared) : 0;
}

/** At or above this a title is the page's own. */
const CLOSE = 0.7;
/** The company a job site's page title names. */
const NAMED = [/ @ (.+)$/, /^Job Application for .+ at (.+)$/];

type Named = { ref: JobRef; key: string | null };
function nearOf(all: Named[], about: About): { ref: JobRef; close: number }[] {
  return all.filter((n) => sameCompany(n.key, about)).map(({ ref, key }) => ({ ref, close: closeness(ref.title, about.title ?? '', key!) }))
    .sort((a, b) => b.close - a.close); // stable: newest first among equals
}

/** `all`: newest first. */
export function picksOf(all: Named[], about: About): JobPicks {
  const near = nearOf(all, about).map((n) => n.ref);
  const ids = new Set(near.map((r) => r.id));
  const said = NAMED.map((re) => re.exec((about.title ?? '').trim())?.[1]).find(Boolean)?.slice(0, 80);
  return { company: near[0]?.company ?? said ?? null, near: near.map(pickOf), rest: all.filter((n) => !ids.has(n.ref.id)).map((n) => pickOf(n.ref)) };
}

/** The one job whose company and title are the page's; null with none, or several. */
export function likelyOf(all: Named[], about: About): JobRef | null {
  const close = nearOf(all, about).filter((n) => n.close >= CLOSE);
  return close.length === 1 ? close[0].ref : null;
}

