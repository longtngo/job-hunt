import { useRef } from 'react';

/** The box around a job: the side sheet, or the pane and the phone's page. */
export const HOST = '[role="dialog"], [data-job-host]';
/** Focus left on nothing: the body, or the box around the job itself, where it is put when the focused control goes away. */
export const focusLost = (near: Element | null) => { const a = document.activeElement; return !a || a === document.body || a === near?.closest(HOST); };

/** What stands for the page: the search results, else a company's list, else the page itself. */
export const panel = () => document.querySelector('[data-search-results]') ?? document.querySelector('[data-company-list]') ?? document.querySelector('[role="tabpanel"][data-state="active"]');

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

/** Where focus goes when what had it is gone and nothing opened it: the page's resting place, else the chat's heading (on a phone it
 * covers the page), else the page's heading. */
export function focusRest() {
  focusFallback();
  // Then the empty Inbox or Board's heading: a screen of its own, outside the tabs, so no `panel()`.
  // Last, the page itself: Finished, Settings and Activity have no heading that takes it.
  for (const sel of ['[data-chat-title]', '[data-focus-home]', 'header h1', '[role="tabpanel"][data-state="active"]']) {
    if (!focusLost(null)) return;
    document.querySelector<HTMLElement>(sel)?.focus();
  }
}

/** The heading of what is shown: the job, a company's research, the unread page, else the page's resting place. */
export function focusShown() {
  for (const h of document.querySelectorAll<HTMLElement>('[data-job-host]:not([hidden]) [data-job-title], [data-company-about], [aria-label="Links that could not be read"] h2')) {
    h.focus({ preventScroll: true });
    if (document.activeElement === h) return;
  }
  (document.activeElement as HTMLElement | null)?.blur();
  focusRest();
}

// The user's focus moves: a focus change in the same task as a pointerdown or keydown (the browser moves focus as their default action),
// never the app's to undo. A press that moves nothing (Shift, an arrow on a heading, a click on blank page) is not one. Typing in a field
// is one too, where focus already was: a key on an editable field, or text entered (a paste, IME).
let moves = 0;
let pressing = false;
const editable = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || t.matches('input, textarea, select'));
for (const t of ['pointerdown', 'keydown']) document.addEventListener(t, () => { pressing = true; setTimeout(() => { pressing = false; }); }, true);
document.addEventListener('focusin', () => { if (pressing) moves++; }, true);
document.addEventListener('keydown', (e) => { if (editable(e.target)) moves++; }, true);
document.addEventListener('input', () => { moves++; }, true);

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

/** Call from an Undo, at the press, with the undo's promise: once the job is back, focus its card or row (`sel`) without scrolling,
 * unless the user has moved focus since. Moved: a user focus move since the press, or focus on something other than body, what had it when
 * Undo was pressed, the message, or `also` (where the caller's own code may have put it meanwhile). */
export function focusAfterUndo(sel: string | (() => HTMLElement | null), undo: Promise<unknown>, also: () => (Element | null)[] = () => []) {
  const kept = new Set<Element | null>([null, document.body, document.activeElement]);
  const moved = moves; // the Undo's own press (and its focus) comes before its click
  const find = () => (typeof sel === 'string' ? (panel() ?? document).querySelector<HTMLElement>(sel) : sel());
  owed++;
  void undo.then(() => {
    let tries = 40;
    const settle = () => {
      if (typeof document === 'undefined') return; // the page is gone (a test that ended): nothing left to focus
      const el = find();
      if (!el && --tries > 0) return void setTimeout(settle, 50);
      owed--;
      const a = document.activeElement;
      // Its card never showed (another view, or one behind the chat) and focus is on nothing: what is shown takes it.
      // So too where the person moved meanwhile and what they moved to has gone (a second press of the Undo): never nothing.
      if ((!el || moves !== moved) && focusLost(null)) return focusShown();
      if (!el || moves !== moved || !(kept.has(a) || a?.closest('[data-message-bar]') || also().includes(a!))) return;
      el.focus({ preventScroll: true });
      const from = moves;
      // A list can draw after this (an answer is cached before it is rendered), which takes the card away: follow it for a second.
      const follow = (on: HTMLElement, left: number) => setTimeout(() => {
        if (typeof document === 'undefined' || moves !== from || !left) return;
        const next = !on.isConnected && focusLost(null) ? find() : null;
        next?.focus({ preventScroll: true });
        follow(next ?? on, left - 1);
      }, 50);
      follow(el, 20);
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
