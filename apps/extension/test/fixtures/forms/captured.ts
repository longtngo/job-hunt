// A vendor's captured markup drawn by React with every control controlled: what a write has to reach is the state here,
// not the DOM. `held()` is that state by the control's name, else its id.
import { createElement as h, useState, type ChangeEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

type Value = string | boolean;
const PROPS: Record<string, string> = { class: 'className', for: 'htmlFor', tabindex: 'tabIndex', maxlength: 'maxLength', autocomplete: 'autoComplete' };

export function mount(box: Element, markup: string): { held: () => Record<string, Value>; rerender: () => void } {
  const template = document.createElement('template');
  template.innerHTML = markup;
  let state: Record<string, Value> = {};
  let rerender: () => void = () => undefined;

  function Form() {
    const [s, setS] = useState<Record<string, Value>>({});
    const [, setTick] = useState(0);
    state = s;
    rerender = () => setTick((t) => t + 1);
    const draw = (node: Node, key: number): ReactNode => {
      if (!(node instanceof Element)) return node.textContent;
      const tag = node.localName;
      const props: Record<string, unknown> = { key };
      for (const a of node.attributes) if (!['style', 'value', 'checked', 'selected'].includes(a.name)) props[PROPS[a.name] ?? a.name] = a.value;
      if (tag === 'option') props['value'] = node.getAttribute('value') ?? node.textContent;
      const name = node.getAttribute('name') || node.id;
      const type = node.getAttribute('type');
      const set = (k: string, v: Value) => setS((p) => ({ ...p, [k]: v }));
      if (type === 'radio') {
        const own = node.getAttribute('value') ?? node.id;
        Object.assign(props, { value: own, checked: s[name] === own, onChange: () => set(name, own) });
      } else if (type === 'checkbox') {
        // Several boxes may share a name: each is its own.
        const own = node.id || `${name}=${node.getAttribute('value') ?? ''}`;
        Object.assign(props, { checked: s[own] === true, onChange: (e: ChangeEvent<HTMLInputElement>) => set(own, e.target.checked) });
      } else if (type === 'file') {
        props['onChange'] = (e: ChangeEvent<HTMLInputElement>) => set(name, e.target.files?.[0]?.name ?? '');
      } else if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        Object.assign(props, { value: s[name] ?? '', onChange: (e: ChangeEvent<HTMLInputElement>) => set(name, e.target.value) });
      } else if (tag === 'button' && node.hasAttribute('aria-pressed')) {
        // Ashby's Yes/No pair: the hidden checkbox beside the two holds the answer.
        const pair = node.parentElement!.querySelector('input')!.name;
        const word = node.textContent!;
        Object.assign(props, { 'aria-pressed': s[pair] === (word === 'Yes'), onClick: () => set(pair, word === 'Yes') });
      }
      const children = [...node.childNodes].map(draw);
      return h(tag, props, ...(tag === 'textarea' ? [] : children));
    };
    return h('div', null, ...[...template.content.childNodes].map(draw));
  }
  createRoot(box).render(h(Form));
  return { held: () => state, rerender: () => rerender() };
}
