import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Building, ChevronDown, ChevronLeft, ChevronRight, LoaderCircle } from 'lucide-react';
import type { JobSummary } from '@jh/shared';
import { useCompany } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { pay, place } from '@/features/inbox/JobRow';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { standing, type CompanyJobs } from '@/lib/company-page';
import { linkLabel, plural, shortDate } from '@/lib/format';
import type { PlaceContext } from '@/lib/lists';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';

const ROW = 'flex w-full items-start gap-3 border-b px-4 py-3 text-left text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset aria-[current=true]:bg-accent';

function Row({ j, ctx, open, onOpen }: { j: JobSummary; ctx: PlaceContext; open: boolean; onOpen: (id: number) => void }) {
  const at = standing(j, ctx);
  const stands = `${at.due ? 'Follow-up due' : ''}${at.text}`;
  const title = j.title ?? linkLabel(j.url);
  const [paid, where] = [pay(j), place(j)];
  return (
    <li>
      {/* The press is heard here: the shortcuts click the article, and the button's own press comes up to it. */}
      <article data-job-id={j.id} tabIndex={-1} onClick={() => onOpen(j.id)} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onOpen(j.id); }} className="outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset">
        <button type="button" aria-current={open || undefined} className={ROW}>
          <ScoreTile score={j.score} error={j.error?.run === 'read'} ingest={j.matching || (!!j.progress && j.status === 'initialized')} className="h-6 w-10 flex-none rounded text-sm" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold" title={title}>{title}</span>
            <span className="block truncate" title={stands}>{at.due && <span className="text-mid">Follow-up due</span>}{at.text}</span>
            <span className="flex gap-2.5 text-muted-foreground"><span className="min-w-0 truncate" title={paid}>{paid}</span><span className="max-w-[45%] flex-none truncate" title={where}>{where}</span></span>
          </span>
        </button>
      </article>
    </li>
  );
}

export interface CompanyListProps {
  /** The company's key in the address. */
  company: string;
  /** Null: no job is left. */
  page: CompanyJobs | null;
  ctx: PlaceContext;
  /** The job open beside it, and whether its research is. */
  openId: number | null; aboutOpen: boolean;
  /** The words of the way out. */
  back: string;
  onBack: () => void; onOpen: (id: number) => void; onAbout: () => void; onInbox: () => void;
}

/** A company's page: its jobs in the list's place, the way out above them and its research first. */
export function CompanyList({ company, page, ctx, openId, aboutOpen, back, onBack, onOpen, onAbout, onInbox }: CompanyListProps) {
  const compact = useCompact();
  const { data: info, error } = useCompany(company);
  // An open job holds its own copy of the research and follows only its own run: the end of one asked for on another job is seen here.
  const researched = info && (info.research?.researchedAt ?? null); // undefined: no answer yet
  const seen = useRef(researched);
  const qc = useQueryClient();
  useEffect(() => {
    if (seen.current !== undefined && seen.current !== researched) void qc.invalidateQueries({ queryKey: ['job'] });
    seen.current = researched;
  }, [researched, qc]);
  const here = !!page?.filtered.some((j) => j.id === openId);
  const [fold, setFold] = useState(here);
  // Opened by a step onto one of its jobs it stays open: Back from that job needs its row. Set while drawing, not in an effect: the row
  // is there when the app brings the open one into sight.
  const [was, setWas] = useState(here);
  if (here !== was) { setWas(here); if (here) setFold(true); }
  if (!page) return (
    <div data-company-list className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 bg-card p-8 text-center">
      <h2 data-focus-home tabIndex={-1} className="text-xl font-semibold outline-none">No jobs at this company</h2>
      <p className="text-sm text-muted-foreground">Its jobs were archived, or now name another company.</p>
      <Button variant="outline" className={cn('mt-2', compact ? 'h-11' : 'h-9')} onClick={onInbox}>Go to Inbox</Button>
    </div>
  );
  const rows = (jobs: JobSummary[]) => <ul>{jobs.map((j) => <Row key={j.id} j={j} ctx={ctx} open={j.id === openId} onOpen={onOpen} />)}</ul>;
  const heading = 'border-b px-4 pt-3 pb-1 text-sm font-semibold';
  const n = (v: number) => <span className="font-normal text-muted-foreground tabular-nums">{v}</span>;
  const r = info?.research;
  const running = info?.refreshing;
  const about = running ? (page.waiting ?? 'Researching') : r ? `${info.researchError ? 'Last refresh failed. ' : ''}Researched ${shortDate(r.researchedAt)}` : info ? (info.researchError ? 'Research failed' : 'Not researched yet') : error ? "Couldn't load the research" : 'Loading';
  const Chevron = fold ? ChevronDown : ChevronRight;
  return (
    <section data-company-list aria-label={`Jobs at ${page.name}`} className="flex min-h-0 flex-1 flex-col bg-card">
      <div className="flex min-h-[53px] flex-none items-center gap-2 border-b pr-4 pl-2">
        <Button variant="ghost" className={compact ? 'h-11' : 'h-9'} title={back === 'Back' ? undefined : `Back to ${back}`} onClick={onBack}><ChevronLeft />{back}</Button>
        <h2 data-focus-home tabIndex={-1} title={page.name} className="min-w-0 truncate text-base font-semibold outline-none">{page.name}</h2>
        <span className="flex-none whitespace-nowrap text-sm text-muted-foreground tabular-nums">{plural(page.ids.length, 'job')}</span>
      </div>
      <div data-company-scroll className="min-h-0 flex-1 overflow-y-auto">
        <button type="button" data-about aria-current={aboutOpen || undefined} onClick={onAbout} className={ROW}>
          <span aria-hidden className="grid h-10 w-10 flex-none place-items-center text-muted-foreground">{running ? <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" /> : <Building className="size-4" />}</span>
          <span className="min-w-0 flex-1"><span className="block truncate font-semibold" title={`About ${page.name}`}>About {page.name}</span><span className="block truncate text-muted-foreground" title={about}>{about}</span></span>
        </button>
        {page.open.length > 0 && <><h3 className={heading}>Open {n(page.open.length)}</h3>{rows(page.open)}</>}
        {page.finished.length + page.filtered.length > 0 && <h3 className={heading}>Finished {n(page.finished.length + page.filtered.length)}</h3>}
        {rows(page.finished)}
        {page.filtered.length > 0 && (
          <button type="button" aria-expanded={fold} onClick={() => setFold(!fold)} className="flex min-h-11 w-full items-center gap-1.5 border-b px-3.5 text-left text-sm font-semibold outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset">
            <Chevron aria-hidden className="size-4" />Filtered by the app {n(page.filtered.length)}
          </button>
        )}
        {fold && rows(page.filtered)}
      </div>
    </section>
  );
}
