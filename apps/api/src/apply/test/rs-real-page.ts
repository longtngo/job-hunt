// Real react-select boxes for specs: one source, used by both the extension's and the API's. A box is Greenhouse-shaped
// unless `plain`: its menu opens only within 200 ms of a trusted keydown or mousedown, so a script's ArrowDown does
// nothing. `plain` is react-select as published, which a script's ArrowDown does open (P5). No JSX: the API's tsconfig
// has none.
import { createElement as h, Fragment, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import Select from 'react-select';

export type RealBox = {
  id: string;
  label: string;
  options: (string | { group: string; options: string[] })[];
  disabled?: string[];
  multi?: true;
  clearable?: true;
  /** Greenhouse's required box: a star on the label, and react-select's own `required`. */
  required?: true;
  plain?: true;
  /** A `formatOptionLabel` of the page's own: 'string' draws other words than the label. 'flag' is Greenhouse's phone
   *  Country: an empty flag before the label in the menu, and "+N" (two text nodes) as the shown value. */
  format?: 'string' | 'flag';
  /** The id of an element the box's onChange focuses, as Greenhouse's Country moves to the phone number. */
  focusOnPick?: string;
};

type Log = { rsLog: string[]; rsValues: Record<string, string[]> };
const log = globalThis as unknown as Log;
const roots = new WeakMap<Element, Root>();
let gesture = -Infinity;
let listening = false;

const Flag = () => h('div', { className: 'iti__flag' });

function Box({ box }: { box: RealBox }) {
  const [open, setOpen] = useState(false);
  let n = 0;
  const option = (label: string) => ({
    label,
    value: `${box.id}-${n++}`,
    isDisabled: box.disabled?.includes(label),
  });
  const options = box.options.map((o) =>
    typeof o === 'string'
      ? option(o)
      : { label: o.group, options: o.options.map(option) },
  );
  return h(
    'div',
    null,
    h(
      'label',
      { htmlFor: box.id },
      box.label,
      box.required && h('span', { 'aria-hidden': true }, '*'),
    ),
    h(Select, {
      inputId: box.id,
      instanceId: box.id,
      classNamePrefix: 'select',
      isMulti: box.multi,
      isClearable: box.clearable,
      required: box.required,
      options,
      ...(box.format && {
        formatOptionLabel: (o: unknown, { context }: { context: string }) => {
          const { label } = o as { label: string };
          if (box.format === 'string') return `${label}!`;
          return h(
            Fragment,
            null,
            h(Flag),
            context === 'value'
              ? h('span', null, '+', label.split('+')[1])
              : label,
          );
        },
      }),
      onChange: (v: unknown) => {
        const labels = [v]
          .flat()
          .flatMap((o) => (o ? [(o as { label: string }).label] : []));
        log.rsValues[box.id] = labels;
        log.rsLog.push(`pick:${box.id}:${labels.join('|')}`);
        if (box.focusOnPick) document.getElementById(box.focusOnPick)?.focus();
      },
      ...(box.plain
        ? {}
        : {
            menuIsOpen: open,
            onMenuOpen: () => setOpen(performance.now() - gesture < 200),
            onMenuClose: () => setOpen(false),
          }),
    }),
  );
}

/** Renders the boxes into `root`, synchronously. Again on the same root: a re-render (each box keeps its state). */
export function mountBoxes(root: Element, boxes: RealBox[]): void {
  if (!listening) {
    listening = true;
    const saw = (e: Event) => {
      if (e.isTrusted) gesture = performance.now();
    };
    document.addEventListener('keydown', saw, true);
    document.addEventListener('mousedown', saw, true);
  }
  let r = roots.get(root);
  if (!r) {
    log.rsLog = [];
    log.rsValues = {};
    // By the old value: a box opened and closed again before the observer runs is still logged.
    new MutationObserver((records) => {
      for (const m of records)
        if (m.oldValue === 'false')
          log.rsLog.push(`open:${(m.target as Element).id}`);
    }).observe(root, {
      subtree: true,
      attributeFilter: ['aria-expanded'],
      attributeOldValue: true,
    });
    roots.set(root, (r = createRoot(root)));
  }
  for (const b of boxes) log.rsValues[b.id] ??= [];
  const to = r;
  flushSync(() => to.render(boxes.map((box) => h(Box, { key: box.id, box }))));
}
