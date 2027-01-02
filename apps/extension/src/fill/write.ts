// Writing into an employer's page (design §4 "Extension", I1, I4, I14, I16, I17). Everything a page could swap is
// checked again in the task that writes, and which question it was again after. Nothing here sends a form: the one
// click on the page is `clickPlanned`, and the submit guard is armed around every write.
import { quietly, quietScan, scan, scanArgs, SHOWN, type Field, type Found, type Gap, type Outline } from '@jh/shared/form-scan';
import type { FillItem } from '@jh/shared';
import { armGuard, deepActive, held, inOurs, ours, OUR_HOSTS } from '../content/submit-guard';
import { OUR_NODES } from '../content/press-guard';
import { canReturn, opens } from './choice';
import { pickOption, clearBox, menuOpen, pressOption, type TopIdle } from './dropdown';

export type Target = { el: Element; field: Field };
/** 'doubt': the page shows other words than ours after the person acted on it: they stay, to be checked. */
export type Result = 'ok' | 'doubt' | 'gone' | 'busy' | 'not-seen' | 'refused';

/** A radio is judged by a re-read this long after, never at once; text the same. */
export const READ_BACK_MS = 300;
const GUARD_MS = 100;
/** A page has this long to show the name of a file its input no longer holds. */
const UPLOAD_MS = 10_000;
const UPLOAD_POLL_MS = 100;

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** As `scan` reads a text off the page. */
export const norm = (t: string | null | undefined) =>
  (t ?? '').replace(/\s+/g, ' ').replace(/[^\P{Cc}\n\t]|[\u202a-\u202e\u2066-\u2069]/gu, '').replace(/\s+/g, ' ').trim();

const TEXT = new Set<Field['kind']>(['text', 'email', 'tel', 'url', 'number', 'date', 'textarea']);
const CHOICE = new Set<Field['kind']>(['radio', 'checkbox', 'buttons']);
const listed = (k: Field['kind']) => k === 'select' || CHOICE.has(k);

/** The person's own input, per element: ours and the page's events are not trusted and never count. */
const typedAt = new WeakMap<EventTarget, number>();
/** Of those, when they entered or picked a value there: a key alone changes nothing. */
const gaveAt = new WeakMap<EventTarget, number>();
/** A press or a key of theirs, by every element it went through: what a question we could not read was answered with. */
const heardAt = new WeakMap<EventTarget, number>();
const CHOICES = 'button, [type=radio], [type=checkbox], [type=file]';
let keyAt = -Infinity;
let gestureAt = -Infinity;
export function noteInput(e: { isTrusted: boolean; type?: string; key?: string; composedPath?: () => EventTarget[] }): void {
  // el.click() inside one of our dispatches raises a trusted input and change: those are ours.
  if (!e.isTrusted || inOurs()) return;
  // Nor is a press or a key on what we draw: our Undo is no act of theirs on the page.
  if (e.composedPath?.().some((at) => at instanceof Element && at.matches(OUR_HOSTS))) return;
  const now = performance.now();
  const type = e.type ?? 'keydown';
  // A change is also raised by the blur when a page moves focus: no sign that the person did anything now.
  if (type !== 'change') gestureAt = now;
  if (type === 'keydown') keyAt = now;
  if (e.key !== 'Tab' && /^(click|pointerdown|keydown|input|change)$/.test(type)) for (const at of e.composedPath?.() ?? []) heardAt.set(at, now);
  // A pick by mouse in a dropdown raises nothing on its box: the box whose list holds the option is marked too.
  // A list may pick as the mouse goes down, and take the option away before any click.
  const mouse = type === 'click' || type === 'pointerdown';
  const option = mouse && e.composedPath?.().find((at) => at instanceof Element && at.matches('[role=option]'));
  if (option)
    for (const box of document.querySelectorAll('[role=combobox]'))
      if (listOf(box)?.contains(option as Node)) for (const el of [box, listBehind(box)]) for (const map of [typedAt, gaveAt]) if (el) map.set(el, now);
  // An answer given with a key or the mouse. The whole path: a click on a button lands on what is inside it. A click
  // counts only on what a click answers: one into a text box changes nothing.
  // Passing through by Tab changes nothing.
  if (!(mouse || /^(keydown|input|change)$/.test(type)) || e.key === 'Tab' || e.key === 'Shift') return;
  for (const at of e.composedPath?.() ?? []) {
    const el = at instanceof Element ? at : undefined;
    const choice = !!el?.matches(CHOICES);
    if (mouse && !choice) continue;
    typedAt.set(at, now);
    // Text in a dropdown's box is a search, not its value: there Enter on the open list picks.
    const box = !!el?.matches('[role=combobox]');
    if (mouse || (type === 'keydown' ? box && e.key === 'Enter' && el?.getAttribute('aria-expanded') === 'true' : !box)) gaveAt.set(at, now);
  }
}
for (const type of ['keydown', 'input', 'change', 'click', 'pointerdown', 'touchstart', 'wheel'])
  addEventListener(type, noteInput, { capture: true, passive: true });
export const lastKey = () => keyAt;
/** A key, a press, a click, a touch or a wheel since `at`: the scroll or the focus may be theirs. */
// The cursor in a frame inside the page counts too: what they do there is not heard here.
// Known limit: a click just before our write that the page acts on later (700 ms) reads as the page's own change.
export const gestureSince = (at: number) => gestureAt > at || document.activeElement?.localName === 'iframe';
// And the way into such a frame: the page may move the cursor out of it again.
addEventListener('blur', (e) => {
  if (e.target === e.currentTarget && !inOurs() && document.activeElement?.localName === 'iframe') gestureAt = performance.now();
});
const since = (map: WeakMap<EventTarget, number>, els: Element[], at: number) => els.some((e) => (map.get(e) ?? -Infinity) > at);
const fieldOf = (t: Target) => (t.el.isConnected ? [t.el, ...group(t.el)] : [t.el]);
/** A key, or an answer given with the mouse, in one of `els` since `at`. */
export const typedInto = (els: Element[], at: number) => since(typedAt, els, at);

/** A key, or an answer given with the mouse, in the field since `at`. */
export const touched = (t: Target, at: number) => typedInto(fieldOf(t), at);
/** A value entered or picked by the person in the field since `at`. */
export const gave = (t: Target, at: number) => since(gaveAt, fieldOf(t), at);

/** Runs `write` with the submit guard armed, and for 100 ms after. */
export function guarded<T>(write: () => T): T {
  armGuard(true);
  try {
    return ours(write);
  } finally {
    setTimeout(() => armGuard(false), GUARD_MS);
  }
}

/** Focus to where it was, else nowhere: our panel (where the button pressed is) is a closed tree whose host takes none. */
export function focusBack(prev: Element | null): void {
  const now = deepActive() as HTMLElement | null;
  if (now === prev || prev?.isConnected === false) return;
  guarded(() => {
    if (prev && prev !== document.body && !prev.matches(OUR_HOSTS)) (prev as HTMLElement).focus({ preventScroll: true });
    else now?.blur();
  });
}

let dispatches = 0;
/**
 * One of our dispatches, guarded. Focus the page moved inside it goes `back` in the same task, `to` being where we meant
 * it to end. It is looked at once more when the page's own microtasks and 0 ms timers have run: a move by then goes back
 * too, unless the person acted since the dispatch or just before it. Only the latest dispatch looks, so that an earlier
 * one never takes back a move of ours. A later move is the person's or the page's, and stays.
 */
export function dispatch(send: () => void, to?: Element | null, back: Element | null = deepActive()): void {
  const at = performance.now();
  const mine = ++dispatches;
  guarded(send);
  if (deepActive() !== to) focusBack(back);
  const left = deepActive();
  setTimeout(() => {
    // ponytail: a key in the 10 ms before the dispatch leaves the page's move standing; it may have caused it. A page
    // that moves the cursor from a timer later than that after a key loses the move when we write in between.
    if (mine === dispatches && deepActive() !== left && gestureAt <= at - 10) focusBack(back);
  });
}

/** Which form an element is in: its place among the document's forms, their number, and its action. */
const formOf = (el: Element) => {
  const f = (el as HTMLInputElement).form ?? el.closest('form');
  return f ? `${[...document.forms].indexOf(f)}/${document.forms.length} ${f.getAttribute('action')}` : '';
};
/** What a gone element's question is told by. */
const identity = (f: Field, form: string) => JSON.stringify([f.kind, f.name, f.label, f.section, form, listed(f.kind) ? f.options : null]);
/** As last read while it was on the page. `alone`: no other question read the same. */
const known = new WeakMap<Element, { identity: string; form: string; alone: boolean }>();
/** The fields the reader marked, and the questions it could not read. */
const marked = () => [...document.querySelectorAll<HTMLElement>('[data-jh-f], [data-jh-g]')];
const idOf = (e: Element) => e.getAttribute('data-jh-f') ?? e.getAttribute('data-jh-g')!;
/** Set while `onePass` runs: the marked elements by id, from one search. */
let pass: { byId?: Map<string, HTMLElement[]> } | undefined;
export const elementsOf = (id: string): HTMLElement[] => {
  if (!pass) return marked().filter((e) => idOf(e) === id);
  if (!pass.byId) {
    pass.byId = new Map();
    for (const e of marked()) pass.byId.set(idOf(e), [...(pass.byId.get(idOf(e)) ?? []), e]);
  }
  return pass.byId.get(id) ?? [];
};
/** Runs `read` with one search of the page for all its `elementsOf`. Only for what changes nothing on the page. */
export function onePass<T>(read: () => T): T {
  const outer = pass;
  pass ??= {};
  try {
    return read();
  } finally {
    pass = outer;
  }
}

let nextId = 1;
let asked: Gap[] = [];
/** The questions the AI named, for as long as this document lives, and the fields it says are required (backlog 5). */
let found: Found[] = [];
const raised = new WeakSet<Element>();
export const raise = (el: Element) => void raised.add(el);
/** What a control the reader could not read showed when first seen, and when. It is answered once it shows something else
 *  after the person pressed it or typed in it: a page that only finished loading, or an answer elsewhere, is neither. */
const first = new WeakMap<Element, { shows: string; at: number }>();
export const gaps = (): Gap[] =>
  asked.filter((g) => {
    const el = elementsOf(g.id)[0] as HTMLInputElement | undefined;
    if (!el || g.kind === 'buttons') return !!el;
    // All choices of its question: a press on the second answers it as well. A switch is a question of its own.
    const same = g.kind === 'choice' && !el.matches('[role=switch]') ? (el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : `[type=${el.type}]`) : '';
    let box: Element = el;
    for (let p = same ? el.parentElement : null, i = 0; p && i < 3 && box === el; p = p.parentElement, i++)
      if (p.matches('[role=radiogroup], [role=group]') || p.querySelectorAll(same).length > 1) box = p;
    const group = box === el ? [el] : [...box.querySelectorAll(same)];
    const shows = group.map((e) => [(e as HTMLInputElement).value, (e as HTMLInputElement).checked, e.getAttribute('aria-checked'), g.kind === 'choice' ? '' : norm(e.textContent)].join()).join();
    const was = first.get(el);
    if (!was) first.set(el, { shows, at: performance.now() });
    return !was || was.shows === shows || ![box, ...group].some((e) => (heardAt.get(e) ?? -Infinity) > was.at);
  });
/** A button that sends the form, or a link: a question inside one is not pressed, as today. */
const DRAWN_SEND = 'button:not([type=button]):not([type=reset]), input[type=submit], input[type=image], a[href]';
/** Backlog 306: a radiogroup of buttons the page draws itself (no native input), each with its own words, all
 *  different, and a question the gap finder found (not "A question with no words"): a radio field at once, with no AI
 *  reading. Radios in no radiogroup, checkboxes, switches, a disabled radio, a group in a button that sends or a link: as today. */
function drawnRadios(): Found[] {
  const out: Found[] = [];
  for (const g of asked) {
    if (g.kind !== 'choice') continue;
    const label = g.label.trim();
    if (label === '' || label === 'A question with no words') continue;
    const el = elementsOf(g.id)[0];
    const group = el?.closest('[role=radiogroup]');
    if (!group) continue;
    if (group.closest(DRAWN_SEND) || group.querySelector('input[type=radio], input[type=checkbox], [role=checkbox], [role=switch]')) continue;
    const radios = [...group.querySelectorAll('[role=radio]')];
    if (radios.length < 2) continue;
    if (radios.some((r) => r.matches(':disabled') || r.hasAttribute('disabled') || r.getAttribute('aria-disabled') === 'true')) continue;
    const words = radios.map((r) => norm(r.getAttribute('aria-label')) || norm(r.textContent));
    if (words.some((w) => w === '') || new Set(words.map((w) => w.toLowerCase())).size !== words.length) continue;
    out.push({ els: radios, kind: 'radio', label: g.label, required: g.required, options: words });
  }
  return out;
}

/**
 * The page's questions. The one way fill.js reads them: ids stay what an earlier read gave, and no new element is given
 * an id an element of the page already carries.
 */
export function readFields(): Field[] {
  for (const e of document.querySelectorAll<HTMLElement>('[data-jh-f], [data-jh-c], [data-jh-g]'))
    for (const k of ['jhF', 'jhC', 'jhG']) nextId = Math.max(nextId, Number(e.dataset[k]) + 1 || 0);
  let read = quietScan(scanArgs({ formKnown: false, written: {}, nextId }), { found, raised });
  nextId = read.nextId;
  asked = read.gaps;
  // The read has just given ids to new elements.
  if (pass) pass.byId = undefined;
  // Backlog 306: a drawn radiogroup is a radio field at once. Read again once; keep only what the reader bears out, so
  // a group drawn anew is still filled by the found path (its signs relocate it).
  const drawn = drawnRadios();
  if (drawn.length) {
    found.push(...drawn);
    read = quietScan(scanArgs({ formKnown: false, written: {}, nextId }), { found, raised });
    nextId = read.nextId;
    asked = read.gaps;
    if (pass) pass.byId = undefined;
    const seen = new Set<Element>(read.fields.filter((f) => f.found).flatMap((f) => elementsOf(f.id)));
    const kept = drawn.filter((q) => q.els.every((e) => seen.has(e)));
    if (kept.length !== drawn.length) found = found.filter((q) => !drawn.includes(q) || kept.includes(q));
  }
  const seenNow = onePass(() =>
    read.fields.map((f) => {
      const els = elementsOf(f.id);
      const form = els[0] ? formOf(els[0]) : '';
      return { els, form, identity: identity(f, form) };
    }),
  );
  for (const f of seenNow) {
    const alone = seenNow.filter((o) => o.identity === f.identity).length === 1;
    for (const el of f.els) known.set(el, { identity: f.identity, form: f.form, alone });
  }
  return read.fields;
}

/** The form as numbered lines for the AI, of the block `at` or whole; null when nothing here looks like an application. */
export const outline = (at?: Element): Outline | null => {
  const read = quietScan(scanArgs({ formKnown: false, written: {}, nextId }), { found, raised, outline: { at } });
  nextId = read.nextId;
  asked = read.gaps;
  if (pass) pass.byId = undefined;
  return read.outline ?? null;
};

/** Takes up what the AI named. Gives back those the page bears out: the reader must find each where it is said to be. */
export function addFound(add: Found[]): Found[] {
  found.push(...add);
  const read = new Set(readFields().filter((f) => f.found).flatMap((f) => elementsOf(f.id)));
  const ok = (q: Found) => q.els.every((e) => read.has(e as HTMLElement));
  const kept = add.filter(ok);
  // One that is not there now is no question of this page: only those read once may come back.
  found = found.filter((q) => !add.includes(q) || kept.includes(q));
  return kept;
}

/** Leaves them to a later reading: they are questions the page has and nobody read. */
export function dropFound(drop: Found[]): void {
  found = found.filter((q) => !drop.includes(q));
}

/** Every element of the field `el` belongs to, in the order of its options. */
const group = (el: Element): HTMLElement[] => {
  const id = el.getAttribute('data-jh-f');
  return id === null ? [] : elementsOf(id);
};

/**
 * The target as the page has it now, or why not. A field is itself by its element. Only a gone element is looked for
 * again, by kind, name, label, section, form and options, and only when one field had and has them. `t.el` follows it.
 */
export function locate(t: Target, fields = readFields()): { field: Field; els: HTMLElement[] } | 'gone' | 'not-seen' {
  const was = known.get(t.el);
  const want = t.field;
  let field: Field | undefined;
  if (t.el.isConnected) {
    field = fields.find((f) => f.id === t.el.getAttribute('data-jh-f'));
    if (!field) return 'not-seen';
    if (identity({ ...field, name: want.name }, '') !== identity(want, '')) return 'gone';
  } else {
    if (!was?.alone) return 'gone';
    const found = fields.filter((f) => {
      const el = elementsOf(f.id)[0];
      return el !== undefined && identity(f, formOf(el)) === was.identity;
    });
    if (found.length !== 1) return 'gone';
    field = found[0];
  }
  const els = elementsOf(field.id);
  if (!els.length) return 'gone';
  if (!t.el.isConnected) t.el = els[0];
  return { field, els };
}

/**
 * The element drawn around `e`: its slot, its parent, or the host of its shadow root. Each is read with the browser's own
 * getter: a form answers `parentElement` or `assignedSlot` with its field of that name.
 */
function above(e: Element): Element | null {
  const get = (proto: object, name: string) => Object.getOwnPropertyDescriptor(proto, name)!.get!.call(e) as Element | null;
  const root = Node.prototype.getRootNode.call(e);
  return get(Element.prototype, 'assignedSlot') ?? get(Node.prototype, 'parentElement') ?? (root instanceof ShadowRoot ? root.host : null);
}
const opacity = (el: Element) => {
  let o = 1;
  for (let e: Element | null = el; e; e = above(e)) o *= Number(getComputedStyle(e).opacity || 1);
  return o;
};
const big = (el: Element) => {
  const b = el.getBoundingClientRect();
  return el.checkVisibility(SHOWN) && b.width > 4 && b.height > 4 && opacity(el) > 0.1;
};

/** What opens a list a page draws. */
export const LISTS = '[role=combobox], [aria-haspopup=listbox]';
/** The box the page draws for a native list it hides, as the reader marked it beside the list; and the way back. */
export function drawnFor(el: Element): HTMLElement | null {
  // A list the AI named is its own box.
  if (el.localName !== 'select' && el.matches(LISTS)) return el as HTMLElement;
  const id = el.localName === 'select' ? el.getAttribute('data-jh-f') : null;
  for (let p = id === null ? null : above(el), i = 0; p && i < 3; p = above(p), i++) {
    const box = [...p.querySelectorAll<HTMLElement>('[data-jh-d]')].find((b) => b.dataset['jhD'] === id);
    if (box) return box;
  }
  return null;
}
const listBehind = (box: Element): Element | null => {
  const id = box.getAttribute('data-jh-d');
  return id === null ? null : (elementsOf(id)[0] ?? null);
};
/** What says a radio or checkbox: its labels, else the elements that name it. */
export const labelsOf = (el: Element): Element[] => {
  const own = [...((el as HTMLInputElement).labels ?? [])];
  if (own.length || !el.matches('input[type=radio], input[type=checkbox]')) return own;
  return (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).flatMap((id) => (id && document.getElementById(id)) || []);
};

/** What the person looks at for this element: itself, or the styled stand-in `scan` accepts for it. */
export function standIn(el: HTMLElement, kind: Field['kind']): Element {
  if (kind === 'combobox') return el.closest('[class*=control]') ?? el;
  const drawn = drawnFor(el);
  if (drawn) return drawn;
  const file = kind === 'file';
  // The reader lists a text box or a select only when it is big enough itself, so no label ever stands in for one.
  if (big(el)) return el;
  const g = file ? el.closest('[role=group][aria-labelledby]') : null;
  const label = labelsOf(el).find(big);
  if (label && !g) return label;
  if (g) return g;
  // One the AI named, styled away with no label: the nearest thing around it that shows and is no other question's (Breezy).
  const named = found.find((q) => q.els.includes(el));
  if (named?.at && big(named.at)) return named.at;
  if (named)
    for (let p = above(el), i = 0; p && i < 4 && ![...p.querySelectorAll('[data-jh-f]')].some((o) => o !== el && o.getAttribute('data-jh-f') !== el.getAttribute('data-jh-f')); p = above(p), i++) if (big(p)) return p;
  return (file && el.closest('form#application-form .application-question') && el.parentElement) || el;
}

/** Any CSS colour as sRGB bytes, by painting it. */
const rgba = (color: string) => {
  const x = new OffscreenCanvas(1, 1).getContext('2d') as OffscreenCanvasRenderingContext2D;
  x.fillStyle = color;
  x.fillRect(0, 0, 1, 1);
  return x.getImageData(0, 0, 1, 1).data;
};

/** Text that can be read off its box. */
function inked(el: Element): boolean {
  const s = getComputedStyle(el);
  const ink = rgba(s.getPropertyValue('-webkit-text-fill-color') || s.color);
  if (ink[3] < 26) return false;
  // ponytail: the first opaque colour under it, else white; a picture behind it cannot be told. A dark page that
  // sets no background colour reads as white. Upgrade path: the canvas colour of the page's color-scheme.
  let under: ArrayLike<number> = [255, 255, 255];
  for (let e: Element | null = el; e; e = above(e)) {
    const b = getComputedStyle(e);
    if (b.backgroundImage && b.backgroundImage !== 'none') return true;
    const c = b.backgroundColor ? rgba(b.backgroundColor) : null;
    if (c && c[3] > 127) {
      under = c;
      break;
    }
  }
  return Math.abs(ink[0] - under[0]) + Math.abs(ink[1] - under[1]) + Math.abs(ink[2] - under[2]) >= 30;
}

const MASKS = ['maskImage', 'webkitMaskImage', 'webkitMaskBoxImageSource'] as const;

const FADED = /opacity\((0?\.0\d*|0\.1|0|[0-9]%|10%)\)/;

/** Whether the person can see this element of the field. Scrolls to it: call inside `quietly`. */
function seen(el: HTMLElement, kind: Field['kind']): boolean {
  const at = standIn(el, kind);
  at.scrollIntoView();
  const b = at.getBoundingClientRect();
  if (b.height < 10 || !(opacity(at) > 0.1)) return false;
  for (let e: Element | null = at; e; e = above(e)) {
    // Drawn in a closed shadow tree: its styles cannot be read from here.
    if (e !== at && !e.shadowRoot && globalThis.chrome?.dom?.openOrClosedShadowRoot(e as HTMLElement)) return false;
    const s = getComputedStyle(e) as unknown as Record<string, string | undefined>;
    if (MASKS.some((m) => s[m] && s[m] !== 'none') || FADED.test(s['filter'] ?? '')) return false;
  }
  // A react-select's own input is a sliver: its box carries the text's colour.
  if ((TEXT.has(kind) || kind === 'select' || kind === 'combobox') && !inked(at)) return false;
  // Covered, clipped away and off screen all show here. A closed shadow root answers with its host.
  // ponytail: a cover that lets clicks through (pointer-events: none) is not found. Upgrade path: none short of an
  // observer, which is asynchronous.
  const root = el.getRootNode() as Document | ShadowRoot;
  const [x, y] = [b.left + b.width / 2, b.top + b.height / 2];
  // Our own bar or tag lying there is no cover of the page's: the field under it is what is asked about.
  let hit = root.elementFromPoint(x, y);
  if (hit && OUR_NODES.has(hit)) hit = root.elementsFromPoint(x, y).find((h) => !OUR_NODES.has(h)) ?? null;
  return hit !== null && (at.contains(hit) || labelsOf(el).some((l) => l.contains(hit)));
}

/** Seen, every element of `els`, in this task, with every scroll position as it was. */
export const allSeen = (els: HTMLElement[], kind: Field['kind']) => quietly(() => els.every((el) => seen(el, kind)));

const proto = (el: Element, prop: string, v: unknown) =>
  (Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), prop) as PropertyDescriptor).set?.call(el, v);

/** `input` then `change`, both bubbling: what each widget the probe tried keeps. */
export function fire(el: Element, change = true): void {
  const w = el.ownerDocument.defaultView as Window & typeof globalThis;
  dispatch(() => {
    el.dispatchEvent(new w.InputEvent('input', { bubbles: true }));
    if (change) el.dispatchEvent(new w.Event('change', { bubbles: true }));
  });
}

export function setValue(el: Element, v: string, change = true): void {
  proto(el, 'value', v);
  fire(el, change);
}

/** The list a combobox shows: the one it names, else the one in its own widget. */
export function listOf(el: Element): Element | null {
  const id = el.getAttribute('aria-controls') ?? el.getAttribute('aria-owns');
  if (id) return document.getElementById(id);
  for (let p = el.parentElement, i = 0; p && i < 3; p = p.parentElement, i++) {
    if (p.querySelectorAll('[role=combobox]').length > 1) return null;
    const list = p.querySelector('[role=listbox]');
    if (list) return list;
  }
  return null;
}

/** The options of the list that is open by our press (dropdown.ts). */
export const opened = new WeakSet<Element>();
/** Roles that stand for a radio or a box: what such an element says of itself. */
const ON = 'aria-checked';

/**
 * The only click on the page. Takes a radio, checkbox or pressed-button pair of the planned field, or an option of its
 * list; everything else is refused. `half`: a drawn list's box is pressed in two tasks, as a person does.
 */
export function clickPlanned(el: Element, t: Target, half?: 'down' | 'up'): boolean {
  const kind = t.field.kind;
  const own = group(t.el);
  const drawn = kind === 'select' && t.field.drawn ? drawnFor(t.el) : null;
  const form = (t.el as HTMLInputElement).form ?? t.el.closest('form');
  const SENDS = 'button:not([type=button]):not([type=reset]), input[type=submit], input[type=image]';
  // Around a part of a drawn box too: the page hears the press there.
  const sends = drawn ? el.closest(SENDS) !== null : el.matches(SENDS);
  // One the AI named may be drawn (role radio, checkbox, switch): a closed list, so a link or a plain box is never pressed for it.
  const of = (type: string) =>
    own.includes(el as HTMLElement) &&
    ((el.localName === 'input' && (el as HTMLInputElement).type === type) || (t.field.found === true && !sends && el.matches(`[role=${type}], [role=switch]`)));
  const planned =
    (kind === 'radio' && of('radio')) ||
    (kind === 'checkbox' && of('checkbox')) ||
    (kind === 'buttons' && el.localName === 'button' && el.hasAttribute('aria-pressed') && own.includes(el as HTMLElement)) ||
    (kind === 'combobox' && !sends && el.matches('[role=option]') && listOf(t.el)?.contains(el) === true) ||
    // A list the page draws: its box, which the reader took only as no sender and no link, or an option of its open list.
    (drawn !== null && !sends && (drawn.contains(el) || (el.matches('[role=option]') && (listOf(drawn)?.contains(el) === true || (t.field.found === true && opened.has(el))))));
  const theirs = el.closest('form');
  // One the AI named may stand inside a button that sends.
  if (!planned || (t.field.found && el.closest(SENDS)) || el.closest('a[href]') || (theirs !== null && theirs !== form)) return false;
  dispatch(() => {
    // Such a list may open as the mouse goes down and pick as it comes up (Radix).
    const all = ['pointerdown', 'mousedown', 'pointerup', 'mouseup'] as const;
    if (drawn) for (const type of half === 'down' ? all.slice(0, 2) : half === 'up' ? all.slice(2) : all)
      el.dispatchEvent(new (type.startsWith('p') ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true, composed: true, button: 0, ...(type.startsWith('p') && { pointerType: 'mouse', pointerId: 1, isPrimary: true }) }));
    if (half === 'down') return;
    // BambooHR takes a click only with its count, which `click()` leaves at 0.
    if (drawn) el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, detail: 1 }));
    else (el as HTMLElement).click();
  });
  return true;
}

/**
 * The index in `field.options` an item means: the one it names if the text is still there, else the first with it, but
 * only when all with it are the same to the page too (`raw`).
 */
function optionIndex(field: Field, value: string, at: number | undefined, raw: (i: number) => string): number {
  if (at !== undefined && field.options[at] === value) return at;
  const hits = field.options.flatMap((o, i) => (o === value ? [i] : []));
  return hits.length && new Set(hits.map(raw)).size === 1 ? hits[0] : -1;
}

/** `scan` leaves out options with no text: the same list, as elements. */
const selectOptions = (el: HTMLSelectElement) => [...el.options].filter((o) => norm(o.text));
/** The option that is nobody's choice: the page's default, else the first (as `scan` reads a value). */
const unchosen = (el: HTMLSelectElement) =>
  [...el.options].find((o) => o.value === '') ?? [...el.options].filter((o) => o.defaultSelected).pop() ?? el.options[0];

const pressed = (el: HTMLElement) =>
  el.hasAttribute(ON) && el.localName !== 'input' ? el.getAttribute(ON) === 'true' : el.localName === 'button' ? el.getAttribute('aria-pressed') !== 'false' : (el as HTMLInputElement).checked;

/** The name the page shows for a file: its own chip or name line, else the input's. */
const chips = new WeakMap<Element, string>();
function shownFile(el: HTMLInputElement): string {
  const by = chips.get(el);
  // An input the page took away still sits in its old group: the one on the page now is found by its question.
  const g = el.isConnected
    ? el.closest('[role=group][aria-labelledby]')
    : by
      ? document.querySelector(`[role=group][aria-labelledby="${CSS.escape(by)}"]`)
      : null;
  const box = g ?? (el.isConnected ? el.closest('.application-question') : null);
  const chip = box?.querySelector('.file-upload__filename, .filename');
  let name = '';
  if (chip) {
    const c = chip.cloneNode(true) as Element;
    c.querySelectorAll('button, svg').forEach((e) => e.remove());
    name = norm(c.textContent);
  }
  return name || (el.isConnected ? [...(el.files ?? [])].map((f) => f.name).join(', ') : '');
}

/** What the field shows now; '' for nothing, and for a field that is gone. */
export function readBack(t: Target): string {
  const { kind } = t.field;
  const el = t.el as HTMLInputElement;
  if (kind === 'file') return shownFile(el);
  if (!el.isConnected) return '';
  if (TEXT.has(kind)) return el.value;
  if (kind === 'select') {
    if (el.localName !== 'select') {
      const shows = norm(el.textContent) || norm(el.value);
      return t.field.options.includes(shows) ? shows : '';
    }
    const select = el as unknown as HTMLSelectElement;
    const o = select.options[select.selectedIndex];
    return o && o.value !== '' ? norm(o.text) : '';
  }
  if (CHOICE.has(kind)) {
    const on = group(el).flatMap((e, i) => (pressed(e) ? [t.field.options[i]] : []));
    return on.join(', ');
  }
  if (kind !== 'combobox') return '';
  if (t.field.chosen === undefined) return el.value;
  const probe = { id: el.getAttribute('data-jh-f') ?? '', rs: true as const };
  return (scan(scanArgs({ formKnown: false, written: {}, nextId }, probe)) as unknown as { shows: string[] }).shows.join(', ');
}

/** The page may show what was typed in its own form: a phone number with its punctuation and country code. A box with its
 *  own country picker keeps the number national and holds the country beside it, so the code we wrote is not in what it
 *  shows (backlog 288, measured on intl-tel-input 29.5.13 and react-phone-number-input 3.4.18): the same number without
 *  its 1-3 digit code. */
function kept(kind: Field['kind'], shows: string, wanted: string): boolean {
  if (shows === wanted) return true;
  if (kind !== 'tel') return false;
  const [a, b] = [shows.replace(/\D/g, ''), wanted.replace(/\D/g, '')];
  if (b.length >= 7 && a.endsWith(b) && a.length - b.length <= 3) return true;
  return wanted.startsWith('+') && [1, 2, 3].some((n) => b.slice(n).length >= 7 && a === b.slice(n));
}

const empty = (f: Field, els: HTMLElement[]) =>
  CHOICE.has(f.kind) ? !els.some(pressed) : f.value === '' && (f.kind !== 'file' || shownFile(els[0] as HTMLInputElement) === '');

const TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  rtf: 'application/rtf',
};

function setFiles(el: HTMLInputElement, file?: { name: string; base64: string }): void {
  const w = el.ownerDocument.defaultView as Window & typeof globalThis;
  const data = new w.DataTransfer();
  if (file) {
    const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
    data.items.add(new w.File([bytes], file.name, { type: TYPES[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? '' }));
  }
  proto(el, 'files', data.files);
  fire(el);
}

/**
 * Puts `want` ('' for nothing) into a field that is not a dropdown, in this task. Returns what `readBack` should then
 * say, or null when it cannot be put (nothing was touched).
 */
function put(t: Target, els: HTMLElement[], want: string, at?: number): string | null {
  const { kind } = t.field;
  const el = els[0] as HTMLInputElement;
  if (TEXT.has(kind)) {
    if (el.readOnly || (el.maxLength >= 0 && want.length > el.maxLength)) return null;
    proto(el, 'value', want);
    // Read before the page hears of it: the browser's own form of the value (no newline in a text input).
    const wanted = el.value;
    if (want !== '' && wanted === '') return null;
    fire(el);
    return wanted;
  }
  if (kind === 'select') {
    const select = el as unknown as HTMLSelectElement;
    const all = selectOptions(select);
    const i = optionIndex(t.field, want, at, (j) => `${all[j]?.value}\n${all[j]?.textContent}`);
    const option = want === '' ? unchosen(select) : all[i];
    if (!option || (want !== '' && option.matches(':disabled'))) return null;
    proto(select, 'selectedIndex', option.index);
    fire(select);
    return option.value === '' ? '' : norm(option.text);
  }
  if (CHOICE.has(kind)) {
    const i = optionIndex(t.field, want, at, (j) => {
      const e = els[j] as HTMLInputElement;
      return `${e?.value}\n${(e?.labels?.[0] ?? e)?.textContent}`;
    });
    // For what cannot be taken back to nothing (`canReturn`), and for a choice not offered, nothing is clicked and the
    // read back differs.
    for (const [j, e] of els.entries())
      if (pressed(e) !== (j === i) && (canReturn(t.field, '') || j === i) && !clickPlanned(e, t)) return null;
    return want;
  }
  return null;
}

/** A field the person is at: the cursor is in it, or they left it holding half of a number or date (it reads ''). */
export const theirs = (els: HTMLElement[]) =>
  els.includes(deepActive() as HTMLElement) || els.some((e) => (e as HTMLInputElement).validity?.badInput === true);

/** What the elements held, as the page had it. */
const snapshot = (els: HTMLElement[]) => ({
  value: (els[0] as HTMLInputElement).value,
  index: (els[0] as unknown as HTMLSelectElement).selectedIndex,
  on: els.map(pressed),
});

/** Puts back what `before` holds, by element, unless the person is at it. A pair with no earlier choice stays. */
function putBack(t: Target, els: HTMLElement[], before: ReturnType<typeof snapshot>, since: number, wrote = ''): void {
  const { kind } = t.field;
  const el = els[0];
  if (theirs(els) || typedInto(els, since)) return;
  // A file is only ever written into an empty input.
  if (kind === 'file') {
    if (holds(el, wrote)) setFiles(el as HTMLInputElement);
  } else if (TEXT.has(kind)) setValue(el, before.value);
  else if (kind === 'select') {
    proto(el, 'selectedIndex', before.index);
    fire(el);
  } else {
    els.forEach((e, i) => {
      if (pressed(e) === before.on[i]) return;
      if (before.on[i] || kind === 'checkbox') clickPlanned(e, t);
      else if (kind === 'radio') {
        proto(e, 'checked', false);
        fire(e);
      }
    });
  }
}

const holds = (el: Element, name: string) => el.isConnected && [...((el as HTMLInputElement).files ?? [])].some((f) => f.name === name);

/** The text of the question a file's group is under, which outlives the input. */
const questionOf = (by: string | null | undefined) => norm(by ? document.getElementById(by)?.textContent : '');

export async function writeField(t: Target, item: FillItem, topIdle?: TopIdle, signal?: AbortSignal): Promise<Result> {
  const { kind } = t.field;
  const file = item.state === 'file' && kind === 'file';
  if (!file && !(item.state === 'fill' && kind !== 'file' && item.value !== '')) return 'refused';
  if (kind === 'combobox') return pickOption(t, (item as { value: string }).value, topIdle, signal);
  if (opens(t.field)) return pressOption(t, (item as { value: string }).value, topIdle, signal);

  const started = performance.now();
  // From here to the first await is one task: the checks, the write and the scroll back.
  const now = locate(t);
  if (typeof now === 'string') return now;
  const { field, els } = now;
  if (!empty(field, els) || theirs(els) || held()) return 'busy';
  if (!allSeen(els, kind)) return menuOpen() ? 'busy' : 'not-seen';
  const before = snapshot(els);
  let wanted: string | null;
  let by: string | null | undefined;
  let question = '';
  if (item.state === 'file') {
    const input = els[0] as HTMLInputElement;
    by = input.closest('[role=group][aria-labelledby]')?.getAttribute('aria-labelledby');
    if (by) chips.set(input, by);
    question = questionOf(by);
    setFiles(input, item);
    wanted = item.name;
  } else {
    const { value, option } = item as { value: string; option?: number };
    wanted = put(t, els, value, option);
  }
  if (wanted === null) return 'refused';

  await sleep(READ_BACK_MS);
  // An upload takes its time: its input holds the file, or the page comes to show its name.
  const landed = () => (kind === 'file' ? holds(t.el, wanted) || shownFile(t.el as HTMLInputElement) === wanted : true);
  while (!landed() && performance.now() - started < UPLOAD_MS) await sleep(UPLOAD_POLL_MS);
  // Which question it is now, not which it was: the page heard the write. A file's input may be gone by now.
  let after = els;
  if (kind === 'file' && !t.el.isConnected) {
    if (questionOf(by) !== question) return 'gone';
  } else {
    const at = locate(t);
    // A page may hide a file input once it has a file.
    if (typeof at === 'string' && !(kind === 'file' && at === 'not-seen')) {
      putBack(t, els, before, started, wanted);
      // Also when it is only hidden for now: we wrote to it, and what it shows when it is back is ours.
      return 'gone';
    }
    if (typeof at !== 'string') after = at.els;
  }
  if (kind === 'file' ? landed() : kept(kind, readBack(t), wanted)) return 'ok';
  // Keys in this field since the write: what differs may be the person's.
  if (typedInto(after, started)) return 'busy';
  // They did something elsewhere since (a date picker, a button of the page): it may be their value (O4b).
  const shown = readBack(t);
  if (shown && shown !== wanted && gestureSince(started)) return 'doubt';
  putBack(t, after, before, started, wanted);
  return 'refused';
}

/** Puts back what `readBack` said before we wrote. False when it cannot. A dropdown must still show `holds` when its turn comes. */
export async function restore(t: Target, was: string, topIdle?: TopIdle, holds?: string, signal?: AbortSignal): Promise<boolean> {
  const { kind } = t.field;
  // A file the page took away (input gone) cannot be taken back; a file is only ever written into an empty field.
  if (kind === 'file' && (!t.el.isConnected || was !== '')) return false;
  if (kind === 'combobox') return clearBox(t, was, topIdle, holds, signal);
  // Back to an earlier choice only: such a list offers no way to none.
  if (opens(t.field)) return was !== '' && (await pressOption(t, was, topIdle, signal, holds)) === 'ok';
  const now = locate(t);
  if (typeof now === 'string' || theirs(now.els) || held()) return false;
  let wanted: string | null = '';
  if (kind === 'file') setFiles(now.els[0] as HTMLInputElement);
  else wanted = put(t, now.els, was);
  if (wanted === null) return false;
  await sleep(READ_BACK_MS);
  if (kind !== 'file' && !t.el.isConnected) locate(t);
  return kept(kind, readBack(t), wanted);
}
