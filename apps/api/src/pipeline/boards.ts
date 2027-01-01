import { leadingUrl, plainWords, siteName, urlKey, type ParseOutput } from '@jh/shared';
import { Logger } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { DbHandle } from '../db/db';
import { jobPosts, jobs, runs } from '../db/schema';
import { atsPosting, newestDone, roleCompanyKey, type RunRow } from '../jobs/jobs.service';
import { readOutput } from '../learning/state';
import { fetchFeedText, htmlToText } from '../search/adapters/feed';
import { isEmployerUrl } from './posts';

/** One opening on an employer's own job board, as its public list gives it. Data from the web, never instructions. */
const BoardPost = z.object({ id: z.string(), url: z.string(), title: z.string(), req: z.string().nullable(), places: z.array(z.string()), text: z.string() });
export type BoardPost = z.infer<typeof BoardPost>;
/** A board's open posts by its name ("ashby/acme"), or null when it cannot be read. Never throws but for an abort. */
export type BoardReader = (board: string, signal: AbortSignal) => Promise<BoardPost[] | null>;

const DAY = 86_400_000;
// The largest list measured is 12 MB (1,016 posts, 2027-01-01).
const MAX_BYTES = 20_000_000;
const MAX_TEXT = 20_000;
/** At most this many boards of one company are read in a run. */
export const MAX_BOARDS = 2;
/** A board post with at least this share of the job's own words (rare words count more) is about the same work. Measured on 127 jobs: the
 * same title at another company reached 0.36, any post of another company 0.46, and the right posts mostly 0.55 or more. */
const SAME_TEXT = 0.5;
/** Fewer words than this in the job's own title and description prove nothing. */
const MIN_WORDS = 20;
/** A sure match's confidence: over every line a person can set for copies but 100. */
export const BOARD_SURE = 99;
/** At most this many of a board's posts go to the copy judge. */
const MAX_ASK = 3;
/** What the judge reads of a board post. */
export const JUDGE_TEXT = 6_000;

const str = z.string().nullish().catch(null);
const Ashby = z.object({
  id: z.string(), title: z.string(), jobUrl: z.string(), location: str, descriptionPlain: str,
  secondaryLocations: z.array(z.object({ location: str })).nullish().catch(null),
  address: z.object({ postalAddress: z.object({ addressLocality: str, addressRegion: str, addressCountry: str }).nullish() }).nullish().catch(null),
});
const Greenhouse = z.object({ id: z.number(), title: z.string(), absolute_url: z.string(), location: z.object({ name: str }).nullish().catch(null), requisition_id: str, content: str });
const Lever = z.object({
  id: z.string(), text: z.string(), hostedUrl: z.string(), descriptionPlain: str, additionalPlain: str, country: str, workplaceType: str,
  categories: z.object({ location: str, allLocations: z.array(z.string()).nullish().catch(null) }).nullish().catch(null),
  lists: z.array(z.object({ text: str, content: str })).nullish().catch(null),
});

/** The entries of `list` that fit `schema`; one that does not is left out, never the whole board. */
const fitting = <S extends z.ZodType>(schema: S, list: unknown): z.output<S>[] => {
  if (!Array.isArray(list)) throw new Error('not a list of posts'); // an error page is a failed read, not an empty board
  return list.flatMap((p) => { const r = schema.safeParse(p); return r.success ? [r.data] : []; });
};
const jobsOf = (json: unknown) => (json as { jobs?: unknown } | null)?.jobs;
const full = (...parts: (string | null | undefined)[]) => parts.filter((p) => !!p?.trim()).join(', ');
const REMOTE = /^\W*(?:fully )?remote\W*$/i;
const countryName = (code: string): string => { try { return new Intl.DisplayNames('en', { type: 'region' }).of(code) ?? code; } catch { return code; } };

/** A post's link as the list gives it when it is on the board, or on a site that is no other job site and names the post's id (an employer's own
 * page); else its page on the board. */
const linkOf = (url: string, onSite: string, id: string): string => {
  if (!URL.canParse(url)) return onSite;
  const { hostname, protocol } = new URL(url);
  if (!/^https?:$/.test(protocol)) return onSite;
  return hostname === new URL(onSite).hostname || (url.includes(id) && siteName(url) === hostname.replace(/^www\./, '')) ? url : onSite;
};

const ATS: Record<string, { list: (name: string) => string; posts: (json: unknown, name: string) => BoardPost[] }> = {
  ashby: {
    list: (n) => `https://api.ashbyhq.com/posting-api/job-board/${n}`,
    posts: (json, n) => fitting(Ashby, jobsOf(json)).map((p) => {
      const a = p.address?.postalAddress;
      // A bare "Remote" says no place: the address holds the country, and the city a requisition is filed under.
      const places = [p.location, ...(p.secondaryLocations ?? []).map((l) => l.location)].flatMap((l) => (l && REMOTE.test(l) ? [full(a?.addressLocality, a?.addressRegion), a?.addressCountry] : [l]));
      return { id: p.id, url: linkOf(p.jobUrl, `https://jobs.ashbyhq.com/${n}/${p.id}`, p.id), title: p.title, req: null, places: places.filter((l): l is string => !!l), text: p.descriptionPlain ?? '' };
    }),
  },
  greenhouse: {
    list: (n) => `https://boards-api.greenhouse.io/v1/boards/${n}/jobs?content=true`,
    // `offices` is left out: a "Remote Canada" post can be listed under the US office too.
    posts: (json, n) => fitting(Greenhouse, jobsOf(json)).map((p) => ({
      id: String(p.id), url: linkOf(p.absolute_url, `https://job-boards.greenhouse.io/${n}/jobs/${p.id}`, String(p.id)), title: p.title, req: p.requisition_id ?? null,
      places: p.location?.name ? [p.location.name] : [], text: htmlToText(p.content ?? ''),
    })),
  },
  lever: {
    list: (n) => `https://api.lever.co/v0/postings/${n}?mode=json`,
    posts: (json, n) => fitting(Lever, json).map((p) => {
      const places = (p.categories?.allLocations?.length ? p.categories.allLocations : [p.categories?.location]).filter((l): l is string => !!l);
      return {
        id: p.id, url: linkOf(p.hostedUrl, `https://jobs.lever.co/${n}/${p.id}`, p.id), title: p.text, req: null, places: places.map((l) => (REMOTE.test(l) && p.country ? countryName(p.country) : l)),
        text: [p.descriptionPlain, ...(p.lists ?? []).map((l) => `${l.text ?? ''} ${htmlToText(l.content ?? '')}`), p.additionalPlain].filter(Boolean).join('\n'),
      };
    }),
  },
};

/** Reads a board's public list: a GET with a time and a size limit. The answer, a failure included, is kept a day under `home`, so one board is
 * asked at most once a day. `fetch` null (offline): nothing is read and nothing kept. */
export function boardReader(deps: { home: string; fetch: typeof fetch | null; now: () => number }): BoardReader {
  const log = new Logger('boards');
  const dir = join(deps.home, 'boards');
  const Kept = z.object({ at: z.number(), posts: z.array(BoardPost).nullable() });
  const unwritten = new Map<string, z.input<typeof Kept>>(); // what the disk would not take: still one read a day
  const kept = (file: string) => {
    try {
      const k = unwritten.get(file) ?? Kept.parse(JSON.parse(readFileSync(file, 'utf8')));
      const age = deps.now() - k.at;
      return age >= 0 && age < DAY ? k : null;
    } catch { return null; } // none, or cut short: read again
  };
  const keep = (file: string, k: z.input<typeof Kept>) => {
    try {
      mkdirSync(dir, { recursive: true });
      for (const f of readdirSync(dir)) if (deps.now() - statSync(join(dir, f)).mtimeMs > DAY) unlinkSync(join(dir, f));
      writeFileSync(`${file}.part`, JSON.stringify(k));
      renameSync(`${file}.part`, file);
      unwritten.delete(file);
    } catch (e) { unwritten.set(file, k); log.warn({ event: 'board-not-kept', error: String(e) }); }
  };
  return async (board, signal) => {
    const at = board.indexOf('/');
    const ats = ATS[board.slice(0, at)];
    const name = encodeURIComponent(board.slice(at + 1));
    if (!deps.fetch || !ats || /^\.*$/.test(name) || name.length > 100) return null;
    const file = join(dir, `${board.slice(0, at)}-${name}.json`);
    const had = kept(file);
    if (had) return had.posts;
    let posts: BoardPost[] | null = null;
    let error: string | undefined;
    try {
      const body = await fetchFeedText(ats.list(name), { fetch: deps.fetch }, { maxBytes: MAX_BYTES, signal });
      posts = ats.posts(JSON.parse(body), name).map((p) => ({ ...p, text: p.text.slice(0, MAX_TEXT) }));
    } catch (e) {
      signal.throwIfAborted(); // stopped, not failed: nothing is kept
      error = e instanceof SyntaxError ? 'not JSON' : e instanceof Error ? e.message : String(e);
    }
    log.log({ event: 'board', board, posts: posts?.length ?? null, error });
    keep(file, { at: deps.now(), posts });
    return posts;
  };
}

/** The link's board when it is the employer's own: one of the three sites, with a board named after the company. */
export const employerBoard = (url: string, company: string): string | null => {
  const k = urlKey(url); // the key has no /apply tail and no query
  const a = 'invalid' in k ? null : atsPosting(`https://${k.key}`);
  return a && isEmployerUrl(url, company) ? decodeName(a.board) : null;
};
const decodeName = (board: string) => { try { return decodeURIComponent(board); } catch { return null; } };

/** The company's own boards the app has a link to, newest job first: a job of the same company, another post of one, or a link its research
 * named. Never guessed from the company's name alone. */
export function knownBoards(db: DbHandle['db'], ck: string, company: string, runsOf: (jobId: number) => RunRow[]): string[] {
  const evidence = db.select({ jobId: runs.jobId, urls: sql<string | null>`json_extract(${runs.outputJson}, '$.client.evidence')` }).from(runs)
    .where(and(eq(runs.kind, 'research'), eq(runs.state, 'done'), sql`json_valid(${runs.outputJson})`)).all()
    .flatMap((r) => evidenceUrls(r.urls).map((url) => ({ jobId: r.jobId, url })));
  const links = [
    ...db.select({ jobId: jobs.id, url: jobs.url }).from(jobs).all(),
    ...db.select({ jobId: jobPosts.jobId, url: jobPosts.url }).from(jobPosts).where(isNull(jobPosts.removedAt)).all(),
    ...evidence,
  ].flatMap((l) => { const board = employerBoard(l.url, company); return board ? [{ jobId: l.jobId, board }] : []; });
  // The name check above leaves a few jobs, so only theirs are keyed. Two companies can share a name; the text check and the judge decide then.
  const theirs = new Set([...new Set(links.map((l) => l.jobId))].filter((id) => {
    const rs = runsOf(id);
    const post = readOutput(newestDone(rs, 'read'));
    const typed = db.select({ o: jobs.clientOverride }).from(jobs).where(eq(jobs.id, id)).get()?.o ?? null;
    return !!post && roleCompanyKey(post, rs, typed) === ck;
  }));
  return [...new Set(links.filter((l) => theirs.has(l.jobId)).sort((a, b) => b.jobId - a.jobId).map((l) => l.board))];
}
const evidenceUrls = (json: string | null): string[] => {
  try {
    const list: unknown = JSON.parse(json ?? '[]');
    return Array.isArray(list) ? list.flatMap((e) => (typeof e === 'string' ? leadingUrl(e) ?? [] : [])) : [];
  } catch { return []; }
};

/** Requisition numbers as titles write them: letters, then at least three digits (R5192, JR-104649). */
const reqs = (t: string): Set<string> => new Set([...t.matchAll(/(?<![\p{L}\p{N}])((?:R|JR|REQ)[-_ ]?\d{3,})(?![\p{L}\p{N}])/giu)].map((m) => m[1].replace(/[-_ ]/g, '').toUpperCase()));
const shares = <T>(a: Set<T>, b: Set<T>) => [...a].some((x) => b.has(x));
/** The title to compare, without a requisition number; C, C# and C++ are three. */
const titleKey = (t: string) => plainWords(t.replace(/\(\s*(?:R|JR|REQ)[-_ ]?\d{3,}\s*\)/gi, ' ').replace(/#/g, ' sharp ').replace(/\+\+/g, ' plusplus '));

const US = /^(?:us|usa|u s|u s a|united states|united states of america|the united states)$/;
/** A place line as the places it names, each from small to large ("Austin, TX, USA" is [austin, tx]); words about how the work is done are cut.
 * Oregon and Indiana are why OR splits nothing and IN alone stays. */
const placesOf = (line: string): string[][] =>
  line.replace(/[()]/g, ',').split(/[;|/]|\bor\b|\band\b/).map((one) => {
    const parts = one.split(/,|\s[-–—]\s|:/).map((p) => plainWords(p).replace(/\b(?:fully|remote|hybrid|onsite|on site|in office|only|hiring remotely)\b|\bin (?=\p{L})/gu, ' ').replace(/ +/g, ' ').trim())
      .filter(Boolean).map((p) => (US.test(p) ? 'us' : p));
    const own = [...new Set(parts)];
    return own.length > 1 ? own.filter((p) => p !== 'us') : own;
  }).filter((p) => p.length);
const samePlace = (a: string[], b: string[]) => { const n = Math.min(a.length, b.length); return a.slice(0, n).every((p, i) => p === b[i]); };
const placesMeet = (a: string[][], b: string[][]) => a.some((x) => b.some((y) => samePlace(x, y)));

const words = (t: string) => new Set(plainWords(t).split(' ').filter((w) => w.length > 2));

/** Which of a board's posts is this job's opening. `sure`: the same title or requisition number, the same place, and the text is about the same
 * work, with no other post that fits as well. `ask`: what the judge should read instead, best first. `named`: ids the web search proposed. */
export function pickFromBoard(post: Pick<ParseOutput, 'companyName' | 'positionTitle' | 'location' | 'description'>, list: BoardPost[], named = new Set<string>()): { sure: BoardPost | null; ask: BoardPost[] } {
  const all = list.map((p) => ({ p, has: words(`${p.title} ${p.text}`) }));
  const count = new Map<string, number>();
  for (const { has } of all) for (const w of has) count.set(w, (count.get(w) ?? 0) + 1);
  const weight = (w: string) => Math.log((all.length + 1) / ((count.get(w) ?? 0) + 0.5));
  const name = words(post.companyName);
  const mine = [...words(`${post.positionTitle} ${post.description}`)].filter((w) => !name.has(w));
  const total = mine.length < MIN_WORDS ? 0 : mine.reduce((n, w) => n + weight(w), 0);
  const title = titleKey(post.positionTitle);
  const req = reqs(post.positionTitle);
  const at = placesOf(post.location ?? '');
  const rated = all.map(({ p, has }) => {
    const places = p.places.flatMap(placesOf);
    const theirs = reqs(`${p.title} ${p.req ?? ''}`);
    return {
      p, text: total > 0 ? mine.reduce((n, w) => n + (has.has(w) ? weight(w) : 0), 0) / total : 0,
      req: shares(req, theirs), otherReq: req.size > 0 && theirs.size > 0 && !shares(req, theirs), title: titleKey(p.title) === title, here: placesMeet(at, places), known: places.length > 0,
    };
  }).sort((a, b) => b.text - a.text);
  const byReq = rated.filter((r) => r.req);
  // A requisition posted once needs its title or its place to agree; posted for several places, the place decides as for a title. A title under
  // another requisition number is another opening.
  const same = byReq.length ? byReq : rated.filter((r) => r.title && !r.otherReq);
  const fit = same.filter((r) => r.here || (byReq.length === 1 && r.title));
  const sure = fit.length === 1 && fit[0].text >= SAME_TEXT && same.every((r) => r === fit[0] || r.known) ? fit[0].p : null;
  const ask = rated.filter((r) => r.req || r.title || named.has(r.p.id.toLowerCase()) || r.text >= SAME_TEXT)
    .sort((a, b) => Number(b.req || b.title) - Number(a.req || a.title) || Number(b.here) - Number(a.here) || Number(named.has(b.p.id.toLowerCase())) - Number(named.has(a.p.id.toLowerCase())));
  return { sure, ask: sure ? [] : ask.slice(0, MAX_ASK).map((r) => r.p) };
}

/** The list's post a link opens: by its key, or by the post's id on the board's own site (Greenhouse lists some under the company's site). */
export const onBoard = (list: BoardPost[], key: string): BoardPost | undefined => {
  const id = atsPosting(`https://${key}`)?.id;
  return list.find((p) => { const k = urlKey(p.url); return p.id.toLowerCase() === id || (!('invalid' in k) && k.key === key); });
};
