import { useState } from 'react';
import { copy, endedWord, statusLabel, type HistoryItem, type JobDetail } from '@jh/shared';
import { OtherLink } from '@/features/shared/DuplicateNote';
import { companyLabel, shortDate, siteName } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

const PAGE = 5;
type Other = NonNullable<JobDetail['companyJobs']>[number];

type Done = HistoryItem & { kind: 'done' };
// How a move to Done ended. An older API sends no `ended`: its outcome still says Rejected or Accepted. None: the app put the job aside.
const howEnded = (x: Done) => x.ended ?? (x.outcome === 'Rejected' ? 'rejected' as const : x.outcome === 'Accepted' ? 'accepted' as const : undefined);

// One event of the other job's timeline, in words.
const EVENT = (x: HistoryItem): string => {
  switch (x.kind) {
    case 'applied': return `Applied ${shortDate(x.at)}`;
    case 'done': return `${x.sameCopy ? 'Same job as another' : x.byAi ? copy.copies.movedHistory : endedWord(howEnded(x as Done))} ${shortDate(x.at)}`;
    case 'archived': return `Archived ${shortDate(x.at)}`;
    case 'inbox': return 'In your Inbox';
  }
};
const tone = (x: HistoryItem) => (x.kind === 'applied' ? 'text-primary' : x.kind === 'done' && howEnded(x as Done) === 'rejected' ? 'text-lo' : 'text-muted-foreground');

// The one state a job is counted under: where it is now.
const lastState = (o: Other) => {
  if (o.archived) return 'archived';
  if (o.status === 'initialized' || o.status === 'ingested') return 'in your Inbox';
  if (o.status !== 'done') return statusLabel(o.status).toLowerCase();
  const end = [...o.history].reverse().find((x): x is Done => x.kind === 'done');
  return end?.sameCopy ? 'same job' : (end && !end.byAi ? endedWord(howEnded(end)) : endedWord()).toLowerCase();
};

/** The History tab: every other job at the company, each counted once under its last state, the same role first and marked. */
export function CompanyHistory({ d, onOpen }: { d: JobDetail; onOpen: (id: number) => void }) {
  const [shown, setShown] = useState(PAGE);
  if (!d.companyJobs?.length) return null;
  const n = d.companyJobs.length;
  // Same-role cards first; the sort is stable, so the rest keep the server's newest-first order.
  const jobs = [...d.companyJobs].sort((a, b) => Number(b.same) - Number(a.same));
  const counts = new Map<string, number>();
  for (const o of jobs) counts.set(lastState(o), (counts.get(lastState(o)) ?? 0) + 1);
  const same = jobs.filter((x) => x.same).length;
  const role = same === 1 ? 'The marked one is the same role as this.' : same > 1 ? 'The marked ones are the same role as this.' : n === 1 ? 'It is a different role.' : 'All are different roles.';
  return (
    <section aria-label={`Your history at ${companyLabel(d)}`}>
      <h3 className="text-sm font-semibold wrap-anywhere">Your history at {companyLabel(d)}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{n === 1 ? '1 other job' : `${n} other jobs`}: {[...counts].map(([k, c]) => `${c} ${k}`).join(', ')}. {role}</p>
      <ul className="mt-2 divide-y rounded-lg border">
        {jobs.slice(0, shown).map((o) => (
          <li key={o.id} data-same={String(o.same)} className={cn('px-3 py-2 first:rounded-t-lg last:rounded-b-lg', o.same && 'bg-accent')}>
            <div className="text-sm wrap-anywhere [&_[role=button]]:underline"><OtherLink o={o} onOpen={onOpen} text={o.title} /></div>
            <div className="text-xs text-muted-foreground">
              <span className={cn(o.same && 'font-semibold text-primary')}>{o.same ? (d.matchedBy === 'ai' && o.id === d.duplicateOf?.id ? 'Same opening (AI)' : 'Same role') : 'Different role'}</span>, on {o.via[0] ?? siteName(o.url)}
            </div>
            <div className="flex flex-wrap gap-x-3.5 gap-y-0.5">
              {o.history.map((x, i) => <span key={i} className={cn('text-xs', tone(x))}>{EVENT(x)}</span>)}
            </div>
          </li>
        ))}
      </ul>
      {n > shown && <Button variant="outline" className="mt-2 h-9 max-sm:h-11" onClick={() => setShown(shown + PAGE)}>Show more</Button>}
    </section>
  );
}
