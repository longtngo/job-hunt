import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Activity, Ban, BookOpen, CircleCheck, Search, Star, Sparkles, Plus, ChevronDown } from 'lucide-react';
import { ACTIVITY_KINDS, addDays, localDay, type ActivityKind } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Skeleton } from '@/components/ui/skeleton';
import { useActivity, useJobs } from '@/api/hooks';
import { dateTime, plural } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ActivityRail, KIND_DOT, PRESETS, WHO_LABEL } from './ActivityRail';
import { DEFAULT_FILTERS, TILES, busiest as busiestOf, chartDays, differs, matcher, range, withDays, withNames, type ActivityFilters, type Row } from './logic';

const PAGE = 60;
// ponytail: job grouping pages 20 jobs at a time (a job card holds many rows); upgrade path: size the page by rows if cards get huge.
const JOB_PAGE = 20;
const NO_JOB = 'Not about one job (searches, learning)';
const ICON: Record<ActivityKind, typeof Activity> = { added: Plus, status: CircleCheck, dismiss: Ban, rating: Star, round: BookOpen, ai: Sparkles, learning: BookOpen, search: Search };
const MOVES = new Set<ActivityKind>(['added', 'status', 'dismiss']); // the events that move a job
const NONE = new Set<never>();
const KIND_AND_TILE = new Set<'kind' | 'tile'>(['kind', 'tile']);
const TILE_ONLY = new Set<'kind' | 'tile'>(['tile']);

// ponytail: rows arrive newest first, so insertion order is the order shown; a Map keeps it.
const groupBy = <K,>(rows: Row[], key: (r: Row) => K) => { const m = new Map<K, Row[]>(); for (const r of rows) { const k = key(r); (m.get(k) ?? m.set(k, []).get(k)!).push(r); } return [...m]; };
const dayFmt = (d: string, o: Intl.DateTimeFormatOptions) => {
  const at = new Date(`${d}T12:00:00`);
  return Number.isNaN(at.getTime()) ? d : at.toLocaleDateString(undefined, o); // an unreadable day shows as its key
};
const dayTitle = (d: string, today: string) => {
  const s = dayFmt(d, { weekday: 'short', month: 'short', day: 'numeric' });
  return d === today ? `Today · ${s}` : d === addDays(today, -1) ? `Yesterday · ${s}` : s;
};
const jobFocusKey = (id: number | null) => `job|${id ?? 'none'}`; // a row's key starts with its time, so the two never meet
const time = (at: string) => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** The key of the row to focus once it is on screen: set as a "Show more" button goes away, taken by that row. */
type Pending = MutableRefObject<string | null>;

function Line({ r, onOpen, byJob, focus }: { r: Row; onOpen: (id: number) => void; byJob: boolean; focus: Pending }) {
  const Icon = ICON[r.kind];
  return (
    <li data-row tabIndex={-1} ref={(el) => { if (el && focus.current === r.key) { focus.current = null; el.focus(); } }} className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-start gap-x-2 px-3 py-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
      <span className="w-14 text-xs text-muted-foreground">{byJob ? dateTime(r.at) : time(r.at)}</span>
      <Icon aria-hidden className="mt-0.5 size-4 text-muted-foreground" />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <b className={cn('font-semibold', r.failed && 'text-destructive')}>{r.text}</b>
        {!byJob && r.jobId != null && <> <Button variant="link" className="h-auto whitespace-normal p-0 text-left align-baseline" onClick={() => onOpen(r.jobId!)}>{r.name}</Button></>}
        {r.detail && <div className="text-xs text-muted-foreground">{r.detail}</div>}
      </div>
      <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{WHO_LABEL[r.who]}</span>
    </li>
  );
}

// ponytail: an open job card shows its first 50 rows, the rest on one click; upgrade path: page it by 50 if cards get huge.
const JOB_ROWS = 50;
function JobRows({ rows, onOpen }: { rows: Row[]; onOpen: (id: number) => void }) {
  const [all, setAll] = useState(false);
  const focus: Pending = useRef(null);
  const shown = all ? rows : rows.slice(0, JOB_ROWS);
  return (
    <>
      <ul className="divide-y border-t">{shown.map((x) => <Line key={x.key} r={x} onOpen={onOpen} byJob focus={focus} />)}</ul>
      {shown.length < rows.length && <Button variant="ghost" size="sm" className="m-2" onClick={() => { focus.current = rows[JOB_ROWS].key; setAll(true); }}>Show {rows.length - shown.length} more for this job</Button>}
    </>
  );
}

const Dots = ({ rows }: { rows: Row[] }) => (
  <span aria-hidden className="flex gap-1">{ACTIVITY_KINDS.filter((k) => rows.some((r) => r.kind === k)).map((k) => <span key={k} className={cn('size-2 rounded-full', KIND_DOT[k])} />)}</span>
);

export function ActivityPage({ filters: f, onFilters, onOpen, onAdd }: { filters: ActivityFilters; onFilters: (f: ActivityFilters) => void; onOpen: (jobId: number) => void; onAdd: () => void }) {
  const { data, isError, refetch } = useActivity();
  const jobs = useJobs();
  const [today, setToday] = useState(() => localDay());
  const [page, setPage] = useState(1);
  const [railOpen, setRailOpen] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const focus: Pending = useRef(null); // the first row of the last page, focused when its "Show more" button goes away
  useEffect(() => { const t = setInterval(() => setToday(localDay()), 60_000); return () => clearInterval(t); }, []);
  const set = (n: ActivityFilters) => { setPage(1); onFilters(n); };
  const reset = () => { set(DEFAULT_FILTERS); heading.current?.focus(); }; // the pressed Reset button is about to go
  const events = Array.isArray(data?.events) ? data.events : undefined;
  const dated = useMemo(() => withDays(events ?? []), [events]);
  const all = useMemo(() => withNames(dated, jobs.data?.jobs), [dated, jobs.data?.jobs]);

  const byId = useMemo(() => new Map(groupBy(all, (x) => x.jobId)), [all]); // each job's events, newest first, filters ignored
  const list = useMemo(() => all.filter(matcher(f, today, NONE)), [all, f, today]);
  // What counts: the kind facet is skipped (each kind shows how many it would add); tiles: the tile is skipped.
  const counts = useMemo(() => {
    const c = Object.fromEntries(ACTIVITY_KINDS.map((k) => [k, 0])) as Record<ActivityKind, number>;
    const m = matcher(f, today, KIND_AND_TILE);
    for (const r of all) if (m(r)) c[r.kind]++;
    return c;
  }, [all, f, today]);
  const tileCounts = useMemo(() => { const t = all.filter(matcher(f, today, TILE_ONLY)); return TILES.map((x) => t.filter(x.pick).length); }, [all, f, today]);

  if (!events) {
    if (data !== undefined || isError) return <div className="p-4"><p role="alert" className="text-sm text-destructive">Could not load your activity. <Button size="sm" variant="outline" className="ml-1 h-7" onClick={() => void refetch()}>Retry</Button></p></div>;
    return (
      <div aria-busy="true" className="mx-auto grid max-w-6xl gap-3 p-4">
        <div className="grid grid-cols-2 gap-2 md:grid-cols-6">{TILES.map((t) => <Skeleton key={t.key} className="h-16" />)}</div>
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10" />)}
      </div>
    );
  }
  if (!events.length) {
    return (
      <div className="mx-auto grid max-w-xl justify-items-center gap-3 px-4 py-10 text-center">
        <p className="font-semibold">Nothing has happened yet.</p>
        <p className="text-sm text-muted-foreground">Jobs you add, move, rate or dismiss, and what the app does for them, show up here.</p>
        <Button onClick={onAdd}>Add jobs</Button>
      </div>
    );
  }

  const bars = chartDays(list, f, today);
  const busiest = busiestOf(bars);
  const r = range(f, today);
  const label = f.preset === 'custom' ? `${r.from ?? 'the start'} to ${r.to}` : PRESETS.find((p) => p.key === f.preset)!.label;
  const inRange = { today: 'today', '7': 'in the last 7 days', '30': 'in the last 30 days', month: 'this month', all: 'in all time', custom: 'in this range' }[f.preset];
  const shown = list.slice(0, page * PAGE);
  const byJob = f.group === 'job';

  const groups = byJob ? groupBy(list, (x) => x.jobId) : [];
  const jobShown = groups.slice(0, page * JOB_PAGE);
  const days = byJob ? [] : groupBy(shown, (x) => x.day);
  const more = byJob ? groups.length - jobShown.length : list.length - shown.length;
  const perDay = new Map<string, number>();
  for (const x of list) perDay.set(x.day, (perDay.get(x.day) ?? 0) + 1);
  const sig = JSON.stringify(f); // a card of the new list opens afresh after any filter change
  const nextPage = () => {
    // The button goes away on the last page: the first row or card it adds takes focus.
    if (more <= (byJob ? JOB_PAGE : PAGE)) focus.current = byJob ? jobFocusKey(groups[jobShown.length][0]) : list[shown.length].key;
    setPage(page + 1);
  };

  return (
    <div className="mx-auto grid max-w-6xl items-start gap-5 p-4 grid-cols-[minmax(0,1fr)] md:grid-cols-[260px_minmax(0,1fr)]">
      <div className="grid min-w-0 gap-2 md:contents">
        <Button variant="outline" className="md:hidden" aria-expanded={railOpen} aria-controls="activity-rail" onClick={() => setRailOpen(!railOpen)}>
          {`Filters${differs(f) ? ' (on)' : ''} · by ${f.group} · ${label}`}
        </Button>
        <ActivityRail f={f} set={set} onReset={reset} today={today} counts={counts} shown={list.length} className={railOpen ? 'grid' : 'hidden md:grid'} />
      </div>
      <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
        <div className="flex items-baseline gap-3">
          <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">Activity</h2>
          <span className="text-sm text-muted-foreground">{plural(list.length, 'event')} · {label}</span>
        </div>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
          {TILES.map((t, i) => {
            const n = tileCounts[i];
            const on = f.tile === t.key;
            return (
              <button key={t.key} type="button" aria-pressed={on} onClick={() => set({ ...f, tile: on ? null : t.key })}
                className={cn('grid gap-0.5 rounded-lg border bg-card px-3 py-2 text-left', on && 'border-primary ring-1 ring-primary')}>
                <span className="text-xs text-muted-foreground">{t.label}</span>
                <span data-num className={cn('text-xl font-semibold', t.key === 'failed' && n > 0 && 'text-destructive')}>{n}</span>
                <span aria-hidden className="text-[11px] text-muted-foreground">{on ? 'Showing only these' : 'Click to show only these'}</span>
              </button>
            );
          })}
        </div>
        {bars.length > 0 && (
          <div className="grid gap-1 rounded-xl border bg-card p-3">
            <span className="text-xs font-semibold">Per day</span>
            <div role="img" aria-label={`Events per day, ${bars[0].day} to ${bars.at(-1)!.day}, busiest day: ${busiest}`} className={cn('flex h-16 items-end overflow-hidden', bars.length <= 90 && 'gap-0.5')}>
              {bars.map((b) => <span key={b.day} title={`${b.day}: ${b.n}`} style={{ height: `${(b.n / busiest) * 100}%` }} className={cn('min-h-px min-w-0 flex-1 rounded-sm', b.n ? 'bg-primary' : 'bg-muted')} />)}
            </div>
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>{dayFmt(bars[0].day, { month: 'short', day: 'numeric' })}</span><span>busiest day: {busiest}</span><span>{dayFmt(bars.at(-1)!.day, { month: 'short', day: 'numeric' })}</span>
            </div>
          </div>
        )}
        {!list.length && (
          <div className="grid justify-items-center gap-2 rounded-xl border bg-card p-6 text-center">
            <p className="text-sm">No activity matches these filters {inRange}.</p>
            <Button variant="outline" size="sm" onClick={reset}>Reset filters</Button>
          </div>
        )}
        {days.map(([d, rows]) => (
          <section key={d} aria-labelledby={`day-${d}`} className="rounded-xl border bg-card">
            <h3 id={`day-${d}`} className="flex justify-between border-b px-3 py-2 text-sm font-semibold"><span>{dayTitle(d, today)}</span><span className="text-xs font-normal text-muted-foreground">{perDay.get(d)}</span></h3>
            <ul className="divide-y">{rows.map((x) => <Line key={x.key} r={x} onOpen={onOpen} byJob={false} focus={focus} />)}</ul>
          </section>
        ))}
        {jobShown.map(([id, rows], i) => {
          // ponytail: relies on the API's newest-first order (the first row is the latest); upgrade path: sort in withDays if the order ever varies.
          const mine = byId.get(id)!;
          const move = mine.find((x) => MOVES.has(x.kind));
          return (
            <Collapsible key={`${id ?? 'none'}|${sig}`} defaultOpen={i < 2} className="rounded-xl border bg-card">
              <CollapsibleTrigger ref={(el) => { if (el && focus.current === jobFocusKey(id)) { focus.current = null; el.focus(); } }} className="group flex w-full items-center gap-2 px-3 py-2 text-left">
                <ChevronDown aria-hidden className="size-4 transition-transform group-data-[state=closed]:-rotate-90" />
                <span className="grid min-w-0 flex-1">
                  <span className="font-semibold [overflow-wrap:anywhere]">{id == null ? NO_JOB : rows[0].name}</span>
                  <span className="text-xs text-muted-foreground">Last activity {dateTime(rows[0].at)}{move ? ` · ${move.text}` : ''}</span>
                </span>
                <Dots rows={rows} />
                <span className="text-xs text-muted-foreground">{plural(rows.length, 'event')}</span>
              </CollapsibleTrigger>
              <CollapsibleContent><JobRows rows={rows} onOpen={onOpen} /></CollapsibleContent>
            </Collapsible>
          );
        })}
        {more > 0 && <Button variant="outline" onClick={nextPage}>{byJob ? `Show more jobs (${more} left)` : `Show ${Math.min(PAGE, more)} more (${more} left)`}</Button>}
      </section>
    </div>
  );
}
