import { useCallback, useEffect, useRef, useState } from 'react';
import { useHealth } from '@/api/hooks';

type ExtState = 'checking' | 'not-installed' | 'connect' | 'connected' | 'desktop' | 'no-zip' | 'unsupported';
type Reply = { version: string | null; hash: string | null; connected: boolean };

// YYYY.M.N as numbers, or null for anything else (then the hash alone decides).
const parseVersion = (v: string | null | undefined): number[] | null => {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
// True when the app's version is lower than the installed one: a rollback or a dev build, not an update to offer.
const installedIsNewer = (installed: string | null): boolean => {
  const i = parseVersion(installed);
  const a = parseVersion(__EXT_VERSION__);
  if (!i || !a) return false;
  for (let k = 0; k < 3; k += 1) if (i[k] !== a[k]) return i[k]! > a[k]!;
  return false;
};

const ASK_MS = 2000;
const MIN_GAP_MS = 250;

// Chrome (and other Chromium browsers) on a computer. Positive test: anything we cannot read as that is unsupported.
const isChromiumDesktop = () => {
  const ua = (navigator as { userAgentData?: { mobile?: boolean; brands?: { brand: string }[] } }).userAgentData;
  return !!ua && ua.mobile === false && !!ua.brands?.some((b) => /Chromium/.test(b.brand));
};

/** The page side of the extension handshake (design section 4): ask with jh-ext-hello, read the latest jh-ext-here. */
export function useExtension(): { state: ExtState; update: boolean; version: string | null; connect: () => void } {
  const desktop = !!useHealth().data?.shell;
  const [last, setLast] = useState<Reply | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const askedAt = useRef(-Infinity);

  const hello = useCallback(() => {
    const now = Date.now();
    if (now - askedAt.current < MIN_GAP_MS) return;
    askedAt.current = now;
    window.postMessage({ type: 'jh-ext-hello' }, window.location.origin);
  }, []);

  useEffect(() => {
    // Only a message this page sent itself, from its own origin, is an answer (I16).
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: unknown; version?: unknown; hash?: unknown; connected?: unknown } | null;
      if (e.source !== window || e.origin !== window.location.origin || d?.type !== 'jh-ext-here') return;
      setLast({ version: typeof d.version === 'string' ? d.version : null, hash: typeof d.hash === 'string' ? d.hash : null, connected: d.connected === true });
    };
    const onVisible = () => { if (document.visibilityState === 'visible') hello(); };
    window.addEventListener('message', onMessage);
    window.addEventListener('focus', hello);
    document.addEventListener('visibilitychange', onVisible);
    const t = setTimeout(() => setTimedOut(true), ASK_MS);
    hello();
    return () => {
      clearTimeout(t);
      window.removeEventListener('message', onMessage);
      window.removeEventListener('focus', hello);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [hello]);

  const connect = useCallback(() => window.postMessage({ type: 'jh-ext-open' }, window.location.origin), []);
  const noZip = __EXT_HASH__ === null;
  const state: ExtState = desktop ? 'desktop'
    : !isChromiumDesktop() ? 'unsupported'
    : noZip ? 'no-zip'
    : last ? (last.connected ? 'connected' : 'connect')
    : timedOut ? 'not-installed' : 'checking';
  return { state, update: !noZip && !!last && last.hash !== __EXT_HASH__ && !installedIsNewer(last.version), version: last?.version ?? null, connect };
}
