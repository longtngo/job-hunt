import { copy, isSystemStatus, type JobSummary } from '@jh/shared';
import { shortDate } from '@/lib/format';
import { cn } from '@/lib/utils';

const SYSTEM_LABEL: Record<string, string> = { initialized: 'Being read', ingested: 'Inbox' };
/** A status in the user's words, everywhere one is shown: the system statuses are "Being read" and "Inbox". */
export const statusLabel = (status: string) => SYSTEM_LABEL[status] ?? status.charAt(0).toUpperCase() + status.slice(1);
const since = (days: number) => (days === 0 ? 'Today' : days === 1 ? '1 day' : `${days} days`);

const Badge = ({ className, ...p }: React.ComponentProps<'span'>) => (
  <span className={cn('inline-block rounded-full border border-transparent bg-muted px-[7px] py-px text-[11.5px] text-muted-foreground', className)} {...p} />
);
const nextText = (n: NonNullable<JobSummary['nextRound']>) =>
  `Next: ${n.kind}${n.scheduledAt ? `, ${shortDate(n.scheduledAt)}` : ''}`;

export function MetaLine({ job: j }: { job: JobSummary }) {
  return (
    <div className="mt-1 flex flex-wrap gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
      {j.workMode && <Badge className="bg-accent text-primary">{j.workMode}</Badge>}
      <span>{j.location ?? copy.notListed}</span>
      <span>{j.salary ?? copy.notListed}</span>
      <span>{since(j.daysInStatus)} in {isSystemStatus(j.status) ? 'Inbox' : statusLabel(j.status)}</span>{/* a job being read sits in the Inbox */}
      {j.nextRound && <Badge className="text-foreground">{nextText(j.nextRound)}</Badge>}
      {j.outcome && <Badge className={j.outcome === 'Accepted' ? 'bg-hi-soft text-hi' : j.outcome === 'Rejected' ? 'bg-lo-soft text-lo' : ''}>{j.outcome}</Badge>}
      {j.stale && <Badge className="bg-mid-soft text-mid" title="Scored against an older profile">score stale</Badge>}
      {j.dealbreakerHit && <Badge className="bg-lo-soft text-lo">Dealbreaker</Badge>}
    </div>
  );
}
