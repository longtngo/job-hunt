import { safeJson } from '@/lib/utils';

export type TimedKey = '1h' | '3h' | '1d' | '3d' | '1w';
/** `forever`: "Until I bring it back", no wake date. */
export type SnoozeKey = TimedKey | 'forever';
const HOUR = 3_600_000;
const CHOICES: { key: TimedKey; label: string; ms: number }[] = [
  { key: '1h', label: '1 hour', ms: HOUR }, { key: '3h', label: '3 hours', ms: 3 * HOUR }, { key: '1d', label: '1 day', ms: 24 * HOUR }, { key: '3d', label: '3 days', ms: 72 * HOUR }, { key: '1w', label: '1 week', ms: 168 * HOUR },
];
const MAX_SNOOZE_MS = 366 * 24 * HOUR; // the server's bound: now < t <= now + 366 days

/** The menu's choices with their wake time, `now` + the value. Call again at the moment of choosing: the time is computed then, not when the menu opened. */
export const snoozeChoices = (now: number) => CHOICES.map(({ key, label, ms }) => ({ key, label, until: new Date(now + ms) }));

/** The wake time for a menu key at `now`; null for `forever` (no wake date). */
export const untilFor = (key: SnoozeKey, now: Date): Date | null => (key === 'forever' ? null : snoozeChoices(now.getTime()).find((c) => c.key === key)!.until);
/** The status body's wake part: a time, or `snoozeForever` for none (the server takes exactly one). */
export const snoozeBody = (until: Date | null): { snoozeUntil: string } | { snoozeForever: true } => (until ? { snoozeUntil: until.toISOString() } : { snoozeForever: true });

/** "1 hour", "3 days": the words for a key. */
export const snoozeLabel = (key: TimedKey) => CHOICES.find((c) => c.key === key)!.label;

const LAST = 'jh.snoozeLast';
/** The last choice, repeated by the main part. Anything not one of the five keys (nothing stored, bad JSON, storage off) is 1 day. */
export function readLast(): TimedKey {
  try { const v = safeJson(localStorage.getItem(LAST)); return CHOICES.find((c) => c.key === v)?.key ?? '1d'; } catch { return '1d'; }
}
/** "Until I bring it back" is never saved: a quick tap on the main part must not hide a job with no date. */
export function saveLast(key: SnoozeKey) {
  if (key === 'forever') return;
  try { localStorage.setItem(LAST, JSON.stringify(key)); } catch { /* storage unavailable: the main part keeps its old choice */ }
}

const t = (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
/** "Thu 6:42 PM", beside each choice; "Thu, Dec 24 6:42 PM" from 6 days out, a day before the bare weekday would read as today. */
export const shortWake = (d: Date, now: number) => d.getTime() - now >= 144 * HOUR
  ? `${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} ${t(d)}`
  : `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${t(d)}`;
/** "Thu, Dec 17, 6:42 PM", the form every wake time takes in a sentence. */
export const fullWake = (d: Date) => `${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}, ${t(d)}`;
/** "in 5 min" under an hour, "in 5 h" under 2 days, else "in 3 d": always rounded down, so it never promises more time than there is. */
export function inHowLong(d: Date, now: number) {
  const ms = d.getTime() - now;
  if (ms < HOUR) return `in ${Math.max(1, Math.floor(ms / 60_000))} min`;
  return ms < 48 * HOUR ? `in ${Math.floor(ms / HOUR)} h` : `in ${Math.floor(ms / (24 * HOUR))} d`;
}

/** The Specify dialog's error for a picked time, or null. Positive: only a valid time inside (now, now + 366 days] passes. */
export function wakeError(d: Date, now: number): string | null {
  const ms = d.getTime();
  if (Number.isNaN(ms)) return 'Not a valid time.';
  if (ms <= now) return 'Pick a time after now.';
  return ms > now + MAX_SNOOZE_MS ? 'Pick a time within a year.' : null;
}
