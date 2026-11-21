import { copy, type JobSummary } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { useRun } from '@/api/hooks';

// A failed run with its way out (Retry re-enqueues the kind that failed; a failed read also offers the PDF or text fallback), or the current step.
export function Progress({ job: j, onFix }: { job: JobSummary; onFix: (id: number) => void }) {
  const run = useRun();
  const err = j.error;
  if (err) {
    return (
      <>
        <div className="mt-1.5 text-xs text-lo">{copy.runFailed(err.run, err.message)}</div>
        <div className="mt-1.5 flex gap-1.5">
          <Button size="sm" variant="outline" disabled={run.isPending} onClick={(e) => { e.stopPropagation(); run.mutate({ id: j.id, kind: err.run }); }}>Retry</Button>
          {err.run === 'read' && j.status === 'initialized' && <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); onFix(j.id); }}>Give PDF or text</Button>}
        </div>
      </>
    );
  }
  if (!j.progress) return null;
  const { step, label, waiting } = j.progress;
  return (
    <div className="mt-1.5 text-xs text-muted-foreground">
      <div>{waiting ?? `Step ${step} of 3: ${label}`}</div>
      <div className="mt-1 h-1 overflow-hidden rounded-sm bg-muted"><i className="block h-full bg-primary" style={{ width: `${Math.round((step / 3) * 100) - 15}%` }} /></div>
    </div>
  );
}
