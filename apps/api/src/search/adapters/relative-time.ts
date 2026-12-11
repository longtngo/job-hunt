// Idea 15 task 9: the brief's FIXED table for the relative posted times lane cards render ("Just posted",
// "3 days ago", ...). Unparseable -> null, which passes windowing unfiltered (design: null postedAt is never
// dropped). Positive classification: an unrecognised token is null, never a guessed date.
// ponytail: ceiling - NO consumer today, and the named one is blocked rather than rejected. The design doc pins
// this table to the LinkedIn lane ("LinkedIn lane timestamps are relative ('2 hours ago')"); the 2026-12-10
// re-probe returned CANNOT DETERMINE for it (anonymous 429 -> 999 authwall, and no logged-in rendered HTML exists
// to re-analyze: the 2026-12-07 session captures are `innerText`, not HTML). simplify.jobs cannot be a consumer
// either - it is DO NOT BUILD, and its date vocabulary does not fit: TOKEN is ^-anchored, so only the BARE token
// parses ("3 days ago" does, "Updated · 14 days ago" does not), and `month` is in neither UNITS nor TOKEN
// ("2 months ago" is null either way).
// The trap is that a miss is silent: null postedAt passes windowing unfiltered, so a board whose dates this table
// does not cover yields zero filtering and reads as success. Do not wire it in to give it a consumer. Upgrade
// path: when the LinkedIn adapter lands, strip the card's label first - four of the five 2026-12-07 LinkedIn
// captures render "Posted 1 hour ago", which is null here; only the bare "1 hour ago" inside it parses.
const UNITS: Record<string, number> = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 };
const TOKEN = /^(\d+)\s+(minute|hour|day|week)s?\s+ago$/;

export function parseRelativePosted(text: string, now: Date): Date | null {
  const t = text.trim().toLowerCase();
  // The brief pins these two tokens to `now` (the table row for "1 minute ago" would say now-60s; the pinned
  // token wins). Everything else falls to the unit table or to null.
  if (t === 'just posted' || t === '1 minute ago') return now;
  const m = t.match(TOKEN);
  if (!m) return null;
  const d = new Date(now.getTime() - Number(m[1]) * UNITS[m[2]]);
  return Number.isNaN(d.getTime()) ? null : d; // an overflowing count is unparseable, never a poisoned date
}
