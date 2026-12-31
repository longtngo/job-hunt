/**
 * Reading, picking and clearing a react-select box from its React props.
 *
 * `rsHelper` runs in the page's MAIN world (React's own keys are seen only there) and must stay
 * self-contained: it is injected as source. `rsAsk` may run in either world.
 *
 * The contract: a `jh-rs-ask` CustomEvent on the box's input, `detail` a JSON `RsAsk`. The helper answers,
 * before `dispatchEvent` returns, with a `jh-rs-said` event on the same input, `detail` JSON `{options}`
 * (to `list`) or `{ok}` (to `pick` and `clear`). No react-select behind the input, or an unknown ask: no answer.
 * Nor to `list` on a box whose `formatOptionLabel` draws an option with words other than its label.
 * The page can forge an answer, so a caller checks what it gets.
 *
 * This file must hold no network or messaging calls (its spec checks the source).
 */
export type RsAsk =
  | { op: 'list' }
  | { op: 'pick'; label: string }
  | { op: 'clear' };

export function rsHelper(): void {
  const g = globalThis as unknown as Record<symbol, boolean>;
  const flag = Symbol.for('jh-rs-helper');
  if (g[flag]) return;
  g[flag] = true;
  type Rs = {
    props: {
      options: unknown[];
      isMulti?: boolean;
      getOptionLabel: (o: unknown) => unknown;
      formatOptionLabel?: unknown;
    };
    state: { selectValue: unknown[] };
    selectOption: (o: unknown) => void;
    clearValue: () => void;
    isOptionDisabled: (o: unknown, v: unknown[]) => boolean;
    isOptionSelected: (o: unknown, v: unknown[]) => boolean;
  };
  // As the form reader reads a text (form-scan.ts `norm`): the pick compares against what the read gave.
  const norm = (t: string) =>
    t
      .replace(/\s+/g, ' ')
      .replace(/[^\P{Cc}\n\t]|[\u202a-\u202e\u2066-\u2069]/gu, '')
      // Again: a mark between two spaces leaves two, and a text normed twice must read the same.
      .replace(/\s+/g, ' ')
      .trim();
  const instance = (el: Element): Rs | null => {
    const key = Object.keys(el).find(
      (k) =>
        k.startsWith('__reactFiber$') ||
        k.startsWith('__reactInternalInstance$'),
    );
    let f = key
      ? (
          el as unknown as Record<
            string,
            { return: unknown; stateNode: unknown } | null
          >
        )[key]
      : null;
    // ponytail: react-select's instance sits a few fibers up; 60 is the ceiling, raise it if a wrapper goes deeper.
    for (let i = 0; f && i < 60; i++, f = f.return as typeof f) {
      const s = f.stateNode as Partial<Rs> | null;
      if (
        s &&
        typeof s.selectOption === 'function' &&
        Array.isArray(s.props?.options)
      )
        return s as Rs;
    }
    return null;
  };
  /** Each option, groups flattened, with its label as text: a string or a number, else null. */
  const listed = (s: Rs) =>
    s.props.options
      .flatMap((o) =>
        Array.isArray((o as { options?: unknown } | null)?.options)
          ? (o as { options: unknown[] }).options
          : [o],
      )
      .map((o) => {
        const l = s.props.getOptionLabel(o);
        return {
          o,
          label:
            typeof l === 'string' || typeof l === 'number'
              ? norm(String(l))
              : null,
        };
      });
  /** The text a rendered node draws: strings and numbers; arrays, fragments and host elements by their children, a
   *  component by its `children` only. Anything else, or a node too deep or with too many parts: a throw. */
  const words = (n: unknown, deep: number, left: { parts: number }): string => {
    if (deep > 20 || --left.parts < 0) throw new Error('too big');
    if (typeof n === 'string' || typeof n === 'number') return String(n);
    if (n === null || n === undefined || typeof n === 'boolean') return '';
    if (Array.isArray(n))
      return n.map((c) => words(c, deep + 1, left)).join('');
    const { type, props } = n as {
      type?: unknown;
      props?: { children?: unknown; dangerouslySetInnerHTML?: unknown };
    };
    if (
      props &&
      props.dangerouslySetInnerHTML === undefined &&
      (typeof type === 'string' ||
        typeof type === 'function' ||
        type === Symbol.for('react.fragment'))
    )
      return words(props.children, deep + 1, left);
    throw new Error('unknown');
  };
  /** Whether the menu draws each of these as its label: react-select draws with the page's `formatOptionLabel` when it
   *  has one, and a reader of the menu or of the shown value then sees other words than the label. A throw: no. */
  const drawn = (s: Rs, rows: { o: unknown; label: string | null }[]) => {
    try {
      const own = s.props.formatOptionLabel;
      if (typeof own !== 'function') return true;
      const meta = {
        context: 'menu',
        inputValue: '',
        selectValue: s.state.selectValue,
      };
      return rows.every(
        (x) =>
          norm(words(own.call(s.props, x.o, meta), 0, { parts: 100 })) ===
          x.label,
      );
    } catch {
      return false;
    }
  };
  document.addEventListener(
    'jh-rs-ask',
    (e) => {
      const el = e.composedPath()[0];
      if (!(el instanceof HTMLInputElement)) return;
      let q: RsAsk;
      try {
        q = JSON.parse(String((e as CustomEvent).detail));
      } catch {
        return;
      }
      const s = instance(el);
      if (!s || !q || !['list', 'pick', 'clear'].includes(q.op)) return;
      let said: { options: string[] } | { ok: boolean };
      try {
        const v = s.state.selectValue;
        if (q.op === 'list') {
          const rows = listed(s).filter(
            (x) => x.label !== null && !s.isOptionDisabled(x.o, v),
          );
          // No answer: the menu itself is read then (Apply for me), or the keys are used (Fill the form).
          if (!drawn(s, rows)) return;
          said = { options: rows.map((x) => x.label as string) };
        } else if (q.op === 'pick') {
          const hits = listed(s).filter(
            (x) => x.label !== null && x.label === q.label,
          );
          const ok =
            hits.length === 1 &&
            !s.isOptionDisabled(hits[0].o, v) &&
            !s.isOptionSelected(hits[0].o, v);
          if (ok) s.selectOption(hits[0].o);
          said = { ok };
        } else {
          const ok = !s.props.isMulti;
          if (ok) s.clearValue();
          said = { ok };
        }
      } catch {
        said = q.op === 'list' ? { options: [] } : { ok: false };
      }
      el.dispatchEvent(
        new CustomEvent('jh-rs-said', {
          detail: JSON.stringify(said),
          composed: true,
        }),
      );
    },
    true,
  );
}

/** Asks the helper about `el` and returns its last reply; null when there is none or it is no JSON object. */
export function rsAsk(el: Element, q: RsAsk): Record<string, unknown> | null {
  let got: unknown;
  const on = (e: Event) => {
    got = (e as CustomEvent).detail;
  };
  el.addEventListener('jh-rs-said', on);
  try {
    el.dispatchEvent(
      new CustomEvent('jh-rs-ask', {
        detail: JSON.stringify(q),
        composed: true,
      }),
    );
  } finally {
    el.removeEventListener('jh-rs-said', on);
  }
  try {
    const r: unknown = JSON.parse(String(got));
    return typeof r === 'object' && !Array.isArray(r)
      ? (r as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
