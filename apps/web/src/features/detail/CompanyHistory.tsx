import { copy, type HistoryItem, type JobDetail } from '@jh/shared';
import { eventDot, OtherLink } from '@/features/shared/DuplicateNote';
import { companyLabel, shortDate, siteName } from '@/lib/format';
import { cn } from '@/lib/utils';

// One event of the other job's timeline: its label (the dot is eventDot's, as in the card note).
const EVENT = (x: HistoryItem): string => {
  switch (x.kind) {
    case 'applied': return `Applied ${shortDate(x.at)}`;
    case 'done': return x.byAi ? `${copy.copies.movedHistory} ${shortDate(x.at)}` : x.outcome === 'Abandoned' ? `Set aside ${shortDate(x.at)}` : `${x.outcome ?? 'Done'} ${shortDate(x.at)}`;
    case 'archived': return `Archived ${shortDate(x.at)}`;
    case 'inbox': return 'In your Inbox';
  }
};

// Every other job at the company, the matched one highlighted.
export function CompanyHistory({ d, onOpen }: { d: JobDetail; onOpen: (id: number) => void }) {
  if (!d.company || !d.companyJobs) return null; // null or missing: the company is unknown, so no history
  const jobs = d.companyJobs;
  const n = jobs.length;
  const name = companyLabel(d);
  return (
    <section>
      <h3 className="mt-5 mb-2 text-[13.5px] font-semibold wrap-anywhere">Your history at {name}</h3>
      <p className="text-xs text-muted-foreground wrap-anywhere">
        {n === 0 ? `No other ${name} jobs on your board.` : `${n === 1 ? '1 other job' : `${n} other jobs`} on your board. ${jobs.some((x) => x.same) ? 'The highlighted one is the same job as this.' : 'None of them is this job.'}`}
      </p>
      {n > 0 && (
        <ul className="mt-2 grid gap-2">
          {jobs.map((o) => (
            <li key={o.id} data-same={String(o.same)} className={cn('rounded-md border px-3 py-2', o.same && 'border-primary bg-accent')}>
              <div className="text-[13px] wrap-anywhere"><OtherLink o={o} onOpen={onOpen} text={o.title} /></div>
              <div className="text-xs text-muted-foreground">{o.same ? (d.matchedBy === 'ai' && o.id === d.duplicateOf?.id ? 'Same opening (AI)' : 'Same role') : 'Different role'} · via {o.via[0] ?? siteName(o.url)} · job {o.id}</div>
              <div className="mt-1 flex flex-wrap gap-x-3.5 gap-y-0.5">
                {o.history.map((x, i) => <span key={i} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><i aria-hidden className={cn('size-1.5 shrink-0 rounded-full', eventDot(x))} />{EVENT(x)}</span>)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
