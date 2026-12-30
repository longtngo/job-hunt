// @vitest-environment jsdom
// What the fill adds to the corner: the pill, the menu item and the room for the bar. The guard is a stand-in (its
// own spec and test/fill-press*.chrome.spec.ts hold it); the closed root is opened so it can be read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEXTS } from '../texts';

const press = { trusted: vi.fn(), watch: vi.fn(), unwatch: vi.fn(), raise: vi.fn(), keepFromPage: vi.fn(), SETTLE_MS: 700 };
vi.mock('./press-guard', () => press);
vi.mock('./look', () => ({ registerSheet: vi.fn() }));
let corner: typeof import('./corner');
let root: ShadowRoot | undefined;
const sendMessage = vi.fn();
const attach = Element.prototype.attachShadow;

beforeEach(async () => {
  // jsdom has no constructable sheets: this one keeps its text.
  vi.stubGlobal('CSSStyleSheet', class { text = ''; cssRules = []; replaceSync(t: string) { this.text = t; } });
  vi.stubGlobal('chrome', { runtime: { id: 'x', sendMessage, onMessage: { addListener: vi.fn() } } });
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element) {
    root = attach.call(this, { mode: 'open' });
    root.adoptedStyleSheets = [];
    return root;
  });
  press.trusted.mockReturnValue(true);
  root = undefined;
  vi.resetModules();
  corner = await import('./corner');
});
afterEach(() => {
  document.querySelectorAll('[data-jh-corner]').forEach((e) => e.remove());
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const state = (more: Partial<Parameters<typeof corner.applyState>[0]> = {}) =>
  corner.applyState({ configured: true, rules: [], hidden: false, pos: null, ...more });
const hosts = () => document.querySelectorAll<HTMLElement>('[data-jh-corner]');
const $ = <T extends HTMLElement = HTMLElement>(s: string) => root!.querySelector<T>(s)!;
const fillItem = () => $<HTMLButtonElement>('.menu button');
const shows = () => $('.spot').classList.contains('can-fill');

describe.each([['the pill', () => $('.pill')], ['the menu item', fillItem]])('%s', (_name, control) => {
  beforeEach(() => state());

  it('starts a fill on a press that is the person\'s, answering for itself', () => {
    control().click();
    expect(press.trusted.mock.calls[0][1]).toEqual([control()]);
    expect(sendMessage.mock.calls.map((c) => c[0])).toEqual([{ type: 'fill-start' }]);
    expect(press.watch).toHaveBeenCalledWith(control());
  });
  it('starts nothing on any other press, and says so when told it is covered', () => {
    press.trusted.mockImplementation(() => false);
    control().click();
    expect($('.bub').textContent).toBe('');
    press.trusted.mockImplementation((_e, _p, covered) => (covered(), false));
    control().click();
    expect(sendMessage).not.toHaveBeenCalled();
    expect($('.bub').textContent).toBe(TEXTS.covered);
  });
});

// The worker's registration can go stale: every send then fails at once, and only reloading the extension helps.
const NOBODY = 'Could not establish connection. Receiving end does not exist.';
const item = (label: string) => [...root!.querySelectorAll<HTMLElement>('.menu button')].find((b) => b.textContent === label)!;
it.each([
  ['Fill', () => $('.pill'), NOBODY, TEXTS.reloadExtension],
  ['Fill, the answer lost', () => $('.pill'), 'The message port closed before a response was received.', TEXTS.unconfirmed],
  ['Open', () => item(TEXTS.menuOpen), NOBODY, TEXTS.reloadExtension],
  ['Options', () => item(TEXTS.menuOptions), NOBODY, TEXTS.reloadExtension],
])('a send that fails says why: %s', (_name, control, message, said) => {
  sendMessage.mockImplementationOnce((_msg, reply: () => void) => {
    Object.assign(chrome.runtime, { lastError: { message } });
    reply();
  });
  state();
  control().click();
  expect($('.bub').textContent).toBe(said);
});

it('the menu item is first, is named without its keys, and closes the menu only when it acts', () => {
  state();
  expect(fillItem().firstChild!.textContent).toBe(TEXTS.fillMenu);
  expect(fillItem().querySelector('kbd[aria-hidden=true]')!.textContent).toBe(TEXTS.fillKeys);
  $('.chev').click();
  press.trusted.mockReturnValue(false);
  fillItem().click();
  expect($('.menu').classList.contains('open')).toBe(true);
  press.trusted.mockReturnValue(true);
  fillItem().click();
  expect($('.menu').classList.contains('open')).toBe(false);
});

it('the pill shows when the worker says so, before or after the button is built', () => {
  corner.setCanFill(true);
  state();
  expect(shows()).toBe(true);
  corner.setCanFill(false);
  expect(shows()).toBe(false);
  corner.setCanFill(true);
  expect(shows()).toBe(true);
});

it.each([[169, true], [170, false]])('at x %i the pill leads to the right: %s', (x, right) => {
  state({ pos: { x, y: 100 } });
  expect($('.spot').classList.contains('lead-right')).toBe(right);
});

const text = (i: number) => (root!.adoptedStyleSheets[i] as unknown as { text: string }).text;
/** Where the host's own sheet puts it: the last one, so that it beats the reset. */
const geo = () => text(1);
const NO_ROOM = ':host{width:0!important;height:0!important}';

it('the host takes no style from the page, and every value of its own beats it too', () => {
  state();
  const host = /\n:host\{([^}]*)\}/.exec(text(0))![1].split(';').map((d) => d.trim()).filter(Boolean);
  expect(host[0]).toBe('all:initial!important');
  expect(host.filter((d) => !d.endsWith('!important'))).toEqual([]);
  expect(host.map((d) => d.split(':')[0])).toEqual(expect.arrayContaining(
    ['position', 'z-index', 'display', 'width', 'height', 'direction', 'zoom', 'font', 'color', 'cursor']));
  expect(text(0)).toContain(':host{color:#e2e8e6!important}');
});

// The floated key hint counts as a cover to Chrome unless its item is positioned (test/fill-press*.chrome.spec.ts).
it('each menu item is positioned, so its own key hint does not cover it', () => {
  state();
  expect(text(0)).toContain('.menu button{display:block;position:relative;');
});

it('stands where its own sheet says, which the page cannot write', () => {
  state({ pos: { x: 300, y: 200 } });
  expect(geo()).toContain(':host{left:300px!important;top:200px!important}');
  // Pixel numbers, and no custom property: a page can register any name of ours.
  expect(geo()).toContain('.pill{top:204px;right:calc(100% - 254px)}');
  expect(geo()).not.toContain('--');
  expect(hosts()[0].getAttribute('style')).toBeNull();
});

it('the pill steps aside while the menu is open, and the bar\'s rules follow the spot', () => {
  corner.barRoot().append(document.createElement('aside'));
  state();
  expect(root!.firstElementChild!.className).toContain('spot');
  $('.chev').click();
  expect($('.spot').classList.contains('menu-open')).toBe(true);
  $('.chev').click();
  expect($('.spot').classList.contains('menu-open')).toBe(false);
  expect(text(0)).toContain('.menu-open .pill{display:none}');
  expect(text(0)).toContain('.menu-open ~ .jh-bar{visibility:hidden}');
});

describe.each([['the pill', () => $('.pill')], ['the menu item', fillItem]])('a press on %s', (_name, control) => {
  afterEach(() => vi.useRealTimers());
  it('leaves its place covered for 800 ms, where a second click goes nowhere', () => {
    vi.useFakeTimers();
    state();
    control().getBoundingClientRect = () => ({ left: 5, top: 6, width: 70, height: 30 }) as DOMRect;
    control().click();
    const el = $('.jh-shield');
    expect(el.getAttribute('style')).toBe('left: 5px; top: 6px; width: 70px; height: 30px;');
    expect($('.jh-shield')).not.toBeNull();
    const down = new MouseEvent('mousedown', { cancelable: true });
    el.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    vi.advanceTimersByTime(799);
    expect($('.jh-shield')).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect($('.jh-shield')).toBeNull();
    expect(hosts()).toHaveLength(1);
  });
});

it('a shield keeps its host on a hidden site until it goes', () => {
  vi.useFakeTimers();
  corner.shield({ left: 1, top: 1, width: 1, height: 1 } as DOMRect);
  corner.releaseBar();
  expect([hosts().length, geo()]).toEqual([1, NO_ROOM]);
  vi.advanceTimersByTime(800);
  expect(hosts()).toHaveLength(0);
  vi.useRealTimers();
});

describe('the question and the round button', () => {
  const rect = (el: Element, left: number, top: number, width: number, height: number) => {
    el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
  };
  const bar = () => {
    const el = document.createElement('aside');
    el.className = 'jh-bar';
    corner.barRoot().append(el);
    rect(el, 100, 500, 300, 100);
    return el;
  };
  const up = (el: Element) => el.classList.contains('jh-up');

  it.each([
    ['the button on it', '.btn', 380, 550, true], ['the chevron on it', '.chev', 90, 490, true],
    ['left of it', '.btn', 56, 550, false], ['right of it', '.btn', 400, 550, false],
    ['above it', '.btn', 200, 456, false], ['below it', '.btn', 200, 600, false],
  ])('%s: the question moves %s', (_n, which, left, top, moves) => {
    state();
    const el = bar();
    rect(hosts()[0], 900, 900, 44, 44);
    rect($('.chev'), 900, 900, 30, 30);
    rect(which === '.btn' ? hosts()[0] : $('.chev'), left, top, 44, 44);
    corner.keepBarClear();
    expect(up(el)).toBe(moves);
  });

  it('placing the button tells who else placed the question, which the corner has just put back', () => {
    const then = vi.fn();
    corner.onCornerPlaced(then);
    state();
    expect(then).toHaveBeenCalled();
  });

  it('is looked at again when the button is moved, and needs no button', () => {
    const el = bar();
    el.classList.add('jh-up');
    corner.keepBarClear();
    expect(up(el)).toBe(false);
    const make = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 500, right: 144, bottom: 544 } as DOMRect);
    state();
    expect(up(el)).toBe(true);
    make.mockRestore();
  });
});

describe('the bar\'s room', () => {
  const addBar = () => corner.barRoot().append(document.createElement('aside'));
  const removeBar = () => {
    root!.querySelector('aside')!.remove();
    corner.releaseBar();
  };

  it('on a hidden site is a host of no size, gone with the bar', () => {
    state({ hidden: true });
    expect(hosts()).toHaveLength(0);
    addBar();
    expect([hosts().length, geo()]).toEqual([1, NO_ROOM]);
    expect(corner.focusSpot()).toBe(false);
    removeBar();
    expect(hosts()).toHaveLength(0);
    addBar();
    expect(hosts()).toHaveLength(1);
  });
  it('is shared with the button, which keeps its host when the bar goes', () => {
    state();
    addBar();
    expect([hosts().length, geo() === NO_ROOM]).toEqual([1, false]);
    removeBar();
    expect([hosts().length, geo() === NO_ROOM]).toEqual([1, false]);
    expect(corner.focusSpot()).toBe(true);
    expect(root!.activeElement).toBe($('.btn'));
  });
  it('a button built beside a bar takes the same host at its own size; hidden again, the bar stays', () => {
    addBar();
    state();
    expect([hosts().length, geo() === NO_ROOM]).toEqual([1, false]);
    state({ hidden: true });
    expect([hosts().length, geo(), root!.querySelector('.spot')]).toEqual([1, NO_ROOM, null]);
    expect(press.unwatch).toHaveBeenCalledTimes(2);
    removeBar();
    expect(hosts()).toHaveLength(0);
  });
});
