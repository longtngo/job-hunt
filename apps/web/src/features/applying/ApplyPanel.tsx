import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { APPLY_SLOT_STATES, applyCopy, copy, noUsableApply, type ApplyData, type ApplyRunDetail, type ApplyRunView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { useApply, useApplyEnabled, useApplyAction, useApplyAgain, useApplyRun, useAttaching, useControl, useEnqueue, useJobs, useKeepOpen, useOnce, useReopen, useReopening, useStartOver, useStop } from '@/api/hooks';
import { cn } from '@/lib/utils';
import { clock, mmss, plural, shortDate } from '@/lib/format';
import { History, OtherLink } from '@/features/shared/DuplicateNote';
import { RunStatePill } from './ApplyingPage';
import { FileAskCard, PanelCards, skippedText } from './PanelCards';
import { rememberReopen, RunLive } from './RunLive';
import { Spin, StepList } from './StepList';
import { MessageBar } from '@/features/shell/MessageBar';
import { spent, TIMES, useGuard } from './press';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { useCompact } from '@/lib/use-compact';
import { ChevronLeftIcon, HandIcon, Maximize2Icon, MessageCircleIcon, Minimize2Icon, XIcon } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';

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
  /** Puts a draft card's block into that chat's box, and opens it. */
  onAddToChat?: (jobId: number, block: string) => void;
  /** The list of runs is on screen beside the panel: no line about the others. */
  listShown?: boolean;
  /** Start over made a new run: it is what to show. */
  onRun?: (runId: number) => void;
  /** Set when the panel is opened by a press that took its own button away: the heading takes focus once. */
  focus?: React.RefObject<boolean>;
  /** A phone's run page draws the message itself, above the buttons under the thumb. */
  messages?: boolean;
}

/** A run's score tile. The jobs list is asked first: the run carries no word of a skill match being made, and its score can be older. */
export function RunScore({ r, className }: { r: ApplyRunView; className: string }) {
  const job = useJobs().data?.jobs.find((j) => j.id === r.jobId);
  return <ScoreTile score={job ? job.score : r.score} ingest={job?.matching} className={className} />;
}

const SLOT: readonly string[] = APPLY_SLOT_STATES;
const ENDED: readonly string[] = ['confirm', 'submitted', 'closed'];
/** Stopped because the post has no usable Apply: v3's error state. */
const couldnt = (r: ApplyRunDetail) => r.state === 'stopped' && noUsableApply(r);
/** You stopped it: Stop has been said, and only the card's own Close shuts the form. */
const byYou = (r: ApplyRunDetail) => r.state === 'stopped' && r.reason === 'by-you';
const youHave = (r: ApplyRunDetail) => r.control === 'user' && SLOT.includes(r.state);

export const Callout = ({ tone, children }: { tone: 'muted' | 'mid' | 'lo' | 'hi'; children: React.ReactNode }) => (
  <div className={cn('rounded-[7px] px-3 py-2 text-sm', { muted: 'bg-muted text-muted-foreground', mid: 'bg-mid-soft text-mid', lo: 'bg-lo-soft text-lo', hi: 'bg-hi-soft text-hi' }[tone])}>{children}</div>
);
export const Row = ({ children }: { children: React.ReactNode }) => <div className="flex flex-wrap items-center gap-1.5">{children}</div>;
export const Note = ({ children }: { children: React.ReactNode }) => <div className="whitespace-pre-line text-xs text-muted-foreground">{children}</div>;

/** The panel's action bar. A card's main buttons go there; with no bar (the run screen) they stay in the card. */
const Bar = createContext<HTMLElement | null>(null);
export function Actions({ children }: { children: React.ReactNode }) {
  const bar = useContext(Bar);
  return bar ? createPortal(children, bar) : <Row>{children}</Row>;
}

/** The panel's Close: in its top bar, or in a card where the layout has none there. */
export const CloseButton = ({ variant = 'ghost', ...props }: React.ComponentProps<typeof Button>) => (
  <Button variant={variant} size="icon-lg" aria-label="Close" title="Close" {...props}><XIcon /></Button>
);

/** A long button wraps inside the panel, at 320 px and at 200% text too. */
const WRAP = '[&_button]:h-auto [&_button]:min-h-9 [&_button]:max-w-full [&_button]:shrink [&_button]:whitespace-normal [&_button]:[overflow-wrap:anywhere]';
/** Every button, field and fold 44 px on a phone, 844x390 included; text in a field 16 px there. */
export const TOUCH = '[&_button]:min-h-11 [&_button]:min-w-11 [&_:is(input:not([type=checkbox]),select)]:min-h-11 [&_:is(input,select,textarea)]:text-base! [&_:is(label,summary)]:min-h-11 [&_summary]:content-center';


/** Another run of this job is queued or going. */
const newerRun = (r: ApplyRunDetail, a: ApplyData | undefined) => !!a && [a.now, ...a.queue].some((x) => x != null && x.jobId === r.jobId && x.id !== r.id);
const COPY: readonly (string | null)[] = ['copy-pending', 'copy-applied', 'applied-before'];
/** A closed run whose page Take control can open again. The server has the last word (its 409 says why not). */
const reopenable = (r: ApplyRunDetail, a: ApplyData | undefined) => r.state === 'closed' && !COPY.includes(r.reason) && r.jobBack && !r.startBlock && !newerRun(r, a);
/** Who holds the one browser a reopen needs; null when nobody does. */
const browserUser = (r: ApplyRunDetail, a: ApplyData | undefined) => (a?.now && a.now.id !== r.id ? (a.now.company ?? 'Another run') : a?.signIn ? 'A sign-in' : null);

/** A reopened run whose page did not load: the line above the page says so, and nothing else does. */
const failedReopen = (r: ApplyRunDetail) => r.reopenOf != null && r.state === 'stopped' && r.reason === 'unreachable';

/** The one line above the page: what the page is, and whether it is yours. `loaded`: this run's own frame is a web page. */
function caption(r: ApplyRunDetail, a: ApplyData | undefined, pictured: boolean, peeking: boolean, reopening: boolean, loaded: boolean) {
  const line = (bold: string, rest: string, you = false) => (
    <p className={cn('text-sm [overflow-wrap:anywhere]', you ? 'text-blue-700 dark:text-blue-300' : 'text-muted-foreground')}><b className={you ? undefined : 'text-foreground'}>{bold}</b>{rest && ` ${rest}`}</p>
  );
  if (r.opening || reopening) return <p role="status" className="text-sm text-muted-foreground">Opening the last page. The agent does not act.</p>;
  if (youHave(r)) {
    const empty = r.reopenOf != null && r.state === 'stopped' && r.reason === 'by-you' && !r.filled;
    return line('You have control.', peeking ? 'Back to the live page to type.' : empty ? `Opened again, empty.${r.closeAt ? ` Closes ${clock(r.closeAt)} if left.` : ''}` : 'Type in the page; the agent waits.', true);
  }
  // Once the page has loaded the line goes and the stopped run's own line takes its place: no new words here.
  if (failedReopen(r) && !loaded) {
    // No form was read on a page that did not load, so the run has no host of its own: the address it tried has one.
    const host = r.host ?? (r.pageUrl ? new URL(r.pageUrl).host : 'the site');
    return <p role="alert" className="text-sm text-lo [overflow-wrap:anywhere]">Couldn&apos;t open the page again: {host} did not answer.</p>;
  }
  if (r.state === 'stopped') return r.closeAt ? line('Page open.', `Closes at ${clock(r.closeAt)} unless you use it.`) : null;
  if (reopenable(r, a)) {
    const closed = r.endedAt ? `Closed at ${clock(r.endedAt)}.` : 'Closed.';
    const who = browserUser(r, a);
    if (who) return line(closed, `${who} is using the browser. Take control opens it again, empty, when it stops.`);
    return pictured ? line(closed, 'This is its last picture. Take control opens it again, empty.') : line('The page is closed.', 'Take control opens it again, empty.');
  }
  return r.state === 'starting' || r.state === 'running' || r.state === 'submitting' ? line('The agent is working.', '') : null;
}

/** The run can be taken over or stopped. */
const open = (r: ApplyRunDetail) => youHave(r) || ['starting', 'running', 'waiting', 'review'].includes(r.state) || couldnt(r);

/** The one Stop of the run, whatever card is up. */
function Stop({ r }: { r: ApplyRunDetail }) {
  const { stop, stopping } = useStop(r.id, ['apply', 'runs', r.id]);
  const { once } = useOnce();
  // While a page is on its way too: the server stops there, and then asks whether it went through.
  const stoppable = r.state === 'submitting' || (open(r) && !byYou(r));
  const was = useRef<number>(undefined);
  if (stoppable) was.current = r.id;
  // Its place stays empty once it has stopped the run, or the run was sent (or turned to that question) under it: no other button moves to where the finger is.
  if (!stoppable) {
    if ((r.state === 'confirm' || r.state === 'submitted') && was.current === r.id) return <Gap held>Stop</Gap>;
    return r.state === 'stopped' || r.state === 'closed' ? <Gap>Stop</Gap> : null;
  }
  const why = r.state === 'review' ? applyCopy.review.stop : r.turn === 'sign-in' ? "Stop, I'll apply myself" : undefined;
  return <Button variant="outline" data-stop={r.id} className="text-destructive" title={why} disabled={stopping} onClick={() => once('stop', stop)}>Stop</Button>;
}

/** An empty place the size of a button, so what stands beside it does not move. */
const Gap = ({ children, held }: { children: string; held?: boolean }) => <span aria-hidden data-held={held ? '' : undefined} className="invisible inline-flex h-9 shrink-0 items-center rounded-lg border px-2.5 text-sm font-medium max-[840px]:h-11 [@media(height<480px)]:h-11">{children}</span>;

/** Take control while the agent can be taken over. While you have control its place stays empty: Hand back is never where it was. */
function Take({ r }: { r: ApplyRunDetail }) {
  const ctl = useControl(r.id);
  const { once } = useOnce();
  const attaching = useAttaching(r.id);
  // A page that would not load has its Take control in the card's slot; one still opening cannot be taken.
  if (!open(r) || couldnt(r) || r.opening) return null;
  if (youHave(r)) return <Gap>Take control</Gap>;
  return <Button variant="outline" disabled={ctl.isPending || attaching} onClick={() => once('take', () => ctl.mutateAsync(true))}>Take control</Button>;
}

/** The one way to give the run back. Its place is its own and is held while the run can still be taken, so no button that takes control is ever there. */
function HandBack({ r }: { r: ApplyRunDetail }) {
  const ctl = useControl(r.id);
  const { once } = useOnce();
  const attaching = useAttaching(r.id);
  if (!youHave(r)) return open(r) || ['submitting', 'confirm', 'submitted', 'stopped'].includes(r.state) ? <Gap>Hand back</Gap> : null;
  return <Button className="bg-blue-600 text-white hover:bg-blue-700 focus-visible:border-blue-600 focus-visible:ring-blue-600/50 dark:focus-visible:ring-blue-400/60" data-typed-past="" aria-label="Hand back to the agent" title="Hand back to the agent" disabled={ctl.isPending || attaching} onClick={() => once('hand-back', () => ctl.mutateAsync(false))}>Hand back</Button>;
}

/** The cards this panel owns (PanelCards add the rest): closing, control, submitting, stopped, error, timed out, closed. */
function StateCard({ r, loaded, closingIn, onClose, onSettings, onOpenJob, onProfile, onRun }: { r: ApplyRunDetail; /** This run's own live frame is a web page. */ loaded: boolean; closingIn: string | null; onClose?: () => void; onSettings: () => void; onOpenJob: (id: number) => void; onProfile?: () => void; onRun?: (runId: number) => void }) {
  const ctl = useControl(r.id);
  const act = useApplyAction();
  const keep = useKeepOpen(r.id);
  const over = useStartOver();
  const again = useApplyAgain();
  const [skipped, setSkipped] = useState<string | null>(null);
  const enqueue = useEnqueue();
  const { once, pending } = useOnce();
  const attaching = useAttaching(r.id);
  // Another run of this job is queued or going: it is the one to watch, and there is nothing to start again.
  const apply = useApply().data;
  const newer = newerRun(r, apply);
  const reopen = useReopen(r.id);
  const reopening = useReopening(r.id);
  const restart = async () => { const { id } = await over.mutateAsync(r.id); onRun?.(id); };
  const busy = ctl.isPending || act.isPending || keep.isPending || over.isPending || attaching;
  const take = () => once('take', () => ctl.mutateAsync(true));
  // Take control on a post that did not load loads it again first, which takes as long as a load does.
  // ponytail: this card's own press, so switching the panel's mode meanwhile draws Take control greyed; key the mutation as the reopen's if that matters.
  const retrying = ctl.isPending && ctl.variables === true && r.reason === 'unreachable';
  const takeButton = (onClick: () => void, off = false, variant: 'default' | 'outline' = 'default') => <Button key="take" variant={variant} disabled={busy || off} onClick={onClick}><HandIcon />Take control</Button>;
  // Full strength, and takes no press: it says what the press before is doing.
  const openingButton = <Button key="opening" aria-disabled="true" className="aria-disabled:opacity-100"><Spin />Opening…</Button>;
  // A closed page is opened again as a new run, which then is the one on screen.
  const openAgain = () => once('take', async () => {
    const { id } = await reopen.mutateAsync();
    rememberReopen(r.id, id, r.endedAt);
    onRun?.(id);
  });
  // The press's own answer comes first: the new run may be listed before it arrives.
  const takeAgain = () => (reopening ? openingButton : reopenable(r, apply) && takeButton(openAgain, !!browserUser(r, apply)));
  const startOver = () => r.jobBack && !r.startBlock && !newer && <Button key="start-over" variant="outline" data-typed-past="" disabled={busy} onClick={() => once('start-over', restart)}>Start over</Button>;
  const closeForm = <Button variant="ghost" data-typed-past="" disabled={pending('close')} onClick={() => once('close', () => act.mutateAsync({ id: r.id, action: 'close' }))}>Close the form</Button>;
  // A page you stopped gets v3's closing card in its last minute; any other card stays, with the countdown as a line under it.
  const line = closingIn != null && <div className="text-sm text-mid"><b>Closes in {closingIn}.</b></div>;
  if (r.opening) return <Actions>{openingButton}</Actions>;
  if (closingIn != null && r.reason === 'by-you' && !youHave(r)) return (
    <>
      <Callout tone="mid"><b>Closes in {closingIn}.</b>{applyCopy.closing(closingIn, r.filled, r.keepOpenMin).slice(`Closes in ${closingIn}.`.length)}</Callout>
      <Actions>
        <Button variant="outline" data-typed-past="" disabled={pending('close')} onClick={() => once('close', () => act.mutateAsync({ id: r.id, action: 'close' }))}>Close now</Button>
        <Button key="keep" disabled={busy} onClick={() => once('keep', async () => { await keep.mutateAsync(); await ctl.mutateAsync(true); })}>Keep it open and finish myself</Button>
      </Actions>
    </>
  );
  if (youHave(r) && !byYou(r)) return (
    <div className="grid gap-2 rounded-[9px] border border-blue-600 bg-blue-50/70 p-3 text-sm dark:border-blue-400 dark:bg-blue-950/40">
      <div>Click and type in the form below. The agent is paused and watches; it does not act while you have control.</div>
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
      {/* A post that did not open is there now: the card says so, in the middle tone. Nothing else on it changes. */}
      {r.ask ? <FileAskCard r={r} onProfile={onProfile} /> : file || failedReopen(r) ? null : loaded && r.reason === 'unreachable'
        ? <Callout tone="mid"><b>{applyCopy.loaded}</b></Callout>
        : <Callout tone="lo"><b>{applyCopy.couldnt[r.reason as 'no-apply' | 'unreachable' | 'needs-file']}</b></Callout>}
      <Actions>
        {/* The file card's own way forward is the primary one. */}
        {retrying ? openingButton : takeButton(take, false, r.reason === 'needs-file' ? 'outline' : 'default')}
        {/* Never on a page that did not open again: Try again runs the whole agent. */}
        {!failedReopen(r) && (r.reason !== 'needs-file' || file) && <Button key="try-again" variant={file && r.ask === null ? 'default' : 'outline'} data-typed-past="" disabled={busy || (file && r.ask !== null)} onClick={() => once('try-again', () => ctl.mutateAsync(false))}>Try again</Button>}
      </Actions>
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
      if (r.state === 'stopped') return restart();
      const res = await enqueue.mutateAsync([r.jobId]);
      if (!res.queued.length) setSkipped(skippedText(res.skipped));
      else onRun?.(res.queued[0].runId);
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
          {r.jobBack && !newer && <ConfirmButton label={copy.copies.applyAnyway} onConfirm={() => once('again', go)} />}
          {r.state === 'stopped' && <Button variant="ghost" data-typed-past="" disabled={pending('close') || pending('again')} onClick={() => once('close', () => act.mutateAsync({ id: r.id, action: 'close' }))}>Remove</Button>}
        </Row>
        {skipped && <p role="alert" className="text-xs text-lo">Couldn&apos;t start: {skipped}.</p>}
        {before && <Note>{copy.copies.runFootnote}</Note>}
      </>
    );
  }
  if (r.state === 'stopped') {
    const [bold, rest] = applyCopy.stopped(r.filled, r.keepOpenMin);
    const yours = youHave(r);
    return (
      <>
        {/* While the page is yours the grey line goes: the blue one above the page says what to do, once. */}
        {!yours && <Callout tone="muted"><b>{bold}</b> {rest}</Callout>}
        {line}
        {/* In the card, never in the bar: nothing that shuts the form stands where Stop did. */}
        <Row>{closeForm}</Row>
        {!yours && (
            <Actions>
              {takeButton(take)}
              {startOver()}
            </Actions>
        )}
        <Note>Answers you gave in this run are kept in Saved answers.</Note>
      </>
    );
  }
  if (r.state === 'closed' && r.reason === 'timed-out') {
    const [bold, rest] = applyCopy.timedOut(r.filled, r.keepOpenMin);
    return (
      <>
        <Callout tone="muted"><b>{bold}</b> {rest}</Callout>
        <Actions>{onClose && <CloseButton onClick={onClose} />}{takeAgain()}{startOver()}</Actions>
        <Note>Change the {plural(r.keepOpenMin, 'minute')} in <Button variant="link" className="h-auto p-0 text-xs underline" onClick={onSettings}>Settings, Apply for me</Button>.</Note>
      </>
    );
  }
  // Queued again, held until the other job's "Did it go through?" is answered: there is nothing to start over.
  if (r.state === 'closed' && r.reason === 'copy-pending') return <Callout tone="muted">{applyCopy.finished(r, '')}</Callout>;
  // Any other end (closed by you, crash, restart, removed, the job moved, ...) reads as the Finished row does.
  if (r.state === 'closed') return <><Callout tone="muted">{applyCopy.finished(r, '')}</Callout>{r.jobBack && <Actions>{takeAgain()}{startOver()}</Actions>}</>;
  return null;
}

/** The run's page, its cards and its steps: beside Applying's list, or the run screen that fills the page. */
export function ApplyPanel({ runId, mode, onMode, onClose, onOpenJob, onSettings, onProfile, onApplying, onChat, listShown, onRun, focus, messages, onAddToChat }: ApplyPanelProps) {
  useGuard();
  const { data: r, errorUpdateCount, isFetching, refetch } = useApplyRun(runId);
  const applyOn = useApplyEnabled();
  const compact = useCompact();
  const [bar, setBar] = useState<HTMLElement | null>(null);
  // Off, the panel is only the "Did it go through?" card: no queue line pointing at the Applying tab.
  const apply = useApply().data;
  const reopening = useReopening(runId);
  const waiting = apply?.queue ?? [];
  const queue = applyOn && !listShown ? waiting.filter((q) => q.id !== runId) : [];
  // A bar with no button holds places for a finger aimed at what stood there. 2 s after the run ended (at once, if it was first read
  // ended) it goes, and where it was takes no press for the usual time: what moves up there was not what was aimed at.
  // Only a phone's bar empties: beside the list the panel's own tools keep it.
  const over = r && (r.state === 'submitted' || r.state === 'closed');
  const open = useRef<number>(undefined);
  const [gone, setGone] = useState<number>();
  useEffect(() => {
    if (!r) return;
    if (!over) { open.current = r.id; setGone(undefined); return; }
    if (open.current !== r.id) { setGone(r.id); return; }
    const t = setTimeout(() => {
      const area = bar?.closest('[data-actions]'), panel = area?.closest('aside');
      if (area && panel && !area.querySelector('button')) {
        const a = area.getBoundingClientRect(), p = panel.getBoundingClientRect();
        spent(new DOMRect(p.x, a.y, p.width, p.bottom - a.y));
      }
      setGone(r.id);
    }, TIMES.late);
    return () => clearTimeout(t);
  }, [r?.id, over, bar]);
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

  // A move of the run takes away the button that asked for it (Stop, Take control): focus left on nothing goes to the heading, never to a button.
  const heading = useRef<HTMLHeadingElement>(null);
  const inside = useRef(false);
  const held = {
    onFocus: () => { inside.current = true; },
    onBlur: (e: React.FocusEvent) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) inside.current = false; },
  };
  useEffect(() => {
    if (inside.current && (!document.activeElement || document.activeElement === document.body)) heading.current?.focus({ preventScroll: true });
  }, [r?.state, r?.control, r?.turn, r?.questions.map((q) => q.fieldId).join(), r?.review?.page]);

  // Whether this run's own live frame is a web page (item 218). RunLive says it as it mounts too, so another run starts anew.
  const [loaded, setLoaded] = useState(false);

  // The same elements as the loaded panel around it, so what holds the panel holds it still once the run is read.
  const retried = useRef(false); // a Try again that works takes its own button away
  useEffect(() => {
    if (!r) return;
    const lost = !document.activeElement || document.activeElement === document.body;
    if (focus?.current || (retried.current && lost)) heading.current?.focus({ preventScroll: true });
    if (focus) focus.current = false;
    retried.current = false;
  }, [!!r]);

  if (!r) return (
    <Bar.Provider value={null}>
      <aside aria-label="Apply for me" className={cn('flex min-w-0 flex-1 flex-col bg-popover', compact && TOUCH)}>
        {/* The loaded panel's top bar, so nothing jumps when the run is read. A phone's Stop is at the bottom. */}
        <div className="border-b py-2">
          <div className="mx-auto flex w-full max-w-[760px] items-start gap-2 px-4">
            {compact ? <Button variant="ghost" className="-ml-2.5" aria-label="Back to Applying" onClick={onClose}><ChevronLeftIcon />Applying</Button> : <>
              <Button variant="outline" className="text-destructive" disabled>Stop</Button>
              <CloseButton className="ml-auto" onClick={onClose} />
            </>}
          </div>
        </div>
        <div className="mx-auto grid w-full max-w-[760px] justify-items-start gap-3 p-4">
          {/* Not isError: a refetch with no data is pending again, which would take Try again and its focus away. */}
          {errorUpdateCount > 0 ? (
            <>
              <p role="alert" className="text-sm text-muted-foreground">Could not load this run.</p>
              <Button variant="outline" disabled={isFetching} onClick={() => { retried.current = true; void refetch(); }}>Try again</Button>
            </>
          ) : (
            <div role="status" className="grid w-full gap-3">
              <span className="sr-only">Loading</span>
              <Skeleton className="h-6 w-2/3" />
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-40 w-full" />
            </div>
          )}
        </div>
      </aside>
    </Bar.Provider>
  );

  const left = r.state === 'stopped' && r.closeAt ? Date.parse(r.closeAt) - now : Infinity;
  const closingIn = left <= 60_000 ? mmss(left) : null;
  const company = r.company ?? '';
  const live = <RunLive key={r.id} runId={r.id} jobId={r.jobId} enabled={youHave(r)} you={youHave(r)} ended={ENDED.includes(r.state)} pageUrl={r.pageUrl} reloadable={r.state === 'stopped'} endedAt={r.endedAt} reopenOf={r.reopenOf} opening={r.opening} onLoaded={setLoaded} caption={(pictured, peeking, loadedPage) => caption(r, apply, pictured, peeking, reopening, loadedPage)} />;
  // What the run's buttons act on: a change of it is a new meaning for each of them (press.ts).
  const sig = [r.id, r.state, r.control, r.turn, r.reason, r.questions.map((q) => `${q.fieldId}:${q.label}`).join(), r.review && (r.review.key ?? r.review.page), closingIn != null, r.ask?.seq].join('|');
  // One Close per screen: a card draws its own only where the header has none (the phone's back, the full-screen run).
  const headerClose = !compact && mode !== 'expanded';
  const cardClose = headerClose ? undefined : onClose;
  const cards = <><StateCard r={r} loaded={loaded} closingIn={closingIn} onClose={cardClose} onSettings={onSettings} onOpenJob={onOpenJob} onProfile={onProfile} onRun={onRun} /><PanelCards run={r} onOpenJob={onOpenJob} onClose={cardClose} onSettings={onSettings} onProfile={onProfile} onAddToChat={onAddToChat} /></>;
  const steps = <StepList steps={r.steps} startedAt={r.startedAt} live={!ENDED.includes(r.state) && r.state !== 'stopped'} />;
  const chat = onChat && <Button variant="ghost" data-key="c" data-run-chat="" size="icon-lg" aria-label="Ask chat" title="Ask chat" onClick={() => onChat(r.jobId)}><MessageCircleIcon /></Button>;
  const toExpand = <Button ref={expand} variant="ghost" size="icon-lg" aria-label="Expand" title="Expand" onClick={() => onMode('expanded')}><Maximize2Icon /></Button>;

  if (mode === 'expanded') return (
    <section {...held} aria-label="Run screen" data-sig={sig} className={cn('grid min-h-0 min-w-0 flex-1 auto-rows-max grid-cols-[minmax(0,1fr)_360px] overflow-auto max-[900px]:grid-cols-1 min-[900px]:grid-rows-[auto_minmax(0,1fr)_auto] min-[900px]:overflow-hidden', WRAP, compact && TOUCH)}>
      {/* In sight however far either column, or the screen, is scrolled: Stop is always here. */}
      <div className="sticky top-0 z-20 col-span-full flex flex-wrap items-center gap-2 border-b bg-background px-3.5 py-2">
        <h2 ref={heading} tabIndex={-1} data-run-title className="text-base font-semibold [overflow-wrap:anywhere]">{company}</h2><span className="min-w-0 text-xs [overflow-wrap:anywhere] text-muted-foreground">· {r.title}</span>
        {/* On a phone the way back is first and at the far end, where Expand was pressed; Stop is not. */}
        <span className={cn('ml-auto flex flex-wrap items-center gap-1.5', compact && '-order-1 w-full justify-end')}>{compact ? null : <><RunStatePill r={r} /><span data-guard className="contents"><Take r={r} /><Stop r={r} /></span></>}
          {chat}
          <Button ref={back} variant="ghost" data-unguarded="" size="icon-lg" aria-label="Show the list" title="Show the list" onClick={() => onMode('side')}><Minimize2Icon /></Button>
          {!compact && <span data-guard className="contents"><HandBack r={r} /></span>}
        </span>
        {compact && <span data-guard className="flex w-full flex-wrap items-center gap-1.5"><RunStatePill r={r} /><Stop r={r} /><Take r={r} /><span className="ml-auto flex empty:hidden"><HandBack r={r} /></span></span>}
      </div>
      <div className="grid min-h-0 min-w-0 content-start gap-2.5 p-3.5 min-[900px]:overflow-y-auto">
        <div>{live}</div>
      </div>
      <aside aria-label="What the agent is doing" className="grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-3 border-l bg-popover p-3.5 max-[900px]:border-t max-[900px]:border-l-0 min-[900px]:overflow-y-auto">
        <h3 className="text-sm font-semibold">Agent</h3>
        <div data-guard className="contents">{cards}</div>
        {steps}
      </aside>
      <div className="sticky bottom-0 col-span-full self-end"><MessageBar /></div>
    </section>
  );

  // Stop on the left, the card's main action on the right: under the thumb on a phone, at the top elsewhere, where the panel's tools end the row.
  // A phone's bar is hidden with nothing to press. The tools are outside `data-guard`: they act on the panel, not the run.
  const actions = (
    <div data-actions className={cn('z-10 shrink-0 bg-popover py-2', gone === r.id ? '[&:not(:has(button))]:hidden' : !over && '[&:not(:has(button,[data-held]))]:hidden', compact ? 'border-t' : 'sticky top-0 border-b')}>
      {/* One row on the card's column: Stop, Hand back's own place beside it, the card's button at the far end. It wraps only where they do not fit; on a phone the
          bar stands at the bottom, so the second row goes above (reversed, start is the bottom edge) and Stop stays put. There two or more card buttons take a row of
          their own when they do not fit beside those places, rather than wrapping between themselves; a lone button stays beside them and wraps its label. A button
          counts as at most 8rem when the row is broken and grows back to its label, so a long one wraps its label too, not the row. Beside the list they wrap in
          place, so the tools stay put. */}
      <div className={cn('mx-auto flex w-full max-w-[760px] items-start gap-2 px-4', compact ? 'flex-wrap-reverse' : 'flex-wrap')}>
        <div data-guard className="contents">
          <Stop r={r} />
          <HandBack r={r} />
          <div ref={setBar} className={cn('flex min-w-0 flex-1 basis-32 flex-wrap justify-end gap-2 empty:hidden', compact && 'basis-24 has-[>:nth-child(2)]:basis-auto [&>button]:max-w-max! [&>button]:grow [&>button]:basis-32')} />
        </div>
        {!compact && <span className="ml-auto flex flex-wrap justify-end gap-1.5">{chat}{toExpand}<CloseButton onClick={onClose} /></span>}
      </div>
    </div>
  );
  return (
    <Bar.Provider value={bar}>
      <aside {...held} aria-label="Apply for me" data-sig={sig} className={cn('flex min-h-0 min-w-0 flex-1 flex-col overflow-auto bg-popover [overflow-anchor:none]', WRAP, compact ? cn(TOUCH, 'scroll-pb-32') : 'scroll-pt-28')}>
        {!compact && actions}
        <div className="mx-auto grid w-full max-w-[760px] grid-cols-[minmax(0,1fr)] content-start gap-4 px-4 py-4">
          <div className="grid gap-1.5">
            {/* A phone's run page covers the app's bar, so it says its own page. */}
            {compact && <h1 className="sr-only">Applying</h1>}
            {compact && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button variant="ghost" className="-ml-2.5" aria-label="Back to Applying" onClick={onClose}><ChevronLeftIcon />Applying</Button>
                <span className="ml-auto flex flex-wrap gap-1.5">{chat}{toExpand}</span>
              </div>
            )}
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <h2 ref={heading} tabIndex={-1} data-run-title className="text-xl font-semibold"><button type="button" title="Open the job" className="cursor-pointer text-left hover:underline" onClick={() => onOpenJob(r.jobId)}>{r.title}</button></h2>
                <p data-run-company className="text-sm">{company}</p>
              </div>
              <RunScore r={r} className="size-11 shrink-0 rounded-lg text-base" />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <RunStatePill r={r} />
            </div>
          </div>
          {queue.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 text-xs [overflow-wrap:anywhere] text-muted-foreground">
              {queue.length} more queued: {queue.map((q) => q.company).join(', ')} ·{' '}
              <Button variant="link" className="h-auto p-0 text-xs underline" onClick={onApplying}>See the list</Button>
            </div>
          )}
          {/* contents: the grid still lays the cards out. A box focused by keyboard is scrolled clear of the bar (Chrome ignores scroll-padding when it focuses a textarea). */}
          <div data-guard className="contents" onFocus={(e) => { if (e.target instanceof HTMLTextAreaElement) e.target.scrollIntoView({ block: 'nearest' }); }}>{cards}</div>
          <section aria-label="The form, live" className="grid grid-cols-[minmax(0,1fr)] gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold">The form, live</h3>
              {/* Where the card has no way of its own to take over. */}
              {!youHave(r) && (r.state === 'starting' || r.state === 'running' || (r.state === 'waiting' && r.turn === 'question')) && <span data-guard><Take r={r} /></span>}
            </div>
            {/* The whole page in sight under the bar, in a short window too. */}
            <div className="w-full min-[900px]:mx-auto min-[900px]:max-w-[calc(65dvh*1366/900)]">{live}</div>
          </section>
          {steps}
        </div>
        {compact && (
          // The message stands above the buttons, so they stay put when it comes and goes.
          <div className="sticky bottom-0 z-10 mt-auto">
            {messages && <MessageBar />}
            {actions}
          </div>
        )}
      </aside>
    </Bar.Provider>
  );
}
