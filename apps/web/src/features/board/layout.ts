import { closestCenter, pointerWithin, type CollisionDetection, type KeyboardCoordinateGetter } from '@dnd-kit/core';
import { readFold, saveFold } from '@/lib/folds';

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

/** The drop targets above the columns. */
const above = (id: unknown) => id === 'done' || id === 'snoozed';

/** A lifted card goes from target to target: left and right along the columns, up to Snooze and Finished, down to the columns again.
 * (dnd-kit's own 25 px a press takes dozens of presses to cross a wide column.) */
export const toTarget: KeyboardCoordinateGetter = (e, { context: { droppableRects, droppableContainers, collisionRect, over } }) => {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.code) || !collisionRect) return undefined;
  e.preventDefault();
  const up = e.code === 'ArrowUp' || (e.code !== 'ArrowDown' && above(over?.id));
  const x = collisionRect.left + collisionRect.width / 2;
  const row = droppableContainers.getEnabled()
    .flatMap((c) => { const r = droppableRects.get(c.id); return r && above(c.id) === up ? [{ id: c.id, r, mid: r.left + r.width / 2 }] : []; })
    .sort((a, b) => a.mid - b.mid);
  // Left and right go from the target the card is on, not from where the card sits in it (it may lie at one end of a wide column).
  const side = e.code === 'ArrowRight' ? 1 : e.code === 'ArrowLeft' ? -1 : 0;
  const on = row.findIndex((t) => t.id === over?.id);
  const next = side && on >= 0 ? row[on + side] : [...row].sort((a, b) => Math.abs(a.mid - x) - Math.abs(b.mid - x))[0];
  if (!next) return undefined;
  const half = collisionRect.height / 2;
  return { x: next.mid - collisionRect.width / 2, y: up ? next.r.top + next.r.height / 2 - half : next.r.top + 40 };
};

const FOLDED = 'jh.boardFolded';

// Columns the user folded or opened by hand, remembered on this device: { [status]: folded }.
export const foldedColumn = (status: string) => readFold(FOLDED, status);
export const saveFolded = (status: string, folded: boolean) => saveFold(FOLDED, status, folded);
