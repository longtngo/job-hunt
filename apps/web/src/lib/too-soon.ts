/** A finger's press this soon after a question took a button's place was aimed at what stood there before (a double tap). A key press is meant. */
export const tooSoon = (e: { detail: number }, since: number) => e.detail > 0 && Date.now() - since < 800;
/** A refused press shows on its button for a moment. Seen, not read: an outline moves nothing, says nothing to a screen reader and is no motion. */
export const refused = (b: Element) => {
  const outline = { outline: '3px solid var(--mid)', outlineOffset: '2px' };
  b.animate?.([outline, outline], { duration: 350 });
};
