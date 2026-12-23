import { useLayoutEffect, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { safeJson } from './utils';

/** What the divider sets: the list on the left of the open job, or the job on the right of the Board (ui-spec.md, Panels).
 * `keeps`: what the other side keeps. */
export const LIST_MIN = 280, LIST_MAX = 640, JOB_KEEPS = 480;
export const SIDE_MIN = 420, SIDE_MAX = 1100, BOARD_KEEPS = 320;
/** Under this the job beside the list is a strip: the list steps aside while the chat takes that much. */
const JOB_USABLE = 360;
const SIDES = {
  list: { min: LIST_MIN, max: LIST_MAX, keeps: JOB_KEEPS, other: JOB_USABLE, grows: 1, label: 'Resize the list', normal: () => (window.innerWidth <= 1180 ? 330 : 400) },
  job: { min: SIDE_MIN, max: SIDE_MAX, keeps: BOARD_KEEPS, other: BOARD_KEEPS, grows: -1, label: 'Resize the job', normal: () => (window.innerWidth >= 1366 ? 608 : 560) },
} as const;
const KEY = 'jh.widths';
type Stored = { list?: unknown; job?: unknown };
const read = (): Stored => {
  try { return (safeJson(localStorage.getItem(KEY)) as Stored | null) ?? {}; } catch { return {}; }
};

/** The width of the side the divider sets, and the divider. A width set here is remembered in this browser; a row too small for it narrows
 * the side without forgetting it. `row`: give it to the element that holds both. */
export function useSplit(side: keyof typeof SIDES) {
  const { min, keeps, other, grows, label, normal, max: most } = SIDES[side];
  const [all, setAll] = useState(read);
  const n = all[side];
  const stored = typeof n === 'number' && Number.isFinite(n) ? n : null;
  const [row, setRow] = useState<HTMLElement | null>(null);
  const [space, setSpace] = useState(() => window.innerWidth);
  useLayoutEffect(() => {
    if (!row) return;
    const measure = () => setSpace(row.clientWidth || window.innerWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    return () => ro.disconnect();
  }, [row]);
  const max = Math.max(min, Math.min(most, space - keeps));
  const fit = (v: number) => Math.round(Math.max(min, Math.min(max, v)));
  // The normal width grows with larger text, within the same limits.
  const text = (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16;
  const width = fit(stored ?? normal() * text);
  const set = (v: number | null) => {
    const next = { ...all, [side]: v === null ? undefined : fit(v) };
    setAll(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage unavailable: the width does not persist */ }
  };
  // Widest, or back to the normal width.
  const flip = () => set(stored === null ? max : null);
  const handle = {
    role: 'separator', tabIndex: 0, 'aria-orientation': 'vertical' as const, 'aria-label': label, title: 'Drag to resize. Double-click for widest or normal.',
    'aria-valuenow': width, 'aria-valuemin': min, 'aria-valuemax': max, 'aria-valuetext': `${width} pixels wide`,
    onDoubleClick: flip,
    onKeyDown: (e: KeyboardEvent) => {
      const step = (e.shiftKey ? 64 : 16) * grows;
      const to = e.key === 'ArrowRight' ? width + step : e.key === 'ArrowLeft' ? width - step : e.key === 'Home' ? min : e.key === 'End' ? max : null;
      if (to === null && e.key !== 'Enter') return;
      e.preventDefault();
      if (to === null) flip(); else set(to);
    },
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button) return;
      e.preventDefault(); // no text selection while it moves
      const el = e.currentTarget, x = e.clientX;
      el.focus({ preventScroll: true });
      el.setPointerCapture(e.pointerId);
      let moved = false;
      const move = (ev: globalThis.PointerEvent) => {
        if (!moved && Math.abs(ev.clientX - x) < 3) return; // a press alone, or a double click's, sets nothing
        moved = true;
        set(width + (ev.clientX - x) * grows);
      };
      const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    },
  };
  return { row: setRow, width, handle, /** No room for both: the other side steps aside. */ tight: space < min + other };
}
