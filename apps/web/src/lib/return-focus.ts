import { useRef } from 'react';

const panel = () => document.querySelector('[role="tabpanel"][data-state="active"]');

/** Focus for when the control the user acted from is gone: that job's card where it now is, else the page's resting place (the Inbox
 * heading, the phone Board's picked column). preventScroll on the resting place: the user did not ask to go there. */
export function focusFallback(jobId?: string | null) {
  const card = jobId ? panel()?.querySelector<HTMLElement>(`article[data-job-id="${jobId}"]`) : null;
  if (card) card.focus();
  else panel()?.querySelector<HTMLElement>('[data-focus-home]')?.focus({ preventScroll: true });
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
