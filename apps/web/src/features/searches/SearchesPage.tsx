import { useEffect, useRef, useState } from 'react';
import { copy, type SearchesData, type SearchRunView, type SearchView } from '@jh/shared';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import { ChevronLeftIcon, PencilIcon, PlusIcon, TriangleAlertIcon } from 'lucide-react';
import { toast } from '@/lib/messages';
import { Button } from '@/components/ui/button';
import { useRunSearch, useSearchRuns, useSearches } from '@/api/hooks';
import { useDrafts } from '@/lib/drafts';
import { dateTime, plural } from '@/lib/format';
import { useSplit } from '@/lib/resize';
import { afterGone, focusAfterUndo, focusLost } from '@/lib/return-focus';
import { useCompact } from '@/lib/use-compact';
import { useMounted } from '@/lib/use-mounted';
import { cn } from '@/lib/utils';
import { CATCH_UP, RunView, heading, stepLine } from './RunView';
import { MADE, SearchForm, draftKey, everyLabel } from './SearchForm';
import { RUN_DAYS, readRunDays, saveRunDays, type RunDays } from './runDays';
import { watchRuns } from './runNews';

const EMPTY = 'A search looks on job sites for you, as often as you choose. New jobs are read, scored and put in your Inbox.';
/** Outline buttons are white with a border, as in the prototype. */
const WHITE = '[&_[data-variant=outline]:not(:hover):not([aria-expanded=true])]:bg-card';
/** The row of the search shown, as a place for focus to land. */
const ROW = '[data-search-row][aria-current="true"]';
const WARN_TITLE = 'Adapter has failed 3 runs in a row; that board falls back to AI search';
const lines = (s: string) => s.split('\n').filter((l) => l.trim()).length;
const setupSummary = (s: SearchView) =>
  [s.queries.trim() ? `${lines(s.queries)} ${lines(s.queries) === 1 ? 'phrase' : 'phrases'}` : 'Built from your profile', s.sites.trim() ? plural(lines(s.sites), 'site') : 'whole web', everyLabel(s.everyHours), `up to ${s.cap} per run`].join(' · ');
/** A next time already passed: the search is due and starts on the next tick (or once a run or a pause ends). */
// ponytail: times read as "Nov 28, 7:00 AM", not the prototype's "Today 7:00 AM"; upgrade path: a relative-day formatter in lib/format.
const schedule = (s: SearchView) =>
  s.everyHours == null ? 'Off' : `${everyLabel(s.everyHours)}, ${!s.nextRunAt ? 'next soon' : Date.parse(s.nextRunAt) <= Date.now() ? 'due now' : `next ${dateTime(s.nextRunAt)}`}`;

/** Why Run now is off, or null when it can run: one run at a time across all searches, and none while Claude is paused. */
const blocked = (d: SearchesData) =>
  d.searches.some((s) => s.running) ? 'A run is going. One at a time.'
    : d.aiPaused ? `Waiting: Claude is paused (${copy.errorMessage(d.aiPaused.kind, { message: d.aiPaused.message }).replace(/\.$/, '')}).` : null;

/** A list that failed to load, or loaded as something other than a list. */
const LoadError = ({ what, onRetry, h }: { what: string; onRetry: () => void; h: string }) => (
  <p role="alert" className="px-4 py-3 text-sm text-destructive">Could not load {what}. <Button variant="outline" className={cn('ml-1', h)} onClick={onRetry}>Retry</Button></p>
);

/** What shows beside the list, or on a phone as a page over it (null: the list). `run` null: the newest. */
type At = { view: 'run' | 'edit' | 'new' | null; search: number | null; run: number | null };
// A phone's page stands on a history entry of its own, so the browser's Back leaves it. (The App writes its address into it.)
const marked = () => (window.history.state as { jhSearch?: At } | null)?.jhSearch;

/** The saved search and run shown, as the address names them. */
export type Found = { search: number | null; run: number | null };

/** `at`: what the address names, `onAt`: what shows now. `onPage`: a phone's page has the screen. `startNew`: open on a New search form. */
export function SearchesPage({ onOpen, at: linked, onAt, onPage, startNew, onStarted }: { onOpen: (id: number) => void; at?: Found; onAt?: (f: Found) => void; onPage?: (page: boolean) => void; startNew?: boolean; onStarted?: () => void }) {
  const qc = useQueryClient();
  useEffect(() => watchRuns(qc), [qc]);
  const compact = useCompact();
  const split = useSplit('list');
  const { data, isError, refetch } = useSearches();
  const [at, setAt] = useState<At>(() => marked() ?? { view: startNew ? 'new' : compact && linked?.run != null ? 'run' : null, search: linked?.search ?? null, run: linked?.run ?? null });
  const told = useRef<Found>(linked ?? { search: null, run: null });
  const differs = (f: Found) => f.search !== told.current.search || f.run !== told.current.run;
  // The page's own step back lands on an entry whose address was written before what it shows now.
  const own = useRef(false);
  const [landed, setLanded] = useState(0);
  const seen = useRef(0);
  // The address moved (Back, Forward): what it names shows.
  useEffect(() => {
    if (!linked || !differs(linked)) return;
    told.current = linked;
    if (!own.current) setAt((a) => ({ ...a, search: linked.search, run: linked.run }));
  }, [linked?.search, linked?.run]);
  // What shows moved: the address says so.
  useEffect(() => {
    if (seen.current !== landed) { seen.current = landed; own.current = false; }
    if (!differs(at)) return;
    told.current = { search: at.search, run: at.run };
    onAt?.(told.current);
  }, [at.search, at.run, landed]);
  const drafts = useDrafts<unknown>();
  // Drawn again as a save ends: what was typed is dropped then, and the row's "not saved" goes with it.
  useIsMutating({ mutationKey: ['form-save'] });
  const [undone, setUndone] = useState(0);
  // The run window (a saved setting) plus the days Load more added since; changing the setting or the search drops them.
  const [base, setBase] = useState<RunDays>(readRunDays);
  const [extra, setExtra] = useState(0);
  const days = base === null ? null : base + extra;
  const run = useRunSearch();
  const mounted = useMounted();
  // The run whose Try again started this one (null: Run now), so a refusal shows beside the button that was pressed.
  const [from, setFrom] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const backing = useRef(false);
  // Where focus goes once it shows: a selector inside the page.
  const [land, setLand] = useState<string | null>(startNew ? '[data-land="page"]' : null);
  useEffect(() => { if (startNew) onStarted?.(); }, [startNew]);
  // An edit or run page whose search is gone is the list.
  const gone = (at.view === 'edit' || at.view === 'run') && !data?.searches?.some?.((s) => s.id === at.search);
  const page = compact && at.view !== null && !gone;
  useEffect(() => { onPage?.(page); }, [page]);
  useEffect(() => () => onPage?.(false), []);
  useEffect(() => {
    const find = (q: string) => root.current?.querySelector<HTMLElement>(q);
    // The row to land on can be gone with the last search: New search, in the empty state.
    const el = land ? (find(land) ?? (land === ROW && !find('[data-search-row]') ? find('[data-land="new"]') : null)) : null;
    if (!el) return;
    el.focus();
    setLand(null);
  });
  const now = useRef(at);
  now.current = at;
  const phone = useRef(compact);
  phone.current = compact;
  const shownRef = useRef<number>(undefined);
  // The phone's page keeps its entry true: one is made when a page shows without it (the screen turned), and a reload reads what shows now.
  useEffect(() => {
    if (!compact || !at.view || backing.current) return;
    const state = window.history.state as { n?: number } | null;
    if (marked()) return window.history.replaceState({ ...state, jhSearch: at }, '');
    // The entry left under the page is the list's: a link's run goes off it, or Back would show the list at the run's address.
    const href = window.location.href, under = new URL(href);
    if (under.searchParams.has('srun')) { under.searchParams.delete('srun'); window.history.replaceState(state, '', under); }
    window.history.pushState({ ...state, n: (state?.n ?? 0) + 1, jhSearch: at }, '', href);
  }, [compact, at]);
  useEffect(() => {
    const pop = () => {
      backing.current = false;
      // Once every listener has had this: the browser draws between them, and the App may not have said the new address yet.
      if (own.current) setTimeout(() => setLanded((n) => n + 1));
      const was = now.current, to = marked();
      if (to) return setAt(to);
      // Wide, no page stands on an entry: what shows follows the address. A step that leaves the pick alone (the Add jobs box closing) keeps it.
      if (!phone.current) return;
      // Over what is set, not what was drawn: a Save's own Back can land before React has drawn the saved search.
      setAt((now) => (now.view ? { ...now, view: null, run: null } : now));
      if (!was.view) return;
      setLand((l) => l ?? (was.view === 'edit' ? '[data-land="edit"]' : was.view === 'new' ? '[data-land="new"]' : was.run === null ? '[data-run]' : `[data-run="${was.run}"]`));
    };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  // A link (or fewer days) can name what this page cannot show: it is said here, and the address names what does show.
  const [missing, setMissing] = useState<Missing | null>(null);
  const started = useRef<number | null>(null);
  const { data: read, isFetching } = useSearches();
  useEffect(() => {
    if (isFetching || at.search === null || !Array.isArray(read?.searches) || read.searches.some((s) => s.id === at.search)) return;
    setMissing({ what: 'search' });
    setAt((a) => ({ view: a.view === 'new' ? 'new' : null, search: null, run: null }));
  }, [at.search, isFetching, read]);
  // The run "Show all runs" brings: its heading takes focus once it is the one drawn.
  const [arrive, setArrive] = useState<number | null>(null);
  const gotRun = (id: number) => { setMissing({ what: 'run', id, days }); setAt((a) => (a.run === id ? { ...a, run: null } : a)); };
  const h = compact ? 'h-11' : 'h-9';

  // Shown only as a list; a failure, or a 200 that is not one (null included), is the error (a later failed poll keeps the list shown).
  if (!Array.isArray(data?.searches)) return data !== undefined || isError ? <div ref={root}><LoadError h={h} what="your searches" onRetry={() => void refetch()} /></div> : null;
  const searches = data.searches;
  const found = searches.find((s) => s.id === at.search);
  const sel = found ?? searches[0];
  // An edit or run page is its own search's: with that one gone it is the list, never another search's page.
  const view = (at.view === 'edit' || at.view === 'run') && !found ? null : at.view;
  shownRef.current = sel?.id;
  const reason = blocked(data);
  const running = (run.isPending && run.variables === sel?.id) || !!sel?.running;

  const open = (next: At) => {
    setMissing(null);
    if (compact) {
      const state = { n: ((window.history.state as { n?: number } | null)?.n ?? 0) + (marked() ? 0 : 1), jhSearch: next };
      window.history[marked() ? 'replaceState' : 'pushState'](state, '');
      setLand('[data-land="page"]');
    }
    setAt(next);
  };
  /** Out of the form or the phone's page, to the list. */
  const shut = (search: number | null, focus: string) => {
    setAt({ view: null, search, run: null });
    setLand(focus);
    if (marked() && !backing.current) { backing.current = true; own.current = true; window.history.back(); }
  };
  const pick = (id: number) => { setMissing(null); if (id !== sel?.id) { setExtra(0); if (!run.isPending) run.reset(); } setAt({ view: null, search: id, run: null }); };
  const start = (runId: number | null, button: HTMLElement) => {
    if (!sel || run.isPending || reason) return;
    const s = sel;
    setFrom(runId);
    // Try again is pressed inside the run it names: that one stays shown until the answer.
    const was = runId ?? at.run;
    if (runId !== null) setAt((a) => ({ ...a, search: s.id, run: runId }));
    run.mutateAsync(s.id).then((res) => {
      // The run now going is the one to watch, unless the person has picked another meanwhile.
      started.current = (res as { runId?: number } | null)?.runId ?? null;
      setAt((a) => (a.run === was && (a.search ?? s.id) === s.id ? { ...a, run: (res as { runId?: number } | null)?.runId ?? null } : a));
      if (runId !== null) afterGone(() => !button.isConnected, () => root.current?.querySelector<HTMLElement>('[data-land="page"]')?.focus(), () => false, () => focusLost(null));
    }, (e: Error) => {
      // Beside the button while it is still there for this search; else said with the search's name.
      if (mounted.current && button.isConnected && shownRef.current === s.id) return;
      toast.error(`The search "${s.name}" did not start. ${e.message}`);
      run.reset();
    });
  };
  const cancel = (id: number | null, kept: unknown) => {
    shut(at.search, id === null ? '[data-land="new"]' : '[data-land="edit"]');
    if (!kept) return;
    const search = id ?? sel?.id ?? null;
    toast('Dropped your changes', { undo: { said: 'Brought back your changes', failed: "Couldn't bring back your changes.", run: async () => {
      // Never over text typed since.
      if (!drafts.has(draftKey(id))) drafts.set(draftKey(id), kept);
      // Pressed on another page: the text waits there, and no history entry is made for a page not shown.
      if (!mounted.current) return;
      setUndone((n) => n + 1);
      open({ view: id === null ? 'new' : 'edit', search, run: null });
      focusAfterUndo(() => root.current?.querySelector<HTMLElement>('[data-land="page"]') ?? null, Promise.resolve());
    } } });
  };
  // A save or a delete that lands moves the page only while its form is still the one shown.
  const onForm = (id: number | null) => mounted.current && (id === null ? now.current.view === 'new' : now.current.view === 'edit' && (now.current.search ?? sel?.id) === id);
  const unsent = view !== 'new' && !!drafts.get(draftKey(null)) && (
    <button type="button" onClick={() => open({ view: 'new', search: sel?.id ?? null, run: null })} className="w-full border-b px-4 py-2.5 text-left text-sm text-mid hover:bg-muted">New search, not saved</button>
  );

  const newSearch = <Button data-land="new" variant={searches.length ? 'outline' : 'default'} className={h} onClick={() => open({ view: 'new', search: sel?.id ?? null, run: null })}><PlusIcon aria-hidden />New search</Button>;
  const form = (view === 'new' || view === 'edit') && (
    <SearchForm key={`${view}-${view === 'edit' ? sel.id : ''}-${undone}`} search={view === 'edit' ? sel : null} compact={compact}
      onClosed={() => shut(view === 'new' ? ((drafts.get(MADE) as number | undefined) ?? at.search) : sel.id, ROW)}
      onCancel={(kept) => cancel(view === 'edit' ? sel.id : null, kept)}
      onDeleted={(id, name) => { if (onForm(id)) shut(null, ROW); else toast(`Deleted ${name}`); }} />
  );

  if (!searches.length && view !== 'new') {
    return (
      <div ref={root} className={cn('grid min-h-full content-start justify-items-center gap-3 bg-card px-4 py-16 text-center', WHITE)}>
        <h2 tabIndex={-1} data-focus-home className={heading}>No searches yet</h2>
        <p className="max-w-md text-sm text-muted-foreground">{EMPTY}</p>
        {newSearch}
        {unsent}
      </div>
    );
  }

  const watch = sel && at.run !== null && at.run !== started.current && <Watch key={`${sel.id}-${at.run}`} search={sel} days={days} run={at.run} onMissing={gotRun} />;
  const note = missing && (
    <div role="status" className="flex flex-wrap items-center gap-2 border-b bg-new-soft px-4 py-2 text-sm">
      <span>{missing.what === 'search' ? 'That search is not here any more.' : missing.days === null ? 'That run is not here any more.' : `That run is not in the last ${missing.days} days.`}</span>
      {missing.what === 'run' && missing.days !== null && (
        <Button variant="outline" className={h} onClick={() => { const id = missing.id; setMissing(null); setBase(null); setExtra(0); setAt((a) => ({ ...a, view: compact ? 'run' : a.view, run: id })); setArrive(id); }}>Show all runs</Button>
      )}
    </div>
  );

  const list = (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b p-4">
        <h2 tabIndex={-1} data-focus-home className="grow text-xl font-semibold outline-none">{compact ? 'Your searches' : 'Searches'}</h2>
        {newSearch}
      </div>
      {unsent}
      {compact && note}
      <ul aria-label="Saved searches">
        {searches.map((s) => (
          <li key={s.id}>
            <button type="button" data-search-row aria-current={s === sel && view !== 'new' ? 'true' : undefined} onClick={() => pick(s.id)}
              className={cn('grid w-full min-w-0 gap-0.5 border-b px-4 py-2.5 text-left text-sm [overflow-wrap:anywhere]', s === sel && view !== 'new' ? 'bg-accent' : 'hover:bg-muted')}>
              <span className="font-semibold">{s.name}</span>
              <span className="text-muted-foreground">{schedule(s)}</span>
              <span className={s.last?.state === 'failed' && !s.running ? 'text-mid' : 'text-muted-foreground'}>
                {s.running ? 'Searching now' : !s.last ? 'Never run' : s.last.state === 'failed' ? `Last run failed, ${dateTime(s.last.at)}` : `Last run ${dateTime(s.last.at)}: ${s.last.added} added`}
              </span>
              {s.adapters.filter((a) => a.warning).map((a) => <span key={a.domain} className="text-mid" title={WARN_TITLE}>{a.domain} is not working</span>)}
              {!!drafts.get(draftKey(s.id)) && !(view === 'edit' && s === sel) && <span className="text-mid">Changes not saved. Press Edit.</span>}
            </button>
          </li>
        ))}
      </ul>
      {sel && (
        <>
          <div className="grid gap-2 border-b px-4 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button variant={form ? 'outline' : 'default'} className={h} aria-disabled={running || !!reason || undefined} onClick={(e) => start(null, e.currentTarget)}>{running ? 'Searching...' : 'Run now'}</Button>
              <Button data-land="edit" variant="outline" className={h} aria-expanded={compact ? undefined : view === 'edit'} onClick={() => { open({ view: 'edit', search: sel.id, run: at.run }); if (!compact) setLand('[data-land="page"]'); }}><PencilIcon aria-hidden />Edit</Button>
            </div>
            {reason && <p className="text-xs text-muted-foreground">{reason}</p>}
            {run.error && from === null && <p role="alert" className="text-sm text-destructive">{run.error.message}</p>}
          </div>
          <Runs key={sel.id} search={sel} days={days} base={base} compact={compact} shown={form ? undefined : at.run} root={root}
            onDays={(v) => { setBase(v); setExtra(0); saveRunDays(v); }} onMore={() => setExtra((x) => x + 7)}
            onPick={(id) => open({ view: 'run', search: sel.id, run: id })} />
        </>
      )}
    </>
  );
  const pane = form || (sel && (
    <Shown key={sel.id} search={sel} days={days} compact={compact} picked={at.run} canRun={!reason} pending={run.isPending} from={from} runError={run.error?.message} onRun={start} onOpen={onOpen}
      onPin={(id) => setAt((a) => (a.run === null ? { ...a, search: sel.id, run: id } : a))} arrive={arrive} onArrived={() => setArrive(null)} />
  ));

  if (compact) {
    return (
      <div ref={root} className={cn('min-h-full bg-card', WHITE)}>
        {page ? (
          <>
            <div className="border-b px-1 py-1"><Button data-free="" variant="ghost" className="h-11" onClick={() => shut(at.search, view === 'edit' ? '[data-land="edit"]' : view === 'new' ? '[data-land="new"]' : at.run === null ? '[data-run]' : `[data-run="${at.run}"]`)}><ChevronLeftIcon aria-hidden />Searches</Button></div>
            {note}
            {pane}
          </>
        ) : list}
        {watch}
      </div>
    );
  }
  return (
    <div ref={(el) => { root.current = el; split.row(el); }} className={cn('flex h-full min-h-0', WHITE)}>
      <aside aria-label="Searches" style={{ width: split.width }} className="min-h-0 shrink-0 overflow-auto border-r bg-card">{list}</aside>
      <div {...split.handle} className="relative z-20 -mx-1.5 w-3 shrink-0 cursor-col-resize touch-none bg-clip-content px-[5px] outline-none after:absolute after:top-1/2 after:left-[3px] after:h-9 after:w-1.5 after:-translate-y-1/2 after:rounded-full after:border after:bg-card hover:bg-primary hover:after:bg-primary focus-visible:bg-primary focus-visible:after:bg-primary" />
      <section aria-label="Search details" className="min-h-0 min-w-0 flex-1 overflow-auto bg-card">{note}{pane}</section>
      {watch}
    </div>
  );
}

/** The runs of one search; keyed by the search, so none of another's shows while its own load. */
const useRuns = (s: SearchView, days: number | null) => {
  const q = useSearchRuns(s.id, s.running, days);
  return { ...q, list: Array.isArray(q.data?.runs) ? q.data : undefined };
};
const none = (olderCount: number, days: number | null) => (olderCount > 0 && days !== null ? `No runs in the last ${days} days.` : 'No runs yet. Run now, or wait for the schedule.');

type Missing = { what: 'search' } | { what: 'run'; id: number; days: number | null };

/** Says when the run named is not among those its search shows, once the read of them has settled. */
function Watch({ search: s, days, run, onMissing }: { search: SearchView; days: number | null; run: number; onMissing: (id: number) => void }) {
  const { list, isFetching, isPlaceholderData } = useRuns(s, days);
  const gone = !!list && !isFetching && !isPlaceholderData && !list.runs.some((r) => r.id === run);
  useEffect(() => { if (gone) onMissing(run); }, [gone]);
  return null;
}

function Runs({ search: s, days, base, compact, shown, root, onDays, onMore, onPick }: { search: SearchView; days: number | null; base: RunDays; compact: boolean; shown: number | null | undefined; root: React.RefObject<HTMLDivElement | null>; onDays: (v: RunDays) => void; onMore: () => void; onPick: (id: number) => void }) {
  const { list, data, isError, isPlaceholderData, refetch } = useRuns(s, days);
  const h = compact ? 'h-11' : 'h-9';
  const current = compact || shown === undefined ? undefined : (list?.runs.find((r) => r.id === shown) ?? list?.runs[0])?.id;
  // The last page of older runs takes its button with it, and a refused one takes the whole list: focus waits for the answer, however slow.
  const pressed = useRef<HTMLElement | null>(null);
  const section = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const button = pressed.current;
    if (!button || isPlaceholderData) return;
    pressed.current = null;
    if (button.isConnected || !focusLost(null)) return;
    (list ? [...(root.current?.querySelectorAll<HTMLElement>('[data-run]') ?? [])].at(-1) : section.current?.querySelector<HTMLElement>('[role="alert"] button'))?.focus();
  });
  const more = (button: HTMLElement) => {
    if (isPlaceholderData) return;
    pressed.current = button;
    onMore();
  };
  return (
    <div ref={section}>
      <p className="px-4 pt-2 text-xs text-muted-foreground">{setupSummary(s)}</p>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
        <h3 className="text-sm font-semibold">Runs</h3>
        <label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">Show runs from
          <select value={base ?? 'all'} onChange={(e) => onDays(e.target.value === 'all' ? null : (Number(e.target.value) as RunDays))}
            className={cn('rounded-lg border border-input bg-background px-2 text-foreground', h, compact ? 'text-base' : 'text-sm')}>
            {RUN_DAYS.map((d) => <option key={d} value={d}>the last {d} days</option>)}
            <option value="all">all time</option>
          </select>
        </label>
      </div>
      {!list ? (data !== undefined || isError) && <LoadError h={h} what="the runs" onRetry={() => void refetch()} />
        : list.runs.length === 0 && compact && <p className="px-4 py-3 text-sm text-muted-foreground">{none(list.olderCount, days)}</p>}
      <ul aria-label="Runs">
        {list?.runs.map((r) => <li key={r.id}><RunRow run={r} current={r.id === current} onPick={() => onPick(r.id)} /></li>)}
      </ul>
      {list && list.olderCount > 0 && <div className="px-4 py-3"><Button variant="outline" className={cn(h, 'whitespace-normal')} aria-disabled={isPlaceholderData || undefined} onClick={(e) => more(e.currentTarget)}>Load more ({plural(list.olderCount, 'older run')})</Button></div>}
    </div>
  );
}

function RunRow({ run: r, current, onPick }: { run: SearchRunView; current: boolean; onPick: () => void }) {
  const line = r.state === 'failed' ? 'Failed' : r.state === 'running' ? stepLine(r.phase) : `${r.added ? plural(r.added, 'new job') : 'Nothing new'}, ${plural(r.found, 'link')} found`;
  return (
    <button type="button" data-run={r.id} aria-current={current ? 'true' : undefined} onClick={onPick}
      className={cn('flex w-full min-w-0 items-start gap-3 border-b px-4 py-2.5 text-left text-sm', current ? 'bg-accent' : 'hover:bg-muted')}>
      <span aria-hidden className={cn('flex min-w-10 shrink-0 justify-center font-semibold tabular-nums', !r.added && 'text-muted-foreground')}>
        {r.state === 'failed' ? <TriangleAlertIcon className="size-4 text-mid" /> : r.state === 'running' ? '...' : `+${r.added}`}
      </span>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="block font-semibold">{dateTime(r.startedAt)}</span>
        <span className="block text-muted-foreground">{line}</span>
        {r.trigger === 'catch_up' && <span className="block text-xs text-muted-foreground">{CATCH_UP}</span>}
      </span>
    </button>
  );
}

function Shown({ search: s, days, compact, picked, canRun, pending, from, runError, onRun, onOpen, onPin, arrive, onArrived }: { search: SearchView; days: number | null; compact: boolean; picked: number | null; canRun: boolean; pending: boolean; from: number | null; runError?: string; onRun: (runId: number, button: HTMLElement) => void; onOpen: (id: number) => void; onPin: (id: number) => void; arrive: number | null; onArrived: () => void }) {
  const { list, data, isError, refetch } = useRuns(s, days);
  const r = list?.runs.find((x) => x.id === picked) ?? list?.runs[0];
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (arrive === null || r?.id !== arrive) return;
    box.current?.querySelector<HTMLElement>('[data-land="page"]')?.focus();
    onArrived();
  });
  if (!r) {
    // On a phone the list says this itself.
    if (!list) return compact && (data !== undefined || isError) ? <LoadError h="h-11" what="the runs" onRetry={() => void refetch()} /> : null;
    return (
      <div className="mx-auto grid max-w-md justify-items-center gap-2 px-4 py-16 text-center">
        <h2 data-land="page" tabIndex={-1} className={heading}>{s.name}</h2>
        <p className="text-sm text-muted-foreground">{none(list.olderCount, days)}</p>
      </div>
    );
  }
  // The newest run from before board adapters (runs come newest first): only that one gets the note.
  const legacy = list?.runs.find((x) => x.adapters === null)?.id === r.id;
  // The first press or key in the run makes it the one being read: a newer run does not take its place.
  return (
    <div ref={box} onPointerDownCapture={() => onPin(r.id)} onKeyDownCapture={() => onPin(r.id)}>
      <RunView key={r.id} run={r} searchId={s.id} compact={compact} legacy={legacy} canRun={canRun} pending={pending}
        onRun={(b) => onRun(r.id, b)} runError={from === r.id ? runError : undefined} onOpen={onOpen} />
    </div>
  );
}
