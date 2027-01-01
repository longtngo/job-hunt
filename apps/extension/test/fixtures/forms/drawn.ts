// Lists a page draws itself over a native one it hides (backlog 5). `radix`: the real Radix Select, which opens as the
// mouse goes down and picks as it comes up. `plain`: bunq's own, which listens inside the box, on a click. No JSX.
import { createElement as h, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Select } from 'radix-ui';

export type DrawnList = { name: string; label: string; options: string[]; radix?: true; /** Its closed list stays on the page, see-through, and the box does not name it. */ stays?: true };
const held = (globalThis as unknown as { __held: Record<string, string> });

function Radix({ name, label, options }: DrawnList) {
  return h('div', null, h('label', { id: `l-${name}`, htmlFor: name }, label, h('span', { 'aria-hidden': true }, '*')),
    h(Select.Root, { name, required: true, onValueChange: (v: string) => (held.__held[name] = v) },
      h(Select.Trigger, { id: name, style: { display: 'block', width: 260, height: 40 } }, h(Select.Value, { placeholder: 'Select' })),
      h(Select.Portal, null, h(Select.Content, { position: 'popper' }, h(Select.Viewport, null,
        options.map((o) => h(Select.Item, { key: o, value: o }, h(Select.ItemText, null, o))))))));
}

function Plain({ name, label, options, stays }: DrawnList) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  return h('div', null, h('label', { id: `l-${name}`, htmlFor: `s-${name}` }, label, h('span', { 'aria-hidden': true }, '*')),
    h('div', { style: { position: 'relative', width: 260 } },
      h('div', { role: 'combobox', tabIndex: 0, 'aria-expanded': open, 'aria-haspopup': 'listbox', 'aria-labelledby': `l-${name}`, 'aria-controls': open && !stays ? `o-${name}` : undefined },
        h('div', { onClick: () => setOpen(!open), style: { height: 40 } }, value || 'Select')),
      (open || stays) && h('div', { role: 'listbox', id: `o-${name}`, style: open ? {} : { opacity: 0, position: 'absolute', pointerEvents: 'none' } }, options.map((o) =>
        h('div', { key: o, role: 'option', 'aria-selected': o === value, onClick: () => { setValue(o); setOpen(false); held.__held[name] = o; } }, o))),
      h('select', { id: `s-${name}`, name, required: true, tabIndex: -1, 'aria-hidden': true, value, onChange: () => undefined, style: { position: 'absolute', opacity: 0, width: 0, height: 0 } },
        h('option', { value: '', disabled: true, hidden: true }, 'Select'), options.map((o) => h('option', { key: o, value: o }, o)))));
}

export function mount(root: Element, lists: DrawnList[]): void {
  held.__held = {};
  createRoot(root).render(lists.map((l) => h(l.radix ? Radix : Plain, { key: l.name, ...l })));
}
