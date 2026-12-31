import { ASHBY_CSS } from './ashby-live';

/**
 * Ashby's typeahead as measured live (a question container whose title label names it and,
 * by its CSS star, marks it required): no aria-controls until input, and a listbox portalled to the end of body under a
 * colon id. `options: null`: the list never appears. Clicking an option sets the box to its text ('' with
 * `readBack: 'empty'`), empties the list and unhides `reveal`.
 */
export const typeahead = (o: {
  options: string[] | null;
  label?: string;
  /** What a click sets the box to: the option's text (default), '' or the text plus a trailing space. */
  readBack?: 'option' | 'empty' | 'spaced';
  /** The label is the input's own (`for=ta`) instead of the question container's title. */
  ownLabel?: boolean;
  reveal?: string;
  hidden?: string;
  lateReadBack?: number;
  /** The option's click does nothing. */
  inertClick?: boolean;
  /** The options are disabled for 600 ms, then the list re-sorts and enables. */
  resort?: boolean;
  /** A stale one-option list shows first and is replaced by the real one after this many ms. */
  staleList?: number;
  /** A transparent layer covers the page, so a click never reaches the option. */
  blockClick?: boolean;
  /** The list appears this many ms after the last keystroke (a debounced lookup). */
  listDelay?: number;
  /** The box starts with this text. */
  initial?: string;
  /** What a click does besides setting the box: only collapse it (the list stays) or only remove the list (aria-expanded stays). */
  act?: 'collapse' | 'remove';
  /** The click handler logs `jh-click` to the console, then keeps the page busy this many ms. */
  spin?: number;
  /** The list is rendered again with one more, different option every 130 ms, so it never settles. */
  churn?: boolean;
  /** The list lies over what follows the box and, as Ashby's own (floating-ui, measured live), goes away only when the
   *  focus moves to an element that does not hold it: a blur to nowhere leaves it open. It is drawn away 100 ms later. */
  floats?: boolean;
}): string => `${ASHBY_CSS}
<form onsubmit="return false"><div data-field-path=q-ta><label class=_required_x for=${o.ownLabel ? 'ta' : 'q-ta'}>${o.label ?? 'Select your country'}</label>
<div><input role=combobox aria-autocomplete=list aria-expanded=false placeholder="Start typing..." id=ta${o.initial ? ` value=${JSON.stringify(o.initial)}` : ''}></div></div>${o.reveal ? `<div id=reveal hidden>${o.reveal}</div>` : ''}</form>
<script>
const input = document.getElementById('ta');
const options = ${JSON.stringify(o.options)};
const first = () => input.value.trim().toLowerCase().split(/\\s+/)[0];
// Realistic: when no option shares the typed first word, the page lists them all.
const shown = () => {
  const hits = options.filter((x) => first() && x.toLowerCase().split(/\\s+/)[0].startsWith(first()));
  return hits.length ? hits : options;
};
const render = (texts, again) => {
  document.getElementById(':r0:')?.remove();
  const ul = document.createElement('ul');
  ul.setAttribute('role', 'listbox');
  ul.id = ':r0:';
  for (const text of texts) {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.textContent = text;
    li.onclick = () => {
      console.log('jh-click');
      ${o.spin ? `const t0 = Date.now(); while (Date.now() - t0 < ${o.spin});` : ''}
      ${
        o.inertClick
          ? ''
          : `
      ${o.lateReadBack ? `setTimeout(() => (input.value = text), ${o.lateReadBack})` : `input.value = ${o.readBack === 'empty' ? "''" : o.readBack === 'spaced' ? "text + ' '" : 'text'}`};
      ${o.act === 'collapse' ? '' : 'ul.replaceChildren();'}
      ${o.act === 'remove' ? '' : "input.setAttribute('aria-expanded', 'false');"}
      const r = document.getElementById('reveal');
      if (r) r.hidden = false;`
      }
    };
    ul.append(li);
  }
  ${o.hidden ? `const h = document.createElement('li'); h.setAttribute('role', 'option'); h.hidden = true; h.textContent = ${JSON.stringify(o.hidden)}; ul.prepend(h);` : ''}
  // The options are disabled for 600 ms (a click waits), then the page renders the list again in reverse order: an
  // index picked from the first read points at another option by then.
  ${
    o.resort
      ? `if (!again) {
    ul.querySelectorAll('li').forEach((li) => li.setAttribute('aria-disabled', 'true'));
    setTimeout(() => render([...texts].reverse(), true), 600);
  }`
      : ''
  }
  ${o.floats ? "ul.style.cssText = `position:absolute;left:0;top:${input.getBoundingClientRect().bottom + scrollY}px;width:100%;height:500px;margin:0;background:#fff`;" : ''}
  document.body.append(ul);
  input.setAttribute('aria-controls', ':r0:');
  input.setAttribute('aria-expanded', 'true');
};
${o.floats ? `input.addEventListener('focusout', (e) => {
  const ul = document.getElementById(':r0:'), to = e.relatedTarget;
  if (!ul || !to || to.contains(ul) || input.contains(to)) return;
  input.setAttribute('aria-expanded', 'false');
  setTimeout(() => ul.remove(), 100);
});` : ''}
input.addEventListener('input', () => {
  if (!options) return;
  ${o.listDelay ? `clearTimeout(window.__t); window.__t = setTimeout(() => render(shown()), ${o.listDelay});` : o.staleList ? `render(['Stale Option']); setTimeout(() => render(shown()), ${o.staleList});` : 'render(shown());'}
  ${o.churn ? 'let n = 0; setInterval(() => render([...shown(), "Option " + n++], true), 130);' : ''}
  ${o.blockClick ? "const b = document.createElement('div'); b.style.cssText = 'position:fixed;inset:0;z-index:9999'; document.body.append(b);" : ''}
});
</script>`;
