// Idea 15 task 9: the brief's FIXED table for the relative posted times lane cards render ("Just posted",
// "3 days ago", ...). Unparseable -> null, which passes windowing unfiltered (design: null postedAt is never
// dropped). Positive classification: an unrecognised token is null, never a guessed date.
// Consumer: the LinkedIn adapter (linkedin.ts), which strips the card's "Posted "/"Reposted " label first - this
// table parses only the bare token ("1 hour ago", not "Posted 1 hour ago").
// ponytail: ceiling - simplify.jobs cannot be a consumer: it is DO NOT BUILD, and its date vocabulary does not fit
// (TOKEN is ^-anchored, so "Updated · 14 days ago" is null, and `month` is in neither UNITS nor TOKEN).
// The trap is that a miss is silent: null postedAt passes windowing unfiltered, so a board whose dates this table
// does not cover yields zero filtering and reads as success.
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
