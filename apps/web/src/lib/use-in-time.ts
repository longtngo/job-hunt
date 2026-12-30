import { useEffect, useState } from 'react';

/** Whether `end` (ms) is still ahead. Renders again once it passes, so an Undo button goes when its window closes, with no click. */
export function useInTime(end: number): boolean {
  const [fired, redraw] = useState(0);
  const inTime = end > Date.now();
  useEffect(() => {
    if (!inTime) return;
    const t = setTimeout(() => redraw((n) => n + 1), end - Date.now()); // drawn in time, over by now: still one more render, or the button stays for good
    return () => clearTimeout(t);
  }, [end, inTime, fired]); // fired: a timer can end 1 ms early by this clock, so what is left is timed again
  return inTime;
}
