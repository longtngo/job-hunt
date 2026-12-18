// The corner menu's geometry, in one place. corner.ts's CSS template interpolates it and the spec reads it, so a
// change moves both together: three copies of these numbers (the CSS, corner.ts, the spec) is the drift both reviewers
// measured, and the spec's copy had already drifted (210 content box against a rendered 212).
export const MENU = {
  /** The menu's content box. The rendered width is this plus the border on each side. */
  width: 210,
  /** One pixel on each side of the menu. */
  border: 1,
  /** The clear between the button and the menu, on whichever side the menu opens. The bubble uses the same clear. */
  gap: 12,
  /** Every menu item is this tall. */
  itemHeight: 32,
  items: 3,
} as const;

/** The menu's rendered height, border included: its items plus one pixel on each side. */
export const MENU_HEIGHT = MENU.items * MENU.itemHeight + 2 * MENU.border;

/** The room the menu needs on the side it opens: its own height plus the clear of the button. */
export const MENU_ABOVE = MENU_HEIGHT + MENU.gap;