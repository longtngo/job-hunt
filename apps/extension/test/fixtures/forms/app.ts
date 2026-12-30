// A React form of every kind the writer fills, after the probe's app.jsx (react-select is not installed: its boxes are
// the API's mimic). The state is what the framework holds: what a write has to reach, not what the DOM shows.
import { createElement as h, useState, type ChangeEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';

export type State = {
  name: string;
  email: string;
  phone: string;
  why: string;
  country: string;
  level: string;
  perks: string[];
  remote: string;
  city: string;
  resume: string;
};

const EMPTY: State = { name: '', email: '', phone: '', why: '', country: '', level: '', perks: [], remote: '', city: '', resume: '' };
const CITIES = ['Austin, TX', 'Boston, MA', 'Boise, ID'];

/** A US phone mask, as the probe's phone widget shows it. */
const mask = (v: string) => {
  const d = v.replace(/\D/g, '').slice(0, 10);
  return d.length < 10 ? d : `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
};

function Form({ report }: { report: (s: State) => void }) {
  const [s, setS] = useState(EMPTY);
  const [typed, setTyped] = useState('');
  const [list, setList] = useState<string[]>([]);
  const [, setTick] = useState(0);
  report(s);
  (globalThis as { jhRerender?: () => void }).jhRerender = () => setTick((t) => t + 1);
  const up = (patch: Partial<State>) => setS((p) => ({ ...p, ...patch }));
  const text = (k: 'name' | 'email' | 'why' | 'country') => ({
    value: s[k],
    name: k,
    id: k,
    onChange: (e: ChangeEvent<HTMLInputElement>) => up({ [k]: e.target.value }),
  });
  const label = (k: string, words: string) => h('label', { htmlFor: k }, words);
  return h(
    'form',
    { id: 'f', action: '/sent', onSubmit: (e: { preventDefault: () => void }) => e.preventDefault() },
    label('name', 'Full name'),
    h('input', text('name')),
    label('email', 'Email'),
    h('input', { ...text('email'), type: 'email' }),
    label('phone', 'Phone'),
    h('input', { id: 'phone', name: 'phone', type: 'tel', value: s.phone, onChange: (e: ChangeEvent<HTMLInputElement>) => up({ phone: mask(e.target.value) }) }),
    label('why', 'Why us'),
    h('textarea', { ...text('why'), maxLength: 40 }),
    label('country', 'Country'),
    h('select', text('country'), h('option', { value: '' }, 'Select...'), h('option', { value: 'us' }, 'United States'), h('option', { value: 'ca' }, 'Canada')),
    h(
      'fieldset',
      null,
      h('legend', null, 'Level'),
      ['Junior', 'Senior'].map((o) =>
        h('label', { key: o }, h('input', { type: 'radio', name: 'level', value: o, checked: s.level === o, onChange: () => up({ level: o }) }), o),
      ),
    ),
    h(
      'fieldset',
      null,
      h('legend', null, 'Perks'),
      ['Gym', 'Meals'].map((o) =>
        h(
          'label',
          { key: o },
          h('input', {
            type: 'checkbox',
            name: 'perks',
            value: o,
            checked: s.perks.includes(o),
            onChange: () => up({ perks: s.perks.includes(o) ? s.perks.filter((p) => p !== o) : [...s.perks, o] }),
          }),
          o,
        ),
      ),
    ),
    h(
      'div',
      { 'data-field-path': 'remote' },
      h('label', { htmlFor: 'remote' }, 'Remote ok?'),
      h(
        'div',
        null,
        // No type: a submit button to the browser, as Ashby's are not promised to be anything else (P4).
        ['Yes', 'No'].map((o) => h('button', { key: o, 'aria-pressed': s.remote === o, onClick: () => up({ remote: o }) }, o)),
        h('input', { type: 'checkbox', name: 'remote', tabIndex: -1, checked: s.remote === 'Yes', readOnly: true, style: { display: 'none' } }),
      ),
    ),
    h(
      'div',
      // Ashby's question box: the reader takes a suggestion input for a combobox only inside one (or react-select's).
      { 'data-field-path': 'city' },
      label('city', 'City'),
      h('input', {
        id: 'city',
        role: 'combobox',
        'aria-autocomplete': 'list',
        value: typed,
        onChange: (e: ChangeEvent<HTMLInputElement>) => {
          const t = e.target.value;
          setTyped(t);
          up({ city: '' });
          setTimeout(() => setList(t ? CITIES.filter((c) => c.toLowerCase().startsWith(t.toLowerCase())) : []), 300);
        },
        onBlur: () => setTimeout(() => setList([]), 150),
      }),
      h(
        'ul',
        { role: 'listbox' },
        list.map((c) =>
          h(
            'li',
            {
              key: c,
              role: 'option',
              onClick: () => {
                up({ city: c });
                setTyped(c);
                setList([]);
              },
            },
            c,
          ),
        ),
      ),
    ),
    label('resume', 'Resume'),
    h('input', { id: 'resume', name: 'resume', type: 'file', onChange: (e: ChangeEvent<HTMLInputElement>) => up({ resume: e.target.files?.[0]?.name ?? '' }) }),
    h('button', { type: 'submit' }, 'Submit application'),
  );
}

export function mount(box: Element, report: (s: State) => void): Root {
  const root = createRoot(box);
  root.render(h(Form, { report }));
  return root;
}
