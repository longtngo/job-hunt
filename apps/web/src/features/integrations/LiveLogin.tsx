import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, RotateCw } from 'lucide-react';
import { ViewKey, type ViewInput } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError, api } from '@/api/client';
import { pollFrames } from '@/api/hooks';

const W = 1366; // the view page's pixels (the API's viewport)
const H = 900;
const LAUNCH = 'Chrome is not installed there, or the profile is in use by another window.';
const V = 'integrations/linkedin/view';

type Ui = { s: 'starting'; waiting?: boolean } | { s: 'open'; jpeg: string; path: string } | { s: 'lost' } | { s: 'closed' } | { s: 'error'; message: string };
type Attempt = { n: number; mode: 'start' | 'reconnect' };

/** POSTs the start; resolves to the error message when the server refused or failed. */
const startView = () => api('POST', V).then(() => undefined, (e: Error) => e.message);
const lim = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The server's LinkedIn browser as pulled JPEG frames; clicks, wheel, keys, text and paste go back as ViewInput, one
 * request at a time so typed text keeps its order. A transparent textarea over the frame takes the input, so on a phone
 * a tap opens the keyboard.
 */
export function LiveLogin({ onLoggedIn }: { onLoggedIn: (name?: string) => void }) {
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
  const queue = useRef(Promise.resolve());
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
      const q = startView();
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
    const probe = () => pollFrames(0).then(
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
        try { f = await pollFrames(after, ac.signal); } catch { if (!ac.signal.aborted) setUi({ s: 'lost' }); return; }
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
  }, [attempt, qc]);

  // Close the view on unmount (Cancel, Back, Skip). Deferred a tick so StrictMode's dev remount cancels it.
  useEffect(() => {
    clearTimeout(closing.current);
    return () => { closing.current = setTimeout(() => { gone.current = true; if (mine.current) void api('DELETE', V).catch(() => undefined); }); };
  }, []);

  // A reload or closed tab never unmounts: close the view as the page goes away, or it holds LinkedIn until the
  // server's no-poll limit. keepalive lets the request outlive the page.
  useEffect(() => {
    const bye = () => { if (mine.current) void fetch(new URL(`/api/${V}`, window.location.origin), { method: 'DELETE', keepalive: true, headers: { 'x-job-hunt': '1' } }).catch(() => undefined); };
    window.addEventListener('pagehide', bye);
    return () => window.removeEventListener('pagehide', bye);
  }, []);

  const again = (mode: Attempt['mode']) => { setUi({ s: 'starting' }); setAttempt((a) => ({ n: a.n + 1, mode })); };
  const send = (e: ViewInput) => { queue.current = queue.current.then(() => api<void>('POST', `${V}/input`, e)).catch(() => undefined); };
  // Array.from keeps surrogate pairs whole; 1000 code points are at most 2000 UTF-16 units, the API's limit.
  const sendText = (s: string) => { const cs = Array.from(s); for (let i = 0; i < cs.length; i += 1000) send({ type: 'text', text: cs.slice(i, i + 1000).join('') }); };
  const at = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: lim(((e.clientX - r.left) * W) / r.width, 0, W), y: lim(((e.clientY - r.top) * H) / r.height, 0, H) };
  };
  const flush = (t: HTMLTextAreaElement) => { if (t.value) sendText(t.value); t.value = ''; };
  const live = ui.s === 'open';

  return (
    <div className="overflow-hidden rounded-lg border">
      <div className="flex items-center gap-1 bg-muted px-2 py-1 text-xs text-muted-foreground">
        <Button variant="ghost" size="icon-sm" aria-label="Previous LinkedIn page" disabled={!live} onClick={() => send({ type: 'back' })}><ArrowLeft /></Button>
        <Button variant="ghost" size="icon-sm" aria-label="Reload LinkedIn page" disabled={!live} onClick={() => send({ type: 'reload' })}><RotateCw /></Button>
        <span className="min-w-0 flex-1 truncate rounded-full bg-background px-3 py-1">{live ? `linkedin.com${ui.path}` : ' '}</span>
      </div>
      <div className="relative aspect-[1366/900] w-full bg-muted/50">
        {ui.s === 'open' ? (
          <>
            <img src={`data:image/jpeg;base64,${ui.jpeg}`} alt="LinkedIn page in the app's browser" className="absolute inset-0 size-full" draggable={false} />
            {/* ponytail: wheel only, no touch-drag scrolling and no coalescing of wheel bursts; add them if phones need to scroll. */}
            <textarea
              aria-label="LinkedIn page: click and type here"
              className="absolute inset-0 size-full cursor-default resize-none bg-transparent text-base text-transparent caret-transparent outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false}
              onClick={(e) => { e.currentTarget.focus(); send({ type: 'click', ...at(e), clickCount: e.detail >= 2 ? 2 : 1 }); }}
              onWheel={(e) => send({ type: 'wheel', ...at(e), dx: lim(e.deltaX, -10_000, 10_000), dy: lim(e.deltaY, -10_000, 10_000) })}
              // Plain keys only: Shift+Tab still moves focus out, and the page never gets a modifier.
              onKeyDown={(e) => { const key = ViewKey.safeParse(e.key); if (key.success && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); send({ type: 'key', key: key.data }); } }}
              onChange={(e) => { if (!(e.nativeEvent as InputEvent).isComposing) flush(e.currentTarget); }}
              onCompositionEnd={(e) => flush(e.currentTarget)}
              onPaste={(e) => { e.preventDefault(); const t = e.clipboardData.getData('text'); if (t) sendText(t); }}
            />
          </>
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-sm text-muted-foreground">
            {ui.s === 'starting' && <><Skeleton className="h-3 w-3/5" />{ui.waiting ? 'Waiting for a LinkedIn read to finish…' : "Starting the app's LinkedIn browser…"}</>}
            {ui.s === 'lost' && (
              <>
                <b className="text-foreground">Connection to the browser was lost.</b>
                <span>What you typed so far is kept in the browser.</span>
                <Button variant="outline" onClick={() => again('reconnect')}>Reconnect</Button>
              </>
            )}
            {ui.s === 'closed' && (
              <>
                <b className="text-foreground">The LinkedIn browser closed.</b>
                <Button variant="outline" onClick={() => again('start')}>Start again</Button>
              </>
            )}
            {ui.s === 'error' && (
              <>
                <b className="text-lo">Couldn't start the LinkedIn browser on the server.</b>
                <span>{ui.message}</span>
                <Button variant="outline" onClick={() => again('start')}>Try again</Button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
