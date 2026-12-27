import { copy, type JobSummary } from '@jh/shared';
import { Building, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { CompanyHit } from '@/lib/company-page';
import { byScore } from '@/features/inbox/groups';
import { NewChip } from '@/features/shared/MetaLine';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { companyLabel } from '@/lib/format';
import { cn } from '@/lib/utils';
import { PLACE_NAMES, PLACES, placeOf, type PlaceContext } from '@/lib/lists';
import { useCompact } from '@/lib/use-compact';

export const matchCount = (n: number) => `${n} ${n === 1 ? 'match' : 'matches'}`;

export interface SearchResultsProps { /** The jobs that match, from every place. */ jobs: JobSummary[]; /** As typed, trimmed. */ query: string; ctx: PlaceContext; /** The companies whose name it is, all of them. */ companies?: CompanyHit[]; onCompany?: (key: string) => void; onOpen: (id: number) => void; onClear: () => void }

/** Pay and place, where the post gave them. */
const Facts = ({ job: j }: { job: JobSummary }) => {
  // A set: a location that only repeats the work mode ("Remote") is said once.
  const facts = [...new Set([j.salaryShort, j.workMode, j.location].filter((v) => v && v !== copy.notListed))].join(' · ');
  return facts ? <span className="block truncate text-xs text-muted-foreground" title={facts}>{facts}</span> : null;
};

/** What a search shows in place of the page: every match once, grouped by where the job is. */
export function SearchResults({ jobs, query, ctx, companies = [], onCompany, onOpen, onClear }: SearchResultsProps) {
  const compact = useCompact();
  if (!jobs.length) return (
    <div className="flex min-h-full flex-col items-center justify-center gap-2 p-8 text-center">
      <h2 data-focus-home tabIndex={-1} className="text-xl font-semibold outline-none [overflow-wrap:anywhere]">No jobs match "{query}"</h2>
      <p className="max-w-sm text-sm text-muted-foreground">The search looks at company, title, technology, place, pay and link, in all your jobs.</p>
      <Button variant="outline" className={cn('mt-2', compact ? 'h-11' : 'h-9')} onClick={onClear}>Clear search</Button>
    </div>
  );
  const sorted = [...jobs].sort(byScore);
  const places = new Map(sorted.map((j) => [j.id, placeOf(j, ctx)]));
  return (
    <div className="mx-auto w-full max-w-2xl">
      {/* The resting place for focus when the job acted on leaves the results. */}
      <h2 data-focus-home tabIndex={-1} className="border-b px-4 py-3 text-base font-semibold outline-none">
        {matchCount(jobs.length)} <span className="ml-1 text-sm font-normal text-muted-foreground">in all your jobs</span>
      </h2>
      {companies.length > 0 && (
        <section aria-labelledby="search-companies">
          <h3 id="search-companies" className="border-b px-4 pt-3 pb-1 text-sm font-semibold">{companies.length > 3 ? `Companies, first 3 of ${companies.length}` : <>{companies.length === 1 ? 'Company' : 'Companies'} <span className="text-muted-foreground tabular-nums">{companies.length}</span></>}</h3>
          {companies.slice(0, 3).map((c) => (
            <button key={c.key} type="button" data-company-hit={c.key} onClick={() => onCompany?.(c.key)} className="flex w-full items-center gap-3 border-b px-4 py-3 text-left text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset">
              <span aria-hidden className="grid w-10 flex-none place-items-center text-muted-foreground"><Building className="size-4" /></span>
              <span className="min-w-0 flex-1"><span className="block truncate font-semibold" title={c.name}>{c.name}</span><span className="block truncate text-muted-foreground" title={c.counts}>{c.counts}</span></span>
              <ChevronRight aria-hidden className="size-4 flex-none text-muted-foreground" />
            </button>
          ))}
        </section>
      )}
      {PLACES.map((place) => {
        const group = sorted.filter((j) => places.get(j.id) === place);
        return group.length > 0 && (
          <section key={place} aria-labelledby={`search-${place}`}>
            <h3 id={`search-${place}`} className="border-b px-4 pt-3 pb-1 text-sm font-semibold">{PLACE_NAMES[place]} <span className="text-muted-foreground tabular-nums">{group.length}</span></h3>
            <ul>
              {group.map((j) => (
                <li key={j.id} className="border-b">
                  {/* article + data-job-id: the job panel hands focus back to it (lib/return-focus). */}
                  <article data-job-id={j.id} tabIndex={-1} className="outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset">
                    <button type="button" onClick={() => onOpen(j.id)} className="flex w-full items-start gap-3 px-4 py-3 text-left text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset">
                      <ScoreTile score={j.score} error={place === 'unread'} ingest={j.matching || (!!j.progress && j.status === 'initialized')} className="h-6 w-10 flex-none rounded text-sm" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5"><span className="truncate font-semibold" title={companyLabel(j)}>{companyLabel(j)}</span>{j.isNew && <NewChip />}</span>
                        {j.title && <span className="block truncate" title={j.title}>{j.title}</span>}
                        <Facts job={j} />
                      </span>
                    </button>
                  </article>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
