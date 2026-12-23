import { copy, PIPELINE_STEPS, type JobSummary } from '@jh/shared';
import { EllipsisIcon, TriangleAlertIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useRun } from '@/api/hooks';
import { useArchive } from '@/features/detail/useArchive';

const BOX_BUTTON = 'h-9 bg-background max-[839px]:h-11';
// A failed run with its way out (Retry re-enqueues the kind that failed, except on a site that blocks bots, where it would fail the same way;
// a failed read, at any status, also offers the PDF or text fallback; an Initialized job whose research failed can also be archived, since it has no menu), or the current step.
// Archive (or Restore) skips a double click's second click (detail 2), which lands on what the first click put there.
export function Progress({ job: j, onFix, onArchive, boxed }: { job: JobSummary; onFix: (id: number) => void; onArchive?: () => void; /** On the job's view: the amber box of a failure, the blue one of a run. */ boxed?: boolean }) {
  const run = useRun();
  const archive = useArchive(j, () => undefined); // a card's own: no panel to close; the detail panel passes its Archive (onArchive)
  const err = j.error;
  if (err) {
    const buttons = (
      <>
          {err.kind !== 'site_blocked' && <Button size={boxed ? 'default' : 'sm'} variant="outline" className={cn(boxed && BOX_BUTTON)} disabled={run.isPending} onClick={(e) => { e.stopPropagation(); run.mutate({ id: j.id, kind: err.run }); }}>{boxed ? 'Try again' : 'Retry'}</Button>}
          {j.status === 'initialized' && err.run !== 'read' && <Button size={boxed ? 'default' : 'sm'} variant="outline" className={cn(boxed && BOX_BUTTON)} disabled={run.isPending} onClick={(e) => { e.stopPropagation(); if (e.detail < 2) void (onArchive ?? archive)(); }}>{j.archived ? 'Restore' : 'Archive'}</Button>}
          {err.run === 'read' && <Button size={boxed ? 'default' : 'sm'} variant="outline" className={cn(boxed && BOX_BUTTON)} onClick={(e) => { e.stopPropagation(); onFix(j.id); }}>Give PDF or text</Button>}
      </>
    );
    if (boxed) {
      return (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-mid-soft px-3 py-2">
          <TriangleAlertIcon aria-hidden className="size-4 shrink-0 text-mid" />
          <p className="min-w-0 flex-1 basis-40 wrap-anywhere">{err.run !== 'read' && <b>{copy.failed[err.run]}. </b>}{err.message}</p>
          <div className="ml-auto flex flex-wrap gap-1.5">{buttons}</div>
        </div>
      );
    }
    return (
      <>
        <div className="mt-1.5 text-xs text-lo">{copy.runFailed(err.run, err.message)}</div>
        <div className="mt-1.5 flex flex-wrap gap-1.5">{buttons}</div>
      </>
    );
  }
  if (!j.progress) return null;
  const { label, waiting } = j.progress;
  const step = j.progress.at ?? j.progress.step, of = j.progress.of ?? PIPELINE_STEPS;
  const bar = <div className="h-1 overflow-hidden rounded-sm bg-muted"><i className="block h-full bg-primary" style={{ width: `${Math.round((step / of) * 100) - 15}%` }} /></div>;
  if (boxed) {
    return (
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-new-soft px-3 py-2">
        <EllipsisIcon aria-hidden className="size-5 shrink-0 text-new" />
        <p className="min-w-0 flex-1 basis-48">{waiting ?? <><b>{label}</b> <span className="text-muted-foreground">{`Step ${step} of ${of}. You can carry on with other jobs.`}</span></>}</p>
        {!waiting && <div className="w-24 max-sm:w-full">{bar}</div>}
      </div>
    );
  }
  // A waiting run (queued, or held by a pause) is not on its step yet, so it gets no moving bar.
  if (waiting) return <div className="mt-1.5 text-xs text-muted-foreground">{waiting}</div>;
  return (
    <div className="mt-1.5 text-xs text-muted-foreground">
      <div className="break-words">{`Step ${step} of ${of}: ${label}`}</div>
      <div className="mt-1">{bar}</div>
    </div>
  );
}
