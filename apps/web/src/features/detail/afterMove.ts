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

/** The jobs in the section of `id`'s row on screen, in order: the Board's column. Empty with no row on screen.
 * ponytail: reads the rendered DOM; the Inbox passes its list instead. */
export function columnOf(id: number): number[] {
  const row = document.querySelector(`[role="tabpanel"][data-state="active"] article[data-job-id="${id}"]`);
  return [...(row?.closest('section')?.querySelectorAll<HTMLElement>('article[data-job-id]') ?? [])].map((r) => Number(r.dataset.jobId));
}

/** What a decision on job `id` does in the list `ids`: stay on it, open another, or close with `focus` on a row (null: no other). The job
 * beside it is the following one, else the one before. Archive closes under Stay too. */
export function decision(ids: readonly number[], id: number, setting: AfterMove, archiving = false): { to: 'stay' } | { to: 'open'; id: number } | { to: 'close'; focus: number | null } {
  if (setting === 'stay' && !archiving) return { to: 'stay' };
  const i = ids.indexOf(id);
  const beside = i < 0 ? null : (ids[i + 1] ?? ids[i - 1] ?? null);
  if (setting === 'next') return beside === null ? { to: 'close', focus: null } : { to: 'open', id: beside };
  return { to: 'close', focus: beside };
}

/** "After you decide on a job" for the bar, the menu, a row, Archive and each Undo. Ask before the move starts: it then leaves the list.
 * `still()` marks where the person is and says later whether they are still there: a late answer moves nobody who has gone on. `go` is
 * for the answer to the move; `reopen`, pressed with Undo, gives what to run when the Undo is answered. None under Stay. */
export function afterMove({ ids, id, archiving, still, open, close, back }: {
  ids: readonly number[]; id: number; archiving?: boolean; still: () => () => boolean;
  open: (id: number) => void; close: (focus: number | null) => void; back: (id: number) => void;
}) {
  const setting = readAfterMove();
  const then = decision(ids, id, setting, archiving);
  const held = still();
  const reopen = () => {
    const here = still();
    return () => {
      if (!here()) return;
      // Sonner hands focus back to the page behind when the panel takes it from the Undo button, so it goes before the panel opens.
      const a = document.activeElement;
      if (a instanceof HTMLElement && a.closest('[data-sonner-toaster]')) a.blur();
      back(id);
    };
  };
  return {
    go: () => { if (!held() || then.to === 'stay') return; if (then.to === 'open') open(then.id); else close(then.focus); },
    reopen: setting === 'stay' ? undefined : reopen,
  };
}
export type AfterActs = Pick<ReturnType<typeof afterMove>, 'go' | 'reopen'>;
