import { renderHook } from '@testing-library/react';
import { HELD_FOR, justOpened, OPENED_FOR, useRowGone } from './too-soon';

const acted = vi.fn(), stopped = vi.fn(), tabbed = vi.fn(), down = vi.fn();
let now = 0;
const at = (el: Element, r: [number, number]) => vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(r[0], r[1], 40, 36));
const get = (id: string) => document.getElementById(id)!;
const pointer = (id: string, type: 'touch' | 'mouse', x = 0, y = 0) => {
  const d = new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: y });
  Object.defineProperty(d, 'pointerType', { value: type });
  get(id).dispatchEvent(d);
  get(id).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y }));
};
const key = (id: string) => get(id).click();

beforeEach(() => {
  now += 10 * HELD_FOR;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  document.body.innerHTML = '<div data-message-bar><button id="undo">Undo</button><span data-message-action="open"><button id="open">Open job</button></span><span data-message-action=""><button id="reason">Add a reason</button></span></div><button id="apply">Apply for me</button><article id="card">Co</article><button id="stop" data-stop="1">Stop</button><button role="tab" id="tab">Board</button><header><button id="add">Add jobs</button></header>';
  get('apply').onclick = acted;
  get('card').onclick = acted;
  get('apply').onpointerdown = down;
  get('stop').onclick = stopped;
  get('tab').onclick = tabbed;
  get('add').onclick = tabbed;
  at(get('undo'), [100, 500]);
  for (const f of [acted, stopped, tabbed, down]) f.mockClear();
});
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ''; });

it('after a job was opened from a message, no finger reaches what acts for 2 s, wherever it is: a button, a card, and not on the way down', () => {
  pointer('open', 'touch', 300, 518);
  now += HELD_FOR - 1;
  pointer('apply', 'touch');
  pointer('card', 'touch');
  expect([acted.mock.calls.length, down.mock.calls.length]).toEqual([0, 0]);
  now += 2;
  pointer('apply', 'touch');
  expect(acted).toHaveBeenCalledOnce();
});

it('Stop, a tab, the app\'s bars and the keyboard are never held', () => {
  pointer('open', 'touch', 300, 518);
  pointer('stop', 'touch');
  pointer('tab', 'touch');
  pointer('add', 'touch');
  key('apply');
  expect([stopped.mock.calls.length, tabbed.mock.calls.length, acted.mock.calls.length]).toEqual([1, 2, 1]);
});

it.each([['Undo', 'undo'], ['Add a reason', 'reason']])('after a finger on %s only what is within 40 px of it takes no finger, for 2 s', (_, id) => {
  at(get(id), [100, 500]);
  pointer(id, 'touch', 120, 518);
  pointer('apply', 'touch', 180, 518);
  pointer('card', 'touch', 120, 460);
  expect([acted.mock.calls.length, down.mock.calls.length]).toEqual([0, 0]);
  pointer('apply', 'touch', 181, 518);
  pointer('apply', 'touch', 120, 459);
  expect(acted).toHaveBeenCalledTimes(2);
  now += HELD_FOR;
  pointer('apply', 'touch', 120, 518);
  expect(acted).toHaveBeenCalledTimes(3);
});

it('a mouse is held only within 40 px of the message button it pressed', () => {
  pointer('undo', 'mouse', 120, 518);
  pointer('apply', 'mouse', 180, 518); // 40 px right of it
  pointer('apply', 'mouse', 120, 460); // 40 px above
  expect(acted).not.toHaveBeenCalled();
  pointer('apply', 'mouse', 181, 518);
  pointer('apply', 'mouse', 120, 459);
  expect(acted).toHaveBeenCalledTimes(2);
});

it.each([['a mouse', () => pointer('open', 'mouse', 300, 518)], ['a key', () => key('open')]])('a job opened from a message by %s takes no finger for 2 s', (_, open) => {
  open();
  pointer('apply', 'touch');
  expect(acted).not.toHaveBeenCalled();
});

it('a message button pressed by key holds nothing', () => {
  key('undo');
  pointer('apply', 'touch');
  expect(acted).toHaveBeenCalledOnce();
});

it('a mouse let go on an option just drawn, within 10 px of where it went down, is prevented with no outline; a drag, a menu entry, a finger, and after the wait are not', () => {
  document.body.innerHTML = '<div id="o" role="option">Failed</div><div id="m" role="menuitem">Delete</div>';
  const outline = get('o').animate = vi.fn();
  for (const id of ['o', 'm']) justOpened(get(id));
  get('o').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 }));
  const letGo = (id: string, type: 'touch' | 'mouse', x = 100, y = 100) => {
    const e = new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(e, 'pointerType', { value: type });
    get(id).dispatchEvent(e);
    return e.defaultPrevented;
  };
  now += OPENED_FOR - 1;
  expect([letGo('o', 'mouse'), letGo('o', 'touch'), letGo('m', 'mouse')]).toEqual([true, false, false]);
  // 10 px from where it went down is still a press on the spot (a double press); farther is a drag to the option, a pick.
  expect([letGo('o', 'mouse', 100, 110), letGo('o', 'mouse', 90, 100), letGo('o', 'mouse', 100, 111), letGo('o', 'mouse', 89, 100)]).toEqual([true, true, false, false]);
  expect(outline).not.toHaveBeenCalled();
  now += 2;
  expect(letGo('o', 'mouse')).toBe(false);
});

it('a row gone is noticed also when a new one comes in the same read; a new one alone is not', () => {
  const press = () => ({ detail: 1, currentTarget: document.createElement('button') });
  const { result, rerender } = renderHook((rows: number[]) => useRowGone(rows), { initialProps: [1, 2] });
  rerender([1, 2, 3]);
  expect(result.current(press())).toBe(false);
  rerender([2, 3, 4]); // as many as before
  expect(result.current(press())).toBe(true);
});
