import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { covered, runUndo, typing } from '@/lib/messages';
import { DECIDES } from '@/api/hooks';

const KEY = 'jh.shortcuts';
const listeners = new Set<() => void>();
const on = () => { try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; } };
export function setShortcuts(v: boolean) {
  try { localStorage.setItem(KEY, v ? 'on' : 'off'); } catch { /* storage unavailable: the choice does not persist */ }
  listeners.forEach((l) => l());
}
export const useShortcutsOn = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, on);

/** The key beside a button, on a wide screen. Not on touch, not with shortcuts off. */
export function Kbd({ k, className }: { k: string; className?: string }) {
  return useShortcutsOn() ? <kbd aria-hidden="true" className={cn('ml-1 font-sans text-xs font-normal opacity-75 max-[839px]:hidden pointer-coarse:hidden [@media(height<480px)]:hidden', className)}>{k}</kbd> : null;
}

const LIST = [['J, K', 'Next, previous job'], ['P', 'Pass'], ['S', 'Snooze, then pick how long'], ['A', 'I applied'], ['O', 'Open post'], ['C', 'Ask about the job'], ['Z', 'Undo, one step at a time'], ['/', 'Find a job'], ['?', 'This list']];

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

function onJob(k: string) {
  const row = document.activeElement?.closest<HTMLElement>('article[data-job-id]');
  const id = row?.dataset.jobId;
  const open = view(id);
  if (open) return press(all(IN_VIEW[k], open)[0]);
  if (!row) return press(all(IN_VIEW[k], view() ?? document.createElement('div'))[0]);
  // The focused row, not the job on screen: its own button, else it is opened first.
  const own = all(`[data-key="${k}"]`, row)[0];
  if (own) return press(own);
  row.click();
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

/** The keys that decide on a job. */
const DECIDING = new Set(['p', 'a', 's', 'o']);

/** `atChat`: the person's own last press or key was in the chat. The app moving the focus does not change it. */
function handle(e: KeyboardEvent, qc: QueryClient, atChat: boolean) {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target instanceof Element ? e.target : null;
  const k = e.key.toLowerCase();
  // While typing, with a menu or a box open, or with a card picked up.
  if (typing(t) || t?.matches('input, textarea, select') || covered() || t?.matches('[aria-roledescription="draggable"][aria-pressed="true"]')) return;
  const nothing = !t || t === document.body || t === document.documentElement;
  const inside = !!t?.closest('[data-chat]');
  // Whatever is typed for the chat goes into its question box: focus moved now, the browser puts the character there. Never a shortcut, and
  // nothing at all when the chat has gone mid-sentence (a space then would press whatever the app put the focus on).
  if ((inside || atChat) && e.key.length === 1) {
    if (e.key === ' ' && inside && t!.closest('button, a, [role="region"]')) return; // the control's own key: press, scroll
    const box = document.querySelector<HTMLElement>('[data-chat] textarea');
    if (box) box.focus();
    else e.preventDefault();
    return;
  }
  // `/` and `?` by what was typed: many layouts need Shift for them.
  if (e.repeat || !on() || (e.shiftKey && k !== '?' && k !== '/')) return;
  if (DECIDING.has(k) && !nothing && !t.closest('[data-job-view], article[data-job-id]')) return;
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
    const step = view()?.querySelector<HTMLElement>(`[aria-label="${k === 'j' ? 'Next' : 'Previous'} job"]`);
    if (step) return press(step);
    if (!view()) press(document.activeElement?.closest<HTMLElement>('article[data-job-id]') ?? undefined);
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
    let atChat = false;
    const inChat = (e: Event) => e.target instanceof Element && !!e.target.closest('[data-chat]');
    // A menu or a box of its own says nothing about where the person is.
    const pressed = (e: Event) => { if (!(e.target instanceof Element && e.target.closest('[role="menu"], [role="dialog"]'))) atChat = inChat(e); };
    const focused = (e: Event) => { if (inChat(e)) atChat = true; };
    // The chat's own way out, by mouse or keys.
    const clicked = (e: Event) => { if (e.target instanceof Element && e.target.closest('[data-leave-chat]')) atChat = false; };
    // Tab and Escape are the person leaving. Read before the handler, which may act on this very key.
    const moved = (e: KeyboardEvent) => { if (e.key === 'Tab' || e.key === 'Escape') atChat = false; else if (inChat(e)) atChat = true; };
    const key = (e: KeyboardEvent) => handle(e, qc, atChat);
    const heard = [['pointerdown', pressed], ['focusin', focused], ['click', clicked], ['keydown', moved]] as const;
    for (const [type, f] of heard) document.addEventListener(type, f as EventListener, true);
    document.addEventListener('keydown', key);
    return () => {
      openList = () => undefined;
      for (const [type, f] of heard) document.removeEventListener(type, f as EventListener, true);
      document.removeEventListener('keydown', key);
    };
  }, [qc]);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent aria-describedby={undefined} className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader><DialogTitle>Keyboard shortcuts</DialogTitle></DialogHeader>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          {LIST.map(([k, what]) => <div key={k} className="contents"><dt className="font-semibold">{k}</dt><dd>{what}</dd></div>)}
        </dl>
        <p className="text-sm text-muted-foreground">None of these work from inside the chat: what you type there goes into your question. Escape closes the chat.</p>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-4.5 accent-primary" checked={enabled} onChange={(e) => setShortcuts(e.target.checked)} />Use single-letter shortcuts</label>
      </DialogContent>
    </Dialog>
  );
}
