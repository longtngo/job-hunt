// Scheduled web search: the shapes, and the pure filter rules (design I5, I10, I12). No I/O here.
import { z } from 'zod';
import type { ErrorKind, Preferences } from './schemas';
import { bareName, companyKey, rejectName, roleKey } from './role-key';
import { postedTops } from './salary';
import { urlKey } from './url-key';

export const SEARCH_EVERY = [12, 24, 72, 168] as const;
export const SearchInput = z.strictObject({
  name: z.string().trim().min(1).max(80),
  queries: z.string().max(2000),
  sites: z.string().max(1000),
  everyHours: z.union([z.null(), z.literal(12), z.literal(24), z.literal(72), z.literal(168)]),
  cap: z.int().min(1).max(25),
});
export type SearchInput = z.infer<typeof SearchInput>;
export const SearchHit = z.object({
  url: z.string(),
  title: z.string(),
  company: z.string().nullable(),
  location: z.string().nullable(),
  workMode: z.string().nullable(),
  salary: z.string().nullable(),
  snippet: z.string(),
  postedAt: z.string().nullable(),
});
export type SearchHit = z.infer<typeof SearchHit>;
export const SearchCall = z.object({ hits: z.array(SearchHit) });

export type SearchReason = 'not_a_post' | 'repeated' | 'in_app' | 'seen' | 'not_remote' | 'pay' | 'gone' | 'same_role' | 'known_post' | 'passed';
/** Reasons a later search never retries: `passed` is the person's own "I do not want this one" (backlog 86), so no search brings it back. */
export const STICKY: SearchReason[] = ['gone', 'pay', 'not_remote', 'passed'];
export type Drop = { reason: SearchReason; detail: string | null };

/** The queries a search runs (idea 15): the user's own, trimmed and non-empty, when any survive; else the profile's titles, work mode and locations, trimmed and non-empty. The board adapters always run against this output; the AI prompt goes through it only in its profile-fallback branch - with the user's own queries, prompts.search renders the caller's lines()-trimmed list directly (same per-line trim convention, so the two agree there too). */
export function effectiveQueries(queries: string[], titles: string, workMode: string | undefined, locations: string[]): string[] {
  const own = queries.map((q) => q.trim()).filter(Boolean);
  return own.length ? own : [titles, workMode, ...locations].map((s) => s?.trim() ?? '').filter(Boolean);
}

/** `hostname` as `new URL()` gives it: a name that cannot be a public site: localhost, a bare name (a bracketed IPv6 literal has no dot, so it is one), a dotted IPv4. */
export function unsafeHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost') || !h.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(h);
}

/** Digit groups written apart ("230 000", "230.000", "120'000"); lakh commas and a decimal tail are not this. */
const APART = /(?<![\d.,])\d{1,3}([ \u00a0\u202f.'’])\d{3}(?:\1\d{3})*(?![\d.,'’])/g;
/** The groups as one number while that is a pay (at most 7 digits). A longer run of an even number of groups is two-group amounts side
 * by side ("180 000 220 000"). Before a "k" nothing is joined: "180.500k" is 180,500. */
const ungroup = (text: string) => text.replace(APART, (run: string, sep: string, at: number) => {
  const g = run.split(sep);
  if (/^\s?k/i.test(text.slice(at + run.length))) return run;
  if (g.join('').length <= 7) return g.join('');
  return g.length % 2 === 0 && g.every((x, i) => i % 2 === 1 || x[0] !== '0') ? g.map((x, i) => (i % 2 ? `${x} ` : x)).join('').trimEnd() : run;
});
/** A minus right before the amount the text starts with. */
const MINUS = /^\s*(?:(?:US)?\$|USD|\p{Sc})?\s*[-−]\s*(?:(?:US)?\$|USD|\p{Sc})?\s*\d/iu;
/** What follows the first amount (or its range) when it is not pay by the year. */
const SHORTER = /^(?:\s*(?:-|–|—|to)\s*(?:\p{Sc}\s*)?[\d,.]+\s*k?)?(?:\s*(?:USD|\p{Sc}))?\s*(?:(?:\/|per\b|an?\b)\s*(?:month|mo|hour|hr|week|wk|day)\b|(?:monthly|hourly|weekly|daily)\b)/iu;
const DOLLARS = /\bUSD\s*\$?|\bUS\$|(?<![A-Za-z])\$/g;
const OTHER_CURRENCY = /\p{Sc}|\b[A-Z]{3}\b/gu;

/** The first dollar amount in a pay text, or null when it names another currency, is not yearly or reads below 10000. Dollars are read
 * positively: once a bare `$`, `US$` and `USD` (or `USD$`) are taken out, any currency sign left (A$, ₹) or any three-letter code is
 * another currency. */
export function minSalaryOf(text: string | undefined): number | null {
  if (!text || MINUS.test(text) || text.replace(DOLLARS, '').match(OTHER_CURRENCY)) return null;
  const joined = ungroup(text);
  const m = /(?:\$|USD\s*)?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*([kK])?/.exec(joined);
  if (!m || SHORTER.test(joined.slice(m.index + m[0].length))) return null;
  const v = Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1);
  return v >= 10000 ? v : null;
}

/** A "lowest base salary" the app takes: blank, or a yearly amount in any currency. The score prompt reads the text itself; only the
 * search's pay filter needs dollars (`minSalaryOf`), and says so on its run when it could not. */
export const isPayText = (text: string): boolean => !text.trim() || minSalaryOf(text.replace(OTHER_CURRENCY, '')) !== null;
export const PAY_TEXT_HELP = 'Enter a yearly amount, like 230,000 or $230k, or leave it empty.';

/** A dollar mark right before an amount, which says nothing a bare amount does not. "A$" and "CA$" are not it. */
const DOLLAR_MARK = /(?<![a-z])(?:usd\s*\$?|us\$|\$)\s*(?=\d)/g;
/** A number standing whole: not part of lakh commas or of a longer run of digits. */
const AMOUNT = /(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(\s?k(?![a-z]))?(?![.,]?\d)/g;

/** What a lowest salary says, to tell a change from the same thing written otherwise: the whole text in lower case with spaces collapsed
 * and each amount as its plain number. Everything else is kept, so when in doubt two texts differ. */
export const salaryKey = (text: string): string => ungroup(text.trim().toLowerCase()).replace(/\s+/g, ' ').replace(DOLLAR_MARK, '')
  .replace(AMOUNT, (_, n: string, k?: string) => String(Number(n.replace(/,/g, '')) * (k ? 1000 : 1)));

const ONSITE = /on-?site|hybrid|in[- ]office/i;
const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** Per hit, the reason it is dropped before liveness, or null. `ctx.inApp` maps url key to the job's label; `ctx.known` maps another post's url key to its owner's label; `ctx.sticky` maps it to the earlier drop's text. */
export function pass1(hits: SearchHit[], ctx: { inApp: Map<string, string>; known?: Map<string, string>; sticky: Map<string, string>; workMode?: Preferences['workMode']; min: number | null }): (Drop | null)[] {
  const seen = new Set<string>();
  return hits.map((h): Drop | null => {
    const k = urlKey(h.url);
    if ('invalid' in k || unsafeHost(new URL(h.url.trim()).hostname)) return { reason: 'not_a_post', detail: null };
    if (seen.has(k.key)) return { reason: 'repeated', detail: null };
    seen.add(k.key);
    const label = ctx.inApp.get(k.key);
    if (label !== undefined) return { reason: 'in_app', detail: label };
    const owner = ctx.known?.get(k.key);
    if (owner !== undefined) return { reason: 'known_post', detail: owner };
    const earlier = ctx.sticky.get(k.key);
    if (earlier !== undefined) return { reason: 'seen', detail: earlier };
    if (ctx.workMode === 'remote-only' && h.workMode && ONSITE.test(h.workMode) && !/remote/i.test(h.workMode)) return { reason: 'not_remote', detail: h.workMode };
    const p = ctx.min !== null && h.salary ? postedTops(h.salary) : null;
    if (ctx.min !== null && p && !p.hourly && p.cur === '$' && p.tops.every((t) => t < (ctx.min as number))) return { reason: 'pay', detail: `Top ${usd(Math.max(...p.tops))}, you want ${usd(ctx.min)}` };
    return null;
  });
}

/** One role key per hit, or null when the company is blank or cannot be the employer. */
export function hitRoleKey(h: Pick<SearchHit, 'company' | 'title'>): string | null {
  const name = h.company ? bareName(h.company) : '';
  return !name.trim() || rejectName(name, [], true) ? null : roleKey(companyKey(name), h.title);
}

/** Same-role drops, in order. `counts[i]`: hit i survived liveness or is in the app; `candidates[i]`: it survived liveness (only these can be dropped);
 * `existing`: role key -> label of a job already in the app. A hit that pass 2 drops does not hold its role. */
export function pass2(hits: SearchHit[], counts: boolean[], candidates: boolean[], existing: Map<string, string>): (Drop | null)[] {
  const held = new Map<string, number>();
  return hits.map((h, i): Drop | null => {
    const key = hitRoleKey(h);
    let drop: Drop | null = null;
    if (candidates[i] && key !== null) {
      const ex = existing.get(key);
      const j = held.get(key);
      if (ex !== undefined) drop = { reason: 'same_role', detail: ex };
      else if (j !== undefined) drop = { reason: 'same_role', detail: `${hits[j].company} - ${hits[j].title}` };
    }
    if (counts[i] && key !== null && !held.has(key)) held.set(key, i);
    return drop;
  });
}

export interface SearchView { id: number; name: string; queries: string; sites: string; everyHours: number | null; cap: number; nextRunAt: string | null; running: boolean; last: { at: string; state: 'running' | 'done' | 'failed'; added: number } | null; /** The search's adapter state rows for the row chip: `warning` = 3+ consecutive failures (that board falls back to AI search). Only rows for sites the search currently lists: a removed board never shows a stale chip. Ordered by ADAPTER_ORDER. */ adapters: { domain: string; warning: boolean }[] }
export interface SearchHitView { id: number; url: string; title: string; company: string | null; verdict: 'added' | 'dropped' | 'over_cap'; reason: SearchReason | null; text: string; jobId: number | null; canAdd: boolean; /** The row can be passed (backlog 86): over the cap and not added anyway. */ canPass: boolean }
/** The time-windowed board search (idea 15): one entry per adapter a run attempted, persisted on the run as `AdapterResults` JSON. */
export const ADAPTER_OUTCOMES = ['ok','error','stale','window-overflow','lane-busy','no-session','budget-exhausted'] as const;
export type AdapterOutcome = (typeof ADAPTER_OUTCOMES)[number];
export interface AdapterEntry { domain: string; outcome: AdapterOutcome; observed: number; raw: number; found: number; durationMs: number; error: string | null }
export interface AdapterResults { windowStart: string; entries: AdapterEntry[] }
export interface SearchRunView { id: number; trigger: 'schedule' | 'catch_up' | 'manual'; state: 'running' | 'done' | 'failed'; phase: 'searching' | 'filtering' | 'adding' | null; error: string | null; note: string | null; costUsd: number | null; found: number; added: number; startedAt: string; finishedAt: string | null; /** Per-run verdict counts: `added` = links that became jobs, `dropped` = links a filter removed, `overCap` = survivors past the search's cap. The rows themselves come from GET /searches/:id/runs/:runId/hits, one open card at a time (the list used to carry every hit row of every run, one unindexed query per run - a full scan of the hits table each - so the poll grew with the search's run count: 100k rows over 500 runs measured ~5 s and 24 MB per poll; the counts, from ONE grouped query instead of one per run, ~30 ms and 0.1 MB - the win is the grouping, not the run_id index; the index pays on the per-run hits read the endpoint above performs, turning it into a seek instead of a full scan of the hits table. It bites a search that has been running a while.). */ counts: { added: number; dropped: number; overCap: number }; /** The run's stored adapter entries; null = the run predates board adapters (no column), [] = this run recorded none. */ adapters: AdapterEntry[] | null; /** The run-time AI-skip rule (aiSitesAndSkip) re-derived at view time from the search's current sites + the run's stored entries: true only when every selected site had an ok adapter entry. False for legacy runs. */ aiSkipped: boolean }
/** GET /searches/:id/runs: the runs in the window (a running or failed run always shows) and how many older done runs it left out. */
export interface SearchRunsData { runs: SearchRunView[]; olderCount: number }
export interface SearchesData { searches: SearchView[]; aiPaused?: { kind: ErrorKind; message: string } }
