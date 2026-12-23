import { safeJson } from '@/lib/utils';

export type AfterMove = 'stay' | 'close' | 'next';
const KEY = 'jh.afterMove';
/** What happens after a move: anything not stored as 'stay' or 'close' (nothing, bad JSON, storage off) is the next job. */
export function readAfterMove(): AfterMove {
  try { const v = safeJson(localStorage.getItem(KEY)); return v === 'close' || v === 'stay' ? v : 'next'; } catch { return 'next'; }
}
export function saveAfterMove(v: AfterMove) {
  try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* storage unavailable: the choice does not persist */ }
}

/** The job after `id` in the list on screen it sits in, else the one before it: its row's section in the active tab, in document order,
 * skipping jobs still being read. null: no row on screen (opened from the Board), or no other. Call before the move starts: it then leaves
 * the section.
 * ponytail: reads the rendered DOM, so only the rows the list draws now count (a filter, a collapsed section). Upgrade path: share the list's order from the view. */
export function nextOnScreen(id: number, reading: (id: number) => boolean): number | null {
  const row = document.querySelector(`[role="tabpanel"][data-state="active"] article[data-job-id="${id}"]`);
  const rows = [...(row?.closest('section')?.querySelectorAll<HTMLElement>('article[data-job-id]') ?? [])];
  if (!row) return null;
  const i = rows.indexOf(row as HTMLElement);
  return [...rows.slice(i + 1), ...rows.slice(0, i).reverse()].map((r) => Number(r.dataset.jobId)).find((n) => !reading(n)) ?? null;
}
