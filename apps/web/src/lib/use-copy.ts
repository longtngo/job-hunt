import { useCallback, useEffect, useState } from 'react';

/** A copy button's state, for 1.5 s after a press; a second press starts the time again. "copied" only once the clipboard took it. */
export function useCopy() {
  const [last, setLast] = useState<{ state: 'idle' | 'copied' | 'failed' }>({ state: 'idle' });
  useEffect(() => {
    if (last.state === 'idle') return;
    const t = setTimeout(() => setLast({ state: 'idle' }), 1500);
    return () => clearTimeout(t);
  }, [last]);
  // A missing clipboard (plain http) throws here like a refusing one.
  const copy = useCallback(async (text: string) => {
    try { await navigator.clipboard.writeText(text); setLast({ state: 'copied' }); } catch { setLast({ state: 'failed' }); }
  }, []);
  return { state: last.state, copy };
}
