import { safeJson } from '@/lib/utils';

const KEY = 'jh.searchRunDays';
export const RUN_DAYS = [3, 7, 14, 30] as const;
/** null: every run. */
export type RunDays = (typeof RUN_DAYS)[number] | null;
/** The run window setting: anything not stored as one of the choices (nothing, bad JSON, storage off) is 7 days. */
export function readRunDays(): RunDays {
  try { const v = safeJson(localStorage.getItem(KEY)); return v === 'all' ? null : RUN_DAYS.find((d) => d === v) ?? 7; } catch { return 7; }
}
export function saveRunDays(v: RunDays) {
  try { localStorage.setItem(KEY, JSON.stringify(v ?? 'all')); } catch { /* storage unavailable: the choice does not persist */ }
}
