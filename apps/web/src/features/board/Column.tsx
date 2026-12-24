import { useDraggable, useDroppable } from '@dnd-kit/core';
import { statusLabel, type JobSummary } from '@jh/shared';
import { useState, type ReactNode } from 'react';
import { inFollowUp } from '@/lib/lists';
import { cn } from '@/lib/utils';
import { JobCard, type JobCardProps } from './JobCard';
import { foldedColumn, saveFolded } from './layout';

export type CardProps = Omit<JobCardProps, 'job' | 'draggable' | 'describedBy'>;

function DraggableCard({ job, ...p }: CardProps & { job: JobSummary }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: job.id });
  // The article inside is the focus target and opens on Enter; the wrapper only carries the drag listeners.
  // A key or pointer press that lands on an inner button belongs to that control, not to the drag.
  const guarded = Object.fromEntries(
    Object.entries(listeners ?? {}).map(([k, h]) => [k, (e: React.SyntheticEvent) => { if (!(e.target as Element).closest('button, a, input, select, textarea')) (h as (e: React.SyntheticEvent) => void)(e); }]),
  );
  return (
    <li
      ref={setNodeRef}
      {...guarded}
      // In the air, Escape is the drag's: neither the job nor the chat closes under it.
      data-held={isDragging || undefined}
      data-own-escape={isDragging || undefined}
      // The moving copy is the Board's drag overlay (above every column); the card left behind is dimmed.
      className={cn('min-w-0 touch-manipulation pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]', isDragging && 'opacity-40')}
    >
      <JobCard job={job} draggable describedBy={attributes['aria-describedby']} {...p} />
    </li>
  );
}

export interface ColumnProps extends Omit<CardProps, 'selected' | 'been' | 'notSaved'> {
  status: (typeof import('@/lib/lists').BOARD_STAGES)[number];
  jobs: JobSummary[];
  /** The job is open beside the Board: the columns give up some width. */
  narrow: boolean;
  card: (job: JobSummary) => Pick<CardProps, 'selected' | 'been' | 'notSaved'>;
}

const EMPTY = { applied: 'Drag a card here after you apply.' } as Partial<Record<string, string>>;

/** One stage. Its name folds it to a strip with its count, which still takes dropped cards. */
export function Column({ status, jobs, narrow, card, ...shared }: ColumnProps) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  const [shut, setShut] = useState(() => !!foldedColumn(status));
  const toggle = () => { setShut(!shut); saveFolded(status, !shut); };
  const name = statusLabel(status);
  const count = jobs.length;
  const due = jobs.filter((j) => inFollowUp(j, shared.today)).length;
  const fresh = jobs.filter((j) => j.isNew).length;
  const empty = EMPTY[status] ?? 'Nothing here.';
  const label = `Open ${name}, ${count === 1 ? '1 job' : `${count} jobs`}${due ? `, ${due} to follow up` : ''}${fresh ? `, ${fresh} new` : ''}`;
  let body: ReactNode;
  if (shut) {
    body = (
      <h2 className="flex flex-1">
        <button type="button" aria-expanded={false} aria-label={label} title={label} onClick={toggle} className="flex w-full cursor-pointer flex-col items-center gap-2 rounded-lg py-3 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50">
          <span className="text-muted-foreground tabular-nums">{count}</span>
          {due > 0 && <span aria-hidden className="size-2 rounded-full bg-mid" />}
          <span className="font-semibold whitespace-nowrap [writing-mode:vertical-rl]">{name}</span>
        </button>
      </h2>
    );
  } else {
    body = (
      <>
        <h2 className="pb-1">
          <button type="button" aria-expanded title={`Fold ${name}`} onClick={toggle} className="min-h-7 w-full cursor-pointer truncate rounded p-1 text-left font-semibold outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50">
            {name} <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
          </button>
        </h2>
        {count ? (
          <ul className="grid min-h-0 flex-1 auto-rows-max grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] content-start gap-2 overflow-y-auto">
            {jobs.map((j) => <DraggableCard key={j.id} job={j} {...shared} {...card(j)} />)}
          </ul>
        ) : <p className="px-1 text-xs text-muted-foreground">{empty}</p>}
      </>
    );
  }
  return (
    <section
      ref={setNodeRef}
      aria-label={name}
      data-status={status}
      data-collapsed={shut || undefined}
      className={cn(
        'flex min-h-0 flex-col rounded-lg bg-muted',
        shut ? 'w-10 shrink-0' : count ? cn('p-2', narrow ? 'min-w-46 basis-46' : 'min-w-52 basis-52') : cn('shrink-0 py-2', 'w-31', narrow ? 'px-1' : 'px-2'),
        isOver && 'outline-2 -outline-offset-2 outline-primary outline-dashed',
      )}
      // The columns with cards share what the others leave, the fuller ones more of it.
      style={!shut && count ? { flexGrow: Math.min(count, 4) } : undefined}
    >
      {body}
    </section>
  );
}
