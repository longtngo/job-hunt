import { useEffect, useRef, useState } from 'react';
import type { ApplyFrame } from '@jh/shared';
import { pollFrames, useJob, useOnce, useReload } from '@/api/hooks';
import { focusFor } from './press';
import { LiveFrame } from '@/features/live/LiveFrame';
import { clock } from '@/lib/format';
import { Spin } from './StepList';

type Shown = { jpeg: string; path: string; host: string; /** A reopened run's earlier picture: when its page closed. */ at?: string | null };

// ponytail: module memory, so a reload of the app loses the pictures (the screen then says there is none); store them if that matters.
/** The last frame of each of the 5 runs most recently shown. */
export const lastFrames = new Map<number, Shown>();
/** A reopened run's earlier picture, by the new run's id; apart from `lastFrames`, so it is never shown as the new run's own page. */
export const beforeFrames = new Map<number, Shown>();
function keep(m: Map<number, Shown>, id: number, s: Shown) {
  m.delete(id);
  m.set(id, s);
  if (m.size > 5) m.delete(m.keys().next().value!);
}
/** Run `from`, closed at `at`, was reopened as run `to`. */
export function rememberReopen(from: number, to: number, at?: string | null) {
  const s = lastFrames.get(from);
  if (s) keep(beforeFrames, to, { ...s, at });
}
const tag = (at: string | null | undefined) => `Last picture${at ? `, ${clock(at)}` : ''}. Not the live page.`;

/**
 * The apply browser's page for one run: pulls `apply/live` and shows only frames that carry this `runId` (a frame of
 * another run, or of none, never replaces what this run showed). Input goes to this run's own route, only while `enabled`.
 * `ended`: the run has left the slot, so no frame can come; the last one stays, grey and tagged with `endedAt`. The panel keys it
 * by run, so a new run starts blank. `reloadable`: the run is stopped and its page can be reloaded without taking control.
 * `caption` is the line above the page; it is told whether there is a picture, whether the earlier one is up, and whether this
 * run's own page has loaded. When `you` get control the page takes focus. After a reopen, a link under the page shows the
 * earlier picture until any other press.
 */
export function RunLive({ runId, jobId, enabled, you, ended = false, pageUrl, reloadable, endedAt, reopenOf, opening, caption, onLoaded }: {
  runId: number; jobId: number; enabled: boolean; you: boolean; ended?: boolean; pageUrl: string | null; reloadable: boolean; endedAt: string | null; reopenOf: number | null; /** A reopen's page is loading. */ opening?: boolean;
  caption?: (pictured: boolean, peeking: boolean, loaded: boolean) => React.ReactNode;
  /** Whether this run's own frame is a web page, as it changes. */ onLoaded?: (loaded: boolean) => void;
}) {
  const [shown, setShown] = useState<Shown | null>(() => lastFrames.get(runId) ?? null);
  const reload = useReload(runId);
  const { once } = useOnce();
  useEffect(() => {
    if (ended) return;
    const ac = new AbortController();
    void (async () => {
      let after = 0; // answered at once: every frame has seq >= 1
      while (!ac.signal.aborted) {
        let f: ApplyFrame | undefined;
        try { f = await pollFrames<ApplyFrame>(after, ac.signal, 'apply/live'); } catch {
          // ponytail: a failed poll waits 1 s and asks again, with no "connection lost" state; add one if the API restarts often.
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }
        if (ac.signal.aborted) return;
        if (f) { // none: 204, nothing changed within 15 s
          after = f.seq;
          const { jpeg, path = '', host = '' } = f;
          if (f.runId === runId && jpeg) {
            keep(lastFrames, runId, { jpeg, path, host });
            setShown({ jpeg, path, host });
          }
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    })();
    return () => ac.abort();
  }, [runId, ended]);

  // A frame of THIS run whose host is not '' is a web page; Chrome's error page has none (item 219). `shown` alone is read:
  // a reopened run's earlier picture (`picture`) is not this run's page.
  const loaded = !!shown && shown.host !== '';
  useEffect(() => { onLoaded?.(loaded); }, [loaded, onLoaded]);

  const [peek, setPeek] = useState(false);
  const before = you && reopenOf != null ? beforeFrames.get(runId) : undefined;
  const peeking = peek && !!before;
  const link = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!peeking) return;
    // The link's own press is its toggle's alone, or the two would undo each other.
    const end = (e: Event) => { if (!link.current?.contains(e.target as Node)) setPeek(false); };
    const kinds = ['click', 'keydown'] as const;
    for (const k of kinds) document.addEventListener(k, end, true);
    return () => { for (const k of kinds) document.removeEventListener(k, end, true); };
  }, [peeking]);

  // Control that arrives while this is on screen takes the page with it, once there is a page; a run first read under control moves nothing.
  const box = useRef<HTMLDivElement>(null);
  const had = useRef(you);
  const want = useRef(false);
  useEffect(() => {
    if (you && !had.current) want.current = true;
    // Only when it is up: this runs after every frame, and a set here would commit each one twice.
    if (!you) { want.current = false; if (peek) setPeek(false); }
    had.current = you;
    const page = want.current && box.current?.querySelector('textarea');
    if (!page) return;
    want.current = false;
    const at = document.activeElement;
    if (at && at !== document.body && !at.closest('[data-sig]')) return; // the person is somewhere else by now
    focusFor(page);
    page.scrollIntoView?.({ block: 'nearest' });
  });

  // The post to check an ended run by.
  const url = useJob(ended ? jobId : null).data?.url;
  const post = url && /^https?:/i.test(url) && <a href={url} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center text-sm text-primary underline underline-offset-4 max-[840px]:min-h-11 [@media(height<480px)]:min-h-11">Open post</a>;

  const picture = peeking ? before : shown;
  const frame = (
    <LiveFrame
      // While a reload is out the old picture goes, so it is plain that something is happening.
      jpeg={reload.isPending ? null : (picture?.jpeg ?? null)} path={picture?.path ?? ''} host={picture?.host ?? ''} enabled={enabled && !!shown && !peeking} you={you && !peeking}
      imgAlt={ended || peeking ? 'Last picture of the application page' : 'Live view of the application page'} inputLabel="Application page: click and type here" inputPath={`apply/runs/${runId}/input`}
      old={peeking ? tag(before!.at) : ended ? tag(endedAt) : undefined}
      toolbar={{
        reloadLabel: ended ? 'Reload the page (closed)' : peeking ? 'Reload the page (back to the live page first)' : 'Reload the page (what is typed may clear)',
        reloadEnabled: (reloadable || enabled) && !peeking,
        // Stays enabled while one is out, so focus stays on it; `once` drops the second press.
        onReload: () => once('reload', () => reload.mutateAsync()),
        openUrl: pageUrl,
      }}
      placeholder={
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-sm text-muted-foreground">
          {reload.isPending ? <div role="status" className="flex items-center gap-2"><Spin /> Reloading…</div>
            : ended ? <><b>No picture of this page</b><span>It closed before this screen opened.</span></>
              : <div className="flex items-center gap-2"><Spin /> {opening ? 'Opening the last page…' : 'Opening the post…'}</div>}
        </div>
      }
    />
  );
  // One shape whether it has ended or not, so the frame is not remounted as that changes.
  return (
    <div ref={box} className="grid grid-cols-[minmax(0,1fr)] gap-1">
      {ended && post}
      {caption?.(!!shown, peeking, loaded)}
      {frame}
      {before && (
        <button ref={link} type="button" aria-pressed={peeking} onClick={() => setPeek((p) => !p)}
          className="inline-flex min-h-9 items-center justify-self-start text-sm text-primary underline underline-offset-4 max-[840px]:min-h-11 [@media(height<480px)]:min-h-11">
          {peeking ? 'Back to the live page' : 'See the last picture'}
        </button>
      )}
    </div>
  );
}
