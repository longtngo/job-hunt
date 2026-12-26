import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { APPLY_SLOT_STATES, applyCopy, localDay, needsYouOf, noUsableApply, type ApplyRunView, type ApplyState, type JobsData } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/api/client';
import { PLACE_NAMES, placeOf } from '@/lib/lists';
import { toast } from '@/lib/messages';
import { useApply, useApplyAction, useApplyEnabled, useOnce, usePauseQueue, useRunNext, useStop } from '@/api/hooks';
import { useCompact } from '@/lib/use-compact';
import { TOUCH } from './ApplyPanel';
import { focusFor, spent, unspent, useGuard } from './press';
import { clock, dateTime, shortDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ScoreTile } from '@/features/shared/ScoreTile';

const PILL: Record<ApplyState, [label: string, tone: 'wait' | 'done' | 'bad' | 'plain']> = {
  queued: [applyCopy.pill.notStarted, 'plain'], starting: [applyCopy.pill.starting, 'plain'], running: [applyCopy.pill.agent, 'plain'],
  submitting: [applyCopy.pill.agent, 'plain'], waiting: [applyCopy.pill.wait, 'wait'], review: [applyCopy.pill.review, 'wait'],
  confirm: [applyCopy.pill.wait, 'wait'], stopped: [applyCopy.pill.bad, 'bad'], submitted: [applyCopy.pill.done, 'done'], closed: [applyCopy.pill.bad, 'bad'],
};
const TONE = { wait: 'bg-mid-soft text-mid', done: 'bg-hi-soft text-hi', bad: 'bg-lo-soft text-lo', plain: 'bg-muted text-foreground', you: 'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300' } as const;

/** A run's state as a pill with v3's dot (the panel shows the same); `label` overrides the state's words, `tone` its colour. */
function RunPill({ state, label, tone: as }: { state: ApplyState; label?: string; tone?: keyof typeof TONE }) {
  const [text, own] = PILL[state];
  const tone = as ?? own;
  return (
    <span data-pill={tone} className={cn('inline-flex items-center gap-1.5 rounded-full px-[9px] py-0.5 text-xs font-semibold', TONE[tone])}>
      <i aria-hidden="true" className="size-[7px] rounded-full bg-current" />{label ?? text}
    </span>
  );
}
const BTN = 'h-9 max-[839px]:h-11 [@media(height<480px)]:h-11';
const SLOT: readonly string[] = APPLY_SLOT_STATES;
/** The pill for a run, the same in the Now row and the run panel: your control first, then a post with no usable Apply waits for you (v3). */
function pillOf(r: Pick<ApplyRunView, 'state' | 'reason' | 'control'>): { label: string; tone: keyof typeof TONE } {
  // Stopped by you is stopped, though the page is still yours to type in.
  if (r.control === 'user' && SLOT.includes(r.state) && !(r.state === 'stopped' && r.reason === 'by-you')) return { label: applyCopy.pill.you, tone: 'you' };
  if (r.state === 'stopped' && noUsableApply(r)) return { label: applyCopy.pill.wait, tone: 'wait' };
  const [label, tone] = PILL[r.state];
  return { label, tone };
}
export const RunStatePill = ({ r }: { r: Pick<ApplyRunView, 'state' | 'reason' | 'control'> }) => <RunPill state={r.state} {...pillOf(r)} />;
const Badge = ({ children }: { children: React.ReactNode }) => <span className="inline-block rounded-full bg-muted px-[7px] py-px text-xs text-muted-foreground">{children}</span>;

/** One run: its press opens it on the right (a waiting one opens its job); `children` are the row's own buttons. */
function Row({ r, n, line, current, onOpen, title, children, late }: { r: ApplyRunView; n?: number; line?: React.ReactNode; current?: boolean; onOpen: () => void; title?: string; children?: React.ReactNode; late?: string }) {
  const name = `apply-run-${r.id}`;
  return (
    <article aria-labelledby={name} data-sig={`${r.id}|${r.state}`} data-card={late} className={cn('flex flex-wrap items-center gap-x-2 border-b px-4', current && 'bg-accent')}>
      <button data-free="" type="button" title={title} aria-current={current || undefined} className="flex min-h-11 min-w-0 flex-[1_1_14rem] cursor-pointer items-start gap-3 py-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset" onClick={onOpen}>
        <ScoreTile score={r.score} className="h-7 w-10 shrink-0 rounded-md text-sm" />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate font-semibold" title={r.company ?? undefined}>{n != null && <span className="font-normal text-muted-foreground">{n}. </span>}<span id={name}>{r.company}</span></span>
          <span className="truncate text-sm" title={r.title ?? undefined}>{r.title}</span>
          {line && <span className="flex flex-wrap items-center gap-1.5 text-xs [overflow-wrap:anywhere] text-muted-foreground">{line}</span>}
        </span>
      </button>
      <span data-guard data-late={late} data-away="" className="ml-auto flex flex-wrap gap-1.5 py-1.5 empty:hidden">{children}</span>
    </article>
  );
}

const Head = ({ title, note }: { title: string; note?: string }) => (
  <div className="flex flex-wrap items-baseline gap-2 border-b px-4 pt-3 pb-1">
    <h2 className="text-sm font-semibold">{title}</h2>
    {note && <span className="text-xs text-muted-foreground">{note}</span>}
  </div>
);

/** The `data-late` name of what stands where it did not before (press.ts): none until `at` first changes. */
function useLater(kind: string, id: number, at: unknown) {
  const seen = useRef({ at, times: 0 });
  // `undefined` is "not read yet": the first reading is no change.
  if (seen.current.at !== at) seen.current = { at, times: seen.current.times + (seen.current.at === undefined ? 0 : 1) };
  return seen.current.times ? `${kind}:${id}:${seen.current.times}` : undefined;
}

/** Where a removed job is now, as a sentence; nothing when the list does not say. */
const whereIs = (jobId: number, d: JobsData) => {
  const j = d.jobs.find((x) => x.id === jobId);
  if (!j || j.archived) return '';
  const p = placeOf(j, { today: localDay(), rejected: d.rejected, duplicates: d.duplicates });
  return p === 'decide' ? ' It is still in To decide.' : ` It is in ${PLACE_NAMES[p]}.`;
};

/** One queued run; a Remove the server refuses with 409 (the run started meanwhile) shows Stop instead.
 * `onRemove` is told as Remove is pressed, and answers how to take that back. */
function Queued({ r, n, onOpenJob, onRemove }: { r: ApplyRunView; n: number; onOpenJob: (id: number) => void; onRemove: (row: Element) => () => void }) {
  const act = useApplyAction();
  const { stop, stopping } = useStop(r.id, ['apply']);
  const next = useRunNext();
  const qc = useQueryClient();
  const { once, pending } = useOnce();
  const [started, setStarted] = useState(false);
  const late = useLater('row', r.id, n);
  const name = r.company ?? 'the job';
  // No Undo: putting it back would queue an application from a message.
  const remove = (e: React.MouseEvent) => {
    const row = e.currentTarget.closest('article')!;
    once('remove', () => {
      const kept = onRemove(row);
      return act.mutateAsync({ id: r.id, action: 'remove' }).then(
        async () => {
          // Read now: the list held may be from before the Remove.
          const where = await qc.fetchQuery({ queryKey: ['jobs'], queryFn: () => api<JobsData>('GET', 'jobs'), staleTime: 0 }).then((d) => whereIs(r.jobId, d), () => '');
          toast(`Removed ${name} from the queue.${where}`, { action: { label: 'Open job', onClick: () => onOpenJob(r.jobId) } });
        },
        (x: unknown) => { kept(); setStarted(x instanceof ApiError && x.status === 409); throw x; },
      );
    });
  };
  return (
    <Row r={r} n={n} late={late} title="Open the job" onOpen={() => onOpenJob(r.jobId)} line={r.heldBy ? <span>{applyCopy.heldBy(r.heldBy.company)}</span> : <span>Waiting</span>}>
      <Button variant="ghost" className={BTN} disabled={next.isPending} onClick={() => once('next', () => next.mutateAsync(r.id))}>Run next</Button>
      {started
        ? <Button variant="outline" data-stop={r.id} className={BTN} disabled={stopping} onClick={() => once('stop', stop)}>Stop</Button>
        : <Button variant="ghost" className={BTN} aria-label={`Remove ${name}`} disabled={pending('remove')} onClick={remove}>Remove</Button>}
    </Row>
  );
}

const COULDNT = "Couldn't apply";

/** A finished run's line: how it ended, when, and where the job went. Its buttons are on the run's own panel. */
function Finished({ r, current, onOpenRun }: { r: ApplyRunView; current: boolean; onOpenRun: (runId: number, jobId: number) => void }) {
  const ended = r.endedAt ?? '';
  const open = () => onOpenRun(r.id, r.jobId);
  if (r.state === 'confirm') return <Row r={r} current={current} onOpen={open} line={<><RunPill state="confirm" /> {applyCopy.confirm.title}</>} />;
  if (r.state === 'submitted') return <Row r={r} current={current} onOpen={open} line={<><RunPill state="submitted" /> <span>{applyCopy.finished(r, ended && dateTime(ended))}</span></>} />;
  // As v3: the reason in a badge (Couldn't apply in the red pill, its detail after it), then the date and where the job went.
  const reason = applyCopy.finished({ ...r, jobBack: false }, '');
  const back = applyCopy.finished(r, '').slice(reason.length); // " · back in the Inbox", or nothing
  const couldnt = noUsableApply(r);
  const [head, detail] = couldnt ? [<RunPill state="closed" label={COULDNT} />, reason.slice(`${COULDNT} · `.length)] : [<Badge>{reason}</Badge>, ''];
  return <Row r={r} current={current} onOpen={open} line={<>{head} <span>{[detail, ended && shortDate(ended)].filter(Boolean).join(' · ')}{back}</span></>} />;
}

/** `openId`: the run on the right, if any. */
interface ApplyingPageProps { onOpenRun: (runId: number, jobId: number) => void; onOpenJob: (id: number) => void; onInbox: () => void; openId?: number }

export function ApplyingPage({ onOpenRun, onOpenJob, onInbox, openId }: ApplyingPageProps) {
  const { data, isError, refetch } = useApply();
  const on = useApplyEnabled();
  const pause = usePauseQueue();
  const { once } = useOnce();
  const compact = useCompact();
  useGuard();
  const turned = useLater('pause', 0, data?.paused);
  // The rows Remove was pressed on. As one goes: focus lands on the next row's name, else the one before, else the heading; and where
  // no row comes up into its place, a second press there takes nothing.
  const going = useRef(new Map<number, { to: number[]; after: number[]; r: DOMRect }>());
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => unspent, []);
  useLayoutEffect(() => {
    for (const [id, g] of going.current) {
      if (!data || data.queue.some((q) => q.id === id)) continue;
      going.current.delete(id);
      if (!data.queue.some((q) => g.after.includes(q.id))) spent(g.r);
      if (document.activeElement && document.activeElement !== document.body) continue;
      const names = g.to.map((x) => document.querySelector<HTMLElement>(`article[aria-labelledby="apply-run-${x}"] > button`));
      const to = names.find(Boolean) ?? heading.current;
      if (to) focusFor(to);
    }
  });
  if (!data) return isError ? <div className="p-4"><p role="alert" className="text-sm text-destructive">Could not load Apply for me. <Button variant="outline" className="ml-1" onClick={() => void refetch()}>Retry</Button></p></div> : null;
  const { now, queue, paused } = data;
  // Off: only the runs waiting at "Did it go through?" (no Now, queue, Pause or Start over); none, no page.
  const finished = on ? data.finished : data.finished.filter((r) => r.state === 'confirm');
  const rowOf = (r: ApplyRunView) => <Finished key={r.id} r={r} current={openId === r.id} onOpenRun={onOpenRun} />;
  const removing = (i: number) => (row: Element) => {
    const ids = queue.map((q) => q.id);
    going.current.set(ids[i], { to: [...ids.slice(i + 1), ...ids.slice(0, i).reverse()], after: ids.slice(i + 1), r: row.getBoundingClientRect() });
    return () => void going.current.delete(ids[i]);
  };
  const live = (r: ApplyRunView) => <Row r={r} current={openId === r.id} onOpen={() => onOpenRun(r.id, r.jobId)} line={<><RunStatePill r={r} /> <span>{[r.line, r.startedAt && `started ${clock(r.startedAt)}`].filter(Boolean).join(' · ')}</span></>} />;
  if (!on && !finished.length) return null;
  // What waits for the person comes first, wherever it stands in the queue's life.
  const waiting = now && on && needsYouOf(now) ? now : null;
  const asked = finished.filter((r) => r.state === 'confirm');
  const needs = !!waiting || !!asked.length;
  const rest = finished.filter((r) => r.state !== 'confirm');
  const idle = !now && !queue.length && !needs;
  return (
    <div className={cn('w-full', openId === undefined && 'max-w-[820px]', compact && TOUCH)}>
      <div className="grid gap-2 border-b px-4 py-3">
        <h1 ref={heading} tabIndex={-1} data-focus-home className={cn('text-xl font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50', compact && 'sr-only')}>Applying</h1>
        {on && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto text-sm text-muted-foreground">{idle ? 'Nothing is running.' : 'One at a time, best fit first'}</span>
            {(now || queue.length > 0) && <span data-guard data-late={turned} data-card={turned} data-away=""><Button variant="outline" className={BTN} disabled={pause.isPending} onClick={() => once('pause', () => pause.mutateAsync(!paused))}>{paused ? 'Resume queue' : 'Pause queue'}</Button></span>}
          </div>
        )}
      </div>
      {needs && (
        <>
          <Head title="Needs you" />
          {waiting && live(waiting)}
          {asked.map(rowOf)}
        </>
      )}
      {!on ? null : (
        <>
          {idle ? (
            <div className="grid justify-items-center gap-2 border-b p-6 text-center">
              <h2 className="text-base font-semibold">Nothing to apply for</h2>
              <p className="max-w-sm text-sm text-muted-foreground">In the Inbox, press Apply for me on a job, or Select several and add them all at once. They wait here, one at a time.</p>
              <Button className={BTN} variant={openId === undefined ? 'default' : 'outline'} onClick={onInbox}>Go to Inbox</Button>
            </div>
          ) : (
            <>
              {!waiting && (
                <>
                  <Head title="Now" />
                  {now ? live(now) : <p className="border-b px-4 py-3 text-sm text-muted-foreground">Nothing is running.</p>}
                </>
              )}
              {queue.length > 0 && (
                <>
                  <Head title="Next" note={`${queue.length} queued, best fit first · they left the Inbox; Remove puts one back`} />
                  {queue.map((r, i) => <Queued key={r.id} r={r} n={i + (now ? 2 : 1)} onOpenJob={onOpenJob} onRemove={removing(i)} />)}
                </>
              )}
            </>
          )}
          <Head title="Last 7 days" />
          {rest.length
            ? rest.map(rowOf)
            : <p className="px-4 py-3 text-sm text-muted-foreground">No applications yet. Submitted ones move to Applied on the Board; stopped ones go back to the Inbox.</p>}
        </>
      )}
    </div>
  );
}
