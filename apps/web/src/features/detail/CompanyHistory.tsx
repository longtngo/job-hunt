import { useState } from 'react';
import { copy, type HistoryItem, type JobDetail } from '@jh/shared';
import { eventDot, OtherLink } from '@/features/shared/DuplicateNote';
import { companyLabel, shortDate, siteName } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Section } from './Sections';

const PAGE = 5;

// One event of the other job's timeline: its label (the dot is eventDot's, as in the card note).
const EVENT = (x: HistoryItem): string => {
  switch (x.kind) {
    case 'applied': return `Applied ${shortDate(x.at)}`;
    case 'done': return x.byAi ? `${copy.copies.movedHistory} ${shortDate(x.at)}` : x.outcome === 'Abandoned' ? `Set aside ${shortDate(x.at)}` : `${x.outcome ?? 'Done'} ${shortDate(x.at)}`;
    case 'archived': return `Archived ${shortDate(x.at)}`;
    case 'inbox': return 'In your Inbox';
  }
};

// Every other job at the company, the matched one highlighted: a folded section whose summary counts them, five cards at a time.
export function CompanyHistory({ d, onOpen, closed, onToggle }: { d: JobDetail; onOpen: (id: number) => void; closed: boolean; onToggle: () => void }) {
  const [shown, setShown] = useState(PAGE);
  if (!d.company || !d.companyJobs) return null; // null or missing: the company is unknown, so no history
  const n = d.companyJobs.length;
  // Same-job cards first; the sort is stable, so the rest keep the server's newest-first order.
  const jobs = [...d.companyJobs].sort((a, b) => Number(b.same) - Number(a.same));
  const name = companyLabel(d);
  const count = (f: (x: HistoryItem) => boolean) => d.companyJobs!.filter((o) => o.history.some(f)).length;
  const applied = count((x) => x.kind === 'applied');
  const rejected = count((x) => x.kind === 'done' && x.outcome === 'Rejected');
  const setAside = count((x) => x.kind === 'done' && x.outcome === 'Abandoned' && !x.byAi);
  const summary = [n === 0 ? 'no other jobs' : n === 1 ? '1 other job' : `${n} other jobs`, applied && `applied ${applied}`, rejected && `rejected ${rejected}`, setAside && `set aside ${setAside}`, jobs.some((x) => x.same) && 'same job'].filter(Boolean).join(' · ');
  return (
    <Section title={`Your history at ${name}`} summary={summary} closed={closed} onToggle={onToggle}>
      <p className="text-xs text-muted-foreground wrap-anywhere">
        {n === 0 ? `No other ${name} jobs on your board.` : `${n === 1 ? '1 other job' : `${n} other jobs`} on your board. ${jobs.some((x) => x.same) ? 'The highlighted one is the same job as this.' : 'None of them is this job.'}`}
      </p>
      {n > 0 && (
        <ul className="mt-2 grid gap-2">
          {jobs.slice(0, shown).map((o) => (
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
      {n > shown && <Button size="sm" variant="outline" className="mt-2" onClick={() => setShown(shown + PAGE)}>Load more</Button>}
    </Section>
  );
}
