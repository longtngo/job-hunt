// Dice query-page adapter (idea 15 task 8). Probe verdicts (2026-12-07, curl default UA, read-only GETs; raw
// captures under ~/reports/job-hunt/2026-12/2026-12-07/run-files/task8-probes/):
// - https://www.dice.com/jobs?q=<enc> -> 200 SSR (~362 KB, 34 cards). Card container: data-testid="job-card".
//   Title link: data-testid="job-search-job-detail-link" with a relative /job-detail/<guid> href (absolutized
//   here). Company: the first <p title="..."> in the card - standard cards also carry
//   data-testid="job-card-company-name" but promoted/variant cards do not, and the companyname URL param
//   appeared on only 29/34 live cards, so the title attribute is the rule that covers both layouts (34/34).
// - The brief's postedWithin=1 / f_tpr / f=remote params are INERT on the live page (probed). The real
//   server-side filters, found by mining the page's JS chunks: filters.postedDate=ONE|THREE|SEVEN and
//   filters.workplaceTypes=Remote. Deviation recorded in the commit body.
// - Genuine-empty marker: 'No results found' (an h2 on the live zero-results page; 0 occurrences on results
//   pages). A zero-card page WITHOUT the marker (login wall, layout change, bot block) is validated false.
// - Card dates are relative buckets ("Today", "4d ago") derived from the listing's modifiedDate-or-postedDate
//   display text. They map to the NEWEST end of each bucket (floor the age) so a genuinely in-window item is
//   never dropped; the false-positive bound is one bucket width. Unrecognised tokens -> null -> pass-through.
import { bodies, decodeEntities, firstBody, htmlToText, msToIsoOrInvalid } from './feed';
import type { QueryPageBoard } from './query-page';
import { runQueryPage } from './query-page';
import type { AdapterHit, SearchAdapter } from './types';

const ORIGIN = 'https://www.dice.com';
// Card-window ceiling (the shared cardWindows in query-page.ts splits on this marker): the live split-view
// page puts a ~191 KB job-detail pane between cards 29 and 30, inside card 29's window; verified inert (the
// pane holds no text-foreground-light <p>, no line-clamp snippet <p>, and only card 29's own detail-link/
// company testids). upgrade path: trim each window at data-testid="job-detail- if a pane ever starts
// contributing fields.
const CARD_MARKER = 'data-testid="job-card"';
const ZERO_MARKER = 'No results found';
// The board's server-side date filters (ms spans -> postedDate codes), live-verified 2026-12-07.
const SPANS = [86_400_000, 259_200_000, 604_800_000];
const CODE: Record<number, string> = { 86_400_000: 'ONE', 259_200_000: 'THREE', 604_800_000: 'SEVEN' };

const DAY_MS = 86_400_000;

// Pinned card-markup rules (each verified 34/34 or 25/25 on the live captures):
// ponytail: regex over the server-rendered shape - the api dep set has no HTML parser (jsdom is a root
// devDep only, and the brief forbids new deps). ceiling: attribute reordering beyond one tag's reach, nested
// anchors, or a client-rendered results page defeat it. upgrade path: a real parser (linkedom/parse5) if the
// board moves to client rendering or the regexes start missing cards in production.
// Every pattern here must stay linear on a broken page (2 MB, untrusted): a scan inside a tag never crosses the
// pattern's own opening text, so unclosed openers cannot each rescan the rest of the page. "<" stays legal in
// attributes. Closing tags are found by firstBody/bodies, never by a lazy [\s\S]*?.
// The one loss: a raw "<p" inside a <p> attribute value can now drop that tag. The board encodes "<" as &lt; (the
// fixtures hold 0 raw "<" in attribute values).
// The lookahead picks the tag's last href once, without retrying the rest of the tag for each earlier one.
const TITLE_LINK = /data-testid="job-search-job-detail-link"(?=((?:(?!data-testid="job-search-job-detail-link")[^>])*)href="([^"]*)")\1href="\2"(?:(?!data-testid="job-search-job-detail-link")[^>])*>/g;
const COMPANY_P = /<p[^<>]*(?:<(?!p)[^<>]*)*\stitle="([^"]*)"/;
const META_P = /<p(?=[^<>]*?(?:<(?!p)[^<>]*?)*?text-foreground-light)[^<>]*(?:<(?!p)[^<>]*)*>/g; // location + date (+ salary/employment, all after the date)
const DATE_TOKEN = /\b(Today|Yesterday|(?:30\+|60\+|90\+|\d+)d ago)\b/;
const SNIPPET_P = /<p class="line-clamp-2 h-10[^"]*"[^<>]*(?:<(?!p)[^<>]*)*>/g; // only variant/promoted cards carry it
const COMMENT = /<!--[\s\S]*?(-->|$)/g; // an unclosed comment matches once, to the end, and is put back

/** "Today" -> now, "Yesterday" -> now-24h, "Nd ago"/"30+d ago" -> now-N*24h: the newest end of each bucket
 * (the display floors the age). Positive classification: an unrecognised OR overflowing token yields null,
 * which passes windowing - never a guessed date, never a RangeError that would fail the whole board. Exported
 * for the spec's mapping arm: a window wide enough to keep an old-bucket card is past the board's max filter,
 * so that window is unreachable through run() by design. */
export function diceDateToIso(token: string, nowMs: number): string | null {
  let ageMs: number;
  if (token === 'Today') ageMs = 0;
  else if (token === 'Yesterday') ageMs = DAY_MS;
  else {
    const m = token.match(/^(?:(30|60|90)\+|(\d+))d ago$/);
    if (!m) return null;
    ageMs = Number(m[1] ?? m[2]) * DAY_MS;
  }
  return msToIsoOrInvalid(nowMs - ageMs);
}

/** The location/date paragraph(s): join them, strip React comment markers, take the text before the first
 * date token as the location ("Memphis, Tennessee • Today" -> "Memphis, Tennessee"). No date token -> both
 * null (the paragraph carries no separable location; null postedAt passes windowing). */
function locationAndDate(card: string, nowMs: number): { location: string | null; postedAt: string | null } {
  const parts: string[] = [];
  for (const { body } of bodies(card, META_P, '</p>')) parts.push(body.replace(COMMENT, (m, end: string) => (end ? '' : m)));
  const joined = parts.join(' ');
  const dm = joined.match(DATE_TOKEN);
  if (!dm) return { location: null, postedAt: null };
  const location = htmlToText(joined.slice(0, dm.index).replace(/•/g, ' ')) || null;
  return { location, postedAt: diceDateToIso(dm[0], nowMs) };
}

/** One card -> a hit, or null when the card fails the shape gate: a Dice card's link is a relative
 * /job-detail/<guid> href and the title is non-empty. A malformed card still counts in `observed`; it just
 * yields no hit (unrecognised shapes fall to the excluded side, never to a hit). */
function toCard(card: string, nowMs: number): AdapterHit | null {
  const tl = firstBody(card, TITLE_LINK, '</a>');
  if (!tl) return null;
  const title = htmlToText(tl.body);
  const href = tl.open[2];
  if (title === '' || !href.startsWith('/job-detail/')) return null;
  const company = card.match(COMPANY_P);
  const { location, postedAt } = locationAndDate(card, nowMs);
  const sn = firstBody(card, SNIPPET_P, '</p>');
  return {
    url: ORIGIN + href, // relative /job-detail/ href absolutized
    title,
    company: company ? decodeEntities(company[1]).trim() || null : null,
    location,
    workMode: null, // the brief pins title/company/location/snippet only
    salary: null,
    snippet: sn ? htmlToText(sn.body) : '',
    postedAt,
  };
}

const BOARD: QueryPageBoard = {
  domain: 'dice.com',
  filterOptions: SPANS,
  cardMarker: CARD_MARKER,
  zeroMarker: ZERO_MARKER,
  toCard,
  urlFor: (query, spanMs) =>
    `${ORIGIN}/jobs?q=${encodeURIComponent(query)}&filters.workplaceTypes=Remote&filters.postedDate=${CODE[spanMs]}`,
};

export function createDiceAdapter(deps: { fetch: typeof fetch | null }): SearchAdapter {
  return {
    domain: BOARD.domain,
    // m28: read from BOARD - the runner skips the adapter (window-overflow) past the board's max filter, and
    // the advertised options must be the SAME array the query-page runner checks against, not a second copy.
    filterOptions: BOARD.filterOptions,
    // No `feed` flag and no `lane`: a query page is never stale (runner matrix row 5 is feed-only).
    run: (ctx) => runQueryPage(BOARD, ctx, deps),
  };
}
