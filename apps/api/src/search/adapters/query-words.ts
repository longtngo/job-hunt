import type { AdapterCtx } from './types';

// For feeds with no query param: a title must share a whole word with the search's queries.
// Words that name the work mode or place, or are filler, say nothing about the role.
const STOP = new Set(['remote', 'us', 'usa', 'hybrid', 'onsite', 'and', 'or', 'the', 'of', 'in', 'for', 'a', 'an', 'with']);
// A hyphenated word also yields its adjacent non-STOP parts joined, so "Front-end" and "Frontend" meet; STOP first, so "remote-US" adds no word.
const words = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{N}+#-]+/u).flatMap((w) => {
  const parts = w.split('-').filter(Boolean);
  const role = parts.filter((p) => !STOP.has(p));
  return [...parts, ...role.slice(1).map((p, i) => role[i] + p)];
});

/** A title predicate for one run; no usable query word means no filtering, never zero hits. */
export function titleMatcher(ctx: Pick<AdapterCtx, 'queries' | 'ownQuery' | 'titles'>): (title: string) => boolean {
  // Without an own query, ctx.queries is a fallback (titles, work mode, locations): only the titles are role words.
  const src = ctx.ownQuery !== undefined ? ctx.queries : [ctx.titles];
  const q = new Set(src.flatMap(words).filter((w) => !STOP.has(w)));
  return q.size === 0 ? () => true : (title) => words(title).some((w) => q.has(w));
}
