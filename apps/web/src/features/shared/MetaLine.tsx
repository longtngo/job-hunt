import { Clock, X } from 'lucide-react';
import { useMarkWakeSeen, useStaleOk } from '@/api/hooks';
import { copy, daysSince, isSystemStatus, localDay, statusLabel, type JobSummary } from '@jh/shared';
import { dayLabel } from '@/lib/follow-up';
import { shortDate } from '@/lib/format';
import { cn } from '@/lib/utils';

export { statusLabel };
/** The column a card says it is in: a job being read sits in the Inbox. */
export const columnLabel = (status: string) => (isSystemStatus(status) ? 'Inbox' : statusLabel(status));
// A browser clock behind the server's would give a negative count: read as Today.
const since = (days: number) => (days === 0 ? 'Today' : days === 1 ? '1 day' : `${days} days`);

export const Badge = ({ className, ...p }: React.ComponentProps<'span'>) => (
  <span className={cn('inline-block rounded-full border border-transparent bg-muted px-[7px] py-px text-[11.5px] text-muted-foreground', className)} {...p} />
);
// The badge x's are 12 px of their own; on a phone their tap area is a 40 px ::after centred on them, absolutely positioned so it
// is out of flow and cannot grow the badge. content-[''] is needed: Tailwind does not emit a content for after: utilities on its own.
const xHitArea = "relative max-sm:after:content-[''] max-sm:after:absolute max-sm:after:left-1/2 max-sm:after:top-1/2 max-sm:after:size-10 max-sm:after:-translate-x-1/2 max-sm:after:-translate-y-1/2";

/** The mark on a job the waker brought back from Snoozed (its `wokeAt` is set). */
export function WokeBadge({ id }: { id: number }) {
  const seen = useMarkWakeSeen();
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <Badge className="inline-flex flex-none items-center gap-1"><Clock className="size-3" aria-hidden />Woke
      <button type="button" aria-label={copy.wokeDismiss.aria} className={cn('-mr-1 rounded-full outline-none max-sm:min-h-0! hover:bg-foreground/10 focus-visible:ring-3 focus-visible:ring-ring/50', xHitArea)} onClick={(e) => { stop(e); seen.mutate({ ids: [id] }); }}><X className="size-3" aria-hidden /></button>
    </Badge>
  );
}
/** The mark for jobs whose detail has not been opened yet: "New" on a card. */
export const NewChip = () => <Badge className="flex-none bg-primary text-[10.5px] font-bold text-primary-foreground">New</Badge>;
/** A count in the bars: above `max` it reads "<max>+", spoken in full. */
export const Capped = ({ n, max = 999, tail = '' }: { n: number; max?: number; tail?: string }) =>
  n > max ? <><span aria-hidden>{max}+{tail}</span><span className="sr-only">{n}{tail}</span></> : <>{n}{tail}</>;
/** The Inbox's count of new jobs. `short` (the bottom bar, where a button is 64 px): the bare number, "99+" from 100, spoken in full. */
export const NewCount = ({ n, short, className }: { n: number; short?: boolean; className?: string }) => (
  <Badge className={cn('bg-new-soft text-xs font-semibold whitespace-nowrap text-new', className)}>
    {short ? <><span aria-hidden>{n > 99 ? '99+' : n}</span><span className="sr-only">{n} new</span></> : <Capped n={n} tail=" new" />}
  </Badge>
);
const nextText = (n: NonNullable<JobSummary['nextRound']>) =>
  `Next: ${n.kind}${n.scheduledAt ? `, ${shortDate(n.scheduledAt)}` : ''}`;

/** The follow-up day: amber once due today, red once overdue. */
function FollowUpBadge({ on }: { on: string }) {
  const today = localDay();
  return <Badge className={on === today ? 'bg-mid-soft text-mid' : on < today ? 'bg-lo-soft text-lo' : 'text-foreground'}>Follow up {dayLabel(on, false)}</Badge>;
}

/** The stale mark with its x. The x stops its click, so on a card it does not open the job. Pointer and keyboard presses need no stop:
 * the Board's drag sensors ignore presses landing on a button, and the card's Enter check ignores presses from its children. */
function StaleBadge({ id }: { id: number }) {
  const dismiss = useStaleOk();
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <Badge className="inline-flex items-center gap-1 bg-mid-soft text-mid" title="Scored against an older profile">score stale
      <button type="button" aria-label={copy.staleOk.aria} className={cn('-mr-1 rounded-full outline-none hover:bg-mid/20 focus-visible:ring-3 focus-visible:ring-ring/50 max-sm:min-h-0!', xHitArea)} onClick={(e) => { stop(e); dismiss.mutate({ ids: [id] }); }}><X className="size-3" aria-hidden /></button>
    </Badge>
  );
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
      {j.workMode && <Badge className={j.workMode === 'Onsite' ? 'bg-onsite-soft text-onsite' : 'bg-accent text-primary'}>{j.workMode}</Badge>}
      {!sameText(j.location, j.workMode) && <span>{missing(j.location) ? copy.locationNotListed : j.location}</span>}
      <span>{missing(j.salaryShort) ? copy.salaryNotListed : j.salaryShort}</span>
      {days == null && j.wokeAt && <span>Woke {daysSince(j.wokeAt) > 0 ? shortDate(j.wokeAt) : 'today'}</span>}
      {(days != null || !j.wokeAt) && <span>{days ?? (j.movedBack ? copy.rejected.movedBack(daysSince(j.statusChangedAt) > 0 ? shortDate(j.statusChangedAt) : 'today') : `${since(Math.max(0, daysSince(j.statusChangedAt)))} in ${columnLabel(j.status)}`)}</span>}
      {followUp && j.followUpOn && <FollowUpBadge on={j.followUpOn} />}
      {j.nextRound && <Badge className="text-foreground">{nextText(j.nextRound)}</Badge>}
      {outcome && j.outcome && <Badge className={j.outcome === 'Accepted' ? 'bg-hi-soft text-hi' : j.outcome === 'Rejected' ? 'bg-lo-soft text-lo' : ''}>{j.outcome}</Badge>}
      {j.stale && <StaleBadge id={j.id} />}
      {j.dealbreakerHit && <Badge className="bg-lo-soft text-lo">Dealbreaker</Badge>}
    </div>
  );
}
