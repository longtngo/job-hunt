// Reads a posted salary into the card's short form. The text splits into segments, and EVERY segment must read whole as
// [label ":"] range [restating parenthesis] [label parenthesis] [add-ons]; a label must be made only of known place phrases, a US phrase,
// an "other US" phrase or a level. Anything else, anywhere, shows the posted text (wrong short form is worse than the long one).

import { copy } from './copy';

interface HomeCity {
  name: string;
  country: string;
  words: string[];
}

const HOME_CITIES: readonly HomeCity[] = [
  { name: 'New York, NY', country: 'US', words: ['new york', 'new york city', 'nyc'] },
  { name: 'San Francisco, CA', country: 'US', words: ['san francisco', 'sf', 'bay area', 'sf bay area', 'san francisco bay area'] },
  { name: 'Seattle, WA', country: 'US', words: ['seattle'] },
  { name: 'Los Angeles, CA', country: 'US', words: ['los angeles'] },
  { name: 'Boston, MA', country: 'US', words: ['boston'] },
  { name: 'Austin, TX', country: 'US', words: ['austin'] },
  { name: 'Chicago, IL', country: 'US', words: ['chicago'] },
  { name: 'Denver, CO', country: 'US', words: ['denver'] },
  { name: 'Washington, DC', country: 'US', words: ['washington dc'] },
  { name: 'London, UK', country: 'UK', words: ['london'] },
].map((c) => ({ ...c, words: [...c.words, c.name.toLowerCase()] })); // the full name is always a phrase

export const HOME_CITY_NAMES: readonly string[] = HOME_CITIES.map((c) => c.name);
/** A stored home city is trusted only while it is still in the list; anything else reads as unset. */
export const listedHomeCity = (c: string | null | undefined): string | null => (c != null && HOME_CITY_NAMES.includes(c) ? c : null);

type Kind = 'none' | 'us' | 'otherUs' | 'level' | 'place' | 'unknown';
interface Seg {
  lo: number;
  hi: number | null;
  cur: string;
  hourly: boolean;
  label: string | null;
  kind: Kind;
  /** "Up to $300K": a ceiling with no floor (lo holds it). */
  upTo: boolean;
}

export const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PHRASES = HOME_CITIES.flatMap((c) => c.words).map(escapeRegExp).join('|');
const JOIN = String.raw`\s*(?:/|,|&|\bor\b|\band\b)\s*`;
const JOIN_RE = new RegExp(JOIN, 'i');
const CITY_LIST = new RegExp(`^(?:${PHRASES})(?:${JOIN}(?:${PHRASES}))*$`, 'i');
const US_WIDE = /^(?:us|u\.s\.|usa|united states)(?:\s+(?:base\s+)?(?:salary|pay|base)(?:\s+range)?)?$/i;
const OTHER_US = /^(?:all\s+)?(?:other|rest of(?: the)?|remaining)\s+(?:us|u\.s\.|usa|united states)(?:\s+(?:locations?|cities))?$/i;
const LEVEL = /^(?:(?:level|lvl|grade)\s*\d+|(?:l|ic|p|e)\d+)$/i;
const NEUTRAL = /^(?:base|base salary|salary|salary range|pay|pay range|compensation|annual salary|annual base salary)$/i;

// Either end may drop its sign ("$190-230K"); the first needs a sign or a code ("USD 150000-180000"), checked in segment(). `US$` is dollars.
const amt = () => String.raw`(?:(USD|GBP|EUR)\s*|US(?=\$))?([$£€])?\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(\s?[kK])?`;
const AMT = amt();
const UNIT = String.raw`(?:\s*/\s*(yr|year|hr|hour))?`;
const CODE = String.raw`(?:\s*(USD|GBP|EUR))?`;
const RANGE = `${AMT}${UNIT}${CODE}(?:\\s*(?:-|–|—|to)\\s*${AMT}${UNIT}${CODE})?`;
const PERIOD = String.raw`(?:\s*(?:per year|a year|yearly|annually|per annum|annual|base salary|base|salary|(per hour|an hour|hourly)))?`;
const ADDON = String.raw`(?:\s*(?:,\s*)?(?:plus|\+|and|with)\s+(?:(?:a|an|pre-IPO|eligibility for|annual|performance)\s+)*(?:equity|stock|options|bonus|benefits|commission)(?:\s+(?:package|options))?)*`;
const SEG = new RegExp(`^(?:([^:$£€]+):\\s*)?${RANGE}${PERIOD}(?:\\s*\\(([^()]*)\\))?(?:\\s*\\(([^()]*)\\))?${ADDON}(?:\\s+([A-Za-z][A-Za-z .,/&]*))??\\s*[.]?$`, 'i');

const CUR: Record<string, string> = { $: '$', '£': '£', '€': '€', USD: '$', GBP: '£', EUR: '€' };
const num = (s: string) => Number(s.replace(/,/g, ''));

function kind(label: string | null): Kind {
  if (!label || NEUTRAL.test(label)) return 'none';
  if (US_WIDE.test(label)) return 'us';
  if (OTHER_US.test(label)) return 'otherUs';
  if (LEVEL.test(label)) return 'level';
  if (CITY_LIST.test(label)) return 'place';
  return 'unknown';
}

/** One segment read whole, or null. */
function segment(s: string): Seg | null {
  const t = s.trim();
  const um = /^((?:[^:$£€]+:\s*)?)up\s*to\s+/i.exec(t);
  const m = (um ? um[1] + t.slice(um[0].length) : t).match(SEG);
  if (!m) return null;
  const [, pre, c1, s1, n1, k1, u1, d1, c2, s2, n2, k2, u2, d2, hourWord, p1, p2, tail] = m;
  if (!c1 && !s1) return null; // a bare number is no salary
  if (um && n2) return null; // "up to" takes one amount
  if (pre && tail) return null; // two labels
  if (tail && kind(tail.trim()) === 'none') return null; // a trailing "base" or "salary" is no place label
  const codes = [c1, d1, c2, d2].filter(Boolean);
  const cur = CUR[s1 ?? c1];
  if (codes.some((c) => CUR[c] !== cur) || (s2 && CUR[s2] !== cur)) return null;
  const units = [u1, u2].filter(Boolean).map((u) => (/^h/i.test(u) ? 'hr' : 'yr'));
  const hourly = units.includes('hr') || !!hourWord;
  if (hourly && units.includes('yr')) return null;
  let lo = num(n1) * (k1 ? 1000 : 1);
  const hi = n2 ? num(n2) * (k2 ? 1000 : 1) : null;
  if (hi !== null && !k1 && k2 && lo < 1000) lo *= 1000; // "$190-230K"
  const bad = (v: number) => (hourly ? v >= 1000 : v < 10000 || Math.round(v / 1000) >= 1000);
  if (bad(lo) || (hi !== null && (bad(hi) || hi < lo))) return null;
  const same = (a: number, b: number) => (hourly ? a === b : Math.round(a / 1000) === Math.round(b / 1000)); // $1K rounding would zero every hourly amount
  // A parenthesis holding an amount must restate this range; another one is the label.
  let label = pre?.trim() || tail?.trim() || null;
  for (const p of [p1, p2].filter((x) => x !== undefined)) {
    if (/[$£€]\s?\d/.test(p)) {
      const r = segment(p);
      if (!r || r.label || r.cur !== cur || r.hourly !== hourly || !same(r.lo, lo) || !same(r.hi ?? 0, hi ?? 0)) return null;
    } else if (label) return null; // two labels
    else label = p.trim();
  }
  return { lo, hi, cur, hourly, label, kind: kind(label), upTo: !!um };
}

const money = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(2));
const k = (r: Seg, v: number) => `${r.cur}${Math.round(v / 1000)}K`;
function fmt(r: Seg, both: boolean): string {
  if (r.upTo) return r.hourly ? `Up to ${r.cur}${money(r.lo)}/hr` : `Up to ${k(r, r.lo)}/yr`;
  if (r.hourly) return r.hi === null ? `${r.cur}${money(r.lo)}/hr` : `${r.cur}${money(r.lo)}/hr - ${r.cur}${money(r.hi)}/hr`;
  if (r.hi === null) return `${k(r, r.lo)}/yr`;
  return both ? `${k(r, r.lo)}/yr - ${k(r, r.hi)}/yr` : `${k(r, r.lo)} - ${k(r, r.hi)}/yr`;
}

const names = (label: string, city: HomeCity) =>
  label.toLowerCase().split(JOIN_RE).some((part) => city.words.includes(part))
  || city.words.some((w) => w.includes(',') && label.toLowerCase().includes(w));

/** What the card shows: `seg` is the segment shown (null for "Varies by location"), `text` the line. */
type Shown = { seg: Seg | null; text: string };

function band(rs: Seg[], homeCity: string | null): Shown {
  const city = HOME_CITIES.find((c) => c.name === homeCity);
  const varies: Shown = { seg: null, text: copy.variesByLocation };
  if (!city) return varies;
  const named = rs.filter((r) => r.kind === 'place' && names(r.label ?? '', city)); // a 'place' always has its label
  const wide = city.country === 'US' ? rs.filter((r) => r.kind === 'otherUs' || r.kind === 'us' || r.kind === 'none') : [];
  const b = named.length === 1 ? named[0] : named.length === 0 && wide.length === 1 ? wide[0] : null;
  return b ? { seg: b, text: `${fmt(b, false)}${b.label ? ` (${b.label})` : ''}` } : varies;
}

const MAX_POSTED = 500;
/** The posted text's segments when every one reads whole (and none is of an unknown label), else null. */
function readAll(posted: string): Seg[] | null {
  if (posted.length > MAX_POSTED) return null; // bounds the regex work on a hostile text
  const parts = posted.split(/\s*(?:;|\n|\|)\s*|(?<=\))\s*,\s*(?=(?:USD\s*)?[$£€]\d)|\.\s+(?=[A-Z])/).filter((p) => p.trim());
  const rs = parts.map(segment);
  const read = rs.filter((r): r is Seg => r !== null);
  return read.length && read.length === rs.length && !read.some((r) => r.kind === 'unknown') ? read : null;
}

/** The top end of every segment (`hi ?? lo`) when the whole text reads, else null; null too when the segments differ in currency. */
export function postedTops(posted: string): { tops: number[]; cur: string; hourly: boolean } | null {
  const read = readAll(posted);
  if (!read || read.some((r) => r.cur !== read[0].cur)) return null;
  return { tops: read.map((r) => r.hi ?? r.lo), cur: read[0].cur, hourly: read.some((r) => r.hourly) };
}

/** The one picker behind `shortSalary` and `postedBand`; null when the card shows the posted text as it is. */
function show(posted: string, homeCity: string | null): Shown | null {
  const read = readAll(posted);
  if (!read) return null;
  if (read.length === 1) {
    const [r] = read;
    if (r.kind === 'none' || r.kind === 'level') return { seg: r, text: fmt(r, true) };
    if (r.kind === 'us') return { seg: r, text: `${fmt(r, true)} (US)` };
    return band(read, homeCity);
  }
  if (read.every((r) => r.kind === 'level')) return { seg: read[0], text: `${fmt(read[0], false)} + more` };
  // One unlabeled range beside labeled ones is the general band; two of them say nothing about which applies.
  if (read.filter((r) => r.kind === 'none').length <= 1 && read.every((r) => r.kind === 'place' || r.kind === 'us' || r.kind === 'otherUs' || r.kind === 'none')) return band(read, homeCity);
  return null;
}

export function shortSalary(posted: string | null, homeCity: string | null): string | null {
  if (!posted) return posted;
  return show(posted, homeCity)?.text ?? posted;
}

/** The segment `shortSalary` displays, as annual USD numbers; null when the card shows the raw text or "Varies by location", or the
 * segment is hourly, not in `$`, or "up to". */
export function postedBand(posted: string | null, homeCity: string | null): { low: number; high: number } | null {
  const r = posted ? show(posted, homeCity)?.seg : null;
  return r && r.cur === '$' && !r.hourly && !r.upTo ? { low: Math.round(r.lo), high: Math.round(r.hi ?? r.lo) } : null;
}

/** The line a score prompt gets about pay for the candidate's Home city: the band the card shows, so the score and the card never read
 * different bands. Null with no Home city or no posted salary. */
export function payNote(posted: string | null, homeCity: string | null): string | null {
  const city = listedHomeCity(homeCity);
  if (!city || !posted?.trim()) return null;
  const band = shortSalary(posted, city);
  const shown = band && band !== posted && band !== copy.variesByLocation;
  return shown
    ? `Home city: ${city}. The pay band for it is ${band}. Judge pay against that band, not another band in the posted salary.`
    : `Home city: ${city}. If the posted salary has a band for that city, judge pay against it.`;
}

/** A score read the band for `scored`; the Home city is now `now`. True when the posted salary reads a different band for the two, so the
 * score is out of date; false for a salary with no bands (or one the card cannot read: it names no band to move). */
export const bandMoved = (posted: string | null, scored: string | null, now: string | null): boolean =>
  shortSalary(posted, scored) !== shortSalary(posted, now); // a city outside the list reads as none, as the card does

/** What a stale-label dismissal is stamped with: the profile version and Home city it was made under. A change to either makes it a different key. */
export const staleOkKey = (version: number, homeCity: string | null): string => `${version}|${homeCity ?? ''}`;

/** The one rule for "this score is out of date", for the job summary, the Re-score count and the Re-score run. `city` is the Home city the score
 * recorded (undefined: it recorded none, so it is never stale for a city). A dismissal stamped with the current key silences it; callers keep their own no-profile and archived guards. */
export const scoreStale = (
  score: { version: number | null; city: string | null | undefined; salary: string | null; staleOk: string | null },
  current: { version: number; homeCity: string | null },
): boolean =>
  ((score.version !== null && score.version < current.version) || (score.city !== undefined && bandMoved(score.salary, score.city, current.homeCity))) &&
  score.staleOk !== staleOkKey(current.version, current.homeCity);
