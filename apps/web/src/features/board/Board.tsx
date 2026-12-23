import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core';
import { AlarmClockIcon, ChevronLeftIcon } from 'lucide-react';
import { canMove, localDay, Status, statusLabel, type Ended, type JobSummary } from '@jh/shared';
import { useSetStatus, useUndoMove } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { AfterActs } from '@/features/detail/afterMove';
import { ENDING } from '@/features/detail/JobView';
import { NoteDialog, type NoteRequest } from '@/features/detail/MoveNote';
import { moveFailedToast, moveToast, snoozeToast } from '@/features/detail/moveToast';
import { scoresNotSaved } from '@/features/detail/Sections';
import { SnoozeMenu } from '@/features/detail/SnoozeMenu';
import { SpecifyDialog } from '@/features/detail/SpecifyDialog';
import { snoozeBody, untilFor, type SnoozeKey } from '@/features/detail/snooze';
import { FollowDialog } from '@/features/inbox/Inbox';
import { JobRow, type RowActs } from '@/features/inbox/JobRow';
import { companyNotes } from '@/lib/company';
import { jobInSentence } from '@/lib/format';
import { BOARD_STAGES, isBoardStage, type Stage } from '@/lib/lists';
import { afterGone, focusAfterUndo, focusLost, watchMoved } from '@/lib/return-focus';
import { useCompact } from '@/lib/use-compact';
import { useMounted } from '@/lib/use-mounted';
import { cn } from '@/lib/utils';
import { Column } from './Column';
import { JobCard } from './JobCard';
import { collision, toTarget } from './layout';

// A press since now: the user acting. A window switch blurs with no press; opening and refolding a column (one button) is a press.
const pressedSince = () => {
  let pressed = false;
  const mark = (e: Event) => {
    // Not a press: a held key's repeat, or a bare modifier (Alt or Ctrl of an Alt+Tab or Ctrl+Tab window switch).
    if (e instanceof KeyboardEvent && (e.repeat || ['Alt', 'Control', 'Meta', 'Shift'].includes(e.key))) return;
    pressed = true;
    for (const t of ['pointerdown', 'keydown']) document.removeEventListener(t, mark, true);
  };
  for (const t of ['pointerdown', 'keydown']) document.addEventListener(t, mark, true);
  return () => pressed;
};

type Move = Omit<Parameters<ReturnType<typeof useSetStatus>['mutate']>[0], 'id' | 'status' | 'from'>;
const stageName = (s: Stage) => (s === 'finished' ? 'Finished' : statusLabel(s));
/** A drop target in words: the columns, and the two above them. */
const targetName = (id: unknown) => (id === 'done' ? 'Finished' : id === 'snoozed' ? 'Snooze' : statusLabel(String(id)));
const ENDS: [Ended, string][] = [['rejected', 'Rejected'], ['noReply', 'No reply'], ['withdrew', 'I withdrew'], ['accepted', 'Accepted']];
const INSTRUCTIONS = 'To move a card, press Space, choose a column with the left and right arrow keys, or Snooze and Finished with the up arrow, then press Space. Escape cancels. Enter opens the job.';

export interface BoardProps {
  /** Every column and Finished, in order (`boardLists`). */
  lists: Record<Stage, JobSummary[]>;
  /** Every job, archived ones too: what a row's (i) counts. */
  all: JobSummary[];
  /** Finished, or the list a phone shows. On a desktop every other value is the columns. */
  stage: Stage;
  onStage: (s: Stage) => void;
  selectedId: number | null;
  onOpen: (id: number) => void;
  onChat: (jobId: number) => void;
  /** A decision made by a drop: what it does to the job beside the Board. Nothing when that is another job. */
  onDecide?: (id: number) => AfterActs | undefined;
  noProfile?: boolean;
}

/** A target above the columns, for a card being dragged (`to`: its status). After a keyboard drop it can hold focus, as a folded column does. */
function Target({ to, className, children }: { to: 'done' | 'snoozed'; className?: string; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: to });
  return <div ref={setNodeRef} data-status={to} data-collapsed className={cn('rounded-lg', isOver && 'outline-2 outline-primary outline-dashed', className)}>{children}</div>;
}

/** The applications: a column per stage (a phone shows one list at a time), and Finished. */
export function Board({ lists, all, stage, onStage, selectedId, onOpen, onChat, onDecide, noProfile }: BoardProps) {
  // Silent: a refused move toasts below with Try again (the MutationCache would toast it a second time without that button).
  const setStatus = useSetStatus({ silent: true });
  const undoMove = useUndoMove();
  const qc = useQueryClient();
  const compact = useCompact();
  const today = localDay();
  const been = useMemo(() => companyNotes(all), [all]);
  const jobs = BOARD_STAGES.flatMap((s) => lists[s]);
  const [held, setHeld] = useState<JobSummary | null>(null);
  // A card dropped on Finished: how it ended is asked, and nothing is sent until then.
  const [ending, setEnding] = useState<{ job: JobSummary; keyboard: boolean } | null>(null);
  // A card dropped on Snooze: the time menu is open there (`at`, its box) and nothing is sent until a time is chosen.
  // `specify`: the Specify dialog has taken over from the menu.
  const [snoozing, setSnoozing] = useState<{ job: JobSummary; keyboard: boolean; at: DOMRect | undefined; specify: boolean; initial?: Date } | null>(null);
  const [noting, setNoting] = useState<NoteRequest | null>(null);
  const note = useRef<string | undefined>(undefined);
  const [follow, setFollow] = useState<{ id: number; focus: 'date' | 'reason' } | null>(null);
  // 5 px before a mouse drag starts, so a click still opens the card; a finger presses and holds, so that a swipe scrolls the column;
  // only Space lifts by keyboard (Enter opens).
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
    useSensor(KeyboardSensor, { keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space'] }, coordinateGetter: toTarget }),
  );
  const board = useRef<HTMLDivElement>(null);
  const card = (id: number) => board.current?.querySelector<HTMLElement>(`article[data-job-id="${id}"]`) ?? null;
  const cardNow = useRef(card);
  cardNow.current = card;
  // The open job's card in sight, on arrival too: its column can lie behind the job.
  const openHere = jobs.some((j) => j.id === selectedId);
  useEffect(() => { if (openHere) cardNow.current(selectedId!)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [selectedId, openHere]);

  // A keyboard drop keeps focus on the card, re-rendered in its new column once the move shows (or on the strip of a folded one).
  const dropped = useRef<{ id: number; to: Status; nth: number } | null>(null);
  // The strip the latest folded-column drop focused, and whether the user has pressed anything since.
  const stripped = useRef<{ nth: number; moved: () => boolean } | null>(null);
  const keyDrops = useRef(0);
  // Keyboard moves still waiting on the server, by drop number: focus on nothing belongs to the latest of them.
  const inFlight = useRef(new Set<number>());
  const mounted = useMounted();
  useEffect(() => {
    const d = dropped.current;
    // Decide only once the move shows.
    if (!d || jobs.find((j) => j.id === d.id)?.status !== d.to) return;
    const column = board.current?.querySelector<HTMLElement>(`[data-status="${d.to}"]`);
    // A folded column renders no cards: focus its strip instead of waiting for a card that will not come.
    if (column?.hasAttribute('data-collapsed')) { dropped.current = null; column.querySelector<HTMLElement>('button')?.focus(); stripped.current = { nth: d.nth, moved: pressedSince() }; return; }
    const moved = column?.querySelector<HTMLElement>(`article[data-job-id="${d.id}"]`);
    if (moved) { dropped.current = null; moved.focus(); }
  });

  // The other cards of the held card's column, the next first: where focus goes if the card goes while it is in the air.
  const beside = useRef<number[]>([]);
  const onDragStart = ({ active }: DragStartEvent) => {
    const j = jobs.find((x) => x.id === active.id) ?? null;
    const ids = j && isBoardStage(j.status) ? lists[j.status].map((x) => x.id) : [];
    const at = ids.indexOf(Number(active.id));
    beside.current = [...ids.slice(at + 1), ...ids.slice(0, at).reverse()];
    setHeld(j);
  };
  // Moved by something else (a refetch) while in the air: the drop is not for the job as it is now.
  const movedAway = held && jobs.find((x) => x.id === held.id)?.status !== held.status;
  const restNear = () => afterGone(() => true, () => (beside.current.map((id) => cardNow.current(id)).find(Boolean) ?? board.current?.querySelector<HTMLElement>('[data-focus-home]'))?.focus({ preventScroll: true }), () => false);
  const onDragEnd = ({ active, over, activatorEvent }: DragEndEvent) => {
    setHeld(null);
    if (movedAway) return restNear();
    const to = Status.safeParse(over?.id);
    const j = jobs.find((x) => x.id === active.id);
    if (!to.success || !j || !canMove(j.status, to.data)) return;
    const keyboard = activatorEvent instanceof KeyboardEvent;
    if (to.data === 'done') setEnding({ job: j, keyboard });
    else if (to.data === 'snoozed') askSnooze(j, keyboard);
    // A press on a card focuses it, and the card is drawn anew in its new column: a mouse drop keeps that focus as a keyboard drop does.
    else send(j, to.data, {}, keyboard || document.activeElement === card(j.id));
  };
  const askSnooze = (j: JobSummary, keyboard: boolean, initial?: Date) => setSnoozing({ job: j, keyboard, at: board.current?.querySelector('[data-status="snoozed"]')?.getBoundingClientRect(), specify: !!initial, initial });

  // `from`: the status the user saw the card in, so the server refuses (409) a drag of a card that has moved since.
  // `choice`: the menu key a snooze came from (none from Specify), so its Try again can pick a fresh time.
  const send = (j: JobSummary, to: Status, extra: Move, keyboard: boolean, opts: { choice?: SnoozeKey; ended?: Ended; retried?: boolean } = {}) => {
    const { choice, ended } = opts;
    const until = extra.snoozeUntil ? new Date(extra.snoozeUntil) : null;
    const isSnooze = to === 'snoozed';
    // Finished and snoozed leave the Board: what is open decides what is next before the card goes.
    const leaving = to === 'done' || isSnooze;
    const after = leaving ? onDecide?.(j.id) : undefined;
    const column = leaving && isBoardStage(j.status) ? lists[j.status].map((x) => x.id) : [];
    const at = column.indexOf(j.id);
    const near = column[at + 1] ?? column[at - 1];
    // A 409 offers no Try again; a snooze's Try again reopens the time menu, or Specify filled with the time typed (the same time could be
    // past, or refused again), and a click, not a keyboard drop, brings it. With the Board gone (another page), it sends at once: a menu
    // choice from now, a typed time as typed.
    const retry = () => {
      if (!isSnooze) return send(j, to, extra, false, { ...opts, retried: true });
      if (mounted.current) return askSnooze(j, false, choice ? undefined : until!);
      send(j, to, snoozeBody(choice ? untilFor(choice, new Date()) : until), false, opts);
    };
    const undo = (eventId: number) => {
      const back = undoMove.mutateAsync({ id: j.id, eventId });
      const arrive = after?.reopen?.();
      if (arrive) void back.then(arrive, () => undefined);
      else focusAfterUndo(() => cardNow.current(j.id), back);
      void back.catch(() => undefined); // the MutationCache toasts a refusal
    };
    const run = setStatus.mutateAsync({ id: j.id, status: to, from: j.status, ...extra });
    void run.then(
      (r) => {
        after?.go();
        if (isSnooze) return snoozeToast(j, until, r.eventId, undo);
        moveToast(j, to, r.eventId, undo, ended && {
          ended,
          note: (eventId) => {
            // Sonner hands focus back as it leaves the message; let it before the box takes focus.
            const a = document.activeElement;
            if (a instanceof HTMLElement && a.closest('[data-sonner-toaster]')) a.blur();
            setNoting({ id: j.id, eventId, old: '', ended, name: jobInSentence(j) });
          },
        });
      },
      (e: Error) => moveFailedToast(j, e, retry, isSnooze ? 'snooze' : 'move'),
    );
    // Try again was pressed in a message that goes: focus to the card wherever it ends up (a folded column's strip), else beside it.
    if (opts.retried) {
      focusAfterUndo(() => cardNow.current(j.id) ?? board.current?.querySelector<HTMLElement>(`section[data-status="${to}"][data-collapsed] button`)
        ?? (near === undefined ? null : cardNow.current(near)) ?? board.current?.querySelector<HTMLElement>('[data-focus-home]') ?? null, run.then(() => undefined, () => undefined));
    }
    if (leaving) {
      // The card goes: focus left on nothing goes to the card beside it, else the heading.
      afterGone(() => !cardNow.current(j.id), () => { const beside = near === undefined ? null : cardNow.current(near); if (beside) beside.focus(); else board.current?.querySelector<HTMLElement>('[data-focus-home]')?.focus({ preventScroll: true }); }, () => false);
      if (keyboard) void run.catch(() => afterGone(() => !!cardNow.current(j.id), () => cardNow.current(j.id)?.focus(), watchMoved(), () => focusLost(null) || (near !== undefined && document.activeElement === cardNow.current(near))));
      return;
    }
    if (!keyboard) return void run.catch(() => undefined);
    const nth = ++keyDrops.current;
    const mine = { id: j.id, to, nth };
    dropped.current = mine;
    inFlight.current.add(nth);
    // A rejected move rolls back: drop its focus claim so a later move of the card there does not steal focus. Each promise settles on its
    // own, and each move leaves `inFlight` in its own handler: a rejection still sees a later one.
    run.then(() => void inFlight.current.delete(nth), () => {
      inFlight.current.delete(nth);
      if (dropped.current === mine) dropped.current = null;
      const moved = watchMoved();
      // Rescue only the card that has focus at its rejection, or focus on nothing when no later keyboard move is still in flight.
      const own = (focusLost(null) && ![...inFlight.current].some((n) => n > nth)) || document.activeElement === cardNow.current(j.id);
      // Rescue focus only once the card is back outside `to`: until then it is the shown move's card, and its focus is not lost.
      afterGone(
        () => { const c = cardNow.current(j.id); return !!c && c.closest('[data-status]')?.getAttribute('data-status') !== to; },
        () => cardNow.current(j.id)?.focus(),
        moved,
        // Lost: on nothing when this card owns it, or on the folded target's strip this drop focused, with no press by the user since.
        () => (own && focusLost(null)) || (stripped.current?.nth === nth && !stripped.current.moved() && document.activeElement === board.current?.querySelector(`[data-status="${to}"][data-collapsed] button`)),
      );
    });
  };

  const snoozeAt = (until: Date | null, choice?: SnoozeKey) => { if (snoozing) send(snoozing.job, 'snoozed', snoozeBody(until), snoozing.keyboard, { choice }); setSnoozing(null); };
  // No time chosen (Escape, a click outside, Cancel): nothing is sent and focus goes back to the card, once the menu is gone.
  const cancelSnooze = () => {
    const id = snoozing!.job.id;
    setSnoozing(null);
    setTimeout(() => cardNow.current(id)?.focus(), 0);
  };
  const finish = (ended: Ended) => { send(ending!.job, 'done', ENDING[ended], ending!.keyboard, { ended }); setEnding(null); };

  // One object for the life of the Board, so a row draws again only when its own data changes. A Board row has no Pass, tick or filtered answer.
  const latest = useRef({ onOpen, onChat });
  latest.current = { onOpen, onChat };
  const [acts] = useState<RowActs>(() => ({
    open: (id) => latest.current.onOpen(id),
    chat: (id) => latest.current.onChat(id),
    followDialog: (id, focus) => setFollow({ id, focus }),
    decide: () => undefined, pass: () => undefined, tick: () => undefined, begin: () => false, end: () => undefined, say: () => undefined,
  }));
  const followJob = follow && all.find((j) => j.id === follow.id);
  const notSaved = (id: number) => selectedId !== id && scoresNotSaved(qc, id);
  // ponytail: Finished draws every row; page it, as Filtered does, if it grows into the thousands.
  const rows = (of: Stage) => lists[of].map((j) => (
    <JobRow key={j.id} job={j} list={of === 'finished' ? 'finished' : 'stage'} acts={acts} today={today} been={been.get(j.id)} line={0} noProfile={!!noProfile} applyOn={false} selected={!compact && selectedId === j.id} notSaved={notSaved(j.id)} />
  ));
  const blank = (title: string, words: string) => (
    <div className="mx-auto max-w-md px-6 py-12 text-center">
      <h2 className="text-xl font-semibold">{title}</h2>
      <p className="mt-2 text-muted-foreground">{words}</p>
    </div>
  );

  let body: React.ReactNode;
  if (compact) {
    body = (
      <div className="min-h-full bg-card">
        {/* The title bar says the page; this is where the list's own heading is. */}
        <h2 className="sr-only">Applications</h2>
        <div role="group" aria-label="Stage" className="sticky top-0 z-10 grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-0.5 border-b bg-card p-2">
          {[...BOARD_STAGES, 'finished' as const].map((s) => (
            <Button key={s} variant="ghost" aria-pressed={s === stage} data-focus-home={s === stage || undefined} onClick={() => onStage(s)}
              className="h-auto min-h-11 flex-wrap content-center gap-x-1 px-1 py-1 whitespace-normal text-muted-foreground aria-pressed:bg-accent aria-pressed:font-semibold aria-pressed:text-foreground">
              <span>{stageName(s)}</span> <span className="tabular-nums">{lists[s].length}</span>
            </Button>
          ))}
        </div>
        {lists[stage].length ? <div data-focus-group>{rows(stage)}</div>
          : blank(`Nothing in ${stageName(stage)}`, stage === 'applied' ? 'Jobs you mark as applied appear here.' : 'Open a job and change its stage to move it here.')}
      </div>
    );
  } else if (stage === 'finished') {
    body = (
      <div className="min-h-full bg-card">
        <div className="sticky top-0 z-10 flex min-h-13 items-center gap-2 border-b bg-card px-2">
          <Button variant="ghost" className="size-9" aria-label="Back to applications" title="Back to applications" onClick={() => onStage('applied')}><ChevronLeftIcon /></Button>
          <h1 data-focus-home tabIndex={-1} className="text-xl font-semibold outline-none">Finished <span className="font-normal text-muted-foreground tabular-nums">{lists.finished.length}</span></h1>
        </div>
        {lists.finished.length ? <div data-focus-group>{rows('finished')}</div> : blank('Nothing finished yet', 'Applications that ended are listed here, with how they ended.')}
      </div>
    );
  } else {
    const shared = { onOpen, onChat, today, noProfile };
    body = (
      <DndContext
        sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => { setHeld(null); if (movedAway) restNear(); }}
        accessibility={{
          screenReaderInstructions: { draggable: INSTRUCTIONS },
          announcements: {
            onDragStart: ({ active }) => `Picked up ${nameOf(active.id)}.`,
            onDragOver: ({ active, over }) => (over ? `${nameOf(active.id)} is over ${targetName(over.id)}.` : `${nameOf(active.id)} is over no column.`),
            onDragEnd: ({ active, over }) => (movedAway ? `${jobInSentence(held)} moved elsewhere, so it was not dropped.` : over ? `Dropped ${nameOf(active.id)} on ${targetName(over.id)}.` : `Dropped ${nameOf(active.id)}. It did not move.`),
            onDragCancel: ({ active }) => `Cancelled. ${nameOf(active.id)} did not move.`,
          },
        }}
      >
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex min-h-13 flex-wrap items-center gap-2 border-b bg-card px-4 py-2">
            <h1 data-focus-home tabIndex={-1} className="mr-auto text-xl font-semibold outline-none">Applications</h1>
            {/* There while a card is in the air; its place is kept, so nothing moves under the pointer. */}
            <Target to="snoozed" className={cn('flex min-h-9 items-center gap-2 border border-dashed px-3', !held && 'invisible')}><AlarmClockIcon aria-hidden className="size-4" />Snooze</Target>
            <Target to="done" className={cn(held && '[&>button]:border-dashed [&>button]:border-ring')}>
              <Button variant="outline" className="h-9" onClick={() => onStage('finished')}>Finished <span className="text-muted-foreground tabular-nums">{lists.finished.length}</span></Button>
            </Target>
          </div>
          <div className="flex min-h-0 flex-1 gap-2 overflow-x-auto overflow-y-hidden px-4 py-3">
            {BOARD_STAGES.map((s) => (
              <Column key={s} status={s} jobs={lists[s]} narrow={selectedId !== null} {...shared}
                card={(j) => ({ selected: selectedId === j.id, been: been.get(j.id), notSaved: notSaved(j.id) })} />
            ))}
          </div>
        </div>
        {/* In <body>, so the moving card shows above every column instead of being clipped by its own column's scroll box. */}
        {createPortal(
          <DragOverlay dropAnimation={null}>{held && <div aria-hidden className="rotate-1 shadow-lg"><JobCard job={held} onOpen={() => undefined} today={today} draggable noProfile={noProfile} /></div>}</DragOverlay>,
          document.body,
        )}
      </DndContext>
    );
  }
  function nameOf(id: unknown) {
    const j = jobs.find((x) => x.id === id);
    return j ? jobInSentence(j) : 'the card';
  }

  return (
    <div ref={board} className="h-full min-h-0">
      {body}
      {snoozing && !snoozing.specify && (
        <SnoozeMenu
          company={jobInSentence(snoozing.job)}
          defaultOpen
          onCancel={cancelSnooze}
          onPick={(key) => snoozeAt(untilFor(key, new Date()), key)}
          onSpecify={() => setSnoozing({ ...snoozing, specify: true })}
          // A fixed, zero-height span under the drop zone: the menu opens there (a phone's sheet ignores it).
          trigger={(p) => <span {...p} style={{ position: 'fixed', left: snoozing.at?.left ?? 0, top: snoozing.at?.bottom ?? 0, width: snoozing.at?.width ?? 0, height: 0 }} />}
        />
      )}
      {snoozing?.specify && <SpecifyDialog company={jobInSentence(snoozing.job)} initial={snoozing.initial} onSnooze={(until) => snoozeAt(until)} onCancel={cancelSnooze} />}
      {ending && <EndedDialog name={jobInSentence(ending.job)} onPick={finish} onCancel={() => { setEnding(null); setTimeout(() => cardNow.current(ending.job.id)?.focus(), 0); }} />}
      {followJob && <FollowDialog job={followJob} focus={follow!.focus} onClose={() => setFollow(null)} />}
      {noting && <NoteDialog request={noting} draft={note.current} onDraft={(t) => { note.current = t; }} onClose={() => setNoting(null)} />}
    </div>
  );
}

/** A card dropped on Finished: how it ended, then the move; or the card stays. */
function EndedDialog({ name, onPick, onCancel }: { name: string; onPick: (e: Ended) => void; onCancel: () => void }) {
  const keep = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open onOpenChange={(o) => !o && onCancel()}>
      {/* Opens on the way out: no press that opened it can finish the job. */}
      <DialogContent aria-describedby={undefined} onOpenAutoFocus={(e) => { e.preventDefault(); keep.current?.focus(); }} onCloseAutoFocus={(e) => e.preventDefault()}>
        <DialogHeader><DialogTitle>How did {name} end?</DialogTitle></DialogHeader>
        <div className="grid gap-2">
          {ENDS.map(([ended, label]) => <Button key={ended} variant="outline" className="h-9 max-sm:h-11" onClick={() => onPick(ended)}>{label}</Button>)}
        </div>
        <DialogFooter><Button ref={keep} variant="ghost" className="h-9 max-sm:h-11" onClick={onCancel}>Keep it where it is</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
