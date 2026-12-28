import { useCallback, useEffect, useState } from 'react';

/** A copy button's state, for `ms` after a press; a second press starts the time again. "copied" only once the clipboard took it.
 * `reset` drops it at once, so what announces it can say it again. */
export function useCopy(ms = 1500) {
  const [last, setLast] = useState<{ state: 'idle' | 'copied' | 'failed' }>({ state: 'idle' });
  useEffect(() => {
    if (last.state === 'idle') return;
    const t = setTimeout(() => setLast({ state: 'idle' }), ms);
    return () => clearTimeout(t);
  }, [last, ms]);
  // A missing clipboard (plain http) throws here like a refusing one.
  const copy = useCallback(async (text: string) => {
    try { await navigator.clipboard.writeText(text); setLast({ state: 'copied' }); } catch { setLast({ state: 'failed' }); }
  }, []);
  const reset = useCallback(() => setLast({ state: 'idle' }), []);
  return { state: last.state, copy, reset };
}
