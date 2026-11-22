import { useSyncExternalStore } from 'react';
import { pointerWithin, rectIntersection, type CollisionDetection } from '@dnd-kit/core';
import { Status } from '@jh/shared';

// Tailwind's `sm` breakpoint: below it the board shows one column at a time.
const PHONE = '(width < 640px)';
const subscribe = (cb: () => void) => {
  const m = window.matchMedia(PHONE);
  m.addEventListener('change', cb);
  return () => m.removeEventListener('change', cb);
};
export const usePhone = () => useSyncExternalStore(subscribe, () => window.matchMedia(PHONE).matches);

// On a wide screen an empty column shrinks to a strip, so all eight fit. While a card is dragged every strip that takes drops opens, all
// at the drag's start, so no column moves under the pointer as it travels; an automatic column takes no drop and stays a strip.
// A footer (Done with only old jobs hidden) keeps it open so its Show button stays reachable.
export const collapses = ({ phone, count, footer, dragging, system }: { phone: boolean; count: number; footer: boolean; dragging: boolean; system: boolean }) =>
  !phone && count === 0 && !footer && !(dragging && !system);

// A drop goes to the column under the pointer, so a narrow strip can take it and the column that opens under it keeps it;
// overlap alone flips between a strip and its wide neighbour. The keyboard has no pointer: the card's centre stands in,
// and off every column (still over the Inbox it left) the most-overlapped one, since with nothing over it the keyboard
// sensor scrolls the card's own list instead of moving the card.
export const collision: CollisionDetection = (a) => {
  if (a.pointerCoordinates) return pointerWithin(a);
  const r = a.collisionRect;
  const hits = pointerWithin({ ...a, pointerCoordinates: { x: r.left + r.width / 2, y: r.top + r.height / 2 } });
  return hits.length ? hits : rectIntersection(a);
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
