import { useSyncExternalStore } from 'react';

/** The one breakpoint of the phone layout: a narrow window, or a short one (a phone on its side). */
export const COMPACT = '(width < 840px) or (height < 480px)';
const subscribe = (cb: () => void) => {
  const m = window.matchMedia(COMPACT);
  m.addEventListener('change', cb);
  return () => m.removeEventListener('change', cb);
};
export const useCompact = () => useSyncExternalStore(subscribe, () => window.matchMedia(COMPACT).matches);
