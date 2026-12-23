import { useEffect, useLayoutEffect, useRef, useState, type ElementType, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { useJob } from '@/api/hooks';
import { ChevronLeft } from 'lucide-react';
import { focusLost } from '@/lib/return-focus';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { notFound } from '@/api/client';
import type { Lists } from './ActionBar';
import { JobView } from './JobView';
import { NoteDialog, type NoteRequest } from './MoveNote';

const NOTICE_BODY = 'grid justify-items-start gap-3 px-5 py-5 text-sm text-muted-foreground';
type Head = { id: number; title: string; onClose: () => void; Title: ElementType; /** The words of the way out; null where there is none. */ back?: string | null };
// The head of the panel for a job that is not on screen: the title and the job's number.
function NoticeHead({ id, title, onClose, Title, back }: Head) {
  const compact = useCompact();
  return (
    <div className="flex items-start gap-3.5 border-b px-5 pt-4 pb-3">
      <div className="min-w-0 flex-1">
        <Title data-job-title tabIndex={-1} className="text-lg leading-tight font-semibold outline-none">{title}</Title>
        {Title === SheetTitle ? <SheetDescription>Job #{id}</SheetDescription> : <p className="text-sm text-muted-foreground">Job #{id}</p>}
      </div>
      {back !== null && <Button variant="ghost" size="sm" className="max-[839px]:h-11" onClick={onClose}>{back !== undefined && compact ? <><ChevronLeft />{back}</> : 'Close'}</Button>}
    </div>
  );
}
// The panel for a job that is not on screen: a head with the title and the job's number, then what happened and what to do.
function Notice({ children, ...head }: Head & { children: ReactNode }) {
  return <><NoticeHead {...head} /><div className={NOTICE_BODY}>{children}</div></>;
}
// Loading and "not here" share this one tree, so the status line stays mounted and its text changes in place: a live region that mounts
// together with its text is skipped by some screen readers.
function Missing({ id, gone, onClose, onInbox, Title, back }: Omit<Head, 'id' | 'title'> & { id: number | null; gone: boolean; onInbox?: () => void }) {
  const compact = useCompact();
  return (
    <>
      {gone && id != null ? <NoticeHead id={id} title="This job isn't here any more" onClose={onClose} Title={Title} back={back} />
        : <>
          {/* Loading can last, or never end: a phone's page needs its way out meanwhile. */}
          {compact && back != null && <div className="border-b px-2 py-1"><Button variant="ghost" className="h-11" onClick={onClose}><ChevronLeft />{back}</Button></div>}
          <Title className="sr-only">Job detail</Title>
        </>}
      <div className={NOTICE_BODY}>
        <p role="status">{gone ? 'It was deleted, or the link comes from a different copy of the app. Nothing else on this page is affected.' : 'Loading'}</p>
        {gone && onInbox && <Button onClick={onInbox}>Back to Inbox</Button>}
      </div>
    </>
  );
}

export interface DetailSheetProps {
  /** Where the job shows: a panel over the page, a pane beside the list, or the phone's page. */
  mode?: 'sheet' | 'pane' | 'page';
  lists?: Lists;
  id: number | null;
  onClose: (next?: unknown) => void;
  onOpen?: (id: number) => void;
  onLink?: (id: number) => void;
  onLearned?: () => void;
  /** Opens the setting that filtered the job (a selector in Settings). */
  onRule?: (target: string) => void;
  /** Opens an apply run in the run panel (Open run, the step-log link). */
  onOpenRun?: (runId: number, jobId: number) => void;
  /** Opens the job's side chat (a sheet then closes; a pane and a page stay). */
  onChat?: (jobId: number) => void;
  /** "Back to Inbox" in the notice for a job that is not there: shows the Inbox and closes the job (one step for the caller). */
  onInbox?: () => void;
  /** The words of a phone page's Back. */
  back?: string;
  step?: ReactNode;
  quiet?: boolean;
  /** For "After you decide" (JobView). */
  rows?: number[];
  still?: () => () => boolean;
  onReturn?: (id: number) => void;
  /** The pointer, a scroll or focus in the pane: the job on show is not to be swapped. */
  onHold?: () => void;
  /** The first press or key in the pane: from here the job is one the user opened. */
  onAct?: () => void;
  /** A job whose heading is to take focus once it is on screen: the user opened it. */
  focus?: { current: number | null };
  /** Kept mounted and out of sight (the search results cover the page). */
  hidden?: boolean;
  /** What the pane shows with no job open. */
  empty?: ReactNode;
}

/** The job, in the place `mode` names. It alone holds what the three share: the Escape rules, the note box and its unsaved text, and where
 * focus starts. `onOpen` switches to another job; `onLearned` takes you to what the scorer learned. */
export function DetailSheet({ mode = 'sheet', id, onClose, onOpen = () => undefined, onLink, onLearned = () => undefined, onOpenRun = () => undefined, onChat = () => undefined, onInbox, onRule, lists, back, step, quiet, onAct, focus, hidden, empty, rows, still, onReturn, onHold }: DetailSheetProps) {
  const qc = useQueryClient();
  const { data, error, refetch } = useJob(id);
  const gone = id != null && notFound(error);
  const lastPress = useRef(-Infinity);
  // Here, not in the job's view: the box is opened from a message that may outlive the job it was about.
  const [note, setNote] = useState<NoteRequest | null>(null);
  // What was typed in the note box and not saved, by move; gone once the job is closed.
  const drafts = useRef(new Map<number, string>());
  useEffect(() => { if (id === null) drafts.current.clear(); }, [id]);
  const sheet = mode === 'sheet';
  // A score edit open in the tab on show (one left waiting and come back to holds no focus): Escape drops it, and only that.
  // With a save out it is the job's again. Asked of the client: the button may not be drawn disabled yet.
  const dropScores = () => {
    const cancel = !qc.isMutating({ mutationKey: ['score-save', id] }) && document.querySelector<HTMLButtonElement>('[data-esc-cancel]');
    if (cancel) cancel.click();
    return !!cancel;
  };
  const ownEscape = (t: EventTarget | null) => t instanceof Element && !!t.closest('[data-own-escape]');

  // The pane and the page hear Escape as the sheet does: from the job, or with focus on nothing. A menu or a box that took it has said so
  // (preventDefault). With nothing to drop, the pane keeps its job and the page goes back.
  const box = useRef<HTMLElement>(null);
  const escape = useRef<(e: KeyboardEvent) => void>(() => undefined);
  escape.current = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || id == null || hidden) return;
    const t = e.target as Node;
    if (t !== document.body && !box.current?.contains(t)) return;
    if (ownEscape(t)) return;
    if (dropScores()) e.preventDefault();
    else if (mode === 'page') { e.preventDefault(); onClose(); }
  };
  useEffect(() => {
    if (sheet) return;
    const on = (e: KeyboardEvent) => escape.current(e);
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, [sheet]);

  const loaded = !!data && data.id === id;
  // Focus that was on a control of the job which went away with its view (the next job is loading) waits on the box, never on the page.
  const inside = useRef(false);
  const titled = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (sheet || !box.current || id == null) return;
    const asked = focus?.current === id;
    const left = inside.current && document.activeElement === document.body;
    const title = loaded ? box.current.querySelector<HTMLElement>('[data-job-title]') : null;
    // Another job came: its heading. A control that only left this job's view waits on the box, where the reading is not moved.
    if (title && (asked || (left && titled.current !== id))) { if (focus && asked) focus.current = null; title.focus(); }
    else if (asked || left) box.current.focus({ preventScroll: true });
    if (title) titled.current = id;
  });

  const Title: ElementType = sheet ? SheetTitle : 'h2';
  const out = sheet ? undefined : mode === 'page' ? (back ?? 'Back') : null;
  const head = { onClose: () => onClose(), Title, back: out };
  const body = id == null ? empty
    : loaded ? <JobView key={data.id} d={data} rows={rows} still={still} onReturn={onReturn} lists={lists} onClose={onClose} onOpen={onOpen} onLink={onLink} back={out} step={step} quiet={quiet} onLearned={onLearned} onRule={onRule} onOpenRun={onOpenRun} onChat={sheet ? (jobId) => { onChat(jobId); onClose(); } : onChat} onNote={setNote} lastPress={lastPress} Title={Title} />
    : gone ? <Missing id={id} gone {...head} onInbox={onInbox} />
    : error ? (
      <Notice id={id} title="Couldn't load this job" {...head}>
        <p role="alert" className="text-lo">Something went wrong loading it.</p>
        <p>Check the connection (this app runs on your own machine) and try again. The link keeps its address, so reloading also retries.</p>
        <Button onClick={() => void refetch()}>Retry</Button>
      </Notice>
    ) : <Missing id={id} gone={false} {...head} />;
  return (
    <>
    {sheet ? (
      <Sheet open={id != null} onOpenChange={(o) => !o && onClose()}>
        <SheetContent
          showCloseButton={false} aria-describedby={undefined} data-job-sheet
          // Radix hears Escape on the document before the focused element does: one inside a box with its own Escape (the client name box) is left to it.
          onEscapeKeyDown={(e) => { if (ownEscape(e.target) || dropScores()) e.preventDefault(); }}
          // Opens on the heading: the first button decides the job, and an Enter that opened the panel must not press it.
          onOpenAutoFocus={(e) => { e.preventDefault(); const c = e.currentTarget as HTMLElement | null; (c?.querySelector<HTMLElement>('[data-job-title]') ?? c)?.focus(); }}
          className="gap-0 overflow-y-auto overscroll-contain p-0 data-[side=right]:w-full data-[side=right]:max-w-full data-[side=right]:sm:w-[600px] data-[side=right]:sm:max-w-[600px]">
          {body}
        </SheetContent>
      </Sheet>
    ) : (
      // One element for the pane and the page: turning a phone keeps the job, its tab, what was typed and how far it was read.
      <section ref={box} data-job-host tabIndex={-1} aria-label={mode === 'page' && id == null ? undefined : 'Open job'}
        hidden={hidden || (mode === 'page' && id == null)}
        className={cn('flex min-h-0 flex-col bg-card outline-none', mode === 'pane' ? 'min-w-0 flex-1' : 'fixed inset-0 z-30', id != null && !loaded && 'overflow-y-auto')}
        onFocus={() => { inside.current = true; onHold?.(); }} onPointerMove={onHold} onScrollCapture={onHold}
        onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) inside.current = false; }}
        // A click too: a screen reader's press comes with neither a pointer nor a key.
        onPointerDownCapture={onAct} onKeyDownCapture={onAct} onClickCapture={onAct}>
        {body}
      </section>
    )}
    {note && <NoteDialog key={note.eventId} request={note} draft={drafts.current.get(note.eventId)} onDraft={(t) => { if (t === undefined) drafts.current.delete(note.eventId); else drafts.current.set(note.eventId, t); }} onClose={() => setNote((n) => (n?.eventId === note.eventId ? null : n))} />}
    </>
  );
}
