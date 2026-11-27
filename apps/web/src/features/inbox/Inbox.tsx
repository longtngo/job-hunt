import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import { copy, localDay, type JobsData, type JobSummary, type Outcome } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { useMarkViewed, useSetStatus } from '@/api/hooks';
import { companyLabel, jobInSentence } from '@/lib/format';
import { cn } from '@/lib/utils';
import { focusFallback } from '@/lib/return-focus';
import { MetaLine, NewChip } from '@/features/shared/MetaLine';
import { HandLine, handLineShown } from '@/features/shared/HandLine';
import { OutcomeDialog } from '@/features/shared/OutcomeDialog';
import { DuplicateNote } from '@/features/shared/DuplicateNote';
import { Progress } from '@/features/shared/Progress';
import { RatedBadge } from '@/features/shared/RatedBadge';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { inboxGroups } from './groups';
import { UpNext } from './UpNext';
import { upNext as upNextDue } from '@/lib/follow-up';
import { NoMatchBanner } from '@/features/shell/Banners';

export interface InboxProps {
  jobs: JobSummary[]; selectedId: number | null; onOpen: (id: number) => void; onAdd: () => void; onBoard: () => void; noProfile?: boolean;
  refreshDismissed?: JobsData['refreshDismissed'];
  /** The active filter (trimmed): `jobs` and `refreshDismissed` already follow it. */
  filter?: string; onClearFilter?: () => void;
}

const DISMISSED_KEY = 'jh.refreshDismissed';
/** Event ids of the refresh notes the user dismissed; anything unreadable counts as none dismissed. */
function readDismissed(): unknown[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]');
    return Array.isArray(v) ? v : []; // a stray entry matches no event id
  } catch {
    return [];
  }
}

// A job the score after a research refresh moved to Done, until dismissed (the server lists it for 14 days).
function RefreshNotes({ items, gone, setGone, onOpen }: { items: JobsData['refreshDismissed']; gone: unknown[]; setGone: (g: unknown[]) => void; onOpen: (id: number) => void }) {
  const shown = items.filter((n) => !gone.includes(n.eventId));
  if (!shown.length) return null;
  const dismiss = (id: number, x: HTMLElement) => {
    // Only ids still listed are kept, so the stored list never outgrows the server's 14 days.
    const next = [...gone.filter((g) => items.some((n) => n.eventId === g)), id];
    // Focus goes to the next note's Open (or the one before), else the first card, never <body>.
    const li = x.closest('li');
    const to = (li?.nextElementSibling ?? li?.previousElementSibling)?.querySelector('button');
    flushSync(() => setGone(next));
    const card = document.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"] article');
    if (to?.isConnected) to.focus();
    else if (card) card.focus();
    else focusFallback();
    try { localStorage.setItem(DISMISSED_KEY, JSON.stringify(next)); } catch { /* storage unavailable: hidden for this visit only */ }
  };
  return (
    <ul className="mb-4 grid gap-1.5 max-sm:[&_button]:min-h-10">
      {shown.map((n) => (
        // The dismiss × keeps the first line's end at any width: text and Open wrap in their own column beside it.
        <li key={n.eventId} className="flex items-start gap-2 rounded-md bg-mid-soft px-3 py-2 text-[13px] text-mid">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 basis-60 wrap-anywhere">{jobInSentence(n, true)} moved to Done: its research refresh lowered the fit score to {n.score.toFixed(1)} (below {n.below}).</span>
            <Button size="sm" variant="outline" onClick={() => onOpen(n.jobId)}>Open</Button>
          </div>
          <Button size="sm" variant="ghost" aria-label="Dismiss" onClick={(e) => dismiss(n.eventId, e.currentTarget)}>×</Button>
        </li>
      ))}
    </ul>
  );
}

export function Inbox({ jobs, selectedId, onOpen, onAdd, onBoard, noProfile, refreshDismissed = [], filter = '', onClearFilter = () => undefined }: InboxProps) {
  const setStatus = useSetStatus();
  const mark = useMarkViewed();
  const [passing, setPassing] = useState<JobSummary | null>(null);
  // After a confirmed pass, focus goes to the card taking its place, else the heading; "Inbox clear" takes it when the last one goes.
  const passTo = useRef<HTMLElement | null>(null);
  const clearTakesFocus = useRef(false);
  const { ready, initial, failed, working } = inboxGroups(jobs);
  // Only the jobs on this screen: a new job under a filter, or on the Board, is not marked from here.
  const newReady = ready.filter((j) => j.isNew).length;
  const shownNew = [...failed, ...ready, ...working].filter((j) => j.isNew);
  const [gone, setGone] = useState(readDismissed);
  // Mark all viewed: the marks land, the list refetches and the button goes with the focus it had, which falls to <body>. Errors toast from the MutationCache.
  const markFocus = useRef<HTMLElement | null>(null);
  const marking = useRef(false);
  useEffect(() => {
    const b = markFocus.current;
    if (!b || b.isConnected) return;
    markFocus.current = null;
    if (document.activeElement === document.body) focusFallback();
  });
  const markAll = (btn: HTMLElement) => {
    // The ref, not mark.isPending (the last render's): two presses a few ms apart both see it false.
    if (marking.current) return;
    marking.current = true;
    markFocus.current = document.activeElement === btn ? btn : null;
    mark.mutateAsync({ ids: shownNew.map((j) => j.id) }).catch(() => { markFocus.current = null; }).finally(() => { marking.current = false; });
  };
  const upNext = <><RefreshNotes items={refreshDismissed} gone={gone} setGone={setGone} onOpen={onOpen} /><UpNext jobs={jobs} onOpen={onOpen} /></>;

  if (!ready.length && !initial.length) {
    // Under a filter the notes and Up next it matches still show; "No jobs match" only when nothing here does, never "Inbox clear".
    if (filter) {
      const any = refreshDismissed.some((n) => !gone.includes(n.eventId)) || upNextDue(jobs, localDay()).length > 0;
      return any ? <div className="mx-auto max-w-4xl px-4 pt-4">{upNext}</div> : <NoMatchBanner filter={filter} onClear={onClearFilter} />;
    }
    return (
      <>
        <div className="mx-auto max-w-4xl px-4 pt-4 empty:hidden">{upNext}</div>
        <div className="flex justify-center p-16">
          <div className="max-w-md rounded-xl border bg-card p-6 text-center shadow-sm">
            <h2 ref={(h) => { if (h && clearTakesFocus.current) { clearTakesFocus.current = false; h.focus(); } }} data-focus-home tabIndex={-1} className="mb-2 text-lg font-semibold outline-none">Inbox clear</h2>
            <p className="mb-4 text-sm text-muted-foreground">Every researched job has a decision. New links you add show up here, best fit first.</p>
            <div className="flex justify-center gap-2"><Button onClick={onAdd}>Add jobs</Button><Button variant="outline" onClick={onBoard}>Go to Board</Button></div>
          </div>
        </div>
      </>
    );
  }

  // No confirmation: a misclick is undone from the toast (the server accepts only this one move back to the Inbox).
  // mutateAsync, not mutate's callbacks: a second click before the first settles would drop the first toast. Errors toast from the MutationCache.
  const applied = (j: JobSummary) =>
    setStatus.mutateAsync({ id: j.id, status: 'applied' }).then(
      () => toast(`Moved ${jobInSentence(j)} to Applied.`, { duration: 6000, action: { label: 'Undo', onClick: () => setStatus.mutate({ id: j.id, status: 'ingested' }) } }),
      () => undefined,
    );

  // On phones every row action (I applied, Pass, Retry, Give PDF or text, Open the other, Not a duplicate) is a 40 px touch target.
  const row = (j: JobSummary) => (
    <article
      key={j.id}
      data-job-id={j.id}
      tabIndex={0}
      onClick={() => onOpen(j.id)}
      onKeyDown={(e) => {
        // preventDefault: the panel opens and focuses its status menu within this keydown, and the Enter's keypress would click it open.
        if (e.target === e.currentTarget && e.key === 'Enter') { e.preventDefault(); onOpen(j.id); }
      }}
      className={cn('mb-2 grid cursor-pointer grid-cols-[60px_minmax(0,1fr)_auto] overflow-hidden rounded-lg border bg-card hover:border-primary/45 max-[700px]:grid-cols-[52px_minmax(0,1fr)] max-sm:[&_button]:min-h-10', selectedId === j.id && 'border-primary ring-1 ring-primary')}
    >
      <ScoreTile score={j.score} yours={j.scoreYours} stale={j.stale} noProfile={!!noProfile && j.score == null} ingest={!!j.progress && !j.error && j.status === 'initialized'} error={!!j.error && j.status === 'initialized'} label={handLineShown(j) ? 'no score' : undefined} className="text-[21px]" />
      <div className="min-w-0 px-3.5 py-2.5">
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 truncate font-semibold">{companyLabel(j)}</div>
          {j.isNew && <NewChip />}
        </div>
        <div className="text-[13px]">{j.title}</div>
        {j.status === 'initialized' ? <Progress job={j} onFix={onOpen} /> : (
          <>
            <MetaLine job={j} />
            <RatedBadge job={j} />
            {/* Two lines, and the whole of it on hover; the panel's Why section has it in full. */}
            {handLineShown(j) ? <HandLine job={j} noProfile={noProfile} /> : <div className="mt-1 line-clamp-2 wrap-anywhere text-[12.5px] text-muted-foreground" title={j.why || undefined}>{j.why || (j.unscored ? copy.notScored : noProfile ? 'No score yet: set up your profile.' : null)}</div>}
            {(j.progress || j.error) && <Progress job={j} onFix={onOpen} />}
          </>
        )}
        <DuplicateNote job={j} onOpen={onOpen} />
        {j.researchSkipped && <div className="mt-1 text-[12.5px] text-muted-foreground">{copy.researchSkipped(j.researchSkipped.reason)}</div>}
      </div>
      {j.status === 'ingested' && (
        <div className="flex items-center gap-1.5 px-3.5 py-2.5 max-[700px]:col-span-full max-[700px]:border-t" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" onClick={() => applied(j)}>I applied</Button>
          <Button size="sm" variant="outline" onClick={() => setPassing(j)}>Pass</Button>
        </div>
      )}
    </article>
  );

  return (
    <div className="mx-auto max-w-4xl p-4">
      {upNext}
      {failed.length > 0 && <div className="mb-2 text-sm font-semibold text-muted-foreground">Needs your attention ({failed.length})</div>}
      {failed.map(row)}
      <div className={cn('mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1', failed.length > 0 && 'mt-5')}>
        <h2 data-focus-home tabIndex={-1} className="text-lg font-semibold outline-none">To decide</h2>
        <span className="text-sm text-muted-foreground">{ready.length} researched, best fit first{newReady > 0 && ` · ${newReady} new`}</span>
        {/* aria-disabled, not disabled: a browser drops focus to <body> about a frame after the focused button turns disabled. */}
        {shownNew.length > 1 && <Button size="sm" variant="outline" aria-disabled={mark.isPending || undefined} className="ml-auto aria-disabled:pointer-events-none aria-disabled:opacity-50" onClick={(e) => markAll(e.currentTarget)}>Mark all viewed</Button>}
      </div>
      {ready.length ? ready.map(row) : <p className="text-sm text-muted-foreground">Nothing researched yet.</p>}
      {working.length > 0 && <div className="mt-5 mb-2 text-sm font-semibold text-muted-foreground">Being read and researched ({working.length})</div>}
      {working.map(row)}
      {passing && (
        <OutcomeDialog
          job={passing}
          preset="Abandoned"
          returnTo={passTo}
          onCancel={() => { passTo.current = null; setPassing(null); }}
          onConfirm={(outcome: Outcome, note) => {
            const i = ready.findIndex((j) => j.id === passing.id);
            const to = ready[i + 1] ?? ready[i - 1];
            clearTakesFocus.current = !to && !initial.length;
            passTo.current = (to && document.querySelector<HTMLElement>(`article[data-job-id="${to.id}"]`)) || document.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"] [data-focus-home]');
            setStatus.mutate({ id: passing.id, status: 'done', outcome, ...(note && { note }) }); setPassing(null); }}
        />
      )}
    </div>
  );
}
