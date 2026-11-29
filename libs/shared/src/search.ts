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

export type SearchReason = 'not_a_post' | 'repeated' | 'in_app' | 'seen' | 'not_remote' | 'pay' | 'gone' | 'same_role';
/** Reasons a later search never retries. */
export const STICKY: SearchReason[] = ['gone', 'pay', 'not_remote'];
export type Drop = { reason: SearchReason; detail: string | null };

/** `hostname` as `new URL()` gives it: a name that cannot be a public site: localhost, a bare name (a bracketed IPv6 literal has no dot, so it is one), a dotted IPv4. */
export function unsafeHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost') || !h.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(h);
}

/** The first dollar amount in a pay text, or null when it names another currency or reads below 10000. Dollars are read positively: once
 * a bare `$`, `US$` and `USD` (or `USD$`) are taken out, any currency sign left (A$, ₹) or any three-letter code is another currency. */
export function minSalaryOf(text: string | undefined): number | null {
  if (!text || /\p{Sc}|\b[A-Z]{3}\b/u.test(text.replace(/\bUSD\s*\$?|\bUS\$|(?<![A-Za-z])\$/g, ''))) return null;
  const m = /(?:\$|USD\s*)?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*([kK])?/.exec(text);
  if (!m) return null;
  const v = Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1);
  return v >= 10000 ? v : null;
}

const ONSITE = /on-?site|hybrid|in[- ]office/i;
const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** Per hit, the reason it is dropped before liveness, or null. `ctx.inApp` maps url key to the job's label; `ctx.sticky` maps it to the earlier drop's text. */
export function pass1(hits: SearchHit[], ctx: { inApp: Map<string, string>; sticky: Map<string, string>; workMode?: Preferences['workMode']; min: number | null }): (Drop | null)[] {
  const seen = new Set<string>();
  return hits.map((h): Drop | null => {
    const k = urlKey(h.url);
    if ('invalid' in k || unsafeHost(new URL(h.url.trim()).hostname)) return { reason: 'not_a_post', detail: null };
    if (seen.has(k.key)) return { reason: 'repeated', detail: null };
    seen.add(k.key);
    const label = ctx.inApp.get(k.key);
    if (label !== undefined) return { reason: 'in_app', detail: label };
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

export interface SearchView { id: number; name: string; queries: string; sites: string; everyHours: number | null; cap: number; nextRunAt: string | null; running: boolean; last: { at: string; state: 'running' | 'done' | 'failed'; added: number } | null }
export interface SearchHitView { id: number; url: string; title: string; company: string | null; verdict: 'added' | 'dropped' | 'over_cap'; reason: SearchReason | null; text: string; jobId: number | null; canAdd: boolean }
export interface SearchRunView { id: number; trigger: 'schedule' | 'catch_up' | 'manual'; state: 'running' | 'done' | 'failed'; phase: 'searching' | 'filtering' | 'adding' | null; error: string | null; note: string | null; costUsd: number | null; found: number; added: number; startedAt: string; finishedAt: string | null; hits: SearchHitView[] }
export interface SearchesData { searches: SearchView[]; aiPaused?: { kind: ErrorKind; message: string } }
