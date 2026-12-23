import { useLayoutEffect, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { safeJson } from './utils';

/** The list beside the open job: its limits, and what the job keeps (ui-spec.md, Panels). */
export const LIST_MIN = 280, LIST_MAX = 640, JOB_KEEPS = 480;
/** Under this the job beside the list is a strip: the list steps aside while the chat takes that much. */
const JOB_USABLE = 360;
const KEY = 'jh.widths';
const read = (): number | null => {
  try {
    const n = (safeJson(localStorage.getItem(KEY)) as { list?: unknown } | null)?.list;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
  } catch { return null; }
};

/** The list's width and the divider that sets it. A width set here is remembered in this browser; a row too small for it narrows the list
 * without forgetting it. `row`: give it to the element that holds the list and the job. */
export function useListWidth() {
  const [stored, setStored] = useState(read);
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
  const max = Math.max(LIST_MIN, Math.min(LIST_MAX, space - JOB_KEEPS));
  const fit = (v: number) => Math.round(Math.max(LIST_MIN, Math.min(max, v)));
  // The normal width grows with larger text, within the same limits.
  const text = (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16;
  const width = fit(stored ?? (window.innerWidth <= 1180 ? 330 : 400) * text);
  const set = (v: number | null) => {
    const next = v === null ? null : fit(v);
    setStored(next);
    try { localStorage.setItem(KEY, JSON.stringify(next === null ? {} : { list: next })); } catch { /* storage unavailable: the width does not persist */ }
  };
  // Widest, or back to the normal width.
  const flip = () => set(stored === null ? max : null);
  const handle = {
    role: 'separator', tabIndex: 0, 'aria-orientation': 'vertical' as const, 'aria-label': 'Resize the list', title: 'Drag to resize. Double-click for widest or normal.',
    'aria-valuenow': width, 'aria-valuemin': LIST_MIN, 'aria-valuemax': max, 'aria-valuetext': `${width} pixels wide`,
    onDoubleClick: flip,
    onKeyDown: (e: KeyboardEvent) => {
      const step = e.shiftKey ? 64 : 16;
      const to = e.key === 'ArrowRight' ? width + step : e.key === 'ArrowLeft' ? width - step : e.key === 'Home' ? LIST_MIN : e.key === 'End' ? max : null;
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
        set(width + ev.clientX - x);
      };
      const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    },
  };
  return { row: setRow, width, handle, /** No room for both: the list steps aside for the job. */ tight: space < LIST_MIN + JOB_USABLE };
}
