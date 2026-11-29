import { copy, type JobSummary } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { useRun } from '@/api/hooks';
import { Badge } from './MetaLine';

/** A job typed by hand that has no score, is not being worked on and did not fail: it says so and offers Score it. */
export const handLineShown = (j: JobSummary) => j.byHand && j.score == null && !j.progress && !j.error;

export function HandLine({ job, noProfile }: { job: JobSummary; noProfile?: boolean }) {
  const run = useRun();
  if (!handLineShown(job)) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted-foreground">
      <Badge className="border-border bg-card text-foreground">{copy.addedByHand}</Badge>
      {noProfile ? 'No score yet: set up your profile.' : (
        <span>No score yet. <Button variant="link" size="sm" className="h-auto p-0 text-[12.5px] underline" disabled={run.isPending} onClick={(e) => { e.stopPropagation(); run.mutate({ id: job.id, kind: 'score' }); }}>Score it</Button></span>
      )}
    </div>
  );
}
