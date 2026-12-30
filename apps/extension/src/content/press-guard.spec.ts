// @vitest-environment jsdom
// The press guard over a stand-in observer and rects. What Chrome itself calls covered or see-through is
// test/fill-press*.chrome.spec.ts's.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Entry = { target: Element; isVisible?: boolean; intersectionRatio: number; boundingClientRect: { width: number } };
let fire: (entries: Entry[]) => void;
let options: unknown;
const observed = new Set<Element>();
let guard: typeof import('./press-guard');
let host: HTMLElement;
let button: HTMLElement;
let question: HTMLElement;

type Box = { left: number; top: number; width: number; height: number };
const at = new Map<Element, Box>();
/** A part of 100 x 30 laid out at that size, at `left`,`top`; `drawn` overrides what the screen shows. */
function part(tag: 'button' | 'div', root: ShadowRoot, left: number, top: number) {
  const el = document.createElement(tag);
  at.set(el, { left, top, width: 100, height: 30 });
  el.getBoundingClientRect = () => {
    const b = at.get(el)!;
    return { ...b, right: b.left + b.width, bottom: b.top + b.height } as DOMRect;
  };
  Object.defineProperties(el, { offsetWidth: { value: 100 }, offsetHeight: { value: 30 } });
  root.append(el);
  return el;
}
const see = (el: Element, isVisible: boolean, width = 100, intersectionRatio = 1) => fire([{ target: el, isVisible, intersectionRatio, boundingClientRect: { width } }]);
const move = (el: Element, by: Partial<Box>) => at.set(el, { ...at.get(el)!, ...by });
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** A real press: jsdom cannot make a trusted event. */
const press = { isTrusted: true } as Event;

// jsdom has no top layer: what showPopover opened stands in, until it is taken out of the page.
const opened = new Set<Element>();
const matches = Element.prototype.matches;
/** The gauge's observer, and how wide the page lays it out now. */
let zoomed: (width: number) => void;
let gaugeWidth: number;
const gauges = () => [...button.getRootNode().childNodes].filter((n) => (n as Element).className === 'jh-gauge') as HTMLElement[];

const covered = vi.fn();
const ok = (parts: Element[] = [button, question]) => guard.trusted(press, parts, covered);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  observed.clear();
  covered.mockClear();
  opened.clear();
  gaugeWidth = 10_000;
  HTMLElement.prototype.showPopover = function (this: HTMLElement) {
    this.setAttribute('popover', this.popover as string);
    opened.add(this);
  };
  HTMLElement.prototype.togglePopover = function (this: HTMLElement) {
    this.showPopover();
    return true;
  };
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
    return selector === ':popover-open' ? opened.has(this) && this.isConnected : matches.call(this, selector);
  });
  vi.stubGlobal('IntersectionObserver', class {
    gauge: boolean;
    constructor(private cb: (e: Entry[]) => void, o: { trackVisibility?: boolean }) {
      this.gauge = !o.trackVisibility;
      if (!this.gauge) { fire = cb; options = o; }
    }
    observe(el: Element) {
      if (!this.gauge) return void observed.add(el);
      el.getBoundingClientRect = () => ({ width: gaugeWidth }) as DOMRect;
      zoomed = (width) => this.cb([{ target: el, intersectionRatio: 0.1, boundingClientRect: { width } }]);
    }
    unobserve(el: Element) { observed.delete(el); }
    disconnect() { /* the gauge's */ }
  });
  guard = await import('./press-guard');
  document.documentElement.removeAttribute('style');
  host = document.createElement('span');
  document.documentElement.append(host);
  const root = host.attachShadow({ mode: 'closed' });
  button = part('button', root, 10, 10);
  question = part('div', root, 10, 100);
  for (const el of [button, question]) {
    guard.raise(el);
    guard.watch(el);
    see(el, true);
  }
  zoomed(10_000);
});
afterEach(() => {
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('asks the browser whether the whole of each part can be seen', () => {
  expect(options).toEqual({ threshold: [1], trackVisibility: true, delay: 100 });
  expect(observed.size).toBe(2);
});

it('acts on a press 700 ms after the parts appeared, not before, and says nothing', async () => {
  await later(699);
  expect(ok()).toBe(false);
  await later(1);
  expect(ok()).toBe(true);
  expect(covered).not.toHaveBeenCalled();
});

it('acts on the first press of a page long open', async () => {
  await later(3_600_000);
  expect(ok()).toBe(true);
});

it('refuses a press the page made, silently', async () => {
  await later(1_000);
  expect(guard.trusted({ isTrusted: false } as Event, [button], covered)).toBe(false);
  expect(covered).not.toHaveBeenCalled();
  expect(guard.trusted(press, [], covered)).toBe(false);
});

it('refuses a part that was never watched, or not yet seen', async () => {
  await later(1_000);
  const other = part('button', button.getRootNode() as ShadowRoot, 10, 50);
  expect(ok([other])).toBe(false);
  guard.raise(other);
  guard.watch(other);
  await later(1_000);
  expect(ok([other])).toBe(false);
  see(other, false, 0); // not laid out yet: nothing to say
  expect(ok([other])).toBe(false);
  expect(covered).not.toHaveBeenCalled();
});

it.each([['the button', () => button], ['the question only', () => question]])('says so when %s is covered, and waits 700 ms once it is clear', async (_n, which) => {
  await later(1_000);
  see(which(), false);
  expect(ok()).toBe(false);
  expect(covered).toHaveBeenCalledTimes(1);
  see(which(), true);
  await later(300);
  expect(ok()).toBe(false);
  expect(covered).toHaveBeenCalledTimes(1);
  await later(400);
  expect(ok()).toBe(true);
});

it('says so for a part the browser calls visible but not whole', async () => {
  await later(1_000);
  see(question, true, 100, 0.99);
  expect(ok()).toBe(false);
  expect(covered).toHaveBeenCalledTimes(1);
});

it('polls only while a part is on screen', async () => {
  see(button, false, 0);
  see(question, false, 0);
  expect(vi.getTimerCount()).toBe(0);
  const reads = vi.spyOn(button, 'getBoundingClientRect');
  await later(60_000);
  expect(reads).not.toHaveBeenCalled();
  see(question, true);
  expect(vi.getTimerCount()).toBe(1);
  await later(1_000);
  expect(reads).not.toHaveBeenCalled(); // the part that is away is not read either
  see(question, false, 0);
  expect(vi.getTimerCount()).toBe(0);
});

it('counts 700 ms from when the browser says visible, though the part was away when first watched', async () => {
  const late = part('button', button.getRootNode() as ShadowRoot, 10, 50);
  move(late, { width: 0, height: 0 });
  guard.raise(late);
  guard.watch(late);
  await later(1_000);
  move(late, { width: 100, height: 30 });
  see(late, true);
  await later(699);
  expect(ok([late])).toBe(false);
  await later(1);
  expect(ok([late])).toBe(true);
});

it('keeps the clock when the browser repeats that a part is visible', async () => {
  await later(500);
  see(button, true);
  await later(200);
  expect(ok()).toBe(true);
});

describe('a part that moves', () => {
  it('under the pointer at the press is not pressed', async () => {
    await later(1_000);
    move(button, { left: 40 });
    expect(ok()).toBe(false);
    expect(covered).not.toHaveBeenCalled();
    await later(700);
    expect(ok()).toBe(true);
  });
  it('the clock starts at the move, not at the press', async () => {
    await later(1_000);
    move(question, { top: 130 });
    await later(800);
    expect(ok()).toBe(true);
  });
  it('a move since the last look restarts it too', async () => {
    await later(1_000);
    move(button, { left: 40 });
    await later(300);
    expect(ok()).toBe(false);
  });
});

it.each([
  ['partly past the left edge', { left: -1 }],
  ['partly past the top', { top: -1 }],
  ['partly past the right edge', { left: innerWidth - 99 }],
  ['partly past the bottom', { top: innerHeight - 29 }],
  ['scaled wider', { width: 200 }],
  ['scaled taller', { height: 60 }],
])('says so for a part %s', async (_name, box) => {
  move(button, box);
  await later(1_000);
  expect(ok()).toBe(false);
  expect(covered).toHaveBeenCalledTimes(1);
});

describe('the top layer', () => {
  beforeEach(() => later(1_000));
  const refused = () => {
    expect(ok()).toBe(false);
    expect(covered).toHaveBeenCalledTimes(1);
  };

  it('is opened by us, by hand only', () => {
    expect([button.popover, opened.has(button)]).toEqual(['manual', true]);
  });
  it('a part that is not open there is not pressed', () => {
    opened.delete(question);
    refused();
  });
  it('a part inside one of ours that is open counts as open', async () => {
    const root = button.getRootNode() as ShadowRoot;
    const menu = document.createElement('div');
    root.append(menu);
    const item = part('button', root, 10, 50);
    menu.append(item);
    guard.watch(item);
    see(item, true);
    await later(1_000);
    expect(ok([item])).toBe(false);
    guard.raise(menu);
    expect(ok([item])).toBe(true);
  });
  it('the host moved out from under <html> is not pressed', () => {
    document.body.append(host);
    refused();
  });
  it.each([['taken out and put back', () => { host.remove(); document.documentElement.append(host); }],
    ['moved', () => { document.body.append(host); document.documentElement.append(host); }]])(
    'the host %s: every part is opened again and waits 700 ms anew', async (_name, act) => {
      opened.clear();
      act();
      await later(0);
      expect([button, question, ...gauges()].map((el) => opened.has(el))).toEqual([true, true, true]);
      expect(ok()).toBe(false);
      await later(699);
      expect(ok()).toBe(false);
      await later(1);
      expect(ok()).toBe(true);
    });
  it('the host taken out for good is not opened, and nothing throws', async () => {
    const show = vi.spyOn(HTMLElement.prototype, 'togglePopover');
    host.remove();
    await later(1_000);
    expect(show).not.toHaveBeenCalled();
    expect(ok()).toBe(false);
  });
  it('another node of the page under <html> restarts nothing', async () => {
    const other = document.createElement('div');
    document.documentElement.append(other);
    await later(0);
    expect(ok()).toBe(true);
    other.remove();
  });

  it('painted at another width than it is laid out, by a zoom put on for the paint: not pressed', async () => {
    zoomed(15_000);
    await later(1_000);
    refused();
  });
  it('a zoom that holds is painted as laid out, and the parts themselves tell it', async () => {
    gaugeWidth = 15_000;
    zoomed(15_000);
    await later(700);
    expect(ok()).toBe(true);
  });
  it('a change of what is painted restarts the clock, the same width again does not', async () => {
    zoomed(10_000);
    expect(ok()).toBe(true);
    zoomed(15_000);
    zoomed(10_000);
    await later(699);
    expect(ok()).toBe(false);
    await later(1);
    expect(ok()).toBe(true);
    expect(covered).not.toHaveBeenCalled();
  });
  it('until the gauge has been painted once, no press acts and none is called covered', async () => {
    guard.unwatch(button);
    guard.unwatch(question);
    guard.watch(button);
    see(button, true);
    await later(1_000);
    expect(ok([button])).toBe(false);
    expect(covered).not.toHaveBeenCalled();
    zoomed(10_000);
    await later(700);
    expect(ok([button])).toBe(true);
  });
  it('one gauge a root: it goes with the last part, and a new root gets its own', () => {
    expect(gauges()).toHaveLength(1);
    const old = gauges()[0];
    guard.unwatch(button);
    expect(gauges()).toHaveLength(1);
    const next = document.createElement('span');
    document.documentElement.append(next);
    const other = part('button', next.attachShadow({ mode: 'open' }), 10, 10);
    guard.watch(other);
    expect(old.isConnected).toBe(false);
    expect(next.shadowRoot!.querySelectorAll('.jh-gauge')).toHaveLength(1);
    guard.unwatch(question);
    guard.unwatch(other);
    expect(next.shadowRoot!.querySelectorAll('.jh-gauge')).toHaveLength(0);
    next.remove();
  });
});

it('unwatch stops observing, and the sampling once nothing is left', () => {
  guard.unwatch(button);
  expect([...observed]).toEqual([question]);
  expect(vi.getTimerCount()).toBe(1);
  expect(ok([button])).toBe(false);
  guard.unwatch(question);
  expect(vi.getTimerCount()).toBe(0);
});

it('what is done on our host is not told to the page, and our own listeners still hear it (review I6b, M1)', () => {
  const ours = document.body.appendChild(document.createElement('span'));
  const inside = ours.attachShadow({ mode: 'open' }).appendChild(document.createElement('button'));
  const heard: string[] = [];
  const page = (e: Event) => heard.push(`page ${e.type}`);
  const types = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'keydown', 'keypress', 'keyup', 'focusin', 'focusout', 'touchstart'];
  for (const type of types) {
    document.addEventListener(type, page);
    inside.addEventListener(type, () => heard.push(type));
  }
  guard.keepFromPage(ours);
  for (const type of types) inside.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  expect(heard).toEqual(types);
  for (const type of types) document.removeEventListener(type, page);
  ours.remove();
});
