import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { keyShows, shortcutsOn } from './Shortcuts';

/** How long the tooltip waits under the mouse, how long after one closed the next opens at once, and how long a pointer that left gets. */
const WAIT = 400;
const WARM = 300;
const LEAVE = 150;
/** How far from an edge it stays whole, and the gap it keeps from its button. */
const EDGE = 8;
const GAP = 6;

/** What a button offers the tooltip: its name, what pressing it does, and the key that does it. Its `title` is none of these now. */
export const tip = (name: string, does?: string, key?: string) => ({ 'data-tip': name, ...(does ? { 'data-tip-does': does } : {}), ...(key ? { 'data-tip-key': key } : {}) });

type Shown = { el: HTMLElement; name: string; does?: string; key?: string };

/** Whether the button carries its name in words a person reads. With shortcuts off such a button gets no tooltip: its name is already
 * there. An icon's own label is not words on the screen, and a box's placeholder is. */
function worded(el: HTMLElement) {
  const c = el.cloneNode(true) as HTMLElement;
  c.querySelectorAll('[aria-hidden="true"], .sr-only').forEach((n) => n.remove());
  if (c.textContent!.trim()) return true;
  return el instanceof HTMLInputElement && el.placeholder.trim() !== '';
}

/**
 * Whose the focus is. A press says the pointer, a key says the keyboard, and only the keyboard's focus gets a tooltip: a mouse's focus
 * lands on a button the person has just taken, and a tooltip there is noise. (`:focus-visible` is the browser's own word for it, and
 * jsdom's is not: its selector engine answers from the last event it saw, so the same focus is one thing or another across a file.)
 */

/** Where the tooltip goes: left of a list row (it covers no other button of the row), above the job's bar and the message, below the rest. */
const sideOf = (el: HTMLElement) =>
  el.closest('article[data-job-id]') ? 'left' : el.closest('[data-message-bar], [role="toolbar"]') ? 'above' : 'below';

/**
 * One tooltip for the whole app, mounted once: 200 rows hold no listeners of their own. It listens on the document for what the pointer
 * and the keyboard do, and draws a single button's name, what it does and the key that does it. What the key would do is asked of the
 * shortcut engine, so a tooltip never offers a key that would act on another job.
 */
export function KeyTip() {
  const qc = useQueryClient();
  const [shown, setShown] = useState<Shown | null>(null);
  const cur = useRef<Shown | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const wait = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const leave = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const watch = useRef<MutationObserver | undefined>(undefined);
  const warm = useRef(0);
  // No key has been pressed yet, so nothing focused is the keyboard's: the page's own focus on load draws no tooltip.
  const keys = useRef(false);

  const stop = useCallback(() => {
    if (wait.current !== undefined) { clearTimeout(wait.current); wait.current = undefined; }
    if (leave.current !== undefined) { clearTimeout(leave.current); leave.current = undefined; }
    watch.current?.disconnect();
    watch.current = undefined;
  }, []);

  const hide = useCallback(() => {
    stop();
    // One that closed warms the next: moving on to another button shows at once.
    if (cur.current) warm.current = Date.now();
    if (cur.current) { cur.current = null; setShown(null); }
  }, [stop]);

  const show = useCallback((el: HTMLElement) => {
    const name = el.dataset.tip;
    // A menu of its own is open: its rows carry their keys, and the tooltip would cover them.
    if (name === undefined || el.getAttribute('aria-expanded') === 'true') return;
    if (!shortcutsOn() && worded(el)) return;
    stop();
    const next: Shown = { el, name, does: el.dataset.tipDoes, key: keyShows(el, qc) ? el.dataset.tipKey : undefined };
    cur.current = next;
    setShown(next);
    // The button can go from under it (Pass takes its row away): the tooltip goes with it.
    watch.current = new MutationObserver(() => { if (cur.current && !cur.current.el.isConnected) hide(); });
    watch.current.observe(document.body, { subtree: true, childList: true });
  }, [qc, stop, hide]);

  useEffect(() => {
    const over = (e: Event) => {
      const t = e.target instanceof Element ? e.target : null;
      // Never for a touch: a finger has no hover, and its press is the button's own.
      if (!t || (e as PointerEvent).pointerType === 'touch') return;
      // Onto the tooltip itself: what it covers stays, as it does while the pointer is on the button.
      if (t.closest('[data-tip-shown]')) return;
      const b = t.closest<HTMLElement>('[data-tip]');
      if (b === cur.current?.el) return;
      // From one part of the button to another (its icon to its word): the mouse never left, so one a press closed stays closed.
      const from = (e as PointerEvent).relatedTarget;
      if (b && from instanceof Node && b.contains(from)) return;
      if (b) {
        hide();
        wait.current = setTimeout(() => show(b), Date.now() - warm.current < WARM ? 0 : WAIT);
      } else {
        stop();
        if (cur.current) leave.current = setTimeout(hide, LEAVE);
      }
    };
    const focus = (e: Event) => {
      const t = e.target instanceof Element ? e.target : null;
      const b = t?.closest<HTMLElement>('[data-tip]');
      // At once, and only for the keyboard: a box keeps its caret, and a mouse's focus is not turning to it.
      if (!b || !keys.current || b instanceof HTMLInputElement) return;
      hide();
      show(b);
    };
    const away = () => hide();
    // A press is the pointer's: whatever lands the focus next is not the keyboard's.
    const taken = () => { keys.current = false; hide(); };
    // Whose an Escape is, is asked before anything has acted on it: with one showing, it closes the tooltip and nothing else. Stopping the
    // whole event, not only its road: a dialog's or a menu's own listener stands on this same document, and a stop that leaves it there
    // would let it take the Escape too.
    const esc = (e: KeyboardEvent) => {
      keys.current = true;
      if (e.key !== 'Escape' || !cur.current) return;
      hide();
      e.stopImmediatePropagation();
    };
    document.addEventListener('pointerover', over);
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', away);
    document.addEventListener('pointerdown', taken, true);
    document.addEventListener('scroll', away, true);
    document.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('pointerover', over);
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', away);
      document.removeEventListener('pointerdown', taken, true);
      document.removeEventListener('scroll', away, true);
      document.removeEventListener('keydown', esc, true);
      // Nothing of the page is left running: a wait or a closing delay must not fire after it.
      stop();
      cur.current = null;
    };
  }, [hide, show, stop]);

  useLayoutEffect(() => {
    const t = box.current;
    const s = shown;
    if (!t || !s) return;
    const r = s.el.getBoundingClientRect();
    const w = t.offsetWidth;
    const h = t.offsetHeight;
    const side = sideOf(s.el);
    let x = side === 'left' ? r.left - w - GAP : r.left + r.width / 2 - w / 2;
    let y = side === 'left' ? r.top + r.height / 2 - h / 2 : side === 'above' ? r.top - h - GAP : r.bottom + GAP;
    // Flipped to stay whole on the screen: a bar at the top edge takes it below, one at the bottom takes it above.
    if (side !== 'left') {
      if (y < EDGE) y = r.bottom + GAP;
      if (y + h > window.innerHeight - EDGE) y = r.top - h - GAP;
    }
    x = Math.min(Math.max(x, EDGE), Math.max(EDGE, window.innerWidth - w - EDGE));
    y = Math.min(Math.max(y, EDGE), Math.max(EDGE, window.innerHeight - h - EDGE));
    t.style.left = `${Math.round(x)}px`;
    t.style.top = `${Math.round(y)}px`;
  }, [shown]);

  if (!shown) return null;
  return createPortal(
    <div ref={box} role="tooltip" data-tip-shown="" className="fixed z-50 w-max max-w-[min(260px,100vw-16px)] rounded-lg bg-foreground px-2.5 py-1.5 text-background shadow-lg">
      <div className="flex items-center gap-2 text-[0.8125rem] leading-snug font-semibold">
        <span>{shown.name}</span>
        {shown.key && (
          <kbd aria-hidden="true" className="inline-flex min-h-[22px] min-w-[22px] items-center justify-center rounded-[5px] border border-border bg-card px-1.5 text-xs font-semibold text-card-foreground [border-bottom-width:3px]">{shown.key}</kbd>
        )}
      </div>
      {shown.does && <div className="mt-0.5 text-xs leading-snug opacity-85">{shown.does}</div>}
    </div>,
    document.body,
  );
}