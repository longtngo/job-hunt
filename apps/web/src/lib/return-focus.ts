import { useRef } from 'react';

/** The box around a job: the side sheet, or the pane and the phone's page. */
export const HOST = '[role="dialog"], [data-job-host]';
/** Focus left on nothing: the body, or the box around the job itself, where it is put when the focused control goes away. */
export const focusLost = (near: Element | null) => { const a = document.activeElement; return !a || a === document.body || a === near?.closest(HOST); };

// The search results stand in for the page (and come before it in the document), so they are the panel while they show.
const panel = () => document.querySelector('[data-search-results], [role="tabpanel"][data-state="active"]');

/** A card's place in a `[data-focus-group]` list (the Rejected section): its neighbours' job ids, next ones first, and the group. */
type Near = { ids: string[]; group: Element };
const nearOf = (card: Element | null): Near | undefined => {
  const group = card?.closest('[data-focus-group]');
  if (!card || !group) return undefined;
  const all = [...group.querySelectorAll('article[data-job-id]')];
  const i = all.indexOf(card);
  return { ids: [...all.slice(i + 1), ...all.slice(0, i).reverse()].map((a) => a.getAttribute('data-job-id') ?? ''), group };
};

/** Focus for when the control the user acted from is gone: that job's card where it now is; else, in a focus group, the nearest card
 * still there (next first), else the group's heading; else the page's resting place (the Inbox heading, the phone Board's picked
 * column). preventScroll on a resting place: the user did not ask to go there. */
export function focusFallback(jobId?: string | null, near?: Near) {
  const card = jobId ? panel()?.querySelector<HTMLElement>(`article[data-job-id="${jobId}"]`) : null;
  if (card) return card.focus();
  const g = near?.group;
  const next = g && near?.ids.map((id) => g.querySelector<HTMLElement>(`article[data-job-id="${id}"]`)).find(Boolean);
  if (next) return next.focus();
  const home = g && document.getElementById(g.getAttribute('aria-labelledby') ?? '');
  (home || panel()?.querySelector<HTMLElement>('[data-focus-home]'))?.focus({ preventScroll: true });
}

/** Where focus goes when what had it is gone and nothing opened it: the page's resting place, else the side panel's tab (on a phone it
 * covers the page), else the page's heading. */
export function focusRest() {
  focusFallback();
  for (const sel of ['aside:not([hidden]) [role="tab"][aria-selected="true"]', 'header h1']) {
    if (!focusLost(null)) return;
    document.querySelector<HTMLElement>(sel)?.focus();
  }
}

/** The heading of what is shown: the job, the unread page, else the page's resting place. */
export function focusShown() {
  for (const h of document.querySelectorAll<HTMLElement>('[data-job-host]:not([hidden]) [data-job-title], [aria-label="Links that could not be read"] h2')) {
    h.focus({ preventScroll: true });
    if (document.activeElement === h) return;
  }
  (document.activeElement as HTMLElement | null)?.blur();
  focusRest();
}

// What had focus when focus went into the toasts: sonner focuses it again once they close (often the heading Archive itself focused).
// Every one is remembered: with several messages sonner can keep the first (a button it removes sends it no blur) while focus has since
// gone in from somewhere else.
let beforeToasts: Element | null = null;
const fromToasts = new WeakSet<Element>();
document.addEventListener('focusin', (e) => {
  const from = e.relatedTarget instanceof Element ? e.relatedTarget : null;
  if (e.target instanceof Element && e.target.closest('[data-sonner-toaster]') && !from?.closest('[data-sonner-toaster]')) {
    beforeToasts = from;
    if (from) fromToasts.add(from);
  }
}, true);

// The user's focus moves: a focus change in the same task as a pointerdown or keydown (the browser moves focus as their default action),
// never the app's to undo. A press that moves nothing (Shift, an arrow on a heading, a click on blank page) is not one. Typing in a field
// is one too, where focus already was (sonner may have put it there): a key on an editable field, or text entered (a paste, IME).
let moves = 0;
let pressing = false;
const editable = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || t.matches('input, textarea, select'));
for (const t of ['pointerdown', 'keydown']) document.addEventListener(t, () => { pressing = true; setTimeout(() => { pressing = false; }); }, true);
document.addEventListener('focusin', () => { if (pressing) moves++; }, true);
document.addEventListener('keydown', (e) => { if (editable(e.target)) moves++; }, true);
document.addEventListener('input', () => { moves++; }, true);

// A hand-back of focus the person did not cause (sonner's, when its last message leaves) never takes them off the control they moved to;
// it lands only where focus would else be on nothing. `theirs`: that control. `acting`: inside their own press, where the app may move focus.
let theirs: EventTarget | null = null;
let acting = false;
for (const t of ['pointerdown', 'pointerup', 'click', 'keydown']) document.addEventListener(t, () => { acting = true; setTimeout(() => { acting = false; }); }, true);
for (const t of ['keydown', 'input']) document.addEventListener(t, (e) => { if (editable(e.target)) theirs = e.target; }, true);
document.addEventListener('focusin', (e) => {
  if (pressing) theirs = e.target;
  else if (!acting && e.relatedTarget === theirs && theirs instanceof HTMLElement && theirs.isConnected && e.target instanceof Element && fromToasts.has(e.target)) theirs.focus({ preventScroll: true });
}, true);

/** Call at a press: returns a check, true once the user has moved focus off the pressed control while it was still on the page (a click
 * on another control or on blank page, a Tab). Focus lost because the control itself went away is not the user's move. */
export function watchMoved() {
  const at = document.activeElement;
  let moved = false;
  // A microtask later: a removed control may blur before it is detached.
  at?.addEventListener('blur', () => queueMicrotask(() => { if (at.isConnected) moved = true; }), { once: true });
  return () => moved;
}

/** After a control goes away: once `gone()` (frame by frame, 60 frames), run `act` if focus is lost (`lost`, by default on nothing)
 * and `moved()` (from `watchMoved`, taken when the removal is decided) is false. Never gone within the cap: nothing moves. */
export function afterGone(gone: () => boolean, act: () => void, moved: () => boolean, lost: () => boolean = () => focusLost(null)) {
  let left = 60;
  const look = () => {
    if (!gone()) return void (--left > 0 && requestAnimationFrame(look));
    if (!moved() && lost()) act();
  };
  requestAnimationFrame(look);
}

// Undos that have yet to place focus: the app's resting places wait for them.
let owed = 0;
export const undoOwnsFocus = () => owed > 0;

/** Call from a toast's Undo, at the press, with the undo's promise: once the job is back, focus its card or row (`sel`) without scrolling,
 * unless the user has moved focus since. Moved: a user focus move since the press, or focus on something other than body, what had it when
 * Undo was pressed, what sonner hands it back to, or `also` (where the caller's own code may have put it meanwhile). Waits for sonner's
 * hand-back (up to 2 s), so it cannot take focus from the card afterwards. */
export function focusAfterUndo(sel: string | (() => HTMLElement | null), undo: Promise<unknown>, also: () => (Element | null)[] = () => []) {
  const kept = new Set<Element | null>([null, document.body, document.activeElement, beforeToasts]);
  const moved = moves; // the Undo's own press (and its focus) comes before its click
  const find = () => (typeof sel === 'string' ? (panel() ?? document).querySelector<HTMLElement>(sel) : sel());
  owed++;
  void undo.then(() => {
    let tries = 40;
    const settle = () => {
      const a = document.activeElement;
      const el = find();
      if ((a?.closest('[data-sonner-toaster]') || !el) && --tries > 0) return void setTimeout(settle, 50);
      owed--;
      // Its card never showed (another view, or one behind the chat) and the pressed button went with its message: rest, not nothing.
      if (!el && moves === moved && focusLost(null)) return focusRest();
      const handed = !!a && fromToasts.has(a);
      if (!el || moves !== moved || !(kept.has(a) || handed || a?.closest('[data-sonner-toaster]') || also().includes(a))) return;
      el.focus({ preventScroll: true });
      const from = moves;
      // A list can draw after this (an answer is cached before it is rendered), which takes the card away: follow it for a second.
      const follow = (on: HTMLElement, left: number) => setTimeout(() => {
        if (moves !== from || !left) return;
        const next = !on.isConnected && focusLost(null) ? find() : null;
        next?.focus({ preventScroll: true });
        follow(next ?? on, left - 1);
      }, 50);
      follow(el, 20);
      // Sonner hands focus back from an effect cleanup that runs once its list unmounts, late on a busy machine: after the card has it.
      // Armed only while that hand-back is still to come (focus was not already on what it hands back to), it undoes it once, within
      // 2 s, and stands down at the user's first focus move.
      if (!beforeToasts || handed) return;
      const undoHandBack = (e: FocusEvent) => {
        if (moves !== from) return stop();
        if (!(e.target instanceof Element && fromToasts.has(e.target)) || e.relatedTarget !== el) return;
        stop();
        el.focus({ preventScroll: true });
      };
      const stop = () => { document.removeEventListener('focusin', undoHandBack, true); clearTimeout(t); };
      document.addEventListener('focusin', undoHandBack, true);
      const t = setTimeout(stop, 2000);
    };
    settle();
  }, () => void owed--);
}

type P = { onOpenAutoFocus?: (e: Event) => void; onCloseAutoFocus?: (e: Event) => void };

/** Radix returns focus to its Trigger; panels and dialogs opened from state have none. Give it back to what had focus on open. */
export function useReturnFocus(p: P) {
  const opener = useRef<{ el: HTMLElement; job: string | null; near?: Near } | null>(null);
  return {
    onOpenAutoFocus: (e: Event) => {
      const a = document.activeElement;
      const card = a instanceof HTMLElement ? a.closest('[data-job-id]') : null;
      opener.current = a instanceof HTMLElement && a !== document.body ? { el: a, job: card?.getAttribute('data-job-id') ?? null, near: nearOf(card) } : null;
      p.onOpenAutoFocus?.(e);
    },
    onCloseAutoFocus: (e: Event) => {
      p.onCloseAutoFocus?.(e);
      if (e.defaultPrevented) return;
      e.preventDefault();
      const o = opener.current;
      // Focus on a tab selects it: a tab no longer selected (the dialog switched the page; Safari leaves a clicked button unfocused,
      // so the tab is what had focus) is not given it back.
      if (o?.el.isConnected && !o.el.matches('[role="tab"][aria-selected="false"]')) o.el.focus();
      else if (o) focusFallback(o.job, o.near);
      else focusRest(); // opened by a link: nothing to give it back to
    },
  };
}
