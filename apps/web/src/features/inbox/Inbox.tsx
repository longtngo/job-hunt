import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { toast, unsay } from '@/lib/messages';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDownIcon, ChevronRightIcon, Trash2Icon, XIcon } from 'lucide-react';
import { copy, endedWord, localDay, type ClosedEntry, type DuplicateEntry, type DupAuto, type FoldedLink, type JobsData, type JobSummary, type ProfileData, type RejectedEntry } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ApiError } from '@/api/client';
import { useClosedSeen, useCloseJobs, useMarkViewed, useOkRejected, useSetStatus, useUndoClose, useUndoMove, useUndoOk } from '@/api/hooks';
import { FollowUpDialog, useFollowUp } from '@/features/detail/FollowUp';
import { useSaveNote } from '@/features/detail/MoveNote';
import { moveFailedToast, moveToast } from '@/features/detail/moveToast';
import { ENDING } from '@/features/detail/JobView';
import { scoresNotSaved } from '@/features/detail/Sections';
import { CountBubble } from '@/features/shared/MetaLine';
import { companyNotes } from '@/lib/company';
import { jobInSentence, linkLabel } from '@/lib/format';
import type { AfterActs } from '@/features/detail/afterMove';
import { beingRead, FILTERED_KINDS, filteredKinds, INBOX_LISTS, inboxLists, type FilteredKind, type ListId } from '@/lib/lists';
import { focusAfterUndo, watchMoved } from '@/lib/return-focus';
import { useJustChanged, useOwnRedraw, useRowGone } from '@/lib/too-soon';
import { FoldedRow } from './FoldedRow';
import { ICON, JobRow, type RowActs } from './JobRow';
import { UnreadLinks } from './UnreadLinks';
import { useKeptFocus } from './use-kept-focus';

export interface InboxProps {
  /** Every job not archived. */
  jobs: JobSummary[];
  /** Every job, the archived too: what a company's (i) counts. */
  all?: JobSummary[];
  /** The list shown, as the address names it. */
  list: ListId; onList: (list: ListId) => void;
  selectedId: number | null; onOpen: (id: number) => void; onAdd: () => void; onBoard: () => void; noProfile?: boolean;
  /** The open job was passed from its row, or closed with others (`gone`): the host moves on as after any decision, to none of those, and
   * returns how to come back to it. */
  onPassedOpen?: (id: number, gone?: ReadonlySet<number>) => AfterActs;
  /** The links that could not be read show in the job's place, not here. */
  unreadAside?: boolean;
  /** Something stands over the Inbox, which stays drawn and hidden: a search's results or a company. */
  covered?: boolean;
  /** Opens the job's side chat (the row's chat button). */
  onChat?: (jobId: number) => void;
  /** Jobs rejected automatically, only those whose job is in `jobs`. */
  rejected: RejectedEntry[];
  /** Copies the AI moved to Done, only those whose job is in `jobs`; missing on an older API. */
  duplicates?: DuplicateEntry[];
  /** Posts that closed, only those whose job is in `jobs`; missing on an older API, and while there are none. */
  closed?: ClosedEntry[];
  /** Links folded into jobs you have (backlog 289); those waiting for an answer are listed. Missing with none, and on an older API. */
  folded?: FoldedLink[];
  /** "See them" was pressed: the links' group opens and its header takes focus, then this says it has. */
  seeLinks?: () => void;
  /** LinkedIn jobs the check could not read while signed out. */
  linkedinUnchecked?: number;
  /** Hours between post checks, null for Off; missing on an older API. */
  closedEvery?: ProfileData['closedEveryHours'];
  /** Low scores are filtered out. */
  lowOn?: boolean;
  /** Opens where the person signs in to LinkedIn. */
  onSignIn?: () => void;
  /** The user's copies setting. */
  dup?: DupAuto;
  /** The user's auto-dismiss line. */
  line: number;
}

const NAMES: Record<ListId, string> = { decide: 'To decide', follow: 'Follow up', snoozed: 'Snoozed', filtered: 'Filtered', unread: 'Links that could not be read' };
const TONES = { decide: 'action', follow: 'due', snoozed: 'quiet', filtered: 'quiet' } as const;
const PAGE = 20;
/** Filtered's groups: the folded links, then the jobs by why they are there. */
type Group = FilteredKind | 'links';
/** A section button past the edge of the phone's sideways row comes into view. */
const reveal = (e: Element | null | undefined) => e?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
// 44 px in the phone layout (`useCompact`'s query, so a phone on its side too).
const H = 'h-9 max-[840px]:h-11 [@media(height<480px)]:h-11';
// At least 44 wide under a finger: "Select" alone is narrower in some fonts.
const LINK = `px-0 underline underline-offset-4 pointer-coarse:min-w-11 max-[840px]:min-w-11 [@media(height<480px)]:min-w-11 ${H}`;
/** A group's long name wraps rather than being cut. */
const WRAP = 'h-auto min-h-9 py-1 text-left whitespace-normal max-[840px]:min-h-11 [@media(height<480px)]:min-h-11';
/** A link inside the notice's sentence: a line high, so a wrapped notice stays one row of the bar; the press area reaches past it. */
const IN_LINE = `${LINK} relative h-auto max-[840px]:h-auto [@media(height<480px)]:h-auto after:absolute after:inset-x-0 after:-top-4 after:-bottom-2`;
/** Why several follow-ups are closed: not "Accepted", which is no answer for many. */
const WHY = [['noReply', 'No reply'], ['rejected', 'They said no'], ['withdrew', 'I withdrew']] as const;
type Why = (typeof WHY)[number][0];
/** The failure of a close: it goes once the person leaves Select. */
const CLOSE_FAILED = 'close-failed';
/** Two presses this close are one: the second lands on what took the first one's place. */
const PRESS_GAP = 350;

/** The follow-up box for a row's "Pick a date" or reason: kept here, since a day in the future takes the row off the list. */
export function FollowDialog({ job, focus, onClose }: { job: JobSummary; focus: 'date' | 'reason'; onClose: () => void }) {
  const follow = useFollowUp(job, true);
  return <FollowUpDialog d={job} focus={focus} onSave={follow.save} onClose={onClose} />;
}

export function Inbox({ jobs, all = jobs, list, onList, selectedId, onOpen, onAdd, onBoard, noProfile = false, onChat = () => undefined, rejected, duplicates = [], closed, folded, linkedinUnchecked = 0, closedEvery, lowOn = true, onSignIn = () => undefined, dup, line, onPassedOpen, unreadAside = false, covered = false, seeLinks }: InboxProps) {
  const today = localDay();
  const qc = useQueryClient();
  const waiting = useMemo(() => (folded ?? []).filter((f) => f.waiting), [folded]);
  const lists = useMemo(() => inboxLists(jobs, { today, rejected, duplicates, closed, links: waiting }), [jobs, today, rejected, duplicates, closed, waiting]);
  const been = useMemo(() => companyNotes(all), [all]);
  const entries = useMemo(() => new Map(rejected.map((e) => [e.jobId, e])), [rejected]);
  const copies = useMemo(() => new Map(duplicates.map((d) => [d.jobId, d])), [duplicates]);
  const closedBy = useMemo(() => new Map((closed ?? []).map((c) => [c.jobId, c])), [closed]);
  const kinds = useMemo(() => filteredKinds({ rejected, duplicates, closed }), [rejected, duplicates, closed]);
  // The list drawn here: with the unread page in the job's place, To decide stays beside it.
  const here: ListId = list === 'unread' && unreadAside ? 'decide' : list;
  // Jobs being read from a link fold into one line; one typed by hand has its name and stays a row.
  const reading = here === 'decide' ? lists.decide.filter(beingRead) : [];
  const [open, setOpen] = useState(false);
  // How many rows are drawn: of the list, or of each group by itself.
  const [shown, setShown] = useState<Partial<Record<Group | 'all', number>>>({});
  const items = lists[here];
  // Filtered in groups: two reasons or more, and a server that knows of closed posts (an older one gets the list as it was).
  const present = here === 'filtered' ? FILTERED_KINDS.filter((k) => items.some((j) => kinds.get(j.id) === k)) : [];
  const links = here === 'filtered' ? waiting : [];
  // Under the folded links even one kind of job has its header: without it the jobs would read as links.
  const grouped = links.length ? present.length > 0 : closed !== undefined && present.length > 1;
  const [shut, setShut] = useState<ReadonlySet<Group>>(new Set<Group>(['links']));
  // As many pages as the open job needs: next can step past the rows asked for.
  const drawn = (of: number[], k: Group | 'all') => Math.max(shown[k] ?? PAGE, Math.ceil((of.indexOf(selectedId!) + 1) / PAGE) * PAGE);
  const rows = here === 'decide' ? items.filter((j) => !reading.includes(j)) : items;
  // The open job's group shows when it becomes the open one. Folding it after that is the person's choice, and stands.
  const openKind: Group | undefined = here === 'filtered' && selectedId !== null ? (kinds.get(selectedId) ?? (links.some((l) => l.jobId === selectedId) ? 'links' : undefined)) : undefined;
  useLayoutEffect(() => {
    if (openKind) setShut((f) => new Set([...f].filter((k) => k !== openKind)));
  }, [selectedId, openKind]);

  // Closings: unseen until Filtered is opened or the line is dismissed. `seenUpTo` hides them before the server's answer is in. `marked`
  // keeps their New while Filtered stays open (by event, so an Undo brings it back). `unsent`: those whose send failed; they keep New for
  // the session, and the send is made again when Filtered is next entered.
  const [seenUpTo, setSeenUpTo] = useState('');
  const [marked, setMarked] = useState<ReadonlySet<number>>(new Set());
  const unseen = (closed ?? []).filter((c) => c.unseen && c.at > seenUpTo);
  const [unsent, setUnsent] = useState<ReadonlySet<number>>(new Set());
  const newIn = new Set([...marked, ...unseen.map((c) => c.eventId)]);
  const seen = useClosedSeen();
  const markSeen = (ids: number[]) => {
    const upTo = (closed ?? []).reduce((a, c) => (c.at > a ? c.at : a), '');
    setSeenUpTo(upTo);
    seen.mutate({ upTo }, { onSuccess: () => setUnsent(new Set()), onError: () => setUnsent(new Set(ids)) });
  };
  const listBefore = useRef<ListId>(undefined);
  useLayoutEffect(() => {
    if (covered) return; // hidden under a search or a company's page: nothing here has been shown
    const entering = listBefore.current !== here;
    listBefore.current = here;
    if (here !== 'filtered') return setMarked((m) => (m.size ? new Set() : m));
    const ids = [...(entering ? unsent : []), ...unseen.map((c) => c.eventId)];
    if (!ids.length) return;
    setMarked((m) => new Set([...m, ...ids]));
    // A closing that arrives while the list is open leaves the folds as they are.
    if (entering) setShut((f) => new Set([...f].filter((k) => k !== 'closed')));
    markSeen(ids);
  }, [here, covered, unseen.map((c) => c.eventId).join()]);

  // Follow up's Select: several jobs closed for one reason.
  const [selecting, setSelecting] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [why, setWhy] = useState<Why>('noReply');
  const chosen = selecting ? lists.follow.filter((j) => ticked.has(j.id)) : [];
  const endSelect = () => { setSelecting(false); setTicked(new Set()); unsay(CLOSE_FAILED); };
  // Another list: its own page of rows, and no Select.
  useLayoutEffect(() => { setShown({}); if (selecting) endSelect(); }, [list]);
  // A ticked job that went by itself is said, and no longer counted. One not there yet (its close was just refused) is not one that went.
  const inFollow = useRef<ReadonlyMap<number, JobSummary>>(new Map());
  useLayoutEffect(() => {
    const now = new Map(lists.follow.map((j) => [j.id, j]));
    const went = selecting ? [...inFollow.current.values()].filter((j) => ticked.has(j.id) && !now.has(j.id)) : [];
    inFollow.current = now;
    if (selecting && !now.size) endSelect();
    if (!went.length) return;
    setTicked((t) => new Set([...t].filter((id) => !went.some((j) => j.id === id))));
    toast(copy.closeMany.left(jobInSentence(went[0], true), went.length, ticked.size - went.length), { waits: true }); // an Undo still offered stays
  }, [lists.follow.map((j) => j.id).join()]);

  const setStatus = useSetStatus({ silent: true });
  const undoMove = useUndoMove();
  const saveNote = useSaveNote();
  const kept = useKeptFocus();
  useLayoutEffect(() => {
    const at = (s: string) => kept.ref.current?.querySelector(`[role="group"] ${s}`);
    const show = () => reveal(at(':focus') ?? at('[aria-pressed="true"]'));
    show();
    void document.fonts?.ready.then(show); // the app's font, once in, is wider than the fallback
  }, [here, covered]); // hidden, nothing scrolls: again once it shows
  const passed = useRef(-Infinity);
  // Pass acts at once; the message carries Undo and a box for the reason. The job goes back to the same place: the order is the list's own.
  const pass = (j: JobSummary) => {
    const after = decide(j.id);
    void setStatus.mutateAsync({ id: j.id, status: 'done', from: j.status, outcome: 'Abandoned' }).then(
      (r) => { after?.go(); moveToast(j, 'done', r.eventId, (eventId) => {
        const back = undoMove.mutateAsync({ id: j.id, eventId });
        focusAfterUndo(`article[data-job-id="${j.id}"]`, back);
        const arrive = after?.reopen?.();
        if (arrive) void back.then(arrive, () => undefined);
        return back;
      }, { ended: 'passed', save: saveNote }); },
      (e: Error) => moveFailedToast(j, e, () => pass(j)),
    );
  };

  const closeJobs = useCloseJobs();
  const undoClose = useUndoClose();
  const close = (js: JobSummary[], why: Why) => {
    const said = copy.closeMany, name = (id: number) => jobInSentence(js.find((j) => j.id === id)!, true);
    const open = js.find((j) => j.id === selectedId);
    const after = open && onPassedOpen?.(open.id, new Set(js.map((j) => j.id)));
    const how = ENDING[why];
    const sent = closeJobs.mutateAsync({ items: js.map((j) => ({ id: j.id, from: j.status, followUpOn: j.followUpOn! })), ...how });
    endSelect();
    barRedrawn();
    sent.then(({ closed, left }) => {
      const stay = left.filter((l) => !l.done), gone = left.filter((l) => l.done), first = closed[0];
      const others = [stay.length > 0 && said.stays(name(stay[0].id), stay.length - 1), gone.length > 0 && said.already(name(gone[0].id), gone.length - 1)];
      if (!first) return toast([said.none, ...others].filter(Boolean).join(' '));
      const openClosed = open && closed.some((c) => c.id === open.id);
      if (openClosed) after?.go();
      const word = why === 'withdrew' ? 'I withdrew' : endedWord(why).toLowerCase();
      toast([said.closed(jobInSentence(js.find((j) => j.id === first.id)!), closed.length, word), ...others].filter(Boolean).join(' '), { undo: {
        said: said.back(name(first.id), closed.length), failed: said.undoFailed(jobInSentence(js.find((j) => j.id === first.id)!), closed.length), run: () => {
          const back = undoClose.mutateAsync({ items: closed, ...how });
          // The first of those that came back.
          focusAfterUndo(() => closed.map((c) => kept.ref.current?.querySelector<HTMLElement>(`article[data-job-id="${c.id}"]`)).find(Boolean) ?? null, back);
          const arrive = openClosed ? after?.reopen?.() : undefined;
          if (arrive) void back.then((r) => { if (r.back.includes(open!.id)) arrive(); }, () => undefined);
          return back.then((r) => `${said.back(name(r.back[0]), r.back.length)}${r.left.length ? ` ${said.notBack(name(r.left[0]), r.left.length - 1)}` : ''}`);
        },
      } });
    }, (e: Error) => {
      // As it was before the press, unless the person went to another list or has begun anew: a job must not take another's reason.
      if (latest.current.here === 'follow' && !latest.current.selecting) {
        const on = document.activeElement?.closest('article[data-job-id]');
        flushSync(() => { setWhy(why); setSelecting(true); setTicked(new Set(js.map((j) => j.id))); });
        on?.querySelector('input')?.focus(); // a row takes no focus in Select: its box does
      }
      toast.error(`${said.failed(jobInSentence(js[0]), js.length)} ${e.message}`, { id: CLOSE_FAILED, action: { label: 'Try again', onClick: () => latest.current.close(js, why) } });
    });
  };

  // Keep all out and the rows' own answers exclude each other: a row's answer during it would be a 409 and a second toast. Refs, not
  // isPending (the last render's): two presses a few ms apart both see it false.
  const ok = useOkRejected({ silent: true }); // a refusal is retried, then said here
  const undoOk = useUndoOk();
  const allOut = useRef(false);
  const rowsOut = useRef(0);
  const [out, setOut] = useState(0);
  // The Filtered list's own count, whichever list is shown: going to a shorter list takes no row, so holds no press.
  const filteredIds = [...waiting.map((l) => l.jobId), ...lists.filtered.map((j) => j.id)];
  const rowGone = useRowGone(filteredIds);
  /** Keeps these out, in one request; `said` words the message and its Undo, `reveal` brings the rows back in sight. */
  const keepOut = async (first: { jobId: number; eventId: number }[], said: (n: number) => { done: string; back: string; failed: string }, reveal: () => void, after: () => void = () => undefined) => {
    if (allOut.current || rowsOut.current) return;
    allOut.current = true;
    let sent = first; // no `same`: not counted
    try {
      try {
        await ok.mutateAsync({ items: sent });
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 409)) throw e;
        // All or nothing: one job answered elsewhere refuses them all. Read the list again and send what is left, once.
        await qc.refetchQueries({ queryKey: ['jobs'] });
        const now = qc.getQueryData<JobsData>(['jobs']);
        const left = new Set([...(now?.rejected ?? []), ...(now?.duplicates ?? []), ...(now?.closed ?? []), ...(now?.folded ?? []).filter((f) => f.waiting)].map((x) => `${x.jobId}:${x.eventId}`));
        sent = sent.filter((x) => left.has(`${x.jobId}:${x.eventId}`));
        if (!sent.length) throw e;
        await ok.mutateAsync({ items: sent });
      }
      const items = sent;
      const say = said(items.length);
      // Drawn before `after`, which may focus its Undo.
      flushSync(() => toast(say.done, { undo: { said: say.back, failed: say.failed, run: () => {
        const back = undoOk.mutateAsync({ items });
        reveal(); // the rows come back in sight, and take focus
        focusAfterUndo(`article[data-job-id="${items[0].jobId}"]`, back);
        return back;
      } } }));
      after();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      allOut.current = false;
    }
  };
  const unshut = (of: ReadonlySet<Group | undefined>) => setShut((f) => new Set([...f].filter((k) => !of.has(k))));
  const showLinks = () => unshut(new Set<Group>(['links']));
  useLayoutEffect(() => {
    if (!seeLinks || here !== 'filtered') return;
    showLinks();
    document.getElementById('group-links')?.focus();
    seeLinks();
  });
  const keepAll = (all: JobSummary[]) => {
    const of = new Set(all.map((j) => kinds.get(j.id)));
    return keepOut(all.flatMap((j) => { const e = closedBy.get(j.id) ?? entries.get(j.id) ?? copies.get(j.id); return e ? [{ jobId: j.id, eventId: e.eventId }] : []; }),
      (n) => ({ done: copy.rejected.okAllToast(n), back: copy.rejected.undoBackAll(n), failed: `Couldn't undo Keep ${all.length === 1 ? 'it' : 'all'} out.` }), () => unshut(of));
  };
  // The group goes with the press: focus goes to the message's Undo, unless the person has moved on.
  const clearLinks = () => {
    const moved = watchMoved();
    return keepOut(links.map(({ jobId, eventId }) => ({ jobId, eventId })), (n) => ({ done: copy.folded.cleared(n), back: copy.folded.clearedBack(n), failed: copy.folded.clearFailed(n) }),
      // An error still showing holds this message back, and its Undo is an older one: focus stays on the heading.
      showLinks, () => { if (!moved()) document.querySelector<HTMLElement>('[data-message-bar=""] [data-undo]')?.focus(); });
  };

  const mark = useMarkViewed();
  const marking = useRef(false);
  const newIds = lists.decide.filter((j) => j.isNew).map((j) => j.id);
  const markAll = () => {
    if (marking.current) return;
    marking.current = true;
    mark.mutateAsync({ ids: newIds }).then(barRedrawn).catch(() => undefined).finally(() => { marking.current = false; });
  };

  const [follow, setFollow] = useState<{ id: number; focus: 'date' | 'reason' } | null>(null);
  // Stable for the life of the list, so typing, hovering and a poll draw only the rows whose job changed.
  const latest = useRef({ onOpen, onChat, pass, decide: (_id: number): AfterActs | undefined => undefined, here, selecting, close });
  const decide = (id: number) => (id === selectedId ? onPassedOpen?.(id) : undefined);
  latest.current = { onOpen, onChat, pass, decide, here, selecting, close };
  const [acts] = useState<RowActs>(() => ({
    open: (id) => latest.current.onOpen(id),
    chat: (id) => latest.current.onChat(id),
    decide: (id) => latest.current.decide(id),
    pass: (j) => {
      const now = performance.now();
      if (now - passed.current < PRESS_GAP) return; // not counted: it does not put off the next one
      passed.current = now;
      latest.current.pass(j);
    },
    followDialog: (id, focus) => setFollow({ id, focus }),
    tick: (id, on) => setTicked((t) => { const next = new Set(t); if (on) next.add(id); else next.delete(id); return next; }),
    begin: (e) => { if (allOut.current || rowGone(e)) return false; setOut(++rowsOut.current); return true; },
    end: () => setOut(--rowsOut.current),
  }));
  const followJob = follow && all.find((j) => j.id === follow.id);

  // Once shown, the line keeps its place while the list stays: a row passed must not move the next one out from under the pointer.
  const lineShown = useRef(false);
  const unchecked = closedEvery === null ? 0 : linkedinUnchecked;
  lineShown.current ||= !!(lists.unread.length || newIds.length || unseen.length || unchecked);
  // A group's header and Keep all take no press just after the list changed.
  const listMoved = useJustChanged(`${here} ${filteredIds.join()}`);
  // No row, and no button of the bar, takes a press just after the person's own press in the bar or on "Show more" redrew it: the bar's
  // buttons take each other's places, and the rows move.
  const [barRedrawn, justRedrawn] = useOwnRedraw();
  // Cancel stands where Select was: a second tap does not press it. A row just below may be ticked at once.
  const [selectPressed, justSelect] = useOwnRedraw({ ms: PRESS_GAP });
  const hold = (selector: string) => (e: MouseEvent) => {
    const at = (e.target as Element).closest(selector);
    if (!at || !justRedrawn({ detail: e.detail, currentTarget: (e.target as Element).closest('button, label') ?? at })) return;
    e.preventDefault();
    e.stopPropagation();
  };
  // "See them": the first closed job takes focus once its list is drawn.
  const toClosed = useRef(false);
  useLayoutEffect(() => {
    if (!toClosed.current || here !== 'filtered') return;
    const first = kept.ref.current?.querySelector<HTMLElement>(`article[data-job-id="${lists.filtered[0]?.id}"]`);
    if (!first) return; // its group is still shut: the draw that unfolds it comes next
    toClosed.current = false;
    first.focus();
  });
  const unreadLink = useRef(false);
  // Back from the unread page in the job's place: its link takes focus, as from the page here.
  const was = useRef(list);
  if (unreadAside && was.current === 'unread' && list !== 'unread') unreadLink.current = true;
  was.current = list;
  // With no link left there is none to take it: the list's own button does.
  useLayoutEffect(() => {
    if (!unreadLink.current || lists.unread.length) return;
    unreadLink.current = false;
    if (document.activeElement === document.body) kept.ref.current?.querySelector<HTMLElement>('[role="group"] [aria-pressed="true"]')?.focus();
  });

  const follows = lists.follow.length;
  const off = dup && !dup.enabled ? ` ${copy.rejected.dupOff}` : '';
  const empty: Record<Exclude<ListId, 'unread'>, [string, string]> = {
    decide: ['Every job has a decision', 'New jobs from your searches and links show up here, best fit first.'],
    follow: ['No follow-ups due', 'Jobs you applied to come back here when it is time to check on them.'],
    snoozed: ['Nothing snoozed', 'Snooze a job to see it again on a date you choose.'],
    filtered: ['Nothing filtered out', closedEvery === undefined ? `Jobs that score below your line of ${line} are listed here, so you can check them.${off}`
      : copy.closedPost.empty([lowOn && 'low scores', (dup?.enabled ?? true) && 'copies', closedEvery !== null && 'closed posts'].filter((x): x is string => !!x))],
  };
  const nCopies = items.filter((j) => copies.has(j.id)).length;
  const researched = lists.decide.filter((j) => j.status === 'ingested' && !j.researchSkipped && (!j.byHand || j.why != null)).length;
  const foot = here === 'decide' ? `${researched} researched, best fit first.`
    : here === 'snoozed' ? `Snoozed jobs come back on their own at the time shown, or stay until you bring them back. Until then the re-score sweep and auto-dismiss skip them.`
      : here === 'filtered' && (links.length > 0 || items.some((j) => kinds.get(j.id) !== 'closed')) ? 'Your answers here teach the AI.' : '';

  const row = (j: JobSummary) => (
    <JobRow key={j.id} job={j} list={here} acts={acts} today={today} been={been.get(j.id)} line={line} noProfile={noProfile}
      entry={here === 'filtered' ? entries.get(j.id) : undefined} duplicate={here === 'filtered' ? copies.get(j.id) : undefined}
      closed={here === 'filtered' ? closedBy.get(j.id) : undefined} onlyClosed={here === 'filtered' && closed !== undefined && present.join() === 'closed'}
      fresh={here === 'filtered' && closedBy.has(j.id) && newIn.has(closedBy.get(j.id)!.eventId)}
      selected={selectedId === j.id} notSaved={selectedId !== j.id && scoresNotSaved(qc, j.id)} ticked={selecting && here === 'follow' ? ticked.has(j.id) : undefined} />
  );
  const keepButton = (all: JobSummary[], about?: string) => {
    const words = all.length === 1 ? 'Keep it out' : `Keep all ${all.length} out`;
    return (
      <Button variant="ghost" className={`${ICON} shrink-0`} aria-label={words} title={words} aria-describedby={about} disabled={ok.isPending || out > 0} onClick={(e) => { if (!listMoved(e)) void keepAll(all); }}><Trash2Icon /></Button>
    );
  };
  const groupNames: Record<FilteredKind, string> = { closed: copy.closedPost.group, copy: copy.closedPost.copies, score: copy.closedPost.belowShort(line) };
  // A list's rows as far as they are drawn, then the way to more of them.
  const paged = <T,>(of: T[], idOf: (x: T) => number, draw: (x: T) => ReactNode, k: Group | 'all', about?: string): ReactNode[] => {
    if (here !== 'filtered') return of.map(draw);
    const n = drawn(of.map(idOf), k);
    return [...of.slice(0, n).map(draw), of.length > n && (
      <div key={`more-${k}`} className="border-b p-3 text-center"><Button variant="outline" className={H} aria-describedby={about} onClick={() => {
        // The first of the new rows, not the button's next place.
        flushSync(() => setShown((s) => ({ ...s, [k]: n + PAGE })));
        barRedrawn();
        kept.ref.current?.querySelector<HTMLElement>(`article[data-job-id="${idOf(of[n])}"]`)?.focus();
      }}>{copy.rejected.more(Math.min(PAGE, of.length - n))}</Button></div>
    )];
  };
  const jobRows = (of: JobSummary[], k: Group | 'all', about?: string) => paged(of, (j) => j.id, row, k, about);
  // `wrap`: a long name takes a second line rather than being cut.
  const head = (k: Group, name: string, title: string, n: number, bin: ReactNode, wrap?: boolean) => (
    <div key={k} data-group-head className="flex min-h-11 flex-wrap items-center gap-x-3 border-b bg-background px-2">
      <h3 className="min-w-0 flex-1">
        <Button id={`group-${k}`} variant="ghost" className={`w-full justify-start px-2 font-semibold aria-expanded:not-hover:bg-transparent ${wrap ? WRAP : H}`} aria-expanded={!shut.has(k)}
          title={title}
          onClick={(e) => { if (!listMoved(e)) setShut((f) => { const next = new Set(f); if (!next.delete(k)) next.add(k); return next; }); }}>
          {shut.has(k) ? <ChevronRightIcon /> : <ChevronDownIcon />}<span className={wrap ? 'min-w-0' : 'min-w-0 truncate'}>{name}</span>{' '}<span className="font-medium text-muted-foreground tabular-nums">{n}</span>
        </Button>
      </h3>
      <span className="pr-2">{bin}</span>
    </div>
  );
  const linksName = copy.folded.group(links.length);
  const linkGroup: ReactNode[] = links.length === 0 ? [] : [
    head('links', linksName, linksName, links.length,
      <Button variant="ghost" className={`${ICON} shrink-0`} aria-label={copy.folded.clear(links.length)} title={copy.folded.clear(links.length)} aria-describedby="group-links" disabled={ok.isPending || out > 0} onClick={(e) => { if (!listMoved(e)) void clearLinks(); }}><Trash2Icon /></Button>, true),
    ...(shut.has('links') ? [] : paged(links, (l) => l.jobId, (l) => <FoldedRow key={l.jobId} link={l} selected={selectedId === l.jobId} acts={acts} reveal={showLinks} />, 'links', 'group-links')),
  ];
  // Headers and rows side by side, so a group that goes does not draw the other rows anew.
  const body: ReactNode[] = !grouped ? jobRows(rows, 'all') : present.flatMap((k) => {
    const of = items.filter((j) => kinds.get(j.id) === k);
    return [
      head(k, groupNames[k], k === 'score' ? copy.closedPost.below(line) : groupNames[k], of.length, keepButton(of, `group-${k}`)),
      ...(shut.has(k) ? [] : jobRows(of, k, `group-${k}`)),
    ];
  });
  // The line above To decide, and its parts.
  const notice = unseen.length > 0 ? [
    <span key="closed" className="min-w-0 flex-1 text-muted-foreground">{copy.closedPost.line(unseen.length)}{' '}
      <Button variant="link" className={IN_LINE} onClick={() => { barRedrawn(); toClosed.current = true; onList('filtered'); }}>{copy.closedPost.see(unseen.length)}</Button>
    </span>,
    <Button key="x" variant="ghost" className={ICON} aria-label={copy.closedPost.dismiss} title={copy.closedPost.dismiss} onClick={() => { barRedrawn(); markSeen(unseen.map((c) => c.eventId)); }}><XIcon /></Button>,
  ] : unchecked > 0 ? (
    <span key="signin" className="min-w-0 flex-1 text-mid">{copy.closedPost.unchecked(unchecked)}{' '}
      <Button variant="link" className={IN_LINE} onClick={onSignIn}>{copy.closedPost.signIn}</Button>
    </span>
  ) : null;
  const unreadButton = lists.unread.length > 0 && (
    <Button key="unread" variant="link" className={`${LINK} h-auto min-h-9 min-w-0 shrink text-left whitespace-normal max-[840px]:h-auto max-[840px]:min-h-11 [@media(height<480px)]:h-auto [@media(height<480px)]:min-h-11`} ref={(b) => { if (b && unreadLink.current) { unreadLink.current = false; b.focus(); } }} onClick={() => onList('unread')}>
      {lists.unread.length === 1 ? '1 link could not be read' : `${lists.unread.length} links could not be read`}
    </Button>
  );
  const seenButton = newIds.length > 0 && <Button key="seen" variant="link" className={`${LINK} min-w-0 shrink text-right whitespace-normal`} disabled={mark.isPending} onClick={markAll}>Mark {newIds.length} new as seen</Button>;

  const only = closed !== undefined ? present[0] : undefined;
  const summary = only === 'closed' ? copy.closedPost.count(items.length) : only === 'copy' ? (nCopies === 1 ? '1 copy' : `${nCopies} copies`)
    : only === 'score' ? `${items.length} below your line of ${line}` : `${nCopies ? `${nCopies === 1 ? '1 copy' : `${nCopies} copies`}, ` : ''}${items.length - nCopies} below your line of ${line}`;

  return (
    <div {...kept} onKeyDown={(e) => {
      // Not from the reason's own list, which closes on it.
      if (e.key !== 'Escape' || !selecting || e.defaultPrevented || !e.currentTarget.contains(e.target as Element)) return;
      e.preventDefault();
      e.stopPropagation();
      endSelect();
    }} className={`${selecting ? 'flex flex-col ' : ''}mx-auto w-full max-w-2xl min-[672px]:border-x min-h-full bg-card [&_[data-variant=outline]:not(:hover):not([aria-expanded=true])]:bg-card`}>
      {here === 'unread' ? <UnreadLinks jobs={jobs} unread={lists.unread} onOpen={onOpen} onBack={() => { unreadLink.current = true; onList('decide'); }} /> : (
        <>
          <div className="sticky top-0 z-10 bg-card">
          <div role="group" aria-label="Show" className="flex flex-wrap gap-0.5 border-b bg-card p-2 compact:flex-nowrap compact:overflow-x-auto compact:[scrollbar-width:none]">
            {INBOX_LISTS.map((k) => (
              <Button key={k} variant="ghost" aria-pressed={here === k} onClick={() => onList(k)} onFocus={(e) => reveal(e.currentTarget)}
                className="h-auto min-h-9 flex-[1_0_auto] px-1 py-1 text-muted-foreground aria-pressed:bg-accent aria-pressed:font-semibold aria-pressed:text-foreground max-[840px]:min-h-11 [@media(height<480px)]:min-h-11">
                {/* The margins are the bubble's room, up to "99+" (which sits 1 px nearer its label here), equal so the label is centred, and stay at 0: a button never changes width with its count. */}
                <span className="relative mx-[27px]">{NAMES[k]}{lists[k].length > 0 && ' '}<CountBubble n={lists[k].length} max={99} tone={TONES[k]} className="left-[calc(100%+1px)] [[aria-pressed=true]_&]:ring-accent" /></span>
              </Button>
            ))}
          </div>
          {here === 'follow' && follows > 0 && (
            <div className="flex min-h-11 items-center justify-between gap-x-3 border-b px-4 py-0.5">
              {selecting ? (
                <label className={`flex cursor-pointer items-center gap-3 whitespace-nowrap ${H} h-auto min-h-9 max-[840px]:min-h-11`}>
                  <input type="checkbox" className="size-5 accent-primary outline-offset-2 outline-ring focus-visible:outline-3" checked={chosen.length === follows} ref={(b) => { if (b) b.indeterminate = chosen.length > 0 && chosen.length < follows; }}
                    onChange={(e) => setTicked(new Set(e.target.checked ? lists.follow.map((j) => j.id) : []))} />
                  All {follows}
                </label>
              ) : <span className="text-muted-foreground">{follows} due</span>}
              <Button variant="link" className={LINK} onClick={(e) => {
                if (justSelect(e)) return;
                selectPressed();
                if (selecting) return endSelect();
                setWhy('noReply');
                setSelecting(true);
              }}>{selecting ? 'Cancel' : 'Select'}</Button>
            </div>
          )}
          </div>
          <section aria-labelledby="inbox-list" data-focus-group onClickCapture={hold('article[data-job-id]')}>
            <h2 id="inbox-list" data-focus-home={items.length + links.length > 0 || undefined} tabIndex={-1} className="sr-only">{NAMES[here]}</h2>
            {here === 'decide' && lineShown.current && (
              <div onClickCapture={hold('button')} className="flex min-h-11 flex-wrap items-center gap-x-3 border-b px-4 py-0.5">
                {notice ? (
                  // The notice and, at the end of its row, its X; what else there is goes on a second row.
                  <>
                    {notice}
                    {(unreadButton || seenButton) && <div key="second" className="relative flex min-w-0 basis-full items-center justify-between gap-x-3">{unreadButton || <span />}{seenButton}</div>}
                  </>
                ) : (
                  <>
                    {unreadButton}
                    <span className="flex-1" />
                    {seenButton}
                  </>
                )}
              </div>
            )}
            {reading.length > 0 && (
              <div className="border-b">
                <Button variant="ghost" className="h-11 w-full justify-start rounded-none px-4" aria-expanded={open} onClick={() => setOpen(!open)}>
                  {open ? <ChevronDownIcon /> : <ChevronRightIcon />}Reading {reading.length === 1 ? '1 new job' : `${reading.length} new jobs`}
                </Button>
                {open && reading.map((j) => {
                  const p = j.progress!, step = p.at ?? p.step, of = p.of ?? 4;
                  return (
                    <article key={j.id} data-job-id={j.id} tabIndex={0} onClick={() => onOpen(j.id)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onOpen(j.id); } }}
                      className="cursor-pointer px-4 py-2 pl-11 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset">
                      <div className="truncate" title={j.url}>{j.url ? linkLabel(j.url) : jobInSentence(j)}</div>
                      <div className="text-muted-foreground">{p.waiting ?? `Step ${step} of ${of}: ${p.label}`}</div>
                      {!p.waiting && <progress aria-label={`Step ${step} of ${of}`} max={of} value={step} className="h-1 w-full accent-primary" />}
                    </article>
                  );
                })}
              </div>
            )}
            {here === 'filtered' && items.length > 0 && !grouped && (
              <div className="flex min-h-11 flex-wrap items-center gap-x-3 border-b px-4 py-0.5">
                <span className="text-muted-foreground">{summary}</span>
                <span className="flex-1" />
                {keepButton(items)}
              </div>
            )}
            {linkGroup}
            {body}
            {items.length + links.length === 0 ? (
              <div className="mx-auto max-w-md px-6 py-12 text-center">
                <h3 data-focus-home tabIndex={-1} className="text-xl font-semibold outline-none">{empty[here][0]}</h3>
                <p className="mt-2 text-muted-foreground">{empty[here][1]}</p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  {here === 'decide' ? (
                    <>
                      {follows ? <Button className={H} onClick={() => onList('follow')}>See {follows === 1 ? '1 follow-up' : `${follows} follow-ups`}</Button> : <Button className={H} onClick={onBoard}>See your applications</Button>}
                      <Button variant="outline" className={H} onClick={onAdd}>Add jobs</Button>
                    </>
                  ) : <Button className={H} onClick={() => onList('decide')}>See jobs to decide</Button>}
                </div>
              </div>
            ) : foot && <p className="px-4 py-3 text-xs text-muted-foreground">{foot}</p>}
          </section>
          {selecting && (
            <div className="sticky bottom-0 z-10 mt-auto flex flex-wrap items-center gap-[8px] border-t bg-card px-[12px] py-[8px]">
              <p role="status" className="sr-only">{chosen.length} selected</p>
              <Select value={why} onValueChange={(v) => setWhy(v as Why)}>
                <SelectTrigger aria-label="Reason for all of them" className="data-[size=default]:h-auto data-[size=default]:min-h-9 max-[840px]:data-[size=default]:min-h-11 [@media(height<480px)]:data-[size=default]:min-h-11"><SelectValue /></SelectTrigger>
                <SelectContent>{WHY.map(([k, label]) => <SelectItem key={k} value={k}>{label}</SelectItem>)}</SelectContent>
              </Select>
              {/* It goes with its rows: focus goes to the row now in the first one's place. */}
              <Button data-to-row={lists.follow.findIndex((j) => ticked.has(j.id))} className={`${H} flex-1`} disabled={!chosen.length} onClick={() => close(chosen, why)}>{copy.closeMany.button(chosen.length)}</Button>
            </div>
          )}
        </>
      )}
      {followJob && <FollowDialog job={followJob} focus={follow!.focus} onClose={() => setFollow(null)} />}
    </div>
  );
}
