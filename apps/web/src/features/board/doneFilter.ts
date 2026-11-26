import { daysSince, type JobSummary } from '@jh/shared';

const KEY = 'jh.doneHideDays';

// Days after which a finished job is hidden from Done. Positive integer in localStorage, else 7.
export function doneHideDays(): number {
  try {
    const raw = localStorage.getItem(KEY);
    return raw != null && /^[1-9]\d*$/.test(raw) ? Number(raw) : 7;
  } catch {
    return 7;
  }
}

// "More than N days ago" in calendar days, as the card counts them: exactly N stays visible. An unparseable date compares false, so the job stays visible.
export const isOld = (j: JobSummary, now: number, days: number) => daysSince(j.statusChangedAt, new Date(now)) > days;

export const visibleDone = (jobs: JobSummary[], now: number, days: number, showOld: boolean) =>
  showOld ? jobs : jobs.filter((j) => !isOld(j, now, days));
