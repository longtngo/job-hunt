// @vitest-environment jsdom
// The corner's button and menu, what the fill adds to it (the pill, the menu item) and the room for the bar. The guard is a stand-in (its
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
  corner.applyState({ configured: true, rules: [], hidden: false, pos: null, fill: true, ...more });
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
  $('.btn').click();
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

it.each([[129, true], [130, false]])('at x %i the pill leads to the right: %s', (x, right) => {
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

it('near the left edge the menu, the bubble and the tooltip open inside the window', () => {
  state({ pos: { x: 20, y: 400 } });
  expect(geo()).toContain('right:calc(100% - 240px)}\n.bub,.btn::after{right:-176px}');
});

it('stands where its own sheet says, which the page cannot write', () => {
  state({ pos: { x: 300, y: 200 } });
  expect(geo()).toContain(':host{left:300px!important;top:200px!important}');
  // Pixel numbers, and no custom property: a page can register any name of ours.
  expect(geo()).toContain('.pill{top:204px;right:calc(100% - 292px)}');
  expect(geo()).not.toContain('--');
  expect(hosts()[0].getAttribute('style')).toBeNull();
});

it('the pill steps aside while the menu is open, and the bar\'s rules follow the spot', () => {
  corner.barRoot().append(document.createElement('aside'));
  state();
  expect(root!.firstElementChild!.className).toContain('spot');
  $('.btn').click();
  expect($('.spot').classList.contains('menu-open')).toBe(true);
  $('.btn').click();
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
    ['the button on it', 380, 550, true],
    ['left of it', 56, 550, false], ['right of it', 400, 550, false],
    ['above it', 200, 456, false], ['below it', 200, 600, false],
  ])('%s: the question moves %s', (_n, left, top, moves) => {
    state();
    const el = bar();
    rect(hosts()[0], left, top, 44, 44);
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

describe('the round button and its menu', () => {
  const open = () => $('.menu').classList.contains('open');
  const items = () => [...root!.querySelectorAll<HTMLButtonElement>('.menu button')];
  const focused = () => root!.activeElement;
  const sent = () => sendMessage.mock.calls.map((c) => c[0]);
  const click = (detail: number) => $('.btn').dispatchEvent(new MouseEvent('click', { detail }));
  const key = (name: string, more: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more });
    (focused() ?? $('.btn')).dispatchEvent(e);
    return e.defaultPrevented;
  };
  const answers = (reply: unknown) => sendMessage.mockImplementation((_m, then: (r: unknown) => void) => then(reply));
  afterEach(() => {
    sendMessage.mockReset();
    vi.useRealTimers();
  });

  it('a click opens and closes the menu when set up, and opens Options when not', () => {
    state();
    click(1);
    expect([open(), $('.btn').getAttribute('aria-expanded'), focused()]).toEqual([true, 'true', items()[0]]);
    click(1);
    expect([open(), $('.btn').getAttribute('aria-expanded'), sent()]).toEqual([false, 'false', []]);
    state({ configured: false });
    click(1);
    expect([open(), sent()]).toEqual([false, [{ type: 'open', page: 'options' }]]);
  });

  it('the click that ends a drag opens nothing; a click by key after it does', () => {
    state();
    const btn = $('.btn');
    Object.assign(btn, { setPointerCapture: vi.fn(), hasPointerCapture: () => false });
    for (const [type, x] of [['pointerdown', 0], ['pointermove', 40], ['pointerup', 40]] as const) {
      btn.dispatchEvent(new MouseEvent(type, { clientX: x }));
    }
    click(1);
    expect(open()).toBe(false);
    click(0);
    expect(open()).toBe(true);
  });

  const pointer = (type: string, x = 0) => $('.btn').dispatchEvent(new MouseEvent(type, { clientX: x }));

  it('a drag whose click never came does not eat the next click', () => {
    state();
    Object.assign($('.btn'), { setPointerCapture: vi.fn(), hasPointerCapture: () => false });
    pointer('pointerdown');
    pointer('pointermove', 40);
    pointer('pointerup', 40);
    pointer('pointerdown');
    pointer('pointerup');
    click(1);
    expect(open()).toBe(true);
  });

  it('a right-click opens the menu, and closes it again', () => {
    state();
    pointer('contextmenu');
    expect(open()).toBe(true);
    pointer('contextmenu');
    expect([open(), focused()]).toEqual([false, $('.btn')]);
  });

  it('after a hide with the menu open, the next click opens it', () => {
    state();
    click(1);
    state({ hidden: true });
    state();
    click(1);
    expect(open()).toBe(true);
  });

  it('a press outside closes it and does not take the focus', () => {
    const add = vi.spyOn(document, 'addEventListener');
    state();
    const outside = add.mock.calls.find((c) => c[0] === 'pointerdown')![1] as (e: unknown) => void;
    click(1);
    // Called as the browser would: a made-up event of the test's is not trusted.
    outside({ isTrusted: true, composedPath: () => [] });
    expect([open(), focused() === $('.btn')]).toEqual([false, false]);
  });

  it('a double-click opens the app once and leaves the menu closed', () => {
    state();
    click(1);
    click(2);
    expect(open(), 'the second click closed the menu itself').toBe(true);
    $('.btn').dispatchEvent(new MouseEvent('dblclick'));
    expect([open(), sent()]).toEqual([false, [{ type: 'open' }]]);
  });

  it('is a menu of five items in the agreed order, and the arrows go round it', () => {
    state();
    click(1);
    expect([$('.menu').getAttribute('role'), $('.menu').getAttribute('aria-label'), $('.btn').getAttribute('aria-haspopup')])
      .toEqual(['menu', TEXTS.appName, 'menu']);
    expect(items().map((i) => [i.getAttribute('role'), i.firstChild!.textContent])).toEqual(
      [TEXTS.fillMenu, TEXTS.menuOpen, TEXTS.menuOptions, TEXTS.menuHideFill, TEXTS.menuHide].map((t) => ['menuitem', t]));
    expect(key('ArrowUp'), 'the page would scroll').toBe(true);
    expect(focused()).toBe(items()[4]);
    key('ArrowDown');
    expect(focused()).toBe(items()[0]);
    key('ArrowDown');
    expect(focused()).toBe(items()[1]);
  });

  it.each([['Escape', true], ['Tab', false]])('%s closes it and gives the focus to the button; prevented: %s', (name, prevented) => {
    state();
    click(1);
    expect(key(name)).toBe(prevented);
    expect([open(), focused()]).toEqual([false, $('.btn')]);
  });

  it('a held Enter does not press on', () => {
    state();
    expect([key('Enter'), key('Enter', { repeat: true })]).toEqual([false, true]);
  });

  it('an item closes the menu and focuses the button before it acts', () => {
    let at: unknown;
    sendMessage.mockImplementation(() => { at = [open(), focused() === $('.btn')]; });
    state();
    click(1);
    items()[1].click();
    expect(at).toEqual([false, true]);
  });

  it('Hide the Fill button asks the worker, says where to show it again for 6 s, and the reply takes the pill', () => {
    vi.useFakeTimers();
    answers({ ok: true });
    corner.setCanFill(true);
    state();
    click(1);
    items()[3].click();
    expect(sent()).toEqual([{ type: 'show-fill', on: false }]);
    expect([$('.bub').textContent, focused()]).toEqual([TEXTS.fillHidden, $('.btn')]);
    state({ fill: false });
    expect([shows(), items()[3].textContent]).toEqual([false, TEXTS.menuShowFill]);
    vi.advanceTimersByTime(5_999);
    expect($('.bub').textContent).toBe(TEXTS.fillHidden);
    vi.advanceTimersByTime(1);
    expect($('.bub').textContent).toBe('');
    items()[3].click();
    expect(sent().at(-1)).toEqual({ type: 'show-fill', on: true });
    expect($('.bub').textContent, 'showing it again says nothing').toBe('');
  });

  it('a refused Hide the Fill button says why', () => {
    answers({ ok: false, reason: 'because' });
    state();
    items()[3].click();
    expect($('.bub').textContent).toBe('because');
  });

  it('the tooltip says how to use the button, or to set the address', () => {
    state();
    expect($('.btn').dataset.tip).toBe(TEXTS.cornerTip);
    state({ configured: false });
    expect($('.btn').dataset.tip).toBe(TEXTS.setAddress);
  });

  it('a narrow window makes room for the taller menu and pill', () => {
    vi.stubGlobal('innerWidth', 639);
    state({ pos: { x: 300, y: 200 } });
    expect($('.spot').classList.contains('below')).toBe(true);
    expect(geo()).toContain('.pill{top:200px;');
  });
});
