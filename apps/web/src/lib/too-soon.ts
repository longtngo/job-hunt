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
 * anything that can apply, decide, send, delete or queue: every button, menu item and option not named free. What only goes somewhere or
 * sets up (`FREE`, and a row or card, which opens its job) is held only within `AROUND` px of the message button pressed. A swipe starts on
 * a row and decides, so its way down is held anywhere. A mouse is held only within `NEAR` px of the message button it has just pressed.
 * The keyboard (no pointer), Stop and the message's own buttons are never held.
 */
export const HELD_FOR = 2000;
const NEAR = 40;
const AROUND = 60;
/** `data-free`: Back, a button that opens a job or a chat, a menu item that does none of the held things, Save in Settings. */
const FREE = 'a[href], input, textarea, select, header, nav, [role="tab"], [role="switch"], [role="menuitemradio"], [aria-haspopup="menu"], [data-free]';
const PRESSED = `${FREE}, button, article, [role="button"], [role^="menuitem"], [role="option"]`;
let fingers = -Infinity;
/** The message button last pressed by a pointer. */
let pressed: { r: DOMRect; until: number } | undefined;
/** The kind of the last pointer down, for a click that does not say. Anything but a mouse counts as a finger. */
let down = '';
const isMouse = (e: MouseEvent) => ((e as PointerEvent).pointerType || down) === 'mouse';
const near = ({ clientX: x, clientY: y }: MouseEvent, px: number) => {
  if (!pressed || performance.now() >= pressed.until) return false;
  const { r } = pressed;
  return x >= r.left - px && x <= r.right + px && y >= r.top - px && y <= r.bottom + px;
};

/** What a press on `e`'s target would reach that is held just now. */
function held(e: MouseEvent) {
  const t = (e.target as Element).closest?.(PRESSED);
  if (!t || t.closest('[data-message-bar], [data-stop]')) return null;
  if (isMouse(e)) return near(e, NEAR) ? t : null;
  if (performance.now() >= fingers) return null;
  const free = t.closest('header, nav') || t.matches(FREE) || (t.matches('article') && e.type === 'click');
  return !free || near(e, AROUND) ? t : null;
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
      if (pointer) pressed = { r: own.getBoundingClientRect(), until };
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
