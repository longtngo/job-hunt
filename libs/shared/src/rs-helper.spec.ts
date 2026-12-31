// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createElement as h, Fragment, Suspense, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import Select from 'react-select';
import { rsAsk, rsHelper, type RsAsk } from './rs-helper';

const replies: object[] = [];
const ask = (el: Element, q: RsAsk) => {
  const r = rsAsk(el, q);
  if (r) replies.push(r);
  return r;
};

function box(props: object) {
  document.body.innerHTML = '<div id="r"></div>';
  const changes: unknown[] = [];
  const root = createRoot(document.getElementById('r') as HTMLElement);
  flushSync(() =>
    root.render(
      h(Select, {
        inputId: 'b',
        instanceId: 'b',
        onChange: (v: unknown) => changes.push(v),
        ...props,
      }),
    ),
  );
  return { el: document.getElementById('b') as HTMLElement, changes };
}
const opts = (...labels: (string | number)[]) =>
  labels.map((label, i) => ({ label, value: i }));

/** How many replies a raw event of this name and detail draws. */
function said(el: Element, detail: string, name = 'jh-rs-ask') {
  let n = 0;
  const on = () => n++;
  el.addEventListener('jh-rs-said', on);
  el.dispatchEvent(new CustomEvent(name, { detail, composed: true }));
  el.removeEventListener('jh-rs-said', on);
  return n;
}

/** An input with a hand-made fiber chain, nearest first. */
function fibred(key: string, stateNodes: unknown[], tag = 'input') {
  const el = document.createElement(tag);
  document.body.replaceChildren(el);
  Object.assign(el, {
    [key]: stateNodes.reduceRight<unknown>(
      (up, stateNode) => ({ stateNode, return: up }),
      null,
    ),
  });
  return el;
}
const instance = (label: string) => ({
  props: { options: [label], getOptionLabel: (o: string) => o },
  state: { selectValue: [] },
  selectOption: () => undefined,
  isOptionDisabled: () => false,
});

it('without the helper nothing answers', () => {
  const { el } = box({ options: opts('Yes') });
  expect(ask(el, { op: 'list' })).toBeNull();
});

describe('with the helper', () => {
  beforeEach(() => rsHelper());

  it('installs once: one reply however often it is put in', () => {
    const { el } = box({ options: opts('Yes') });
    rsHelper();
    rsHelper();
    rsHelper();
    expect(said(el, '{"op":"list"}')).toBe(1);
  });

  it('lists each option once, groups flattened, disabled ones left out, numbers as text', () => {
    const { el } = box({
      options: [
        { label: 'G', options: opts('A', 'B') },
        { label: 'C', value: 'c' },
        { label: 'D', value: 'd', isDisabled: true },
        { label: 2024, value: 'n' },
        { label: { x: 1 }, value: 'o' },
      ],
    });
    expect(ask(el, { op: 'list' })).toEqual({
      options: ['A', 'B', 'C', '2024'],
    });
  });

  it('a throwing getOptionLabel: an empty list, and a pick that does nothing', () => {
    const { el, changes } = box({
      options: opts('Yes'),
      getOptionLabel: () => {
        throw new Error('page');
      },
    });
    expect([
      ask(el, { op: 'list' }),
      ask(el, { op: 'pick', label: 'Yes' }),
      changes,
    ]).toEqual([{ options: [] }, { ok: false }, []]);
  });

  it.each<[string, (o: { label: string }) => unknown]>([
    ['other words', (o) => `${o.label}!`],
    [
      'a fragment with extra words',
      (o) => h(Fragment, null, h('div'), o.label, ' (new)'),
    ],
    ['a component with no text props', (o) => h(() => h('b', null, o.label))],
    [
      'host markup set as HTML beside the label',
      (o) => [h('i', { dangerouslySetInnerHTML: { __html: 'x' } }), o.label],
    ],
    [
      'an element of a kind it does not know, beside the label',
      (o) => [h(Suspense, null, 'x'), o.label],
    ],
    [
      'a node nested too deep',
      (o) => {
        let n: ReactNode = o.label;
        for (let i = 0; i < 25; i++) n = h('b', null, n);
        return n;
      },
    ],
    [
      'a node with too many parts',
      (o) => [o.label, ...Array<null>(200).fill(null)],
    ],
    [
      'other words for one option only',
      (o) => (o.label === 'B' ? 'b' : o.label),
    ],
    [
      'a throw',
      () => {
        throw new Error('page');
      },
    ],
  ])(
    'a formatOptionLabel that gives %s: no answer to list, so the menu is read',
    (_what, formatOptionLabel) => {
      const { el } = box({ options: opts('A', 'B'), formatOptionLabel });
      expect(said(el, '{"op":"list"}')).toBe(0);
    },
  );

  it.each<[string, object, string[]?]>([
    ['none', {}],
    [
      'an empty flag beside the label, in a fragment (Greenhouse Country)',
      {
        formatOptionLabel: (o: { label: string }) =>
          h(
            Fragment,
            null,
            h(() => h('div', { className: 'flag' })),
            o.label,
          ),
      },
    ],
    [
      'the label split over host elements, an array, odd spaces, and nothing drawn',
      {
        formatOptionLabel: (o: { label: string }) => [
          h('i', { key: 1 }, false, null),
          h('b', { key: 2 }, ` ${o.label}\u202a `),
          true,
        ],
      },
    ],
    [
      'a component whose children are the label',
      {
        formatOptionLabel: (o: { label: string }) =>
          h(
            ({ children }: { children?: ReactNode }) => h('b', null, children),
            null,
            o.label,
          ),
      },
    ],
    [
      'a number drawn for a number label',
      {
        options: opts(1, 2),
        formatOptionLabel: (o: { label: number }) => h('b', null, o.label),
      },
      ['1', '2'],
    ],
    ['one that is no function', { formatOptionLabel: null }],
    [
      'one that gives each listed label back (a disabled one aside)',
      {
        options: [
          ...opts('A', 'B'),
          { label: 'C', value: 9, isDisabled: true },
        ],
        formatOptionLabel: (o: { label: string }) =>
          o.label === 'C' ? 'shut' : o.label,
      },
    ],
    [
      'one asked as the menu asks it',
      {
        defaultValue: { label: 'B', value: 1 },
        formatOptionLabel(
          o: { label: string },
          m: {
            context: string;
            inputValue: string;
            selectValue: { label: string }[];
          },
        ) {
          return m.context === 'menu' &&
            m.inputValue === '' &&
            m.selectValue.map((s) => s.label).join() === 'B'
            ? o.label
            : 'other';
        },
      },
    ],
  ])('formatOptionLabel, %s: listed', (_what, props, want = ['A', 'B']) => {
    const { el } = box({ options: opts('A', 'B'), ...props });
    expect(ask(el, { op: 'list' })).toEqual({ options: want });
  });

  it('formatOptionLabel is held to the label as the page wrote it, not as it reads', () => {
    const { el } = box({
      options: opts(' A ', 2024),
      formatOptionLabel: (o: { label: unknown }) => o.label,
    });
    expect(ask(el, { op: 'list' })).toEqual({ options: ['A', '2024'] });
  });

  it('picks the one option whose label, read as the reader reads it, is the answer', () => {
    const { el, changes } = box({
      options: opts(' Yes ', 'No', 2025, 'New \n York\u202e\u0007'),
    });
    expect(ask(el, { op: 'pick', label: 'Yes' })).toEqual({ ok: true });
    expect(ask(el, { op: 'pick', label: '2025' })).toEqual({ ok: true });
    expect(ask(el, { op: 'pick', label: 'New York' })).toEqual({ ok: true });
    expect(changes.map((c) => (c as { label: unknown }).label)).toEqual([
      ' Yes ',
      2025,
      'New \n York\u202e\u0007',
    ]);
  });

  it.each([
    ['two options read the same', { options: opts('Same', 'Same ') }, 'Same'],
    [
      'disabled',
      {
        options: opts('Open', 'Closed'),
        isOptionDisabled: (o: { label: string }) => o.label === 'Closed',
      },
      'Closed',
    ],
    [
      'already selected in a multi (a pick would remove it)',
      {
        isMulti: true,
        options: opts('X', 'Y'),
        defaultValue: [{ label: 'X', value: 0 }],
      },
      'X',
    ],
    ['not there', { options: opts('Yes') }, 'Maybe'],
    ['only the start of a label', { options: opts('Canada') }, 'Can'],
    [
      'a null label, against an option with no text',
      { options: [{ label: { x: 1 }, value: 'o' }] },
      null,
    ],
  ])('refuses a pick: %s', (_why, props, label) => {
    const { el, changes } = box(props);
    expect([ask(el, { op: 'pick', label: label as string }), changes]).toEqual([
      { ok: false },
      [],
    ]);
  });

  it('clears a single box that is not clearable; leaves a multi to its own Backspace', () => {
    const single = box({
      options: opts('Yes'),
      defaultValue: { label: 'Yes', value: 0 },
    });
    expect([ask(single.el, { op: 'clear' }), single.changes]).toEqual([
      { ok: true },
      [null],
    ]);
    const multi = box({
      isMulti: true,
      options: opts('X'),
      defaultValue: [{ label: 'X', value: 0 }],
    });
    expect([ask(multi.el, { op: 'clear' }), multi.changes]).toEqual([
      { ok: false },
      [],
    ]);
  });

  it('answers nothing for an input that is no react-select, nor for an event of another name', () => {
    document.body.innerHTML = '<input id="p">';
    expect(
      ask(document.getElementById('p') as HTMLElement, { op: 'list' }),
    ).toBeNull();
    expect(
      ask(fibred('__reactFiber$x', [instance('A')], 'div'), { op: 'list' }),
    ).toBeNull();
    const { el } = box({ options: opts('Yes') });
    expect(said(el, '{"op":"list"}', 'jh-rs-other')).toBe(0);
  });

  it('ignores a detail that is no ask: nothing thrown, answered or written', () => {
    const { el, changes } = box({
      options: opts('Yes'),
      defaultValue: { label: 'Yes', value: 0 },
    });
    const errors: unknown[] = [];
    const on = (e: Event) => {
      errors.push(e);
      e.preventDefault();
    };
    window.addEventListener('error', on);
    const n = ['not json', 'null', '{"op":"wipe"}'].map((d) => said(el, d));
    window.removeEventListener('error', on);
    expect([n, errors, changes]).toEqual([[0, 0, 0], [], []]);
  });

  it('finds the instance under a React 16 fiber key, past nodes that are only half one', () => {
    const el = fibred('__reactInternalInstance$x', [
      null,
      { props: { options: [] } },
      { selectOption: () => undefined, props: {} },
      instance('Old'),
    ]);
    expect(ask(el, { op: 'list' })).toEqual({ options: ['Old'] });
  });

  it('gives up after 60 fibers', () => {
    const el = fibred('__reactFiber$x', [
      ...Array<null>(60).fill(null),
      instance('Far'),
    ]);
    expect(ask(el, { op: 'list' })).toBeNull();
  });

  it('reaches into a shadow root, and its reply gets out of it', () => {
    const el = fibred('__reactFiber$x', [instance('In')]);
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    host.attachShadow({ mode: 'open' }).append(el);
    let outside = 0;
    const on = () => outside++;
    document.addEventListener('jh-rs-said', on, true);
    expect(ask(el, { op: 'list' })).toEqual({ options: ['In'] });
    document.removeEventListener('jh-rs-said', on, true);
    expect(outside).toBe(1);
  });

  it('runs from its own source alone, as an injected function does', () => {
    const page = document.implementation.createHTMLDocument();
    // A fresh global that holds only what a page has: a module-level name in the helper throws here.
    runInNewContext(`(${rsHelper.toString()})()`, {
      document: page,
      HTMLInputElement,
      CustomEvent,
    });
    const el = page.body.appendChild(page.createElement('input'));
    Object.assign(el, {
      __reactFiber$x: { stateNode: instance('Alone'), return: null },
    });
    let got = '';
    el.addEventListener('jh-rs-said', (e) => {
      got = (e as unknown as { detail: string }).detail;
    });
    el.dispatchEvent(new CustomEvent('jh-rs-ask', { detail: '{"op":"list"}' }));
    expect(got).toBe('{"options":["Alone"]}');
  });

  it('every reply is {options} or {ok} and nothing else', () => {
    expect(new Set(replies.map((r) => Object.keys(r).join()))).toEqual(
      new Set(['options', 'ok']),
    );
  });
});

it('rsAsk takes the last reply, only if it is a JSON object, and stops listening', () => {
  const el = document.createElement('div');
  let answers: string[] = [];
  el.addEventListener('jh-rs-ask', () =>
    answers.forEach((detail) =>
      el.dispatchEvent(new CustomEvent('jh-rs-said', { detail })),
    ),
  );
  const off = vi.spyOn(el, 'removeEventListener');
  const got = [['{"a":1}', '{"a":2}'], ['5'], ['null'], ['[1]'], ['{']].map(
    (a) => {
      answers = a;
      return rsAsk(el, { op: 'list' });
    },
  );
  expect(got).toEqual([{ a: 2 }, null, null, null, null]);
  expect(off).toHaveBeenCalledTimes(5);
});

it('the helper source reaches nothing off the page', () => {
  const src = readFileSync(join(import.meta.dirname, 'rs-helper.ts'), 'utf8');
  expect(src).not.toMatch(
    /\bfetch\b|postMessage|chrome\.|XMLHttpRequest|sendBeacon|WebSocket|EventSource|\bImage\b|import\(|src=|\.src\b|\blocation\b|\bopen\(/,
  );
});
