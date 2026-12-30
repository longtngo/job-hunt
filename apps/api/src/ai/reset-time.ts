/// <reference lib="es2022.intl" />

/** The slack over the minute the message names: its clock can be a minute off, and the reset itself lands on the minute. */
const SLACK_MS = 2 * 60 * 1000;
/** Never later than this from now. The message can be misread, or arrive just after the reset and name the next day. */
const CAP_MS = 6 * 60 * 60 * 1000;
/** What an unreadable message costs: an hour, so a try still happens and the app is never stranded. Also what a reset more than 23 hours
 * away costs: that clock has just passed, so the message is most likely about the reset behind us, not tomorrow's. */
const FALLBACK_MS = 60 * 60 * 1000;

const RESETS = /resets/i;
/** A month name beside the day ("resets Jan 2, 3pm"): the limit is days away, so every try can open a page. */
const MONTH = /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)\.? \d/i;
/** "12am", "3:30pm", "12 PM". Case does not matter; 12am is 0:00 and 12pm is 12:00. */
const CLOCK = /(\d{1,2})(?::(\d{1,2}))?\s*([ap])\.?\s*m\.?/i;
/** The zone the clock belongs to, in the message's own parentheses. */
const ZONE = /\(([^)]+)\)/;

/**
 * When the app may try Claude again after a usage-limit pause, in epoch milliseconds. Pure, and never throws: anything it cannot
 * read costs an hour rather than the app.
 *
 * The wait is the minutes from the clock the zone shows now to the clock the message names, wrapping past midnight, plus the slack.
 * It reads the present hour and minute with `Intl.DateTimeFormat` and does no date arithmetic, so on the two days a year the clocks
 * move it is an hour off (late going forward, early going back); an early try only costs a page, and the next one is right.
 */
export function retryAt(message: string, now: number): number {
  const rest = RESETS.exec(message);
  if (!rest) return now + FALLBACK_MS;
  const after = message.slice(rest.index + rest[0].length);
  if (MONTH.test(after)) return now + CAP_MS;
  const clock = CLOCK.exec(after);
  const zone = ZONE.exec(after);
  if (!clock || !zone) return now + FALLBACK_MS;
  const hourDigit = Number(clock[1]);
  const minute = clock[2] === undefined ? 0 : Number(clock[2]);
  if (hourDigit < 1 || hourDigit > 12 || minute > 59) return now + FALLBACK_MS; // "13pm", "5:75pm"
  const target = (hourDigit % 12 + (clock[3].toLowerCase() === 'p' ? 12 : 0)) * 60 + minute;
  let present: number;
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone[1].trim(), hour: 'numeric', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(now));
    const h = parts.find((p) => p.type === 'hour')?.value;
    const m = parts.find((p) => p.type === 'minute')?.value;
    if (h === undefined || m === undefined) return now + FALLBACK_MS;
    present = Number(h) * 60 + Number(m);
  } catch {
    return now + FALLBACK_MS; // a zone Intl does not know throws
  }
  const wait = (target - present + 1440) % 1440;
  if (wait > 23 * 60) return now + FALLBACK_MS;
  return Math.min(now + wait * 60_000 + SLACK_MS, now + CAP_MS);
}
