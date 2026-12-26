import { HELD_FOR } from './too-soon';

const acted = vi.fn(), stopped = vi.fn(), tabbed = vi.fn(), down = vi.fn();
let now = 0;
const at = (el: Element, r: [number, number]) => vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(r[0], r[1], 40, 36));
const get = (id: string) => document.getElementById(id)!;
const pointer = (id: string, type: 'touch' | 'mouse', x = 0, y = 0) => {
  const d = new MouseEvent('pointerdown', { bubbles: true });
  Object.defineProperty(d, 'pointerType', { value: type });
  get(id).dispatchEvent(d);
  get(id).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y }));
};
const key = (id: string) => get(id).click();

beforeEach(() => {
  now += 10 * HELD_FOR;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  document.body.innerHTML = '<div data-message-bar><button id="undo">Undo</button><span data-message-action><button id="open">Open job</button></span></div><button id="apply">Apply for me</button><article id="card">Co</article><button id="stop" data-stop="1">Stop</button><button role="tab" id="tab">Board</button><header><button id="add">Add jobs</button></header>';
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

it('after a finger on a message button, no finger reaches what acts for 2 s: a button, a card within 60 px, and not on the way down', () => {
  pointer('undo', 'touch');
  now += HELD_FOR - 1;
  pointer('apply', 'touch');
  pointer('card', 'touch', 120, 518);
  expect([acted.mock.calls.length, down.mock.calls.length]).toEqual([0, 0]);
  now += 2;
  pointer('apply', 'touch');
  expect(acted).toHaveBeenCalledOnce();
});

it('Stop, a tab, the app\'s bars and the keyboard are never held', () => {
  pointer('undo', 'touch');
  pointer('stop', 'touch');
  pointer('tab', 'touch');
  pointer('add', 'touch');
  key('apply');
  expect([stopped.mock.calls.length, tabbed.mock.calls.length, acted.mock.calls.length]).toEqual([1, 2, 1]);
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

const FREE: [string, string][] = [
  ['a link', '<a id="t" href="#x">Post</a>'], ['a Back button', '<button id="t" data-free>Back</button>'], ['a tab', '<button id="t" role="tab">Board</button>'],
  ['a button of the app\'s bars', '<nav><button id="t">Inbox</button></nav>'], ['a menu opener', '<button id="t" aria-haspopup="menu">More</button>'], ['a text field', '<input id="t">'],
  ['a switch', '<button id="t" role="switch">On</button>'], ['a row that opens its job', '<article id="t">Co</article>'],
];
const HELD: [string, string][] = [
  ['a button', '<button id="t">Submit</button>'], ['a button in a row', '<article><button id="t">Apply</button></article>'],
  ['a menu item', '<div role="menuitem" id="t">Pass</div>'], ['an opener of a confirm box', '<button id="t" aria-haspopup="dialog">Remove</button>'],
];
/** A finger's press at (x, y) on the only thing added to the page, just after a finger on Undo (100..140 x 500..536). */
const after = (html: string, x: number, y: number) => {
  document.body.insertAdjacentHTML('beforeend', html);
  const hit = vi.fn();
  get('t').addEventListener('click', hit);
  pointer('undo', 'touch', 120, 518);
  pointer('t', 'touch', x, y);
  return hit.mock.calls.length;
};

it.each(FREE)('%s is free away from the message button that was pressed, and held within 60 px of it', (_, html) => {
  expect(after(html, 120, 439)).toBe(1); // 61 px above
  get('t').closest('body > *')!.remove();
  now += 10 * HELD_FOR;
  expect(after(html, 120, 440)).toBe(0);
});

it.each(HELD)('%s is held wherever it is', (_, html) => { expect(after(html, 10, 10)).toBe(0); });

it('a swipe that starts on a row is not heard, far from the message button too', () => {
  get('card').onpointerdown = down;
  pointer('undo', 'touch', 120, 518);
  pointer('card', 'touch', 10, 10);
  expect([down.mock.calls.length, acted.mock.calls.length]).toEqual([0, 1]);
});
