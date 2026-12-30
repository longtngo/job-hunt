import { useLayoutEffect, useRef, type FocusEvent, type SyntheticEvent } from 'react';
import { afterGone } from '@/lib/return-focus';

/** When the control last used in a list goes away (a row passed, moved or woken; a button with nothing left to do) and nothing else took
 * focus: to the row now in its place, else the list's heading. One rule for every way a row can leave. */
export function useKeptFocus() {
  const root = useRef<HTMLDivElement>(null);
  const held = useRef<{ el: Element; job?: string; at: number } | null>(null);
  const rows = () => [...(root.current?.querySelectorAll<HTMLElement>('article[data-job-id]') ?? [])];
  const hold = (e: SyntheticEvent) => {
    // A menu's events come through React's tree too: only what is in the list counts.
    const el = (e.target as Element).closest('button, a, input, textarea'); // a row itself is not held: one that leaves on its own moves nothing
    if (!el || !root.current?.contains(el)) return;
    const row = el.closest<HTMLElement>('article[data-job-id]');
    held.current = { el, job: row?.dataset.jobId, at: row ? rows().indexOf(row) : el.hasAttribute('data-to-row') ? 0 : -1 };
  };
  // Focus let go of on purpose (a press on blank page): a later refetch must not call it back.
  const blur = (e: FocusEvent) => {
    const t = e.target;
    if (!e.relatedTarget) queueMicrotask(() => { if (held.current?.el === t && t.isConnected) held.current = null; });
  };
  useLayoutEffect(() => {
    const h = held.current;
    if (!h || h.el.isConnected) return;
    held.current = null;
    afterGone(() => true, () => {
      const all = rows();
      const to = all.find((r) => r.dataset.jobId === h.job) ?? (h.at < 0 ? undefined : all[Math.min(h.at, all.length - 1)]);
      (to ?? root.current?.querySelector<HTMLElement>('[data-focus-home]'))?.focus({ preventScroll: !to });
      // Start's button can go a render before the rows it started: this first row may be one of them, so it is held too.
      if (to && !h.job) held.current = { el: to, at: h.at };
    }, () => false);
  });
  return { ref: root, onFocusCapture: hold, onClickCapture: hold, onBlurCapture: blur };
}
