import { useState } from 'react';
import { APPLY_SLOT_STATES, applyCopy, noUsableApply, type ApplyRunView, type ApplyState } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/api/client';
import { useApply, useApplyAction, useApplyEnabled, useConfirmSent, useOnce, usePauseQueue, useRunNext, useStartOver } from '@/api/hooks';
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
    <span data-pill={tone} className={cn('inline-flex items-center gap-1.5 rounded-full px-[9px] py-0.5 text-xs font-semibold whitespace-nowrap', TONE[tone])}>
      <i aria-hidden="true" className="size-[7px] rounded-full bg-current" />{label ?? text}
    </span>
  );
}
const SLOT: readonly string[] = APPLY_SLOT_STATES;
/** The pill for a run, the same in the Now row and the run panel: your control first, then a post with no usable Apply waits for you (v3). */
function pillOf(r: Pick<ApplyRunView, 'state' | 'reason' | 'control'>): { label: string; tone: keyof typeof TONE } {
  if (r.control === 'user' && SLOT.includes(r.state)) return { label: applyCopy.pill.you, tone: 'you' };
  if (r.state === 'stopped' && noUsableApply(r)) return { label: applyCopy.pill.wait, tone: 'wait' };
  const [label, tone] = PILL[r.state];
  return { label, tone };
}
export const RunStatePill = ({ r }: { r: Pick<ApplyRunView, 'state' | 'reason' | 'control'> }) => <RunPill state={r.state} {...pillOf(r)} />;
const Badge = ({ children }: { children: React.ReactNode }) => <span className="inline-block rounded-full bg-muted px-[7px] py-px text-[11.5px] whitespace-nowrap text-muted-foreground">{children}</span>;

/** One run; its company and title open the job's detail. */
function Row({ r, n, line, onOpenJob, children }: { r: ApplyRunView; n?: number; line?: React.ReactNode; onOpenJob: (id: number) => void; children: React.ReactNode }) {
  const name = `apply-run-${r.id}`;
  return (
    <article aria-labelledby={name} className="mb-2 grid grid-cols-[60px_minmax(0,1fr)_auto] overflow-hidden rounded-lg border bg-card max-[700px]:grid-cols-[52px_minmax(0,1fr)] max-[700px]:[&_button]:min-h-10">
      <ScoreTile score={r.score} className="text-[21px]" />
      <div className="min-w-0 px-3.5 py-2.5">
        <button type="button" title="Open the job" className="block w-full min-w-0 cursor-pointer text-left hover:underline focus-visible:underline" onClick={() => onOpenJob(r.jobId)}>
          <div className="truncate font-semibold">{n != null && <span className="font-normal text-muted-foreground">{n}. </span>}<span id={name}>{r.company}</span></div>
          <div className="text-[13px]">{r.title}</div>
        </button>
        {line && <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12.5px] text-muted-foreground">{line}</div>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 px-3.5 py-2.5 empty:hidden max-[700px]:col-span-2 max-[700px]:border-t">{children}</div>
    </article>
  );
}

const Head = ({ title, note, children }: { title: string; note: string; children?: React.ReactNode }) => (
  <div className="mt-4 mb-2 flex flex-wrap items-center gap-2 first:mt-0">
    <h2 className="text-lg font-semibold">{title}</h2>
    <span className="text-sm text-muted-foreground">{note}</span>
    {children && <span className="ml-auto">{children}</span>}
  </div>
);

/** One queued run; a Remove the server refuses with 409 (the run started meanwhile) shows Stop instead. */
function Queued({ r, n, onOpenJob }: { r: ApplyRunView; n: number; onOpenJob: (id: number) => void }) {
  const act = useApplyAction();
  const next = useRunNext();
  const { once, pending } = useOnce();
  const [started, setStarted] = useState(false);
  const remove = () => once('remove', () => act.mutateAsync({ id: r.id, action: 'remove' }).catch((e: unknown) => { setStarted(e instanceof ApiError && e.status === 409); throw e; }));
  return (
    <Row r={r} n={n} onOpenJob={onOpenJob} line={r.heldBy && <span>{applyCopy.heldBy(r.heldBy.company)}</span>}>
      <Button size="sm" variant="outline" disabled={next.isPending} onClick={() => once('next', () => next.mutateAsync(r.id))}>Run next</Button>
      {started
        ? <Button size="sm" variant="outline" disabled={pending('stop')} onClick={() => once('stop', () => act.mutateAsync({ id: r.id, action: 'stop' }))}>Stop</Button>
        : <Button size="sm" variant="ghost" disabled={pending('remove')} onClick={remove}>Remove</Button>}
    </Row>
  );
}

const COULDNT = "Couldn't apply";

function Finished({ r, onOpenJob, onOpenRun }: { r: ApplyRunView; onOpenJob: (id: number) => void; onOpenRun: (runId: number, jobId: number) => void }) {
  const confirm = useConfirmSent(r.id);
  const over = useStartOver();
  const { once } = useOnce();
  const ended = r.endedAt ?? '';
  if (r.state === 'confirm') return (
    <Row r={r} onOpenJob={onOpenJob} line={<><RunPill state="confirm" /> {applyCopy.confirm.title}</>}>
      <Button size="sm" variant="outline" disabled={confirm.isPending} onClick={() => once('yes', () => confirm.mutateAsync(true))}>Yes</Button>
      <Button size="sm" variant="ghost" disabled={confirm.isPending} onClick={() => once('no', () => confirm.mutateAsync(false))}>No</Button>
      {/* It needs you as the Now row does: Show opens the panel on it. */}
      <Button size="sm" onClick={() => onOpenRun(r.id, r.jobId)}>Show</Button>
    </Row>
  );
  if (r.state === 'submitted') return (
    <Row r={r} onOpenJob={onOpenJob} line={<><RunPill state="submitted" /> <span>{applyCopy.finished(r, ended && dateTime(ended))}</span></>}>
      <Button size="sm" variant="outline" onClick={() => onOpenJob(r.jobId)}>What was sent</Button>
    </Row>
  );
  // As v3: the reason in a badge (Couldn't apply in the red pill, its detail after it), then the date and where the job went.
  const reason = applyCopy.finished({ ...r, jobBack: false }, '');
  const back = applyCopy.finished(r, '').slice(reason.length); // " · back in the Inbox", or nothing
  const couldnt = noUsableApply(r);
  const [head, detail] = couldnt ? [<RunPill state="closed" label={COULDNT} />, reason.slice(`${COULDNT} · `.length)] : [<Badge>{reason}</Badge>, ''];
  return (
    <Row r={r} onOpenJob={onOpenJob} line={<>{head} <span>{[detail, ended && shortDate(ended)].filter(Boolean).join(' · ')}{back}</span></>}>
      {r.jobBack && r.reason !== 'copy-pending' && <Button size="sm" variant="outline" disabled={over.isPending} onClick={() => once('start-over', () => over.mutateAsync(r.id))}>Start over</Button>}
    </Row>
  );
}

interface ApplyingPageProps { onOpenRun: (runId: number, jobId: number) => void; onOpenJob: (id: number) => void; onInbox: () => void }

export function ApplyingPage({ onOpenRun, onOpenJob, onInbox }: ApplyingPageProps) {
  const { data, isError, refetch } = useApply();
  const on = useApplyEnabled();
  const pause = usePauseQueue();
  const { once } = useOnce();
  if (!data) return isError ? <div className="p-4"><p role="alert" className="text-sm text-destructive">Could not load Apply for me. <Button size="sm" variant="outline" className="ml-1 h-7" onClick={() => void refetch()}>Retry</Button></p></div> : null;
  const { now, queue, paused } = data;
  // Off: only the runs waiting at "Did it go through?" (no Now, queue, Pause or Start over); none, no page.
  const finished = on ? data.finished : data.finished.filter((r) => r.state === 'confirm');
  if (!on) return finished.length ? <div className="w-full max-w-[820px] p-4">{finished.map((r) => <Finished key={r.id} r={r} onOpenJob={onOpenJob} onOpenRun={onOpenRun} />)}</div> : null;
  const idle = !now && !queue.length;
  return (
    <div className="w-full max-w-[820px] p-4">
      {idle ? (
        <div className="mb-4 grid justify-items-center gap-2 rounded-lg border bg-card p-6 text-center">
          <h2 className="text-base font-semibold">Nothing to apply for</h2>
          <p className="text-sm text-muted-foreground">In the Inbox, press Apply for me on a job, or Select several and add them all at once. They wait here, one at a time.</p>
          <Button onClick={onInbox}>Go to Inbox</Button>
        </div>
      ) : (
        <>
          <Head title="Now" note="one at a time">
            <Button size="sm" variant="outline" disabled={pause.isPending} onClick={() => once('pause', () => pause.mutateAsync(!paused))}>{paused ? 'Resume the queue' : 'Pause the queue'}</Button>
          </Head>
          {now && (
            <Row r={now} onOpenJob={onOpenJob} line={<><RunStatePill r={now} /> <span>{[now.line, now.startedAt && `started ${clock(now.startedAt)}`].filter(Boolean).join(' · ')}</span></>}>
              <Button size="sm" onClick={() => onOpenRun(now.id, now.jobId)}>Show</Button>
            </Row>
          )}
          {queue.length > 0 && (
            <>
              <Head title="Up next" note={`${queue.length} queued, best fit first · they left the Inbox; Remove puts one back`} />
              {queue.map((r, i) => <Queued key={r.id} r={r} n={i + (now ? 2 : 1)} onOpenJob={onOpenJob} />)}
            </>
          )}
        </>
      )}
      <Head title="Finished" note="last 7 days" />
      {finished.length
        ? finished.map((r) => <Finished key={r.id} r={r} onOpenJob={onOpenJob} onOpenRun={onOpenRun} />)
        : <p className="text-sm text-muted-foreground">No applications yet. Submitted ones move to Applied on the Board; stopped ones go back to the Inbox.</p>}
    </div>
  );
}
