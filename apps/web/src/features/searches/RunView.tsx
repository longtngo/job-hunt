import { useEffect, useRef, useState } from 'react';
import { copy, endedWord, type AdapterEntry, type FoldedLink, type JobSummary, type SearchHitView, type SearchRunView } from '@jh/shared';
import { ChevronDownIcon, ChevronRightIcon, PlusIcon, TriangleAlertIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAddHit, useJobs, useOnce, useRunHits } from '@/api/hooks';
import { columnLabel } from '@/features/shared/MetaLine';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { dateTime, linkLabel, plural } from '@/lib/format';
import { cn } from '@/lib/utils';
import { PLACE_NAMES } from '@/lib/lists';

const PAGE = 12;
/** "a, b and c". */
const listed = (x: string[]) => (x.length < 2 ? x.join('') : `${x.slice(0, -1).join(', ')} and ${x.at(-1)}`);
export const CATCH_UP = 'Missed while the app was closed, ran at start';
const ESTIMATE = 'Research and scoring: about $0.80 per added job.';
const STEPS = [['searching', 'Searching the web'], ['filtering', 'Filtering links'], ['adding', 'Adding new jobs']] as const;
export const stepLine = (phase: SearchRunView['phase']) => {
  const at = STEPS.findIndex(([k]) => k === phase);
  return at < 0 ? 'Searching now' : `Step ${at + 1} of 3: ${STEPS[at][1].toLowerCase()}`;
};
const took = (r: SearchRunView) => {
  const s = Math.max(0, Math.round((Date.parse(r.finishedAt ?? r.startedAt) - Date.parse(r.startedAt)) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};
export const heading = 'text-xl font-semibold outline-none [overflow-wrap:anywhere]';
const sub = 'text-sm font-semibold outline-none';
const warn = 'flex gap-2 rounded-lg bg-mid-soft p-3 text-sm';

/** Why a board was not searched directly, in words a person can use (the raw reason is in the server's log). Every outcome but ok, known
 * or not, fell back to the AI search. */
const why = (e: AdapterEntry) => {
  switch (e.outcome) {
    case 'lane-busy': return 'not searched: the app was busy';
    case 'stale': return 'not searched: its list of jobs is out of date';
    case 'window-overflow': return 'not searched: past the limit of the site';
    case 'no-session': return 'not searched: no login';
    case 'budget-exhausted': return 'not searched: it took too long';
    default: return 'could not be searched';
  }
};

/** The hits under the reason they were skipped, in first-seen order; a host check's own words name its group. */
function skippedGroups(hits: SearchHitView[]) {
  const m = new Map<string, SearchHitView[]>();
  for (const h of hits) {
    if (h.verdict === 'added') continue;
    const k = h.verdict === 'over_cap' ? 'Over the cap' : h.reason === 'not_a_post' || !h.reason ? h.text : copy.search.reason(h.reason, null);
    m.set(k, [...(m.get(k) ?? []), h]);
  }
  return [...m];
}

export interface RunViewProps {
  run: SearchRunView; searchId: number; compact: boolean;
  /** This run predates board adapters and is the newest such run, so it gets the one note about it. */
  legacy: boolean;
  /** False while another run goes or Claude is paused: Try again is off for the same reason Run now is. */
  canRun: boolean; pending: boolean; onRun: (button: HTMLElement) => void; runError?: string;
  onOpen: (id: number) => void;
}

/** One run: what it added, what it skipped and why, and where it looked. */
export function RunView({ run, searchId, compact, legacy, canRun, pending, onRun, runError, onOpen }: RunViewProps) {
  const skipped = run.counts.dropped + run.counts.overCap;
  const bad = run.adapters?.filter((e) => e.outcome !== 'ok') ?? [];
  const skippedRef = useRef<HTMLHeadingElement>(null);
  return (
    <div className="mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)] content-start gap-4 p-4 md:px-8 md:py-6">
      <div className="grid gap-1">
        <h2 data-land="page" tabIndex={-1} className={heading}>{dateTime(run.startedAt)}</h2>
        {run.trigger === 'catch_up' && <p className="text-xs text-muted-foreground">{CATCH_UP}</p>}
        {run.state === 'done' && (
          <>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
              <b>{plural(run.added, 'new job')}</b>
              {skipped > 0 ? <Button variant="link" className={cn('px-0', compact ? 'h-11' : 'h-9')} onClick={() => { skippedRef.current?.scrollIntoView({ block: 'start' }); skippedRef.current?.focus({ preventScroll: true }); }}>{plural(skipped, 'link')} skipped</Button> : <span>Nothing skipped</span>}
              <span className="text-muted-foreground tabular-nums">{plural(run.found, 'link')} found, {took(run)}{run.costUsd == null ? '' : `, $${run.costUsd.toFixed(2)} to search`}</span>
            </div>
            <p className="text-xs text-muted-foreground">{ESTIMATE}</p>
          </>
        )}
      </div>
      {run.state === 'running' ? <Steps phase={run.phase} />
        : run.state === 'failed' ? (
          <div className={cn(warn, 'flex-wrap items-center')}>
            <TriangleAlertIcon className="size-4 shrink-0 text-mid" aria-hidden />
            <span className="min-w-0 flex-1 basis-48 break-words"><b>This run failed.</b> {run.error}</span>
            <Button variant="outline" className={compact ? 'h-11' : 'h-9'} disabled={pending || !canRun} onClick={(e) => onRun(e.currentTarget)}>Try again</Button>
            {runError && <p role="alert" className="basis-full text-destructive">{runError}</p>}
          </div>
        ) : (
          <>
            {run.note && <p className="text-sm text-muted-foreground">{run.note}</p>}
            {run.added === 0 && <p className="text-sm">Nothing new this time.</p>}
            {bad.length > 0 && (
              <p className={warn}>
                <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-mid" aria-hidden />
                <span className="min-w-0 break-words">{listed(bad.map((e) => e.domain))} could not be searched directly, so the AI searched {bad.length > 1 ? 'them' : 'it'} instead.{bad.some((e) => e.outcome === 'no-session') && ' Check the login in Settings.'}</span>
              </p>
            )}
            <Hits run={run} searchId={searchId} compact={compact} onOpen={onOpen} skippedRef={skippedRef} />
            {run.adapters !== null && <Looked run={run} entries={run.adapters} />}
            {legacy && <p className="text-xs text-muted-foreground">Run from {dateTime(run.startedAt)}, before board adapters.</p>}
          </>
        )}
    </div>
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

function Looked({ run, entries }: { run: SearchRunView; entries: AdapterEntry[] }) {
  // The AI's own share: what the run found minus what the adapters found, clamped at 0 (an adapter can report more than the run kept).
  const aiFound = Math.max(0, run.found - entries.reduce((n, e) => n + e.found, 0));
  return (
    <section className="mt-2 grid gap-2">
      <h3 className={sub}>Where it looked</h3>
      <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-6 gap-y-2 text-sm break-words">
        {entries.map((e) => (
          <div key={e.domain} className="contents">
            <dt className="text-muted-foreground">{e.domain}</dt>
            <dd>{e.outcome === 'ok' ? plural(e.found, 'link') : `${why(e)}. Searched by the AI instead.`}</dd>
          </div>
        ))}
        <dt className="text-muted-foreground">Other sites</dt>
        <dd>{run.aiSkipped ? 'not searched: every selected site was searched directly' : `${plural(aiFound, 'link')}, by the AI`}</dd>
      </dl>
    </section>
  );
}

/** "Staff Engineer" at Acme, as one line. */
const named = (h: SearchHitView) => (h.company ? <><b>{h.company}</b> {h.title}</> : h.title);

/** The job name an 'in_app' row's reason text names, or '' when the row is not in_app, has no job, or its text names none: the words before the name are the shared copy's own, so the sentence is not rebuilt here. */
const inAppName = (x: SearchHitView) => {
  const p = copy.search.reason('in_app', null);
  return x.reason === 'in_app' && x.jobId != null && x.text.startsWith(p) ? x.text.slice(p.length).replace(/^:\s*/, '') : '';
};

function Hits({ run, searchId, compact, onOpen, skippedRef }: { run: SearchRunView; searchId: number; compact: boolean; onOpen: (id: number) => void; skippedRef: React.Ref<HTMLHeadingElement> }) {
  const { data, isError, refetch } = useRunHits(searchId, run.id, true);
  const list = useJobs().data;
  const jobs = list?.jobs;
  const add = useAddHit();
  const { once, pending } = useOnce(); // each row is busy until its own answer
  const [open, setOpen] = useState<string[]>([]);
  // Focus goes to the Open that replaces Add anyway. It shows once the refetched rows render, which can be after the save settles.
  const opens = useRef(new Map<number, HTMLButtonElement>());
  const [added, setAdded] = useState<number | null>(null);
  useEffect(() => {
    const el = added === null ? undefined : opens.current.get(added);
    if (!el) return;
    const a = document.activeElement;
    if (!a || a === document.body || el.closest('li')?.contains(a)) el.focus();
    setAdded(null);
  }, [added, data]);
  const h = compact ? 'h-11' : 'h-9';
  if (!data) {
    // A later failed poll keeps the rows already shown: the error is for a run with nothing to show.
    return isError ? (
      <p role="alert" className="text-sm text-destructive">Could not load the links. <Button variant="outline" className={cn('ml-1', h)} onClick={() => void refetch()}>Retry</Button></p>
    ) : null;
  }
  const addedHits = data.filter((x) => x.verdict === 'added');
  const groups = skippedGroups(data);
  return (
    <>
      {addedHits.length > 0 && (
        <section className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-1">
          <h3 className={sub}>Added by this run</h3>
          <Paged items={addedHits} compact={compact} row={(x) => <Added hit={x} job={jobs?.find((j) => j.id === x.jobId)} folded={list?.folded?.find((f) => f.jobId === x.jobId)} onOpen={onOpen} />} />
        </section>
      )}
      {groups.length > 0 && (
        <section className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-1">
          <h3 ref={skippedRef} tabIndex={-1} className={sub}>Skipped</h3>
          {groups.map(([reason, hits]) => {
            const shown = open.includes(reason);
            return (
              <div key={reason} className="border-b">
                <button type="button" aria-expanded={shown} onClick={() => setOpen(shown ? open.filter((r) => r !== reason) : [...open, reason])} className={cn('flex w-full items-center gap-2 py-2 text-left text-sm hover:bg-muted', compact ? 'min-h-11' : 'min-h-9')}>
                  {shown ? <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden /> : <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
                  <span className="min-w-0 flex-1 break-words">{reason}</span>
                  <span className="text-muted-foreground tabular-nums">{hits.length}</span>
                </button>
                {shown && (
                  <div className="pl-6">
                    <Paged items={hits} compact={compact} row={(x) => {
                      const inApp = inAppName(x);
                      return (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                          <div className="min-w-0 flex-1 basis-56 text-sm">
                            <a href={x.url} target="_blank" rel="noreferrer noopener" className={cn('break-words underline-offset-4 hover:underline', compact && 'block min-h-11 content-center')}>{named(x)}<span className="sr-only"> (opens in new tab)</span></a>
                            <div className="truncate text-xs text-muted-foreground" title={x.url}>{linkLabel(x.url)}</div>
                            <div className="text-xs break-words text-muted-foreground">
                              {inApp ? <>{copy.search.reason('in_app', null)}: <Button variant="link" className={cn('h-auto max-w-full shrink justify-start p-0 text-left align-baseline text-xs break-words whitespace-normal underline', compact && 'min-h-11')} onClick={() => onOpen(x.jobId as number)}>{inApp}</Button></> : x.text}
                            </div>
                          </div>
                          {x.jobId != null && !inApp && <Button ref={(el) => { if (el) opens.current.set(x.id, el); else opens.current.delete(x.id); }} variant="outline" className={h} aria-label={`Open ${x.company ?? x.title}`} onClick={() => x.jobId != null && onOpen(x.jobId)}>Open</Button>}
                          {x.canAdd && <Button variant="outline" className={cn('size-9', compact && 'size-11')} title="Add anyway" aria-label={`Add anyway: ${x.company ?? x.title}`} disabled={pending(String(x.id))} onClick={() => once(String(x.id), () => add.mutateAsync(x.id).then(() => setAdded(x.id)))}><PlusIcon aria-hidden /></Button>}
                        </div>
                      );
                    }} />
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}

/** The first rows, then the rest; focus follows to the first one revealed. */
function Paged({ items, compact, row }: { items: SearchHitView[]; compact: boolean; row: (h: SearchHitView) => React.ReactNode }) {
  const [more, setMore] = useState(false);
  const firstNew = useRef<HTMLLIElement>(null);
  useEffect(() => { if (more) firstNew.current?.focus(); }, [more]);
  const rest = more ? 0 : items.length - PAGE;
  return (
    <>
      <ul className="divide-y">
        {items.slice(0, more ? undefined : PAGE).map((h, i) => <li key={h.id} ref={i === PAGE ? firstNew : undefined} tabIndex={i === PAGE ? -1 : undefined} className="outline-none">{row(h)}</li>)}
      </ul>
      {rest > 0 && <Button variant="outline" className={cn('my-2', compact ? 'h-11' : 'h-9')} onClick={() => setMore(true)}>Show {rest} more</Button>}
    </>
  );
}

/** A job this run added, with what the app knows about it now. */
function Added({ hit, job: j, folded, onOpen }: { hit: SearchHitView; job?: JobSummary; /** Folded into a job you have (backlog 289): in Filtered while it waits. */ folded?: FoldedLink; onOpen: (id: number) => void }) {
  const now = !j ? (folded ? (folded.waiting ? PLACE_NAMES.filtered : copy.folded.anotherPost) : '') : j.status === 'done' ? endedWord(j.ended) : columnLabel(j.status);
  // The API sends copy.notListed for a read post that gives none; an unread job has null.
  const missing = (v: string | null) => v == null || v === copy.notListed;
  const facts = j ? [missing(j.salaryShort) ? 'Pay not listed' : j.salaryShort, missing(j.location) ? (j.workMode ?? copy.locationNotListed) : j.location].join(', ') : linkLabel(hit.url);
  const body = (
    <>
      <ScoreTile className="h-6 w-10 shrink-0 rounded text-sm" score={j?.score ?? null} ingest={j?.matching} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm" title={hit.company ? `${hit.company} ${hit.title}` : hit.title}>{named(hit)}</span>
        <span className="block truncate text-xs text-muted-foreground" title={facts}>{facts}{now && now !== 'Inbox' ? `. Now: ${now}` : ''}</span>
      </span>
    </>
  );
  return hit.jobId == null ? <div className="flex items-center gap-3 py-2">{body}</div> : (
    <button type="button" onClick={() => onOpen(hit.jobId as number)} className="flex min-h-11 w-full items-center gap-3 py-2 text-left hover:bg-muted">
      {body}<ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );
}
