import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core';
import { isSystemStatus, Outcome, STATUSES, Status, type JobSummary } from '@jh/shared';
import { useSetStatus } from '@/api/hooks';
import { plural } from '@/lib/format';
import { cn } from '@/lib/utils';
import { statusLabel } from '@/features/shared/MetaLine';
import { OutcomeDialog } from '@/features/shared/OutcomeDialog';
import { Column, canDrag } from './Column';
import { JobCard } from './JobCard';
import { inboxGroups } from '@/features/inbox/groups';
import { doneHideDays, isOld, visibleDone } from './doneFilter';
import { collision, phoneColumn, savePhoneColumn, usePhone } from './layout';

export function Board({ jobs, onOpen, noProfile }: { jobs: JobSummary[]; onOpen: (id: number) => void; noProfile?: boolean }) {
  const setStatus = useSetStatus();
  const [showOld, setShowOld] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [held, setHeld] = useState<JobSummary | null>(null);
  const [pending, setPending] = useState<JobSummary | null>(null);
  const phone = usePhone();
  const [picked, setPicked] = useState(phoneColumn);
  const pick = (s: Status) => { setPicked(s); savePhoneColumn(s); };
  // 5 px before a pointer drag starts, so a click still opens the card; only Space lifts by keyboard (Enter opens).
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space'] } }),
  );
  const move = setStatus.mutate;
  // The strips open as a drag starts; any left of the card's column would push it, and the card, out from under the pointer. Its
  // column's left edge is noted before they open and the board scrolls by however far it moved.
  const board = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ el: Element; left: number } | null>(null);
  const onDragStart = ({ active }: DragStartEvent) => {
    const status = jobs.find((x) => x.id === active.id)?.status;
    const el = status && board.current?.querySelector(`[data-status="${status}"]`);
    anchor.current = el ? { el, left: el.getBoundingClientRect().left } : null;
    setHeld(jobs.find((x) => x.id === active.id) ?? null);
    setDragging(true);
  };
  useLayoutEffect(() => {
    const a = anchor.current;
    if (dragging && a && board.current) board.current.scrollLeft += a.el.getBoundingClientRect().left - a.left;
  }, [dragging]);

  // A keyboard drop keeps focus on the card, re-rendered in its new column once the move shows.
  const dropped = useRef<{ id: number; to: Status } | null>(null);
  useEffect(() => {
    const d = dropped.current;
    const card = d && board.current?.querySelector<HTMLElement>(`[data-status="${d.to}"] article[data-job-id="${d.id}"]`);
    if (card) { dropped.current = null; card.focus(); }
  });

  const onDragEnd = ({ active, over, activatorEvent }: DragEndEvent) => {
    setDragging(false);
    setHeld(null);
    const to = Status.safeParse(over?.id);
    const j = jobs.find((x) => x.id === active.id);
    // Only a known, user-reachable column, a real move, and a draggable card go through.
    if (!to.success || !j || isSystemStatus(to.data) || to.data === j.status || !canDrag(j)) return;
    if (to.data === 'done') setPending(j);
    else {
      if (activatorEvent instanceof KeyboardEvent) dropped.current = { id: j.id, to: to.data };
      move({ id: j.id, status: to.data });
    }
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
            <div role="group" aria-label="Column" className="flex gap-1.5 overflow-x-auto px-4 pt-3 pb-1">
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
      {pending && (
        <OutcomeDialog
          job={pending}
          preset="Rejected"
          onCancel={() => setPending(null)}
          onConfirm={(outcome: Outcome, note) => { move({ id: pending.id, status: 'done', outcome, ...(note && { note }) }); setPending(null); }}
        />
      )}
    </>
  );
}
