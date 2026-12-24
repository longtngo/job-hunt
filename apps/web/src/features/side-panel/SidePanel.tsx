import { useEffect, useRef, useState } from 'react';
import { APPLY_OPEN_STATES, needsYouOf } from '@jh/shared';
import { useApply, useApplyEnabled, useJobs, useRunShown } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { ApplyPanel } from '../applying/ApplyPanel';
import { JobPicker } from './JobPicker';
import { MessageBar } from '@/features/shell/MessageBar';
import { usePanelCovers } from '@/lib/use-compact';
import { clampWidth, visible, type useSidePanel } from './useSidePanel';

type ApplyProps = Omit<React.ComponentProps<typeof ApplyPanel>, 'runId' | 'mode' | 'onMode' | 'onClose'>;
const STEP = 40;

/** Right of the app: a strip of tabs (Apply runs and side chats) over the active tab's view. */
export function SidePanel({ panel, expanded = false, renderChat, applyProps }: { panel: ReturnType<typeof useSidePanel>; /** A run fills the app area: below 900 px the panel steps aside (Back to side panel brings it back). */ expanded?: boolean; renderChat: (jobId: number, hidden: boolean, /** The message's row is the chat's to draw, above its box. */ bar: boolean) => React.ReactNode; applyProps: ApplyProps }) {
  const covers = usePanelCovers();
  const { state, dispatch, width, setWidth } = panel;
  const jobs = useJobs().data?.jobs;
  const apply = useApply().data;
  const applyOn = useApplyEnabled();
  const runShown = useRunShown();
  const [picking, setPicking] = useState(false);
  const el = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; w: number; now: number } | null>(null);
  // An overflowing strip (a phone) keeps the active tab in view, e.g. when 💬 reopens the panel on a tab scrolled off.
  useEffect(() => {
    if (state.open && state.active != null) document.getElementById(`side-tab-${state.active}`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [state.active, state.open]);
  // An apply tab is drawn only while Apply for me is on, or its run waits at "Did it go through?".
  const shown = visible(state).filter((i) => { const t = state.tabs[i]; return t.kind === 'chat' || runShown(t.runId); });
  if (!shown.length) return null;
  // The active tab may be a hidden apply run: the last shown tab stands in until one is picked (the one the app's address names: the reducer's close lands there).
  const cur = state.active != null && shown.includes(state.active) ? state.active : shown.at(-1)!;

  const runs = apply ? [...(apply.now ? [apply.now] : []), ...apply.queue, ...apply.finished] : [];
  const company = (jobId: number) => jobs?.find((j) => j.id === jobId)?.company ?? runs.find((r) => r.jobId === jobId)?.company ?? `Job ${jobId}`;
  const active = state.tabs[cur];
  const aJob = active && jobs?.find((j) => j.id === active.jobId);
  // "Open" is the repo's APPLY_OPEN_STATES (a `confirm` run sits in `finished`).
  const openRun = active && runs.find((r) => r.jobId === active.jobId && (APPLY_OPEN_STATES as readonly string[]).includes(r.state));
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (e.buttons === 0) return end(); // its pointerup was lost (a context menu took it)
    d.now = clampWidth(d.w + d.x - e.clientX, window.innerWidth);
    el.current?.style.setProperty('--side-panel-w', `${d.now}px`);
  };
  const end = () => {
    if (drag.current && drag.current.now !== drag.current.w) setWidth(drag.current.now);
    drag.current = null;
  };

  // Over an open chat the message sits above its box, so Send does not move.
  const chatBar = covers && state.open && !expanded && state.tabs[cur]?.kind === 'chat';
  return (
    <>
      <div
        role="separator" aria-orientation="vertical" aria-label="Resize the side panel" tabIndex={0} aria-valuemin={320} aria-valuemax={900} aria-valuenow={width}
        hidden={!state.open}
        className="w-1.5 shrink-0 cursor-col-resize touch-none bg-border hover:bg-ring focus-visible:bg-ring max-[900px]:hidden"
        onPointerDown={(e) => { if (e.button !== 0) return; e.currentTarget.setPointerCapture?.(e.pointerId); drag.current = { x: e.clientX, w: width, now: width }; }}
        onPointerMove={move} onPointerUp={end} onPointerCancel={end}
        onKeyDown={(e) => {
          // The panel is on the right: Left widens it, Right narrows it.
          if (e.key === 'ArrowLeft') setWidth(width + STEP);
          else if (e.key === 'ArrowRight') setWidth(width - STEP);
          else return;
          e.preventDefault();
        }}
      />
      <aside ref={el} aria-label="Side panel" hidden={!state.open} style={{ '--side-panel-w': `${width}px` } as React.CSSProperties} className={cn('flex min-h-0 w-(--side-panel-w) max-w-full shrink-0 flex-col bg-popover max-[900px]:w-auto max-[900px]:flex-1', expanded && 'max-[900px]:hidden')}>
        <div className="flex items-center gap-1 border-b px-2 py-1.5">
          <Button size="sm" variant="ghost" className="hidden max-[900px]:inline-flex" onClick={() => dispatch({ type: 'hide' })}>Back to app</Button>
          <div role="tablist" aria-label="Side panel" className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
            {shown.map((i) => {
              const t = state.tabs[i];
              const label = `${t.kind === 'apply' ? '🌐 Apply' : '💬 Chat'}: ${company(t.jobId)}`;
              const needs = t.kind === 'apply' && runs.some((r) => r.id === t.runId && needsYouOf(r));
              return (
                <span key={i} role="presentation" className={cn('flex shrink-0 items-center rounded-md border', i === cur ? 'bg-accent' : 'bg-transparent')}>
                  <button type="button" role="tab" id={`side-tab-${i}`} aria-controls={`side-tabpanel-${i}`} aria-selected={i === cur} className="flex items-center gap-1.5 px-2 py-1 text-[13px]" onClick={() => dispatch({ type: 'focus', index: i })}>
                    {label}
                    {needs && <span title="Needs you" className="size-2 rounded-full bg-mid" />}
                  </button>
                  <button type="button" aria-label={`Close ${label}`} className="px-1.5 py-1 text-xs text-muted-foreground hover:text-foreground" onClick={() => dispatch({ type: 'close', index: i })}>✕</button>
                </span>
              );
            })}
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="sm" variant="ghost" aria-label="New tab">＋</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {active && (
                <>
                  <DropdownMenuLabel>For {company(active.jobId)}{aJob ? ` · ${aJob.title}` : ''}</DropdownMenuLabel>
                  <DropdownMenuItem onSelect={() => dispatch({ type: 'openChat', jobId: active.jobId })}>Side chat</DropdownMenuItem>
                  {applyOn && <DropdownMenuItem disabled={!openRun} onSelect={() => openRun && dispatch({ type: 'openRun', runId: openRun.id, jobId: openRun.jobId })}>
                    Apply for me{!openRun && <span className="ml-auto text-xs text-muted-foreground">no run</span>}
                  </DropdownMenuItem>}
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuLabel>Other job</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => setPicking(true)}>Side chat about…</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {active?.kind === 'apply' && <Button size="sm" variant="ghost" aria-label="Expand" title="Full screen run view" onClick={() => dispatch({ type: 'setMode', runId: active.runId, mode: 'expanded' })}>⤢</Button>}
          <Button size="sm" variant="ghost" aria-label="Close the side panel" onClick={() => dispatch({ type: 'closeAll' })}>✕</Button>
        </div>
        {state.tabs.map((t, i) => {
          const on = i === cur;
          if (t.kind === 'chat') return <div key={`c${t.jobId}`} id={`side-tabpanel-${i}`} role="tabpanel" aria-labelledby={`side-tab-${i}`} hidden={!on} className="flex min-h-0 flex-1 flex-col">{renderChat(t.jobId, !on || !state.open, on && chatBar)}</div>;
          // An expanded or floating apply tab has no strip tab; every strip tab keeps its panel element, mounted only while active.
          if (t.mode !== 'side' || !runShown(t.runId)) return null;
          return (
            <div key={`a${t.runId}`} id={`side-tabpanel-${i}`} role="tabpanel" aria-labelledby={`side-tab-${i}`} hidden={!on} className="flex min-h-0 flex-1 flex-col">
              {on && state.open && <ApplyPanel {...applyProps} runId={t.runId} mode="tab" onMode={(m) => m !== 'tab' && dispatch({ type: 'setMode', runId: t.runId, mode: m })} onClose={() => dispatch({ type: 'close', index: i })} />}
            </div>
          );
        })}
        {/* Below 900 px the panel stands where the app was, the message's row with it. */}
        {covers && state.open && !expanded && !chatBar && <div className="mt-auto"><MessageBar /></div>}
      </aside>
      {picking && <JobPicker onClose={() => setPicking(false)} onPick={(jobId) => { dispatch({ type: 'openChat', jobId }); setPicking(false); }} />}
    </>
  );
}
