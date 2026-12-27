import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { toast } from '@/lib/messages';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { copy, localDay, type DuplicateEntry, type DupAuto, type JobsData, type JobSummary, type ProfileData, type RejectedEntry } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/api/client';
import { type Enqueued, useApplyEnabled, useEnqueue, useMarkViewed, useOkRejected, useOnce, useSetStatus, useUndoMove, useUndoOk } from '@/api/hooks';
import { MissingBasics, SKIP } from '@/features/applying/PanelCards';
import { FollowUpDialog, useFollowUp } from '@/features/detail/FollowUp';
import { useSaveNote } from '@/features/detail/MoveNote';
import { moveFailedToast, moveToast } from '@/features/detail/moveToast';
import { scoresNotSaved } from '@/features/detail/Sections';
import { CountBubble } from '@/features/shared/MetaLine';
import { companyNotes } from '@/lib/company';
import { jobInSentence, linkLabel } from '@/lib/format';
import type { AfterActs } from '@/features/detail/afterMove';
import { beingRead, INBOX_LISTS, inboxLists, type ListId } from '@/lib/lists';
import { focusAfterUndo } from '@/lib/return-focus';
import { useRowGone } from '@/lib/too-soon';
import { JobRow, type RowActs } from './JobRow';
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
  /** Opens an apply run in the run panel (Task 21's Apply for me). */
  onOpenRun?: (runId: number, jobId: number) => void;
  /** The open job was passed from its row: the host moves on as after any decision, and returns how to come back to it. */
  onPassedOpen?: (id: number) => AfterActs;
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
  /** The user's copies setting. */
  dup?: DupAuto;
  /** The user's auto-dismiss line. */
  line: number;
}

const NAMES: Record<ListId, string> = { decide: 'To decide', follow: 'Follow up', snoozed: 'Snoozed', filtered: 'Filtered', unread: 'Links that could not be read' };
const TONES = { decide: 'action', follow: 'due', snoozed: 'quiet', filtered: 'quiet' } as const;
const PAGE = 20;
/** A section button past the edge of the phone's sideways row comes into view. */
const reveal = (e: Element | null | undefined) => e?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
// 44 px in the phone layout (`useCompact`'s query, so a phone on its side too).
const H = 'h-9 max-[839px]:h-11 [@media(height<480px)]:h-11';
// At least 44 wide under a finger: "Select" alone is narrower in some fonts.
const LINK = `px-0 underline underline-offset-4 pointer-coarse:min-w-11 max-[839px]:min-w-11 [@media(height<480px)]:min-w-11 ${H}`;
/** Two presses this close are one: the second lands on what took the first one's place. */
const PRESS_GAP = 350;

/** The follow-up box for a row's "Pick a date" or reason: kept here, since a day in the future takes the row off the list. */
export function FollowDialog({ job, focus, onClose }: { job: JobSummary; focus: 'date' | 'reason'; onClose: () => void }) {
  const follow = useFollowUp(job, true);
  return <FollowUpDialog d={job} focus={focus} onSave={follow.save} onClose={onClose} />;
}

export function Inbox({ jobs, all = jobs, list, onList, selectedId, onOpen, onAdd, onBoard, noProfile = false, onOpenRun = () => undefined, onChat = () => undefined, rejected, duplicates = [], dup, line, onPassedOpen, unreadAside = false, covered = false }: InboxProps) {
  const today = localDay();
  const applyOn = useApplyEnabled(); // off: no Select, bulk start or basics card
  const qc = useQueryClient();
  const lists = useMemo(() => inboxLists(jobs, { today, rejected, duplicates }), [jobs, today, rejected, duplicates]);
  const been = useMemo(() => companyNotes(all), [all]);
  const entries = useMemo(() => new Map(rejected.map((e) => [e.jobId, e])), [rejected]);
  const copies = useMemo(() => new Map(duplicates.map((d) => [d.jobId, d])), [duplicates]);
  // The list drawn here: with the unread page in the job's place, To decide stays beside it.
  const here: ListId = list === 'unread' && unreadAside ? 'decide' : list;
  // Jobs being read from a link fold into one line; one typed by hand has its name and stays a row.
  const reading = here === 'decide' ? lists.decide.filter(beingRead) : [];
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const items = lists[here];
  // As many pages as the open job needs: next can step past the rows asked for.
  const drawn = Math.max(shown, Math.ceil((items.findIndex((j) => j.id === selectedId) + 1) / PAGE) * PAGE);
  const rows = here === 'decide' ? items.filter((j) => !reading.includes(j)) : here === 'filtered' ? items.slice(0, drawn) : items;

  const canApply = (j: JobSummary) => applyOn && j.status === 'ingested' && !!j.url && !j.applying && !j.agentApplied && !j.copyBlock;
  const [selecting, setSelecting] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [basics, setBasics] = useState<number[] | null>(null);
  const endSelect = () => { setSelecting(false); setTicked(new Set()); setBasics(null); };
  // The ticked jobs still in To decide, in the list's order: the queue runs them in this order.
  const chosen = lists.decide.filter((j) => ticked.has(j.id) && canApply(j)).map((j) => j.id);
  // Another list: its own page of rows, and no Select.
  useLayoutEffect(() => { setShown(PAGE); endSelect(); }, [list]);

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
  const rowsNow = () => [...(kept.ref.current?.querySelectorAll<HTMLElement>('article[data-job-id]') ?? [])];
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

  // Keep all out and the rows' own answers exclude each other: a row's answer during it would be a 409 and a second toast. Refs, not
  // isPending (the last render's): two presses a few ms apart both see it false.
  const ok = useOkRejected({ silent: true }); // a refusal is retried, then said here
  const undoOk = useUndoOk();
  const allOut = useRef(false);
  const rowsOut = useRef(0);
  const [out, setOut] = useState(0);
  // The Filtered list's own count, whichever list is shown: going to a shorter list takes no row, so holds no press.
  const rowGone = useRowGone(lists.filtered.map((j) => j.id));
  const keepAll = async () => {
    if (allOut.current || rowsOut.current) return;
    allOut.current = true;
    let sent = lists.filtered.flatMap((j) => { const e = entries.get(j.id) ?? copies.get(j.id); return e ? [{ jobId: j.id, eventId: e.eventId }] : []; }); // no `same`: not counted
    try {
      try {
        await ok.mutateAsync({ items: sent });
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 409)) throw e;
        // All or nothing: one job answered elsewhere refuses them all. Read the list again and send what is left, once.
        await qc.refetchQueries({ queryKey: ['jobs'] });
        const now = qc.getQueryData<JobsData>(['jobs']);
        const left = new Set([...(now?.rejected ?? []), ...(now?.duplicates ?? [])].map((x) => `${x.jobId}:${x.eventId}`));
        sent = sent.filter((x) => left.has(`${x.jobId}:${x.eventId}`));
        if (!sent.length) throw e;
        await ok.mutateAsync({ items: sent });
      }
      const items = sent;
      toast(copy.rejected.okAllToast(items.length), { undo: { said: copy.rejected.undoBackAll(items.length), failed: "Couldn't undo Keep all out.", run: () => {
        const back = undoOk.mutateAsync({ items });
        focusAfterUndo(`article[data-job-id="${items[0].jobId}"]`, back);
        return back;
      } } });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      allOut.current = false;
    }
  };

  const mark = useMarkViewed();
  const marking = useRef(false);
  const newIds = lists.decide.filter((j) => j.isNew).map((j) => j.id);
  const markAll = () => {
    if (marking.current) return;
    marking.current = true;
    mark.mutateAsync({ ids: newIds }).catch(() => undefined).finally(() => { marking.current = false; });
  };

  const [follow, setFollow] = useState<{ id: number; focus: 'date' | 'reason' } | null>(null);
  // Stable for the life of the list, so typing, hovering and a poll draw only the rows whose job changed.
  const latest = useRef({ onOpen, onChat, pass, decide: (_id: number): AfterActs | undefined => undefined });
  const decide = (id: number) => (id === selectedId ? onPassedOpen?.(id) : undefined);
  latest.current = { onOpen, onChat, pass, decide };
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
    tick: (id, on) => setTicked((t) => { const next = new Set(t); if (on) next.add(id); else next.delete(id); return next; }),
    followDialog: (id, focus) => setFollow({ id, focus }),
    begin: (e) => { if (allOut.current || rowGone(e)) return false; setOut(++rowsOut.current); return true; },
    end: () => setOut(--rowsOut.current),
  }));
  const followJob = follow && all.find((j) => j.id === follow.id);

  // Apply for me, in bulk: the four basics first when they were never confirmed.
  const enqueue = useEnqueue();
  const { once, pending } = useOnce();
  // One toast per start: how many were queued and each job refused, by name and why.
  const report = (res: Enqueued) => {
    const name = (id: number) => { const j = jobs.find((x) => x.id === id); return j ? jobInSentence(j) : 'a job'; };
    const parts = [...(res.queued.length ? [`Queued ${res.queued.length}`] : []), ...res.skipped.map((s) => s.why === 'already-submitted' ? `you already applied to ${jobs.find((x) => x.id === s.id)?.company ?? 'this company'} through the agent` : `couldn't start ${name(s.id)}: ${SKIP[s.why] ?? 'the queue did not take it'}`)];
    const text = parts.join('; ');
    if (text) toast(`${text[0].toUpperCase()}${text.slice(1)}.`);
  };
  const queue = async (ids: number[]) => {
    const res = await enqueue.mutateAsync(ids);
    if (res.queued.length) flushSync(endSelect);
    report(res);
  };
  // ponytail: reads the profile the App keeps cached, no fetch of its own; with none cached yet the basics card shows (it loads the profile).
  // upgrade path: useProfile() here once every spec that renders the Inbox serves GET /profile.
  const start = () => {
    if (qc.getQueryData<ProfileData>(['profile'])?.apply?.basicsConfirmed !== true) return setBasics(chosen);
    once('bulk', () => queue(chosen));
  };
  // The card opens under the line, and grows when its details load: keep it in view as it sizes.
  useEffect(() => {
    const card = basics && document.querySelector('[data-basics]');
    if (!card) return;
    const ro = new ResizeObserver(() => card.scrollIntoView({ block: 'nearest' }));
    ro.observe(card);
    return () => ro.disconnect();
  }, [basics]);

  const startable = lists.decide.some(canApply);
  // Once shown, the line keeps its place while the list stays: a row passed must not move the next one out from under the pointer.
  const lineShown = useRef(false);
  lineShown.current ||= !!(lists.unread.length || newIds.length || startable);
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
    filtered: ['Nothing filtered out', `Jobs that score below your line of ${line} are listed here, so you can check them.${off}`],
  };
  const nCopies = items.filter((j) => copies.has(j.id)).length;
  const researched = lists.decide.filter((j) => j.status === 'ingested' && !j.researchSkipped && (!j.byHand || j.why != null)).length;
  const foot = here === 'decide' ? `${researched} researched, best fit first.`
    : here === 'snoozed' ? `Snoozed jobs come back on their own at the time shown, or stay until you bring them back. Until then ${applyOn ? 'Apply for me, ' : ''}the re-score sweep and auto-dismiss skip them.`
      : here === 'filtered' ? 'Your answers here teach the AI.' : '';

  return (
    <div {...kept} className="mx-auto max-w-2xl min-[672px]:border-x min-h-full bg-card [&_[data-variant=outline]:not(:hover):not([aria-expanded=true])]:bg-card">
      {here === 'unread' ? <UnreadLinks jobs={jobs} unread={lists.unread} onOpen={onOpen} onBack={() => { unreadLink.current = true; onList('decide'); }} /> : (
        <>
          <div role="group" aria-label="Show" className="sticky top-0 z-10 flex flex-wrap gap-0.5 border-b bg-card p-2 compact:flex-nowrap compact:overflow-x-auto compact:[scrollbar-width:none]">
            {INBOX_LISTS.map((k) => (
              <Button key={k} variant="ghost" aria-pressed={here === k} onClick={() => onList(k)} onFocus={(e) => reveal(e.currentTarget)}
                className="h-auto min-h-9 flex-[1_0_auto] px-1 py-1 text-muted-foreground aria-pressed:bg-accent aria-pressed:font-semibold aria-pressed:text-foreground max-[839px]:min-h-11 [@media(height<480px)]:min-h-11">
                {/* The margin is the bubble's room, up to "999+", and stays at 0: a button never changes width with its count. */}
                <span className="relative mr-9">{NAMES[k]}{lists[k].length > 0 && ' '}<CountBubble n={lists[k].length} tone={TONES[k]} className="[[aria-pressed=true]_&]:ring-accent" /></span>
              </Button>
            ))}
          </div>
          <section aria-labelledby="inbox-list" data-focus-group>
            <h2 id="inbox-list" data-focus-home={items.length > 0 || undefined} tabIndex={-1} className="sr-only">{NAMES[here]}</h2>
            {here === 'decide' && lineShown.current && (
              <div className="flex min-h-11 flex-wrap items-center gap-x-3 border-b px-4 py-0.5">
                {lists.unread.length > 0 && (
                  <Button variant="link" className={`${LINK} h-auto min-h-9 min-w-0 shrink text-left whitespace-normal max-[839px]:h-auto max-[839px]:min-h-11 [@media(height<480px)]:h-auto [@media(height<480px)]:min-h-11`} ref={(b) => { if (b && unreadLink.current) { unreadLink.current = false; b.focus(); } }} onClick={() => onList('unread')}>
                    {lists.unread.length === 1 ? '1 link could not be read' : `${lists.unread.length} links could not be read`}
                  </Button>
                )}
                <span className="flex-1" />
                {selecting ? (
                  <>
                    {/* It goes with the rows it starts: focus goes to the first row left, not up to the heading. */}
                    <Button key="start" data-to-row className={H} disabled={!chosen.length || pending('bulk')} onClick={start}>Start {chosen.length}</Button>
                    <Button key="cancel" variant="ghost" className={H} onClick={endSelect}>Cancel</Button>
                  </>
                ) : (
                  <>
                    {startable && <Button key="select" variant="link" className={LINK} onClick={() => setSelecting(true)}>Select</Button>}
                    {newIds.length > 0 && <Button key="seen" variant="link" className={LINK} disabled={mark.isPending} onClick={markAll}>Mark {newIds.length} new as seen</Button>}
                  </>
                )}
              </div>
            )}
            {selecting && basics && (
              <div data-basics className="border-b p-2">
                {/* It posts every id at once and calls onStarted when any was queued; with none it keeps open and says why. */}
                <MissingBasics jobIds={basics} onCancel={() => setBasics(null)} onStarted={(res) => { flushSync(endSelect); report(res); }} />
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
            {here === 'filtered' && items.length > 0 && (
              <div className="flex min-h-11 flex-wrap items-center gap-x-3 border-b px-4 py-0.5">
                <span className="text-muted-foreground">{nCopies > 0 && `${nCopies === 1 ? '1 copy' : `${nCopies} copies`}, `}{items.length - nCopies} below your line of {line}</span>
                <span className="flex-1" />
                {items.length > 1 && <Button variant="link" className={LINK} disabled={ok.isPending || out > 0} onClick={() => void keepAll()}>Keep all {items.length} out</Button>}
              </div>
            )}
            {rows.map((j) => (
              <JobRow key={j.id} job={j} list={here} acts={acts} today={today} been={been.get(j.id)} line={line} noProfile={noProfile} applyOn={applyOn}
                entry={here === 'filtered' ? entries.get(j.id) : undefined} duplicate={here === 'filtered' ? copies.get(j.id) : undefined}
                selected={selectedId === j.id} notSaved={selectedId !== j.id && scoresNotSaved(qc, j.id)} ticked={selecting && canApply(j) ? ticked.has(j.id) : undefined} />
            ))}
            {items.length > rows.length && here === 'filtered' && (
              <div className="p-3 text-center"><Button variant="outline" className={H} onClick={() => {
                // The first of the new rows, not the button's next place.
                flushSync(() => setShown(drawn + PAGE));
                rowsNow()[drawn]?.focus();
              }}>{copy.rejected.more(Math.min(PAGE, items.length - drawn))}</Button></div>
            )}
            {items.length === 0 ? (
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
        </>
      )}
      {followJob && <FollowDialog job={followJob} focus={follow!.focus} onClose={() => setFollow(null)} />}
    </div>
  );
}
