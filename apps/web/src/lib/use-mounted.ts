import { useEffect, useRef } from 'react';

/** Whether the component is still mounted, for a save that settles after it left (its inline error is gone, so a toast tells). StrictMode
 * mounts, unmounts and re-mounts effects in dev, so the flag is set back to true on every mount. */
export function useMounted() {
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return mounted;
}
