import { createContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { XIcon } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { dismissMessage, holdMessage, justSaved, runUndo, SAVE_HOLDS, saveTaken, sendBox, typeBox, unsent, useCanUndo, useMessage } from '@/lib/messages';
import { focusLost, focusShown, undoOwnsFocus } from '@/lib/return-focus';
// A message's buttons hold what comes to stand under them.
import '@/lib/too-soon';
import { Kbd } from './Shortcuts';

// Sizes that must not grow with the text are in px: at 200% the three still share a row on a narrow phone.
const BUTTON = 'min-h-9 min-w-[44px] cursor-pointer rounded-sm px-[4px] font-semibold whitespace-nowrap outline-offset-2 outline-background focus-visible:outline-2 max-[839px]:min-h-[44px] [@media(height<480px)]:min-h-[44px] pointer-coarse:min-h-[44px]';

/** True where the open job holds the bar (above a phone's action bar, under a job beside the Board); else it is under the list. */
export const JobBar = createContext(false);

/** A pointer's press this soon after the bar appeared was aimed at what stood there before. */
const APPEARS = 350;
/** Where the bar last stood and since when: drawn again in the same place (the job around it was swapped), it has not just appeared. */
let stood: { at: string; since: number; gone: number; /** The box had the cursor. */ cursor?: [number, number] } | undefined;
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
  // Back to where the person was before the bar; never to a button, else to what is on screen.
  const leave = () => {
    if (from.current?.isConnected && !from.current.matches('button')) from.current.focus();
    if (focusLost(null) || box.current?.contains(document.activeElement)) focusShown();
  };
  useLayoutEffect(() => {
    if (!had.current || box.current?.contains(document.activeElement)) return;
    // A pending Undo pressed here places focus itself, so it goes first; a box asked for by another button takes it on its own.
    const owned = had.current === 'undo';
    had.current = false;
    const back = () => {
      if (owned && undoOwnsFocus()) return void setTimeout(back, 100);
      if (focusLost(null)) leave();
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
    const swapped = !!stood && performance.now() - stood.gone < 50;
    since.current = swapped && stood!.at === at ? stood!.since : performance.now();
    const node = box.current!;
    // Drawn elsewhere (the next job arriving) with the person typing: they go on typing.
    const field = node.querySelector<HTMLInputElement>('[data-message-box]');
    if (swapped && stood!.cursor && field) { field.focus(); field.setSelectionRange(...stood!.cursor); }
    // The bar takes room at the bottom: the row the person is on stays in sight above it.
    // (Looked at again: focus moves to the row in the passed one's place only once the list has settled.)
    // With the cursor already in the box, it is the row the person came from.
    const looks = [100, 400, 1000].map((ms) => setTimeout(() => (node.contains(document.activeElement) ? from.current : document.activeElement)?.closest('article[data-job-id]')?.scrollIntoView?.({ block: 'nearest' }), ms));
    return () => {
      // Still in the page here: the bar is being drawn elsewhere. Already out of it: the message ended, and the next one is new.
      const field = document.activeElement;
      stood = node.isConnected ? { at: place(node), since: since.current, gone: performance.now(), cursor: field instanceof HTMLInputElement && node.contains(field) ? [field.selectionStart!, field.selectionEnd!] : undefined } : undefined;
      looks.forEach(clearTimeout);
    };
  }, [up]);
  const early = () => performance.now() - since.current < APPEARS;
  // After a Save the bar keeps its height while it takes no press: a second tap at Save lands in it, and not on what lay under.
  const [tall, setTall] = useState(0);
  useEffect(() => {
    if (!tall) return;
    const t = setTimeout(() => setTall(0), SAVE_HOLDS);
    return () => clearTimeout(t);
  }, [tall]);
  // The text box always takes a press: the cursor there decides nothing, and without it the words typed next are shortcuts.
  const refuses = (e: MouseEvent) => (early() || justSaved()) && !(e.target as Element).matches('[data-message-box]');
  // Gone from the screen under the pointer, no leave is heard.
  useLayoutEffect(() => () => holdMessage(false), []);
  if (!m) return null;
  const button = (label: ReactNode, onClick: () => void, name?: string, undo?: boolean) => <button type="button" className={BUTTON} data-undo={undo || undefined} aria-label={name} title={name} onClick={onClick}>{label}</button>;
  return (
    <div
      ref={box} data-message-bar={m.error ? 'error' : ''}
      className="@container flex max-h-[40dvh] shrink-0 flex-wrap items-center justify-end gap-x-[4px] overflow-y-auto bg-foreground py-1 pr-[4px] pl-[12px] text-sm text-background"
      style={tall ? { minHeight: tall } : undefined}
      onMouseDownCapture={(e) => { if (refuses(e)) e.preventDefault(); }}
      onClickCapture={(e) => { if (e.detail > 0 && refuses(e)) { e.preventDefault(); e.stopPropagation(); } }}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') holdMessage(true); }} onPointerLeave={() => holdMessage(false)}
      onFocus={(e) => { had.current = e.target.hasAttribute('data-undo') ? 'undo' : 'other'; if (!e.currentTarget.contains(e.relatedTarget)) from.current = e.relatedTarget as HTMLElement | null; }}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) had.current = false; }}
    >
      {m.error && <span className="sr-only">Error: </span>}
      {/* A short screen still shows two lines of it. */}
      <span className="@max-[12rem]:-order-2 max-h-[max(2.25rem,calc(16dvh-2rem))] [@media(height<480px)]:max-h-[max(56px,2.25rem)] min-w-0 flex-1 basis-24 overflow-y-auto py-[8px] wrap-anywhere">{m.text}</span>
      {m.box && (
        // Its own row where the bar is narrow, after the message's buttons. In px: larger text must not take a row of a short screen.
        <form className="flex min-w-0 flex-[1_1_200px] items-center gap-x-[4px] py-[4px] @max-[576px]:order-last @max-[576px]:basis-full" onSubmit={(e) => {
          e.preventDefault();
          // Saved by key: to the heading, so a second Enter opens or presses nothing.
          if (!unsent(m.box)) return;
          saveTaken();
          setTall(box.current!.offsetHeight);
          focusShown();
          sendBox(true);
        }}>
          <span className="relative min-w-0 flex-1">
            <Input
              data-message-box data-own-escape aria-label={m.box.label} placeholder={m.box.placeholder} maxLength={m.box.maxLength} value={m.box.text} autoComplete="off" enterKeyHint="done"
              className="h-auto min-h-[36px] bg-card pr-6 text-foreground outline-offset-2 outline-background focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-solid md:text-base dark:bg-card max-[839px]:min-h-[44px] [@media(height<480px)]:min-h-[44px] pointer-coarse:min-h-[44px]"
              onChange={(e) => typeBox(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); leave(); } }}
            />
            {!m.box.text && <Kbd k="R" className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground" />}
          </span>
          {unsent(m.box) && <button type="submit" className={BUTTON}><span className="underline underline-offset-4">Save</span></button>}
        </form>
      )}
      {m.action && <span key={m.action.label} data-message-action={m.action.label.startsWith('Open') ? 'open' : ''} className="flex">{button(<span className="underline underline-offset-4">{m.action.label}</span>, () => { const act = m.action!.onClick; dismissMessage(); act(); })}</span>}
      {canUndo && <span key="undo" className="flex">{button(<><span className="underline underline-offset-4">Undo</span><Kbd k="Z" /></>, () => runUndo(m.undo), undefined, true)}</span>}
      <span key="x" className="flex @max-[12rem]:-order-1">{button(<XIcon aria-hidden className="mx-auto size-4" />, dismissMessage, 'Dismiss message')}</span>
    </div>
  );
}
