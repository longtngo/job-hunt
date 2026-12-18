import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core';
import { canMove, isSystemStatus, Outcome, STATUSES, Status, type JobSummary } from '@jh/shared';
import { useSetStatus, useUndoMove } from '@/api/hooks';
import { jobInSentence, plural } from '@/lib/format';
import { afterGone, focusLost, watchMoved } from '@/lib/return-focus';
import { useMounted } from '@/lib/use-mounted';
import { cn } from '@/lib/utils';
import { statusLabel } from '@/features/shared/MetaLine';
import { OutcomeDialog } from '@/features/shared/OutcomeDialog';
import { SnoozeMenu } from '@/features/detail/SnoozeMenu';
import { SpecifyDialog } from '@/features/detail/SpecifyDialog';
import { snoozeChoices } from '@/features/detail/snooze';
import { moveFailedToast, snoozeToast } from '@/features/detail/moveToast';
import { Column, canDrag } from './Column';
import { JobCard } from './JobCard';
import { inboxGroups } from '@/features/inbox/groups';
import { doneHideDays, isOld, visibleDone } from './doneFilter';
import { collision, phoneColumn, savePhoneColumn, usePhone } from './layout';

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

export function Board({ jobs, onOpen, onChat, noProfile }: { jobs: JobSummary[]; onOpen: (id: number) => void; onChat: (id: number) => void; noProfile?: boolean }) {
  const setStatus = useSetStatus();
  // A snooze says when it wakes (with Undo) or why it failed, as in the detail panel: silent, so the failure toasts once, here.
  const snoozer = useSetStatus({ silent: true });
  const undoMove = useUndoMove();
  const [showOld, setShowOld] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [held, setHeld] = useState<JobSummary | null>(null);
  const [pending, setPending] = useState<{ job: JobSummary; keyboard: boolean } | null>(null);
  // A card dropped on Snoozed: the time menu is open over the column (`at`, its box when dropped) and nothing is sent until a time is chosen.
  // `specify`: the Specify dialog has taken over from the menu.
  const [snoozing, setSnoozing] = useState<{ job: JobSummary; keyboard: boolean; at: DOMRect | undefined; specify: boolean; initial?: Date } | null>(null);
  const phone = usePhone();
  const [picked, setPicked] = useState(phoneColumn);
  const pick = (s: Status) => { setPicked(s); savePhoneColumn(s); };
  // The strip remounts at its start when the tab comes back: bring the picked chip into view, sideways only.
  const chipStrip = useRef<HTMLDivElement>(null);
  useEffect(() => { chipStrip.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }); }, [picked, phone]);
  // 5 px before a pointer drag starts, so a click still opens the card; only Space lifts by keyboard (Enter opens).
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space'] } }),
  );
  const board = useRef<HTMLDivElement>(null);
  const onDragStart = ({ active }: DragStartEvent) => {
    setHeld(jobs.find((x) => x.id === active.id) ?? null);
    setDragging(true);
  };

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
    // Decide only once the move shows: an empty column folds by rule and opens when the card lands.
    if (!d || jobs.find((j) => j.id === d.id)?.status !== d.to) return;
    const column = board.current?.querySelector<HTMLElement>(`[data-status="${d.to}"]`);
    // A folded column renders no cards: focus its strip instead of waiting for a card that will not come.
    if (column?.hasAttribute('data-collapsed')) { dropped.current = null; column.querySelector<HTMLElement>('button')?.focus(); stripped.current = { nth: d.nth, moved: pressedSince() }; return; }
    const card = column?.querySelector<HTMLElement>(`article[data-job-id="${d.id}"]`);
    if (card) { dropped.current = null; card.focus(); }
  });

  const onDragEnd = ({ active, over, activatorEvent }: DragEndEvent) => {
    setDragging(false);
    setHeld(null);
    const to = Status.safeParse(over?.id);
    const j = jobs.find((x) => x.id === active.id);
    // Only a known column, a move the user may make (canMove), and a draggable card go through. A copy the AI moved to Done is answered, not moved back (the server refuses it too).
    if (!to.success || !j || !canMove(j.status, to.data) || !canDrag(j) || (to.data === 'ingested' && j.moved)) return;
    const keyboard = activatorEvent instanceof KeyboardEvent;
    if (to.data === 'done') setPending({ job: j, keyboard });
    else if (to.data === 'snoozed') askSnooze(j, keyboard);
    else send(j, to.data, {}, keyboard);
  };
  const askSnooze = (j: JobSummary, keyboard: boolean, initial?: Date) => setSnoozing({ job: j, keyboard, at: board.current?.querySelector('[data-status="snoozed"]')?.getBoundingClientRect(), specify: !!initial, initial });
  // `from`: the status the user saw the card in, so the server refuses (409) a drag of a card that has moved since.
  // `choice`: the menu key a snooze came from (none from Specify), so its Try again can pick a fresh time.
  const send = (j: JobSummary, to: Status, extra: { outcome?: Outcome; note?: string; snoozeUntil?: string }, keyboard: boolean, choice?: string) => {
    const body = { id: j.id, status: to, from: j.status, ...extra };
    const until = extra.snoozeUntil ? new Date(extra.snoozeUntil) : null;
    // A snooze's toasts hang off a chain of their own, so the keyboard path below still sees the rejection. A 409 offers no Try again; Try again reopens the time menu,
    // or Specify filled with the time typed (the same time could be past, or refused again), and a click, not a keyboard drop, brings it. With the Board gone
    // (another page), it sends at once: a menu choice from now, a typed time as typed.
    const retry = () => {
      if (mounted.current) return askSnooze(j, false, choice ? undefined : until!);
      const fresh = choice ? snoozeChoices(Date.now()).find((c) => c.key === choice)?.until : until;
      if (fresh) send(j, 'snoozed', { snoozeUntil: fresh.toISOString() }, false, choice);
    };
    const told = (p: ReturnType<typeof snoozer.mutateAsync>) => void p.then(
      (r) => snoozeToast(j, until!, r.eventId, (eventId) => void undoMove.mutateAsync({ id: j.id, eventId }).catch(() => undefined)),
      (e: Error) => moveFailedToast(j, e, retry, 'snooze'),
    );
    const run = () => { if (!until) return setStatus.mutateAsync(body); const p = snoozer.mutateAsync(body); told(p); return p; };
    if (!keyboard) return void (until ? run().catch(() => undefined) : setStatus.mutate(body));
    const nth = ++keyDrops.current;
    const mine = { id: j.id, to, nth };
    dropped.current = mine;
    inFlight.current.add(nth);
    // A rejected move rolls back: drop its focus claim so a later move of the card there does not steal focus. Per-call mutate
    // callbacks run only for the latest call, so a superseded move would keep the claim; each promise settles on its own.
    // A plain move's error toasts from the MutationCache, a snooze's from `told`. Each move leaves `inFlight` in its own handler: a rejection still sees a later one.
    run().then(() => void inFlight.current.delete(nth), () => {
      inFlight.current.delete(nth);
      if (dropped.current === mine) dropped.current = null;
      const moved = watchMoved();
      const card = () => board.current?.querySelector<HTMLElement>(`article[data-job-id="${j.id}"]`);
      // Rescue only the card that has focus at its rejection, or focus on nothing when no later keyboard move is still in flight.
      const own = (focusLost(null) && ![...inFlight.current].some((n) => n > nth)) || document.activeElement === card();
      // Rescue focus only once the card is back outside `to`: until then it is the shown move's card, and its focus is not lost.
      afterGone(
        () => { const c = card(); return !!c && c.closest('[data-status]')?.getAttribute('data-status') !== to; },
        () => card()?.focus(),
        moved,
        // Lost: on nothing when this card owns it, or on the folded target's strip this drop focused, with no press by the user since.
        () => (own && focusLost(null)) || (stripped.current?.nth === nth && !stripped.current.moved() && document.activeElement === board.current?.querySelector(`[data-status="${to}"][data-collapsed] button`)),
      );
    });
  };

  const snoozeAt = (until: Date, choice?: string) => { if (snoozing) send(snoozing.job, 'snoozed', { snoozeUntil: until.toISOString() }, snoozing.keyboard, choice); setSnoozing(null); };
  // No time chosen (Escape, a click outside, Cancel): nothing is sent and focus goes back to the card, once the menu is gone.
  const cancelSnooze = () => {
    const id = snoozing?.job.id;
    setSnoozing(null);
    setTimeout(() => board.current?.querySelector<HTMLElement>(`article[data-job-id="${id}"]`)?.focus(), 0);
  };

  // As on the Inbox page: a failed job is not being read, so it waits at the top of the Inbox column.
  const { ready, failed, working } = inboxGroups(jobs);
  const now = Date.now();
  const days = doneHideDays();
  const span = plural(days, 'day');
  const columns = STATUSES.map((s) => {
    const all = s === 'ingested' ? ready : s === 'initialized' ? working : jobs.filter((j) => j.status === s);
    const old = s === 'done' ? all.filter((j) => isOld(j, now, days)).length : 0;
    const attention = s === 'ingested' ? failed : undefined;
    const shown = s === 'done' ? visibleDone(all, now, days, showOld) : all;
    return { status: s, jobs: shown, attention, count: shown.length + (attention?.length ?? 0), old };
  });
  return (
    <>
      <DndContext sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => { setDragging(false); setHeld(null); }}>
        <div className="flex h-full min-h-0 flex-col">
          {phone && (
            <div ref={chipStrip} role="group" aria-label="Column" className="flex scroll-px-4 gap-1.5 overflow-x-auto px-4 pt-3 pb-1">
              {columns.map((c) => (
                <button
                  key={c.status}
                  type="button"
                  aria-pressed={c.status === picked}
                  data-focus-home={c.status === picked || undefined}
                  onClick={() => pick(c.status)}
                  className={cn('shrink-0 cursor-pointer rounded-full border px-3 py-1 text-[13px] whitespace-nowrap', c.status === picked ? 'border-primary bg-primary text-primary-foreground' : 'bg-card')}
                >
                  {statusLabel(c.status)} <span className="tabular-nums opacity-75">{c.count}</span>
                </button>
              ))}
            </div>
          )}
          <div ref={board} className={cn('flex min-h-0 flex-1 py-3.5', phone ? 'px-4' : 'gap-2 overflow-x-auto overflow-y-hidden px-4')}>
            {columns.filter((c) => !phone || c.status === picked).map(({ status: s, jobs: shown, attention, old }) => (
              <Column
                key={s}
                status={s}
                system={isSystemStatus(s)}
                dragging={dragging}
                jobs={shown}
                attention={attention}
                onOpen={onOpen}
                onChat={onChat}
                noProfile={noProfile}
                phone={phone}
                footer={old > 0 && (
                  <>
                    {showOld ? `Showing ${old} finished more than ${span} ago. ` : `${old} finished more than ${span} ago hidden. `}
                    <button className="cursor-pointer text-primary underline" onClick={() => setShowOld(!showOld)}>{showOld ? 'Hide them' : 'Show'}</button>
                  </>
                )}
              />
            ))}
          </div>
        </div>
        {/* In <body>, so the moving card shows above every column instead of being clipped by its own column's scroll box. */}
        {createPortal(
          <DragOverlay dropAnimation={null}>{held && <div aria-hidden className="rotate-1 shadow-lg"><JobCard job={held} onOpen={() => undefined} draggable noProfile={noProfile} /></div>}</DragOverlay>,
          document.body,
        )}
      </DndContext>
      {snoozing && !snoozing.specify && (
        <SnoozeMenu
          company={jobInSentence(snoozing.job)}
          defaultOpen
          onCancel={cancelSnooze}
          onPick={(key) => snoozeAt(snoozeChoices(Date.now()).find((c) => c.key === key)!.until, key)}
          onSpecify={() => setSnoozing({ ...snoozing, specify: true })}
          // A fixed, zero-height span over the column: the menu opens at the column's top edge (a phone's sheet ignores it).
          trigger={(p) => <span {...p} style={{ position: 'fixed', left: snoozing.at?.left ?? 0, top: snoozing.at?.top ?? 0, width: snoozing.at?.width ?? 0, height: 0 }} />}
        />
      )}
      {snoozing?.specify && <SpecifyDialog company={jobInSentence(snoozing.job)} initial={snoozing.initial} onSnooze={(until) => snoozeAt(until)} onCancel={cancelSnooze} />}
      {pending && (
        <OutcomeDialog
          job={pending.job}
          preset="Rejected"
          onCancel={() => setPending(null)}
          onConfirm={(outcome: Outcome, note) => { send(pending.job, 'done', { outcome, ...(note && { note }) }, pending.keyboard); setPending(null); }}
        />
      )}
    </>
  );
}
