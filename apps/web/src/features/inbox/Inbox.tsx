import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { copy, localDay, type JobSummary, type Outcome, type RejectedEntry } from '@jh/shared';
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
import { Rail } from './Rail';
import { RejectedSection } from './Rejected';
import { upNext as upNextDue } from '@/lib/follow-up';
import { NoMatchBanner } from '@/features/shell/Banners';

export interface InboxProps {
  jobs: JobSummary[]; selectedId: number | null; onOpen: (id: number) => void; onAdd: () => void; onBoard: () => void; noProfile?: boolean;
  /** Jobs rejected automatically, only those whose job is in `jobs`. */
  rejected: RejectedEntry[];
  /** The user's auto-dismiss line. */
  line: number;
  /** The active filter (trimmed): `jobs` and `rejected` already follow it. */
  filter?: string; onClearFilter?: () => void;
}

export function Inbox({ jobs, selectedId, onOpen, onAdd, onBoard, noProfile, rejected, line, filter = '', onClearFilter = () => undefined }: InboxProps) {
  const setStatus = useSetStatus();
  const mark = useMarkViewed();
  const [passing, setPassing] = useState<JobSummary | null>(null);
  const [said, setSaid] = useState('');
  // After a confirmed pass, focus goes to the card taking its place, else the heading; "Inbox clear" takes it when the last one goes.
  const passTo = useRef<HTMLElement | null>(null);
  const clearTakesFocus = useRef(false);
  const { ready, initial, failed, working } = inboxGroups(jobs);
  // Only the jobs on this screen: a new job under a filter, or on the Board, is not marked from here.
  const newReady = ready.filter((j) => j.isNew).length;
  // A link's job is researched on its way in, unless its quick check skipped research. One typed by hand is researched only by Score it,
  // whose AI score brings a why; your ratings alone give it a score but no why.
  const researched = ready.filter((j) => !j.researchSkipped && (!j.byHand || j.why != null)).length;
  const shownNew = [...failed, ...ready, ...working].filter((j) => j.isNew);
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

  const due = upNextDue(jobs, localDay()).length;
  const deciding = ready.length + initial.length > 0;
  // Under a filter a section with no match is not shown, and "Inbox clear" or the 0-rejected copy never shows.
  const showDecide = deciding || !filter;
  const showRejected = rejected.length > 0 || !filter;
  // Under a filter, OK or Not right on the last matching rejected job hides its section, heading and all, and focus falls to <body>:
  // it goes to the section above (To decide, else Up next), else the filter input. Left alone if the user put focus somewhere since.
  const rejectedWasShown = useRef(showRejected);
  useEffect(() => {
    const hid = rejectedWasShown.current && !showRejected;
    rejectedWasShown.current = showRejected;
    if (!hid || document.activeElement !== document.body) return;
    const to = ['#inbox-todecide', '#inbox-upnext', 'input[aria-label="Filter"]'].map((s) => document.querySelector<HTMLElement>(s)).find(Boolean);
    to?.focus();
  });
  // The Rejected section's Undo status lines: here, so one said after a filter hid that section is still heard. First in both trees, so
  // React keeps this one element (a live region is announced only once mounted).
  const sr = <p role="status" className="sr-only">{said}</p>;
  if (!due && !showDecide && !showRejected) return <>{sr}<NoMatchBanner filter={filter} onClear={onClearFilter} /></>;
  const rail = [
    { id: 'inbox-upnext', label: 'Up next', count: due, disabled: !due },
    { id: 'inbox-todecide', label: 'To decide', count: ready.length, disabled: !showDecide },
    { id: 'inbox-rejected', label: copy.rejected.title, count: rejected.length, disabled: !showRejected },
  ];

  // On phones every button on the page is a 40 px touch target.
  return (<>{sr}
    <div className="mx-auto max-w-4xl p-4 max-sm:[&_button]:min-h-10 lg:grid lg:max-w-[1086px] lg:grid-cols-[210px_minmax(0,820px)] lg:items-start lg:gap-6">
      <Rail items={rail} />
      <div className="min-w-0">
        <UpNext jobs={jobs} onOpen={onOpen} />
        {deciding ? (
          <>
            {failed.length > 0 && <div className="mb-2 text-sm font-semibold text-muted-foreground">Needs your attention ({failed.length})</div>}
            {failed.map(row)}
            <div className={cn('mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1', failed.length > 0 && 'mt-5')}>
              <h2 id="inbox-todecide" data-focus-home tabIndex={-1} className="text-lg font-semibold outline-none">To decide</h2>
              <span className="text-sm text-muted-foreground">{researched} researched, best fit first{newReady > 0 && ` · ${newReady} new`}</span>
              {/* aria-disabled, not disabled: a browser drops focus to <body> about a frame after the focused button turns disabled. */}
              {shownNew.length > 1 && <Button size="sm" variant="outline" aria-disabled={mark.isPending || undefined} className="ml-auto aria-disabled:pointer-events-none aria-disabled:opacity-50" onClick={(e) => markAll(e.currentTarget)}>Mark all viewed</Button>}
            </div>
            {ready.length ? ready.map(row) : <p className="text-sm text-muted-foreground">Nothing researched yet.</p>}
            {working.length > 0 && <div className="mt-5 mb-2 text-sm font-semibold text-muted-foreground">Being read and researched ({working.length})</div>}
            {working.map(row)}
          </>
        ) : showDecide && (
          <div className="flex justify-center p-16">
            <div className="max-w-md rounded-xl border bg-card p-6 text-center shadow-sm">
              <h2 id="inbox-todecide" ref={(h) => { if (h && clearTakesFocus.current) { clearTakesFocus.current = false; h.focus(); } }} data-focus-home tabIndex={-1} className="mb-2 text-lg font-semibold outline-none">Inbox clear</h2>
              <p className="mb-4 text-sm text-muted-foreground">Every researched job has a decision. New links you add show up here, best fit first.</p>
              <div className="flex justify-center gap-2"><Button onClick={onAdd}>Add jobs</Button><Button variant="outline" onClick={onBoard}>Go to Board</Button></div>
            </div>
          </div>
        )}
        {showRejected && <RejectedSection entries={rejected} jobs={jobs} line={line} onOpen={onOpen} say={setSaid} />}
      </div>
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
  </>);
}
