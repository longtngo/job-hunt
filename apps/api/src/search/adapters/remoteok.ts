// RemoteOK feed adapter (idea 15 task 7). Probe verdicts (Task 0 + re-probe 2026-12-07, undici default UA):
// - https://remoteok.com/api -> 200 JSON array of 100 elements; element 0 is {last_updated, legal} metadata;
//   body ~837-870 KB, so the read is capped at 2 MB (feed.ts).
// - `?q=<term>` -> 302 redirect loop to the homepage: the API takes NO query param. Deviation from the design's
//   fan-out rule: ONE call per run (latest 100 jobs), windowed client-side. Recorded in the commit body.
// - Jobs carry `epoch` in SECONDS (10-digit ints matching the `date` field) although the brief said ms:
//   epochToIso is unit-aware. Recorded in the commit body.
import { fetchFeedText, htmlToText, msToIsoOrInvalid, windowByPostedAt } from './feed';
import type { AdapterCtx, AdapterHit, AdapterResult, SearchAdapter } from './types';

const URL = 'https://remoteok.com/api';

interface Job { position?: unknown; url?: unknown; company?: unknown; location?: unknown; description?: unknown; epoch?: unknown }

/** Positive job classification: a job carries a non-empty position AND url. Element 0 ({last_updated, legal})
 * fails it and is skipped - and so would any other malformed item, wherever it sits in the array; `observed`
 * counts jobs, not array elements. Unrecognised shapes fall to the excluded side, never to a hit. */
const isJob = (j: unknown): j is Job => {
  if (typeof j !== 'object' || j === null) return false;
  const cand = j as Job;
  return typeof cand.position === 'string' && cand.position.trim() !== '' && typeof cand.url === 'string' && cand.url.trim() !== '';
};

/** epoch -> ISO. Unit-aware: the live API sends seconds (probe 2026-12-07) and the brief said ms; a seconds
 * epoch stays under 1e11 for any real posting date (1e11 s = year 5138) and a ms epoch is at least 1e11
 * (1e11 ms = 1973), so 1e11 separates the units cleanly. An unusable epoch yields null -> the job passes
 * windowing (never dropped). */
function epochToIso(epoch: unknown): string | null {
  if (typeof epoch !== 'number' || !Number.isFinite(epoch) || epoch <= 0) return null;
  return msToIsoOrInvalid(epoch < 1e11 ? epoch * 1000 : epoch); // the overflow guard lives in the helper
}

// The feed has no query param, so hits are filtered here: a title must share a whole word with the search's queries.
// Words that name the work mode or place, or are filler, say nothing about the role.
const STOP = new Set(['remote', 'us', 'usa', 'hybrid', 'onsite', 'and', 'or', 'the', 'of', 'in', 'for', 'a', 'an', 'with']);
// A hyphenated word also yields its adjacent non-STOP parts joined, so "Front-end" and "Frontend" meet; STOP first, so "remote-US" adds no word.
const words = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{N}+#-]+/u).flatMap((w) => {
  const parts = w.split('-').filter(Boolean);
  const role = parts.filter((p) => !STOP.has(p));
  return [...parts, ...role.slice(1).map((p, i) => role[i] + p)];
});

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

function toHit(j: Job): AdapterHit {
  return {
    url: j.url as string,
    title: j.position as string,
    company: str(j.company),
    location: str(j.location),
    workMode: null, // tags carry categories, not a work-mode signal the brief pins; null passes pass1's onsite filter
    salary: null, // salary_min/max exist but read 0 on most live rows and the brief pins no mapping
    snippet: htmlToText(typeof j.description === 'string' ? j.description : ''),
    postedAt: epochToIso(j.epoch),
  };
}

/** Status-text-only zero: a JSON.parse failure message would quote the body, so it never propagates. */
function shapeError(): AdapterResult {
  return { hits: [], observed: 0, raw: 0, validated: false, staleNewest: null, error: 'unexpected response shape' };
}

export function createRemoteokAdapter(deps: { fetch: typeof fetch | null }): SearchAdapter {
  return {
    domain: 'remoteok.com',
    feed: true, // feed-style: the runner's stale guard applies (newest job epoch)
    async run(ctx: AdapterCtx): Promise<AdapterResult> {
      const text = await fetchFeedText(URL, deps); // throws status-only on !ok / timeout / body cap
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        return shapeError();
      }
      if (!Array.isArray(data)) return shapeError();
      const jobs = data.filter(isJob);
      const all = jobs.map(toHit);
      // staleNewest = newest JOB postedAt across all jobs (pre-window); element 0's last_updated is the feed's
      // clock, not an item's date, and is skipped by isJob.
      let staleNewest: Date | null = null;
      for (const h of all) {
        if (h.postedAt !== null && (staleNewest === null || Date.parse(h.postedAt) > staleNewest.getTime())) staleNewest = new Date(h.postedAt);
      }
      // observed/raw/staleNewest stay over ALL jobs; no usable query word means no filtering, never zero hits.
      // Without an own query, ctx.queries is a fallback (titles, work mode, locations): only the titles are role words.
      const src = ctx.ownQuery !== undefined ? ctx.queries : [ctx.titles];
      const q = new Set(src.flatMap(words).filter((w) => !STOP.has(w)));
      const windowed = windowByPostedAt(all, ctx.windowStart);
      const hits = q.size === 0 ? windowed : windowed.filter((h) => words(h.title).some((w) => q.has(w)));
      return { hits, observed: jobs.length, raw: jobs.length, validated: true, staleNewest, error: null };
    },
  };
}
