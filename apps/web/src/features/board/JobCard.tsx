import { InfoIcon } from 'lucide-react';
import { BREAKDOWN_KEYS, copy, daysSince, type JobSummary } from '@jh/shared';
import { ChatButton } from '@/features/chat/ChatButton';
import { ICON, mark } from '@/features/inbox/JobRow';
import { StaleBadge } from '@/features/shared/MetaLine';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { dayLabel, dueLabel } from '@/lib/follow-up';
import { companyLabel, shortDate } from '@/lib/format';
import { cn } from '@/lib/utils';

export interface JobCardProps {
  job: JobSummary;
  onOpen: (id: number) => void;
  /** Absent on the copy that moves with a drag. */
  onChat?: (jobId: number) => void;
  /** `localDay()` of this render. */
  today: string;
  draggable?: boolean;
  /** dnd-kit's words on how to move it, for the focused card. */
  describedBy?: string;
  selected?: boolean;
  noProfile?: boolean;
  /** What the (i) says, when you did something with another job at the company. */
  been?: string;
  /** An edit of its scores was not saved. */
  notSaved?: boolean;
}

const ago = (n: number) => (n <= 0 ? 'today' : n === 1 ? '1 day ago' : `${n} days ago`);

/** The card's last line: the one thing to know about the job now, else how long it has been in its stage. */
function line(j: JobSummary, today: string, notSaved?: boolean): { text: string; tone?: string } {
  if (notSaved) return { text: 'Scores not saved', tone: 'text-mid' };
  if (j.progress) return { text: j.progress.waiting ?? `${j.progress.label}, step ${j.progress.at ?? j.progress.step} of ${j.progress.of ?? 4}` };
  if (j.error) return { text: j.error.run === 'read' ? "Couldn't read the post" : copy.failed[j.error.run], tone: 'text-mid' };
  const due = j.followUpOn && dueLabel(j.followUpOn, today);
  if (due) return { text: due, tone: 'text-mid' };
  if (j.nextRound) return { text: j.nextRound.scheduledAt ? `Interview ${shortDate(j.nextRound.scheduledAt)}` : `Next: ${j.nextRound.kind}`, tone: 'font-semibold text-primary' };
  return { text: j.followUpOn ? `Follow up ${dayLabel(j.followUpOn, false)}` : ago(daysSince(j.statusChangedAt)) };
}

/** One application on the Board: company and score, title, pay and place, and one line. */
export function JobCard({ job: j, onOpen, onChat, today, draggable, describedBy, selected, noProfile, been, notSaved }: JobCardProps) {
  const name = companyLabel(j);
  const pay = j.salaryShort && j.salaryShort !== copy.notListed ? j.salaryShort : 'Pay not listed';
  const place = [...new Set([j.workMode, j.location === copy.notListed ? null : j.location].filter(Boolean))].join(', ') || copy.locationNotListed;
  const last = line(j, today, notSaved);
  return (
    <article
      data-job-id={j.id}
      tabIndex={0}
      aria-current={selected || undefined}
      aria-describedby={describedBy}
      onClick={() => onOpen(j.id)}
      // preventDefault: the job opens and takes focus inside this keydown, and the Enter's keypress would click what it lands on.
      onKeyDown={(e) => { if (e.target === e.currentTarget && e.key === 'Enter') { e.preventDefault(); onOpen(j.id); } }}
      className={cn('relative flex h-full min-w-0 flex-col gap-1 rounded-md border bg-card p-3 outline-none hover:border-primary/45 focus-visible:ring-3 focus-visible:ring-ring/50',
        draggable ? 'cursor-grab' : 'cursor-pointer', selected && 'border-primary bg-accent')}
    >
      <div className="flex items-center gap-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <span className="truncate font-semibold" title={name}>{name}</span>
          {been && <span className="shrink-0 text-new" title={been}><InfoIcon aria-hidden className="size-3.5" /><span className="sr-only">{been}</span></span>}
        </div>
        {mark({ job: { ...j, stale: false }, list: 'stage' })}
        {j.stale && <span className="shrink-0"><StaleBadge id={j.id} /></span>}
        <ScoreTile className="h-6 w-10 flex-none rounded text-sm" score={j.score} ingest={j.matching} yours={j.ratedByYou === BREAKDOWN_KEYS.length} stale={j.stale} noProfile={!!noProfile && j.score == null} />
      </div>
      {j.title && <div className="line-clamp-2 break-words" title={j.title}>{j.title}</div>}
      {/* A short pay is never split over lines; a long one, like the place, ends in an ellipsis with all of it in the tooltip. */}
      <div className="flex min-w-0 flex-wrap gap-x-3 text-muted-foreground">
        <span className="max-w-full truncate" title={pay}>{pay}</span>
        <span className="max-w-full truncate" title={place}>{place}</span>
      </div>
      {/* Room at the end for the chat icon, which shows with a chat, under the pointer and with focus in the card. A narrow card takes
          a second line for it rather than cut a date. */}
      <div className="mt-auto flex min-h-6 min-w-0 items-end pr-9">
        <span className={cn('line-clamp-2 min-w-0 break-words', last.tone ?? 'text-muted-foreground')} title={j.error && !j.progress ? `${last.text}. ${j.error.message}` : last.text}>{last.text}</span>
      </div>
      {onChat && (
        <span className={cn('absolute right-1 bottom-1', !j.hasChat && '[@media(hover:hover)]:[article:not(:hover):not(:focus-within)_&:not(:has([data-chat-mark]))]:opacity-0')}>
          <ChatButton className={cn(ICON, 'text-muted-foreground')} jobId={j.id} company={name} hasChat={j.hasChat} onChat={onChat} />
        </span>
      )}
    </article>
  );
}
