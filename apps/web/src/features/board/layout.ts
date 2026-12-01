import { useSyncExternalStore } from 'react';
import { closestCenter, pointerWithin, type CollisionDetection } from '@dnd-kit/core';
import { Status } from '@jh/shared';
import { safeJson } from '@/lib/utils';

// Tailwind's `sm` breakpoint: below it the board shows one column at a time.
const PHONE = '(width < 640px)';
const subscribe = (cb: () => void) => {
  const m = window.matchMedia(PHONE);
  m.addEventListener('change', cb);
  return () => m.removeEventListener('change', cb);
};
export const usePhone = () => useSyncExternalStore(subscribe, () => window.matchMedia(PHONE).matches);

// On a wide screen an empty column shrinks to a strip, so all eight fit. It stays a strip while a card is dragged, still a drop
// target: opening every strip at once pushed Done, the usual drop, off a 1280 screen, and opening one moves its neighbours.
// A footer (Done with only old jobs hidden) keeps it open so its Show button stays reachable. A phone shows one full column and
// never folds: Column checks that before asking.
export const collapses = ({ count, footer }: { count: number; footer: boolean }) => count === 0 && !footer;

// A drop goes to the column under the pointer, so a narrow strip can take it and the column that opens under it keeps it;
// overlap alone flips between a strip and its wide neighbour. The keyboard has no pointer: the card's centre stands in,
// and off every column (in a gap) the column whose centre is nearest, so each step moves the target only the arrow's way
// (the most-overlapped column jumped back a strip from a gap).
export const collision: CollisionDetection = (a) => {
  if (a.pointerCoordinates) return pointerWithin(a);
  const r = a.collisionRect;
  const hits = pointerWithin({ ...a, pointerCoordinates: { x: r.left + r.width / 2, y: r.top + r.height / 2 } });
  return hits.length ? hits : closestCenter(a);
};

const KEY = 'jh.boardColumn';

// The column a phone shows, remembered for the session; the Inbox when unset, unknown or storage is blocked.
export function phoneColumn(): Status {
  try {
    const s = Status.safeParse(sessionStorage.getItem(KEY));
    if (s.success) return s.data;
  } catch { /* storage unavailable */ }
  return 'ingested';
}

export function savePhoneColumn(s: Status) {
  try { sessionStorage.setItem(KEY, s); } catch { /* storage unavailable: the pick just does not persist */ }
}

const FOLDED = 'jh.boardFolded';

const folds = () => { const m = safeJson(localStorage.getItem(FOLDED)); return m && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, unknown>) : {}; };

// Columns the user folded or opened by hand, remembered on this device: { [status]: folded }. undefined = never touched (the count decides).
export function foldedColumn(status: Status): boolean | undefined {
  try { const v = folds()[status]; return typeof v === 'boolean' ? v : undefined; } catch { return undefined; /* storage unavailable */ }
}

export function saveFolded(status: Status, folded: boolean) {
  try { localStorage.setItem(FOLDED, JSON.stringify({ ...folds(), [status]: folded })); } catch { /* storage unavailable: the fold just does not persist */ }
}
