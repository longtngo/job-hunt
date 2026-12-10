import { useEffect, useRef, useState } from 'react';
import { copy, type AdapterEntry, type SearchHitView, type SearchRunView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useAddHit, useRunHits } from '@/api/hooks';
import { Badge } from '@/features/shared/MetaLine';
import { dateTime, linkLabel, plural } from '@/lib/format';
import { cn } from '@/lib/utils';

const PAGE = 12;
const CATCH_UP = 'Missed while the app was closed, ran at start';
/** Design: the run shows what its added jobs cost next (the same figure as the form's cost line). */
const ESTIMATE = 'Research and scoring: about $0.80 per added job.';
const STEPS = [['searching', 'Searching the web'], ['filtering', 'Filtering links'], ['adding', 'Adding new jobs']] as const;
const FILTERS = [['all', 'All'], ['added', 'Added'], ['dropped', 'Dropped'], ['over_cap', 'Over the cap']] as const;
type Filter = (typeof FILTERS)[number][0];
/** A filter chip's count key in the run's counts object; exhaustive on the union, so no chip can read a missing count. */
const COUNT_KEY: Record<Exclude<Filter, 'all'>, 'added' | 'dropped' | 'overCap'> = { added: 'added', dropped: 'dropped', over_cap: 'overCap' };
/** Stable empty rows while the hits load: the focus effect keys on the rows, and a fresh `[]` per render would re-run it every render. */
const NO_HITS: SearchHitView[] = [];

const AI_NOTE = 'searched by AI instead this run';
const took = (r: SearchRunView) => {
  const s = Math.max(0, Math.round((Date.parse(r.finishedAt ?? r.startedAt) - Date.parse(r.startedAt)) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};
const summary = (r: SearchRunView) =>
  `${plural(r.found, 'link')} found, ${r.added} added, ${r.counts.dropped} dropped. ${took(r)}${r.costUsd == null ? '' : `, $${r.costUsd.toFixed(2)} to search`}. ${ESTIMATE}`;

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
 * same reason Run now is; `runError`: Try again's refusal; `legacy`: this run predates board adapters (`adapters === null`) and is the
 * newest such run, so it gets the one legacy note under its hits. */
export function RunCard({ run, searchId, open, onOpenChange, canRun, pending, onRun, runError, legacy, onOpen }: { run: SearchRunView; searchId: number; open: boolean; onOpenChange: (open: boolean) => void; canRun: boolean; pending: boolean; onRun: () => void; runError?: string; legacy?: boolean; onOpen: (id: number) => void }) {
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
              <Button size="sm" disabled={pending || !canRun} onClick={onRun}>Try again</Button>
              {runError && <p role="alert" className="basis-full text-destructive">{runError}</p>}
            </div>
          ) : (
            <>
              {run.adapters !== null && <Boards run={run} entries={run.adapters} />}
              <Hits run={run} searchId={searchId} open={open} onOpen={onOpen} />
              {legacy && <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">Run from {dateTime(run.startedAt)}, before board adapters.</p>}
            </>
          )}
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

/** What each board adapter did this run, and what the AI search covered. Only done runs with stored entries get
 * here: the caller passes the array the `!== null` guard already narrowed (m36), so no fallback can mask a
 * missing prop - a legacy run never renders this component at all. */
function Boards({ run, entries }: { run: SearchRunView; entries: AdapterEntry[] }) {
  // The AI's own share: what the run found minus what the adapters found, clamped at 0 (an adapter can report more than the run kept).
  const aiFound = Math.max(0, run.found - entries.reduce((n, e) => n + e.found, 0));
  return (
    <section>
      <h4 className="pb-1 text-xs font-semibold text-muted-foreground">Boards</h4>
      <ul aria-label="Boards">
        {entries.map((e) => (
          <li key={e.domain} className="flex flex-wrap items-baseline gap-x-2 py-1 text-xs">
            <span className="min-w-[130px] font-semibold">{e.domain}</span>
            <Outcome e={e} />
          </li>
        ))}
        <li className="flex flex-wrap items-baseline gap-x-2 py-1 text-xs text-muted-foreground">
          <span className="min-w-[130px] font-semibold">AI search</span>
          <span>{run.aiSkipped ? 'not run (every selected site has an adapter)' : `found ${aiFound} (sites without an adapter)`}</span>
        </li>
      </ul>
    </section>
  );
}

/** One board's outcome. An unrecognised outcome falls to the failure line: every non-ok outcome fell back to the AI search this run. */
function Outcome({ e }: { e: AdapterEntry }) {
  switch (e.outcome) {
    case 'ok': return <span className={e.found === 0 ? 'text-muted-foreground' : undefined}>found {e.found}</span>;
    case 'lane-busy': return <><span className="text-lo">failed: lane-busy</span> <span className="text-muted-foreground">{AI_NOTE}</span></>;
    case 'window-overflow': return <><span className="text-muted-foreground">not searched: window past {e.domain} filter max</span> <span className="text-muted-foreground">{AI_NOTE}</span></>;
    case 'no-session': return <span className="text-muted-foreground">not searched: no session (searched by AI instead)</span>;
    case 'budget-exhausted': return <span className="text-muted-foreground">not searched: adapter budget exhausted (searched by AI instead)</span>;
    default: return <><span className="text-lo">failed: {e.error ?? e.outcome}</span> <span className="text-muted-foreground">{AI_NOTE}</span></>;
  }
}

function Hits({ run, searchId, open, onOpen }: { run: SearchRunView; searchId: number; open: boolean; onOpen: (id: number) => void }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [more, setMore] = useState(false);
  const add = useAddHit();
  // The rows load only while this card is open: the runs list carries the counts, not the rows (the list used to carry every hit row of every run, one unindexed scan per run: ~5 s per poll at 100k rows over 500 runs, ~30 ms for the counts).
  const { data, isError, refetch } = useRunHits(searchId, run.id, open);
  const hits = data ?? NO_HITS;
  // Focus follows what a button turned into: the first row Show more reveals, the Open that replaces Add anyway.
  const grew = useRef(false);
  const firstNew = useRef<HTMLLIElement>(null);
  const opens = useRef(new Map<number, HTMLButtonElement>());
  const [added, setAdded] = useState<number | null>(null);
  useEffect(() => {
    if (more && grew.current) firstNew.current?.focus();
    grew.current = false;
  }, [more]);
  // The Open shows once the refetched rows render, which can be after the mutation settles.
  useEffect(() => {
    const el = added === null ? undefined : opens.current.get(added);
    if (!el) return;
    el.focus();
    setAdded(null);
  }, [added, hits]);
  const count = (f: Filter) => (f === 'all' ? run.counts.added + run.counts.dropped + run.counts.overCap : run.counts[COUNT_KEY[f]]);
  const shown = hits.filter((h) => filter === 'all' || h.verdict === filter);
  const rest = more ? 0 : shown.length - PAGE;
  const reasons = reasonCounts(hits);
  return (
    <>
      {run.note && <p className="text-xs text-muted-foreground">{run.note}</p>}
      {run.added === 0 && <p className="rounded-lg bg-mid-soft px-3 py-2 text-sm">Nothing new this time.</p>}
      {reasons.length > 0 && (
        <ul aria-label="Reasons" className="flex flex-wrap gap-1.5">
          {reasons.map(([r, n]) => <li key={r}><Badge>{r} · {n}</Badge></li>)}
        </ul>
      )}
      <div role="group" aria-label="Show" className="flex flex-wrap gap-1.5">
        {FILTERS.filter(([f]) => f === 'all' || count(f)).map(([f, label]) => (
          <Button key={f} size="sm" variant={filter === f ? 'default' : 'outline'} className="rounded-full" aria-pressed={filter === f} onClick={() => { setFilter(f); setMore(false); }}>{label} {count(f)}</Button>
        ))}
      </div>
      {/* The rows' own request failed and there are no rows to show: say so where the rows would be, the same way the page says so
          for the searches and the runs. A later failed poll keeps the rows already shown (the page's rule for the runs list), and
          the chips stay either way - they read the run's counts, which the runs list answered.
          ponytail: the alert + Retry line is inlined, the fourth copy of that shape (SearchesPage's LoadError, ActivityPage, CardScores);
          LoadError itself cannot be imported here - SearchesPage renders RunCard, so importing it back would be a cycle.
          Upgrade path: one exported LoadError in a module neither imports. */}
      {isError && data === undefined ? (
        <p role="alert" className="text-sm text-destructive">Could not load the links. <Button size="sm" variant="outline" className="ml-1 h-7" onClick={() => void refetch()}>Retry</Button></p>
      ) : (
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
                {h.canAdd && <Button size="sm" variant="outline" disabled={add.isPending && add.variables === h.id} onClick={() => add.mutate(h.id, { onSuccess: () => setAdded(h.id) })}>Add anyway</Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {rest > 0 && <div><Button size="sm" variant="outline" onClick={() => { grew.current = true; setMore(true); }}>Show {rest} more</Button></div>}
    </>
  );
}
