// Jobicy board adapter: GET https://jobicy.com/api/jobs?count=100&geo=usa[&cursor=], newest first, last 7 days only
// (probe 2026-12-26: ~100 jobs/22 h, 870-970 KB per page, no date param, zero match = 200 `jobs: []`; the spec
// fixtures are two of those pages trimmed to ~22 jobs each).
// Terms: credit Jobicy and link to its job pages; start a new automated pass no more than once per hour.
// So the one pass of the hour reads the WHOLE feed (a holiday week measured 9 pages; cap 25) and serves every
// search in that hour, whatever its window; each run applies its own window and title words.
// The publication lag measured >= 4 h (the docs say 3 h), so the window reaches JOBICY_LAG_MS further back.
import { fetchFeedText, htmlToText, msToIsoOrInvalid, windowByPostedAt } from './feed';
import { titleMatcher } from './query-words';
import type { AdapterHit, AdapterResult, AdapterRunCtx, SearchAdapter } from './types';

const HOUR = 3_600_000;
const JOBICY_LAG_MS = 7 * HOUR;
const JOBICY_PAGE_CAP = 25;
const JOBICY_PASS_MS = HOUR;
// ~100 jobs are published a day, so no job newer than this means the feed stopped updating.
const STALE_MS = 48 * HOUR;

interface Job { url?: unknown; jobTitle?: unknown; companyName?: unknown; jobGeo?: unknown; jobExcerpt?: unknown; pubDate?: unknown }
interface Body { jobs?: unknown; hasMore?: unknown; nextCursor?: unknown }

/** One network pass. `why` is null only once it read the feed to its end, and only such a pass is reused;
 * until then it names what went wrong. `newest` is the latest posting time
 * seen; dates more than 1 h ahead are left out (-Infinity: none). */
interface Pass { at: number; jobs: AdapterHit[]; fetched: number; newest: number; why: string | null }

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const postedMs = (j: Job | null): number => Date.parse(str(j?.pubDate));

/** A job becomes a hit only with a title and an https link to jobicy.com itself (the terms' link, and the trust boundary). */
function toHit(j: Job | null): AdapterHit | null {
  const title = htmlToText(str(j?.jobTitle));
  const url = URL.parse(str(j?.url));
  if (title === '' || url?.protocol !== 'https:' || url.hostname !== 'jobicy.com' || url.port || url.username || url.password) return null;
  return {
    url: url.href,
    title,
    company: htmlToText(str(j?.companyName)) || null,
    location: str(j?.jobGeo).replace(/\s+/g, ' ').trim() || null,
    workMode: 'remote',
    salary: null,
    snippet: htmlToText(str(j?.jobExcerpt)),
    postedAt: msToIsoOrInvalid(postedMs(j)),
  };
}

const refusal = (error: string): AdapterResult => ({ hits: [], observed: 0, raw: 0, validated: false, staleNewest: null, error });

export function createJobicyAdapter(deps: { fetch: typeof fetch | null }): SearchAdapter {
  // ponytail: the last pass lives in process memory and assumes one run at a time (search.service runs them
  // serially); a restart forgets it. Upgrade path: keep the pass start in the adapter-state store.
  let last: Pass | undefined;

  return {
    domain: 'jobicy.com',
    filterOptions: [7 * 24 * HOUR - JOBICY_LAG_MS],
    async run(ctx: AdapterRunCtx): Promise<AdapterResult | { outcome: 'budget-exhausted' }> {
      let pass = last;
      let cut: string | null = null;
      const age = pass ? ctx.nowMs() - pass.at : 0;
      // A negative age (the clock stepped back) counts as expired.
      if (pass && age >= 0 && age < JOBICY_PASS_MS) {
        // Fair use: the request does not depend on the query or the window, so a complete pass serves any run.
        if (pass.why !== null) return refusal(`fair-use: last Jobicy pass ${Math.floor(age / 60_000)} min ago (${pass.why})`);
      } else {
        // Recorded before the first request: the hour counts from the start, whatever the outcome.
        pass = last = { at: ctx.nowMs(), jobs: [], fetched: 0, newest: -Infinity, why: 'it did not finish' };
        const params = new URLSearchParams({ count: '100', geo: 'usa' });
        for (let page = 1; ; page++) {
          if (page > 1 && ctx.nowMs() >= ctx.deadlineAt) cut = 'adapter budget exhausted';
          else if (page > JOBICY_PAGE_CAP) cut = 'page cap reached';
          if (cut !== null) { pass.why = `it was cut: ${cut}`; break; }
          let text: string;
          try {
            text = await fetchFeedText(`https://jobicy.com/api/jobs?${params}`, deps);
          } catch (e) {
            const message = `page ${page}: ${(e as Error).message}`;
            pass.why = `it failed: ${message}`;
            throw new Error(message);
          }
          let body: Body | null = null;
          try {
            body = JSON.parse(text) as Body | null;
          } catch {
            // stays null: the parse message would quote the body
          }
          // Each paging state is recognised by what it is; anything else (a renamed field) is a shape change.
          const exhausted = body?.hasMore === false || body?.nextCursor === null;
          const next = body?.hasMore === true && typeof body.nextCursor === 'string' ? body.nextCursor : '';
          const jobs = (Array.isArray(body?.jobs) ? body.jobs : []) as (Job | null)[];
          const dates = jobs.map(postedMs).filter((ms) => !Number.isNaN(ms));
          const usable = jobs.map(toHit).filter((h) => h !== null);
          // A board-wide change (no usable job, or pubDate renamed) must not read as a zero.
          if (!Array.isArray(body?.jobs) || (!exhausted && next === '') || (jobs.length > 0 && (usable.length === 0 || dates.length === 0))) {
            const message = `page ${page}: unexpected response shape`;
            pass.why = `it failed: ${message}`;
            return refusal(message);
          }
          pass.fetched += jobs.length;
          pass.jobs.push(...usable);
          // A loop: spreading a hostile page's dates into Math.max overflows the stack. A date more than 1 h ahead says nothing.
          for (const ms of dates) if (ms <= ctx.now.getTime() + HOUR && ms > pass.newest) pass.newest = ms;
          if (exhausted) { pass.why = null; break; }
          params.set('cursor', next);
        }
      }
      // A complete pass with no recent job is an outage, an empty feed included: geo=usa is never really empty.
      if (cut === null && pass.newest < ctx.now.getTime() - STALE_MS) {
        if (pass.fetched === 0) return refusal('stale feed: no jobs');
        if (pass.newest === -Infinity) return refusal('stale feed: no job dated up to now');
        return refusal(`stale feed: newest job ${new Date(pass.newest).toISOString()}`);
      }
      const match = titleMatcher(ctx);
      const hits = windowByPostedAt(pass.jobs, new Date(ctx.windowStart.getTime() - JOBICY_LAG_MS)).filter((h) => match(h.title));
      // A cut is never a zero: with nothing kept, the signal sends the board back to the AI prompt.
      if (cut !== null && hits.length === 0) return { outcome: 'budget-exhausted' };
      return { hits, observed: pass.fetched, raw: pass.fetched, validated: true, zeroCard: cut === null, staleNewest: null, error: cut };
    },
  };
}
