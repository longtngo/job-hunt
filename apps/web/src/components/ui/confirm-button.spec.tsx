import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmButton } from './confirm-button';

const btn = () => screen.getByRole('button');
beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }));
afterEach(() => vi.useRealTimers());

describe('ConfirmButton', () => {
  it('a finger on Confirm? too soon after it came is refused with the short outline; one that is taken shows none', () => {
    const animate = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    try {
      const onConfirm = vi.fn();
      render(<ConfirmButton label="Apply anyway?" onConfirm={onConfirm} />);
      fireEvent.click(btn(), { detail: 1 });
      expect(animate).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(799));
      fireEvent.click(btn(), { detail: 1 });
      expect(onConfirm).not.toHaveBeenCalled();
      expect(animate).toHaveBeenCalledOnce();
      expect(animate.mock.contexts[0]).toBe(btn());
      act(() => vi.advanceTimersByTime(1));
      fireEvent.click(btn(), { detail: 1 });
      expect(onConfirm).toHaveBeenCalledOnce();
      expect(animate).toHaveBeenCalledOnce();
    } finally { delete (HTMLElement.prototype as { animate?: unknown }).animate; }
  });

  it('a second click at windowMs - 1 confirms', () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton label="Apply anyway?" onConfirm={onConfirm} />);
    fireEvent.click(btn());
    expect(btn().textContent).toBe('Confirm?');
    act(() => vi.advanceTimersByTime(4999));
    fireEvent.click(btn());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(btn().textContent).toBe('Apply anyway?');
  });

  it('at windowMs it reverts, and the next click re-arms instead of confirming', () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton label="Apply anyway?" onConfirm={onConfirm} />);
    fireEvent.click(btn());
    act(() => vi.advanceTimersByTime(5000));
    expect(btn().textContent).toBe('Apply anyway?');
    fireEvent.click(btn());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(btn().textContent).toBe('Confirm?');
  });

  it('a click after the deadline whose timer has not fired re-arms: the handler checks the deadline itself', () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton label="Apply anyway?" onConfirm={onConfirm} />);
    fireEvent.click(btn());
    vi.setSystemTime(Date.now() + 5000); // the clock moves; no timer runs
    fireEvent.click(btn());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(btn().textContent).toBe('Confirm?');
  });

  it('Escape, blur and a press outside revert it', () => {
    const onConfirm = vi.fn();
    render(<><ConfirmButton label="Apply anyway?" onConfirm={onConfirm} /><p>outside</p></>);
    for (const undo of [() => fireEvent.keyDown(btn(), { key: 'Escape' }), () => fireEvent.blur(btn()), () => fireEvent.pointerDown(screen.getByText('outside'))]) {
      fireEvent.click(btn());
      undo();
      expect(btn().textContent).toBe('Apply anyway?');
    }
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('announces the window, and only the clicked instance arms', () => {
    render(<><ConfirmButton label="One" onConfirm={vi.fn()} /><ConfirmButton label="Two" onConfirm={vi.fn()} /></>);
    fireEvent.click(screen.getByRole('button', { name: 'One' }));
    act(() => vi.advanceTimersByTime(60));
    expect(screen.getByText('Press again within 5 seconds to confirm')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Two' })).toBeTruthy();
  });

  it('reduced motion: a text countdown instead of the bar', () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q.includes('reduce') })) as never;
    try {
      render(<ConfirmButton label="Apply anyway?" onConfirm={vi.fn()} />);
      fireEvent.click(btn());
      expect(btn().textContent).toBe('Confirm? 5…');
      act(() => vi.advanceTimersByTime(1000));
      expect(btn().textContent).toBe('Confirm? 4…');
      expect(btn().querySelector('[data-bar]')).toBeNull();
    } finally {
      window.matchMedia = real;
    }
  });

  it('other keys and a press on the button itself keep it armed; the click does not reach a parent', () => {
    const onParent = vi.fn();
    render(<div onClick={onParent}><ConfirmButton label="Apply anyway?" onConfirm={vi.fn()} /></div>);
    fireEvent.click(btn());
    fireEvent.keyDown(btn(), { key: 'Enter' });
    fireEvent.pointerDown(btn());
    expect(btn().textContent).toBe('Confirm?');
    expect(onParent).not.toHaveBeenCalled();
  });

  it('the announcement clears when it disarms, and the armed button keeps its idle width', () => {
    render(<ConfirmButton label="Apply anyway?" onConfirm={vi.fn()} />);
    vi.spyOn(btn(), 'offsetWidth', 'get').mockReturnValue(120);
    fireEvent.click(btn());
    act(() => vi.advanceTimersByTime(60));
    expect(btn().style.minWidth).toBe('120px');
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.queryByText('Press again within 5 seconds to confirm')).toBeNull();
  });

  it('caller style, onBlur and onKeyDown are kept, not dropped', () => {
    const onBlur = vi.fn(), onKeyDown = vi.fn();
    render(<ConfirmButton label="Apply anyway?" onConfirm={vi.fn()} style={{ opacity: 0.5 }} onBlur={onBlur} onKeyDown={onKeyDown} />);
    vi.spyOn(btn(), 'offsetWidth', 'get').mockReturnValue(120);
    fireEvent.click(btn());
    expect(btn().style.opacity).toBe('0.5');
    expect(btn().style.minWidth).toBe('120px');
    fireEvent.keyDown(btn(), { key: 'a' });
    fireEvent.blur(btn());
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onBlur).toHaveBeenCalledTimes(1);
    expect(btn().textContent).toBe('Apply anyway?');
  });

  it('Escape anywhere on the page reverts it, focused or not', () => {
    render(<ConfirmButton label="Apply anyway?" onConfirm={vi.fn()} />);
    fireEvent.click(btn());
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(btn().textContent).toBe('Apply anyway?');
  });

  it('a stale-deadline re-arm announces again', () => {
    render(<ConfirmButton label="Apply anyway?" onConfirm={vi.fn()} />);
    const msg = 'Press again within 5 seconds to confirm';
    fireEvent.click(btn());
    act(() => vi.advanceTimersByTime(60));
    expect(screen.getByText(msg)).toBeTruthy();
    vi.setSystemTime(Date.now() + 5000);
    fireEvent.click(btn());
    expect(screen.queryByText(msg)).toBeNull();
    act(() => vi.advanceTimersByTime(60));
    expect(screen.getByText(msg)).toBeTruthy();
  });

  it('an icon label: named by aria-label, arms to Confirm?, confirms on the second press', () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton label={<svg data-testid="trash" />} aria-label="Remove root cents" onConfirm={onConfirm} />);
    const b = screen.getByRole('button', { name: 'Remove root cents' });
    expect(within(b).getByTestId('trash')).toBeTruthy();
    fireEvent.click(b);
    expect(b.textContent).toBe('Confirm?');
    fireEvent.click(b);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(within(b).getByTestId('trash')).toBeTruthy();
  });
});

it('a finger does not confirm until the question has stood 800 ms (a double tap); a key does', () => {
  vi.useFakeTimers();
  const onConfirm = vi.fn();
  render(<ConfirmButton label="Delete" onConfirm={onConfirm} />);
  const b = screen.getByRole('button');
  fireEvent.click(b, { detail: 1 });
  vi.advanceTimersByTime(500);
  fireEvent.click(b, { detail: 2 });
  expect(onConfirm).not.toHaveBeenCalled();
  expect(b.textContent).toBe('Confirm?');
  vi.advanceTimersByTime(301);
  fireEvent.click(b, { detail: 1 });
  expect(onConfirm).toHaveBeenCalledTimes(1);
  fireEvent.click(b);
  fireEvent.click(b);
  expect(onConfirm).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});

// @ts-expect-error an icon label needs an aria-label
void (<ConfirmButton label={<svg />} onConfirm={vi.fn()} />);
