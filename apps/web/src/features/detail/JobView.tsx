import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SAID, toast } from '@/lib/messages';
import { ChevronLeft, ChevronRight, InfoIcon, XIcon } from 'lucide-react';
import { flushSync } from 'react-dom';
import { BREAKDOWN_KEYS, copy, daysSince, endedWord, localDay, statusLabel, type BreakdownKey, type Ended, type JobDetail, type JobsData, type LinkResult, type ProfileData, type RejectedEntry, type Status, type YourScoresPatch } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { jobQuery, useApplyEnabled, useCareer, useDupAnswer, stillSo, useEnqueue, useMarkViewed, useMarkWakeSeen, useMoveBack, useOkRejected, useOnce, useRun, useSameCopy, useNotDuplicate, useSetScores, useSetStatus, useStaleOk, useUndoDupAnswer, useUndoLink, useUndoNotDuplicate, useUndoMove, useUndoMoveBack, useUndoOk } from '@/api/hooks';
import { standingOf, jobAndStanding } from '@/lib/folded';
import { useTakeOut } from '@/features/shared/use-take-out';
import { comparing, returning, shownJob, takenFromCompare } from './other-posts';
import { api } from '@/api/client';
import { JobResumeTab } from '@/features/resumes/JobResumeTab';
import { ResumeNav } from '@/features/resumes/open-review';
import { MissingBasics, SKIP, skippedText } from '@/features/applying/PanelCards';
import { Badge } from '@/features/shared/MetaLine';
import { YoursBadge } from '@/features/shared/RatedBadge';
import { Quoted, useQuoteIds } from '@/features/shared/Quoted';
import { Progress } from '@/features/shared/Progress';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { ComparePosts, CopyMark, DuplicateNote, OtherLink, copyMark, lookState, oneOthers, severalLooks, showColumn, useAnswering, useAnsweredLine, useDifferent, useLooksInTable, useSayAnswered } from '@/features/shared/DuplicateNote';
import { SimilarNote } from '@/features/shared/SimilarNote';
import { dayLabel, dueLabel } from '@/lib/follow-up';
import { clock, dayOrToday, jobInSentence, linkLabel, shortDate, siteName } from '@/lib/format';
import { focusAfterUndo, focusLost, focusShown } from '@/lib/return-focus';
import { useCompact } from '@/lib/use-compact';
import { useUserActive } from '@/lib/use-user-active';
import { byPointer, refused as showRefused, tooSoon } from '@/lib/too-soon';
import { cn } from '@/lib/utils';
import { barPlace, JobTools, PlaceButtons, Toolbar, type Acts, type BarPlace, type BarProps, type Lists } from './ActionBar';
import { CompanyName, type CompanyLink } from '@/features/company/CompanyName';
import { CompanyHistory } from './CompanyHistory';
import { FailedSource } from './FailedSource';
import { FollowUpDialog, useFollowUp } from './FollowUp';
import { MoveNoteLine, useSaveNote, type NoteRequest } from './MoveNote';
import { moveFailedToast, moveToast, snoozeToast, targetLabel } from './moveToast';
import { FailureTail } from './RunHistory';
import { Rounds } from './Rounds';
import { SameJobDialog, titled } from './SameJob';
import { SpecifyDialog } from './SpecifyDialog';
import { fullWake, readLast, saveLast, snoozeBody, untilFor, type SnoozeKey } from './snooze';
import { afterMove, decision, useAfterMove } from './afterMove';
import { useArchive } from './useArchive';
import { JobBar, MessageBar } from '@/features/shell/MessageBar';
import { jobControl, jobPanel } from './job-control';
import { Skills } from './Skills';
import { Company, companySummary, Description, handNoAi, KnowClient, Loading, Notes, Why } from './Sections';
import { SentQuestion, Timeline } from './Timeline';
import { SentNav } from './sent-nav';

// Jobs whose stale research this page load already asked the server to refresh: once per job, however often the view renders or opens.
const staleAsked = new Set<number>();
// Jobs whose Keep out is being sent: by job, so leaving it and coming back does not send a second.
const keeping = new Set<number>();
export const ENDING: Record<Ended, { outcome: 'Abandoned' | 'Accepted' | 'Rejected'; ending?: 'noReply' | 'withdrew' }> = {
  passed: { outcome: 'Abandoned' }, noReply: { outcome: 'Abandoned', ending: 'noReply' }, withdrew: { outcome: 'Abandoned', ending: 'withdrew' }, accepted: { outcome: 'Accepted' }, rejected: { outcome: 'Rejected' },
};
type TabKey = 'why' | 'skills' | 'resume' | 'post' | 'company' | 'progress' | 'history';
type SnoozeFrom = 'main' | 'chevron' | 'change';

export interface JobViewProps {
  d: JobDetail;
  /** The jobs the app moved for you and still lists (GET /api/jobs): they take Keep out or Same job. */
  lists?: Lists;
  /** It was waiting in To decide when it came up, and `lists.closed` has it now: it keeps To decide's buttons until the person moves on. */
  closedUnder?: boolean;
  /** The list has it among the jobs to decide, and it was opened as one. */
  toDecide?: boolean;
  /** Closes the job. After a move that closes it, given the job that was next in the list: its row takes focus. */
  onClose: (next?: unknown) => void;
  /** The list or column the job is in, in its order. */
  rows?: number[];
  /** A move to this status keeps the job open (DetailSheet). */
  stays?: (to: Status) => boolean;
  /** Marks where the person is; the answer says later whether they are still there. */
  still?: () => () => boolean;
  /** Where an Undo takes the person: the job, in its own list. */
  onReturn?: (id: number) => void;
  /** Switches the host to another job: the next one after a decision, the same one again after Undo. */
  onOpen: (id: number) => void;
  /** Follows a link to another job (the same company, a possible copy): a place to go Back from. */
  onLink?: (id: number) => void;
  /** The words of the control that closes the job; none where nothing closes it (the pane beside the list). Unset: an X. */
  back?: string | null;
  /** The words of the way back from a folded link's Compare (backlog 289), drawn at every width. */
  linkBack?: string;
  /** Opens a folded link from this job's other posts. */
  onCompare?: (copy: number) => void;
  /** To its company's page, where the company has one. */
  companyLink?: CompanyLink;
  /** Previous and next in the list the job is in. */
  step?: ReactNode;
  /** The job is on screen but the user has not asked for it (the first one, on arrival): nothing is marked or asked for. */
  quiet?: boolean;
  onLearned: () => void;
  /** Opens the setting that filtered the job: a selector in Settings. */
  onRule?: (target: string) => void;
  onOpenRun: (runId: number, jobId: number) => void;
  onChat: (jobId: number) => void;
  /** Opens the note box; the host keeps it, so it outlives this job's view. */
  onNote: (r: NoteRequest) => void;
  /** When the last decision was pressed: the host's, so it holds across the jobs it shows. */
  lastPress: RefObject<number>;
  /** The job an answer opened in the answered one's place, until its view takes it. */
  opened: RefObject<number | null>;
}

// Under the title: the company, the posters it came through (never a name twice), or that the client is not named.
function Subtitle({ d, link }: { d: JobDetail; link?: CompanyLink }) {
  const chain = d.via.join(' → ');
  if (d.progress?.phase === 'finding') return <>{chain} → Finding client…</>;
  // The company shown is a poster, or research found none: the client is not named, and the posters are how the job came.
  if (unnamed(d)) return <><span>{copy.clientNotNamed}</span>{!!chain && <span className="text-muted-foreground"> via {chain}</span>}</>;
  const via = d.via.filter((v) => v !== d.company).join(' → ');
  const name = d.company && <CompanyName name={d.company} link={link} />;
  return name && via ? <>{name}<span className="text-muted-foreground"> via {via}</span></> : name;
}
const unnamed = (d: JobDetail) => d.companySource === 'notNamed' || d.companySource === 'poster';
// The user can name the client where none is named, or research failed on a post that came through a poster (or whose chain is unknown, an old parse).
const canName = (d: JobDetail) => d.progress?.phase !== 'finding' && (unnamed(d) || (d.error?.run === 'research' && (d.via.length > 0 || !d.parse?.postedBy)));

/** The calm (i) box: each line on its own. */
const InfoBox = ({ children, ...mark }: { children: ReactNode; 'data-closed-note'?: true; 'data-moved-back-note'?: true; 'data-back-note'?: true }) => (
  <div {...mark} className="mt-3 flex gap-2 rounded-md bg-new-soft px-3 py-2">
    <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-new" />
    <p className="min-w-0 wrap-anywhere">{children}</p>
  </div>
);
/** What the last check of a waiting job said; a result this page does not know says nothing. */
function checkLine({ postCheck: c, url }: JobDetail): { text: string; warn?: true } | null {
  if (c?.result === 'open') return { text: copy.closedPost.open(dayOrToday(c.at)) };
  if (c?.result === 'signed_out') return { text: copy.closedPost.signedOut, warn: true };
  if (c?.result === 'blocked') return { text: copy.closedPost.blocked(siteName(url)) };
  return null;
}

const ago = (iso: string) => { const n = Math.max(0, daysSince(iso)); return n === 0 ? 'today' : n === 1 ? '1 day ago' : `${n} days ago`; };

/** Where the job is and since when, in a few words. */
function where(d: JobDetail, place: BarPlace, lists: Lists, today: string): string {
  if (d.status === 'snoozed') return d.snoozeUntil ? `Snoozed until ${fullWake(new Date(d.snoozeUntil))}` : 'Snoozed, no wake date';
  if (d.status === 'done') {
    const closed = lists.closed?.find((x) => x.jobId === d.id);
    if (closed) return copy.rejected.movedOn(dayOrToday(closed.at));
    if (d.sameCopy) return `Same job as another ${shortDate(d.statusChangedAt)}`;
    if (d.ended && !d.moved) return `${endedWord(d.ended)} ${shortDate(d.statusChangedAt)}`;
    if (d.moved) return d.matchedBy === 'post' ? copy.copies.known : 'Looks like a job you already have';
    const e = lists.rejected.find((x) => x.jobId === d.id);
    return e ? `Below your score line of ${e.below}` : `${endedWord()} ${shortDate(d.statusChangedAt)}`;
  }
  if (d.stopped && d.duplicateOf) return d.matchedBy === 'post' ? copy.copies.known : d.matchFailed ? 'Copy check did not finish' : 'Maybe a job you already have';
  if (d.status === 'ingested' || d.status === 'initialized') {
    if (d.wokeAt) return `Back from snooze ${dayOrToday(d.wokeAt)}`;
    if (d.backFrom !== undefined) return copy.closedPost.backOn(dayOrToday(d.statusChangedAt));
    return d.movedBack ? copy.rejected.movedBack(dayOrToday(d.statusChangedAt)) : `Added ${ago(d.statusChangedAt)}`;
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

/** Where in Settings the thing that filtered the job is: the learned rule, the dealbreaker, else the score line. */
const ruleTarget = (e: RejectedEntry) => (e.rule ? (e.rule.id === null || e.rule.deleted ? '#learning h2' : `#rule-${e.rule.id}`) : e.dealbreaker ? '#preferences h2' : '#auto-dismiss h2');

const sameSecond = (iso: string | null | undefined, at: Date | null) => Math.floor((iso ? Date.parse(iso) : 0) / 1000) === Math.floor((at?.getTime() ?? 0) / 1000);

function Block({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return <section aria-labelledby={id} className="pt-6 first:pt-0"><h3 id={id} className="mb-2 text-sm font-semibold">{title}</h3>{children}</section>;
}

/** The post's line aimed at applicants (muted) or only at an AI (amber), as its chip under the title is coloured. */
const POST_LINE = {
  word: { chip: 'Post asks for a word', notice: "Mention it yourself. The agent won't add it.", tone: 'bg-muted text-muted-foreground', rule: 'border-border', words: 'text-foreground' },
  ai: { chip: 'Post has a line for AI', notice: 'Only AI is asked. Leave it out.', tone: 'bg-mid-soft text-mid', rule: 'border-mid', words: 'text-mid' },
} as const;

/** The line in the Job post tab, where the chip sends focus. */
function PostLineBlock({ line }: { line: NonNullable<JobDetail['postLine']> }) {
  const ids = useQuoteIds();
  const c = POST_LINE[line.kind];
  return (
    <div data-post-line tabIndex={-1} role="group" aria-labelledby={`${ids.caption} ${ids.quote} ${ids.notice}`} className={cn('mb-3 grid grid-cols-[minmax(0,1fr)] gap-1 rounded-md px-3 py-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50', line.kind === 'ai' ? 'bg-mid-soft' : 'bg-muted')}>
      <Quoted from="The job post says:" text={line.quote} of="job post line" ids={ids} rule={c.rule} />
      <div id={ids.notice} className={cn('text-sm font-semibold', c.words)}>{c.notice}</div>
    </div>
  );
}

export function JobView({ d: read, closedUnder, toDecide, lists = { rejected: [] }, onClose, onOpen, onLink = onOpen, back: backLabel, linkBack = 'Back', onCompare = onLink, companyLink, step, quiet, rows, still = () => () => true, onReturn = onOpen, onLearned, onRule, onOpenRun, onChat, onNote, lastPress, opened, stays }: JobViewProps) {
  const closed = lists.closed?.find((e) => e.jobId === read.id);
  const under = !!closedUnder && !!closed;
  // Read before the list was, after a closing or a move made elsewhere: it says done, and no list yet says why. It is drawn as it
  // waited, and the list is read at once to settle it.
  const ahead = !!toDecide && read.status === 'done' && !closed && !lists.rejected.some((e) => e.jobId === read.id) && !lists.duplicates?.some((e) => e.jobId === read.id);
  const qc = useQueryClient();
  useEffect(() => { if (ahead) void qc.invalidateQueries({ queryKey: ['jobs'] }); }, [ahead, qc]);
  // Read again after the closing, it is drawn as it waited: every button moves it from To decide, which the server accepts.
  const waited = useRef(read);
  if (read.status === 'ingested') waited.current = read;
  // What the facts line of a waiting job is made of.
  const { statusChangedAt, movedBack, wokeAt, backFrom } = waited.current;
  const d: JobDetail = ahead || (under && read.status === 'done') ? { ...read, status: 'ingested', statusChangedAt, movedBack, wokeAt, backFrom } : read;
  const root = useRef<HTMLDivElement>(null);
  const compact = useCompact();
  const jobBar = useContext(JobBar);
  const today = localDay();
  const run = useRun();
  const applyOn = useApplyEnabled();
  // ponytail: silent, the automatic ask is not the user's action; a refused or failed ask shows nothing and is tried again next page load.
  const { mutate: askStale } = useRun({ silent: true });
  const stale = !!d.companyResearch?.research?.stale;
  // Both automatic writes below wait for the user to act on the page: a link from another site lands here (/?job=3) with nobody there yet.
  const active = useUserActive() && !quiet;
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

  // Only a control on the bar that itself went away while it had focus (a move swapped the buttons) sends focus on: to the heading, never to
  // the button in its place, which a second Enter would press. A user who had left it, and then a refetch, moves nothing.
  const held = useRef<HTMLButtonElement | null>(null);
  const heading = () => root.current?.querySelector<HTMLElement>('[data-job-title]');
  useLayoutEffect(() => {
    if (!held.current || held.current.isConnected || !focusLost(root.current)) return;
    held.current = null;
    heading()?.focus();
  });
  const focusIn = (e: FocusEvent) => { if (e.currentTarget.contains(e.target)) held.current = e.target.closest('[role="toolbar"]') ? (e.target as HTMLButtonElement) : null; };
  // Focus leaving for somewhere in this job's own menu or box is not the user leaving the button; nor is a button going disabled or away.
  const focusOut = (e: FocusEvent) => {
    const t = e.target, over = (e.relatedTarget as Element | null)?.closest('[role="menu"], [role="dialog"]');
    if (over && !over.contains(e.currentTarget)) return;
    queueMicrotask(() => { if (held.current === t && held.current.isConnected && !held.current.disabled) held.current = null; });
  };
  // A key held down repeats onto whatever takes focus next (the next job's button, a menu's first entry): only its first press counts.
  const noRepeat = (e: KeyboardEvent) => {
    if (!e.repeat || (e.key !== 'Enter' && e.key !== ' ') || !(e.target as Element).closest('button, a, [role="menuitem"]')) return;
    e.preventDefault();
    e.stopPropagation();
  };
  // A job that opens with focus on nothing (its panel was still loading, or it took the last one's place) starts on its heading. Beside
  // the list only when the focus was in the job: a row passed in the list leaves it on nothing for a moment, and it stays with the list.
  useLayoutEffect(() => {
    const beside = document.activeElement === document.body && root.current?.closest('[data-job-host]');
    if (!beside && focusLost(root.current)) heading()?.focus();
  }, []);
  // An Undo pressed on a message while this view is open: the message goes, so once the job is back its heading takes focus.
  const [undone, setUndone] = useState<Status | null>(null);
  useEffect(() => {
    if (undone !== d.status) return;
    heading()?.focus();
    setUndone(null);
  });

  // When this job took the place of one just answered: its button stands where the pressed one did. A job the person opened has no such time.
  const arrived = useRef(-Infinity);
  useLayoutEffect(() => {
    if (opened.current === d.id) arrived.current = Date.now();
    opened.current = null;
  }, []);
  // The page that folds under the person is a new one under their pointer: its answers take no press that was aimed at the old buttons.
  const wasFolded = useRef(!!read.foldedInto);
  useLayoutEffect(() => {
    if (!wasFolded.current && read.foldedInto) arrived.current = Date.now();
    wasFolded.current = !!read.foldedInto;
  }, [!!read.foldedInto]);

  // Where the host goes after a move, decided before it starts (the moved row leaves its list as the move applies): go() on success, reopen() when Undo is clicked (none under Stay).
  // Archive closes under Stay too.
  const after = (archiving = false) => afterMove({ ids: rows ?? [], id: d.id, archiving, still, open: (id) => { opened.current = id; onOpen(id); }, close: onClose, back: onReturn });
  const archive = useArchive(d, onClose, () => after(true));
  // The job a decision here opens next is read ahead, so it shows at the answer and does not wait behind the list's own read. Kept an hour: a post may be read
  // for longer than the 5 minutes an unused read is kept.
  const then = decision(rows ?? [], d.id, useAfterMove());
  const nextId = then.to === 'open' ? then.id : null;
  useEffect(() => { if (nextId !== null) void qc.prefetchQuery({ ...jobQuery(nextId), gcTime: 3_600_000 }); }, [nextId, qc]);
  // Silent: a refused move toasts below with Try again (the MutationCache would toast it a second time without that button).
  const setStatus = useSetStatus({ silent: true });
  const undoMove = useUndoMove();
  const saveNote = useSaveNote();
  // With no view of a job left on screen, the job's row takes focus once it is back where it was; one that is open, or reopens, keeps focus itself.
  const backFocus = (back: Promise<unknown>) => {
    if (!document.querySelector('[data-job-view]')) return focusAfterUndo(`article[data-job-id="${d.id}"]`, back);
    // Pressed on the message: the job's title, not nothing. From a key, focus stays where it is.
    void back.then(() => { if (focusLost(null) || document.activeElement?.closest('[data-message-bar]')) focusShown(); }, () => undefined);
  };
  // mutateAsync: Undo runs after a later move or the view's close; a refused one is said by the message.
  const undo = (eventId: number, reopen?: () => () => void) => {
    const back = undoMove.mutateAsync({ id: d.id, eventId });
    const arrive = reopen?.();
    if (!arrive) backFocus(back);
    void back.then(() => { setUndone(d.status); arrive?.(); }, () => undefined);
    return back;
  };
  const move = (to: Status, finish?: Ended) => {
    // A job that only changed columns on the Board stays open, whatever the setting says.
    const { go, reopen } = stays?.(to) ? { go: () => undefined, reopen: undefined } : after();
    void setStatus.mutateAsync({ id: d.id, status: to, from: d.status, ...(finish && ENDING[finish]) }).then(
      (r) => { moveToast(d, to, r.eventId, (id) => undo(id, reopen), finish && { ended: finish, save: saveNote }, r.followUpCleared, under && to === 'applied' ? `${jobInSentence(d, true)} marked applied.` : undefined); go(); },
      (e: Error) => moveFailedToast(d, e, () => move(to, finish)),
    );
  };
  // Snooze (from the bar, a menu, Pick a date or Change date) until a time computed now. A failed one tries again with a fresh time from the
  // menu, but from Pick a date the date may have passed, so Try again reopens the dialog.
  const [last, setLast] = useState(readLast);
  const [specify, setSpecify] = useState<{ initial?: Date; from: SnoozeFrom } | null>(null);
  const snooze = (until: Date | null, retry: () => void) => {
    // Changing a snoozed job's date keeps its status: nowhere to go.
    const again = d.status === 'snoozed';
    const { go, reopen } = again ? { go: () => undefined, reopen: undefined } : after();
    const send = (to: Date | null) => setStatus.mutateAsync({ id: d.id, status: 'snoozed', from: again ? d.status : 'snoozed', ...snoozeBody(to) });
    const old = d.snoozeUntil ? new Date(d.snoozeUntil) : null;
    const change = () => {
      // An old time already passed cannot be snoozed to: the job comes back awake where it was.
      const woken = d.snoozedFrom ?? 'ingested';
      const back: Promise<unknown> = stillSo(d.id, (now) => now.status === 'snoozed' && sameSecond(now.snoozeUntil, until)).then((): Promise<unknown> => (old && old.getTime() <= Date.now()
        ? setStatus.mutateAsync({ id: d.id, status: woken, from: 'snoozed' }).then(() => `The old wake time has passed: ${jobInSentence(d)} is back in ${targetLabel(woken)}.`)
        : send(old)));
      focusAfterUndo(() => jobControl(), back, jobPanel);
      return back;
    };
    void setStatus.mutateAsync({ id: d.id, status: 'snoozed', from: d.status, ...snoozeBody(until) }).then(
      (r) => { snoozeToast(d, until, r.eventId, (id) => undo(id, reopen), again ? change : undefined, under && until ? `${jobInSentence(d, true)} snoozed until ${fullWake(until)}.` : undefined); go(); },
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
  const differentWaiting = useDifferent();
  const sayAnswered = useSayAnswered();
  const answeredLine = useAnsweredLine(d, onLink);
  const undoNotDuplicate = useUndoNotDuplicate();
  const rejected = lists.rejected.find((e) => e.jobId === d.id);
  const listed = lists.duplicates?.find((e) => e.jobId === d.id);
  const sentence = jobInSentence(d, true);
  // `where`: the list the job is in again once the answer is taken back. An answer is a decision: "After you decide" runs on it too.
  const answered = <T,>(send: () => Promise<T>, text: string, takeBack: (sent: T) => Promise<unknown>, where = 'Filtered', { go, reopen } = after()) => {
    void send().then(
      (sent) => {
        toast(text, { undo: { said: `${sentence} is back in ${where}.`, failed: `Couldn't undo the answer on ${jobInSentence(d)}.`, run: () => {
          const undone = takeBack(sent);
          const arrive = reopen?.();
          if (arrive) void undone.then(arrive, () => undefined);
          else if (document.querySelector('[data-job-view]')) focusAfterUndo(() => jobControl(), undone, jobPanel);
          else backFocus(undone);
          return undone;
        } } });
        go();
      },
      () => undefined, // the MutationCache toasts a refusal
    );
  };
  // What Filtered lists it by, where the two buttons answer it: its closing first, as the server does.
  const aside = closed ?? rejected;
  const keepOut = () => {
    if (!aside || keeping.has(d.id)) return;
    keeping.add(d.id);
    const items = [{ jobId: d.id, eventId: aside.eventId }];
    answered(() => ok.mutateAsync({ items }).finally(() => keeping.delete(d.id)), copy.rejected.okToast(sentence), () => undoOk.mutateAsync({ items }));
  };
  const moveIn = () => { if (aside) answered(() => back.mutateAsync({ eventId: aside.eventId }), copy.rejected.backToast(sentence), (sent) => undoBack.mutateAsync({ id: d.id, eventId: sent.eventId })); };
  // Save and move to Inbox: the scores are saved by now, so a move that fails says that they stay. Undo puts back the job, then the ratings.
  const moveInSilently = useMoveBack(d.id, { silent: true });
  const putScores = useSetScores(d.id, { silent: true });
  // Asked at the press: the scores are saved first, and the person may have gone on by then.
  const moveScored = (at = after()) => (before: YourScoresPatch, sent: YourScoresPatch) => {
    if (!rejected) return Promise.resolve();
    let move: Promise<{ eventId?: number }> = Promise.resolve({});
    const send = () => {
      move = moveInSilently.mutateAsync({ eventId: rejected.eventId });
      move.catch((e: Error) => toast.error(`Your scores are saved, but ${jobInSentence(d)} could not be moved to your Inbox. ${e.message}`));
      return move;
    };
    answered(send, copy.rejected.backToast(sentence), async (went) => {
      await undoBack.mutateAsync({ id: d.id, eventId: went.eventId });
      try {
        // Only what still holds the value this saved: a rating changed again since stays.
        const now = (await api<JobDetail>('GET', `jobs/${d.id}`)).yourScores ?? {};
        const restore = Object.fromEntries(Object.entries(before).filter(([k]) => (now[k as BreakdownKey] ?? null) === sent[k as BreakdownKey])) as YourScoresPatch;
        if (Object.keys(restore).length) await putScores.mutateAsync(restore);
      } catch (e) {
        toast.error(`${sentence} is back in Filtered, but your new scores stayed. ${(e as Error).message}`);
        return SAID;
      }
    }, 'Filtered', at);
    return move.catch(() => undefined);
  };
  // A link folded into a job you have (backlog 289): the page closes on either answer, and the row beside it takes focus.
  const folded = d.foldedInto;
  const takeOut = useTakeOut();
  const answering = useAnswering();
  const closeLink = () => {
    const links = (qc.getQueryData<JobsData>(['jobs'])?.folded ?? []).filter((f) => f.waiting);
    const i = links.findIndex((f) => f.jobId === d.id);
    const here = still();
    // Read at the press: once answered, the link is not among them.
    return () => { if (here()) onClose(i < 0 ? undefined : ((links[i + 1] ?? links[i - 1])?.jobId ?? null)); };
  };
  // Back in Filtered, or, answered from the job, on that job's heading.
  const linkUndone = (back: Promise<unknown>) => focusAfterUndo(() => document.querySelector<HTMLElement>(`[data-job-view="${folded!.job.id}"] [data-other-posts] h3`) ?? document.querySelector<HTMLElement>(`article[data-job-id="${d.id}"]`), back);
  const linkSame = () => {
    if (!folded?.waiting || answering) return;
    const items = [{ jobId: d.id, eventId: folded.eventId }];
    const close = closeLink();
    void ok.mutateAsync({ items: [{ ...items[0]!, same: true as const }] }).then(() => {
      toast(copy.folded.stays([folded.job.title, jobInSentence(folded.job)].filter(Boolean).join(', ')), { undo: { said: copy.folded.clearedBack(1), failed: copy.folded.clearFailed(1), run: () => {
        const back = undoOk.mutateAsync({ items });
        linkUndone(back);
        return back;
      } } });
      close();
    }, () => undefined);
  };
  const linkDifferent = () => {
    if (answering) return;
    const close = closeLink();
    void takeOut(d, folded!.waiting ? copy.rejected.undoBack(sentence) : copy.folded.linkBack, linkUndone)
      .then((taken) => { if (taken) { takenFromCompare(d.id); close(); } });
  };
  const sameJob = () => {
    if (folded) return linkSame();
    if (d.stopped) {
      const { go, reopen } = after();
      return void same.mutateAsync(d.id).then(({ eventId, into }) => { const to = into ?? d.duplicateOf; if (d.duplicateOf) sayAnswered(d.id, { of: d.duplicateOf, undo: () => undoMove.mutateAsync({ id: d.id, eventId }) }); toast(copy.copies.sameToast(to ? jobAndStanding(to) : 'a job you have'), { undo: { said: `${sentence} is as it was.`, failed: `Couldn't undo the answer on ${jobInSentence(d)}.`, run: () => undo(eventId, reopen) } }); go(); }, () => undefined);
    }
    if (!listed) return;
    const items = [{ jobId: d.id, eventId: listed.eventId }];
    const takeBack = () => undoOk.mutateAsync({ items });
    answered(() => ok.mutateAsync({ items: items.map((i) => ({ ...i, same: true as const })) }).then((r) => { if (d.duplicateOf) sayAnswered(d.id, { of: d.duplicateOf, moved: true, undo: takeBack }); return r; }), copy.rejected.okToast(sentence), takeBack);
  };
  // "Same job as another..." (backlog 69): this job became another post of `into`, a decision on it; or `into` is this one.
  const [picking, setPicking] = useState(false);
  const undoLink = useUndoLink();
  const becamePost = (r: Extract<LinkResult, { state: 'linked' }>, { go, reopen } = after()) => {
    toast(copy.links.now(titled(r.into)), { undo: { said: copy.links.back(titled({ ...d, title: d.title ?? '' })), failed: copy.links.undoFailed, run: () => {
      const undone = undoLink.mutateAsync(r.change);
      const arrive = reopen?.();
      if (arrive) void undone.then(arrive, () => undefined);
      else backFocus(undone);
      return undone;
    } } });
    go();
  };
  const sameDone = (r: Extract<LinkResult, { state: 'linked' }>, other: string | null) => {
    setPicking(false);
    if (other === null) return becamePost(r);
    toast(copy.links.addedSame(r.site, other), { undo: { said: copy.links.undone, failed: copy.links.undoFailed, run: () => undoLink.mutateAsync(r.change) } });
  };
  const different = () => {
    if (folded) return linkDifferent();
    if (d.stopped) return differentWaiting(d);
    const others = oneOthers(d);
    if (!d.moved) return notDuplicate.mutate(others ? { id: d.id, others } : d.id);
    const { eventId } = d.moved;
    answered(() => answer.mutateAsync({ same: false, eventId, ...(others && { others }) }), copy.rejected.backToast(sentence), (r) => undoAnswer.mutateAsync({ eventId, ...(others && { others: r?.others ?? others }) }), listed ? 'Filtered' : 'Finished');
  };

  // Every open look-alike at once, and those judged not alike with them: the Undo names the same ones.
  const differentAll = () => {
    const { all, quiet, others } = lookState(d);
    const text = copy.looks.allToast(all, quiet.length, !!d.moved);
    if (d.moved) {
      const b = { eventId: d.moved.eventId, others };
      const takeBack = (r: Awaited<ReturnType<typeof answer.mutateAsync>>) => undoAnswer.mutateAsync({ ...b, others: r?.others ?? others });
      return answered(() => answer.mutateAsync({ same: false, ...b }).then((r) => { sayAnswered(d.id, { all, moved: true, undo: () => takeBack(r) }); return r; }), text, takeBack, listed ? 'Filtered' : 'Finished');
    }
    const b = { id: d.id, others };
    void notDuplicate.mutateAsync(b).then(
      (r) => {
        const run = () => undoNotDuplicate.mutateAsync({ ...b, others: r?.others ?? others });
        sayAnswered(d.id, { all, undo: run });
        toast(text, { undo: { said: `${sentence} is waiting for you again.`, failed: `Couldn't undo the answer on ${jobInSentence(d)}.`, run } });
      },
      () => undefined, // the MutationCache toasts the refusal
    );
  };

  // Apply for me, as the Inbox starts it: the four basics first when they were never confirmed.
  const enqueue = useEnqueue();
  const { once, pending } = useOnce();
  const [basics, setBasics] = useState(false);
  // Silent: after a closed post was moved back, a refused start is said together with that move.
  const startMoved = useEnqueue({ silent: true });
  // A form of yours may have been sent: until you say, nothing else offers to apply.
  const askSent = !!d.sentForms?.some((f) => f.state === 'open');
  const canApply = applyOn && d.status === 'ingested' && !!d.url && !d.applying && !d.agentApplied && !d.copyBlock && !askSent;
  const refused = (skipped: { why: string }[]) => {
    for (const s of skipped) toast(s.why === 'already-submitted' ? `You already applied to ${d.company ?? 'this company'} through the agent.` : `Couldn't start ${jobInSentence(d)}: ${SKIP[s.why] ?? 'the queue did not take it'}.`);
  };
  // A closed job cannot be queued: it goes back to To decide first. Refused, nothing was saved and the MutationCache says why.
  const moveBackAndApply = (eventId: number) => once('apply', async () => {
    await back.mutateAsync({ eventId });
    if (qc.getQueryData<ProfileData>(['profile'])?.apply?.basicsConfirmed !== true) {
      toast(copy.rejected.backToast(sentence));
      return setBasics(true);
    }
    const stayed = `${sentence} is back in To decide, but did not start`;
    try {
      const res = await startMoved.mutateAsync([d.id]);
      if (res.queued[0]) onOpenRun(res.queued[0].runId, d.id);
      else toast.error(`${stayed}: ${skippedText(res.skipped)}.`);
    } catch (e) {
      toast.error(`${stayed}. ${(e as Error).message}`);
    }
  });
  const applyForMe = () => {
    if (under) return moveBackAndApply(closed.eventId);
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
  // The next job, read ahead, can be up by then: on it a finger's or the mouse's press counts from 500 ms after that decision, and from
  // 200 ms after the job came, so one press after another at a quick pace is all taken. A key is meant.
  const decide = <A extends unknown[]>(f: (...a: A) => void) => (...a: A) => {
    const now = performance.now();
    if (now - lastPress.current < 350 || (byPointer() && ((arrived.current > 0 && now - lastPress.current < 500) || Date.now() - arrived.current < 200))) return;
    lastPress.current = now;
    f(...a);
  };
  const notJustArrived = (f: () => void) => (e: { detail: number; currentTarget: Element }) => { if (tooSoon(e, arrived.current)) showRefused(e.currentTarget); else f(); };
  const rescore = () => run.mutate({ id: d.id, kind: 'score' });
  const openRun = d.applying;
  const runOpen = !!openRun && (applyOn || openRun.state === 'confirm');
  const place = barPlace(d, under ? { ...lists, closed: undefined } : lists, today);
  const check = place === 'decide' && !under && qc.getQueryData<ProfileData>(['profile'])?.closedEveryHours !== null ? checkLine(d) : null;
  const act: Acts = {
    pass: decide(under ? keepOut : () => move('done', 'passed')),
    applied: decide(() => move('applied')),
    applyForMe: decide(applyForMe),
    openRun: () => { if (openRun) onOpenRun(openRun.runId, d.id); },
    move: decide((to: Status) => move(to)),
    finish: decide((ended: Ended) => move('done', ended)),
    snooze: decide(snoozeFor),
    specify: (from) => setSpecify({ from }),
    keepOut: decide(keepOut), moveIn: notJustArrived(decide(moveIn)), same: folded ? notJustArrived(decide(sameJob)) : decide(sameJob), different: notJustArrived(decide(different)), differentAll: notJustArrived(decide(differentAll)),
    followDialog: setFollowAt,
    ask: () => onChat(d.id),
    archive: () => void archive(),
    sameAs: () => setPicking(true),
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
  const bar: BarProps = { d, place, compact, act, followUp: { ...follow, inDays: decide(follow.inDays), pick: decide(follow.pick) }, last, applyOn, canApply, askSent, runOpen, listedCopy: !!listed, runs };

  // A copy waiting on you (also when its check did not finish), or moved by the AI, opens on the two posts side by side.
  const several = severalLooks(d);
  const compared = !!folded || several || ((d.moved || (d.stopped && (d.matchFailed || d.matchConfidence !== undefined))) && !!d.duplicateOf);
  const table = useLooksInTable(d);
  useEffect(() => shownJob(read.id), []);
  // A Compare opened from a job says so on its history entry: the way back is noted again whenever it is on screen (Back then Forward, a reload).
  const postOf = read.foldedInto?.job.id;
  useEffect(() => {
    if (postOf !== undefined && (window.history.state as { jh?: { post?: number } } | null)?.jh?.post === read.id) comparing(postOf, read.id);
  });
  // Back from a Compare opened in the Job post tab, that tab.
  const [tab, setTab] = useState<TabKey>(() => (returning(read.id) ? 'post' : read.sentForms?.some((f) => f.state === 'open') ? 'progress' : 'why'));
  // A tab is drawn on its first visit and then kept: what was typed in it survives a look at another.
  const [seen, setSeen] = useState<ReadonlySet<TabKey>>(() => new Set<TabKey>([tab]));
  // The Resume tab was opened to see what was sent.
  const [sentOpen, setSentOpen] = useState(false);
  const pick = (k: string) => { setSentOpen(false); setTab(k as TabKey); setSeen((s) => new Set(s).add(k as TabKey)); };
  // A look-alike picked on the card: into the table and on to Compare, or out of it, where the card stays in hand.
  const pickLook = (id: number) => {
    const show = !table.shown.includes(id) || table.shown.length === 1;
    flushSync(() => { table.pick(table.shown, id); if (show) pick('why'); });
    if (!show) return;
    const heading = root.current?.querySelector<HTMLElement>('[data-compare]');
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView?.({ block: 'start' });
    showColumn(root.current, id);
  };
  // The tab is drawn before the line in it can take focus.
  const openPostLine = () => {
    flushSync(() => pick('post'));
    const line = root.current?.querySelector<HTMLElement>('[data-post-line]');
    line?.scrollIntoView?.({ block: 'center' });
    line?.focus({ preventScroll: true });
  };
  // Optimized resumes on: the job has a Resume tab (a folded link has none), and a message's Show comes to it.
  const resumeOn = useCareer().data?.on === true && !folded;
  const resumeNav = useContext(ResumeNav);
  useEffect(() => {
    if (resumeNav.show !== d.id || !resumeOn) return;
    pick('resume');
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[data-tab="resume"]')?.scrollIntoView?.({ block: 'start' }));
    resumeNav.shown();
  }, [resumeNav.show, resumeOn, d.id]);
  const sentNav = useContext(SentNav);
  useEffect(() => { if (sentNav.show?.job === d.id) pick('progress'); }, [sentNav.show, d.id]);
  const seeSent = () => {
    flushSync(() => { pick('resume'); setSentOpen(true); });
    root.current?.querySelector<HTMLElement>('[data-tab="resume"]')?.focus({ preventScroll: true });
  };
  const history = d.company ? (d.companyJobs?.length ?? 0) : 0;
  const researchFailed = d.error?.run === 'research';
  const rounds = d.rounds.length;
  // The match is on and there is a score of the AI's to set it beside, or one on its way.
  const hasSkills = d.scoreShare != null && (!!d.scoreDetail || !!d.matching);
  const settings = onRule && ((target: string) => () => onRule(target));
  const counts = !compact && !d.matching ? d.skillCounts : null;
  const hasWhy = d.score != null || d.matching || d.unscored || d.noProfile || (d.byHand && !d.error);
  const count = (n: number) => <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground">{n}</span>;
  // With the Resume tab, a narrow strip keeps one row by drawing no score or count beside a word; they are still read out.
  const spare = resumeOn ? '@max-[400px]:sr-only' : undefined;
  const allTabs: { k: TabKey; label: ReactNode; title?: string; body: ReactNode }[] = [
    {
      k: 'why', label: compared ? 'Compare' : d.score != null ? <>Why <span className={spare}>{d.score.toFixed(1)}</span></> : 'Why',
      body: (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
          {/* A folded link is set beside the job it is on, never the copy between them, and takes no answer per look. */}
          {compared && <ComparePosts job={folded ? { ...d, looks: d.looks?.filter((l) => l.job.id === folded.job.id) } : d} orig={folded ? folded.job : d.duplicateOf} link={!!folded} others={(id) => qc.getQueryData<JobsData>(['jobs'])?.jobs.find((j) => j.id === id)} shown={table.shown} onShown={table.setShown} onOpen={onLink} confidence={folded ? folded.confidence : d.matchConfidence} moved={!!folded || !!d.moved} />}
          {/* A hand job keeps its Why while its Score it runs: focus on Score it then stays in the tab. */}
          {folded ? null : hasWhy ? <Why d={d} onLearned={onLearned} onSkills={hasSkills ? () => { pick('skills'); requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[data-tab="skills"]')?.focus()); } : undefined} onSkillsSettings={settings?.('#my-skills h2')} filtered={place === 'filtered' && rejected && !closed && lists.line !== undefined ? { line: lists.line, onRules: onRule && (() => onRule(ruleTarget(rejected))), onMove: () => moveScored() } : undefined} /> : !compared && <p>No score yet.</p>}
        </div>
      ),
    },
    ...(hasSkills ? [{
      k: 'skills' as const,
      // The count's own width holds every value it can take, so no tab moves when it changes.
      label: <>Skills{counts && <> <span className="rounded-full bg-muted px-1.5 text-center text-xs text-muted-foreground tabular-nums" style={{ minWidth: `calc(${2 * String(counts.total).length + 1}ch + 0.75rem)` }}>{counts.matched}/{counts.total}</span></>}</>,
      // Drawn only while on show, so each visit orders the badges afresh.
      body: tab === 'skills' && <Skills d={d} onResume={settings?.('#resume h2')} onSettings={settings?.('#my-skills h2')} />,
    }] : []),
    // Drawn only while on show: it polls a run, and a message is held back only while it is in sight.
    ...(resumeOn ? [{ k: 'resume' as const, label: 'Resume', body: tab === 'resume' && <JobResumeTab jobId={d.id} sent={sentOpen} /> }] : []),
    { k: 'post', label: compact && (hasSkills || resumeOn) ? 'Post' : 'Job post', body: <>{d.postLine && <PostLineBlock line={d.postLine} />}<Description d={d} onCompare={onCompare} onMine={(r) => becamePost(r)} /></> },
    {
      k: 'company', title: researchFailed ? 'Research failed' : companySummary(d),
      label: <>Company{researchFailed && <><span aria-hidden className="size-2 rounded-full bg-mid" /><span className="sr-only">, research failed</span></>}</>,
      body: <Company d={d} onResearch={!d.stopped} />,
    },
    {
      k: 'progress', title: rounds ? `${rounds} interview round${rounds === 1 ? '' : 's'}` : undefined,
      label: <>Progress{!!rounds && <span className={spare}> {count(rounds)}</span>}</>,
      body: (
        <>
          {/* On a folded link the timeline alone, to read: a note or a round would make it a job of your own again. */}
          {!folded && <><SentQuestion d={d} /><Rounds d={d} /></>}
          <Block title="Timeline"><Timeline d={d} onSent={resumeOn ? seeSent : undefined} onOpenRun={onOpenRun} /></Block>
          {!folded && <Block title="Notes"><Notes id={d.id} initial={d.notes} /></Block>}
        </>
      ),
    },
    ...(history ? [{ k: 'history' as const, title: `${history} other job${history === 1 ? '' : 's'} here`, label: <>History <span className={spare}>{count(history)}</span></>, body: <CompanyHistory d={d} onOpen={onLink} /> }] : []),
  ];
  // Not on a folded link: ratings would make it a job of your own again.
  const tabs = folded ? allTabs.filter((t) => t.k !== 'skills') : allTabs;
  const shown = tabs.some((t) => t.k === tab) ? tab : 'why';

  // Words: the phone's page says where Back goes. Unset: an X. Null: nothing closes it (the pane beside a list).
  const close = folded ? <Button variant={compact ? 'ghost' : 'outline'} className={compact ? 'h-11 min-w-0 max-w-max grow-[99] basis-24' : 'min-h-9'} onClick={() => onClose()}><ChevronLeft /><span className="truncate">{linkBack}</span></Button>
    : backLabel === null ? null
    : backLabel !== undefined && compact ? <Button variant="ghost" className="h-11 min-w-0 max-w-max grow-[99] basis-24" onClick={() => onClose()}><ChevronLeft /><span className="truncate">{backLabel}</span></Button>
    : compact ? <Button variant="ghost" className="h-11" aria-label="Close" onClick={() => onClose()}><ChevronLeft />Back</Button>
    : <Button variant="ghost" className="size-9" aria-label="Close" title="Close" onClick={() => onClose()}><XIcon /></Button>;
  const toolbar = `Actions for ${jobInSentence(d)}`;
  const line = followLine(d, place, today);
  // A job that may be a copy and has no score shows how sure the AI is in its place.
  const copyTile = d.duplicateOf && (d.stopped || d.moved) && d.score == null && !d.matching ? copyMark(d) : null;
  // A possible copy with no score has no tile once answered Same, or while its look-alikes are checked.
  const noTile = d.score == null && (!!d.sameCopy || lookState(d).saidSame || (!!d.lookProgress && !!d.duplicateOf));
  const nextRound = d.nextRound;
  const specifyFrom = specify?.from;
  // The button the date box was opened from. 'main' with no such button came from "...".
  const trigger = (from: string | undefined) => root.current?.querySelector<HTMLElement>(`[data-snooze-from="${from}"]`) ?? (from === 'main' ? root.current?.querySelector<HTMLElement>('[data-act="more"]') : null) ?? heading();

  return (
    <div ref={root} data-job-view={d.id} className="@container flex h-full min-h-0 flex-col text-sm" onFocusCapture={focusIn} onBlurCapture={focusOut} onKeyDownCapture={noRepeat}>
      {compact ? (
        <div className="flex flex-wrap items-center gap-1 border-b px-2 py-1">{close}<span className="flex-1" />{!folded && <>{step}{!working && <JobTools {...bar} />}</>}</div>
      ) : (
        // The bar's row lives in the job's text column, so both ends stand on its edges, whatever this job's buttons are: Next stays under
        // the pointer from one job to the next. Under 35rem (large text) the buttons and the right end flow as one run that wraps within
        // that same column: at 200% text in a 1440px pane, three rows with a second job's buttons, two with one job.
        <Toolbar on={!working} label={toolbar} className="border-b py-2 px-6">
          <div className="mx-auto flex w-full max-w-[760px] items-start @max-[35rem]:flex-wrap @max-[35rem]:items-center @max-[35rem]:gap-2">
            <div data-bar-row className="flex min-w-0 flex-auto flex-wrap items-center gap-2 @max-[700px]:gap-1 @max-[35rem]:contents">{folded && close}<PlaceButtons {...bar} /></div>
            {!folded && <div data-bar-end className="ml-2 flex shrink-0 @max-[35rem]:ml-auto items-center gap-2 @max-[700px]:gap-1">{step}{!working && <JobTools {...bar} />}{close}</div>}
          </div>
        </Toolbar>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 max-sm:px-4 [&>:first-child]:mt-4 [&>:last-child]:mb-8 [&_[data-variant=outline]:not(:hover):not([aria-expanded=true])]:bg-card" data-job-scroll>
        <div className="mx-auto max-w-[760px]">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 tabIndex={-1} data-job-title className="rounded-sm text-xl leading-tight font-semibold wrap-anywhere outline-none focus-visible:ring-3 focus-visible:ring-ring/50">{readFailed ? "Couldn't read this job post" : (d.title ?? (d.company ? 'Job' : linkLabel(d.url)))}</h2>
            {d.archived && <Badge className="mt-1 bg-mid-soft font-medium text-mid">Archived</Badge>}
            <div className="mt-1 flex flex-wrap items-center gap-x-3">
              <p data-slot="job-subtitle" className={cn('min-w-0', readFailed ? 'break-all' : 'break-words')}>{readFailed ? d.url : <Subtitle d={d} link={companyLink} />}</p>
              {!readFailed && <KnowClient id={d.id} draft="why" label="I know the company" link hidden={!canName(d)} />}
            </div>
          </div>
          {/* A possible duplicate stopped before it was scored says nothing with a "-" tile. */}
          {noTile ? null : copyTile ? (
            <CopyMark mark={copyTile} className="min-h-9 min-w-11 shrink-0 rounded-md px-2 text-base" />
          ) : !d.stopped && (
            <div className="grid shrink-0 justify-items-center gap-1">
              <ScoreTile className="min-h-9 min-w-11 rounded-md px-2 text-base leading-tight" score={d.score} yours={d.ratedByYou === BREAKDOWN_KEYS.length} stale={d.stale} noProfile={d.noProfile && d.score == null} error={working && !!d.error} ingest={d.matching || (working && !!d.progress && !d.error)} />
              {d.scoreYours && <YoursBadge>{copy.yours.badge}</YoursBadge>}
            </div>
          )}
        </div>
        {!folded && answeredLine}
        {!working && (
          <>
            <p data-facts className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="font-semibold">{d.salaryShort == null || d.salaryShort === copy.notListed ? 'Pay not listed' : d.salaryShort}</span>
              <span>{[...new Set([d.workMode, d.location === copy.notListed ? null : d.location].filter(Boolean))].join(', ') || copy.locationNotListed}</span>
              {!folded && !answeredLine && <span className={place === 'follow' ? 'text-mid' : 'text-muted-foreground'}>{where(d, place, lists, today)}</span>}
              {check && <span data-post-check className={check.warn ? 'text-mid' : 'text-muted-foreground'}>{check.text}</span>}
              {nextRound && <span className="font-semibold">{nextRound.kind}{nextRound.scheduledAt && `: ${shortDate(nextRound.scheduledAt)}`}</span>}
              {d.dealbreakerHit && <Badge className="bg-lo-soft text-lo">Dealbreaker</Badge>}
              {d.postLine && (
                // 44 px for a finger without a taller chip.
                <button type="button" onClick={openPostLine} className={cn("inline-flex cursor-pointer items-center gap-1 rounded-full px-[9px] py-0.5 text-xs font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50 compact:relative compact:min-h-0! compact:after:absolute compact:after:inset-x-0 compact:after:-inset-y-3 compact:after:content-['']", POST_LINE[d.postLine.kind].tone)}>
                  {POST_LINE[d.postLine.kind].chip}<ChevronRight aria-hidden className="size-3" />
                </button>
              )}
            </p>
            {!folded && line && <p className={cn('mt-1 wrap-anywhere', line.due ? 'text-mid' : 'text-muted-foreground')}>{line.text}</p>}
            {!folded && <MoveNoteLine d={d} onNote={onNote} />}
          </>
        )}
        {d.backFrom !== undefined && !closed && (
          <InfoBox data-back-note>
            <span className="block">{copy.closedPost.back}</span>
            <Button variant="link" className="h-auto p-0 align-baseline underline compact:relative compact:after:absolute compact:after:inset-x-0 compact:after:-inset-y-3" onClick={() => onLink(d.backFrom!)}>{copy.closedPost.seeClosed}</Button>
          </InfoBox>
        )}
        {readFailed ? <FailedSource job={d} onArchive={archive} />
          : working ? (
            <div><Progress job={d} onFix={() => undefined} onArchive={archive} boxed />{d.progress?.step === 3 && !d.progress.waiting && !d.error && <div className="mt-4"><Loading progress={d.progress} /></div>}{d.error?.kind === 'unknown' && <FailureTail id={d.id} run={d.error.run} />}</div>
          ) : (
            <>
              {d.error?.run === 'read' ? <FailedSource job={d} onArchive={archive} inline /> : (d.error || d.progress) && <div role="status"><Progress job={d} onFix={() => undefined} boxed />{d.error?.kind === 'unknown' && <FailureTail id={d.id} run={d.error.run} />}</div>}
              {basics && <div data-basics className="mt-3"><MissingBasics jobIds={[d.id]} onCancel={() => setBasics(false)} onStarted={(res) => { setBasics(false); onOpenRun(res.queued[0].runId, d.id); refused(res.skipped); }} /></div>}
              {closed && (
                <InfoBox data-closed-note>
                  <b className="block">{copy.closedPost.closed}</b>
                  <span className="block">{copy.closedPost.said(siteName(d.url), closed.reason)}</span>
                  <span className="block">{copy.closedPost.checked(daysSince(closed.at) > 0 ? shortDate(closed.at) : `today at ${clock(closed.at)}`)}</span>
                </InfoBox>
              )}
              {d.closedBefore && !closed && (
                <InfoBox data-moved-back-note>
                  <span className="block">{copy.closedPost.saidClosed(siteName(d.url), shortDate(d.closedBefore.at))}</span>
                  <span className="block">{copy.closedPost.movedBack}</span>
                </InfoBox>
              )}
              {place === 'filtered' && rejected && !closed && (
                <InfoBox>
                    {copy.rejected.reason(rejected.score, rejected.below, rejected.refresh, false)}{rejected.rule ? ` ${copy.rejected.ruleLead} ${rejected.rule.text}${rejected.rule.id !== null ? `. ${copy.rejected.ruleBacked(rejected.rule.support, rejected.rule.movedBack, rejected.rule.min)}` : ''}` : rejected.dealbreaker ? ` ${copy.rejected.userDealbreaker(rejected.dealbreaker)}` : ''}
                    {onRule && <>{' '}<Button variant="link" className="h-auto p-0 align-baseline underline compact:relative compact:after:absolute compact:after:inset-x-0 compact:after:-inset-y-3" onClick={() => onRule(ruleTarget(rejected))}>{rejected.rule || rejected.dealbreaker ? 'See the rule' : 'See the limit'}</Button></>}
                </InfoBox>
              )}
              {folded ? (
                <InfoBox>
                  {copy.folded.noteLead} <OtherLink o={folded.job} onOpen={onLink} text={folded.job.title ?? jobInSentence(folded.job)} /> ({standingOf(folded.job)}).
                  {folded.by === 'person' ? ` ${copy.folded.noteSaid}` : folded.confidence !== undefined && ` ${copy.folded.noteSure(folded.confidence)}`}
                </InfoBox>
              ) : (
                <>
                  <DuplicateNote job={d} onOpen={onLink} detail barred shown={table.shown} onPick={several ? pickLook : undefined} />
                  <SimilarNote job={d} onOpen={onLink} info />
                </>
              )}
              {d.researchSkipped && <p className="mt-3 rounded-md bg-background px-3 py-2 text-muted-foreground">{copy.researchSkipped(d.researchSkipped.reason)}</p>}
              {d.stale && !folded && (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md bg-mid-soft px-3 py-2 text-mid">
                  <span className="min-w-0 flex-1">{copy.staleProfile}</span>
                  <Button variant="outline" className="h-9 max-sm:h-11" disabled={run.isPending} onClick={rescore}>Score again</Button>
                  <Button variant="ghost" className="h-9 max-sm:h-11" onClick={() => staleOk.mutate({ ids: [d.id] })}>Keep it</Button>
                </div>
              )}
              <Tabs value={shown} onValueChange={pick} className="mt-4 gap-4">
                <TabsList variant="line" aria-label="About this job" className={cn('w-full justify-start gap-5 flex-wrap border-b p-0 group-data-horizontal/tabs:h-auto max-sm:gap-3 @max-[400px]:gap-2 @max-[370px]:[&_button]:text-xs', hasSkills && 'max-sm:justify-between max-sm:gap-x-0 @max-[400px]:gap-x-0 @max-[370px]:[&_button]:gap-0.5 @max-[370px]:[&_button>span]:px-1', resumeOn && 'max-sm:justify-between max-sm:gap-x-0 @max-[400px]:gap-x-0 @max-[400px]:[&_button]:text-[0.8125rem] @max-[370px]:-mx-2 @max-[370px]:w-[calc(100%+1rem)] @max-[370px]:[&_button]:min-w-0! @max-[370px]:[&_button]:text-xs')}>
                  {tabs.map((t) => <TabsTrigger key={t.k} value={t.k} data-tab={t.k} title={t.title} className="h-11 flex-none px-0 text-sm compact:min-w-11 group-data-horizontal/tabs:after:bottom-0 after:bg-primary">{t.label}</TabsTrigger>)}
                </TabsList>
                {tabs.map((t) => <TabsContent key={t.k} value={t.k} forceMount hidden={t.k !== shown} tabIndex={-1}>{(seen.has(t.k) || t.k === shown) && t.body}</TabsContent>)}
              </Tabs>
            </>
          )}
        </div>
      </div>
      {compact && jobBar && <MessageBar />}
      {compact && (!working || d.url !== '') && <Toolbar on={!working} label={toolbar} className="flex flex-wrap items-center gap-2 border-t px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] @max-[400px]:gap-1 @max-[400px]:px-2 @max-[400px]:[&_a]:px-2 @max-[400px]:[&_button]:px-2"><PlaceButtons {...bar} /></Toolbar>}
      {!compact && jobBar && <MessageBar />}
      {followAt && <FollowUpDialog d={d} focus={followAt} onSave={follow.save} onClose={() => setFollowAt(null)}
        // Opened from the Follow up list's chevron, or from "..." everywhere else.
        onCloseAutoFocus={(e) => { e.preventDefault(); jobControl('[data-act="bell"]', '[data-act="more"]')?.focus(); }} />}
      {picking && <SameJobDialog d={d} onDone={sameDone} onClose={() => setPicking(false)}
        onCloseAutoFocus={(e) => { e.preventDefault(); jobControl('[data-act="more"]')?.focus(); }} />}
      {specify && <SpecifyDialog company={jobInSentence(d)} initial={specify.initial} onSnooze={(until) => snoozeAt(until, specify.from)} onCancel={() => setSpecify(null)}
        // Radix would return focus to the menu item that opened it, which is gone.
        onCloseAutoFocus={(e) => { e.preventDefault(); trigger(specifyFrom)?.focus(); }} />}
    </div>
  );
}
