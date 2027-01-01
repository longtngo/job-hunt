// Shared feed plumbing for the feed-style board adapters (idea 15 task 7): capped fetch, snippet cleaning,
// client-side windowing. One copy of each rule so RemoteOK and WWR cannot drift apart (Tasks 8-9 reuse these).
import { HTTP_CAP_MS } from './runner';
import type { AdapterHit } from './types';

// RemoteOK measured ~837-870 KB on the live API (probe 2026-12-07); the task-7 brief caps the response read at 2 MB.
const MAX_BODY_BYTES = 2_000_000;

/** GET one feed. The runner exports HTTP_CAP_MS but never enforces it: feed adapters apply the per-request cap
 * themselves via an abort timer, and the body read is capped in BYTES (stream chunks, not string length).
 * Every throw names the status only - never a response body. */
export async function fetchFeedText(url: string, deps: { fetch: typeof fetch | null }, { maxBytes = MAX_BODY_BYTES, signal }: { maxBytes?: number; signal?: AbortSignal } = {}): Promise<string> {
  // Offline mode (fakeReader) nulls the fetch at the module gate: classify it here, positively, so the adapter
  // records a stable offline error and the network is never touched. `== null` also covers an undefined fetch
  // from a wiring bug - unrecognised shapes fall to the same safe side, never to a caught TypeError.
  if (deps.fetch == null) throw new Error('offline mode: fetch unavailable');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), HTTP_CAP_MS);
  try {
    const res = await deps.fetch(url, { signal: signal ? AbortSignal.any([ac.signal, signal]) : ac.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await readCapped(res, maxBytes);
  } catch (e) {
    // Positive classification: only an abort-shaped rejection becomes 'request timeout'; every other error (HTTP
    // status, body cap, network) passes through with its own text.
    if (e instanceof Error && e.name === 'AbortError') throw new Error('request timeout');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (res.body == null) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      void reader.cancel();
      throw new Error('response body exceeds cap');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    bytes.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: '\u00a0', hellip: '\u2026' }; // m20: the live WWR feed double-escapes NBSPs (&amp;nbsp; x19 across 16 fixture lines, no raw &nbsp;) - single-pass decode leaves literal &nbsp; text, so the entity completes decoding for feeds that emit it raw

/** Decode XML/HTML entities in one pass, so '&amp;lt;' yields the literal text '&lt;' and never '<' (the
 * double-decode bug). Numeric references (&#NNN; / &#xHH;) decode when the code point is in 1..0x10FFFF and not a
 * surrogate (0xD800-0xDFFF); any other stays literal - String.fromCodePoint throws RangeError out of range, which
 * would fail the whole board.
 * ponytail: only the names in ENTITIES; upgrade path: a real entity library if a feed emits more.
 * m19: the map lookup is own-property-only - feed text is untrusted, and
 * a bare `ENTITIES[k]` would resolve prototype keys (&constructor;) to Object.prototype members, which are
 * never nullish, injecting native-code text instead of leaving the entity literal. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, name: string) => {
    const k = name.toLowerCase();
    if (k.startsWith('#')) {
      const cp = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return cp >= 1 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : m;
    }
    return Object.prototype.hasOwnProperty.call(ENTITIES, k) ? ENTITIES[k] : m;
  });
}

/** Entity-decode, then drop bidi marks (U+200E/U+200F), strip HTML tags, then collapse whitespace: the snippet pipeline for feed descriptions.
 * The tag regex requires a letter after '<' or '</', so decoded comparison text ('C < 6') survives while real
 * tags - including the ones entity decoding just revealed - go. Same size as the naive /<[^>]*>/ strip and
 * correct on both live data and the hostile arm.
 * The '>' is optional in the match and an unclosed run is put back: requiring it rescans to the end from every
 * '<x' (quadratic; seconds on a 200k-char hostile feed). */
export function htmlToText(html: string): string {
  return decodeEntities(html)
    .replace(/[\u200e\u200f]/g, '')
    .replace(/<\/?[a-zA-Z][^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))
    .replace(/\s+/g, ' ')
    .trim();
}

/** The text between each match of `open` (a /g regex for an opening tag) and the next `close`, in one pass. A
 * lazy `([\s\S]*?)</x>` scans to the end from EVERY opener when the close is missing, which is quadratic on a
 * broken page; here the first opener with no close ends the walk, since no later one can have it either. */
export function* bodies(s: string, open: RegExp, close: string): Generator<{ open: RegExpMatchArray; body: string }, undefined> {
  let end = 0;
  for (const m of s.matchAll(open)) {
    if (m.index < end) continue; // an opener inside the previous body belongs to that body
    const from = m.index + m[0].length;
    const to = s.indexOf(close, from);
    if (to === -1) return;
    end = to + close.length;
    yield { open: m, body: s.slice(from, to) };
  }
}

export const firstBody = (s: string, open: RegExp, close: string) => bodies(s, open, close).next().value;

/** Client-side windowing (task 7 brief): keep hits with postedAt >= windowStart; postedAt null passes through,
 * never dropped - an undated item may well be inside the window and dropping it would be data loss. */
export function windowByPostedAt(hits: AdapterHit[], windowStart: Date): AdapterHit[] {
  return hits.filter((h) => h.postedAt === null || Date.parse(h.postedAt) >= windowStart.getTime());
}

/** A computed epoch-ms -> ISO, or null when the value is not a real date. Board date tokens are untrusted and
 * an unbounded `\\d+` overflows past the Date range (Infinity, or |ms| > 8.64e15), and `.toISOString()` on an
 * Invalid Date throws RangeError - which would fail the WHOLE board. Positive classification: an unusable date
 * yields null, which passes windowing - never a guessed date, never a throw. One copy of the guard:
 * remoteok's epochToIso and wwr's isoFromPubDate route through it too. */
export function msToIsoOrInvalid(ms: number): string | null {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
