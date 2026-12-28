import { z } from 'zod';

// Calendar days as `YYYY-MM-DD`, worked in UTC so a daylight-saving change never adds or drops a day.
export const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');
/** The UTC midnight of y-m-d; setUTCFullYear, not Date.UTC, which reads years 0-99 as 1900-1999. Out-of-range days roll over. */
const utc = (y: number, m: number, d: number) => {
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  return t;
};
const parts = (iso: string) => iso.split('-').map(Number) as [number, number, number];
// eslint-disable-next-line no-restricted-syntax -- `utc` built a UTC midnight, so this is the day asked for, not a clock reading
const isRealDay = (iso: string) => utc(...parts(iso)).toISOString().slice(0, 10) === iso;

/** The years a date may fall in; a half-typed year such as 0026 is outside them. */
export const MIN_DAY = '2000-01-01';
export const MAX_DAY = '2100-12-31';
/** A real calendar date as `YYYY-MM-DD`, in 2000-2100. */
export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'must be a date as YYYY-MM-DD', abort: true })
  .refine(isRealDay, { message: 'must be a real date', abort: true })
  .refine((d) => d >= MIN_DAY && d <= MAX_DAY, 'must be a date in 2000-2100');

/** The calendar day of `d` in this process's timezone: the browser's on the web, the server's own on the API. */
export const localDay = (d = new Date()) => `${String(d.getFullYear()).padStart(4, '0')}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const addDays = (iso: string, n: number) => {
  const [y, m, d] = parts(iso);
  // eslint-disable-next-line no-restricted-syntax -- `utc` built a UTC midnight, so this is the day asked for, not a clock reading
  return utc(y, m, d + n).toISOString().slice(0, 10);
};

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export const daysBetween = (from: string, to: string) => Math.round((utc(...parts(to)).getTime() - utc(...parts(from)).getTime()) / DAY);

/** Calendar days from the instant `iso` to `now`, in this process's timezone: a move at 22:01 is one day old at 00:01. NaN for an unreadable instant. */
export const daysSince = (iso: string, now = new Date()) => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? NaN : daysBetween(localDay(at), localDay(now));
};
