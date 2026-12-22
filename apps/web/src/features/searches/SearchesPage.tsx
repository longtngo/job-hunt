import { useEffect, useRef, useState } from 'react';
import { copy, type SearchesData, type SearchView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { useRunSearch, useSearchRuns, useSearches } from '@/api/hooks';
import { Badge } from '@/features/shared/MetaLine';
import { dateTime, plural } from '@/lib/format';
import { cn } from '@/lib/utils';
import { RunCard } from './RunCard';
import { SearchForm, everyLabel } from './SearchForm';
import { RUN_DAYS, readRunDays, saveRunDays, type RunDays } from './runDays';

const EMPTY = 'No searches yet. A search looks for new job posts on a schedule and adds the ones that fit.';
const NOTE = 'Searches run only while the app is open. A run missed while it is closed runs once at start.';
const lines = (s: string) => s.split('\n').filter((l) => l.trim()).length;
const setupSummary = (s: SearchView) =>
  [s.queries.trim() ? `${lines(s.queries)} ${lines(s.queries) === 1 ? 'search' : 'searches'}` : 'Built from your profile', s.sites.trim() ? plural(lines(s.sites), 'site') : 'whole web', everyLabel(s.everyHours), `up to ${s.cap} per run`].join(' · ');
// ponytail: times read as "Nov 28, 7:00 AM", not the prototype's "Today 7:00 AM"; upgrade path: a relative-day formatter in lib/format.
const lastLine = (s: SearchView) => (!s.last ? 'Never run' : s.last.state === 'running' ? 'Running' : s.last.state === 'failed' ? 'Search failed' : `${dateTime(s.last.at)}: ${s.last.added} added`);

/** The chip's short board name: one domain reads too long with its first label, the rest take it. */
const SHORT: Record<string, string> = { 'weworkremotely.com': 'wwr' };
const shortDomain = (d: string) => SHORT[d] ?? d.split('.')[0];
const WARN_TITLE = 'Adapter has failed 3 runs in a row; that board falls back to AI search';

/** A next time already passed: the search is due and starts on the next tick (or once a run or a pause ends). */
const due = (at: string) => Date.parse(at) <= Date.now();

/** Why Run now is off, or null when it can run: one run at a time across all searches, and none while Claude is paused. */
const blocked = (d: SearchesData) =>
  d.searches.some((s) => s.running) ? 'A run is going. One at a time.'
    : d.aiPaused ? `Waiting: Claude is paused (${copy.errorMessage(d.aiPaused.kind, { message: d.aiPaused.message }).replace(/\.$/, '')}).` : null;

/** A list that failed to load, or loaded as something other than a list. */
const LoadError = ({ what, onRetry }: { what: string; onRetry: () => void }) => (
  <p role="alert" className="text-sm text-destructive">Could not load {what}. <Button size="sm" variant="outline" className="ml-1 h-7" onClick={onRetry}>Retry</Button></p>
);

export function SearchesPage({ onOpen }: { onOpen: (id: number) => void }) {
  const { data, isError, refetch } = useSearches();
  const [picked, setPicked] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  // Where focus goes once the page shows what an action led to: the shown search's heading, or New search.
  const [land, setLand] = useState<'heading' | 'new' | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!land) return;
    // No search left to show a heading: New search, in the empty state.
    (root.current?.querySelector<HTMLElement>(`[data-land="${land}"]`) ?? root.current?.querySelector<HTMLElement>('[data-land="new"]'))?.focus();
    setLand(null);
  }, [land]);
  // Shown only as a list; a failure, or a 200 that is not one (null included), is the error (a later failed poll keeps the list shown).
  if (!Array.isArray(data?.searches)) return data !== undefined || isError ? <div className="p-4"><LoadError what="your searches" onRetry={() => void refetch()} /></div> : null;
  const searches = data.searches;
  const sel = searches.find((s) => s.id === picked) ?? searches[0];
  const newSearch = <Button data-land="new" size={searches.length ? 'sm' : 'default'} variant={searches.length ? 'outline' : 'default'} onClick={() => setCreating(true)}>New search</Button>;

  if (!searches.length && !creating) {
    return (
      <div ref={root} className="mx-auto grid max-w-xl justify-items-center gap-3 px-4 py-10 text-center">
        <p className="text-sm text-muted-foreground">{EMPTY}</p>
        {newSearch}
      </div>
    );
  }
  return (
    <div ref={root} className="mx-auto grid max-w-6xl items-start gap-5 p-4 grid-cols-[minmax(0,1fr)] md:grid-cols-[290px_minmax(0,1fr)]">
      <aside className="grid min-w-0 gap-2">
        <div className="flex items-center gap-2">
          <h2 className="flex-1 text-lg font-semibold">Searches</h2>
          {newSearch}
        </div>
        <ul aria-label="Saved searches" className="grid gap-1.5">
          {searches.map((s) => (
            <li key={s.id}>
              <button type="button" aria-current={!creating && s === sel ? 'true' : undefined} onClick={() => { setPicked(s.id); setCreating(false); }}
                className={cn('grid w-full min-w-0 gap-0.5 rounded-lg border bg-card px-3 py-2 text-left', !creating && s === sel && 'border-primary ring-1 ring-primary')}>
                <span className="font-semibold [overflow-wrap:anywhere]">{s.name}</span>
                <span className="text-xs text-muted-foreground">{s.everyHours == null ? 'Off' : `${everyLabel(s.everyHours)} · ${!s.nextRunAt ? 'next soon' : due(s.nextRunAt) ? 'due now' : `next ${dateTime(s.nextRunAt)}`}`}</span>
                <span className="text-xs text-muted-foreground">{lastLine(s)}{s.adapters.filter((a) => a.warning).map((a) => (
                  <span key={a.domain}>{' · '}<Badge className="bg-mid-soft text-mid" title={WARN_TITLE}>{shortDomain(a.domain)} failing</Badge></span>
                ))}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">{NOTE}</p>
      </aside>
      {creating || !sel ? (
        <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
          <h2 className="text-lg font-semibold">New search</h2>
          <div className="rounded-xl border bg-card p-4">
            <SearchForm search={null} onSaved={(id) => { setPicked(id); setCreating(false); setLand('heading'); }} onCancel={() => { setCreating(false); setLand('new'); }} />
          </div>
        </section>
      ) : <Selected key={sel.id} search={sel} reason={blocked(data)} onOpen={onOpen} onDeleted={() => setLand('heading')} />}
    </div>
  );
}

function Selected({ search: s, reason, onOpen, onDeleted }: { search: SearchView; reason: string | null; onOpen: (id: number) => void; onDeleted: () => void }) {
  const [editing, setEditing] = useState(false);
  const editRef = useRef<HTMLButtonElement>(null);
  // The run window (a saved setting) plus the days Load more added since; changing the setting drops them.
  const [base, setBase] = useState<RunDays>(readRunDays);
  const [extra, setExtra] = useState(0);
  const days = base === null ? null : base + extra;
  const runs = useSearchRuns(s.id, s.running, days);
  const list = Array.isArray(runs.data?.runs) ? runs.data : undefined;
  // The open cards: only the newest when it first shows, so a new run closes every older one, even one the user opened.
  const newest = list?.runs[0]?.id;
  // The newest run from before board adapters (runs come newest first): only that one gets the legacy note.
  const legacyId = list?.runs.find((r) => r.adapters === null)?.id;
  const [open, setOpen] = useState<{ newest?: number; ids: number[] }>({ ids: [] });
  if (open.newest !== newest) setOpen({ newest, ids: newest === undefined ? [] : [newest] });
  const run = useRunSearch();
  // The run card whose Try again started this run (null: Run now), so a refusal shows beside the button that was pressed.
  const [from, setFrom] = useState<number | null>(null);
  // Shared by Run now and each run card's Try again: refuse while a run is out or Claude is paused.
  const blocked = run.isPending || !!reason;
  const start = (runId: number | null) => { if (blocked) return; setFrom(runId); run.mutate(s.id); };
  const closeSetup = () => { setEditing(false); editRef.current?.focus(); };
  return (
    <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 data-land="heading" tabIndex={-1} className="min-w-0 flex-1 text-lg font-semibold [overflow-wrap:anywhere] outline-none">{s.name}</h2>
        {reason && <span className="text-xs text-muted-foreground">{reason}</span>}
        <Button disabled={blocked} onClick={() => start(null)}>Run now</Button>
      </div>
      {run.error && from === null && <p role="alert" className="text-sm text-destructive">{run.error.message}</p>}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5 rounded-xl border bg-card p-4">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-sm">
          <dt className="text-muted-foreground">How often</dt><dd>{everyLabel(s.everyHours)}</dd>
          <dt className="text-muted-foreground">Next run</dt><dd>{!s.nextRunAt ? 'None' : due(s.nextRunAt) ? 'Due now' : dateTime(s.nextRunAt)}</dd>
          <dt className="text-muted-foreground">Last run</dt><dd>{s.last ? `${dateTime(s.last.at)}${s.last.state === 'failed' ? ', failed' : s.last.state === 'running' ? ', running now' : ''}` : 'Never'}</dd>
        </dl>
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted px-3 py-2">
          <span className="min-w-0 flex-1 basis-48 text-sm break-words">{editing ? <b>Setup</b> : setupSummary(s)}</span>
          <Button ref={editRef} size="sm" variant="outline" aria-expanded={editing} onClick={() => setEditing(!editing)}>{editing ? 'Hide setup' : 'Edit setup'}</Button>
        </div>
        {editing && <SearchForm search={s} onSaved={closeSetup} onCancel={closeSetup} onDeleted={onDeleted} />}
      </div>
      <h3 className="text-sm font-semibold">Runs</h3>
      <label className="flex items-center gap-2 justify-self-start text-xs text-muted-foreground">Show runs from
        <select value={base ?? 'all'} onChange={(e) => { const v = e.target.value === 'all' ? null : (Number(e.target.value) as RunDays); setBase(v); setExtra(0); saveRunDays(v); }}
          className="h-8 rounded-lg border border-input bg-transparent px-2 text-sm text-foreground">
          {RUN_DAYS.map((d) => <option key={d} value={d}>the last {d} days</option>)}
          <option value="all">all time</option>
        </select>
      </label>
      {!list ? (runs.data !== undefined || runs.isError) && <LoadError what="the runs" onRetry={() => void runs.refetch()} />
        : list.runs.length === 0 && <p className="text-sm text-muted-foreground">{list.olderCount > 0 && days !== null ? `No runs in the last ${days} days.` : 'No runs yet. Run now, or wait for the schedule.'}</p>}
      {list?.runs.map((r) => <RunCard key={r.id} run={r} searchId={s.id} open={open.ids.includes(r.id)}
        onOpenChange={(o) => setOpen((p) => ({ ...p, ids: o ? [...p.ids, r.id] : p.ids.filter((x) => x !== r.id) }))} canRun={!reason} pending={run.isPending} onRun={() => start(r.id)} runError={from === r.id ? run.error?.message : undefined} legacy={legacyId === r.id} onOpen={onOpen} />)}
      {list && list.olderCount > 0 && <Button variant="outline" disabled={runs.isPlaceholderData} className="justify-self-start" onClick={() => setExtra((x) => x + 7)}>Load more ({plural(list.olderCount, 'older run')})</Button>}
    </section>
  );
}
