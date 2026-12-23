import { memo, useCallback, useEffect, useRef, useState, type Ref } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { BREAKDOWN_KEYS, canMove, copy, SNOOZABLE, STATUSES, Status, type JobDetail, type JobsData, type Outcome } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ArrowUpRight, MoreHorizontal } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { useApplyEnabled, useJob, useMarkViewed, useMarkWakeSeen, useRun, useSetStatus, useUndoMove } from '@/api/hooks';
import { notFound } from '@/api/client';
import { Badge, MetaLine, statusLabel } from '@/features/shared/MetaLine';
import { YoursBadge } from '@/features/shared/RatedBadge';
import { OutcomeDialog } from '@/features/shared/OutcomeDialog';
import { Progress } from '@/features/shared/Progress';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { jobInSentence, linkLabel, plural } from '@/lib/format';
import { readFold, saveFold } from '@/lib/folds';
import { useUserActive } from '@/lib/use-user-active';
import { DuplicateNote } from '@/features/shared/DuplicateNote';
import { SimilarNote } from '@/features/shared/SimilarNote';
import { CompanyHistory } from './CompanyHistory';
import { ApplicationSent } from './ApplicationSent';
import { FailedSource } from './FailedSource';
import { FollowUp } from './FollowUp';
import { FailureTail } from './RunHistory';
import { Rounds } from './Rounds';
import { focusAfterUndo } from '@/lib/return-focus';
import { moveFailedToast, moveToast, snoozeToast, targetLabel } from './moveToast';
import { SnoozeMenu, SnoozeSplit, type TriggerProps } from './SnoozeMenu';
import { SpecifyDialog } from './SpecifyDialog';
import { fullWake, readLast, saveLast, snoozeBody, untilFor, type SnoozeKey } from './snooze';
import { nextOnScreen, readAfterMove } from './afterMove';
import { useArchive } from './useArchive';
import { Company, companySummary, Description, handNoAi, KnowClient, Loading, Notes, Section, SECTIONS, Timeline, Why, type SectionKey } from './Sections';

// Jobs whose stale research this page load already asked the server to refresh: once per job, however often the panel renders or opens.
const staleAsked = new Set<number>();

// The status menu: this job's current status (the label it has everywhere else) and every move canMove allows except into Snoozed (the split
// button is the one way to snooze), with To decide on a Done job marked and a snoozed job's way back first, in its own group.
function statusItems(d: Pick<JobDetail, 'status' | 'snoozedFrom'> & { moved: boolean }) {
  const back = d.status === 'snoozed' ? (d.snoozedFrom ?? 'ingested') : null;
  const item = (s: Status) => (
    <SelectItem key={s} value={s}>
      {s === d.status ? statusLabel(s) : targetLabel(s)}
      {s === back && <>{' '}<span className="text-muted-foreground">where it was</span></>}
      {s === 'ingested' && d.status === 'done' && <>{' '}<span className="text-muted-foreground">clears the outcome</span></>}
    </SelectItem>
  );
  // STATUSES keeps Snoozed before Done (the Board's column order); the menu puts it last.
  // A copy the AI moved to Done is answered (OK, Not the same job), not moved back by hand: the server refuses it.
  const offered = STATUSES.filter((s) => s === d.status || (s !== 'snoozed' && canMove(d.status, s) && !(s === 'ingested' && d.moved))).sort((a, b) => +(a === 'snoozed') - +(b === 'snoozed'));
  return (
    <>
      {back && <SelectGroup><SelectLabel>Back to where it was</SelectLabel>{item(back)}</SelectGroup>}
      {offered.filter((s) => s !== back).map(item)}
    </>
  );
}

// Memoized: an open Radix Select repositions its list on every re-render, so a refetch of the job would move the options under the pointer.
const StatusMenu = memo(function StatusMenu({ triggerRef, onChange, ...d }: Parameters<typeof statusItems>[0] & { triggerRef: Ref<HTMLButtonElement>; onChange: (v: string) => void }) {
  return (
    <Select value={d.status} onValueChange={onChange}>
      <SelectTrigger ref={triggerRef} size="sm" className="max-sm:min-h-10" aria-label="Status"><SelectValue /></SelectTrigger>
      <SelectContent>{statusItems(d)}</SelectContent>
    </Select>
  );
});

// Under the title: the company, the posters it came through, or that the client is not named (design: header subtitle).
function Subtitle({ d }: { d: JobDetail }) {
  const chain = d.via.join(' → ');
  if (d.progress?.phase === 'finding') return <>{chain} → Finding client…</>;
  if (d.companySource === 'notNamed') return <><span className="text-mid">{d.company}</span>{!!d.via.length && <span className="text-muted-foreground"> · {copy.postedBy(d.via)}</span>}</>;
  // The company shown is a poster by key, from the post, a found client or a typed one: "posted by", never "Ladders · via Ladders".
  if (d.companySource === 'poster') return <span className="text-muted-foreground">{copy.postedBy(d.via)}</span>;
  if (d.company && chain) return <>{d.company}<span className="text-muted-foreground"> · via {chain}</span></>;
  return d.company;
}

// A research failure on a post that came through a poster (or whose chain is unknown, an old parse) can be researched under a typed name.
// `section`: the Company section is shown; when it shows not enough info, its own "I know the client" is the only one.
const knowClient = (d: JobDetail, section: boolean) =>
  d.error?.run === 'research' && (d.via.length > 0 || !d.parse?.postedBy) && !(section && d.companyResearch?.searchedAt) && <div className="mt-2"><KnowClient id={d.id} label="I know the client" /></div>;

const FOLDS = 'detail-folds'; // the user's own fold of Your history, on this browser

type SnoozeFrom = 'chevron' | 'change';

function Body({ d, onClose, onOpen, onLearned, onOpenRun, onChat }: { d: JobDetail; onClose: () => void; onOpen: (id: number) => void; onLearned: () => void; onOpenRun: (runId: number, jobId: number) => void; onChat: (jobId: number) => void }) {
  // Your history starts folded, open when a job there is this one or the user last left it open.
  const [closed, setClosed] = useState<Set<SectionKey>>(() => new Set(d.companyJobs?.some((o) => o.same) || readFold(FOLDS, 'history') === false ? [] : ['history']));
  const [pending, setPending] = useState(false);
  // `from`: which snooze button opened Specify, where focus goes back to when it is cancelled.
  const [specify, setSpecify] = useState<{ initial?: Date; from: SnoozeFrom } | null>(null);
  // Where focus goes once a snooze or a Wake now has swapped the split button and the strip: the button that took the used one's place.
  const [refocus, setRefocus] = useState<'snooze' | 'wake' | null>(null);
  const [last, setLast] = useState(readLast);
  const statusRef = useRef<HTMLButtonElement>(null);
  const run = useRun();
  const applyOn = useApplyEnabled();
  // ponytail: silent, the automatic ask is not the user's action; a refused or failed ask shows nothing and is tried again next page load.
  const { mutate: askStale } = useRun({ silent: true });
  const stale = !!d.companyResearch?.research?.stale;
  // Both automatic writes below wait for the user to act on the page: a link from another site lands here (/?job=3) with nobody there yet.
  const active = useUserActive();
  useEffect(() => {
    if (active && stale && !staleAsked.has(d.id)) {
      staleAsked.add(d.id);
      askStale({ id: d.id, kind: 'research', intent: 'stale' });
    }
  }, [active, stale, d.id, askStale]);
  // The panel showing this job's loaded detail is "opened", so the New mark clears. Silent: the user did not ask for it; the server's mark is idempotent.
  const { mutate: markViewed } = useMarkViewed({ silent: true });
  useEffect(() => {
    if (active && d.isNew) markViewed({ ids: [d.id] });
  }, [active, d.id, d.isNew, markViewed]);
  // Same for the Woke badge: opening the job is seeing it.
  const { mutate: markWakeSeen } = useMarkWakeSeen({ silent: true });
  useEffect(() => {
    if (active && d.wokeAt) markWakeSeen({ ids: [d.id] });
  }, [active, d.id, d.wokeAt, markWakeSeen]);
  // Where the panel goes after a move, decided before it starts (the moved row leaves its list as the move applies): go() on success, reopen() when Undo is clicked (none under Stay).
  // Archive closes under Stay too (as before).
  const qc = useQueryClient();
  const after = (archiving = false) => {
    const mode = readAfterMove();
    const next = mode === 'next' ? nextOnScreen(d.id, (n) => qc.getQueryData<JobsData>(['jobs'])?.jobs.some((j) => j.id === n && j.status === 'initialized' && !j.error && !j.stopped) === true) : null;
    // Sonner hands focus back to the page behind when the panel takes it from the Undo button, so it goes before the panel opens.
    const reopen = () => { const a = document.activeElement; if (a instanceof HTMLElement && a.closest('[data-sonner-toaster]')) a.blur(); onOpen(d.id); };
    return { go: mode === 'stay' ? (archiving ? onClose : () => undefined) : next != null ? () => onOpen(next) : onClose, reopen: mode === 'stay' ? undefined : reopen };
  };
  const archive = useArchive(d, onClose, () => after(true));
  // Silent: a refused move toasts below with Try again (the MutationCache would toast it a second time without that button).
  const setStatus = useSetStatus({ silent: true });
  const undoMove = useUndoMove();
  // mutateAsync, as "I applied": Undo runs after a later move or the panel's close; a refused Undo toasts from the MutationCache.
  const undo = (eventId: number, reopen?: () => void, then = reopen) => {
    const back = undoMove.mutateAsync({ id: d.id, eventId });
    // With the panel closed, the job's row takes focus once it is back where it was (search results move it between groups). A panel that
    // is open, or reopens, keeps focus itself.
    if (!reopen && !document.querySelector('[data-slot="sheet-content"]')) focusAfterUndo(`article[data-job-id="${d.id}"]`, back);
    void back.then(then, () => undefined);
  };
  const move = (to: Status, extra: { outcome?: Outcome; note?: string } = {}) => {
    const { go, reopen } = after();
    return setStatus.mutateAsync({ id: d.id, status: to, from: d.status, ...extra }).then(
      (r) => { moveToast(d, to, r.eventId, (id) => undo(id, reopen)); go(); return true; },
      (e: Error) => { moveFailedToast(d, e, () => void move(to, extra)); return false; },
    );
  };
  // One identity for StatusMenu's sake, always calling this render's closure.
  const pickStatus = useRef<((v: string) => void) | null>(null);
  pickStatus.current = (v) => (v === 'done' ? setPending(true) : void move(Status.parse(v)));
  const onStatus = useCallback((v: string) => pickStatus.current?.(v), []);
  // The button used goes with the status it was for, and focus with it (to the panel; the Inbox cards under it carry the same marks, so the query stays inside the sheet). Wait for the new status to show, then take the button that replaced it.
  useEffect(() => {
    if (!refocus || (d.status === 'snoozed') !== (refocus === 'snooze')) return;
    document.querySelector<HTMLElement>(`[data-slot="sheet-content"] [data-snooze-from="${refocus === 'snooze' ? 'change' : 'main'}"]`)?.focus();
    setRefocus(null);
  }, [refocus, d.status]);
  // Snooze (from the split button, the time menu, Specify or Change…) until a time computed now. A failed one tries again with a fresh time from
  // the menu, but from Specify the date may have passed, so Try again reopens the dialog.
  const snooze = (until: Date | null, retry: () => void) => {
    // Change… on a snoozed job keeps its status: nowhere to go.
    const { go, reopen } = d.status === 'snoozed' ? { go: () => undefined, reopen: undefined } : after();
    return setStatus.mutateAsync({ id: d.id, status: 'snoozed', from: d.status, ...snoozeBody(until) }).then(
      // A snooze undone from the toast while this panel is open: the toast's click took focus off the panel's buttons, so the one that returns takes it.
      (r) => { snoozeToast(d, until, r.eventId, (id) => undo(id, reopen, () => { setRefocus('wake'); reopen?.(); })); setRefocus('snooze'); go(); },
      (e: Error) => moveFailedToast(d, e, retry, 'snooze'),
    );
  };
  const snoozeFor = (key: SnoozeKey) => {
    saveLast(key); if (key !== 'forever') setLast(key);
    void snooze(untilFor(key, new Date()), () => snoozeFor(key));
  };
  const snoozeAt = (until: Date, from: SnoozeFrom) => { setSpecify(null); void snooze(until, () => setSpecify({ initial: until, from })); };
  const name = jobInSentence(d);
  const menu = (from: SnoozeFrom, trigger: (p: TriggerProps) => React.ReactNode) => <SnoozeMenu company={name} trigger={trigger} onPick={snoozeFor} onSpecify={() => setSpecify({ from })} />;
  // Only a hand toggle of history is remembered; Collapse all and Expand all are not.
  const toggle = (k: SectionKey) => { const x = new Set(closed); if (!x.delete(k)) x.add(k); setClosed(x); if (k === 'history') saveFold(FOLDS, k, x.has(k)); };
  // The toggle's label reads the other sections: history starting folded must not make it say Expand all.
  const othersClosed = [...closed].some((k) => k !== 'history');
  const rescore = () => run.mutate({ id: d.id, kind: 'score' });
  const sec = (k: SectionKey) => ({ closed: closed.has(k), onToggle: () => toggle(k) });
  // Only an Initialized job is wholly failed or still ingesting (no status, actions or sections yet); past Ingested a re-run's progress or failure shows inline above the sections.
  const working = d.status === 'initialized' && (!!d.error || !!d.progress);
  const readFailed = working && d.error?.run === 'read';

  // Shared by the header (a failed or in-progress job has no toolbar) and the toolbar; each site guards on d.url.
  const openPost = <Button size="sm" variant="outline" className="max-sm:min-h-10" asChild><a href={d.url} target="_blank" rel="noopener noreferrer"><ArrowUpRight />Open post</a></Button>;

  const head = (
    // A wrapping row, not a grid: on a narrow screen the status menu and Close drop under the title instead of squeezing it letter by letter.
    <div className="sticky top-0 z-10 flex flex-wrap items-start gap-x-3.5 gap-y-3 border-b bg-popover px-5 pt-4 pb-3">
      {/* A possible duplicate stopped before it was scored (only a job not on the board yet is flagged): a "-" tile says nothing. */}
      {!d.stopped && <ScoreTile className="size-16 shrink-0 rounded-xl text-[26px]" score={d.score} yours={d.ratedByYou === BREAKDOWN_KEYS.length} stale={d.stale} noProfile={d.noProfile && d.score == null} error={working && !!d.error} ingest={working && !!d.progress && !d.error} />}
      <div className="min-w-0 flex-1 basis-48">
        <SheetTitle className="text-lg leading-tight">{readFailed ? "Couldn't read this job post" : (d.title ?? (d.company ? 'Job' : linkLabel(d.url)))}</SheetTitle>
        {d.archived && <Badge className="mt-1 bg-mid-soft font-medium text-mid">Archived</Badge>}
        <SheetDescription className={readFailed ? 'break-all' : 'break-words'}>{readFailed ? d.url : <Subtitle d={d} />}</SheetDescription>
        {!working && <MetaLine job={d} followUp={false} />}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {!working && (
          <StatusMenu status={d.status} snoozedFrom={d.snoozedFrom} moved={!!d.moved} triggerRef={statusRef} onChange={onStatus} />
        )}
        {!working && SNOOZABLE.includes(d.status) && (
          <SnoozeSplit company={name} last={last} onPick={snoozeFor} onSpecify={() => setSpecify({ from: 'chevron' })} />
        )}
        {working && d.url !== '' && openPost}
        <Button variant="ghost" size="sm" className="max-sm:min-h-10" onClick={onClose}>Close</Button>
      </div>
    </div>
  );

  if (readFailed) return <>{head}<FailedSource job={d} onArchive={archive} /></>;
  if (working) return <>{head}<div className="px-5 pb-6">{!d.error && <h3 className="mt-5 mb-2 text-[13.5px] font-semibold">Progress</h3>}<Progress job={d} onFix={() => undefined} onArchive={archive} />{d.progress?.step === 3 && !d.progress.waiting && !d.error && <div className="mt-4 text-sm"><Loading progress={d.progress} /></div>}{knowClient(d, false)}{d.error?.kind === 'unknown' && <FailureTail id={d.id} run={d.error.run} />}</div></>;

  const rounds = d.rounds.length;
  const openRun = d.applying;
  // The ⋯ menu's three run actions, each on its own condition. The divider under them renders only when at least one of the three is
  // present, so it is written from those same conditions rather than from a proxy that happens to agree today; a fourth action must be
  // added to it by hand. Upgrade: build the items and the divider from one array when a fourth appears.
  const canRead = !d.stopped && d.url !== '';
  const canResearch = !d.stopped; // the one of the three with no condition of its own
  const canScore = !d.stopped && !handNoAi(d);
  return (
    <>
      {head}
      {d.status === 'snoozed' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-muted px-5 py-2.5 text-sm">
          <span className="min-w-0 flex-1">Snoozed{d.snoozeUntil ? <> until {fullWake(new Date(d.snoozeUntil))}</> : ', no wake date'}</span>
          <Button size="sm" variant="outline" className="max-sm:min-h-10" onClick={() => void move(d.snoozedFrom ?? 'ingested').then((ok) => ok && setRefocus('wake'))}>Wake now</Button>
          {menu('change', (p) => <Button size="sm" variant="outline" className="max-sm:min-h-10" data-snooze-from="change" {...p}>Change…</Button>)}
        </div>
      )}
      <FollowUp d={d} />
      <div className="flex flex-wrap gap-1.5 border-b px-5 py-2.5">
        {/* The job's open apply run (queued through a stopped form) shows in the run panel; off, only one at "Did it go through?" does. */}
        {openRun && (applyOn || openRun.state === 'confirm') && <Button size="sm" className="max-sm:min-h-10" onClick={() => onOpenRun(openRun.runId, d.id)}>Open run</Button>}
        <Button size="sm" variant="outline" className="max-sm:min-h-10" onClick={() => { onChat(d.id); onClose(); }}>💬 Chat</Button>
        {d.url !== '' && openPost}
        {/* The job's four actions, in the menu behind ⋯. A stopped copy is carried on only from its note: the three below would skip that
            decision, so its menu holds Archive alone — and no divider above it, which would draw an empty line. */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline" aria-label="More actions" className="max-sm:min-h-10"><MoreHorizontal /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {/* Reads the post again (pasted text if there is any, else the link); research and score follow. Not while a run is queued or running (`progress`). */}
            {canRead && <DropdownMenuItem disabled={run.isPending || !!d.progress} onSelect={() => run.mutate({ id: d.id, kind: 'read' })}>Re-read the post</DropdownMenuItem>}
            {/* Research then re-scores (NEXT); after a quick check skipped it, this is the way to research anyway (a plain run). Re-run research
                is a refresh: it researches the company again rather than reusing its record. Not while a run is queued or running. */}
            {canResearch && <DropdownMenuItem disabled={run.isPending || !!d.progress} onSelect={() => run.mutate(d.researchSkipped ? { id: d.id, kind: 'research' } : { id: d.id, kind: 'research', intent: 'refresh' })}>{d.researchSkipped ? 'Research now' : 'Re-run research'}</DropdownMenuItem>}
            {/* Its Why's Score it is the way: both would send two requests. */}
            {canScore && <DropdownMenuItem disabled={run.isPending} onSelect={rescore}>Re-score</DropdownMenuItem>}
            {(canRead || canResearch || canScore) && <DropdownMenuSeparator />}
            <DropdownMenuItem onSelect={archive}>{d.archived ? 'Restore' : 'Archive'}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button size="sm" variant="ghost" className="ml-auto max-sm:min-h-10" onClick={() => setClosed(othersClosed ? new Set() : new Set(SECTIONS))}>{othersClosed ? 'Expand all' : 'Collapse all'}</Button>
      </div>
      <div className="px-5 pb-6">
        <DuplicateNote job={d} onOpen={onOpen} detail />
        <SimilarNote job={d} onOpen={onOpen} />
        <CompanyHistory d={d} onOpen={onOpen} {...sec('history')} />
        {d.researchSkipped && <p className="mt-3 rounded-md bg-muted px-3 py-2 text-[13px] text-muted-foreground">{copy.researchSkipped(d.researchSkipped.reason)}</p>}
        {d.error?.run === 'read' ? <FailedSource job={d} onArchive={archive} inline /> : (d.error || d.progress) && <div className="mt-3"><Progress job={d} onFix={() => undefined} />{knowClient(d, true)}{d.error?.kind === 'unknown' && <FailureTail id={d.id} run={d.error.run} />}</div>}
        {d.stale && (
          <div className="mt-3 flex items-center gap-2 rounded-md bg-mid-soft px-3 py-2 text-[13px] text-mid">
            <span>{copy.staleProfile}</span>
            <Button size="sm" variant="outline" disabled={run.isPending} onClick={rescore}>Re-score</Button>
          </div>
        )}
        {/* Any job carrying a score keeps its Why, so a hand job you rated keeps it while a run is queued or after one fails. A hand job
            keeps it while its Score it runs too: focus on Score it then stays in the section. */}
        {(d.score != null || d.unscored || d.noProfile || (d.byHand && !d.error)) && (
          <Section
            title={d.score != null ? `Why ${d.score.toFixed(1)}` : d.unscored || (d.byHand && !d.noProfile) ? 'Score' : 'Why no score yet'}
            // The space keeps the trigger's name "Why 4.8 yours", not "Why 4.8yours"; a flex row draws no bare space.
            badge={d.scoreYours && <>{' '}<YoursBadge>{copy.yours.badge}</YoursBadge></>}
            summary={d.byHand && d.score == null && !d.error ? 'not scored yet' : 'strengths and gaps'} {...sec('why')}
          >
            <Why d={d} onLearned={onLearned} />
          </Section>
        )}
        <ApplicationSent d={d} onOpenRun={onOpenRun} />
        <Section title="Interview rounds" summary={rounds ? plural(rounds, 'round') : 'none yet'} {...sec('rounds')}><Rounds d={d} /></Section>
        <Section title="Job description" {...sec('jd')}><Description d={d} /></Section>
        <Section title="Company insights" summary={companySummary(d)} {...sec('company')}><Company d={d} /></Section>
        <Section title="Timeline" {...sec('timeline')}><Timeline d={d} /></Section>
        <Section title="Notes" {...sec('notes')}><Notes id={d.id} initial={d.notes} /></Section>
      </div>
      {specify && <SpecifyDialog company={name} initial={specify.initial} onSnooze={(until) => snoozeAt(until, specify.from)} onCancel={() => setSpecify(null)}
        // Radix would return focus to the menu item that opened it, which is gone; a snooze that took the button away is refocused by the effect above.
        onCloseAutoFocus={(e) => { e.preventDefault(); document.querySelector<HTMLElement>(`[data-slot="sheet-content"] [data-snooze-from="${specify.from}"]`)?.focus(); }} />}
      {pending && (
        <OutcomeDialog
          job={d}
          preset="Rejected"
          returnTo={statusRef}
          onCancel={() => setPending(false)}
          onConfirm={(outcome: Outcome, note) => { void move('done', { outcome, ...(note && { note }) }); setPending(false); }}
        />
      )}
    </>
  );
}

const NOTICE_BODY = 'grid justify-items-start gap-3 px-5 py-5 text-sm text-muted-foreground';
// The head of the panel for a job that is not on screen: the title and the job's number.
function NoticeHead({ id, title, onClose }: { id: number; title: string; onClose: () => void }) {
  return (
    <div className="flex items-start gap-3.5 border-b px-5 pt-4 pb-3">
      <div className="min-w-0 flex-1">
        <SheetTitle className="text-lg leading-tight">{title}</SheetTitle>
        <SheetDescription>Job #{id}</SheetDescription>
      </div>
      <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
    </div>
  );
}
// The panel for a job that is not on screen: a head with the title and the job's number, then what happened and what to do.
function Notice({ id, title, onClose, children }: { id: number; title: string; onClose: () => void; children: React.ReactNode }) {
  return <><NoticeHead id={id} title={title} onClose={onClose} /><div className={NOTICE_BODY}>{children}</div></>;
}
// Loading and "not here" share this one tree, so the status line stays mounted and its text changes in place: a live region that mounts
// together with its text is skipped by some screen readers.
function Missing({ id, gone, onClose, onInbox }: { id: number | null; gone: boolean; onClose: () => void; onInbox?: () => void }) {
  return (
    <>
      {gone && id != null ? <NoticeHead id={id} title="This job isn't here any more" onClose={onClose} /> : <SheetTitle className="sr-only">Job detail</SheetTitle>}
      <div className={NOTICE_BODY}>
        <p role="status">{gone ? 'It was deleted, or the link comes from a different copy of the app. Nothing else on this page is affected.' : 'Loading'}</p>
        {gone && onInbox && <Button onClick={onInbox}>Back to Inbox</Button>}
      </div>
    </>
  );
}

/** `onOpen` switches the panel to another job (a possible duplicate's other job); `onLearned` takes you to what the scorer learned. */
export function DetailSheet({ id, onClose, onOpen = () => undefined, onLearned = () => undefined, onOpenRun = () => undefined, onChat = () => undefined, onInbox }: { id: number | null; onClose: () => void; onOpen?: (id: number) => void; onLearned?: () => void; /** Opens an apply run in the run panel (Open run, the step-log link). */ onOpenRun?: (runId: number, jobId: number) => void; /** Opens the job's side chat (the sheet then closes). */ onChat?: (jobId: number) => void; /** "Back to Inbox" in the notice for a job that is not there: shows the Inbox and closes the job (one step for the caller). */ onInbox?: () => void }) {
  const { data, error, refetch } = useJob(id);
  const gone = id != null && notFound(error);
  return (
    <Sheet open={id != null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        showCloseButton={false} aria-describedby={undefined}
        // Radix hears Escape on the document before the focused element does: one inside a box with its own Escape (the client name box) is left to it.
        onEscapeKeyDown={(e) => { if (e.target instanceof Element && e.target.closest('[data-own-escape]')) e.preventDefault(); }}
        className="gap-0 overflow-y-auto overscroll-contain p-0 data-[side=right]:w-full data-[side=right]:max-w-full data-[side=right]:sm:w-[600px] data-[side=right]:sm:max-w-[600px]">
        {data && data.id === id ? <Body key={data.id} d={data} onClose={onClose} onOpen={onOpen} onLearned={onLearned} onOpenRun={onOpenRun} onChat={onChat} />
          : gone ? <Missing id={id} gone onClose={onClose} onInbox={onInbox} />
          : id != null && error ? (
            <Notice id={id} title="Couldn't load this job" onClose={onClose}>
              <p role="alert" className="text-lo">Something went wrong loading it.</p>
              <p>Check the connection (this app runs on your own machine) and try again. The link keeps its address, so reloading also retries.</p>
              <Button onClick={() => void refetch()}>Retry</Button>
            </Notice>
          ) : <Missing id={id} gone={false} onClose={onClose} />}
      </SheetContent>
    </Sheet>
  );
}
