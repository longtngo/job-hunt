import { useLayoutEffect } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { onTestFinished, vi } from 'vitest';
import { useInTime } from './use-in-time';

it('time that runs out between the draw and its effect still ends', async () => {
  const now = Date.now.bind(Date);
  let over = 0;
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => now() + over);
  onTestFinished(() => spy.mockRestore());
  const seen: boolean[] = [];
  const end = now() + 30_000;
  renderHook(() => {
    seen.push(useInTime(end));
    useLayoutEffect(() => { over = 60_000; }, []); // after the draw, before the hook's effect
  });
  await waitFor(() => expect(seen).toEqual([true, false]));
});
