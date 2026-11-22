import { useState } from 'react';
import { toast } from 'sonner';
import { copy, type JobSummary, type Outcome } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { useSetStatus } from '@/api/hooks';
import { linkLabel } from '@/lib/format';
import { cn } from '@/lib/utils';
import { MetaLine } from '@/features/shared/MetaLine';
import { OutcomeDialog } from '@/features/shared/OutcomeDialog';
import { DuplicateNote } from '@/features/shared/DuplicateNote';
import { Progress } from '@/features/shared/Progress';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { inboxGroups } from './groups';
import { UpNext } from './UpNext';

export interface InboxProps { jobs: JobSummary[]; selectedId: number | null; onOpen: (id: number) => void; onAdd: () => void; onBoard: () => void; noProfile?: boolean }

export function Inbox({ jobs, selectedId, onOpen, onAdd, onBoard, noProfile }: InboxProps) {
  const setStatus = useSetStatus();
  const [passing, setPassing] = useState<JobSummary | null>(null);
  const { ready, initial, failed, working } = inboxGroups(jobs);
  const upNext = <UpNext jobs={jobs} onOpen={onOpen} />;

  if (!ready.length && !initial.length) {
    return (
      <>
        <div className="mx-auto max-w-4xl px-4 pt-4 empty:hidden">{upNext}</div>
        <div className="flex justify-center p-16">
          <div className="max-w-md rounded-xl border bg-card p-6 text-center shadow-sm">
            <h2 className="mb-2 text-lg font-semibold">Inbox clear</h2>
            <p className="mb-4 text-sm text-muted-foreground">Every researched job has a decision. New links you add show up here, best fit first.</p>
            <div className="flex justify-center gap-2"><Button onClick={onAdd}>Add jobs</Button><Button variant="outline" onClick={onBoard}>Go to Board</Button></div>
          </div>
        </div>
      </>
    );
  }

  // No confirmation: a misclick is undone from the toast (the server accepts only this one move back to the Inbox).
  // mutateAsync, not mutate's callbacks: a second click before the first settles would drop the first toast. Errors toast from the MutationCache.
  const applied = (j: JobSummary) =>
    setStatus.mutateAsync({ id: j.id, status: 'applied' }).then(
      () => toast(`Moved ${j.company ?? linkLabel(j.url)} to Applied.`, { duration: 6000, action: { label: 'Undo', onClick: () => setStatus.mutate({ id: j.id, status: 'ingested' }) } }),
      () => undefined,
    );

  // On phones every row action (I applied, Pass, Retry, Give PDF or text, Open the other, Not a duplicate) is a 40 px touch target.
  const row = (j: JobSummary) => (
    <article
      key={j.id}
      tabIndex={0}
      onClick={() => onOpen(j.id)}
      onKeyDown={(e) => e.target === e.currentTarget && e.key === 'Enter' && onOpen(j.id)}
      className={cn('mb-2 grid cursor-pointer grid-cols-[60px_minmax(0,1fr)_auto] overflow-hidden rounded-lg border bg-card hover:border-primary/45 max-[700px]:grid-cols-[52px_minmax(0,1fr)] max-sm:[&_button]:min-h-10', selectedId === j.id && 'border-primary ring-1 ring-primary')}
    >
      <ScoreTile score={j.score} stale={j.stale} noProfile={!!noProfile && j.score == null} ingest={!!j.progress && !j.error && j.status === 'initialized'} error={!!j.error && j.status === 'initialized'} className="text-[21px]" />
      <div className="min-w-0 px-3.5 py-2.5">
        <div className="truncate font-semibold">{j.company ?? linkLabel(j.url)}</div>
        <div className="text-[13px]">{j.title}</div>
        {j.status === 'initialized' ? <Progress job={j} onFix={onOpen} /> : (
          <>
            <MetaLine job={j} />
            <div className="mt-1 truncate text-[12.5px] text-muted-foreground">{j.score != null ? j.why : j.unscored ? copy.notScored : noProfile ? 'No score yet: set up your profile.' : null}</div>
            {(j.progress || j.error) && <Progress job={j} onFix={onOpen} />}
          </>
        )}
        <DuplicateNote job={j} onOpen={onOpen} />
        {j.researchSkipped && <div className="mt-1 text-[12.5px] text-muted-foreground">{copy.researchSkipped(j.researchSkipped.reason)}</div>}
      </div>
      {j.status === 'ingested' && (
        <div className="flex items-center gap-1.5 px-3.5 py-2.5 max-[700px]:col-span-full max-[700px]:border-t" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" onClick={() => applied(j)}>I applied</Button>
          <Button size="sm" variant="outline" onClick={() => setPassing(j)}>Pass</Button>
        </div>
      )}
    </article>
  );

  return (
    <div className="mx-auto max-w-4xl p-4">
      {upNext}
      {failed.length > 0 && <div className="mb-2 text-sm font-semibold text-muted-foreground">Needs your attention ({failed.length})</div>}
      {failed.map(row)}
      <div className={cn('mb-3 flex items-baseline gap-3', failed.length > 0 && 'mt-5')}><h2 className="text-lg font-semibold">To decide</h2><span className="text-sm text-muted-foreground">{ready.length} researched, best fit first</span></div>
      {ready.length ? ready.map(row) : <p className="text-sm text-muted-foreground">Nothing researched yet.</p>}
      {working.length > 0 && <div className="mt-5 mb-2 text-sm font-semibold text-muted-foreground">Being read and researched ({working.length})</div>}
      {working.map(row)}
      {passing && (
        <OutcomeDialog
          job={passing}
          preset="Abandoned"
          onCancel={() => setPassing(null)}
          onConfirm={(outcome: Outcome, note) => { setStatus.mutate({ id: passing.id, status: 'done', outcome, ...(note && { note }) }); setPassing(null); }}
        />
      )}
    </div>
  );
}
