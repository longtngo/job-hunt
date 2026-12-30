// Shared by src/fill/write*.spec.ts: the jsdom stand-ins and the helpers. It registers hooks for the file that imports it.
// jsdom has no layout: the stand-in below gives every element its own row, and elementFromPoint answers with the row's
// element unless a test covers it.
import type { FillItem } from '@jh/shared';
import { ghPage, rsBox, type RsBox } from './fixtures/forms/api-fixtures';
import { mount, type State } from './fixtures/forms/app';
import { afterEach, beforeEach, onTestFinished, vi } from 'vitest';
import { noteInput, readFields, type Target } from '../src/fill/write';
import { notePress } from '../src/content/submit-guard';

/** An element laid over everything, or null. */
export let cover: Element | null = null;
export const setCover = (el: Element | null) => { cover = el; };
export const all = () => [...document.querySelectorAll('*')];
export const chosenFiles = new WeakMap<HTMLInputElement, File[]>();

beforeEach(() => {
  cover = null;
  document.body.innerHTML = '';
  window.innerHeight = 1_000_000;
  window.innerWidth = 1_000;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const top = all().indexOf(this) * 40;
    const height = Number((this as HTMLElement).dataset?.['h'] ?? 30);
    return { x: 0, y: top, left: 0, top, width: 200, height, right: 200, bottom: top + height } as DOMRect;
  });
});
afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as { jhPressed?: number }).jhPressed;
  delete (globalThis as { jhMark?: object }).jhMark;
  // The last key is kept by the module: one stamped by a faked clock would hold every later dropdown.
  vi.spyOn(performance, 'now').mockReturnValue(-1e12);
  noteInput({ isTrusted: true });
  vi.restoreAllMocks();
});

Object.assign(Element.prototype, { scrollBy: () => undefined, scrollTo: () => undefined });
Element.prototype.checkVisibility = function (this: Element) {
  const s = getComputedStyle(this);
  if (s.display === 'none' || s.visibility === 'hidden' || this.hasAttribute('hidden')) return false;
  return this.parentElement?.checkVisibility() ?? true;
};
document.elementFromPoint = (_x: number, y: number) => cover ?? all()[Math.floor(y / 40)] ?? null;
vi.stubGlobal('CSS', { escape: (s: string) => s });
vi.stubGlobal(
  'OffscreenCanvas',
  class {
    getContext() {
      let color = '';
      return {
        set fillStyle(c: string) {
          color = c;
        },
        fillRect: () => undefined,
        getImageData: () => {
          const n = color.match(/[\d.]+/g)?.map(Number);
          const data = color === 'transparent' ? [0, 0, 0, 0] : n && n.length >= 3 ? [n[0], n[1], n[2], (n[3] ?? 1) * 255] : [0, 0, 0, 255];
          return { data };
        },
      };
    }
  },
);
// jsdom has no DataTransfer and takes no FileList but its own.
window.DataTransfer = class {
  list: File[] = [];
  items = { add: (f: File) => void this.list.push(f) };
  get files() {
    return this.list;
  }
} as unknown as typeof DataTransfer;
Object.defineProperty(HTMLInputElement.prototype, 'files', {
  configurable: true,
  get(this: HTMLInputElement) {
    return chosenFiles.get(this) ?? [];
  },
  set(this: HTMLInputElement, f: File[]) {
    chosenFiles.set(this, f);
  },
});

// jsdom leaves an unset opacity '' (the reader multiplies it: 0), and has no pseudo-element styles.
export const computed = window.getComputedStyle.bind(window);
vi.stubGlobal('getComputedStyle', (el: Element) => {
  const s = computed(el);
  return new Proxy(s, {
    get: (t, p) => {
      const v = Reflect.get(t, p);
      if (p === 'opacity' && !v) return '1';
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
});

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The person's key in this element, or their press (which moves the cursor). Only a trusted one can be made this way. */
export const keyIn = (el: Element) => noteInput({ isTrusted: true, type: 'keydown', composedPath: () => [el] });
export const press = () => noteInput({ isTrusted: true, type: 'pointerdown' });
export const $ = <T extends Element = HTMLInputElement>(sel: string) => document.querySelector(sel) as T;
export const target = (label: string): Target => {
  const field = readFields().find((f) => f.label === label);
  if (!field) throw new Error(`no field ${label}: ${readFields().map((f) => f.label)}`);
  return { el: document.querySelector(`[data-jh-f="${field.id}"]`) as Element, field };
};
export const fill = (value: string, option?: number): FillItem => ({ id: 'x', required: false, state: 'fill', value, option, from: 'details' });
export const RESUME: FillItem = { id: 'x', required: false, state: 'file', name: 'cv.pdf', base64: btoa('%PDF-1') };
export const NAME_EMAIL = '<label>Full name<input name="name"></label><label>Email<input type="email" name="email"></label>';
/** A plain form beside name and email, so the reader takes it for an application. */
export const page = (inner: string) => {
  document.body.innerHTML = `<form>${NAME_EMAIL}${inner}</form>`;
};
/** Their click, input or change on this element. */
export const mouse = (el: Element, type = 'click') => noteInput({ isTrusted: true, type, composedPath: () => [el, document.body] });
/** innerHTML runs no script: the mimics' are run in order, as the parser would. */
export const load = (html: string) => {
  document.body.innerHTML = html;
  for (const s of document.querySelectorAll('script')) new Function(s.textContent as string)();
};

export async function react(): Promise<() => State> {
  let state = {} as State;
  document.body.innerHTML = '<div id="root"></div>';
  mount($('#root'), (s) => (state = s));
  await wait(20);
  return () => state;
}
export const rerender = async () => {
  (globalThis as { jhRerender?: () => void }).jhRerender?.();
  await wait(20);
};

export const BOXES = (...boxes: RsBox[]) => load(ghPage(`${NAME_EMAIL}${boxes.map((b) => rsBox(b)).join('')}`));
export const COUNTRY: RsBox = { id: 'country', label: 'Country', options: ['Canada', 'Mexico'], clearable: true };
export const shows = (id: string) => $(`#${id}`).closest('.select__control')!.querySelector('.select__single-value')?.textContent ?? '';
export const open = (id: string) => $(`#${id}`).getAttribute('aria-expanded') === 'true';

export const submitsSeen = () => {
  const seen = { n: 0 };
  const on = (e: Event) => {
    seen.n++;
    e.preventDefault();
  };
  document.addEventListener('submit', on);
  onTestFinished(() => document.removeEventListener('submit', on));
  return seen;
};
export const sends = () => document.querySelector('form')!.requestSubmit();
/** The person's event at `sel`, as the guard hears it at the window. */
export function act(sel: string, type: string, key?: string, isTrusted = true): void {
  const path: Element[] = [];
  for (let e: Element | null = $(sel); e; e = e.parentElement) path.push(e);
  notePress({ isTrusted, type, key, composedPath: () => path });
}
/** Runs `change` as the page's handler the first time `el` hears `type`. */
export const once = (sel: string, type: string, change: (el: HTMLInputElement) => void) =>
  $(sel).addEventListener(type, () => change($(sel)), { once: true });
