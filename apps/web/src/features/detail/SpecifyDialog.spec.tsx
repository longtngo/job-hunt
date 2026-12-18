import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpecifyDialog } from './SpecifyDialog';

const NOW = new Date(2026, 11, 17, 12, 0, 0);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { cleanup(); vi.useRealTimers(); });
const mount = (initial: Date, onSnooze = vi.fn()) => { render(<SpecifyDialog company="Co1" initial={initial} onSnooze={onSnooze} onCancel={() => undefined} />); return onSnooze; };
const off = () => screen.getByRole('button', { name: 'Snooze' }).getAttribute('aria-disabled') === 'true'; // the button is aria-disabled, not [disabled]
const form = () => document.getElementById('snooze-form')!;

describe('SpecifyDialog while it stays open', () => {
  it('a time one minute out reads valid, then invalid once it passes, with no input', () => {
    mount(new Date(NOW.getTime() + 60_000));
    expect(off()).toBe(false);
    expect(screen.getByText(/\(in 1 min\)/)).toBeTruthy();
    act(() => { vi.advanceTimersByTime(90_000); });
    expect(off()).toBe(true);
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('the "in N min" line moves with the clock', () => {
    mount(new Date(NOW.getTime() + 10 * 60_000));
    expect(screen.getByText(/\(in 10 min\)/)).toBeTruthy();
    act(() => { vi.advanceTimersByTime(300_000); });
    expect(screen.getByText(/\(in 5 min\)/)).toBeTruthy();
  });

  it('a submit between ticks re-checks the clock: a time that has passed does not snooze and shows why', () => {
    const onSnooze = mount(new Date(NOW.getTime() + 60_000));
    vi.setSystemTime(new Date(NOW.getTime() + 45_000 + 20_000)); // 65 s on, before the 30 s tick would have fired again
    fireEvent.submit(form());
    expect(onSnooze).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('a still-valid time submits', () => {
    const onSnooze = mount(new Date(NOW.getTime() + 60 * 60_000));
    fireEvent.submit(form());
    expect(onSnooze).toHaveBeenCalledTimes(1);
  });

  it('the interval is cleared when the dialog closes', () => {
    mount(new Date(NOW.getTime() + 60_000));
    const stop = vi.spyOn(globalThis, 'clearInterval');
    cleanup();
    expect(stop).toHaveBeenCalled();
    stop.mockRestore();
  });
});
