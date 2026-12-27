import { fireEvent, renderHook } from '@testing-library/react';
import { focusAfterUndo, focusRest, undoOwnsFocus, useReturnFocus } from './return-focus';

// The page around a message's Undo: Filter (what had focus before), the message with its Undo, the restored card in the tab panel.
let filter: HTMLInputElement, toaster: HTMLElement, undo: HTMLButtonElement, card: HTMLElement, other: HTMLButtonElement;
beforeEach(() => {
  document.body.innerHTML = `<input aria-label="Filter"><button>other</button><div data-message-bar><button>Undo</button></div>
    <div role="tabpanel" data-state="active"><article tabindex="0" data-job-id="1"></article></div>`;
  [filter, other] = [document.querySelector('input')!, document.querySelector('button')!];
  toaster = document.querySelector('[data-message-bar]')!;
  undo = toaster.querySelector('button')!;
  card = document.querySelector('article')!;
  filter.focus();
  undo.focus(); // into the message from Filter
});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SEL = 'article[data-job-id="1"]';
// The card is followed for a second after it takes focus: let that run out before the page goes.
afterAll(() => wait(1100));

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

it('with no tab panel (the empty Inbox), the resting place is that screen\'s heading, not the page header', () => {
  document.body.innerHTML = '<header><h1 tabindex="-1">Inbox</h1></header><h2 tabindex="-1" data-focus-home>No jobs yet</h2>';
  focusRest();
  expect(document.activeElement).toBe(document.querySelector('h2'));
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

it('focus the app moved elsewhere with no press stays there', async () => {
  focusAfterUndo(SEL, Promise.resolve());
  toaster.remove();
  filter.focus();
  await wait(10);
  expect(document.activeElement).toBe(filter);
});
