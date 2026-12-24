import { useSyncExternalStore } from 'react';
import { afterGone, focusFallback, focusLost } from './return-focus';

/** The one breakpoint of the phone layout: a narrow window, or a short one (a phone on its side). */
export const COMPACT = '(width < 840px) or (height < 480px)';
// The two layouts draw different controls, so crossing the limit can remove the one in focus: its counterpart takes it, else the page's
// heading. Read before React redraws; each subscriber asks, and only the first still finds focus on a control.
const keepFocus = () => {
  const a = document.activeElement as HTMLElement | null;
  if (!a || a === document.body) return;
  const { nav } = a.dataset;
  const label = a.getAttribute('aria-label');
  // A desktop tab opens its page on focus: only the current page's button hands over to its own tab, any other to the current tab.
  const twin = () => nav ? document.querySelector<HTMLElement>(`[data-nav="${nav}"]:not([aria-selected="false"])`) ?? document.querySelector<HTMLElement>('[data-nav][aria-selected="true"]')
    : a.hasAttribute('data-search') ? document.querySelector<HTMLElement>('[data-search]')
      : [...document.querySelectorAll<HTMLElement>('[aria-label]')].find((e) => label && e.getAttribute('aria-label') === label);
  afterGone(() => !a.isConnected, () => {
    twin()?.focus();
    if (focusLost(null)) focusFallback();
    if (focusLost(null)) document.querySelector<HTMLElement>('header h1')?.focus();
  }, () => false);
};
const subscribe = (cb: () => void) => {
  const m = window.matchMedia(COMPACT);
  const changed = () => { keepFocus(); cb(); };
  m.addEventListener('change', changed);
  return () => m.removeEventListener('change', changed);
};
export const useCompact = () => useSyncExternalStore(subscribe, () => window.matchMedia(COMPACT).matches);

/** Below 900 px the side panel stands where the app was. */
const PANEL_COVERS = '(max-width: 900px)';
export const usePanelCovers = () => useSyncExternalStore(
  (cb) => { const m = window.matchMedia(PANEL_COVERS); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb); },
  () => window.matchMedia(PANEL_COVERS).matches,
);
