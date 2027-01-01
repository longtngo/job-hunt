import { ChatOn } from '@/features/chat/live';
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { useJob } from '@/api/hooks';
import { ChevronLeft } from 'lucide-react';
import { focusLost } from '@/lib/return-focus';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { notFound } from '@/api/client';
import type { Status } from '@jh/shared';
import type { CompanyLink } from '@/features/company/CompanyName';
import type { Lists } from './ActionBar';
import { JobBar, MessageBar } from '@/features/shell/MessageBar';
import { JobView } from './JobView';
import { NoteDialog, type NoteRequest } from './MoveNote';

const NOTICE_BODY = 'grid justify-items-start gap-3 px-5 py-5 text-sm text-muted-foreground';
type Head = { id: number; title: string; onClose: () => void; /** The words of a phone page's way out; null where there is none. */ back?: string | null };
// The head of the panel for a job that is not on screen: the title and the job's number.
function NoticeHead({ id, title, onClose, back }: Head) {
  const compact = useCompact();
  return (
    <div className="flex items-start gap-3.5 border-b px-5 pt-4 pb-3">
      <div className="min-w-0 flex-1">
        <h2 data-job-title tabIndex={-1} className="text-lg leading-tight font-semibold outline-none">{title}</h2>
        <p className="text-sm text-muted-foreground">Job #{id}</p>
      </div>
      {back !== null && <Button variant="ghost" size="sm" className="max-[840px]:h-11" onClick={onClose}>{back !== undefined && compact ? <><ChevronLeft />{back}</> : 'Close'}</Button>}
    </div>
  );
}
// The panel for a job that is not on screen: a head with the title and the job's number, then what happened and what to do.
function Notice({ children, ...head }: Head & { children: ReactNode }) {
  return <><NoticeHead {...head} /><div className={NOTICE_BODY}>{children}</div></>;
}
// Loading and "not here" share this one tree, so the status line stays mounted and its text changes in place: a live region that mounts
// together with its text is skipped by some screen readers.
function Missing({ id, gone, onClose, onInbox, back }: Omit<Head, 'id' | 'title'> & { id: number | null; gone: boolean; onInbox?: () => void }) {
  const compact = useCompact();
  return (
    <>
      {gone && id != null ? <NoticeHead id={id} title="This job isn't here any more" onClose={onClose} back={back} />
        : <>
          {/* Loading can last, or never end: a phone's page needs its way out meanwhile. */}
          {compact && back != null && <div className="border-b px-2 py-1"><Button variant="ghost" className="h-11" onClick={onClose}><ChevronLeft />{back}</Button></div>}
          <h2 className="sr-only">Job detail</h2>
        </>}
      <div className={NOTICE_BODY}>
        <p role="status">{gone ? 'It was deleted, or the link comes from a different copy of the app. Nothing else on this page is affected.' : 'Loading'}</p>
        {gone && onInbox && <Button onClick={onInbox}>Back to Inbox</Button>}
      </div>
    </>
  );
}

export interface DetailSheetProps {
  /** Where the job shows: a pane beside the list or the Board, or the phone's page. */
  mode?: 'pane' | 'page';
  /** A pane with its own close button, which Escape presses too: the one beside the Board (or another page), not beside a list. */
  closable?: boolean;
  /** The pane's width, where the divider sets it; else it takes what is left. */
  width?: number;
  /** A move to this status keeps the job open: it only changed columns (JobView). */
  stays?: (to: Status) => boolean;
  lists?: Lists;
  /** The job on show was waiting in To decide when it came up, and its post has closed since (JobView). */
  closedUnder?: boolean;
  /** The list has the job on show among those to decide (JobView). */
  toDecide?: boolean;
  id: number | null;
  onClose: (next?: unknown) => void;
  onOpen?: (id: number) => void;
  onLink?: (id: number) => void;
  onLearned?: () => void;
  /** Opens the setting that filtered the job (a selector in Settings). */
  onRule?: (target: string) => void;
  /** Opens an apply run in the run panel (Open run, the step-log link). */
  onOpenRun?: (runId: number, jobId: number) => void;
  /** Opens the job's side chat; the job stays. */
  onChat?: (jobId: number) => void;
  /** "Back to Inbox" in the notice for a job that is not there: shows the Inbox and closes the job (one step for the caller). */
  onInbox?: () => void;
  /** The words of a phone page's Back. */
  back?: string;
  /** The words of the way back from a folded link's Compare, and its opening from a job's other posts (JobView). */
  linkBack?: string;
  onCompare?: (copy: number) => void;
  companyLink?: CompanyLink;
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
export function DetailSheet({ mode = 'pane', closable = true, width, stays, id, onClose, onOpen = () => undefined, onLink, onLearned = () => undefined, onOpenRun = () => undefined, onChat = () => undefined, onInbox, onRule, lists, closedUnder, toDecide, back, linkBack, onCompare, companyLink, step, quiet, onAct, focus, hidden, empty, rows, still, onReturn, onHold }: DetailSheetProps) {
  const bar = useContext(JobBar);
  const compact = useCompact();
  const chat = useContext(ChatOn);
  const qc = useQueryClient();
  const { data, error, refetch } = useJob(id);
  const gone = id != null && notFound(error);
  const lastPress = useRef(-Infinity);
  const opened = useRef<number | null>(null);
  // Here, not in the job's view: the box is opened from a message that may outlive the job it was about.
  const [note, setNote] = useState<NoteRequest | null>(null);
  // What was typed in the note box and not saved, by move; gone once the job is closed.
  const drafts = useRef(new Map<number, string>());
  useEffect(() => { if (id === null) drafts.current.clear(); }, [id]);
  // A score edit open in the tab on show (one left waiting and come back to holds no focus): Escape drops it, and only that.
  // With a save out it is the job's again. Asked of the client: the button may not be drawn disabled yet.
  const dropScores = () => {
    const cancel = !qc.isMutating({ mutationKey: ['score-save', id] }) && document.querySelector<HTMLButtonElement>('[data-esc-cancel]');
    if (cancel) cancel.click();
    return !!cancel;
  };
  const ownEscape = (t: EventTarget | null) => t instanceof Element && !!t.closest('[data-own-escape]');

  // Escape is heard from the job, its card, or with focus on nothing. A menu or a box that took it has said so (preventDefault). With nothing
  // to drop, a pane beside a list keeps its job; one that can be closed closes, and the page goes back.
  const box = useRef<HTMLElement>(null);
  const escape = useRef<(e: KeyboardEvent) => void>(() => undefined);
  escape.current = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || id == null || hidden) return;
    // Out of reach under a window that covers the app: not the job's key.
    if (box.current?.closest('[inert]')) return;
    const t = e.target as Node;
    // A folded link's Compare goes back to where it was opened from, beside a list too (backlog 289).
    const out = closable || (data?.id === id && !!data.foldedInto);
    if (t !== document.body && !box.current?.contains(t) && !(out && (t as Element).matches?.('article[data-job-id]'))) return;
    if (ownEscape(t)) return;
    if (dropScores()) e.preventDefault();
    // The chat beside the job goes first, one step at a time.
    else if (chat.on === id) { e.preventDefault(); chat.close(); }
    else if (mode === 'page' || out) { e.preventDefault(); onClose(); }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => escape.current(e);
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, []);

  const loaded = !!data && data.id === id;
  // Focus that was on a control of the job which went away with its view (the next job is loading) waits on the box, never on the page.
  const inside = useRef(false);
  const titled = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!box.current || id == null) return;
    const asked = focus?.current === id;
    const left = inside.current && document.activeElement === document.body;
    const title = loaded ? box.current.querySelector<HTMLElement>('[data-job-title]') : null;
    // Another job came: its heading. A control that only left this job's view waits on the box, where the reading is not moved.
    // Someone typing in the message's box keeps the cursor: a job arriving takes nothing from them.
    const typingThere = !!document.activeElement?.matches('[data-message-box]');
    if (title && (asked || (left && titled.current !== id))) { if (focus && asked) focus.current = null; if (!typingThere) title.focus(); }
    else if ((asked || left) && !typingThere) box.current.focus({ preventScroll: true });
    if (title) titled.current = id;
  });

  // Undefined: the job draws its own close button.
  const out = mode === 'page' ? (back ?? 'Back') : closable ? undefined : null;
  const head = { onClose: () => onClose(), back: out };
  const body = id == null ? empty
    : loaded ? <JobView key={data.id} d={data} rows={rows} still={still} onReturn={onReturn} lists={lists} closedUnder={closedUnder} toDecide={toDecide} onClose={onClose} onOpen={onOpen} onLink={onLink} back={out} linkBack={linkBack} onCompare={onCompare} companyLink={companyLink} step={step} quiet={quiet} onLearned={onLearned} onRule={onRule} onOpenRun={onOpenRun} onChat={onChat} onNote={setNote} lastPress={lastPress} opened={opened} stays={stays} />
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
    {/* One element for the pane and the page: turning a phone keeps the job, its tab, what was typed and how far it was read. */}
    <section ref={box} data-job-host tabIndex={-1} aria-label={mode === 'page' && id == null ? undefined : 'Open job'}
      hidden={hidden || (mode === 'page' && id == null)}
      className={cn('flex min-h-0 flex-col bg-card outline-none', mode === 'page' ? 'fixed inset-0 z-30' : width === undefined ? 'min-w-0 flex-1' : 'shrink-0', id != null && !loaded && 'overflow-y-auto')}
      style={mode === 'pane' && width !== undefined ? { width } : undefined}
      onFocus={() => { inside.current = true; onHold?.(); }} onPointerMove={onHold} onScrollCapture={onHold}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) inside.current = false; }}
      // A click too: a screen reader's press comes with neither a pointer nor a key.
      onPointerDownCapture={onAct} onKeyDownCapture={onAct} onClickCapture={onAct}>
      {body}
      {/* Where the loaded job's bar will be, so it does not jump under a finger as the job arrives: at the bottom, above a phone's action bar.
          ponytail: one row of 44 px buttons is held for it; a bar that wraps, or a job with none, still moves it (and the press guard holds). */}
      {bar && !loaded && id != null && (
        <div className="mt-auto">
          <MessageBar />
          {compact && <div aria-hidden className="h-[calc(61px+env(safe-area-inset-bottom))]" />}
        </div>
      )}
    </section>
    {note && <NoteDialog key={note.eventId} request={note} draft={drafts.current.get(note.eventId)} onDraft={(t) => { if (t === undefined) drafts.current.delete(note.eventId); else drafts.current.set(note.eventId, t); }} onClose={() => setNote((n) => (n?.eventId === note.eventId ? null : n))} />}
    </>
  );
}
