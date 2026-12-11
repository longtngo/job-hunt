import { ReaderError } from '../../reader/page-reader';
import { roundUpFilter } from '../window';
import { laneRead } from './runner';
import { parseRelativePosted } from './relative-time';
import type { AdapterHit, AdapterResult, AdapterRunCtx, LaneCard, LaneReader, SearchAdapter } from './types';

// LinkedIn lane adapter: the search's own first query, time-windowed, through the logged-in lane (one navigation
// per run). Design and live premises: ~/reports/job-hunt/2026-12/2026-12-11/2026-12-11-linkedin-adapter-design.md.
const DOMAIN = 'linkedin.com';
const DAY_MS = 86_400_000;
/** The "Past 24 hours" / "Past week" filters -> f_TPR codes. Other params (f_WT, location, sortBy) are dropped by LinkedIn's redirect. */
const FILTER_OPTIONS = [DAY_MS, 7 * DAY_MS];
const CODE: Record<number, string> = { [DAY_MS]: 'r86400', [7 * DAY_MS]: 'r604800' };
const MODE_SUFFIX = /\s*\((Remote|On-site|Hybrid)\)$/i;
const LABEL = /^(?:Posted|Reposted)\s+/i;

function toHit(c: LaneCard, nowMs: number): AdapterHit {
  const m = c.location?.match(MODE_SUFFIX);
  const posted = c.posted === null ? null : parseRelativePosted(c.posted.replace(LABEL, ''), new Date(nowMs));
  return {
    url: `https://www.linkedin.com/jobs/view/${c.id}/`, title: c.title, company: c.company,
    location: (m ? c.location?.slice(0, m.index) : c.location) || null, workMode: m ? m[1] : null,
    salary: c.salary, snippet: '', postedAt: posted?.toISOString() ?? null,
  };
}

async function run(deps: { lane: LaneReader | null }, ctx: AdapterRunCtx): Promise<AdapterResult | { outcome: 'no-session' }> {
  if (deps.lane === null) throw new Error('offline mode: lane unavailable');
  const code = CODE[roundUpFilter(ctx.now.getTime() - ctx.windowStart.getTime(), FILTER_OPTIONS) ?? 0];
  if (code === undefined) throw new Error('window past board filter max');
  const keywords = ctx.ownQuery ?? (ctx.titles.trim() || undefined); // never the derived work-mode / location queries
  if (keywords === undefined) throw new Error('no keywords');
  let page;
  try {
    page = await laneRead(deps.lane, `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(keywords)}&f_TPR=${code}`, { withCards: true });
  } catch (e) {
    if (e instanceof ReaderError && e.kind === 'linkedin_login') return { outcome: 'no-session' };
    throw e;
  }
  const nowMs = ctx.nowMs(); // right after the read: ctx.now is the frozen run start
  const cards = page.cards;
  if (cards === undefined || cards.length === 0) return { hits: [], observed: 0, raw: 0, validated: false, staleNewest: null, error: 'results shape not recognised' };
  const start = ctx.windowStart.getTime();
  const seen = cards.length;
  if (cards.every((c) => c.similar)) return { hits: [], observed: seen, raw: seen, validated: true, zeroCard: true, staleNewest: null, error: null }; // only the notice's similar jobs: a genuine zero
  const hits = cards.filter((c) => !c.similar).map((c) => toHit(c, nowMs)).filter((h) => h.postedAt === null || Date.parse(h.postedAt) >= start);
  return { hits, observed: seen, raw: seen, validated: true, staleNewest: null, error: null };
}

export function createLinkedinAdapter(deps: { lane: LaneReader | null }): SearchAdapter {
  return { domain: DOMAIN, lane: true, filterOptions: FILTER_OPTIONS, run: (ctx) => run(deps, ctx) };
}
