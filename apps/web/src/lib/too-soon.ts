import { useLayoutEffect, useRef } from 'react';

/** A finger's press this soon after a question took a button's place was aimed at what stood there before (a double tap). A key press is meant. */
export const tooSoon = (e: { detail: number }, since: number, ms = 800, keys = false) => (keys || e.detail > 0) && Date.now() - since < ms;
/** What is being handled now is a click by a finger or the mouse, not a key: for code that is not handed the event. */
export const byPointer = () => ((window.event as UIEvent | undefined)?.detail ?? 0) > 0;
/** A refused press shows on its button for a moment. Seen, not read: an outline moves nothing, says nothing to a screen reader and is no motion. */
export const refused = (b: Element) => {
  const outline = { outline: '3px solid var(--mid)', outlineOffset: '2px' };
  b.animate?.([outline, outline], { duration: 350 });
};
type Press = { detail: number; currentTarget: Element };
/** `tooSoon`, and a refused press shows. */
export const justBefore = (e: Press, since: number, ms?: number, keys?: boolean) => {
  const soon = tooSoon(e, since, ms, keys);
  if (soon) refused(e.currentTarget);
  return soon;
};
/**
 * A row that goes brings the next one up under the pointer: a double press on its delete took two. `rows`: which there are, by id (where
 * a row has none and a removal always drops the count, by index). Ask it with the press: true says a row went just before (from when it
 * left the screen, not when the request was sent), and shows the outline.
 */
export function useRowGone(rows: readonly unknown[], { ms, keys }: { ms?: number; keys?: boolean } = {}) {
  const had = useRef(rows), at = useRef(-Infinity);
  useLayoutEffect(() => {
    const now = new Set(rows);
    if (had.current.some((r) => !now.has(r))) at.current = Date.now();
    had.current = rows;
  });
  return (e: Press) => justBefore(e, at.current, ms, keys);
}

/** For a button that may have just appeared or moved under the pointer, with what `key` says of it: ask with the press, true says it
 * changed just before, and shows the outline. */
export function useJustChanged(key: unknown) {
  const at = useRef(-Infinity);
  useLayoutEffect(() => { at.current = Date.now(); }, [key]);
  return (e: Press) => justBefore(e, at.current);
}

/** For what the person's own press redraws: call `redrawn` once it has; ask with a press, true says that was just before. What changes
 * by itself holds nothing. `ms` and `keys`: where a control takes the pressed one's place and takes it back (the job's other posts, × and
 * Undo) the hold is shorter, to be pressed again at will, and holds a key press too. */
export function useOwnRedraw({ ms, keys }: { ms?: number; keys?: boolean } = {}) {
  const at = useRef(-Infinity);
  return [() => { at.current = Date.now(); }, (e: Press) => justBefore(e, at.current, ms, keys)] as const;
}

/**
 * What a message's button leaves behind is not pressed by the second tap meant for that button: for `HELD_FOR` ms no press within `NEAR`
 * px of it is taken on anything that can apply or decide (every button, menu item, list row and card). A job opened from a message (its
 * "Open" button, however pressed) brings a whole page under the finger: then no finger's press is taken anywhere for as long. The keyboard
 * (no pointer) and Stop are never held, nor the message's own buttons, the app's bars, tabs or links.
 */
export const HELD_FOR = 2000;
const NEAR = 40;
const HELD = 'button, article, [role="button"], [role^="menuitem"], [role="option"]';
const FREE = '[data-message-bar], [data-stop], [role="tab"], header, nav'; // the app's own bars only go somewhere
let fingers = -Infinity;
let mouse: { r: DOMRect; until: number } | undefined;
/** The kind of the last pointer down, for a click that does not say. Anything but a mouse counts as a finger. */
let down = '';
const isMouse = (e: MouseEvent) => ((e as PointerEvent).pointerType || down) === 'mouse';

/** What a press on `e`'s target would reach that is held just now. */
function held(e: MouseEvent) {
  const t = (e.target as Element).closest?.(HELD);
  if (!t || t.closest(FREE)) return null;
  const now = performance.now();
  if (!isMouse(e) && now < fingers) return t;
  if (!mouse || now >= mouse.until) return null;
  const { r } = mouse, x = e.clientX, y = e.clientY;
  return x >= r.left - NEAR && x <= r.right + NEAR && y >= r.top - NEAR && y <= r.bottom + NEAR ? t : null;
}

/**
 * A double tap's second press lands on what the first one opened. Each entry of a menu, sheet or submenu, and each suggested question,
 * takes no pointer press for `OPENED_FOR` ms from when it is drawn; one within `SPOT` px of the press that opened it, for `SPOT_FOR` ms.
 * The options of a select too. Keys are never held.
 */
export const OPENED_FOR = 800;
export const SPOT_FOR = 1500;
const SPOT = 24;
let tap = { x: 0, y: 0, t: -Infinity };
const since = new WeakMap<Element, { at: number; spot?: { x: number; y: number } }>();
/** A pointer opened what is being drawn now (not a key, not a page load). */
export const byPress = () => performance.now() - tap.t < 3000;
/** A `ref` for each such thing. */
export function justOpened(el: Element | null) {
  if (!el || since.has(el)) return;
  const at = performance.now();
  el.setAttribute('data-just-opened', '');
  since.set(el, { at, spot: byPress() ? tap : undefined });
  setTimeout(() => el.removeAttribute('data-just-opened'), SPOT_FOR); // over: the browser specs wait on it
}
function early(el: Element) {
  const o = since.get(el);
  if (!o) return false;
  const age = performance.now() - o.at;
  if (age < OPENED_FOR) return true;
  if (age >= SPOT_FOR || !o.spot) return false;
  const r = el.getBoundingClientRect(), { x, y } = o.spot;
  return Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom)) <= SPOT;
}
/** Where a pointer was just let go: a menu clicks the entry itself then, with no count, when the press began elsewhere. */
let up: Element | null = null;

if (typeof document !== 'undefined') {
  document.addEventListener('pointerup', (e) => {
    up = (e.target as Element).closest?.('[data-just-opened]') ?? null;
    setTimeout(() => { up = null; });
    // A select picks on the mouse's way up, not on a click: prevented, Radix skips it, and the event still goes on to Radix's own
    // listeners. No outline: the click that opens a select often ends over an option. Let go more than 10 px from where it went down
    // (Radix's own number) it is a drag to the option, not a double press.
    if (up?.matches('[role="option"]') && isMouse(e) && Math.abs(e.clientX - tap.x) <= 10 && Math.abs(e.clientY - tap.y) <= 10 && early(up)) e.preventDefault();
  }, true);
  // A menu opens on the way down, a row is swiped from there: the page's own handlers do not hear it.
  document.addEventListener('pointerdown', (e) => { down = e.pointerType; tap = { x: e.clientX, y: e.clientY, t: performance.now() }; if (held(e)) { e.preventDefault(); e.stopPropagation(); } }, true);
  document.addEventListener('click', (e) => {
    const entry = (e.target as Element).closest?.('[data-just-opened]');
    if (entry && (e.detail > 0 || entry === up) && early(entry)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return refused(entry);
    }
    const own = (e.target as Element).closest?.('[data-message-bar] button');
    if (own) {
      // Read before the bar acts on the press: it may be gone after.
      const pointer = e.detail > 0, until = performance.now() + HELD_FOR;
      if (own.closest('[data-message-action="open"]')) fingers = until;
      if (pointer) mouse = { r: own.getBoundingClientRect(), until };
      return;
    }
    if (!e.detail) return;
    const t = held(e);
    if (!t) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    refused(t);
  }, true);
}
