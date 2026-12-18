import { useDraggable, useDroppable } from '@dnd-kit/core';
import type { JobSummary, Status } from '@jh/shared';
import { useState } from 'react';
import { cn } from '@/lib/utils';
import { statusLabel } from '@/features/shared/MetaLine';
import { JobCard } from './JobCard';
import { collapses, foldedColumn, saveFolded } from './layout';

const EMPTY: Partial<Record<Status, string>> = {
  initialized: 'Links you add appear here while they are read and researched.',
  ingested: 'Researched jobs wait in your Inbox.',
  applied: 'Drag a card here after you apply.',
  snoozed: 'Nothing snoozed.',
};

// Only Initialized (still being read, or its read failed) is frozen: a re-run in flight must not pin an Applied card.
export const canDrag = (j: JobSummary) => j.status !== 'initialized';

// A phone moves cards through the detail status menu instead, so its cards leave touch scrolling to the browser.
function DraggableCard({ job, onOpen, onChat, selectedId, noProfile, phone }: { job: JobSummary; onOpen: (id: number) => void; onChat: (id: number) => void; selectedId?: number | null; noProfile?: boolean; phone: boolean }) {
  const drag = canDrag(job) && !phone;
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: job.id, disabled: !drag });
  // The article inside is the focus target and opens on Enter; the wrapper only carries the drag listeners.
  // A frozen card gets no drag attributes: their aria-disabled would announce its Retry and Give PDF or text buttons as disabled.
  // A key or pointer press that lands on an inner button/link (Retry, Give PDF or text) belongs to that control, not to the drag.
  const guarded = Object.fromEntries(
    Object.entries(listeners ?? {}).map(([k, h]) => [k, (e: React.SyntheticEvent) => { if (!(e.target as Element).closest('button, a, input, select, textarea')) (h as (e: React.SyntheticEvent) => void)(e); }]),
  );
  return (
    <div
      ref={setNodeRef}
      {...(drag && attributes)}
      {...guarded}
      role={undefined}
      tabIndex={undefined}
      // The moving copy is the Board's drag overlay (above every column); the card left behind is dimmed.
      className={cn(drag && 'touch-none', isDragging && 'opacity-40')}
    >
      <JobCard job={job} onOpen={onOpen} onChat={onChat} draggable={drag} selected={selectedId === job.id} noProfile={noProfile} />
    </div>
  );
}

export interface ColumnProps {
  status: Status;
  jobs: JobSummary[];
  system: boolean;
  dragging: boolean;
  onOpen: (id: number) => void;
  onChat: (id: number) => void;
  footer?: React.ReactNode;
  noProfile?: boolean;
  /** Failed jobs listed at the top under "Needs your attention" (the Inbox column). */
  attention?: JobSummary[];
  /** One full-width column with no dragging (below 640 px). */
  phone?: boolean;
}

const Heading = ({ children }: { children: React.ReactNode }) => <div className="px-1 pt-0.5 text-xs font-semibold text-muted-foreground">{children}</div>;

export function Column({ status, jobs, system, dragging, onOpen, onChat, footer, noProfile, attention = [], phone = false }: ColumnProps) {
  const { setNodeRef, isOver } = useDroppable({ id: status, disabled: system });
  const count = attention.length + jobs.length;
  const newCount = [...attention, ...jobs].filter((j) => j.isNew).length;
  const empty = phone && status === 'applied' ? 'Jobs you mark as applied appear here.' : (EMPTY[status] ?? 'Nothing here.');
  // The user's own fold (kept on this device) beats the count, and Snoozed starts folded (parked jobs are out of the way); a phone shows one full column and never folds.
  const [mine, setMine] = useState(() => foldedColumn(status));
  const shut = !phone && (mine ?? (status === 'snoozed' || collapses({ count, footer: !!footer })));
  const toggle = () => { setMine(!shut); saveFolded(status, !shut); };
  const label = `Open ${statusLabel(status)}${newCount ? `, ${newCount} new` : ''}${attention.length ? `, ${attention.length} need attention` : ''}${count === 0 && !footer ? `. ${empty}` : ''}`;
  const head = 'flex items-baseline gap-1.5 px-3 pb-1.5 pt-2.5 font-semibold';
  // Wide: the title row folds the column. Phone: a plain row, the chips pick the column.
  const header = (c: React.ReactNode) => phone
    ? <div className={head}>{c}</div>
    : <button type="button" aria-expanded title={`Fold ${statusLabel(status)}`} onClick={toggle} className={cn(head, 'w-full cursor-pointer text-left')}>{c}</button>;
  const card = (j: JobSummary) => <DraggableCard key={j.id} job={j} onOpen={onOpen} onChat={onChat} noProfile={noProfile} phone={phone} />;
  return (
    <section
      ref={setNodeRef}
      aria-label={statusLabel(status)}
      data-status={status}
      data-collapsed={shut || undefined}
      className={cn(
        'flex min-h-0 flex-col rounded-lg bg-muted',
        // An open column gives up to 56 px before the board scrolls sideways.
        shut ? 'w-10 shrink-0 items-center gap-2 py-2.5' : phone ? 'w-full shrink-0' : 'w-64 shrink min-w-46',
        isOver && 'outline-2 -outline-offset-2 outline-primary outline-dashed',
        dragging && system && 'opacity-55',
      )}
    >
      {shut ? (
        <button type="button" aria-expanded={false} aria-label={label} title={label} onClick={toggle} className="flex w-full flex-1 cursor-pointer flex-col items-center gap-2">
          <span className="text-muted-foreground tabular-nums">{count}</span>
          <span className="font-semibold whitespace-nowrap [writing-mode:vertical-rl]">{statusLabel(status)}</span>
        </button>
      ) : (
        <>
        {header(
          <>
            {statusLabel(status)} <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
            {system && <span className="ml-auto text-xs font-normal text-muted-foreground">{newCount ? `${newCount} new` : 'automatic'}</span>}
          </>,
        )}
        <div className="flex min-h-10 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2.5 pt-1">
          {attention.length > 0 && (
            <>
              <Heading>Needs your attention ({attention.length})</Heading>
              {attention.map(card)}
              {jobs.length > 0 && <Heading>To decide ({jobs.length})</Heading>}
            </>
          )}
          {jobs.length ? jobs.map(card) : !attention.length && <div className="px-1.5 py-2 text-[12.5px] text-muted-foreground">{empty}</div>}
        </div>
        {footer && <div className="px-3 pb-2.5 pt-1.5 text-[12.5px] text-muted-foreground">{footer}</div>}
        </>
      )}
    </section>
  );
}
