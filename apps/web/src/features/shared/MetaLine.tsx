import { copy, daysSince, isSystemStatus, localDay, type JobSummary } from '@jh/shared';
import { dayLabel } from '@/lib/follow-up';
import { shortDate } from '@/lib/format';
import { cn } from '@/lib/utils';

const SYSTEM_LABEL: Record<string, string> = { initialized: 'Being read', ingested: 'Inbox' };
/** A status in the user's words, everywhere one is shown: the system statuses are "Being read" and "Inbox". */
export const statusLabel = (status: string) => SYSTEM_LABEL[status] ?? status.charAt(0).toUpperCase() + status.slice(1);
/** The column a card says it is in: a job being read sits in the Inbox. */
export const columnLabel = (status: string) => (isSystemStatus(status) ? 'Inbox' : statusLabel(status));
// A browser clock behind the server's would give a negative count: read as Today.
const since = (days: number) => (days === 0 ? 'Today' : days === 1 ? '1 day' : `${days} days`);

export const Badge = ({ className, ...p }: React.ComponentProps<'span'>) => (
  <span className={cn('inline-block rounded-full border border-transparent bg-muted px-[7px] py-px text-[11.5px] text-muted-foreground', className)} {...p} />
);
/** The mark for jobs whose detail has not been opened yet: "New" on a card, "<k> new" on the Inbox tab. */
export const NewChip = ({ className, children = 'New' }: { className?: string; children?: React.ReactNode }) => (
  <Badge className={cn('flex-none bg-primary text-[10.5px] font-bold text-primary-foreground', className)}>{children}</Badge>
);
const nextText = (n: NonNullable<JobSummary['nextRound']>) =>
  `Next: ${n.kind}${n.scheduledAt ? `, ${shortDate(n.scheduledAt)}` : ''}`;

/** The follow-up day: amber once due today, red once overdue. */
function FollowUpBadge({ on }: { on: string }) {
  const today = localDay();
  return <Badge className={on === today ? 'bg-mid-soft text-mid' : on < today ? 'bg-lo-soft text-lo' : 'text-foreground'}>Follow up {dayLabel(on, false)}</Badge>;
}

// The API sends copy.notListed for a read post that gives none; an unread job has null.
const missing = (v: string | null) => v == null || v === copy.notListed;

// A location that only repeats the work mode ("Remote" twice) shows once, as the badge.
const sameText = (a: string | null, b: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** `followUp: false` where the follow-up has its own row (the detail panel). `days` replaces "<n> days in <column>" (a rejected card's
 * "Moved to Done <date>"), as a job moved back out of Rejected does by itself; `outcome: false` drops the outcome badge. */
export function MetaLine({ job: j, followUp = true, days, outcome = true }: { job: JobSummary; followUp?: boolean; days?: string; outcome?: boolean }) {
  return (
    <div className="mt-1 flex flex-wrap gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
      {j.workMode && <Badge className="bg-accent text-primary">{j.workMode}</Badge>}
      {!sameText(j.location, j.workMode) && <span>{missing(j.location) ? copy.locationNotListed : j.location}</span>}
      <span>{missing(j.salaryShort) ? copy.salaryNotListed : j.salaryShort}</span>
      <span>{days ?? (j.movedBack ? copy.rejected.movedBack(daysSince(j.statusChangedAt) > 0 ? shortDate(j.statusChangedAt) : 'today') : `${since(Math.max(0, daysSince(j.statusChangedAt)))} in ${columnLabel(j.status)}`)}</span>
      {followUp && j.followUpOn && <FollowUpBadge on={j.followUpOn} />}
      {j.nextRound && <Badge className="text-foreground">{nextText(j.nextRound)}</Badge>}
      {outcome && j.outcome && <Badge className={j.outcome === 'Accepted' ? 'bg-hi-soft text-hi' : j.outcome === 'Rejected' ? 'bg-lo-soft text-lo' : ''}>{j.outcome}</Badge>}
      {j.stale && <Badge className="bg-mid-soft text-mid" title="Scored against an older profile">score stale</Badge>}
      {j.dealbreakerHit && <Badge className="bg-lo-soft text-lo">Dealbreaker</Badge>}
    </div>
  );
}
