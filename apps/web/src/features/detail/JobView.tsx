import { useEffect, useId, useLayoutEffect, useRef, useState, type ElementType, type ReactNode, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronLeft, InfoIcon, XIcon } from 'lucide-react';
import { BREAKDOWN_KEYS, copy, daysSince, endedWord, localDay, statusLabel, type Ended, type JobDetail, type JobsData, type ProfileData, type Status } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { UNDO_MS, useApplyEnabled, useDupAnswer, useEnqueue, useMarkViewed, useMarkWakeSeen, useMoveBack, useOkRejected, useOnce, useRun, useSameCopy, useNotDuplicate, useSetStatus, useStaleOk, useUndoDupAnswer, useUndoMove, useUndoMoveBack, useUndoOk } from '@/api/hooks';
import { MissingBasics, SKIP } from '@/features/applying/PanelCards';
import { Badge } from '@/features/shared/MetaLine';
import { YoursBadge } from '@/features/shared/RatedBadge';
import { Progress } from '@/features/shared/Progress';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { ComparePosts, DuplicateNote } from '@/features/shared/DuplicateNote';
import { SimilarNote } from '@/features/shared/SimilarNote';
import { dayLabel, dueLabel } from '@/lib/follow-up';
import { jobInSentence, linkLabel, shortDate } from '@/lib/format';
import { focusAfterUndo, focusLost } from '@/lib/return-focus';
import { useCompact } from '@/lib/use-compact';
import { useUserActive } from '@/lib/use-user-active';
import { cn } from '@/lib/utils';
import { barPlace, JobTools, PlaceButtons, type Acts, type BarPlace, type BarProps, type Lists } from './ActionBar';
import { ApplicationSent } from './ApplicationSent';
import { CompanyHistory } from './CompanyHistory';
import { FailedSource } from './FailedSource';
import { FollowUpDialog, useFollowUp } from './FollowUp';
import { MoveNoteLine, noteRequest, type NoteRequest } from './MoveNote';
import { moveFailedToast, moveToast, snoozeToast } from './moveToast';
import { FailureTail } from './RunHistory';
import { Rounds } from './Rounds';
import { SpecifyDialog } from './SpecifyDialog';
import { fullWake, readLast, saveLast, snoozeBody, untilFor, type SnoozeKey } from './snooze';
import { nextOnScreen, readAfterMove } from './afterMove';
import { useArchive } from './useArchive';
import { Company, companySummary, Description, handNoAi, KnowClient, Loading, Notes, Timeline, Why } from './Sections';

// Jobs whose stale research this page load already asked the server to refresh: once per job, however often the view renders or opens.
const staleAsked = new Set<number>();
const ENDING: Record<Ended, { outcome: 'Abandoned' | 'Accepted' | 'Rejected'; ending?: 'noReply' | 'withdrew' }> = {
  passed: { outcome: 'Abandoned' }, noReply: { outcome: 'Abandoned', ending: 'noReply' }, withdrew: { outcome: 'Abandoned', ending: 'withdrew' }, accepted: { outcome: 'Accepted' }, rejected: { outcome: 'Rejected' },
};
type TabKey = 'why' | 'post' | 'company' | 'progress' | 'history';
type SnoozeFrom = 'main' | 'chevron' | 'change';

export interface JobViewProps {
  d: JobDetail;
  /** The jobs the app moved for you and still lists (GET /api/jobs): they take Keep out or Same job. */
  lists?: Lists;
  onClose: () => void;
  /** Switches the host to another job (the next one after a decision, another role at the company). */
  onOpen: (id: number) => void;
  onLearned: () => void;
  onOpenRun: (runId: number, jobId: number) => void;
  onChat: (jobId: number) => void;
  /** Opens the note box; the host keeps it, so it outlives this job's view. */
  onNote: (r: NoteRequest) => void;
  /** When the last decision was pressed: the host's, so it holds across the jobs it shows. */
  lastPress: RefObject<number>;
  /** The job's heading element: a host that is a dialog passes its title part. */
  Title?: ElementType;
}

// Under the title: the company, the posters it came through (never a name twice), or that the client is not named.
function Subtitle({ d }: { d: JobDetail }) {
  const chain = d.via.join(' → ');
  if (d.progress?.phase === 'finding') return <>{chain} → Finding client…</>;
  if (d.companySource === 'notNamed') return <><span className="text-mid">{d.company}</span>{!!d.via.length && <span className="text-muted-foreground"> · {copy.postedBy(d.via)}</span>}</>;
  // The company shown is a poster by key, from the post, a found client or a typed one: "posted by", never "Ladders · via Ladders".
  if (d.companySource === 'poster') return <span className="text-muted-foreground">{copy.postedBy(d.via)}</span>;
  const via = d.via.filter((v) => v !== d.company).join(' → ');
  if (d.company && via) return <>{d.company}<span className="text-muted-foreground"> · via {via}</span></>;
  return d.company;
}

// A research failure on a post that came through a poster (or whose chain is unknown, an old parse) can be researched under a typed name.
// `section`: the Company tab is on screen; when it shows not enough info, its own "I know the client" is the only one.
const knowClient = (d: JobDetail, section: boolean) =>
  d.error?.run === 'research' && (d.via.length > 0 || !d.parse?.postedBy) && !(section && d.companyResearch?.searchedAt) && <div className="mt-2"><KnowClient id={d.id} label="I know the client" /></div>;

const ago = (iso: string) => { const n = Math.max(0, daysSince(iso)); return n === 0 ? 'today' : n === 1 ? '1 day ago' : `${n} days ago`; };

/** Where the job is and since when, in a few words. */
function where(d: JobDetail, place: BarPlace, lists: Lists, today: string): string {
  if (d.status === 'snoozed') return d.snoozeUntil ? `Snoozed until ${fullWake(new Date(d.snoozeUntil))}` : 'Snoozed, no wake date';
  if (d.status === 'done') {
    if (d.ended && !d.moved) return `${endedWord(d.ended)} ${shortDate(d.statusChangedAt)}`;
    if (d.moved) return 'Looks like a job you already have';
    const e = lists.rejected.find((x) => x.jobId === d.id);
    return e ? `Below your score line of ${e.below}` : `${endedWord()} ${shortDate(d.statusChangedAt)}`;
  }
  if (d.stopped && d.duplicateOf) return d.matchFailed ? 'Copy check did not finish' : 'Maybe a job you already have';
  if (d.status === 'ingested' || d.status === 'initialized') {
    if (d.wokeAt) return `Back from snooze ${daysSince(d.wokeAt) > 0 ? shortDate(d.wokeAt) : 'today'}`;
    return d.movedBack ? copy.rejected.movedBack(daysSince(d.statusChangedAt) > 0 ? shortDate(d.statusChangedAt) : 'today') : `Added ${ago(d.statusChangedAt)}`;
  }
  const due = place === 'follow' && d.followUpOn && dueLabel(d.followUpOn, today);
  return `${statusLabel(d.status)} ${ago(d.statusChangedAt)}${due ? `. Follow-up ${due.toLowerCase()}` : ''}`;
}

/** The line under the facts that concerns the follow-up: the reason, the day, or that it is due. */
function followLine(d: JobDetail, place: BarPlace, today: string): { text: string; due?: boolean } | null {
  if (!d.followUpOn) return null;
  const reason = d.followUpReason ? `: ${d.followUpReason}` : '';
  const off = d.archived ? 'archived' : d.status === 'done' ? 'finished' : null;
  if (off) return { text: `Follow up on ${dayLabel(d.followUpOn)}${reason}. Not in Follow up while ${off}.` };
  // A due application says it where it says its stage.
  if (place === 'follow') return d.followUpReason ? { text: `Follow up: ${d.followUpReason}` } : null;
  const due = d.status !== 'snoozed' && dueLabel(d.followUpOn, today);
  return due ? { text: `Follow-up ${due.toLowerCase()}${reason}`, due: true } : { text: `Follow up on ${dayLabel(d.followUpOn)}${reason}` };
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return <section aria-labelledby={id} className="border-b py-3.5 last:border-b-0"><h3 id={id} className="mb-2 text-sm font-semibold">{title}</h3>{children}</section>;
}

export function JobView({ d, lists = { rejected: [] }, onClose, onOpen, onLearned, onOpenRun, onChat, onNote, lastPress, Title = 'h2' }: JobViewProps) {
  const root = useRef<HTMLDivElement>(null);
  const compact = useCompact();
  const today = localDay();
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
  // The job's view showing its loaded detail is "opened", so the New mark clears. Silent: the user did not ask for it; the server's mark is idempotent.
  const { mutate: markViewed } = useMarkViewed({ silent: true });
  useEffect(() => {
    if (active && d.isNew) markViewed({ ids: [d.id] });
  }, [active, d.id, d.isNew, markViewed]);
  // Same for the Woke badge: opening the job is seeing it.
  const { mutate: markWakeSeen } = useMarkWakeSeen({ silent: true });
  useEffect(() => {
    if (active && d.wokeAt) markWakeSeen({ ids: [d.id] });
  }, [active, d.id, d.wokeAt, markWakeSeen]);

  // Focus was in this view and what had it is gone (a move swapped the buttons): the button that took its place (Snooze, Change date, the
  // bell), else the heading. Never left on the page's body, where the next key would go nowhere.
  // "Was on the bar": set by a decision, and by focus entering the toolbar; focus moving elsewhere in the view clears it.
  const had = useRef(false);
  const slot = () => root.current?.querySelector<HTMLElement>('[data-act="delay"], [data-act="stage"]') ?? root.current?.querySelector<HTMLElement>('[data-job-title]');
  useLayoutEffect(() => {
    if (had.current && focusLost(root.current)) slot()?.focus();
  });
  // A job that opens with focus on nothing (its panel was still loading, or it took the last one's place) starts on its heading.
  useLayoutEffect(() => { if (focusLost(root.current)) root.current?.querySelector<HTMLElement>('[data-job-title]')?.focus(); }, []);
  // An Undo pressed on a message while this view is open: the message goes, so once the job is back the same button takes focus.
  const [undone, setUndone] = useState<Status | null>(null);
  useEffect(() => {
    if (undone !== d.status) return;
    slot()?.focus();
    setUndone(null);
  });

  // Where the host goes after a move, decided before it starts (the moved row leaves its list as the move applies): go() on success, reopen() when Undo is clicked (none under Stay).
  // Archive closes under Stay too.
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
  // With no view of a job left on screen, the job's row takes focus once it is back where it was; one that is open, or reopens, keeps focus itself.
  const backFocus = (back: Promise<unknown>) => { if (!document.querySelector('[data-job-view]')) focusAfterUndo(`article[data-job-id="${d.id}"]`, back); };
  // mutateAsync: Undo runs after a later move or the view's close; a refused Undo toasts from the MutationCache.
  const undo = (eventId: number, reopen?: () => void) => {
    const back = undoMove.mutateAsync({ id: d.id, eventId });
    if (!reopen) backFocus(back);
    void back.then(() => { setUndone(d.status); reopen?.(); }, () => undefined);
  };
  const move = (to: Status, finish?: Ended) => {
    const { go, reopen } = after();
    void setStatus.mutateAsync({ id: d.id, status: to, from: d.status, ...(finish && ENDING[finish]) }).then(
      (r) => { moveToast(d, to, r.eventId, (id) => undo(id, reopen), finish && { ended: finish, note: (eventId) => onNote(noteRequest(d, eventId, finish)) }); go(); },
      (e: Error) => moveFailedToast(d, e, () => move(to, finish)),
    );
  };
  // Snooze (from the bar, a menu, Pick a date or Change date) until a time computed now. A failed one tries again with a fresh time from the
  // menu, but from Pick a date the date may have passed, so Try again reopens the dialog.
  const [last, setLast] = useState(readLast);
  const [specify, setSpecify] = useState<{ initial?: Date; from: SnoozeFrom } | null>(null);
  const snooze = (until: Date | null, retry: () => void) => {
    // Changing a snoozed job's date keeps its status: nowhere to go.
    const { go, reopen } = d.status === 'snoozed' ? { go: () => undefined, reopen: undefined } : after();
    void setStatus.mutateAsync({ id: d.id, status: 'snoozed', from: d.status, ...snoozeBody(until) }).then(
      (r) => { snoozeToast(d, until, r.eventId, (id) => undo(id, reopen)); go(); },
      (e: Error) => moveFailedToast(d, e, retry, 'snooze'),
    );
  };
  const snoozeFor = (key: SnoozeKey) => {
    saveLast(key); if (key !== 'forever') setLast(key);
    snooze(untilFor(key, new Date()), () => snoozeFor(key));
  };
  const snoozeAt = (until: Date, from: SnoozeFrom) => { setSpecify(null); snooze(until, () => setSpecify({ initial: until, from })); };

  // The answers on a job the app moved for you, or holds as a copy: each acts at once, with its Undo.
  const ok = useOkRejected();
  const undoOk = useUndoOk();
  const back = useMoveBack(d.id);
  const undoBack = useUndoMoveBack();
  const answer = useDupAnswer(d.id);
  const undoAnswer = useUndoDupAnswer(d.id);
  const same = useSameCopy();
  const notDuplicate = useNotDuplicate();
  const rejected = lists.rejected.find((e) => e.jobId === d.id);
  const listed = lists.duplicates?.find((e) => e.jobId === d.id);
  const sentence = jobInSentence(d, true);
  const answered = (p: Promise<unknown>, text: string, takeBack: () => Promise<unknown>) => void p.then(
    () => toast(text, { duration: UNDO_MS, action: { label: 'Undo', onClick: () => backFocus(takeBack()) } }),
    () => undefined, // the MutationCache toasts the server's message
  );
  const keepOut = () => {
    if (!rejected) return;
    const items = [{ jobId: d.id, eventId: rejected.eventId }];
    answered(ok.mutateAsync({ items }), copy.rejected.okToast(sentence), () => undoOk.mutateAsync({ items }));
  };
  const moveIn = () => { if (rejected) answered(back.mutateAsync({ eventId: rejected.eventId }), copy.rejected.backToast(sentence), () => undoBack.mutateAsync(d.id)); };
  const sameJob = () => {
    if (d.stopped) return void same.mutateAsync(d.id).then(({ eventId }) => toast(copy.copies.sameToast(sentence), { duration: UNDO_MS, action: { label: 'Undo', onClick: () => undo(eventId) } }), () => undefined);
    if (!listed) return;
    const items = [{ jobId: d.id, eventId: listed.eventId }];
    answered(ok.mutateAsync({ items: items.map((i) => ({ ...i, same: true as const })) }), copy.rejected.okToast(sentence), () => undoOk.mutateAsync({ items }));
  };
  const different = () => {
    if (d.stopped || !d.moved) return notDuplicate.mutate(d.id);
    const { eventId } = d.moved;
    answered(answer.mutateAsync({ same: false, eventId }), copy.rejected.backToast(sentence), () => undoAnswer.mutateAsync({ eventId }));
  };

  // Apply for me, as the Inbox starts it: the four basics first when they were never confirmed.
  const enqueue = useEnqueue();
  const { once, pending } = useOnce();
  const [basics, setBasics] = useState(false);
  const canApply = applyOn && d.status === 'ingested' && !!d.url && !d.applying && !d.agentApplied && !d.copyBlock;
  const refused = (skipped: { why: string }[]) => {
    for (const s of skipped) toast(s.why === 'already-submitted' ? `You already applied to ${d.company ?? 'this company'} through the agent.` : `Couldn't start ${jobInSentence(d)}: ${SKIP[s.why] ?? 'the queue did not take it'}.`);
  };
  const applyForMe = () => {
    if (qc.getQueryData<ProfileData>(['profile'])?.apply?.basicsConfirmed !== true) return setBasics(true);
    once('apply', async () => {
      const res = await enqueue.mutateAsync([d.id]);
      if (res.queued[0]) onOpenRun(res.queued[0].runId, d.id);
      refused(res.skipped);
    });
  };

  const follow = useFollowUp(d);
  const [followAt, setFollowAt] = useState<'date' | 'reason' | null>(null);
  const staleOk = useStaleOk();

  // A second press within 350 ms of the last decision is a double press that landed on what replaced it: it does nothing.
  const decide = <A extends unknown[]>(f: (...a: A) => void) => (...a: A) => {
    const now = performance.now();
    if (now - lastPress.current < 350) return;
    lastPress.current = now;
    had.current = true;
    f(...a);
  };
  const rescore = () => run.mutate({ id: d.id, kind: 'score' });
  const openRun = d.applying;
  const runOpen = !!openRun && (applyOn || openRun.state === 'confirm');
  const place = barPlace(d, lists, today);
  const act: Acts = {
    pass: decide(() => move('done', 'passed')),
    applied: decide(() => move('applied')),
    applyForMe: decide(applyForMe),
    openRun: () => { if (openRun) onOpenRun(openRun.runId, d.id); },
    move: decide((to: Status) => move(to)),
    finish: decide((ended: Ended) => move('done', ended)),
    snooze: decide(snoozeFor),
    specify: (from) => setSpecify({ from }),
    keepOut: decide(keepOut), moveIn: decide(moveIn), same: decide(sameJob), different: decide(different),
    followDialog: setFollowAt,
    ask: () => { onChat(d.id); onClose(); },
    archive: () => void archive(),
    // Reads the post again (pasted text if there is any, else the link); research and score follow.
    read: () => run.mutate({ id: d.id, kind: 'read' }),
    // Research then re-scores; after a quick check skipped it, this is the way to research anyway (a plain run), else a refresh.
    research: () => run.mutate(d.researchSkipped ? { id: d.id, kind: 'research' } : { id: d.id, kind: 'research', intent: 'refresh' }),
    score: rescore,
  };
  // Only an Initialized job is wholly failed or still ingesting (no actions or tabs yet); past Ingested a re-run's progress or failure shows under the heading.
  const working = d.status === 'initialized' && (!!d.error || !!d.progress);
  const readFailed = working && d.error?.run === 'read';
  // A stopped copy is carried on only from its note: the three runs would skip that decision.
  const runs = { read: !d.stopped && d.url !== '', research: !d.stopped, score: !d.stopped && !handNoAi(d), busy: run.isPending || !!d.progress, sending: setStatus.isPending || pending('apply') };
  const bar: BarProps = { d, place, compact, act, followUp: { ...follow, inDays: decide(follow.inDays), save: decide(follow.save) }, last, canApply, runOpen, listedCopy: !!listed, runs };

  // A copy waiting on you, or moved by the AI, opens on the two posts side by side.
  const compared = !!d.duplicateOf && (d.stopped || !!d.moved) && d.matchConfidence !== undefined && !d.matchFailed ? d.duplicateOf : null;
  const [tab, setTab] = useState<TabKey>('why');
  // A tab is drawn on its first visit and then kept: what was typed in it survives a look at another.
  const [seen, setSeen] = useState<ReadonlySet<TabKey>>(() => new Set<TabKey>(['why']));
  const pick = (k: string) => { setTab(k as TabKey); setSeen((s) => new Set(s).add(k as TabKey)); };
  const history = d.company ? (d.companyJobs?.length ?? 0) : 0;
  const researchFailed = d.error?.run === 'research';
  const rounds = d.rounds.length;
  const hasWhy = d.score != null || d.unscored || d.noProfile || (d.byHand && !d.error);
  const count = (n: number) => <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground">{n}</span>;
  const tabs: { k: TabKey; label: ReactNode; title?: string; body: ReactNode }[] = [
    {
      k: 'why', label: compared ? 'Compare' : d.score != null ? `Why ${d.score.toFixed(1)}` : 'Why',
      body: (
        <div className="grid gap-3">
          {compared && <ComparePosts job={d} orig={compared} otherJob={qc.getQueryData<JobsData>(['jobs'])?.jobs.find((j) => j.id === compared.id)} confidence={d.matchConfidence!} moved={!!d.moved} />}
          {/* A hand job keeps its Why while its Score it runs: focus on Score it then stays in the tab. */}
          {hasWhy ? <Why d={d} onLearned={onLearned} /> : !compared && <p>No score yet.</p>}
        </div>
      ),
    },
    { k: 'post', label: 'Job post', body: <Description d={d} /> },
    {
      k: 'company', title: researchFailed ? 'Research failed' : companySummary(d),
      label: <>Company{researchFailed && <><span aria-hidden className="size-2 rounded-full bg-mid" /><span className="sr-only">, research failed</span></>}</>,
      body: <Company d={d} />,
    },
    {
      k: 'progress', title: rounds ? `${rounds} interview round${rounds === 1 ? '' : 's'}` : undefined,
      label: <>Progress{!!rounds && <> {count(rounds)}</>}</>,
      body: (
        <>
          <ApplicationSent d={d} onOpenRun={onOpenRun} />
          <Block title="Interview rounds"><Rounds d={d} /></Block>
          <Block title="Timeline"><Timeline d={d} /><MoveNoteLine d={d} onNote={onNote} /></Block>
          <Block title="Notes"><Notes id={d.id} initial={d.notes} /></Block>
        </>
      ),
    },
    ...(history ? [{ k: 'history' as const, title: `${history} other job${history === 1 ? '' : 's'} here`, label: <>History {count(history)}</>, body: <CompanyHistory d={d} onOpen={onOpen} /> }] : []),
  ];
  const shown = tabs.some((t) => t.k === tab) ? tab : 'why';

  const close = compact
    ? <Button variant="ghost" className="h-11" aria-label="Close" onClick={onClose}><ChevronLeft />Back</Button>
    : <Button variant="ghost" className="size-9" aria-label="Close" title="Close" onClick={onClose}><XIcon /></Button>;
  const toolbar = `Actions for ${jobInSentence(d)}`;
  const line = followLine(d, place, today);
  const nextRound = d.nextRound;
  const specifyFrom = specify?.from;
  const trigger = (from: string | undefined) => root.current?.querySelector<HTMLElement>(`[data-snooze-from="${from}"]`) ?? root.current?.querySelector<HTMLElement>('[data-act="delay"], [data-job-title]');

  return (
    <div ref={root} data-job-view className="@container flex h-full min-h-0 flex-col text-sm" onFocusCapture={(e) => { if (e.currentTarget.contains(e.target)) had.current = !!e.target.closest('[role="toolbar"]'); }}>
      {compact ? (
        <div className="flex items-center gap-1 border-b px-2 py-1">{close}<span className="flex-1" />{!working && <JobTools {...bar} />}</div>
      ) : (
        <div {...(!working && { role: 'toolbar', 'aria-label': toolbar })} className="flex items-center gap-2 border-b px-4 py-2 @max-[700px]:gap-1 @max-[700px]:px-3">
          {!working && <PlaceButtons {...bar} />}
          <span className="flex-1" />
          {!working && <JobTools {...bar} />}
          {close}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-4 pb-8 max-sm:px-4" data-job-scroll>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <Title tabIndex={-1} data-job-title className="text-xl leading-tight font-semibold wrap-anywhere outline-none">{readFailed ? "Couldn't read this job post" : (d.title ?? (d.company ? 'Job' : linkLabel(d.url)))}</Title>
            {d.archived && <Badge className="mt-1 bg-mid-soft font-medium text-mid">Archived</Badge>}
            <p data-slot="job-subtitle" className={cn('mt-1', readFailed ? 'break-all' : 'break-words')}>{readFailed ? d.url : <Subtitle d={d} />}</p>
          </div>
          {/* A possible duplicate stopped before it was scored says nothing with a "-" tile. */}
          {!d.stopped && (
            <div className="grid shrink-0 justify-items-center gap-1">
              <ScoreTile className="size-14 rounded-xl text-xl" score={d.score} yours={d.ratedByYou === BREAKDOWN_KEYS.length} stale={d.stale} noProfile={d.noProfile && d.score == null} error={working && !!d.error} ingest={working && !!d.progress && !d.error} />
              {d.scoreYours && <YoursBadge>{copy.yours.badge}</YoursBadge>}
            </div>
          )}
        </div>
        {!working && (
          <>
            <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="font-semibold">{d.salaryShort == null || d.salaryShort === copy.notListed ? copy.salaryNotListed : d.salaryShort}</span>
              <span>{[...new Set([d.workMode, d.location === copy.notListed ? null : d.location].filter(Boolean))].join(', ') || copy.locationNotListed}</span>
              <span className={place === 'follow' ? 'text-mid' : 'text-muted-foreground'}>{where(d, place, lists, today)}</span>
              {nextRound && <span className="font-semibold">{nextRound.kind}{nextRound.scheduledAt && `: ${shortDate(nextRound.scheduledAt)}`}</span>}
              {d.dealbreakerHit && <Badge className="bg-lo-soft text-lo">Dealbreaker</Badge>}
            </p>
            {line && <p className={cn('mt-1 wrap-anywhere', line.due ? 'text-mid' : 'text-muted-foreground')}>{line.text}</p>}
          </>
        )}
        {readFailed ? <FailedSource job={d} onArchive={archive} />
          : working ? (
            <div>{!d.error && <h3 className="mt-5 mb-2 text-sm font-semibold">Progress</h3>}<Progress job={d} onFix={() => undefined} onArchive={archive} retry="Try again" />{d.progress?.step === 3 && !d.progress.waiting && !d.error && <div className="mt-4"><Loading progress={d.progress} /></div>}{knowClient(d, false)}{d.error?.kind === 'unknown' && <FailureTail id={d.id} run={d.error.run} />}</div>
          ) : (
            <>
              {d.error?.run === 'read' ? <FailedSource job={d} onArchive={archive} inline /> : (d.error || d.progress) && <div className="mt-3" role="status"><Progress job={d} onFix={() => undefined} retry="Try again" />{knowClient(d, shown === 'company')}{d.error?.kind === 'unknown' && <FailureTail id={d.id} run={d.error.run} />}</div>}
              {basics && <div className="mt-3"><MissingBasics jobIds={[d.id]} onCancel={() => setBasics(false)} onStarted={(res) => { setBasics(false); onOpenRun(res.queued[0].runId, d.id); refused(res.skipped); }} /></div>}
              {place === 'filtered' && rejected && (
                <div className="mt-3 flex gap-2 rounded-md bg-new-soft px-3 py-2 text-new">
                  <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <p className="min-w-0 wrap-anywhere">{copy.rejected.reason(rejected.score, rejected.below, rejected.refresh, false)}{rejected.rule ? ` ${copy.rejected.ruleLead} ${rejected.rule.text}` : rejected.dealbreaker ? ` ${copy.rejected.userDealbreaker(rejected.dealbreaker)}` : ''}</p>
                </div>
              )}
              <DuplicateNote job={d} onOpen={onOpen} detail barred />
              <SimilarNote job={d} onOpen={onOpen} info />
              {d.researchSkipped && <p className="mt-3 rounded-md bg-muted px-3 py-2 text-muted-foreground">{copy.researchSkipped(d.researchSkipped.reason)}</p>}
              {d.stale && (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md bg-mid-soft px-3 py-2 text-mid">
                  <span className="min-w-0 flex-1">{copy.staleProfile}</span>
                  <Button variant="outline" className="h-9 max-sm:h-11" disabled={run.isPending} onClick={rescore}>Score again</Button>
                  <Button variant="ghost" className="h-9 max-sm:h-11" onClick={() => staleOk.mutate({ ids: [d.id] })}>Keep it</Button>
                </div>
              )}
              <Tabs value={shown} onValueChange={pick} className="mt-4 gap-4">
                <TabsList variant="line" aria-label="About this job" className="w-full justify-start gap-5 overflow-x-auto border-b p-0 group-data-horizontal/tabs:h-11 max-sm:gap-3 @max-[400px]:gap-2 @max-[370px]:[&_button]:text-xs">
                  {tabs.map((t) => <TabsTrigger key={t.k} value={t.k} title={t.title} className="h-11 flex-none px-0 text-sm group-data-horizontal/tabs:after:bottom-0">{t.label}</TabsTrigger>)}
                </TabsList>
                {tabs.map((t) => (seen.has(t.k) || t.k === shown) && <TabsContent key={t.k} value={t.k} forceMount hidden={t.k !== shown} tabIndex={-1}>{t.body}</TabsContent>)}
              </Tabs>
            </>
          )}
      </div>
      {compact && !working && <div role="toolbar" aria-label={toolbar} className="flex items-center gap-2 border-t px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] @max-[400px]:gap-1 @max-[400px]:px-2 @max-[400px]:[&_a]:px-2 @max-[400px]:[&_button]:px-2"><PlaceButtons {...bar} /></div>}
      {followAt && <FollowUpDialog d={d} focus={followAt} onClose={() => setFollowAt(null)} onCloseAutoFocus={(e) => { e.preventDefault(); root.current?.querySelector<HTMLElement>('[data-act="bell"], [data-act="delay"], [data-job-title]')?.focus(); }} />}
      {specify && <SpecifyDialog company={jobInSentence(d)} initial={specify.initial} onSnooze={(until) => snoozeAt(until, specify.from)} onCancel={() => setSpecify(null)}
        // Radix would return focus to the menu item that opened it, which is gone.
        onCloseAutoFocus={(e) => { e.preventDefault(); trigger(specifyFrom)?.focus(); }} />}
    </div>
  );
}
