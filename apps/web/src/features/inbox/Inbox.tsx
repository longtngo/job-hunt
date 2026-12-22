import { Fragment, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { awayApplying, BREAKDOWN_KEYS, copy, localDay, type JobSummary, type Outcome, type DuplicateEntry, type DupAuto, type ProfileData, type RejectedEntry, type Status } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { type Enqueued, useApplyEnabled, useEnqueue, useMarkViewed, useOnce, useSetStatus, useUndoMove } from '@/api/hooks';
import { MissingBasics, SKIP } from '@/features/applying/PanelCards';
import { companyLabel, jobInSentence } from '@/lib/format';
import { cn } from '@/lib/utils';
import { afterGone, focusAfterUndo, focusFallback, watchMoved } from '@/lib/return-focus';
import { Badge, MetaLine, NewChip, WokeBadge } from '@/features/shared/MetaLine';
import { HandLine, handLineShown } from '@/features/shared/HandLine';
import { OutcomeDialog } from '@/features/shared/OutcomeDialog';
import { AttentionTile, CopyMeta, DuplicateFooter, DuplicateNote } from '@/features/shared/DuplicateNote';
import { SimilarNote } from '@/features/shared/SimilarNote';
import { Progress } from '@/features/shared/Progress';
import { ChatButton } from '@/features/chat/ChatButton';
import { RatedBadge } from '@/features/shared/RatedBadge';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { inboxGroups } from './groups';
import { UpNext } from './UpNext';
import { Rail } from './Rail';
import { Folds, InboxSection, firstNames } from './InboxSection';
import { readFold, saveFold } from '@/lib/folds';
import { RejectedSection } from './Rejected';
import { moveFailedToast, moveToast, snoozeToast, targetLabel } from '@/features/detail/moveToast';
import { fullWake, readLast, saveLast, snoozeBody, untilFor, type SnoozeKey } from '@/features/detail/snooze';
import { SnoozeSplit } from '@/features/detail/SnoozeMenu';
import { SpecifyDialog } from '@/features/detail/SpecifyDialog';
import { upNext as upNextDue } from '@/lib/follow-up';
import { NoMatchBanner } from '@/features/shell/Banners';

export interface InboxProps {
  jobs: JobSummary[]; selectedId: number | null; onOpen: (id: number) => void; onAdd: () => void; onBoard: () => void; noProfile?: boolean;
  /** Opens an apply run in the run panel (Task 21's Apply for me). */
  onOpenRun?: (runId: number, jobId: number) => void;
  /** Opens the job's side chat (the card's 💬). */
  onChat?: (jobId: number) => void;
  /** Jobs rejected automatically, only those whose job is in `jobs`. */
  rejected: RejectedEntry[];
  /** Copies the AI moved to Done, only those whose job is in `jobs`; missing on an older API. */
  duplicates?: DuplicateEntry[];
  /** The user's copies setting; with none (not loaded yet) the section reads it as on at 85. */
  dup?: DupAuto;
  /** The user's auto-dismiss line. */
  line: number;
  /** Shows a learned rule on the Profile. */
  onRule?: (ruleId: number) => void;
  /** The active filter (trimmed): `jobs` and `rejected` already follow it. */
  filter?: string; onClearFilter?: () => void;
}

const FOLDS = 'jh.inboxFolded';
// Fold keys: each section's heading id, then Rejected's two groups (Duplicates, Low score). Snoozed starts folded, the rest open.
const SECTIONS = ['inbox-upnext', 'inbox-attention', 'inbox-todecide', 'inbox-reading', 'inbox-snoozed', 'inbox-rejected', 'inbox-rejected-dup', 'inbox-rejected-low'];
// Where focus rests when no row is left to take it: the To decide / Inbox clear heading, Up next, the filter input.
const HOMES = ['#inbox-todecide', '#inbox-upnext', 'input[aria-label="Filter"]'];
/** Focuses the first selector that matches an element on screen and takes focus (a hidden one is skipped; without checkVisibility, Safari
 * before 17.4, a hidden one is tried and refuses focus, so the next is tried). */
const focusFirst = (sels: string[]) => {
  for (const s of sels) {
    const el = document.querySelector<HTMLElement>(s);
    if (!el || !(el.checkVisibility?.() ?? true)) continue;
    el.focus();
    if (document.activeElement === el) return;
  }
};

export function Inbox({ jobs, selectedId, onOpen, onAdd, onBoard, noProfile, onOpenRun = () => undefined, onChat = () => undefined, rejected, duplicates = [], dup, line, onRule, filter = '', onClearFilter = () => undefined }: InboxProps) {
  const setStatus = useSetStatus();
  const applyOn = useApplyEnabled(); // off: no Apply for me, Select, bulk start, basics card or Open run
  const mark = useMarkViewed();
  const [passing, setPassing] = useState<JobSummary | null>(null);
  const [said, setSaid] = useState('');
  // Which sections are folded: the user's choice on this browser, else every one open but Snoozed.
  const [folded, setFolded] = useState(() => Object.fromEntries(SECTIONS.map((k) => [k, readFold(FOLDS, k) ?? k === 'inbox-snoozed'])));
  // Folding To decide ends Select: its bar, ticks and bulk basics card go with the rows.
  const setFold = (k: string, f: boolean) => { setFolded((m) => ({ ...m, [k]: f })); saveFold(FOLDS, k, f); if (f && k === 'inbox-todecide') endSelect(); };
  // After a confirmed pass, focus goes to the card taking its place, else the heading; "Inbox clear" takes it when the last one goes.
  const passTo = useRef<HTMLElement | null>(null);
  const clearTakesFocus = useRef(false);
  // A job the agent holds (queued through confirm) is in the Applying tab, out of every section here; Remove, Stop, a timeout or Couldn't
  // apply brings it back (a stopped run's job shows with Open run).
  const listed = jobs.filter((j) => !awayApplying(j));
  const { ready, initial, failed, working, snoozed } = inboxGroups(listed);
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
  // Hand-on order for the rows `ids`: the rows after the last of them first, then those before it, nearest first. A row of `ids` among
  // them is harmless: handOn acts only once every one of `ids` is gone, and a selector for a gone row matches nothing.
  const heirs = (ids: number[]) => {
    const all = ready.map((j) => j.id);
    const last = Math.max(...ids.map((id) => all.indexOf(id)));
    return [...all.slice(last + 1), ...all.slice(0, last).reverse()];
  };
  // Call when the rows `ids` may go (`moved`, from watchMoved, taken at the press). Once they are gone, focus that was lost (and not
  // moved by the user) goes to the first heir still shown, else a heading or the filter, else the side panel's tab (it covers the app on phones).
  const handOn = (ids: number[], moved: () => boolean = watchMoved()) => {
    const order = heirs(ids);
    afterGone(
      // Gone, and focus out of the toasts: an Undo button keeps focus through the toast's exit animation, then goes, and focus with it.
      () => !ids.some((id) => document.querySelector(`article[data-job-id="${id}"]`)) && !document.activeElement?.closest('[data-sonner-toaster]'),
      () => focusFirst([...order.map((id) => `article[data-job-id="${id}"]`), ...HOMES, 'aside [role="tab"][aria-selected="true"]']),
      moved,
    );
  };
  // No confirmation: a misclick is undone from the toast (the server accepts only this one move back to the Inbox).
  // mutateAsync, not mutate's callbacks: a second click before the first settles would drop the first toast. Errors toast from the MutationCache.
  // A refused Undo leaves the row gone and focus on <body> (the Undo button went, sonner hands back only when its last toast closes): hand on again.
  const undo = (j: JobSummary) => {
    const back = setStatus.mutateAsync({ id: j.id, status: 'ingested' });
    focusAfterUndo(`article[data-job-id="${j.id}"]`, back);
    back.catch(() => handOn([j.id], () => false));
  };
  const applied = (j: JobSummary) => {
    // The row leaves in this render (useJobs shows the move at once), so the hand-on runs at the press.
    handOn([j.id]);
    return setStatus.mutateAsync({ id: j.id, status: 'applied', from: j.status }).then(
      () => toast(`Moved ${jobInSentence(j)} to Applied.`, { duration: 6000, ...(j.status === 'ingested' && { action: { label: 'Undo', onClick: () => undo(j) } }) }),
      () => undefined,
    );
  };

  // Wake now: back to where the job was (To decide when it is not known), as the status menu's move: a toast with Undo, or Try again when refused.
  // Silent: the toast below carries the refusal (the MutationCache would toast it twice).
  const resumer = useSetStatus({ silent: true });
  const undoMove = useUndoMove();
  const resume = (j: JobSummary) => {
    const to: Status = j.snoozedFrom ?? 'ingested';
    // The row leaves at once (useJobs shows the move): focus goes to the next snoozed row, the heading, or a home when the section is gone.
    const moved = watchMoved();
    const next = snoozed.filter((x) => x.id !== j.id).map((x) => `[aria-labelledby="inbox-snoozed"] article[data-job-id="${x.id}"]`);
    afterGone(() => !document.querySelector(`[aria-labelledby="inbox-snoozed"] article[data-job-id="${j.id}"]`) && !document.activeElement?.closest('[data-sonner-toaster]'),
      () => focusFirst([...next, '#inbox-snoozed', ...HOMES]), moved);
    return resumer.mutateAsync({ id: j.id, status: to, from: j.status }).then(
      (r) => moveToast(j, to, r.eventId, (eventId) => void undoMove.mutateAsync({ id: j.id, eventId }).catch(() => undefined)),
      (e: Error) => moveFailedToast(j, e, () => void resume(j)),
    );
  };
  // Snooze from a card: the time is worked out now, the row leaves at once (focus to the next card), the toast carries Undo or Try again.
  const [specifying, setSpecifying] = useState<JobSummary | null>(null);
  const specifyCancelled = useRef(false);
  const snoozeUntil = (j: JobSummary, until: Date | null, retry: () => void) => {
    handOn([j.id]);
    return resumer.mutateAsync({ id: j.id, status: 'snoozed', from: j.status, ...snoozeBody(until) }).then(
      (r) => snoozeToast(j, until, r.eventId, (eventId) => {
        const back = undoMove.mutateAsync({ id: j.id, eventId });
        focusAfterUndo(`article[data-job-id="${j.id}"]`, back);
        back.catch(() => handOn([j.id], () => false)); // a refused Undo leaves the row gone: hand on again, as after I applied
      }),
      (e: Error) => moveFailedToast(j, e, retry, 'snooze'),
    );
  };
  const snoozeFor = (j: JobSummary, key: SnoozeKey) => {
    saveLast(key);
    void snoozeUntil(j, untilFor(key, new Date()), () => snoozeFor(j, key));
  };
  const snoozedRow = (j: JobSummary) => {
    const from = targetLabel(j.snoozedFrom ?? 'ingested');
    return (
      <article key={j.id} data-job-id={j.id} tabIndex={0} onClick={() => onOpen(j.id)}
        onKeyDown={(e) => { if (e.target === e.currentTarget && e.key === 'Enter') { e.preventDefault(); onOpen(j.id); } }}
        className={cn('mb-2 grid cursor-pointer grid-cols-[60px_minmax(0,1fr)] overflow-hidden rounded-lg border bg-card hover:border-primary/45 max-[700px]:grid-cols-[52px_minmax(0,1fr)] max-sm:[&_button]:min-h-10', selectedId === j.id && 'border-primary ring-1 ring-primary')}>
        <ScoreTile score={j.score} yours={j.ratedByYou === BREAKDOWN_KEYS.length} stale={j.stale} noProfile={!!noProfile && j.score == null} className="row-span-2 text-[21px] max-[700px]:row-span-1" />
        <div className="min-w-0 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5"><div className="min-w-0 truncate font-semibold">{companyLabel(j)}</div><Badge>Snoozed</Badge></div>
          <div className="text-[13px]">{j.title}</div>
          <div className="mt-1 text-[12.5px] text-muted-foreground">{j.snoozeUntil ? `Until ${fullWake(new Date(j.snoozeUntil))}` : 'Snoozed, no wake date'} · was {from}</div>
        </div>
        <div className="col-start-2 px-3.5 pb-2.5 max-[700px]:col-span-full max-[700px]:border-t max-[700px]:pt-2.5" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" aria-label={`Wake now, back to ${from}`} onClick={() => void resume(j)}>Wake now</Button>
        </div>
      </article>
    );
  };

  // Apply for me: a To decide row (ingested; the other groups are initialized) with a link to open (a by-hand job may have none) and no
  // open run (a stopped one has Open run; the server refuses a second run).
  // A job the agent already sent (back in the Inbox after an Undo) shows View application instead.
  const canApply = (j: JobSummary) => applyOn && j.status === 'ingested' && !!j.url && !j.applying && !j.agentApplied && !j.copyBlock;
  const qc = useQueryClient();
  const enqueue = useEnqueue();
  const { once, pending } = useOnce();
  const [selecting, setSelecting] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  // The ticked jobs still in To decide, best fit first: the queue runs them in this order.
  const chosen = ready.filter((j) => ticked.has(j.id) && canApply(j)).map((j) => j.id);
  const endSelect = () => { setSelecting(false); setTicked(new Set()); setBasics((x) => (x?.bulk ? null : x)); };
  // Waiting on the basics card: the ids to start, and whether they came from the Select bar.
  const [basics, setBasics] = useState<{ ids: number[]; bulk: boolean } | null>(null);
  // One toast per start: how many were queued (a bulk start) and each job refused, by name and why.
  const report = (res: Enqueued, bulk: boolean) => {
    const name = (id: number) => { const j = jobs.find((x) => x.id === id); return j ? jobInSentence(j) : 'a job'; };
    const parts = [...(bulk && res.queued.length ? [`Queued ${res.queued.length}`] : []), ...res.skipped.map((s) => s.why === 'already-submitted' ? `you already applied to ${jobs.find((x) => x.id === s.id)?.company ?? 'this company'} through the agent` : `couldn't start ${name(s.id)}: ${SKIP[s.why] ?? 'the queue did not take it'}`)];
    const text = parts.join('; ');
    if (text) toast(`${text[0].toUpperCase()}${text.slice(1)}.`);
  };
  const queue = async (ids: number[], bulk: boolean) => {
    const moved = watchMoved(); // at the press: `once` runs this at once
    const res = await enqueue.mutateAsync(ids);
    const q = res.queued.find((x) => x.jobId === ids[0]);
    // The screen settles first, in this task: the Select bar (its button holds focus) goes, or the run panel opens (below 900 px it covers
    // the rows), so the hand-on, which looks once on the next frame, sees what the user will see.
    flushSync(() => { if (bulk && res.queued.length) endSelect(); if (!bulk && q) onOpenRun(q.runId, q.jobId); });
    // Only queued rows go (a skipped one stays and is a valid heir); the list has refetched by now, so they are gone.
    if (res.queued.length) handOn(res.queued.map((q) => q.jobId), moved);
    report(res, bulk);
  };
  // ponytail: reads the profile the App keeps cached, no fetch of its own; with none cached yet the basics card shows (it loads the profile).
  // upgrade path: useProfile() here once every spec that renders the Inbox serves GET /profile.
  const confirmed = () => qc.getQueryData<ProfileData>(['profile'])?.apply?.basicsConfirmed === true;
  const start = (ids: number[], bulk: boolean) => {
    if (!confirmed()) { setBasics({ ids, bulk }); return; }
    once(bulk ? 'bulk' : `apply-${ids[0]}`, () => queue(ids, bulk));
  };
  // The card opens under the row (or the bar), below a phone screen's edge, and grows when its details load: keep it in view as it sizes
  // (scroll-mt-24 keeps its top clear of the Select bar, 84 px tall at 360 px wide).
  useEffect(() => {
    const card = basics && document.querySelector('[data-basics]');
    if (!card) return;
    const ro = new ResizeObserver(() => card.scrollIntoView({ block: 'nearest' }));
    ro.observe(card);
    return () => ro.disconnect();
  }, [basics]);
  const basicsCard = (b: { ids: number[]; bulk: boolean }) => (
    <div data-basics className={cn('mb-2 max-sm:[&_button]:min-h-10', b.bulk && 'scroll-mt-24')}>
      {/* It posts every id at once and calls onStarted when any was queued; with none it keeps open and says why. */}
      <MissingBasics
        jobIds={b.ids}
        onCancel={() => setBasics(null)}
        onStarted={(res) => {
          // The screen settles first, as in queue: the card (its button holds focus) and a bulk run's Select bar go, or the run panel opens.
          flushSync(() => { setBasics(null); if (b.bulk) endSelect(); else onOpenRun(res.queued[0].runId, res.queued[0].jobId); });
          // The user tabbed into the card, which unmounts: no press-time watcher would read anything but moved.
          handOn(res.queued.map((q) => q.jobId), () => false);
          report(res, b.bulk);
        }}
      />
    </div>
  );

  // On phones every row action (Apply for me, I applied, Pass, Retry, Give PDF or text, Not the same job, Apply anyway) is a 40 px touch target.
  const row = (j: JobSummary) => {
    const apply = canApply(j);
    const run = j.applying; // only a stopped run is still listed
    return (
    <Fragment key={j.id}>
    <article
      data-job-id={j.id}
      tabIndex={0}
      onClick={() => onOpen(j.id)}
      onKeyDown={(e) => {
        // preventDefault: the panel opens and focuses its status menu within this keydown, and the Enter's keypress would click it open.
        if (e.target === e.currentTarget && e.key === 'Enter') { e.preventDefault(); onOpen(j.id); }
      }}
      className={cn('relative mb-2 grid cursor-pointer grid-cols-[60px_minmax(0,1fr)] overflow-hidden rounded-lg border bg-card hover:border-primary/45 max-[700px]:grid-cols-[52px_minmax(0,1fr)] max-sm:[&_button]:min-h-10', selectedId === j.id && 'border-primary ring-1 ring-primary', j.stopped && 'border-l-[3px] border-l-warning')}
    >
      {/* The label is the hit area, 40 px on phones; a click on it (or the box) does not open the job. */}
      {selecting && apply && (
        <label className="absolute top-0 left-0 z-10 grid size-7 cursor-pointer place-items-center max-sm:size-10" onClick={(e) => e.stopPropagation()}>
          <input type="checkbox" aria-label="Select" className="size-4" checked={ticked.has(j.id)}
            onChange={(e) => { const next = new Set(ticked); if (e.target.checked) next.add(j.id); else next.delete(j.id); setTicked(next); }} />
        </label>
      )}
      {j.stopped ? <AttentionTile job={j} className="row-span-2 max-[700px]:row-span-1" /> : (
        <ScoreTile score={j.score} yours={j.ratedByYou === BREAKDOWN_KEYS.length} stale={j.stale} noProfile={!!noProfile && j.score == null} ingest={!!j.progress && !j.error && j.status === 'initialized'} error={!!j.error && j.status === 'initialized'} label={handLineShown(j) ? 'no score' : undefined} className="row-span-2 text-[21px] max-[700px]:row-span-1" />
      )}
      <div className="min-w-0 px-3.5 py-2.5">
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 truncate font-semibold">{companyLabel(j)}</div>
          {j.isNew && <NewChip />}
          {j.wokeAt && <WokeBadge id={j.id} />}
          <ChatButton jobId={j.id} company={companyLabel(j)} hasChat={j.hasChat} onChat={onChat} />
          {/* The click stays off the card; React bubbles the portalled menu's clicks here too. */}
          {j.status === 'ingested' && !j.stopped && <span onClick={(e) => e.stopPropagation()}><SnoozeSplit company={jobInSentence(j)} last={readLast()} onPick={(k) => snoozeFor(j, k)} onSpecify={() => { specifyCancelled.current = false; setSpecifying(j); }} /></span>}
        </div>
        <div className="text-[13px]">{j.title}</div>
        {j.status === 'initialized' ? <><Progress job={j} onFix={onOpen} />{j.stopped && <CopyMeta job={j} />}</> : (
          <>
            <MetaLine job={j} />
            <RatedBadge job={j} />
            {/* Two lines, and the whole of it on hover; the panel's Why section has it in full. */}
            {handLineShown(j) ? <HandLine job={j} noProfile={noProfile} /> : <div className="mt-1 line-clamp-2 wrap-anywhere text-[12.5px] text-muted-foreground" title={j.why || undefined}>{j.why || (j.unscored ? copy.notScored : noProfile ? 'No score yet: set up your profile.' : null)}</div>}
            {(j.progress || j.error) && <Progress job={j} onFix={onOpen} />}
          </>
        )}
        <DuplicateNote job={j} onOpen={onOpen} actions={!j.stopped} />
        <SimilarNote job={j} onOpen={onOpen} />
        {j.researchSkipped && <div className="mt-1 text-[12.5px] text-muted-foreground">{copy.researchSkipped(j.researchSkipped.reason)}</div>}
      </div>
      {j.stopped && <DuplicateFooter job={j} other={j.duplicateOf ? jobs.find((x) => x.id === j.duplicateOf!.id) : undefined} />}
      {j.status === 'ingested' && !j.stopped && (
        <div className="col-start-2 flex flex-wrap items-center gap-1.5 px-3.5 pb-2.5 max-[700px]:col-span-full max-[700px]:border-t max-[700px]:pt-2.5" onClick={(e) => e.stopPropagation()}>
          {run && applyOn && <Button size="sm" variant="link" className="px-1" onClick={() => onOpenRun(run.runId, j.id)}>Open run</Button>}
          {j.agentApplied && !run && <Button size="sm" onClick={() => onOpen(j.id)}>View application</Button>}
          {apply && <Button size="sm" disabled={pending(`apply-${j.id}`)} onClick={() => start([j.id], false)}>Apply for me</Button>}
          <Button size="sm" variant={apply || j.agentApplied ? 'outline' : 'default'} onClick={() => applied(j)}>I applied</Button>
          <Button size="sm" variant="outline" onClick={() => setPassing(j)}>Pass</Button>
        </div>
      )}
    </article>
    {basics && !basics.bulk && basics.ids[0] === j.id && basicsCard(basics)}
    </Fragment>
    );
  };

  const due = upNextDue(listed, localDay()).length;
  const deciding = ready.length + initial.length > 0;
  // Under a filter a section with no match is not shown, and "Inbox clear" or the 0-rejected copy never shows.
  const showDecide = deciding || !filter;
  const showRejected = rejected.length + duplicates.length > 0 || !filter;
  // Under a filter, OK or Not right on the last matching rejected job hides its section, heading and all, and focus falls to <body>:
  // it goes to the section above (To decide, else Up next), else the filter input. Left alone if the user put focus somewhere since.
  const rejectedWasShown = useRef(showRejected);
  useEffect(() => {
    const hid = rejectedWasShown.current && !showRejected;
    rejectedWasShown.current = showRejected;
    if (!hid || document.activeElement !== document.body) return;
    focusFirst(HOMES);
  });
  // The Rejected section's Undo status lines: here, so one said after a filter hid that section is still heard. First in both trees, so
  // React keeps this one element (a live region is announced only once mounted).
  const sr = <p role="status" className="sr-only">{said}</p>;
  if (!due && !showDecide && !showRejected && !snoozed.length) return <>{sr}<NoMatchBanner filter={filter} onClear={onClearFilter} /></>;
  const rail = [
    { id: 'inbox-upnext', label: 'Up next', count: due, disabled: !due },
    { id: 'inbox-todecide', label: 'To decide', count: ready.length, disabled: !showDecide },
    ...(snoozed.length ? [{ id: 'inbox-snoozed', label: 'Snoozed', count: snoozed.length, disabled: false }] : []),
    { id: 'inbox-rejected', label: copy.rejected.title, count: rejected.length + duplicates.length, disabled: !showRejected },
  ];

  // On phones every button on the page is a 40 px touch target.
  return (<>{sr}<Folds value={{ folded, setFold }}>
    <div className="mx-auto max-w-4xl p-4 max-sm:[&_button]:min-h-10 lg:grid lg:max-w-[1086px] lg:grid-cols-[210px_minmax(0,820px)] lg:items-start lg:gap-6">
      <Rail items={rail} onGo={(id) => { if (folded[id]) flushSync(() => setFold(id, false)); }} />
      <div className="min-w-0">
        <UpNext jobs={listed} onOpen={onOpen} />
        {deciding ? (
          <>
            {failed.length > 0 && <InboxSection id="inbox-attention" title="Needs your attention" count={failed.length} summary={firstNames(failed.map(companyLabel))} className="mb-5">{failed.map(row)}</InboxSection>}
            <InboxSection id="inbox-todecide" data-focus-home title="To decide" count={ready.length} summary={firstNames(ready.map(companyLabel))}
              sub={<span className="text-sm text-muted-foreground">{researched} researched, best fit first{newReady > 0 && ` · ${newReady} new`}</span>}
              actions={<>
                {shownNew.length > 1 && <Button size="sm" variant="outline" disabled={mark.isPending} onClick={(e) => markAll(e.currentTarget)}>Mark all viewed</Button>}
                {!selecting && ready.some(canApply) && <Button size="sm" variant="outline" onClick={() => setSelecting(true)}>Select</Button>}
              </>}>
            {selecting && (
              <div className="sticky top-0 z-10 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border bg-card px-2.5 py-2 shadow-sm max-sm:[&_button]:min-h-10">
                <b className="text-sm">{chosen.length} selected</b>
                <span className="text-sm text-muted-foreground">One at a time, best fit first</span>
                <div className="ml-auto flex gap-1.5">
                  <Button size="sm" disabled={!chosen.length || pending('bulk')} onClick={() => start(chosen, true)}>Apply for me ({chosen.length})</Button>
                  <Button size="sm" variant="ghost" onClick={endSelect}>Clear</Button>
                </div>
              </div>
            )}
            {/* Below the bar, not in it: a sticky card taller than a phone's screen would hide its own buttons. */}
            {selecting && basics?.bulk && basicsCard(basics)}
            {ready.length ? ready.map(row) : <p className="text-sm text-muted-foreground">Nothing researched yet.</p>}
            </InboxSection>
            {working.length > 0 && <InboxSection id="inbox-reading" title="Being read and researched" count={working.length} summary={firstNames(working.map(companyLabel))} className="mt-5">{working.map(row)}</InboxSection>}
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
        {snoozed.length > 0 && (
          <InboxSection id="inbox-snoozed" title="Snoozed" count={snoozed.length} summary={firstNames(snoozed.map(companyLabel))} className="mt-5"
            sub={<span className="text-sm text-muted-foreground">Snoozed jobs come back on their own at the time shown, or stay until you bring them back. Until then {applyOn && 'Apply for me, '}the re-score sweep and auto-dismiss skip them.</span>}>
            {snoozed.map(snoozedRow)}
          </InboxSection>
        )}
        {showRejected && <RejectedSection entries={rejected} duplicates={duplicates} dup={dup} jobs={jobs} line={line} onOpen={onOpen} onRule={onRule} say={setSaid} />}
      </div>
      {specifying && <SpecifyDialog company={jobInSentence(specifying)} onSnooze={(until) => { const j = specifying; setSpecifying(null); void snoozeUntil(j, until, () => setSpecifying(j)); }} onCancel={() => { specifyCancelled.current = true; setSpecifying(null); }}
        // Radix would return focus to the menu item, which is gone: a cancel goes back to that card's chevron; a snooze is handed on by snoozeUntil.
        onCloseAutoFocus={(e) => { e.preventDefault(); if (specifyCancelled.current) document.querySelector<HTMLElement>(`article[data-job-id="${specifying.id}"] [data-snooze-from="chevron"]`)?.focus(); }} />}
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
            setStatus.mutate({ id: passing.id, status: 'done', from: passing.status, outcome, ...(note && { note }) }); setPassing(null); }}
        />
      )}
    </div>
  </Folds></>);
}
