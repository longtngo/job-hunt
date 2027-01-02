import { useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { covered, justSaved, runUndo, SAVED, typing, undoRuns } from '@/lib/messages';
import { DECIDES } from '@/api/hooks';
import { ChatOn } from '@/features/chat/live';

const KEY = 'jh.shortcuts';
const listeners = new Set<() => void>();
const on = () => { try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; } };
/** Whether the single-letter shortcuts are on: a key shows only while they are. */
export const shortcutsOn = on;
export function setShortcuts(v: boolean) {
  try { localStorage.setItem(KEY, v ? 'on' : 'off'); } catch { /* storage unavailable: the choice does not persist */ }
  listeners.forEach((l) => l());
}
export const useShortcutsOn = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, on);

/** The key beside a button, on a wide screen. Not on touch, not with shortcuts off, not while a chat takes the letters. */
export function Kbd({ k, className }: { k: string; className?: string }) {
  const chat = useContext(ChatOn).on !== null;
  return useShortcutsOn() && !chat ? <kbd aria-hidden="true" className={cn('ml-1 font-sans text-xs font-normal opacity-75 max-[840px]:hidden pointer-coarse:hidden [@media(height<480px)]:hidden', className)}>{k}</kbd> : null;
}

const LIST = [['J, K', 'Next, previous job'], ['P', 'Pass'], ['S', 'Snooze, then pick how long'], ['A', 'I applied'], ['R', 'Write in the message: a reason or a note'], ['O', 'Open post'], ['C', 'Ask about the job'], ['Z', 'Undo, one step at a time'], ['/', 'Find a job'], ['?', 'This list']];

let openList: () => void = () => undefined;
export const showShortcuts = () => openList();

const seen = (e: Element | null | undefined): e is HTMLElement => !!e && e.checkVisibility?.() !== false && !e.closest('[inert]');
const all = (sel: string, root: ParentNode = document) => [...root.querySelectorAll<HTMLElement>(sel)];
/** The job on screen, or nothing. */
const view = (id?: string) => all('[data-job-view]').find((v) => seen(v) && (id === undefined || v.dataset.jobView === id));

// A key presses the button that does it, so the button's own guards (a double press, a move still out, a place without it) hold for both.
const press = (b: HTMLElement | undefined) => {
  if (!b || (b as HTMLButtonElement).disabled) return;
  // With focus on nothing it goes to the button, as under a mouse: what follows the press then has somewhere to move it from.
  if (document.activeElement === document.body) b.focus({ preventScroll: true });
  // A menu's button opens on its own key, not on a click (the phone's sheet opens on a click).
  if (b.getAttribute('aria-haspopup') === 'menu' && !window.matchMedia('(width < 840px), (height < 480px)').matches) {
    b.focus();
    b.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  } else b.click();
};
const IN_VIEW: Record<string, string> = { p: '[data-key="p"]', a: '[data-key="a"]', s: '[data-key="s"]', o: '[data-key="o"]', c: '[data-key="c"]' };

/** The job a button belongs to: the one on screen, else the row it sits in. */
const jobIdOf = (el: HTMLElement) => {
  const id = el.closest('[data-job-view]')?.getAttribute('data-job-view') ?? el.closest('article[data-job-id]')?.getAttribute('data-job-id');
  return id === undefined ? null : Number(id);
};

/** The job's step button on screen (Previous or Next), or nothing. */
const stepButton = (word: 'Next' | 'Previous') => view()?.querySelector<HTMLElement>(`[aria-label="${word} job"]`);

/**
 * Which job a key would act on now, and the button that does it: half of the press, without pressing. Nothing when there is no focused
 * row and no job on screen. `open`: the focused row's job is the one on screen. `row`: the focused row has no such button yet, so the
 * row is opened first and the button pressed once it is there.
 */
export function jobActing(k: string): { job: number; el?: HTMLElement; open?: boolean; row?: HTMLElement } | null {
  const row = document.activeElement?.closest<HTMLElement>('article[data-job-id]');
  const id = row?.dataset.jobId;
  const open = view(id);
  // The job on screen's own id: with no row focused there is no row's id to take.
  if (open) return { job: Number(open.dataset.jobView), el: all(IN_VIEW[k], open)[0], open: true };
  if (!row) {
    const v = view();
    return v ? { job: Number(v.dataset.jobView), el: all(IN_VIEW[k], v)[0] } : null;
  }
  return { job: Number(id), el: all(`[data-key="${k}"]`, row)[0], row };
}

function onJob(k: string) {
  const at = jobActing(k);
  if (!at) return;
  if (at.el) return press(at.el);
  // The job on screen has no such button: nothing happens, as before.
  if (!at.row) return;
  // The focused row, not the job on screen: it is opened first.
  const id = String(at.job);
  at.row.click();
  // ponytail: waits up to 3 s for the job to load, and gives up if the person does anything else; upgrade path: the rows get these actions themselves.
  let left = 30;
  let moved = false;
  const move = () => { moved = true; };
  const MOVES = ['pointerdown', 'click', 'keydown', 'popstate'];
  MOVES.forEach((t) => window.addEventListener(t, move, true));
  const stop = () => MOVES.forEach((t) => window.removeEventListener(t, move, true));
  const look = () => {
    const v = view(id);
    if (!moved && !v && --left && !covered() && !typing(document.activeElement)) return void setTimeout(look, 100);
    stop();
    if (!moved && v) press(all(IN_VIEW[k], v)[0]);
  };
  setTimeout(look, 0);
}

/**
 * Whether the key a button offers would do what that button does now, so its tooltip may show it. The button's own guards hold here as
 * under a press: nothing with shortcuts off, a chat on screen taking the letters, a card picked up, the person typing, its own menu open,
 * or it disabled; and for a job's key, only on that job's buttons when this key would act on this job.
 */
export function keyShows(el: HTMLElement, qc: QueryClient): boolean {
  // The button shows the key as it is pressed (a letter is written here as it is seen); the engine knows it lowercased.
  const k = el.dataset.tipKey?.toLowerCase();
  if (!k || !on()) return false;
  if (all('[data-chat]').find(seen) || document.querySelector('[data-held]')) return false;
  if (textBox(document.activeElement)) return false;
  if (el.getAttribute('aria-expanded') === 'true') return false;
  // A button this repo holds back is held back with `aria-disabled` and a stopped click, not with the attribute.
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return false;
  if (k === '/') {
    const box = all('[data-search]').find(seen);
    return !!box && box === el && !(typing(box) && box === document.activeElement);
  }
  if (k === 'r') return !!all('[data-message-box]').find(seen);
  // Z takes back the newest step, whichever message's Undo it is: it shows while any would run.
  if (k === 'z') return !!el.closest('[data-message-bar]') && undoRuns() && !qc.isMutating({ mutationKey: DECIDES });
  if (k === 'j' || k === 'k') {
    if (window.matchMedia('(width < 840px), (height < 480px)').matches) return false;
    return stepButton(k === 'j' ? 'Next' : 'Previous') === el;
  }
  if (k in IN_VIEW) {
    const at = jobActing(k);
    return !!at && at.job === jobIdOf(el);
  }
  return false;
}

/** A menu or a box that is open. One on its way out is not: the chat has the letters back already. */
const OPEN = '[role="menu"]:not([data-state="closed"]), [role="listbox"], [role="dialog"][data-state="open"], [role="alertdialog"]:not([data-state="closed"])';

// When the person last typed: a key or a paste in a text box, a text box gone from under them, or a character swallowed after either.
let typed = 0;
/** Where the keys are the person's words. (A select and a select's button are none.) */
const textBox = (t: Element | null) => typing(t) && !t!.matches('select, button');

// Focus landed on a control that acts while the person was still typing: the Space or Enter of their sentence does not press it.
// Heard on the way down, before the control's own keys: a menu's trigger opens on its keydown, and a rule heard after that is too late.
function past(e: KeyboardEvent) {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  if ((e.key !== ' ' && e.key !== 'Enter') || Date.now() - typed >= 1500) return;
  if (!(e.target instanceof Element) || !e.target.closest('[data-typed-past]')) return;
  typed = Date.now();
  e.preventDefault();
  e.stopPropagation();
}

function handle(e: KeyboardEvent, qc: QueryClient) {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target instanceof Element ? e.target : null;
  const k = e.key.toLowerCase();
  // A text box and a picked-up card keep their keys.
  if (textBox(t) || document.querySelector('[data-held]')) return;
  // With a chat on screen every character is its question's. Else what follows typing does nothing until a pause: a box that Enter closed, a
  // chat that went, leave the person in mid-sentence.
  const chat = all('[data-chat]').find(seen);
  if (e.key.length === 1 && !document.querySelector(OPEN) && (chat || Date.now() - typed < 1500)) {
    // A space on a control is its own key: it presses or scrolls.
    if (chat && e.key === ' ' && t && (t.closest('button, a, input, summary, [role="button"], [role="region"]') || /auto|scroll/.test(getComputedStyle(t).overflow))) return;
    typed = Date.now();
    const box = chat?.querySelector('textarea');
    if (!box) return e.preventDefault();
    const previewing = box.hasAttribute('data-preview'); // asked before focus ends the preview
    box.focus(); // focus moved now, the browser puts the character there
    // Behind a preview the box keeps its caret: the character goes where the person left off.
    if (!previewing) box.setSelectionRange(box.value.length, box.value.length);
    return;
  }
  if (covered() || t?.matches('input, textarea, select')) return;
  // `/` and `?` by what was typed: many layouts need Shift for them.
  if (e.repeat || !on() || (e.shiftKey && k !== '?' && k !== '/')) return;
  if (k === '?') openList();
  else if (k === '/') {
    const box = all('[data-search]').find(seen);
    box?.focus();
    if (box && !typing(box)) box.click();
  } else if (k === 'z') {
    // A decision still out is the newest one: nothing older is taken back under it.
    if (!qc.isMutating({ mutationKey: DECIDES })) runUndo();
  } else if (k === 'j' || k === 'k') {
    if (window.matchMedia('(width < 840px), (height < 480px)').matches) return;
    const b = stepButton(k === 'j' ? 'Next' : 'Previous');
    if (b) return press(b);
    if (!view()) press(document.activeElement?.closest<HTMLElement>('article[data-job-id]') ?? undefined);
  } else if (k === 'r') {
    // The box in the message after a job was finished; with none, the key is nothing.
    const box = all('[data-message-box]').find(seen);
    if (!box) return;
    box.focus();
  } else if (k in IN_VIEW) onJob(k);
  else return;
  e.preventDefault();
}

/** The single-letter shortcuts, and their list with its off switch. Mounted once. */
export function Shortcuts() {
  const qc = useQueryClient();
  const enabled = useShortcutsOn();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    openList = () => setOpen(true);
    typed = 0;
    const key = (e: KeyboardEvent) => handle(e, qc);
    // Escape, Tab, a press (not the mouse's Back button) and the chat's own way out: the person has turned to something else (`away`), and
    // the shortcuts are theirs at once. A press into a text box is no turning away from it.
    let away = false;
    const left = (e: Event) => {
      if (!(e.type === 'keydown' ? ['Escape', 'Tab'].includes((e as KeyboardEvent).key) : e.type === 'pointerup' ? (e as PointerEvent).button < 3 : e.target instanceof Element && e.target.closest('[data-leave-chat]'))) return;
      // A press the message bar refuses after a Save is nothing at all.
      if (e.type === 'pointerup' && justSaved() && e.target instanceof Element && e.target.closest('[data-message-bar]')) return;
      typed = 0;
      away = e.type === 'keydown' || !textBox(e.target as Element);
    };
    // Every other key or a paste in a text box stamps, before the box's own handler can take it.
    const stamp = (e: Event) => {
      if (!textBox(e.target as Element) || ['Escape', 'Tab'].includes((e as KeyboardEvent).key)) return;
      away = false;
      if (e.type !== 'focusin') typed = Date.now();
    };
    // A Save that is taken is the end of the typing, by a key or a press alike.
    const saved = () => { away = false; typed = Date.now(); };
    // A box that goes by itself (a late save, a refetch) with the caret in it: the wait runs from then.
    const gone = (e: Event) => {
      const t = e.target as Element;
      if (textBox(t)) setTimeout(() => { if (!away && (!t.isConnected || t.checkVisibility?.() === false || t.matches(':disabled'))) typed = Date.now(); });
    };
    // Whose an Escape is, is asked before anything has acted on it; it closes the chat if nothing took it, last, on the window.
    let chatClose: HTMLElement | undefined;
    const whose = (e: KeyboardEvent) => {
      const t = e.target as Element;
      if (e.key === 'Escape') chatClose = covered() || typing(t) || t.closest?.('[data-own-escape]') || document.querySelector('[data-held]') ? undefined : all('[data-chat] [data-leave-chat]').find(seen);
    };
    const close = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // With focus on nothing, a preview in that chat is what Escape ends first.
      const previewed = e.target === document.body ? chatClose?.closest('[data-chat]')?.querySelector<HTMLElement>('textarea[data-preview]') : null;
      if (previewed) previewed.focus();
      else chatClose?.click();
    };
    // A select's button picks by the letters typed on it. With a chat on screen they are the chat's, before the select hears them.
    const trigger = (e: KeyboardEvent) => {
      const t = e.target as Element;
      if (e.key.length !== 1 || e.key === ' ' || !t.matches?.('button[role="combobox"]') || document.querySelector(OPEN) || !(all('[data-chat]').find(seen) || Date.now() - typed < 1500)) return;
      e.stopPropagation();
      handle(e, qc);
    };
    window.addEventListener('keydown', close);
    const heard = [['keydown', left, true], ['pointerup', left, true], ['click', left, true], ['keydown', stamp, true], ['paste', stamp, true], ['input', stamp, true], ['focusin', stamp, true], ['focusout', gone, true], ['keydown', whose, true], ['keydown', trigger, true], ['keydown', past, true], ['keydown', key, false], [SAVED, saved, false]] as const;
    for (const h of heard) document.addEventListener(...(h as [string, EventListener, boolean]));
    return () => {
      openList = () => undefined;
      window.removeEventListener('keydown', close);
      for (const h of heard) document.removeEventListener(...(h as [string, EventListener, boolean]));
    };
  }, [qc]);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent aria-describedby={undefined} className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader><DialogTitle>Keyboard shortcuts</DialogTitle></DialogHeader>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          {LIST.map(([k, what]) => <div key={k} className="contents"><dt className="font-semibold">{k}</dt><dd>{what}</dd></div>)}
        </dl>
        <p className="text-sm text-muted-foreground">With a chat open, what you type goes into the question. Escape closes the chat.</p>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-4.5 accent-primary" checked={enabled} onChange={(e) => setShortcuts(e.target.checked)} />Use single-letter shortcuts</label>
      </DialogContent>
    </Dialog>
  );
}
