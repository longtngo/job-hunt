import { useDraggable, useDroppable } from '@dnd-kit/core';
import type { JobSummary, Status } from '@jh/shared';
import { cn } from '@/lib/utils';
import { statusLabel } from '@/features/shared/MetaLine';
import { JobCard } from './JobCard';

const EMPTY: Partial<Record<Status, string>> = {
  initialized: 'Links you add appear here while they are read and researched.',
  ingested: 'Researched jobs wait in your Inbox.',
  applied: 'Drag a card here after you apply.',
};

// Only Initialized (still being read, or its read failed) is frozen: a re-run in flight must not pin an Applied card.
export const canDrag = (j: JobSummary) => j.status !== 'initialized';

function DraggableCard({ job, onOpen, selectedId, noProfile }: { job: JobSummary; onOpen: (id: number) => void; selectedId?: number | null; noProfile?: boolean }) {
  const drag = canDrag(job);
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: job.id, disabled: !drag });
  // The article inside is the focus target and opens on Enter; the wrapper only carries the drag listeners.
  // A key or pointer press that lands on an inner button/link (Retry, Give PDF or text) belongs to that control, not to the drag.
  const guarded = Object.fromEntries(
    Object.entries(listeners ?? {}).map(([k, h]) => [k, (e: React.SyntheticEvent) => { if (!(e.target as Element).closest('button, a, input, select, textarea')) (h as (e: React.SyntheticEvent) => void)(e); }]),
  );
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...guarded}
      role={undefined}
      tabIndex={undefined}
      style={transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` } : undefined}
      className={cn('touch-none', isDragging && 'relative z-10 opacity-80 shadow-lg')}
    >
      <JobCard job={job} onOpen={onOpen} draggable={drag} selected={selectedId === job.id} noProfile={noProfile} />
    </div>
  );
}

export interface ColumnProps {
  status: Status;
  jobs: JobSummary[];
  system: boolean;
  dragging: boolean;
  onOpen: (id: number) => void;
  footer?: React.ReactNode;
  noProfile?: boolean;
}

export function Column({ status, jobs, system, dragging, onOpen, footer, noProfile }: ColumnProps) {
  const { setNodeRef, isOver } = useDroppable({ id: status, disabled: system });
  return (
    <section
      ref={setNodeRef}
      aria-label={statusLabel(status)}
      className={cn('flex min-h-0 w-64 shrink-0 flex-col rounded-lg bg-muted', isOver && 'outline-2 -outline-offset-2 outline-primary outline-dashed', dragging && system && 'opacity-55')}
    >
      <div className="flex items-baseline gap-1.5 px-3 pb-1.5 pt-2.5 font-semibold">
        {statusLabel(status)} <span className="font-normal text-muted-foreground tabular-nums">{jobs.length}</span>
        {system && <span className="ml-auto text-xs font-normal text-muted-foreground">automatic</span>}
      </div>
      <div className="flex min-h-10 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2.5 pt-1">
        {jobs.length ? jobs.map((j) => <DraggableCard key={j.id} job={j} onOpen={onOpen} noProfile={noProfile} />) : <div className="px-1.5 py-2 text-[12.5px] text-muted-foreground">{EMPTY[status] ?? 'Nothing here.'}</div>}
      </div>
      {footer && <div className="px-3 pb-2.5 pt-1.5 text-[12.5px] text-muted-foreground">{footer}</div>}
    </section>
  );
}
