import { fireEvent, renderHook } from '@testing-library/react';
import { focusAfterUndo, undoOwnsFocus, useReturnFocus } from './return-focus';

// The page around a toast's Undo: Filter (what had focus before the toast), a toast with its Undo, the restored card in the tab panel.
let filter: HTMLInputElement, toaster: HTMLElement, undo: HTMLButtonElement, card: HTMLElement, other: HTMLButtonElement;
beforeEach(() => {
  document.body.innerHTML = `<input aria-label="Filter"><button>other</button><ol data-sonner-toaster><li><button>Undo</button></li></ol>
    <div role="tabpanel" data-state="active"><article tabindex="0" data-job-id="1"></article></div>`;
  [filter, other] = [document.querySelector('input')!, document.querySelector('button')!];
  toaster = document.querySelector('[data-sonner-toaster]')!;
  undo = toaster.querySelector('button')!;
  card = document.querySelector('article')!;
  filter.focus();
  undo.focus(); // into the toasts from Filter
});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SEL = 'article[data-job-id="1"]';
// The Undo is pressed (its toast goes); sonner's hand-back to Filter comes `early` (before the card is focused) or after.
const press = async (early: boolean) => {
  focusAfterUndo(SEL, Promise.resolve());
  toaster.remove();
  if (early) filter.focus();
  else (document.activeElement as HTMLElement).blur();
  await wait(10);
  expect(document.activeElement).toBe(card);
};

it('a card that never shows leaves focus on the page\'s resting place, not on nothing', async () => {
  card.remove();
  const home = document.querySelector('[role="tabpanel"]')!.appendChild(Object.assign(document.createElement('h1'), { tabIndex: -1 }));
  home.setAttribute('data-focus-home', '');
  focusAfterUndo(SEL, Promise.resolve());
  toaster.remove();
  (document.activeElement as HTMLElement).blur();
  await wait(2300); // the card is waited for first
  expect(document.activeElement).toBe(home);
});

it('a card drawn again after it was focused (the list redraws late) is focused where it ends up', async () => {
  focusAfterUndo(SEL, Promise.resolve());
  toaster.remove();
  (document.activeElement as HTMLElement).blur();
  await wait(10);
  const panel = card.parentElement!;
  card.remove();
  const redrawn = panel.appendChild(Object.assign(document.createElement('article'), { tabIndex: 0 }));
  redrawn.dataset.jobId = '1';
  await wait(150);
  expect(document.activeElement).toBe(redrawn);
});

it('a pending undo owns focus until it has placed it', async () => {
  let land = () => undefined as void;
  expect(undoOwnsFocus()).toBe(false);
  focusAfterUndo(SEL, new Promise<void>((r) => { land = r; }));
  expect(undoOwnsFocus()).toBe(true);
  toaster.remove();
  land();
  await wait(100);
  expect(undoOwnsFocus()).toBe(false);
});

it('a late hand-back from the card to Filter is undone, once', async () => {
  await press(false);
  filter.focus(); // sonner's late hand-back
  expect(document.activeElement).toBe(card);
  filter.focus(); // a second move is not the hand-back's
  expect(document.activeElement).toBe(filter);
});

it('once the hand-back came early, a later move to Filter is left alone', async () => {
  await press(true);
  filter.focus();
  expect(document.activeElement).toBe(filter);
});

it('after a press, a move to Filter is the user\'s and is left alone', async () => {
  await press(false);
  fireEvent.pointerDown(filter);
  filter.focus();
  expect(document.activeElement).toBe(filter);
});

it('a press before the undo lands leaves focus where the user put it, even on Filter', async () => {
  let land = () => undefined as void;
  focusAfterUndo(SEL, new Promise<void>((r) => { land = r; }));
  toaster.remove();
  fireEvent.pointerDown(filter);
  filter.focus();
  land();
  await wait(10);
  expect(document.activeElement).toBe(filter);
});

it('focus the app moved to an `also` element meanwhile still goes to the card; elsewhere it stays', async () => {
  for (const [to, also, expected] of [[other, [other], 'card'], [other, [], 'other']] as const) {
    document.body.appendChild(toaster);
    toaster.querySelector('button')!.focus();
    let land = () => undefined as void;
    focusAfterUndo(SEL, new Promise<void>((r) => { land = r; }), () => [...also]);
    toaster.remove();
    to.focus(); // programmatic, no press
    land();
    await wait(10);
    expect(document.activeElement).toBe(expected === 'card' ? card : other);
  }
});

it("a hand-back-shaped move that comes from elsewhere (not the card) is left alone", async () => {
  await press(false);
  other.focus(); // the app moves focus elsewhere, no press
  filter.focus(); // then on to Filter: not from the card, so not sonner's hand-back
  expect(document.activeElement).toBe(filter);
});

it.each([['Shift', { key: 'Shift' }], ['ArrowDown', { key: 'ArrowDown' }]] as const)(
  'a %s that moves no focus while the undo is out still lets the card take it',
  async (_, key) => {
    let land = () => undefined as void;
    focusAfterUndo(SEL, new Promise<void>((r) => { land = r; }));
    toaster.remove();
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, key);
    land();
    await wait(10);
    expect(document.activeElement).toBe(card);
  },
);

// Undo is pressed and its toast goes; sonner hands focus back to Filter at once (no press), and the undo lands once `meanwhile` ran.
const landAfter = async (meanwhile: () => void) => {
  let land = () => undefined as void;
  focusAfterUndo(SEL, new Promise<void>((r) => { land = r; }));
  toaster.remove();
  filter.focus();
  meanwhile();
  land();
  await wait(10);
};

it.each([
  ['a key', () => { fireEvent.keyDown(filter, { key: 'L' }); fireEvent.input(filter, { target: { value: 'L' } }); }],
  ['a caret key', () => fireEvent.keyDown(filter, { key: 'ArrowLeft' })],
  ['a paste (text, no key)', () => fireEvent.input(filter, { target: { value: 'Lin' } })],
])('typing in Filter, where sonner handed focus back, keeps it there: %s', async (_, type) => {
  await landAfter(type);
  expect(document.activeElement).toBe(filter);
});

it('Tab to Filter while the undo is out is the user\'s move, and focus stays', async () => {
  await landAfter(() => { other.focus(); fireEvent.keyDown(other, { key: 'Tab' }); filter.focus(); });
  expect(document.activeElement).toBe(filter);
});

it('with no typing, focus sonner handed back to Filter still goes to the card', async () => {
  await landAfter(() => undefined);
  expect(document.activeElement).toBe(card);
});

it('a pointerdown that moves no focus is not a move either', async () => {
  let land = () => undefined as void;
  focusAfterUndo(SEL, new Promise<void>((r) => { land = r; }));
  toaster.remove();
  (document.activeElement as HTMLElement).blur();
  fireEvent.pointerDown(document.body);
  land();
  await wait(10);
  expect(document.activeElement).toBe(card);
});

// The guard's window ends: inside 2 s it undoes a hand-back-shaped move to Filter, once past it that move is the user's. Fake timers so
// the 2 s elapses without waiting; the `wait` above stays real for every other test in this file.
describe('the late hand-back guard stops when its window ends', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it('past its window, a hand-back-shaped move to Filter is left alone', async () => {
    let land = () => undefined as void;
    focusAfterUndo(SEL, new Promise<void>((r) => { land = r; }));
    toaster.remove();
    (document.activeElement as HTMLElement).blur();
    land();
    await Promise.resolve(); // the resolved undo queues `settle`, which runs on that microtask
    expect(document.activeElement).toBe(card); // `settle` took it; arming is pinned by "a late hand-back from the card to Filter is undone, once"
    vi.advanceTimersByTime(2000); // the window ends, so `stop` has dropped the focusin listener
    filter.focus(); // a hand-back-shaped move: Filter the target, the card its relatedTarget, and no press
    expect(document.activeElement).toBe(filter);
  });
});

describe('a panel closing after its opener card left the Rejected list', () => {
  // A Rejected-like group of cards Co1..Co3 with its heading, and the panel's return-focus opened from `from`.
  const setup = (from: number) => {
    document.body.innerHTML = `<div role="tabpanel" data-state="active"><h2 id="g-h" tabindex="-1">Rejected</h2>
      <section aria-labelledby="g-h" data-focus-group>${[1, 2, 3].map((i) => `<article tabindex="0" data-job-id="${i}"></article>`).join('')}</section>
      <h2 data-focus-home tabindex="-1">To decide</h2></div>`;
    const { result } = renderHook(() => useReturnFocus({}));
    (document.querySelector(`article[data-job-id="${from}"]`) as HTMLElement).focus();
    result.current.onOpenAutoFocus(new Event('open'));
    return { close: () => result.current.onCloseAutoFocus(new Event('close', { cancelable: true })), gone: (...ids: number[]) => ids.forEach((i) => document.querySelector(`article[data-job-id="${i}"]`)?.remove()) };
  };
  const at = () => document.activeElement?.getAttribute('data-job-id') ?? document.activeElement?.id ?? document.activeElement?.textContent;
  it('its own card, drawn anew (the opener element itself is gone), when it is still listed', () => {
    const s = setup(2);
    const old = document.querySelector('article[data-job-id="2"]') as HTMLElement;
    const fresh = old.cloneNode() as HTMLElement;
    old.replaceWith(fresh);
    s.close();
    expect(document.activeElement).toBe(fresh);
  });
  it('else the next card', () => { const s = setup(2); s.gone(2); s.close(); expect(at()).toBe('3'); });
  it('else the previous card', () => { const s = setup(2); s.gone(2, 3); s.close(); expect(at()).toBe('1'); });
  it('next before previous, from the first card', () => { const s = setup(1); s.gone(1); s.close(); expect(at()).toBe('2'); });
  it('else the group heading', () => { const s = setup(2); s.gone(1, 2, 3); s.close(); expect(at()).toBe('g-h'); });
});

it('a hand-back nobody asked for does not take the person off what they moved to; inside their press the app may', async () => {
  await press(false);
  fireEvent.pointerDown(other);
  other.focus();
  await wait(10);
  filter.focus(); // sonner, as its last message leaves
  expect(document.activeElement).toBe(other);
  fireEvent.click(other); // their press: the app moves focus on
  filter.focus();
  expect(document.activeElement).toBe(filter);
});

it('a hand-back still lands where focus would be on nothing', async () => {
  await press(false);
  fireEvent.pointerDown(other);
  other.focus();
  await wait(10);
  other.blur();
  filter.focus();
  expect(document.activeElement).toBe(filter);
});
