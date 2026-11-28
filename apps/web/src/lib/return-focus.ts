import { useRef } from 'react';

/** Focus left on nothing: the body, or the panel itself, where Radix's focus trap puts it when the focused control goes away. */
export const focusLost = (near: Element | null) => { const a = document.activeElement; return !a || a === document.body || a === near?.closest('[role="dialog"]'); };

const panel = () => document.querySelector('[role="tabpanel"][data-state="active"]');

/** Focus for when the control the user acted from is gone: that job's card where it now is, else the page's resting place (the Inbox
 * heading, the phone Board's picked column). preventScroll on the resting place: the user did not ask to go there. */
export function focusFallback(jobId?: string | null) {
  const card = jobId ? panel()?.querySelector<HTMLElement>(`article[data-job-id="${jobId}"]`) : null;
  if (card) card.focus();
  else panel()?.querySelector<HTMLElement>('[data-focus-home]')?.focus({ preventScroll: true });
}

// What had focus when focus went into the toasts: sonner focuses it again once they close (often the heading Archive itself focused).
let beforeToasts: Element | null = null;
document.addEventListener('focusin', (e) => {
  const from = e.relatedTarget instanceof Element ? e.relatedTarget : null;
  if (e.target instanceof Element && e.target.closest('[data-sonner-toaster]') && !from?.closest('[data-sonner-toaster]')) beforeToasts = from;
}, true);

/** Call from a toast's Undo with the undo's promise: once the job is back, focus its card or row (`sel`) without scrolling, unless the
 * user has put focus somewhere since. Not moved: focus on body, on what had it when Undo was pressed, or on what sonner hands it back
 * to. Waits for that hand-back (up to 2 s), so it cannot take focus from the card afterwards. */
export function focusAfterUndo(sel: string, undo: Promise<unknown>) {
  const kept = new Set<Element | null>([null, document.body, document.activeElement, beforeToasts]);
  void undo.then(() => {
    let tries = 40;
    const settle = () => {
      const a = document.activeElement;
      const el = (panel() ?? document).querySelector<HTMLElement>(sel);
      if ((a?.closest('[data-sonner-toaster]') || !el) && --tries > 0) return void setTimeout(settle, 50);
      if (el && (kept.has(a) || a?.closest('[data-sonner-toaster]'))) el.focus({ preventScroll: true });
    };
    settle();
  }, () => undefined);
}

type P = { onOpenAutoFocus?: (e: Event) => void; onCloseAutoFocus?: (e: Event) => void };

/** Radix returns focus to its Trigger; panels and dialogs opened from state have none. Give it back to what had focus on open. */
export function useReturnFocus(p: P) {
  const opener = useRef<{ el: HTMLElement; job: string | null } | null>(null);
  return {
    onOpenAutoFocus: (e: Event) => {
      const a = document.activeElement;
      opener.current = a instanceof HTMLElement && a !== document.body ? { el: a, job: a.closest('[data-job-id]')?.getAttribute('data-job-id') ?? null } : null;
      p.onOpenAutoFocus?.(e);
    },
    onCloseAutoFocus: (e: Event) => {
      p.onCloseAutoFocus?.(e);
      if (e.defaultPrevented) return;
      e.preventDefault();
      const o = opener.current;
      // Focus on a tab selects it: a tab no longer selected (the dialog switched the page; Safari leaves a clicked button unfocused,
      // so the tab is what had focus) is not given it back.
      if (o?.el.isConnected && !o.el.matches('[role="tab"][aria-selected="false"]')) o.el.focus();
      else focusFallback(o?.job);
    },
  };
}
