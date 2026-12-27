import { act, fireEvent, render, screen } from '@testing-library/react';
import { Clamp, Quoted } from './Quoted';

/** jsdom lays nothing out: the heights are stubbed, and the observer is fired by hand. */
let full = 0;
let fire: () => void = () => undefined;
const observed: Element[] = [];
const stopped = vi.fn();
beforeEach(() => {
  full = 100;
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => full);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60);
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { fire = cb; } observe = (el: Element) => void observed.push(el); disconnect = stopped; });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const more = () => screen.queryByRole('button');

describe.each([['form question'], ['job post line']] as const)('a cut quote of the %s', (of) => {
  it('has Show all, which says of what and whether it is open', () => {
    render(<Quoted from="Source:" text="one two" of={of} />);
    const q = screen.getByText('“one two”');
    expect(screen.getByText('Source:')).toBeTruthy();
    expect(q.className).toContain('line-clamp-3');
    const b = screen.getByRole('button', { name: `Show all of the ${of}` });
    expect(b.textContent).toBe('Show all');
    expect(b.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(b);
    expect(q.className).not.toContain('line-clamp-3');
    expect(screen.getByRole('button', { name: `Show less of the ${of}` }).getAttribute('aria-expanded')).toBe('true');
    // Open, nothing is cut: a resize then must not take Show less away.
    full = 60;
    act(() => fire());
    fireEvent.click(screen.getByRole('button', { name: `Show less of the ${of}` }));
    expect(more()).toBeNull();
    expect(q.className).toContain('line-clamp-3');
  });
});

it('no button while the text fits; a resize that cuts it brings it, and one that fits it takes it', () => {
  full = 60;
  const view = render(<Clamp text="short" of="form question" />);
  expect(more()).toBeNull();
  expect(observed.at(-1)).toBe(screen.getByText('“short”'));
  full = 100;
  act(() => fire());
  expect(more()).toBeTruthy();
  full = 61; // a pixel of rounding is not a cut
  act(() => fire());
  expect(more()).toBeNull();
  stopped.mockClear();
  view.unmount();
  expect(stopped).toHaveBeenCalled();
});

it('Show less with focus keeps the button when the text now fits, until focus leaves', () => {
  render(<Clamp text="long" of="form question" />);
  const b = screen.getByRole('button');
  b.focus();
  fireEvent.click(b);
  full = 60; // widened while open
  fireEvent.click(b);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show all of the form question' }));
  act(() => b.blur());
  expect(more()).toBeNull();
});

it('a new text is measured again', () => {
  full = 60;
  const view = render(<Clamp text="short" of="form question" />);
  full = 100;
  view.rerender(<Clamp text="long" of="form question" />);
  expect(more()).toBeTruthy();
});

it('outside text is only text', () => {
  const bad = '<img src=x onerror=alert(1)> $| [*] -x\nnext';
  render(<Clamp text={bad} of="form question" />);
  expect(document.querySelector('img')).toBeNull();
  expect(document.querySelector('blockquote')!.textContent).toBe(`“${bad}”`);
});
