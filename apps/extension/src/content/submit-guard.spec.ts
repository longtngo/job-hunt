// @vitest-environment jsdom
// The Enter that our button keeps (review C2). That it sends no form and adds no line in real Chrome is
// test/fill-overlay*.chrome.spec.ts's.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { holdEnter, keepEnter } from './submit-guard';

beforeEach(() => void vi.useFakeTimers({ toFake: ['performance'] }));
afterEach(() => {
  vi.advanceTimersByTime(10_000);
  send('keydown');
  vi.useRealTimers();
});

/** Whether this key event was kept from the page. jsdom cannot make a trusted one. */
function send(type: 'keydown' | 'keypress' | 'keyup', { key = 'Enter', repeat = false, isTrusted = true } = {}): boolean {
  const e = { type, key, repeat, isTrusted, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
  keepEnter(e);
  expect(e.stopImmediatePropagation.mock.calls.length).toBe(e.preventDefault.mock.calls.length);
  return e.preventDefault.mock.calls.length > 0;
}

it('keeps nothing until one of our buttons has moved the cursor', () => {
  expect(send('keydown')).toBe(false);
});

it('keeps the held key however long, and for the settle time after it is let go', () => {
  holdEnter();
  vi.advanceTimersByTime(3_000);
  expect([send('keydown', { repeat: true }), send('keypress')]).toEqual([true, true]);
  vi.advanceTimersByTime(3_000);
  expect(send('keyup')).toBe(true);
  vi.advanceTimersByTime(400);
  expect([send('keydown'), send('keyup')]).toEqual([true, true]);
  vi.advanceTimersByTime(400);
  expect([send('keydown'), send('keyup')]).toEqual([false, false]);
});

it('keeps a second Enter inside the settle time after a press by mouse, then lets Enter be', () => {
  holdEnter();
  vi.advanceTimersByTime(400);
  expect(send('keydown')).toBe(true);
  vi.advanceTimersByTime(400);
  expect(send('keydown')).toBe(false);
});

it('a second Enter inside the settle time is kept for as long as it is held, and the next one is theirs', () => {
  holdEnter();
  expect(send('keyup')).toBe(true);
  vi.advanceTimersByTime(400);
  expect(send('keydown')).toBe(true);
  vi.advanceTimersByTime(500);
  expect([send('keydown', { repeat: true }), send('keypress'), send('keyup')]).toEqual([true, true, true]);
  // Let go, and the settle time of our press is over: theirs.
  expect([send('keydown'), send('keypress'), send('keyup')]).toEqual([false, false, false]);
});

it.each([
  '<button></button>', '<select></select>', '<input type="checkbox">', '<input type="radio">', '<input type="button">', '<input type="submit">',
  '<input type="reset">', '<input type="image">', '<div role="button" tabindex="0"></div>', '<div role="checkbox" tabindex="0"></div>',
  '<input role="combobox">', '<div role="radio" tabindex="0"></div>', '<div role="switch" tabindex="0"></div>',
])('keeps Space too where it acts: %s', (html) => {
  document.body.innerHTML = html;
  (document.body.firstElementChild as HTMLElement).focus();
  holdEnter();
  expect([send('keydown', { key: ' ', repeat: true }), send('keyup', { key: ' ' })]).toEqual([true, true]);
});

it('leaves Space alone in a text box: typing is kept', () => {
  document.body.innerHTML = '<input>';
  document.querySelector('input')!.focus();
  holdEnter();
  expect(send('keydown', { key: ' ' })).toBe(false);
});

it('keeps no other key, and nothing a script made', () => {
  holdEnter();
  expect([send('keydown', { key: 'a' }), send('keydown', { key: 'Tab' }), send('keydown', { isTrusted: false })]).toEqual([false, false, false]);
});
