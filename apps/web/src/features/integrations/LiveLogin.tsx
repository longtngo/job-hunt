import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError, api } from '@/api/client';
import { pollFrames, useApplyEnabled } from '@/api/hooks';
import { LiveFrame } from '@/features/live/LiveFrame';
import { CONTROL } from '@/features/profile/SettingRow';

const LAUNCH = 'Chrome is not installed there, or the profile is in use by another window.';
/** Per site: the view's path, the address bar's host and the copy that names it. */
const SITES = {
  linkedin: { name: 'LinkedIn', host: 'linkedin.com', waiting: 'Waiting for a LinkedIn read to finish…', idle: 'Waiting for a LinkedIn read to finish…' },
  greenhouse: { name: 'Greenhouse', host: 'my.greenhouse.io', waiting: 'Waiting for Apply for me to finish…', idle: 'Waiting for the app\'s browser to be free…' },
} as const;

type Ui = { s: 'starting'; waiting?: boolean } | { s: 'open'; jpeg: string; path: string } | { s: 'lost' } | { s: 'closed' } | { s: 'error'; message: string };
type Attempt = { n: number; mode: 'start' | 'reconnect' };

/** POSTs the start; resolves to the error message when the server refused or failed. */
const startView = (V: string) => api('POST', V).then(() => undefined, (e: Error) => e.message);

/**
 * The server's browser (the site's login view) as pulled JPEG frames; clicks, wheel, keys, text and paste go back as ViewInput, one
 * request at a time so typed text keeps its order. A transparent textarea over the frame takes the input, so on a phone
 * a tap opens the keyboard.
 */
export function LiveLogin({ onLoggedIn, site = 'linkedin' }: { onLoggedIn: (name?: string) => void; site?: keyof typeof SITES }) {
  const applyOn = useApplyEnabled();
  const { name: SITE, host, ...text } = SITES[site];
  const waiting = applyOn ? text.waiting : text.idle; // off: the wait is not named Apply for me
  const V = `integrations/${site}/view`;
  const qc = useQueryClient();
  const [ui, setUi] = useState<Ui>({ s: 'starting' });
  const [attempt, setAttempt] = useState<Attempt>({ n: 0, mode: 'start' });
  const done = useRef(onLoggedIn);
  done.current = onLoggedIn;
  // One start per attempt, even when StrictMode runs the effect twice.
  const begun = useRef<{ n: number; p: Promise<string | undefined> }>(undefined);
  // True while this window holds a live view: only then does unmount close it (never another window's view).
  const mine = useRef(false);
  // The view this window started (from its first frame): frames of any other view are never shown or driven.
  const viewId = useRef<string>(undefined);
  const closing = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Set once this window has really unmounted (after StrictMode's dev remount would have cancelled it).
  const gone = useRef(false);

  useEffect(() => {
    const ac = new AbortController();
    // Every start, from the start path or a Reconnect: one that answers OK owns the view the server reserved, even if this
    // window is unmounting (Cancel while "Starting…"). The unmount closes it, or, if the unmount already passed (its
    // DELETE, if any, was for an earlier view), it is closed here. Never before the start answers, when a DELETE could
    // close another window's view.
    const start = () => {
      viewId.current = undefined;
      const q = startView(V);
      void q.then((err) => {
        if (err !== undefined) return;
        mine.current = true;
        if (gone.current) void api('DELETE', V).catch(() => undefined);
      });
      return q;
    };
    // Reconnect resumes only this window's view while it has not closed (lost before its first frame, the id is
    // unknown: the live view is then taken as ours, which it was a moment ago); anything else (none, closed, another
    // window's view) goes to a start, which the API refuses with 409 while another view is live.
    const probe = () => pollFrames(0, undefined, `${V}/frame`).then(
      (f) => (f && f.viewId === (viewId.current ?? f.viewId) && f.state !== 'closed' ? undefined : start()),
      (e) => { if (e instanceof ApiError && e.status === 404) return start(); throw e; },
    );
    if (begun.current?.n !== attempt.n) begun.current = { n: attempt.n, p: attempt.mode === 'start' ? start() : probe() };
    const p = begun.current.p;
    void (async () => {
      let err: string | undefined;
      try { err = await p; } catch { if (!ac.signal.aborted) setUi({ s: 'lost' }); return; }
      if (ac.signal.aborted) return;
      mine.current = err === undefined;
      if (err !== undefined) return setUi({ s: 'error', message: err });
      let after = 0; // answered at once: every view has seq >= 1
      while (!ac.signal.aborted) {
        let f;
        try { f = await pollFrames(after, ac.signal, `${V}/frame`); } catch { if (!ac.signal.aborted) setUi({ s: 'lost' }); return; }
        if (ac.signal.aborted) return;
        if (f) {
          after = f.seq;
          viewId.current ??= f.viewId;
          if (f.viewId !== viewId.current) { mine.current = false; return setUi({ s: 'closed' }); } // ours ended, another began
          if (f.state === 'logged-in') {
            mine.current = false;
            void qc.invalidateQueries({ queryKey: ['integrations'] });
            void qc.invalidateQueries({ queryKey: ['profile'] });
            return done.current(f.name);
          }
          if (f.state === 'closed') {
            mine.current = false;
            return setUi(f.reason === 'launch-failed' ? { s: 'error', message: LAUNCH } : { s: 'closed' });
          }
          setUi(f.state === 'open' && f.jpeg ? { s: 'open', jpeg: f.jpeg, path: f.path ?? '' } : { s: 'starting', waiting: f.waiting });
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    })();
    return () => ac.abort();
  }, [attempt, qc, V]);

  // Close the view on unmount (Cancel, Back, Skip). Deferred a tick so StrictMode's dev remount cancels it.
  useEffect(() => {
    clearTimeout(closing.current);
    return () => { closing.current = setTimeout(() => { gone.current = true; if (mine.current) void api('DELETE', V).catch(() => undefined); }); };
  }, []);

  // A reload or closed tab never unmounts: close the view as the page goes away, or it holds the site's browser until the
  // server's no-poll limit. keepalive lets the request outlive the page.
  useEffect(() => {
    const bye = () => { if (mine.current) void fetch(new URL(`/api/${V}`, window.location.origin), { method: 'DELETE', keepalive: true, headers: { 'x-job-hunt': '1' } }).catch(() => undefined); };
    window.addEventListener('pagehide', bye);
    return () => window.removeEventListener('pagehide', bye);
  }, []);

  const again = (mode: Attempt['mode']) => { setUi({ s: 'starting' }); setAttempt((a) => ({ n: a.n + 1, mode })); };

  return (
    <LiveFrame
      jpeg={ui.s === 'open' ? ui.jpeg : null} path={ui.s === 'open' ? ui.path : ''} enabled={ui.s === 'open'}
      host={host} imgAlt={`${SITE} page in the app's browser`} inputLabel={`${SITE} page: click and type here`}
      inputPath={`${V}/input`} toolbar={{ backLabel: `Previous ${SITE} page`, reloadLabel: `Reload ${SITE} page` }}
      placeholder={
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-sm text-muted-foreground">
        {ui.s === 'starting' && <><Skeleton className="h-3 w-3/5" />{ui.waiting ? waiting : `Starting the app's ${SITE} browser…`}</>}
        {ui.s === 'lost' && (
          <>
            <b className="text-foreground">Connection to the browser was lost.</b>
            <span>What you typed so far is kept in the browser.</span>
            <Button variant="outline" className={CONTROL} onClick={() => again('reconnect')}>Reconnect</Button>
          </>
        )}
        {ui.s === 'closed' && (
          <>
            <b className="text-foreground">The {SITE} browser closed.</b>
            <Button variant="outline" className={CONTROL} onClick={() => again('start')}>Start again</Button>
          </>
        )}
        {ui.s === 'error' && (
          <>
            <b className="text-lo">Couldn't start the {SITE} browser on the server.</b>
            <span>{ui.message}</span>
            <Button variant="outline" className={CONTROL} onClick={() => again('start')}>Try again</Button>
          </>
        )}
      </div>
      }
    />
  );
}
