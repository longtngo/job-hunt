import { useState } from 'react';
import { DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { isSystemStatus, Outcome, STATUSES, Status, type JobSummary } from '@jh/shared';
import { useSetStatus } from '@/api/hooks';
import { plural } from '@/lib/format';
import { OutcomeDialog } from '@/features/shared/OutcomeDialog';
import { Column, canDrag } from './Column';
import { doneHideDays, isOld, visibleDone } from './doneFilter';


export function Board({ jobs, onOpen, noProfile }: { jobs: JobSummary[]; onOpen: (id: number) => void; noProfile?: boolean }) {
  const setStatus = useSetStatus();
  const [showOld, setShowOld] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [pending, setPending] = useState<JobSummary | null>(null);
  // 5 px before a pointer drag starts, so a click still opens the card; only Space lifts by keyboard (Enter opens).
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space'] } }),
  );
  const move = setStatus.mutate;

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDragging(false);
    const to = Status.safeParse(over?.id);
    const j = jobs.find((x) => x.id === active.id);
    // Only a known, user-reachable column, a real move, and a draggable card go through.
    if (!to.success || !j || isSystemStatus(to.data) || to.data === j.status || !canDrag(j)) return;
    if (to.data === 'done') setPending(j);
    else move({ id: j.id, status: to.data });
  };

  const now = Date.now();
  const days = doneHideDays();
  const span = plural(days, 'day');
  return (
    <>
      <DndContext sensors={sensors} onDragStart={() => setDragging(true)} onDragEnd={onDragEnd} onDragCancel={() => setDragging(false)}>
        <div className="flex h-full min-h-0 gap-3 overflow-x-auto overflow-y-hidden px-4 py-3.5">
          {STATUSES.map((s) => {
            const all = jobs.filter((j) => j.status === s);
            const old = s === 'done' ? all.filter((j) => isOld(j, now, days)).length : 0;
            return (
              <Column
                key={s}
                status={s}
                system={isSystemStatus(s)}
                dragging={dragging}
                jobs={s === 'done' ? visibleDone(all, now, days, showOld) : all}
                onOpen={onOpen}
                noProfile={noProfile}
                footer={old > 0 && (
                  <>
                    {showOld ? `Showing ${old} finished more than ${span} ago. ` : `${old} finished more than ${span} ago hidden. `}
                    <button className="cursor-pointer text-primary underline" onClick={() => setShowOld(!showOld)}>{showOld ? 'Hide them' : 'Show'}</button>
                  </>
                )}
              />
            );
          })}
        </div>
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
