// We Work Remotely category-RSS feed adapter (idea 15 task 7). Probe verdicts (Task 0 + re-probe 2026-12-07,
// undici default UA):
// - https://weworkremotely.com/rss -> 403; the category feed below -> 200 RSS 2.0, newest-first, 25 items,
//   but FROZEN since 2026-11-18 (newest pubDate). Built anyway: `stale` is the decided handling (Task 0 verdict).
// - The RSS has no query param: ONE call per run against the pinned URL. Deviation of the design's fan-out
//   rule, which targets query-search boards. Recorded in the commit body.
// - Item field order in the live feed: media:content, title, region, category, description (fully
//   entity-escaped, no CDATA), pubDate (RFC-822), guid, link. region/category are not mapped (brief pins
//   title/link/pubDate/description only).
import { bodies, decodeEntities, fetchFeedText, firstBody, htmlToText, msToIsoOrInvalid, windowByPostedAt } from './feed';
import type { AdapterCtx, AdapterHit, AdapterResult, SearchAdapter } from './types';

const URL = 'https://weworkremotely.com/categories/remote-programming-jobs.rss';

interface RawItem { title?: string; link?: string; pubDate?: string; description?: string }

/** Extract one element's text content.
 * ponytail: tag search over the pinned WWR RSS 2.0 shape - item fields are plain elements with no attributes,
 * descriptions fully entity-escaped, no CDATA (probed 2026-12-07). ceiling: CDATA sections, field
 * attributes, or a non-RSS shape would defeat it. upgrade path: fast-xml-parser if the feed grows those. */
// Kept on two lines: on one, the follow-up 180 timing probe misreads it as a regex template and crashes.
const tag = (block: string, name: string): string | undefined =>
  firstBody(block, new RegExp(`<${name}>`, 'g'),
    `</${name}>`)?.body;

// A scan inside the opening tag never crosses another "<item", so a broken feed cannot make it quadratic. The one
// loss: a raw "<item" inside an <item> attribute value can drop that item. XML requires &lt; there (the fixture holds
// 0 raw "<" in attribute values).
const ITEM_OPEN = /<item(?:\s[^<>]*(?:<(?!item)[^<>]*)*)?>/g;

/** Positive RSS classification: the document must contain an <rss ...> tag anywhere - the gate is deliberately
 * unanchored, because a legitimate RSS document carries an <?xml ...?> prologue before <rss. Stray HTML with a
 * '<rss ' substring passes too, but then has no <item> blocks so observed stays 0 (runner records an error);
 * unrecognised shapes fall to the error side, never to zero-success. */
function parseFeed(xml: string): RawItem[] | null {
  if (!/<rss[\s>]/.test(xml)) return null;
  const blocks = Array.from(bodies(xml, ITEM_OPEN, '</item>'), (item) => item.body);
  return blocks.map((b) => ({ title: tag(b, 'title'), link: tag(b, 'link'), pubDate: tag(b, 'pubDate'), description: tag(b, 'description') }));
}

/** Strip the exact leading 'Category:' prefix (case-sensitive, the brief's wording) and the whitespace after it.
 * Anything else - 'Categorying:', 'category:', a mid-title '-Category:' - passes through untouched. */
const stripCategory = (t: string): string => decodeEntities(t).replace(/^Category:\s*/, '').trim();

function isoFromPubDate(s: string | undefined): string | null {
  if (s === undefined) return null;
  return msToIsoOrInvalid(new Date(s.trim()).getTime()); // the invalid-date guard lives in the helper
}

/** A usable item has a non-empty title (after the strip) and link: those two are the hit's identity. An item
 * that fails still counts in `observed` and in `staleNewest` (the feed's freshness signal), it just yields no hit. */
const isUsable = (it: RawItem): boolean =>
  it.title !== undefined && stripCategory(it.title) !== '' && it.link !== undefined && decodeEntities(it.link).trim() !== '';

function toHit(it: RawItem): AdapterHit {
  return {
    // link is an XML text node: entity-escaped separators (&amp;) decode to the usable url, verbatim otherwise
    url: decodeEntities(it.link as string).trim(),
    title: stripCategory(it.title as string),
    company: null, // the feed carries no company element; the title's "Company: Job" shape is not a pinned mapping
    location: null, // <region> exists but the brief pins no mapping
    workMode: null,
    salary: null,
    snippet: htmlToText(it.description ?? ''),
    postedAt: isoFromPubDate(it.pubDate),
  };
}

export function createWwrAdapter(deps: { fetch: typeof fetch | null }): SearchAdapter {
  return {
    domain: 'weworkremotely.com',
    feed: true, // feed-style: the runner's stale guard applies (newest pubDate)
    async run(ctx: AdapterCtx): Promise<AdapterResult> {
      const text = await fetchFeedText(URL, deps); // throws status-only on !ok / timeout / body cap
      const items = parseFeed(text);
      if (items === null) return { hits: [], observed: 0, raw: 0, validated: false, staleNewest: null, error: 'unexpected feed shape' };
      const all = items.filter(isUsable).map(toHit);
      // staleNewest = newest pubDate across ALL items (usable or not): the feed's freshness signal, pre-window
      let staleNewest: Date | null = null;
      for (const it of items) {
        const iso = isoFromPubDate(it.pubDate);
        if (iso !== null && (staleNewest === null || Date.parse(iso) > staleNewest.getTime())) staleNewest = new Date(iso);
      }
      return { hits: windowByPostedAt(all, ctx.windowStart), observed: items.length, raw: items.length, validated: true, staleNewest, error: null };
    },
  };
}
