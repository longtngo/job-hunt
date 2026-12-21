import { safeJson } from '@/lib/utils';

export type AfterMove = 'stay' | 'close' | 'next';
const KEY = 'jh.afterMove';
/** What the panel does after a move: anything not stored as 'close' or 'next' (nothing, bad JSON, storage off) is stay, today's behaviour. */
export function readAfterMove(): AfterMove {
  try { const v = safeJson(localStorage.getItem(KEY)); return v === 'close' || v === 'next' ? v : 'stay'; } catch { return 'stay'; }
}
export function saveAfterMove(v: AfterMove) {
  try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* storage unavailable: the choice does not persist */ }
}

/** The job after `id` in the list on screen it sits in: its row's section in the active tab, in document order, skipping jobs still being read.
 * null: no row on screen (opened from Searches or Activity), or nothing after it. Call before the move starts: it then leaves the section.
 * ponytail: reads the rendered DOM, so only the rows the list draws now count (a filter, a collapsed section). Upgrade path: share the list's order from the view. */
export function nextOnScreen(id: number, reading: (id: number) => boolean): number | null {
  const row = document.querySelector(`[role="tabpanel"][data-state="active"] article[data-job-id="${id}"]`);
  const rows = [...(row?.closest('section')?.querySelectorAll<HTMLElement>('article[data-job-id]') ?? [])];
  return rows.slice(rows.indexOf(row as HTMLElement) + 1).map((r) => Number(r.dataset.jobId)).find((n) => !reading(n)) ?? null;
}
