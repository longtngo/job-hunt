/** A finger's press this soon after a question took a button's place was aimed at what stood there before (a double tap). A key press is meant. */
export const tooSoon = (e: { detail: number }, since: number) => e.detail > 0 && Date.now() - since < 800;
/** A refused press shows on its button for a moment. Seen, not read: an outline moves nothing, says nothing to a screen reader and is no motion. */
export const refused = (b: Element) => {
  const outline = { outline: '3px solid var(--mid)', outlineOffset: '2px' };
  b.animate?.([outline, outline], { duration: 350 });
};

/**
 * What a message's button leaves behind is not pressed by the second tap meant for that button. For `HELD_FOR` ms after a finger's press
 * on any of the message's buttons, and after a job was opened from a message (its action, however pressed), no finger's press is taken on
 * anything that can apply or decide: every button, menu item, list row and card. A mouse is held only within `NEAR` px of the message
 * button it has just pressed. The keyboard (no pointer) and Stop are never held, nor the message's own buttons, the app's bars, tabs or links.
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
  if (!isMouse(e)) return now < fingers ? t : null;
  if (!mouse || now >= mouse.until) return null;
  const { r } = mouse, x = e.clientX, y = e.clientY;
  return x >= r.left - NEAR && x <= r.right + NEAR && y >= r.top - NEAR && y <= r.bottom + NEAR ? t : null;
}

if (typeof document !== 'undefined') {
  // A menu opens on the way down, a row is swiped from there: the page's own handlers do not hear it.
  document.addEventListener('pointerdown', (e) => { down = e.pointerType; if (held(e)) { e.preventDefault(); e.stopPropagation(); } }, true);
  document.addEventListener('click', (e) => {
    const own = (e.target as Element).closest?.('[data-message-bar] button');
    if (own) {
      // Read before the bar acts on the press: it may be gone after.
      const pointer = e.detail > 0, until = performance.now() + HELD_FOR;
      if (own.closest('[data-message-action]') || (pointer && !isMouse(e))) fingers = until;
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
