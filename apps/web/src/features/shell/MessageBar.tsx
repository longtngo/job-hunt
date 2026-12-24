import { createContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import { XIcon } from 'lucide-react';
import { dismissMessage, holdMessage, runUndo, useCanUndo, useMessage } from '@/lib/messages';
import { focusLost, focusShown, undoOwnsFocus } from '@/lib/return-focus';
import { Kbd } from './Shortcuts';

// Sizes that must not grow with the text are in px: at 200% the three still share a row on a narrow phone.
const BUTTON = 'min-h-9 min-w-[44px] cursor-pointer rounded-sm px-[4px] font-semibold whitespace-nowrap outline-offset-2 outline-background focus-visible:outline-2 max-[839px]:min-h-[44px] [@media(height<480px)]:min-h-[44px] pointer-coarse:min-h-[44px]';

/** True where the open job holds the bar (above a phone's action bar, under a job beside the Board); else it is under the list. */
export const JobBar = createContext(false);

/** A pointer's press this soon after the bar appeared was aimed at what stood there before. */
const APPEARS = 350;
/** Where the bar last stood and since when: drawn again in the same place (the job around it was swapped), it has not just appeared. */
let stood: { at: string; since: number; gone: number } | undefined;
const place = (e: Element) => { const r = e.getBoundingClientRect(); return `${r.x},${r.y},${r.width}`; };

/** Reads each message once. Mounted once for the whole app: the bar itself moves with the layout. `aria-live` as an attribute: an open
 * dialog hides the rest of the app from a screen reader, all but the live regions so marked. */
export function Announcer() {
  const m = useMessage();
  return <p role="status" aria-live="polite" data-announcer="" className="sr-only">{m && <span key={m.key}>{m.error && 'Error: '}{m.text}{m.undo && `${/[.!?]$/.test(m.text) ? '' : '.'} Undo is available.`}</span>}</p>;
}

/** The message, in its own row of the layout: it covers nothing and never takes focus. */
export function MessageBar() {
  const m = useMessage();
  const canUndo = useCanUndo(m?.undo);
  const box = useRef<HTMLDivElement>(null);
  // Focus that was on a button of the bar which then went: back to where it came from, else (or if that is a button, which a second Enter
  // would press) to what is on screen.
  const had = useRef<false | 'undo' | 'other'>(false);
  const from = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!had.current || box.current?.contains(document.activeElement)) return;
    // A pending Undo pressed here places focus itself, so it goes first; a box asked for by another button takes it on its own.
    const owned = had.current === 'undo';
    had.current = false;
    const back = () => {
      if (owned && undoOwnsFocus()) return void setTimeout(back, 100);
      if (!focusLost(null)) return;
      if (from.current?.isConnected && !from.current.matches('button')) from.current.focus();
      if (focusLost(null)) focusShown();
    };
    // A frame later, once that box has it.
    requestAnimationFrame(back);
  });
  const up = !!m;
  const since = useRef(0);
  useLayoutEffect(() => {
    if (!up) return;
    const at = place(box.current!);
    // ponytail: "the same swap" is gone under 50 ms ago; a message that left and another that came a frame later, in one place, shares the guard.
    since.current = stood && stood.at === at && performance.now() - stood.gone < 50 ? stood.since : performance.now();
    const node = box.current!;
    // The bar takes room at the bottom: the row the person is on stays in sight above it.
    // (Looked at again: focus moves to the row in the passed one's place only once the list has settled.)
    const looks = [100, 400, 1000].map((ms) => setTimeout(() => document.activeElement?.closest('article[data-job-id]')?.scrollIntoView?.({ block: 'nearest' }), ms));
    return () => {
      // Still in the page here: the bar is being drawn elsewhere. Already out of it: the message ended, and the next one is new.
      stood = node.isConnected ? { at: place(node), since: since.current, gone: performance.now() } : undefined;
      looks.forEach(clearTimeout);
    };
  }, [up]);
  const early = () => performance.now() - since.current < APPEARS;
  // Gone from the screen under the pointer, no leave is heard.
  useLayoutEffect(() => () => holdMessage(false), []);
  if (!m) return null;
  const button = (label: ReactNode, onClick: () => void, name?: string, undo?: boolean) => <button type="button" className={BUTTON} data-undo={undo || undefined} aria-label={name} title={name} onClick={onClick}>{label}</button>;
  return (
    <div
      ref={box} data-message-bar={m.error ? 'error' : ''}
      className="@container flex max-h-[40dvh] shrink-0 flex-wrap items-center justify-end gap-x-[4px] overflow-y-auto bg-foreground py-1 pr-[4px] pl-[12px] text-sm text-background"
      onMouseDownCapture={(e) => { if (early()) e.preventDefault(); }}
      onClickCapture={(e) => { if (e.detail > 0 && early()) { e.preventDefault(); e.stopPropagation(); } }}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') holdMessage(true); }} onPointerLeave={() => holdMessage(false)}
      onFocus={(e) => { had.current = e.target.hasAttribute('data-undo') ? 'undo' : 'other'; if (!e.currentTarget.contains(e.relatedTarget)) from.current = e.relatedTarget as HTMLElement | null; }}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) had.current = false; }}
    >
      {m.error && <span className="sr-only">Error: </span>}
      <span className="@max-[12rem]:-order-2 max-h-[max(2.25rem,calc(16dvh-2rem))] min-w-0 flex-1 basis-24 overflow-y-auto py-[8px] wrap-anywhere">{m.text}</span>
      {m.action && <span key={m.action.label}>{button(<span className="underline underline-offset-4">{m.action.label}</span>, () => { const act = m.action!.onClick; dismissMessage(); act(); })}</span>}
      {canUndo && <span key="undo">{button(<><span className="underline underline-offset-4">Undo</span><Kbd k="Z" /></>, () => runUndo(m.undo), undefined, true)}</span>}
      <span key="x" className="@max-[12rem]:-order-1">{button(<XIcon aria-hidden className="mx-auto size-4" />, dismissMessage, 'Dismiss message')}</span>
    </div>
  );
}
