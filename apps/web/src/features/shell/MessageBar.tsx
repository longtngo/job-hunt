import { createContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import { XIcon } from 'lucide-react';
import { dismissMessage, holdMessage, runUndo, useCanUndo, useMessage } from '@/lib/messages';
import { focusLost, focusShown, undoOwnsFocus } from '@/lib/return-focus';
import { Kbd } from './Shortcuts';

const BUTTON = 'min-h-9 min-w-11 cursor-pointer rounded-sm px-2 font-semibold whitespace-nowrap outline-offset-2 outline-background focus-visible:outline-2 max-[839px]:min-h-11 [@media(height<480px)]:min-h-11 pointer-coarse:min-h-11';

/** True where the open job holds the bar (above a phone's action bar, under a job beside the Board); else it is under the list. */
export const JobBar = createContext(false);

/** Reads each message once. Mounted once for the whole app: the bar itself moves with the layout. */
export function Announcer() {
  const m = useMessage();
  return <p role="status" data-announcer="" className="sr-only">{m && <span key={m.key}>{m.text}{m.undo && '. Undo is available.'}</span>}</p>;
}

/** The message, in its own row of the layout: it covers nothing and never takes focus. */
export function MessageBar() {
  const m = useMessage();
  const canUndo = useCanUndo(m?.undo);
  const box = useRef<HTMLDivElement>(null);
  // Focus that was on a button of the bar which then went: back to where it came from, else to what is on screen.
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
      if (from.current?.isConnected) from.current.focus();
      if (focusLost(null)) focusShown();
    };
    // A frame later, once that box has it.
    requestAnimationFrame(back);
  });
  // Gone from the screen under the pointer, no leave is heard.
  useLayoutEffect(() => () => holdMessage(false), []);
  if (!m) return null;
  const button = (label: ReactNode, onClick: () => void, name?: string, undo?: boolean) => <button type="button" className={BUTTON} data-undo={undo || undefined} aria-label={name} onClick={onClick}>{label}</button>;
  return (
    <div
      ref={box} data-message-bar={m.error ? 'error' : ''}
      className="flex max-h-[40dvh] shrink-0 flex-wrap items-center justify-end gap-x-1 overflow-y-auto bg-foreground py-1 pr-1 pl-4 text-sm text-background"
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') holdMessage(true); }} onPointerLeave={() => holdMessage(false)}
      onFocus={(e) => { had.current = e.target.hasAttribute('data-undo') ? 'undo' : 'other'; if (!e.currentTarget.contains(e.relatedTarget)) from.current = e.relatedTarget as HTMLElement | null; }}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) had.current = false; }}
    >
      {m.error && <span className="sr-only">Error: </span>}
      <span className="min-w-0 flex-1 basis-24 py-2 wrap-anywhere">{m.text}</span>
      {m.action && <span key={m.action.label}>{button(<span className="underline underline-offset-4">{m.action.label}</span>, () => { const act = m.action!.onClick; dismissMessage(); act(); })}</span>}
      {canUndo && <span key="undo">{button(<><span className="underline underline-offset-4">Undo</span><Kbd k="Z" /></>, () => runUndo(m.undo), undefined, true)}</span>}
      <span key="x">{button(<XIcon aria-hidden className="mx-auto size-4" />, dismissMessage, 'Dismiss message')}</span>
    </div>
  );
}
