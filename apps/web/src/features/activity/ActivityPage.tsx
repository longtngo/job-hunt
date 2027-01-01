import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Activity, Ban, BookOpen, ChevronDown, CircleCheck, MessagesSquare, Plus, Search, Sparkles, Star, TriangleAlert } from 'lucide-react';
import { ACTIVITY_KINDS, addDays, localDay, type ActivityKind } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useActivity, useJobs } from '@/api/hooks';
import { clock, dateTime, plural, shortDate } from '@/lib/format';
import { focusLost } from '@/lib/return-focus';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { DatesDialog, Filters, WHO_LABEL, rangeLabel } from './Filters';
import { DEFAULT_FILTERS, KINDS, TILES, busiest as busiestOf, chartDays, differs, matcher, withDays, withNames, type ActivityFilters, type Row } from './logic';
import { namedJobs } from '@/lib/folded';

const PAGE = 60;
// ponytail: job grouping pages 20 jobs at a time (a job holds many rows); upgrade path: size the page by rows if groups get huge.
const JOB_PAGE = 20;
const NO_JOB = 'Not about one job (searches, learning)';
const ICON: Record<ActivityKind, typeof Activity> = { added: Plus, status: CircleCheck, dismiss: Ban, rating: Star, round: MessagesSquare, ai: Sparkles, learning: BookOpen, search: Search };
const MOVES = new Set<ActivityKind>(['added', 'status', 'dismiss']); // the events that move a job
const NONE = new Set<never>();
const KIND_AND_TILE = new Set<'kind' | 'tile'>(['kind', 'tile']);
const TILE_ONLY = new Set<'kind' | 'tile'>(['tile']);
/** Outline buttons are white with a border, as in the prototype. */
const WHITE = '[&_[data-variant=outline]:not(:hover):not([aria-expanded=true])]:bg-card';

// ponytail: rows arrive newest first, so insertion order is the order shown; a Map keeps it.
const groupBy = <K,>(rows: Row[], key: (r: Row) => K) => { const m = new Map<K, Row[]>(); for (const r of rows) { const k = key(r); (m.get(k) ?? m.set(k, []).get(k)!).push(r); } return [...m]; };
const dayFmt = (d: string, o: Intl.DateTimeFormatOptions) => {
  const at = new Date(`${d}T12:00:00`);
  return Number.isNaN(at.getTime()) ? d : at.toLocaleDateString(undefined, o); // an unreadable day shows as its key
};
const dayTitle = (d: string, today: string) => {
  const s = dayFmt(d, { weekday: 'short', month: 'short', day: 'numeric', year: d.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric' });
  return d === today ? `Today, ${s}` : d === addDays(today, -1) ? `Yesterday, ${s}` : s;
};
const jobFocusKey = (id: number | null) => `job|${id ?? 'none'}`; // a row's key starts with its time, so the two never meet
/** The phone's open filters stand on a history entry of their own, so Back closes them first. */
const marked = () => !!(window.history.state as { jhFilters?: boolean } | null)?.jhFilters;

/** The key of the row to focus once it is on screen: set as a "Show more" button goes away, taken by that row. */
type Pending = MutableRefObject<string | null>;
type Open = (r: Row) => void;

function Line({ r, onOpen, byJob, focus }: { r: Row; onOpen: Open; byJob: boolean; focus: Pending }) {
  const Icon = r.failed ? TriangleAlert : ICON[r.kind];
  const take = (el: HTMLElement | null) => { if (el && focus.current === r.key) { focus.current = null; el.focus(); } };
  const body = (
    <>
      <span className={cn('shrink-0 whitespace-nowrap text-muted-foreground tabular-nums', byJob ? 'w-28' : 'w-16')}>{byJob ? dateTime(r.at) : clock(r.at)}</span>
      <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0 max-[400px]:hidden', r.failed ? 'text-mid' : 'text-muted-foreground')} />
      <span className="min-w-[min(9rem,100%)] flex-1 [overflow-wrap:anywhere]">
        <span className={cn('block', r.failed && 'text-mid')}><b className="font-semibold">{r.text}</b>{!byJob && r.name && ` ${r.name}`}</span>
        {r.detail && <span className="block text-muted-foreground">{r.detail}</span>}
      </span>
      <span className="shrink-0 text-muted-foreground">{WHO_LABEL[r.who]}</span>
    </>
  );
  // flex-wrap: with large text the parts stack instead of squeezing the words.
  const cls = 'flex min-h-11 w-full flex-wrap items-start gap-x-3 py-2 text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50';
  return (
    <li data-row data-key={r.key} className="border-b">
      {r.jobId == null
        ? <div tabIndex={-1} ref={take} className={cls}>{body}</div>
        : <button type="button" ref={take} className={cn(cls, 'hover:bg-muted')} onClick={() => onOpen(r)}>{body}</button>}
    </li>
  );
}

// ponytail: an open job shows its first 50 rows, the rest on one click; upgrade path: page it by 50 if groups get huge.
const JOB_ROWS = 50;
function JobRows({ rows, onOpen, all, onAll }: { rows: Row[]; onOpen: Open; all: boolean; onAll: () => void }) {
  const focus: Pending = useRef(null);
  const compact = useCompact();
  const shown = all ? rows : rows.slice(0, JOB_ROWS);
  return (
    <>
      <ul className="border-t">{shown.map((x) => <Line key={x.key} r={x} onOpen={onOpen} byJob focus={focus} />)}</ul>
      {shown.length < rows.length && <Button variant="outline" className={cn('my-2 whitespace-normal', compact ? 'h-auto min-h-11' : 'h-9')} onClick={() => { focus.current = rows[JOB_ROWS].key; onAll(); }}>Show {rows.length - shown.length} more for this job</Button>}
    </>
  );
}

export function ActivityPage({ filters: f, onFilters, onOpen, onAdd }: { filters: ActivityFilters; onFilters: (f: ActivityFilters) => void; onOpen: (jobId: number) => void; onAdd: () => void }) {
  const { data, isError, refetch } = useActivity();
  const jobs = useJobs();
  const compact = useCompact();
  const [today, setToday] = useState(() => localDay());
  const page = f.kept?.page ?? 1;
  const keep = (k: ActivityFilters['kept']) => onFilters({ ...f, kept: { ...f.kept, ...k } });
  const [dates, setDates] = useState(false);
  const rangeButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(marked); // the phone's "Filter and totals"
  const heading = useRef<HTMLHeadingElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const leaving = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const focus: Pending = useRef(null); // the first row of the last page, focused when its "Show more" button goes away
  const last = useRef<HTMLElement | null>(null);
  useEffect(() => { const t = setInterval(() => setToday(localDay()), 60_000); return () => clearInterval(t); }, []);
  // Whatever had focus and is gone (a button that did its work, a row a poll pushed off the page): the heading takes it.
  useEffect(() => {
    if (!last.current || last.current.isConnected || !focusLost(null) || !heading.current) return;
    last.current = null;
    heading.current.focus({ preventScroll: true });
  });
  // Back from a job: its row is shown again, and takes the focus unless the person's is somewhere (they came by a tab).
  const back = f.kept?.row;
  useEffect(() => {
    const row = back && [...(root.current?.querySelectorAll<HTMLElement>('[data-key]') ?? [])].find((e) => e.dataset.key === back)?.firstElementChild;
    if (!row) return;
    if (focusLost(null)) (row as HTMLElement).focus(); else row.scrollIntoView({ block: 'center' });
    keep({ row: undefined });
  }, [!!data]); // once, when there are rows to look in
  // One entry while the filters show on a phone, made also when the screen is turned with them open.
  useEffect(() => {
    if (!compact || !open || leaving.current || marked()) return;
    const state = window.history.state as { n?: number } | null;
    window.history.pushState({ ...state, n: (state?.n ?? 0) + 1, jhFilters: true }, '');
  }, [compact, open]);
  useEffect(() => {
    // Capture: read before the app closes what is open over the page. With a menu or dialog up, Back is theirs.
    const pop = () => {
      leaving.current = false;
      if (!marked() && document.querySelector('[role="menu"][data-state="open"], [role="dialog"][data-state="open"]')) return;
      if (!marked() && panel.current?.contains(document.activeElement)) toggle.current?.focus();
      setOpen(marked());
    };
    window.addEventListener('popstate', pop, true);
    return () => window.removeEventListener('popstate', pop, true);
  }, []);
  const flip = () => {
    if (leaving.current) return;
    setOpen(!open);
    if (open && marked()) { leaving.current = true; window.history.back(); }
  };

  const set = (n: ActivityFilters) => onFilters({ ...n, kept: undefined });
  const events = Array.isArray(data?.events) ? data.events : undefined;
  const dated = useMemo(() => withDays(events ?? []), [events]);
  const all = useMemo(() => withNames(dated, jobs.data && namedJobs(jobs.data)), [dated, jobs.data?.jobs, jobs.data?.folded]);

  const byId = useMemo(() => new Map(groupBy(all, (x) => x.jobId)), [all]); // each job's events, newest first, filters ignored
  // The one test of what is shown: the list, the day counts, the chart and the tiles are all counted with it.
  const list = useMemo(() => all.filter(matcher(f, today, NONE)), [all, f, today]);
  // What counts: the kind facet is skipped (each kind shows how many it would add); tiles: the tile is skipped.
  const counts = useMemo(() => {
    const c = Object.fromEntries(ACTIVITY_KINDS.map((k) => [k, 0])) as Record<ActivityKind, number>;
    const m = matcher(f, today, KIND_AND_TILE);
    for (const r of all) if (m(r)) c[r.kind]++;
    return c;
  }, [all, f, today]);
  const tileCounts = useMemo(() => { const t = all.filter(matcher(f, today, TILE_ONLY)); return TILES.map((x) => t.filter(x.pick).length); }, [all, f, today]);

  const h = compact ? 'h-11' : 'h-9';
  const rootProps = { ref: root, onFocus: (e: React.FocusEvent) => { last.current = e.target as HTMLElement; }, className: cn('min-h-full bg-card', WHITE) };
  if (!events) {
    if (data !== undefined || isError) return <div {...rootProps}><p role="alert" className="mx-auto max-w-[55rem] p-4 text-sm text-destructive md:px-6">Could not load your activity. <Button variant="outline" className={cn('ml-1', h)} onClick={() => void refetch()}>Retry</Button></p></div>;
    return (
      <div {...rootProps}>
        <div aria-busy="true" className="mx-auto grid max-w-[55rem] gap-3 p-4">
          <div className="grid grid-cols-3 gap-2 md:grid-cols-6">{TILES.map((t) => <Skeleton key={t.key} className="h-16" />)}</div>
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10" />)}
        </div>
      </div>
    );
  }
  if (!events.length) {
    return (
      <div {...rootProps}>
        <div className="mx-auto grid max-w-xl justify-items-center gap-3 px-4 py-16 text-center">
          <h2 ref={heading} tabIndex={-1} data-focus-home className="text-xl font-semibold outline-none">Nothing has happened yet.</h2>
          <p className="text-sm text-muted-foreground">Jobs you add, move, rate or pass on, and what the app does for them, show up here.</p>
          <Button className={h} onClick={onAdd}>Add jobs</Button>
        </div>
      </div>
    );
  }

  const bars = chartDays(list, f, today);
  const busiest = busiestOf(bars);
  const label = rangeLabel(f, today);
  const inRange = { today: 'today', '7': 'in the last 7 days', '30': 'in the last 30 days', month: 'this month', all: 'in all time', custom: 'in this range' }[f.preset];
  const shown = list.slice(0, page * PAGE);
  const byJob = f.group === 'job';

  const groups = byJob ? groupBy(list, (x) => x.jobId) : [];
  const jobShown = groups.slice(0, page * JOB_PAGE);
  const days = byJob ? [] : groupBy(shown, (x) => x.day);
  const more = byJob ? groups.length - jobShown.length : list.length - shown.length;
  const perDay = new Map<string, number>(); // the whole day, however much of it is loaded
  for (const x of list) perDay.set(x.day, (perDay.get(x.day) ?? 0) + 1);
  const openRow = (r: Row) => {
    const key = `${r.jobId}`;
    keep({ row: r.key, ...(byJob && { open: { ...f.kept?.open, [key]: true } }) }); // its group stays open, whatever the list's top two are by then
    onOpen(r.jobId!);
  };
  const nextPage = () => {
    // The button goes away on the last page: the first row or group it adds takes focus.
    if (more <= (byJob ? JOB_PAGE : PAGE)) focus.current = byJob ? jobFocusKey(groups[jobShown.length][0]) : list[shown.length].key;
    keep({ page: page + 1 });
  };

  const reset = differs(f) && <Button variant="ghost" className={h} onClick={() => set(DEFAULT_FILTERS)}>Reset filters</Button>;
  const find = (
    <div className="relative">
      <Search aria-hidden className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input type="search" aria-label="Find in activity" placeholder="Company, title or words" value={f.q} onChange={(e) => set({ ...f, q: e.target.value })} className={cn('pl-9', compact ? 'h-11 text-base' : 'h-9')} />
    </div>
  );
  const pickers = <Filters f={f} set={set} today={today} counts={counts} rangeButton={rangeButton} onDates={() => setDates(true)} />;
  const totals = (
    <>
      <div role="group" aria-label="Show only" className="grid grid-cols-[repeat(auto-fit,minmax(min(6.5rem,100%),1fr))] gap-2">
        {TILES.map((t, i) => {
          const n = tileCounts[i];
          const on = f.tile === t.key;
          return (
            <button key={t.key} type="button" aria-pressed={on} title={on ? 'Stop showing only these' : 'Show only these'} onClick={() => set({ ...f, tile: on ? null : t.key })}
              className={cn('flex min-h-16 min-w-0 flex-col items-start rounded-lg border p-3 text-left text-sm [overflow-wrap:anywhere] outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-sm:px-2', on ? 'bg-accent' : 'hover:bg-muted')}>
              <b data-num className={cn('text-xl font-semibold tabular-nums', t.key === 'failed' && n > 0 && 'text-mid')}>{n}</b>
              <span className={on ? undefined : 'text-muted-foreground'}>{t.label}</span>
            </button>
          );
        })}
      </div>
      {bars.length > 0 && (
        <div className="grid gap-1">
          <div role="img" aria-label={`Events per day, ${bars[0].day} to ${bars.at(-1)!.day}, busiest day: ${busiest}${bars.length <= 31 ? `. ${bars.map((b) => `${shortDate(`${b.day}T12:00:00`)}: ${b.n}`).join(', ')}` : ''}`} className={cn('flex items-end overflow-hidden', bars.length <= 90 && 'gap-0.5')}>
            {bars.map((b) => (
              <span key={b.day} title={`${shortDate(`${b.day}T12:00:00`)}: ${plural(b.n, 'event')}`} className="flex min-w-0 flex-1 flex-col justify-end">
                <i style={{ height: `${Math.round((b.n / busiest) * 48) + 2}px` }} className={cn('block rounded-t-sm', b.n ? 'bg-primary/70' : 'bg-border')} />
                {bars.length <= 7 && <span aria-hidden className="truncate pt-1 text-xs text-muted-foreground">{b.day === today ? 'Today' : dayFmt(b.day, { weekday: 'short' })}</span>}
              </span>
            ))}
          </div>
          <div className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
            {bars.length > 7 && <span>{shortDate(`${bars[0].day}T12:00:00`)}</span>}
            <span>Busiest day: {busiest}</span>
            {bars.length > 7 && <span>{shortDate(`${bars.at(-1)!.day}T12:00:00`)}</span>}
          </div>
        </div>
      )}
    </>
  );

  return (
    <div {...rootProps}>
      <div className="mx-auto grid max-w-[55rem] grid-cols-[minmax(0,1fr)] gap-4 p-4 md:px-6">
        {compact ? (
          <>
            <h2 ref={heading} tabIndex={-1} data-focus-home className="sr-only">Activity</h2>
            {find}
            <div className="flex flex-wrap items-center gap-2">
              <Button ref={toggle} variant="outline" className="h-auto min-h-11 whitespace-normal" aria-expanded={open} aria-controls="activity-filters" onClick={flip}>Filter and totals</Button>
              <span className="text-sm text-muted-foreground">{label}, {plural(list.length, 'event')}</span>
              {reset}
            </div>
            <div ref={panel} id="activity-filters" hidden={!open} className={open ? 'grid gap-4' : undefined}>
              <div className="flex flex-wrap gap-2">{pickers}</div>
              {totals}
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <div className="mr-auto flex flex-wrap items-baseline gap-x-3">
                <h2 ref={heading} tabIndex={-1} data-focus-home className="text-xl font-semibold outline-none">Activity</h2>
                <span className="text-sm text-muted-foreground">{plural(list.length, 'event')}</span>
              </div>
              {reset}
              {pickers}
            </div>
            {totals}
            {find}
          </>
        )}
        {!list.length && (
          <div className="grid justify-items-center gap-2 px-4 py-10 text-center">
            <h3 className="text-base font-semibold">Nothing here matches</h3>
            <p className="text-sm text-muted-foreground">No events match these filters {inRange}.</p>
            <Button variant="outline" className={h} onClick={() => set({ ...DEFAULT_FILTERS, group: f.group, preset: 'all', kinds: [...ACTIVITY_KINDS] })}>Show everything</Button>
          </div>
        )}
        {days.map(([d, rows]) => (
          <section key={d} aria-labelledby={`day-${d}`} className="mt-2">
            <h3 id={`day-${d}`} className="flex justify-between gap-3 text-base font-semibold"><span>{dayTitle(d, today)}</span><span className="text-muted-foreground tabular-nums">{perDay.get(d)}</span></h3>
            <ul className="mt-1">{rows.map((x) => <Line key={x.key} r={x} onOpen={openRow} byJob={false} focus={focus} />)}</ul>
          </section>
        ))}
        {jobShown.map(([id, rows], i) => {
          // ponytail: relies on the API's newest-first order (the first row is the latest); upgrade path: sort in withDays if the order ever varies.
          const move = byId.get(id)!.find((x) => MOVES.has(x.kind));
          const group = `${id}`;
          return (
            <Collapsible key={group} open={f.kept?.open?.[group] ?? i < 2} onOpenChange={(o) => keep({ open: { ...f.kept?.open, [group]: o } })} className="mt-2">
              <CollapsibleTrigger ref={(el) => { if (el && focus.current === jobFocusKey(id)) { focus.current = null; el.focus(); } }} className="group flex min-h-11 w-full flex-wrap items-center gap-x-2 text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                <ChevronDown aria-hidden className="size-4 shrink-0 transition-transform group-data-[state=closed]:-rotate-90" />
                <span className="grid min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className="text-base font-semibold">{id == null ? NO_JOB : rows[0].name}</span>
                  <span className="text-muted-foreground">Last activity {dateTime(rows[0].at)}{move ? ` · ${move.text}` : ''}</span>
                </span>
                <span aria-hidden className="flex gap-1 max-sm:hidden">
                  {KINDS.filter((k) => rows.some((r) => r.kind === k.kind)).map(({ kind, label: name }) => { const Icon = ICON[kind]; return <span key={kind} title={name}><Icon className="size-4 text-muted-foreground" /></span>; })}
                </span>
                <span className="text-muted-foreground">{plural(rows.length, 'event')}</span>
              </CollapsibleTrigger>
              <CollapsibleContent><JobRows rows={rows} onOpen={openRow} all={!!f.kept?.full?.[group]} onAll={() => keep({ full: { ...f.kept?.full, [group]: true } })} /></CollapsibleContent>
            </Collapsible>
          );
        })}
        {more > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" className={cn(h, 'whitespace-normal')} onClick={nextPage}>Show {Math.min(byJob ? JOB_PAGE : PAGE, more)} more{byJob ? ` ${more === 1 ? 'job' : 'jobs'}` : ''}</Button>
            <span className="text-sm text-muted-foreground">{more} left</span>
          </div>
        )}
      </div>
      {/* Outside the two layouts above: turning the screen keeps it. */}
      <DatesDialog open={dates} onClose={() => setDates(false)} f={f} set={set} today={today} back={() => (compact && !open ? toggle.current : rangeButton.current)} />
    </div>
  );
}
