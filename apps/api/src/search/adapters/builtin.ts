// Built In query-page adapter (idea 15 task 8). Probe verdicts (2026-12-07, curl default UA, read-only GETs;
// raw captures under ~/reports/job-hunt/2026-12/2026-12-07/run-files/task8-probes/):
// - https://builtin.com/jobs?search=<enc> -> 200 SSR (~390 KB, 25 cards). Card container: data-id="job-card"
//   (the job-card-my-item class also occurs once per card; the marker is the exact data-id attribute).
//   Title anchor: data-id="job-card-title" with href BEFORE data-id, relative /job/<slug>/<id> (absolutized
//   here). Company: data-id="company-title" > span. Location: the fa-location-dot block, strict adjacency
//   (a loose scan leapt across sections and read "Senior level"/salary text - fixed and re-verified 25/25).
// - The brief expected "likely no server filter" (postedDate is a client-side Alpine dropdown): WRONG - a
//   real server filter exists, daysSinceUpdated=1|3|7|30, verified on deep pages (page 5 of 30 returns only
//   matching-age cards). Used as filterOptions; deviation recorded in the commit body.
// - Card dates are relative ("7 Hours Ago", "Reposted 7 Hours Ago", "Yesterday"). They map to the NEWEST end
//   of each bucket (floor the age) so a genuinely in-window item is never dropped; the false-positive bound
//   is one bucket width. Unrecognised tokens -> null -> pass-through.
// - Genuine-empty marker: 'No job results.' (the zero page's h1; 0 occurrences on results pages). NOTE: the
//   Alpine 'No Results Found' string occurs on BOTH baseline and zero pages - it is NOT the marker.
import { firstBody, htmlToText, msToIsoOrInvalid } from './feed';
import type { QueryPageBoard } from './query-page';
import { runQueryPage } from './query-page';
import type { AdapterHit, SearchAdapter } from './types';

const ORIGIN = 'https://builtin.com';
const CARD_MARKER = 'data-id="job-card"'; // card windows include the footer - the strict location regex below
// does not match the footer's location-dot block (see the shared cardWindows in query-page.ts)
const ZERO_MARKER = 'No job results.';
// The board's server-side date filters (ms spans -> daysSinceUpdated codes), live-verified 2026-12-07.
const SPANS = [86_400_000, 259_200_000, 604_800_000, 2_592_000_000];
const CODE: Record<number, string> = { 86_400_000: '1', 259_200_000: '3', 604_800_000: '7', 2_592_000_000: '30' };

const DAY_MS = 86_400_000;

// Pinned card-markup rules (each verified 25/25 on the live capture):
// ponytail: regex over the server-rendered shape - the api dep set has no HTML parser (jsdom is a root
// devDep only, and the brief forbids new deps). ceiling: attribute reordering beyond one tag's reach or a
// client-rendered results page defeat it. upgrade path: a real parser (linkedom/parse5) if that happens.
// Every pattern here must stay linear on a broken page (2 MB, untrusted): a scan inside a tag never crosses the
// pattern's own opening text, so unclosed openers cannot each rescan the rest of the page. "<" stays legal in
// attributes. Closing tags are found by firstBody, never by a lazy [\s\S]*?.
// The one loss: a raw "<a" inside an <a> attribute value can now drop that tag. The board encodes "<" as &lt; (the
// fixtures hold 0 raw "<" in attribute values).
const TITLE_ANCHOR = /<a(?=[^<>]*?(?:<(?!a)[^<>]*?)*?data-id="job-card-title")[^<>]*(?:<(?!a)[^<>]*)*>/g;
const COMPANY_SPAN = /data-id="company-title"(?:(?!data-id="company-title")[^>])*>/;
// Strict adjacency: </i></div> then <div><span class="font-barlow text-gray-04... The workstyle/trophy/salary
// icon blocks use </i></div> <span directly (no wrapping <div>), so the sequence is unique to the location
// block; a loose scan jumped sections and read "Senior level"/salary strings into location.
// Searched for after the first fa-location-dot icon.
const LOCATION_SPAN = /<\/i><\/div>\s*<div><span class="font-barlow text-gray-04[^"]*"[^>]*>/g;
const SNIPPET_DIV = /class="fs-sm fw-regular mb-md text-gray-04">/g;

/** What follows the first match of `marker` (a non-global regex), or '' when the card has none. */
function after(s: string, marker: RegExp): string {
  const m = marker.exec(s);
  return m ? s.slice(m.index + m[0].length) : '';
}

/** "N Minutes/Hours/Days Ago" -> now - N*unit, "Yesterday" -> now-24h, each with the optional "Reposted"
 * prefix stripped (the repost date is the displayed date). Positive classification: an unrecognised OR
 * overflowing token yields null, which passes windowing - never a guessed date, never a RangeError that would
 * fail the whole board. Exported for the spec's mapping arm: a window wide enough to keep an old-bucket card
 * is past the board's max filter, unreachable through run() by design. */
export function builtinDateToIso(text: string, nowMs: number): string | null {
  const t = htmlToText(text).replace(/^Reposted\s+/i, '');
  let m = t.match(/^(\d+)\s+Minutes?\s+Ago$/i);
  if (m) return msToIsoOrInvalid(nowMs - Number(m[1]) * 60_000);
  m = t.match(/^(\d+)\s+Hours?\s+Ago$/i);
  if (m) return msToIsoOrInvalid(nowMs - Number(m[1]) * 3_600_000);
  m = t.match(/^(\d+)\s+Days?\s+Ago$/i);
  if (m) return msToIsoOrInvalid(nowMs - Number(m[1]) * DAY_MS);
  if (/^Yesterday$/i.test(t)) return msToIsoOrInvalid(nowMs - DAY_MS);
  return null;
}

/** One card -> a hit, or null when the card fails the shape gate: the title anchor exists, its href is a
 * relative /job/<slug>/<id> link, and the title is non-empty. A malformed card still counts in `observed`;
 * it just yields no hit (unrecognised shapes fall to the excluded side, never to a hit). */
function toCard(card: string, nowMs: number): AdapterHit | null {
  const anchor = firstBody(card, TITLE_ANCHOR, '</a>');
  if (!anchor) return null;
  // href is searched inside the opening tag only, so inner markup can never contribute a href. (Live anchors put
  // href before data-id; TITLE_ANCHOR covers either order.)
  const href = anchor.open[0].match(/\shref="([^"]*)"/)?.[1];
  const title = htmlToText(anchor.body);
  if (title === '' || href === undefined || !href.startsWith('/job/')) return null;
  const comp = firstBody(after(card, COMPANY_SPAN), /<span>/g, '</span>');
  const dt = firstBody(after(card, /fa-clock/), /<\/i>/g, '</span>');
  const loc = firstBody(after(card, /fa-location-dot/), LOCATION_SPAN, '</span>');
  const sn = firstBody(card, SNIPPET_DIV, '</div>');
  return {
    url: ORIGIN + href, // relative /job/ href absolutized
    title,
    company: comp ? htmlToText(comp.body) || null : null,
    // Multi-location cards render the visible text "N Locations"; the per-city tooltip markup is NOT parsed
    // (ponytail: YAGNI - location narrows nothing the brief consumes). ceiling: a city-level location filter
    // would need the tooltip. upgrade path: parse data-bs-title on the location span if that ever matters.
    location: loc ? htmlToText(loc.body) || null : null,
    workMode: null, // the brief pins title/company/location/snippet only
    salary: null, // the fa-sack-dollar block exists but the brief pins no mapping
    snippet: sn ? htmlToText(sn.body) : '',
    postedAt: dt ? builtinDateToIso(dt.body, nowMs) : null,
  };
}

const BOARD: QueryPageBoard = {
  domain: 'builtin.com',
  filterOptions: SPANS,
  cardMarker: CARD_MARKER,
  zeroMarker: ZERO_MARKER,
  toCard,
  urlFor: (query, spanMs) => `${ORIGIN}/jobs?search=${encodeURIComponent(query)}&daysSinceUpdated=${CODE[spanMs]}`,
};

export function createBuiltinAdapter(deps: { fetch: typeof fetch | null }): SearchAdapter {
  return {
    domain: BOARD.domain,
    // m28: read from BOARD - the runner skips the adapter (window-overflow) past the board's max filter, and
    // the advertised options must be the SAME array the query-page runner checks against, not a second copy.
    filterOptions: BOARD.filterOptions,
    // No `feed` flag and no `lane`: a query page is never stale (runner matrix row 5 is feed-only).
    run: (ctx) => runQueryPage(BOARD, ctx, deps),
  };
}
