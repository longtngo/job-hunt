import { useEffect, useRef, useState } from 'react';
import { APPLY_SLOT_STATES, applyCopy, copy, noUsableApply, type ApplyRunDetail } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { useApply, useApplyEnabled, useApplyAction, useApplyAgain, useApplyRun, useAttaching, useControl, useEnqueue, useKeepOpen, useOnce, useStartOver, useStopping } from '@/api/hooks';
import { cn } from '@/lib/utils';
import { mmss, plural, shortDate } from '@/lib/format';
import { History, OtherLink } from '@/features/shared/DuplicateNote';
import { RunStatePill } from './ApplyingPage';
import { FileAskCard, PanelCards, skippedText } from './PanelCards';
import { RunLive } from './RunLive';
import { Spin, StepList } from './StepList';
import { MessageBar } from '@/features/shell/MessageBar';

/** Beside the list of the Applying page, or the run screen that fills it. */
export type PanelMode = 'side' | 'expanded';
interface ApplyPanelProps {
  runId: number; mode: PanelMode; onMode: (m: PanelMode) => void; onClose: () => void;
  /** Opens a job's Detail (See what was sent). */
  onOpenJob: (id: number) => void;
  /** Opens Settings, Apply for me (Change when it stops; the timed-out note). */
  onSettings: () => void;
  /** Opens Profile (Add a saved resume). */
  onProfile?: () => void;
  /** The queue line's See the list: back to Applying's list. */
  onApplying?: () => void;
  /** Opens the chat about the run's job beside the run. */
  onChat?: (jobId: number) => void;
}

const SLOT: readonly string[] = APPLY_SLOT_STATES;
const ENDED: readonly string[] = ['confirm', 'submitted', 'closed'];
/** Stopped because the post has no usable Apply: v3's error state. */
const couldnt = (r: ApplyRunDetail) => r.state === 'stopped' && noUsableApply(r);
const youHave = (r: ApplyRunDetail) => r.control === 'user' && SLOT.includes(r.state);

export const Callout = ({ tone, children }: { tone: 'muted' | 'mid' | 'lo' | 'hi'; children: React.ReactNode }) => (
  <div className={cn('rounded-[7px] px-3 py-2 text-[13px]', { muted: 'bg-muted text-muted-foreground', mid: 'bg-mid-soft text-mid', lo: 'bg-lo-soft text-lo', hi: 'bg-hi-soft text-hi' }[tone])}>{children}</div>
);
export const Row = ({ children }: { children: React.ReactNode }) => <div className="flex flex-wrap items-center gap-1.5">{children}</div>;
export const Note = ({ children }: { children: React.ReactNode }) => <div className="whitespace-pre-line text-xs text-muted-foreground">{children}</div>;


/** Stopped by your own Stop: there is nothing left to stop, and the server reads another one as "close the form". */
const stoppedByYou = (r: ApplyRunDetail) => r.state === 'stopped' && r.reason === 'by-you';

/** Stop, in the head and in the control card. */
function Stop({ r, variant, size, className }: { r: ApplyRunDetail } & Pick<React.ComponentProps<typeof Button>, 'variant' | 'size' | 'className'>) {
  const act = useApplyAction();
  const { once } = useOnce();
  const pending = useStopping(r.id);
  const stop = <Button size={size} variant={variant} className={className} disabled={pending} onClick={() => once('stop', () => act.mutateAsync({ id: r.id, action: 'stop' }))}>Stop</Button>;
  // Its place stays, empty, once you stopped the run: no other button moves to where the finger is.
  return stoppedByYou(r) ? <span aria-hidden className="invisible inline-flex">{stop}</span> : stop;
}

/** Take control and Stop while the agent can be taken over; Hand back and Stop while you have control; Stop alone while a page is being sent (the server stops there too); nothing otherwise. */
function Controls({ r }: { r: ApplyRunDetail }) {
  const ctl = useControl(r.id);
  const { once } = useOnce();
  const you = youHave(r);
  const attaching = useAttaching(r.id);
  if (!you && !(['starting', 'running', 'waiting', 'review', 'submitting'].includes(r.state) || couldnt(r))) return null;
  return (
    <>
      {you
        ? <Button size="sm" disabled={ctl.isPending || attaching} onClick={() => once('hand-back', () => ctl.mutateAsync(false))}>Hand back</Button>
        : r.state === 'submitting'
          // Nothing to take, but its place stays so Stop does not move.
          ? <span aria-hidden className="invisible inline-flex"><Button size="sm" variant="outline" tabIndex={-1}>Take control</Button></span>
          : <Button size="sm" variant="outline" disabled={ctl.isPending || attaching} onClick={() => once('take', () => ctl.mutateAsync(true))}>Take control</Button>}
      <Stop r={r} size="sm" variant="ghost" className="text-destructive" />
    </>
  );
}

/** The cards this panel owns (PanelCards add the rest): closing, control, submitting, stopped, error, timed out, closed. */
function StateCard({ r, closingIn, onClose, onSettings, onOpenJob, onProfile }: { r: ApplyRunDetail; closingIn: string | null; onClose: () => void; onSettings: () => void; onOpenJob: (id: number) => void; onProfile?: () => void }) {
  const ctl = useControl(r.id);
  const act = useApplyAction();
  const keep = useKeepOpen(r.id);
  const over = useStartOver();
  const again = useApplyAgain();
  const [skipped, setSkipped] = useState<string | null>(null);
  const enqueue = useEnqueue();
  const { once, pending } = useOnce();
  const attaching = useAttaching(r.id);
  const busy = ctl.isPending || act.isPending || keep.isPending || over.isPending || attaching;
  const take = () => once('take', () => ctl.mutateAsync(true));
  const startOver = r.jobBack && <Button variant="outline" disabled={busy} onClick={() => once('start-over', () => over.mutateAsync(r.id))}>Start over</Button>;
  // A page you stopped gets v3's closing card in its last minute; any other card stays, with the countdown as a line under it.
  const line = closingIn != null && <div className="text-[13px] text-mid"><b>Closes in {closingIn}.</b></div>;
  if (closingIn != null && r.reason === 'by-you' && !youHave(r)) return (
    <>
      <Callout tone="mid"><b>Closes in {closingIn}.</b>{applyCopy.closing(closingIn, r.filled, r.keepOpenMin).slice(`Closes in ${closingIn}.`.length)}</Callout>
      <Row>
        <Button disabled={busy} onClick={() => once('keep', async () => { await keep.mutateAsync(); await ctl.mutateAsync(true); })}>Keep it open and finish myself</Button>
        <Button variant="outline" disabled={pending('close')} onClick={() => once('close', () => act.mutateAsync({ id: r.id, action: 'close' }))}>Close now</Button>
      </Row>
    </>
  );
  if (youHave(r)) return (
    <div className="grid gap-2 rounded-[9px] border border-blue-600 bg-blue-50/70 p-3 text-sm dark:border-blue-400 dark:bg-blue-950/40">
      <div className="text-[11px] font-bold tracking-[.05em] text-blue-700 uppercase dark:text-blue-300">{stoppedByYou(r) ? 'Stopped. ' : ''}You have control</div>
      <div>Click and type in the page above. The agent is paused and watches; it does not act while you have control.</div>
      <Row>
        <Button disabled={busy} onClick={() => once('hand-back', () => ctl.mutateAsync(false))}>Hand back to the agent</Button>
        <Stop r={r} variant="outline" />
        {stoppedByYou(r) && <Button variant="ghost" disabled={pending('close')} onClick={() => once('close', () => act.mutateAsync({ id: r.id, action: 'close' }))}>Close</Button>}
      </Row>
      <Note>When you hand back, the agent looks at the page again and continues from where you left it.</Note>
      {line}
    </div>
  );
  if (r.state === 'submitting') return <Callout tone="muted"><Spin /> Sending this page and waiting for the site to answer. Don&apos;t close the app.</Callout>;
  if (couldnt(r)) {
    // An API that sends `ask` (null once the file is in) gives needs-file the file card and a Try again, the primary button once the file is in (no banner then: the stop is answered); an older one gets today's card.
    const file = r.reason === 'needs-file' && r.ask !== undefined;
    return (
    <>
      {r.ask ? <FileAskCard r={r} onProfile={onProfile} /> : file ? null : <Callout tone="lo"><b>{applyCopy.couldnt[r.reason as 'no-apply' | 'unreachable' | 'needs-file']}</b></Callout>}
      <Row>
        {r.reason !== 'needs-file' && <Button className="bg-blue-600 text-white hover:bg-blue-600/80" disabled={busy} onClick={take}>Take control and click Apply</Button>}
        {(r.reason !== 'needs-file' || file) && <Button variant={file && r.ask === null ? 'default' : 'outline'} disabled={busy || (file && r.ask !== null)} onClick={() => once('try-again', () => ctl.mutateAsync(false))}>Try again</Button>}
        <Button variant="ghost" disabled={pending('stop')} onClick={() => once('stop', () => act.mutateAsync({ id: r.id, action: 'stop' }))}>Stop</Button>
      </Row>
      <Note>{applyCopy.notSent(r.filled)} If you apply some other way, use I applied on the card.</Note>
      {file && r.ask === null && <Note>The file is in. The agent waits until you click Try again.</Note>}
      {line}
    </>
    );
  }
  // applied-before: the posting itself was applied to, stopped before anything was filled.
  // copy-applied: a copy of an applied job, which can be caught at release after the form was filled.
  if (r.reason === 'applied-before' || r.reason === 'copy-applied') {
    const o = r.appliedBefore;
    const h = o?.history ?? [];
    const at = h.find((x) => x.kind === 'applied')?.at;
    const rejected = h.find((x) => x.kind === 'done' && x.outcome === 'Rejected')?.at;
    const before = r.reason === 'applied-before';
    // Clear the block first: a failed clear stops here and the run is left as it is; a requeue the server skips says why.
    const go = async () => {
      setSkipped(null);
      await again.mutateAsync({ id: r.jobId, on: true });
      if (r.state === 'stopped') { await over.mutateAsync(r.id); return; }
      const res = await enqueue.mutateAsync([r.jobId]);
      if (!res.queued.length) setSkipped(skippedText(res.skipped));
    };
    return (
      <>
        <Callout tone="mid">
          {before ? (
            <>
              <b>{copy.copies.runStopped}</b> {copy.copies.runAppliedOn(at ? shortDate(at) : null)}{o && <> (<OtherLink o={o} onOpen={onOpenJob} />){rejected && `, and ${copy.copies.rejectedYouOn(o.company ?? 'they', shortDate(rejected))}`}</>}. <span>{applyCopy.notSent(false)}</span>
            </>
          ) : (
            <>
              <b>{applyCopy.finished({ ...r, jobBack: false }, '')}</b>{o && <> (<OtherLink o={o} onOpen={onOpenJob} />)</>}. <span>{applyCopy.notSent(r.filled)}</span>
              {o && <History h={h} />}
            </>
          )}
        </Callout>
        <Row>
          {r.jobBack && <ConfirmButton label={copy.copies.applyAnyway} onConfirm={() => once('again', go)} />}
          {r.state === 'stopped' && <Button variant="ghost" disabled={pending('close') || pending('again')} onClick={() => once('close', () => act.mutateAsync({ id: r.id, action: 'close' }))}>Remove</Button>}
        </Row>
        {skipped && <p role="alert" className="text-xs text-lo">Couldn&apos;t start: {skipped}.</p>}
        {before && <Note>{copy.copies.runFootnote}</Note>}
      </>
    );
  }
  if (r.state === 'stopped') {
    const [bold, rest] = applyCopy.stopped(r.filled, r.keepOpenMin);
    return (
      <>
        <Callout tone="muted"><b>{bold}</b> {rest}</Callout>
        <Row>
          {r.filled && <Button variant="outline" disabled={busy} onClick={take}>Open it and finish myself</Button>}
          {startOver}
          <Button variant="ghost" disabled={pending('close')} onClick={() => once('close', () => act.mutateAsync({ id: r.id, action: 'close' }))}>Close</Button>
        </Row>
        <Note>Answers you gave in this run are kept in Saved answers.</Note>
      </>
    );
  }
  if (r.state === 'closed' && r.reason === 'timed-out') {
    const [bold, rest] = applyCopy.timedOut(r.filled, r.keepOpenMin);
    return (
      <>
        <Callout tone="muted"><b>{bold}</b> {rest}</Callout>
        <Row>{startOver}<Button variant="ghost" onClick={onClose}>Close</Button></Row>
        <Note>Change the {plural(r.keepOpenMin, 'minute')} in <Button variant="link" className="h-auto p-0 text-xs underline" onClick={onSettings}>Settings, Apply for me</Button>.</Note>
      </>
    );
  }
  // Queued again, held until the other job's "Did it go through?" is answered: there is nothing to start over.
  if (r.state === 'closed' && r.reason === 'copy-pending') return <Callout tone="muted">{applyCopy.finished(r, '')}</Callout>;
  // Any other end (closed by you, crash, restart, removed, the job moved, ...) reads as the Finished row does.
  if (r.state === 'closed') return <><Callout tone="muted">{applyCopy.finished(r, '')}</Callout><Row>{startOver}</Row></>;
  return null;
}

/** The run's page, its cards and its steps: beside Applying's list, or the run screen that fills the page. */
export function ApplyPanel({ runId, mode, onMode, onClose, onOpenJob, onSettings, onProfile, onApplying, onChat }: ApplyPanelProps) {
  const { data: r, isError } = useApplyRun(runId);
  const applyOn = useApplyEnabled();
  // Off, the panel is only the "Did it go through?" card: no queue line pointing at the Applying tab.
  const waiting = useApply().data?.queue ?? [];
  const queue = applyOn ? waiting.filter((q) => q.id !== runId) : [];
  // The stopped page's keep-open countdown: from a minute before closeAt, ticking each second.
  const ticking = r?.state === 'stopped' && r.closeAt != null;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);

  // A mode switch removes the button just pressed: focus goes to the control that switches back. Not on first open.
  const back = useRef<HTMLButtonElement>(null);
  const expand = useRef<HTMLButtonElement>(null);
  const shown = useRef(mode);
  useEffect(() => {
    if (shown.current === mode) return;
    shown.current = mode;
    (mode === 'side' ? expand : back).current?.focus();
  }, [mode]);

  // A move of the run takes away the button that asked for it (Stop, Take control): focus left on nothing goes to the mode switch.
  const inside = useRef(false);
  const held = {
    onFocus: () => { inside.current = true; },
    onBlur: (e: React.FocusEvent) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) inside.current = false; },
  };
  useEffect(() => {
    if (inside.current && (!document.activeElement || document.activeElement === document.body)) (mode === 'side' ? expand : back).current?.focus({ preventScroll: true });
  }, [r?.state, r?.control]);

  const close = <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>;
  if (!r) return (
    <aside aria-label="Apply for me" className="flex w-[540px] max-w-full shrink-0 flex-col gap-2 border-l bg-popover p-3.5 max-[900px]:flex-1 max-[900px]:border-l-0">
      <div className="flex justify-end">{close}</div>
      <p className="text-sm text-muted-foreground">{isError ? "Couldn't load this run." : 'Loading…'}</p>
    </aside>
  );

  const left = r.state === 'stopped' && r.closeAt ? Date.parse(r.closeAt) - now : Infinity;
  const closingIn = left <= 60_000 ? mmss(left) : null;
  const company = r.company ?? '';
  const live = <RunLive key={r.id} runId={r.id} enabled={youHave(r)} you={youHave(r)} ended={ENDED.includes(r.state)} />;
  const cards = <><StateCard r={r} closingIn={closingIn} onClose={onClose} onSettings={onSettings} onOpenJob={onOpenJob} onProfile={onProfile} /><PanelCards run={r} onOpenJob={onOpenJob} onClose={onClose} onSettings={onSettings} onProfile={onProfile} /></>;
  const steps = <StepList steps={r.steps} startedAt={r.startedAt} live={!ENDED.includes(r.state) && r.state !== 'stopped'} />;

  if (mode === 'expanded') return (
    <section {...held} aria-label="Run screen" className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_360px] overflow-auto max-[900px]:grid-cols-1">
      <div className="grid min-w-0 content-start gap-2.5 p-3.5 min-[900px]:overflow-y-auto">
        <div className="flex flex-wrap items-center gap-2">
          <b>{company}</b><span className="text-[12.5px] text-muted-foreground">· {r.title}</span>
          <span className="ml-auto flex flex-wrap items-center gap-1.5"><RunStatePill r={r} /><Controls r={r} />
            {onChat && <Button size="sm" variant="ghost" data-key="c" onClick={() => onChat(r.jobId)}>Ask chat</Button>}
            <Button ref={back} size="sm" variant="ghost" onClick={() => onMode('side')}>⤡ Show the list</Button>
          </span>
        </div>
        <div>{live}</div>
      </div>
      <aside aria-label="What the agent is doing" className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-3 border-l bg-popover p-3.5 max-[900px]:border-t max-[900px]:border-l-0 min-[900px]:overflow-y-auto">
        <h3 className="text-sm font-semibold">Agent</h3>
        {cards}
        {steps}
      </aside>
      <div className="sticky bottom-0 col-span-full self-end"><MessageBar /></div>
    </section>
  );

  return (
    // No scroll anchoring from 900px up: under the pinned view Chrome anchors on the card being swapped out and jumps to the top.
    <aside {...held} aria-label="Apply for me" className="flex min-h-0 w-[540px] max-w-full shrink-0 flex-col overflow-auto border-l bg-popover max-[900px]:w-auto max-[900px]:flex-1 max-[900px]:border-l-0 min-[900px]:[overflow-anchor:none]">
      <div className="grid gap-1.5 border-b px-3.5 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold [overflow-wrap:anywhere]">Applying: {company}</span>
          <span className="ml-auto flex flex-wrap gap-1.5">
            {onChat && <Button size="sm" variant="ghost" data-key="c" onClick={() => onChat(r.jobId)}>Ask chat</Button>}
            <Button ref={expand} size="sm" variant="ghost" title="Full screen run view" onClick={() => onMode('expanded')}>⤢ Expand</Button>
            {close}
          </span>
        </div>
        <div className="text-xs text-muted-foreground">{r.title}</div>
        <div className="flex flex-wrap items-center gap-1.5"><RunStatePill r={r} /><span className="ml-auto flex flex-wrap gap-1.5"><Controls r={r} /></span></div>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-3 px-3.5 py-3">
        {queue.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            {queue.length} more queued: {queue.map((q) => q.company).join(', ')} ·{' '}
            <Button variant="link" className="h-auto p-0 text-[12.5px] underline" onClick={onApplying}>See the list</Button>
          </div>
        )}
        <div className="sticky top-0 z-10 bg-popover max-[900px]:static min-[900px]:mx-auto min-[900px]:w-full min-[900px]:max-w-[calc(40dvh*1366/900)]">{live}</div>
        {/* contents: the grid still lays them out. The margin keeps a focused control below the pinned view (Chrome ignores it when focusing a textarea, so onFocus scrolls that one in); scroll-padding on the panel would also move it when you type into the view. */}
        <div className="contents min-[900px]:[&_*]:scroll-mt-[calc(40dvh+3rem)]" onFocus={(e) => { if (e.target instanceof HTMLTextAreaElement) e.target.scrollIntoView({ block: 'nearest' }); }}>{cards}{steps}</div>
      </div>
    </aside>
  );
}
