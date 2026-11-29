import { useEffect, useRef, useState } from 'react';
import { copy, type SearchHitView, type SearchRunView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useAddHit } from '@/api/hooks';
import { Badge } from '@/features/shared/MetaLine';
import { dateTime, linkLabel, plural } from '@/lib/format';
import { cn } from '@/lib/utils';

/** A button that is busy keeps focus: aria-disabled instead of disabled, and its handler refuses the press. */
export const INERT = 'aria-disabled:pointer-events-none aria-disabled:opacity-50';
const PAGE = 12;
const CATCH_UP = 'Missed while the app was closed, ran at start';
/** Design: the run shows what its added jobs cost next (the same figure as the form's cost line). */
const ESTIMATE = 'Research and scoring: about $0.80 per added job.';
const STEPS = [['searching', 'Searching the web'], ['filtering', 'Filtering links'], ['adding', 'Adding new jobs']] as const;
const FILTERS = [['all', 'All'], ['added', 'Added'], ['dropped', 'Dropped'], ['over_cap', 'Over the cap']] as const;
type Filter = (typeof FILTERS)[number][0];

const took = (r: SearchRunView) => {
  const s = Math.max(0, Math.round((Date.parse(r.finishedAt ?? r.startedAt) - Date.parse(r.startedAt)) / 1000));
  return `${Math.floor(s / 60)} min ${s % 60} s`;
};
const summary = (r: SearchRunView) =>
  `${plural(r.found, 'link')} found, ${r.added} added, ${r.hits.filter((h) => h.verdict === 'dropped').length} dropped. ${took(r)}${r.costUsd == null ? '' : `, $${r.costUsd.toFixed(2)} to search`}. ${ESTIMATE}`;

/** Dropped links per reason, in first-seen order; the chip names the reason without its detail, except a host check's own words. */
function reasonCounts(hits: SearchHitView[]) {
  const m = new Map<string, number>();
  for (const h of hits) {
    if (!h.reason) continue; // the API gives a reason to dropped links only
    const k = h.reason === 'not_a_post' ? h.text : copy.search.reason(h.reason, null);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m];
}

/** One run, newest first in the page; `open` is held by the page (a new run closes the others); `canRun` false disables Try again for the
 * same reason Run now is; `runError`: Try again's refusal. */
export function RunCard({ run, open, onOpenChange, canRun, pending, onRun, runError, onOpen }: { run: SearchRunView; open: boolean; onOpenChange: (open: boolean) => void; canRun: boolean; pending: boolean; onRun: () => void; runError?: string; onOpen: (id: number) => void }) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="rounded-xl border bg-card">
      <CollapsibleTrigger className="flex w-full items-start gap-2 px-3.5 py-2.5 text-left">
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">{dateTime(run.startedAt)}</span>
            {run.state === 'running' && <Badge className="bg-accent text-accent-foreground">Running</Badge>}
            {run.state === 'failed' && <Badge className="bg-lo-soft text-lo">Failed</Badge>}
            {run.trigger === 'catch_up' && <Badge>{CATCH_UP}</Badge>}
          </span>
          {run.state === 'done' && <span className="text-xs text-muted-foreground">{summary(run)}</span>}
        </span>
        <span aria-hidden="true" className="text-muted-foreground">▾</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="grid grid-cols-[minmax(0,1fr)] gap-2.5 border-t px-3.5 py-3">
        {run.state === 'running' ? <Steps phase={run.phase} />
          : run.state === 'failed' ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-lo-soft px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 basis-48">Search failed: {run.error}</span>
              <Button size="sm" aria-disabled={pending || !canRun || undefined} className={INERT} onClick={onRun}>Try again</Button>
              {runError && <p role="alert" className="basis-full text-destructive">{runError}</p>}
            </div>
          ) : <Hits run={run} onOpen={onOpen} />}
      </CollapsibleContent>
    </Collapsible>
  );
}

function Steps({ phase }: { phase: SearchRunView['phase'] }) {
  const at = STEPS.findIndex(([k]) => k === phase);
  return (
    <>
      <ol className="grid gap-1 text-sm">
        {STEPS.map(([k, label], i) => (
          <li key={k} aria-current={i === at ? 'step' : undefined} className={cn('flex items-center gap-2', i === at ? 'font-medium' : 'text-muted-foreground')}>
            <span aria-hidden="true" className="w-4 text-center">{i < at ? '✓' : i === at ? '●' : '○'}</span>{label}
          </li>
        ))}
      </ol>
      {phase === 'filtering' && <p className="text-xs text-muted-foreground">Filtering is cheap: no reading or scoring yet.</p>}
    </>
  );
}

function Hits({ run, onOpen }: { run: SearchRunView; onOpen: (id: number) => void }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [more, setMore] = useState(false);
  const add = useAddHit();
  // Focus follows what a button turned into: the first row Show more reveals, the Open that replaces Add anyway.
  const grew = useRef(false);
  const firstNew = useRef<HTMLLIElement>(null);
  const opens = useRef(new Map<number, HTMLButtonElement>());
  const [added, setAdded] = useState<number | null>(null);
  useEffect(() => {
    if (more && grew.current) firstNew.current?.focus();
    grew.current = false;
  }, [more]);
  // The Open shows once the refetched run renders, which can be after the mutation settles.
  useEffect(() => {
    const el = added === null ? undefined : opens.current.get(added);
    if (!el) return;
    el.focus();
    setAdded(null);
  }, [added, run.hits]);
  const count = (f: Filter) => (f === 'all' ? run.hits.length : run.hits.filter((h) => h.verdict === f).length);
  const shown = run.hits.filter((h) => filter === 'all' || h.verdict === filter);
  const rest = more ? 0 : shown.length - PAGE;
  const reasons = reasonCounts(run.hits);
  return (
    <>
      {run.note && <p className="text-xs text-muted-foreground">{run.note}</p>}
      {run.added === 0 && <p className="rounded-lg bg-mid-soft px-3 py-2 text-sm">Nothing new this time.</p>}
      {reasons.length > 0 && (
        <ul aria-label="Reasons" className="flex flex-wrap gap-1.5">
          {reasons.map(([r, n]) => <li key={r}><Badge>{r} {n}</Badge></li>)}
        </ul>
      )}
      <div role="group" aria-label="Show" className="flex flex-wrap gap-1.5">
        {FILTERS.filter(([f]) => f === 'all' || count(f)).map(([f, label]) => (
          <Button key={f} size="sm" variant={filter === f ? 'default' : 'outline'} className="rounded-full" aria-pressed={filter === f} onClick={() => { setFilter(f); setMore(false); }}>{label} {count(f)}</Button>
        ))}
      </div>
      <ul className="divide-y">
        {shown.slice(0, more ? undefined : PAGE).map((h, i) => (
          <li key={h.id} ref={i === PAGE ? firstNew : undefined} tabIndex={i === PAGE ? -1 : undefined} className="flex flex-wrap items-start gap-x-3 gap-y-1.5 py-2 outline-none">
            <div className="min-w-0 flex-1 basis-56">
              <div className="text-sm break-words">{h.company ? `${h.company} - ${h.title}` : h.title}</div>
              <div className="truncate text-xs text-muted-foreground" title={h.url}>{linkLabel(h.url)}</div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge className={cn('max-w-full break-words whitespace-normal', h.verdict === 'added' ? 'bg-hi-soft text-hi' : h.verdict === 'over_cap' && 'bg-mid-soft text-mid')}>{h.text}</Badge>
              {h.jobId != null && <Button ref={(el) => { if (el) opens.current.set(h.id, el); else opens.current.delete(h.id); }} size="sm" variant="outline" onClick={() => h.jobId != null && onOpen(h.jobId)}>Open</Button>}
              {h.canAdd && <Button size="sm" variant="outline" aria-disabled={(add.isPending && add.variables === h.id) || undefined} className={INERT} onClick={() => !(add.isPending && add.variables === h.id) && add.mutate(h.id, { onSuccess: () => setAdded(h.id) })}>Add anyway</Button>}
            </div>
          </li>
        ))}
      </ul>
      {rest > 0 && <div><Button size="sm" variant="outline" onClick={() => { grew.current = true; setMore(true); }}>Show {rest} more</Button></div>}
    </>
  );
}
