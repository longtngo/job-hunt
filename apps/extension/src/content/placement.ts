// Where a plus goes. Measured (design, rounds 3-4): a card-style link (an inline `<a>` wrapping block children,
// which is every job link on real Greenhouse, Lever and Ashby) gets the plus at the end of its title line, inside
// the link; placing it after such a link measured +1,120 / +8,899 px instead of +0 / +0 / +269 px. A link with no
// block-level descendants goes right after it. A link whose only block descendant has no rendered box (LinkedIn
// guest search's full-card overlay, whose sole block child is a 1 px clipped sr-only span) gets no plus.
export type Placement = { mode: 'after' | 'inside'; anchor: Element };

/** Block-level means everything that is not an inline-level display; `none`/`contents`/`run-in` are not boxes. */
function isBlockLevel(el: Element): boolean {
  const display = getComputedStyle(el).display;
  return display !== 'none' && display !== 'contents' && display !== 'run-in' && !display.startsWith('inline');
}

// ponytail: whitespace (incl. nbsp, U+FEFF) plus the four zero-width characters; other invisible code points
// (soft hyphen, bidi marks) still count as text. Upgrade path: widen the class if a real site uses one.
const INVISIBLE_ONLY = /^[\s\u200B-\u200D\u2060]*$/;

/** Renders visible text of its own or of a descendant; whitespace, zero-width characters and SVG text do not count (a link whose only text is in an SVG `<text>` or `<foreignObject>` gets no plus: accepted, no job site titles that way; before, the plus landed inside the SVG). */
function hasText(el: Element): boolean {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeValue && !INVISIBLE_ONLY.test(node.nodeValue) && !node.parentElement?.closest('svg')) return true;
  }
  return false;
}

/** Over 1 px both ways, not clipped away by `clip` or `clip-path`, and actually visible. */
function hasRenderedBox(el: Element): boolean {
  const box = el.getBoundingClientRect();
  if (box.width <= 1 || box.height <= 1) return false;
  const style = getComputedStyle(el);
  // `visibility:hidden` and `opacity:0` keep a box of their own, so a title line hidden either way still counted as
  // rendered and took the plus (measured: an 18x18 host inside it). Free - the computed style is already read for
  // `clip`. `visibility` inherits, so an ancestor's hidden state is caught here too.
  // ponytail: `opacity` does not inherit, so an ANCESTOR at opacity 0 still counts as rendered. Ceiling: the
  // element's own computed style only. Upgrade path: the ancestor walk this file retired in design round 3, which
  // would also settle overflow-clipped.
  return style.clip === 'auto' && style.clipPath === 'none' && style.visibility === 'visible' && Number(style.opacity) > 0;
}

/**
 * Where a plus goes for one link. A text-less link (an overlay) gets none: `consider` records the href only after a
 * non-null placement, so the visible same-href link in the same scope takes the plus instead.
 *
 * ponytail: the ceiling is that this is O(descendants) per link and every read below forces a synchronous layout, so
 * the first scan's cost tracks the DOCUMENT's size, not the number of matches. Measured at 4x throttle against the
 * design's 250 ms bound: the plain shape (5,000 inline links, 1,250 matches) = 226-234 ms and holds; the live card
 * shape (1,250 links, each with two block children) = 1,027 / 1,032 ms and BREACHES it; one inline link with ten
 * inline children = 2,062 / 2,077 ms.
 *
 * The cost is NOT linear in matches, so none of the numbers above is a scaling law: 5,000 card-shape matches measured a
 * single 46 s post-DCL task, identical in HEAD and in the control build, against 240 ms for the shipped 1,250-match
 * inline fixture - about 190x for a 4x increase, with this function's own post-DCL load reading 166 ms at 250 links and
 * ~1,720 ms at 1,000. PRE-EXISTING and untouched by round 3. The caveat that follows: at 5,000 links any attribution of
 * the cost between `placePlus`, `rePlaceAll` and the scan is meaningless, because the two ends are not on one line.
 *
 * PRE-EXISTING, not introduced by the fix round. Attribution is measured: emptying
 * `rePlaceAll` leaves the breach unchanged, and short-circuiting this function to always `{mode:'after'}` gives
 * 230 / 323 ms - so the cost is the per-descendant `getComputedStyle` plus `getBoundingClientRect`, not the re-place.
 * Upgrade path: read the layout once per batch instead of once per descendant, which is a redesign of this function
 * and of `reconcile`'s call shape, so it is out of scope here. The bound is not re-sized.
 *
 * Recorded, not fixed: hiding a container does not drop an INLINE link's plus. `hasRenderedBox` guards only the
 * INSIDE mode's title line, so `after` mode is returned with no box check at all and the plus stays. Measured, four
 * inline job links in one document: the visible one holds 1 host in a 110x17 box; `display:none` on its item holds
 * 1 host in a 0x0 box; `visibility:hidden` holds 1 in 173x17; `opacity:0` holds 1 in 148x17 - 4 hosts at load, and
 * still 4 after hiding the VISIBLE one at runtime, whose box goes to 0x0 and whose host stays. The card shape does
 * the opposite and the shipped `reveal-card` arm measures it: a card link loses its plus on hide and regains it on
 * reveal. PRE-EXISTING, not introduced by the widened observer - the first scan takes the same path, so the plus was
 * always there; what the widening changed is that the hide is now observed and the retained plus is measurable
 * rather than merely assumed. Harm is bounded: the host is not visible to the user, and the cost is one retained host
 * and one `scopes` entry per hidden inline job link. Whether a hidden host stays clickable was not measured.
 * Upgrade path: check the link's own box before returning `after` mode, which adds a layout read to every inline
 * link - the exact cost the ceiling above is already about.
 */
export function placePlus(a: HTMLAnchorElement): Placement | null {
  let sawBlock = false;
  const walker = document.createTreeWalker(a, NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node as Element;
    if (!isBlockLevel(el)) continue;
    sawBlock = true;
    if (hasText(el) && hasRenderedBox(el)) return { mode: 'inside', anchor: el };
  }
  // A block descendant that renders nothing is still a block descendant: the link has no title line, so no plus.
  // A text-less link is an overlay (Dice's invisible full-card link): no plus, so its same-href sibling gets it.
  return sawBlock || !hasText(a) ? null : { mode: 'after', anchor: a };
}