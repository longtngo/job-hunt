// What on a page sends its form: the bar keeps off it, in the top document and, through fill.js, in a vendor's frame.

const SEND_WORDS = /\b(?:submit|send|apply)\b/i;

const stuck = (el: Element) => {
  for (let e: Element | null = el; e; e = e.parentElement) {
    const at = getComputedStyle(e).position;
    if (at === 'fixed' || at === 'sticky') return true;
  }
  return false;
};

/**
 * What the browser says submits a form (also a button with no type, or outside it with `form=`), and a button that stays
 * on screen and says it sends: some pages send by script.
 */
export function submitButtons(): Element[] {
  return [...document.querySelectorAll<HTMLButtonElement>('button, input, [role=button]')].filter((el) => {
    if (el.matches('input[type=submit], input[type=image], button[type=submit]')) return true;
    if (el.form && el.type === 'submit') return true;
    if (el.localName === 'input' && el.type !== 'button') return false;
    return el.type !== 'reset' && SEND_WORDS.test(el.value || el.textContent || '') && stuck(el);
  });
}
