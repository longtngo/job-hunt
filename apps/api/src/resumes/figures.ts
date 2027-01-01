import { numberTokens, QUANTITY, wordAfter } from '@jh/shared';

/** Backlog 248: the figures of a line, a number said in words too. */

/** `token` has the signs and currency around it; `at` and `end` are the number alone. `part`: joined to another, as in "3-5".
 * `unit`: the word after "a", "an", "per", "each", "every" or "/". */
export type Figure = { token: string; after: string; plain: boolean; at: number; end: number; limit: string; part: boolean; unit: string };

/** The most looked back over from a figure: the patterns ending in "$" try every start, which over a whole line is cubic. */
const BACK = 60;
const WORDS = new RegExp(QUANTITY.source, 'gi');
/** A next word that says nothing about the figure. */
const NOISE = new Set('for with a an and or in of on to at the by per each every'.split(' '));
/** A hyphen after a letter or digit joins ("3-5"); it is no minus. */
const SIGNS = /(?:\p{Sc}\s?|[<>~≤≥≈]\s?|[−+]|(?<![\p{L}\p{N}])-|(?<![^\s([])(?<!\p{N}[%+KMB]?\s)–)*$/u;
/** A currency written after its number. */
const AFTER = /^(?:\s?\p{Sc}(?!\s?\p{N}))?/u;
/** A rate. "a" and "an" right after the figure ("$45K a head"), or after its noun before a unit of time ("5 times a week": "35%
 * with a new cache" is none); the rest anywhere in the figure's clause. */
const AN = /^\s*(?:[\p{L}\p{M}'’-]+\s+(?=(?:a|an)\s+(?:second|minute|hour|day|night|week|weekend|month|quarter|year|sprint)(?![\p{L}\p{N}])))?(?:a|an)\s+(\p{L}+)/iu;
const PER = /(?:(?<![\p{L}\p{N}])(?:per|each|every)\s+|\/\s*)(\p{L}+)/iu;
/** Not after an article: "a nightly job" names a thing. */
const ADVERB = /(?<![\p{L}\p{N}-]|(?<!\p{L})(?:a|an|the)\s+)(daily|weekly|monthly|yearly|annually|hourly|quarterly|nightly)(?![\p{L}\p{N}-])/iu;
const ADVERBS: Record<string, string> = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year', annually: 'year', hourly: 'hour', quarterly: 'quarter', nightly: 'night' };
const CLAUSE_END = /[,;]|\.(?![\p{L}\p{N}])/u;
/** The unit said with "per" and the like, the first of them; else the adverb ("5 nightly jobs each day" counts by the day). */
function unitOf(clause: string): string {
  const [said] = [AN, PER]
    .flatMap((re) => { const m = re.exec(clause); return m ? [{ end: m.index + m[0].length, word: m[1].toLowerCase() }] : []; })
    .sort((a, b) => a.end - b.end);
  if (said) return said.word;
  const adverb = ADVERB.exec(clause)?.[1].toLowerCase();
  return adverb ? ADVERBS[adverb] : '';
}
/** A number word joined to another: "a hundred and five". */
const COUNT_BEFORE = new RegExp(String.raw`(?:${QUANTITY.source})\s+(?:and\s+)?$`, 'i');
const COUNT_AFTER = new RegExp(String.raw`^\s+(?:and\s+)?(?:${QUANTITY.source})`, 'i');
const LIMIT = /(?<![\p{L}\p{N}])(up to|at least|at most|more than|less than|fewer than|by|to|from|over|under|above|below|about|nearly|almost)\s+$/iu;
/** A figure stands free after these, */
const OPENS = /(?:^|[\s([{"'“‘«])$/u;
/** and not before another number joined to it, an ordinal ending or "-five". */
const GOES_ON = new RegExp(String.raw`^(?:\s?[-–—/×*:~<>=+→]\s?\p{N}|[.,]\p{N}|(?:st|nd|rd|th)(?!\p{L})|-(?:${QUANTITY.source}))`, 'iu');
const JOINED_BEFORE = /(?:[\p{L}\p{N}]-|\p{N}\s?[-–—])$/u;
const JOINED_AFTER = new RegExp(String.raw`^(?:\s?[-–—]\s?\p{N}|-(?:${QUANTITY.source}))`, 'iu');

/** In the order they stand. `plain`: the figure is the text's own characters and stands free, so it can be swapped. */
export function figuresOf(text: string): Figure[] {
  const said = Array.from(text.matchAll(WORDS), (m) => ({ token: m[0], at: m.index, end: m.index + m[0].length }))
    // "No one" counts nobody.
    .filter((f) => !(/^one$/i.test(f.token) && /(?<!\p{L})no[\s-]+$/iu.test(text.slice(Math.max(0, f.at - BACK), f.at))));
  return [...numberTokens(text), ...said].sort((a, b) => a.at - b.at).map(({ token, at, end }, i, all) => {
    const before = text.slice(Math.max(0, at - BACK), at);
    const sign = SIGNS.exec(before)![0];
    const suffix = AFTER.exec(text.slice(end))![0];
    const rest = text.slice(end + suffix.length);
    const after = wordAfter(text, end + suffix.length);
    const counted = !/\d/.test(token) && (COUNT_BEFORE.test(before) || COUNT_AFTER.test(rest));
    return {
      token: sign + token + suffix,
      after: NOISE.has(after) ? '' : after,
      plain: !token.includes('→') && !sign && !suffix && !counted && OPENS.test(before) && !GOES_ON.test(rest),
      at,
      end,
      limit: LIMIT.exec(before.slice(0, before.length - sign.length))?.[1].toLowerCase() ?? '',
      part: counted || JOINED_BEFORE.test(before) || JOINED_AFTER.test(rest),
      // Its clause stops at the next figure.
      unit: unitOf(text.slice(end + suffix.length, all[i + 1]?.at).split(CLAUSE_END)[0]),
    };
  });
}

export const low = (s: string) => s.toLowerCase();
/** What makes two figures one: its signs and its unit too. */
export const key = (f: Figure) => `${low(f.token)}/${f.unit}`;
/** `f`'s next word still comes within three words of `t`, a figure of `text`. */
export const follows = (text: string, t: Figure, f: Figure) =>
  !f.after || (text.slice(t.end).match(/[\p{L}\p{M}]+/gu) ?? []).slice(0, 3).some((w) => low(w) === f.after);

/** The figures of `old` that `text` did not keep with their word, and those of `text` that are left over. */
export function unkept(old: Figure[], text: string) {
  const fresh = figuresOf(text);
  // Those with a word go first: one without takes any.
  const gone = [...old].sort((a, b) => Number(!a.after) - Number(!b.after)).filter((f) => {
    const i = fresh.findIndex((t) => key(t) === key(f) && follows(text, t, f));
    if (i >= 0) fresh.splice(i, 1);
    return i < 0;
  });
  return { gone, fresh };
}

export function sameFigures(old: string, text: string): boolean {
  const { gone, fresh } = unkept(figuresOf(old), text);
  return !gone.length && !fresh.length;
}

const limited = (f: Figure) => `${f.limit} ${low(f.token)}`;
/** The figures of `text` that `old` has behind another limiting word ("by 40%" -> "to 40%"), as to be asked. Typed text too. */
export function newLimits(old: string, text: string): string[] {
  const was = figuresOf(old);
  const left = was.map(limited);
  return figuresOf(text).flatMap((t) => {
    const i = left.indexOf(limited(t));
    if (i >= 0) left.splice(i, 1);
    if (i >= 0 || !was.some((f) => low(f.token) === low(t.token))) return [];
    return [t.limit ? `${t.limit} ${t.token}` : t.token];
  });
}
