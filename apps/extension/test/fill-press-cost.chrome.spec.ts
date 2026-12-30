// The cost of the form check. It measures time, so vitest.config.mts runs it with no other file beside it.
import { describe, expect, it } from 'vitest';
import { FORM, h, open, setup } from './fill-press';

describe('a press that is the person\'s (real Chrome)', () => {
  setup();

  it('the form check costs little on a 5,000 element page', async () => {
    const big = FORM.replace('<form>', '<div><span>x</span></div>'.repeat(2_500) + '<form>');
    await open(big);
    // The content script's own hasForm, in its world; the fastest of five, so one stall is not the number.
    const ms = await h.worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id! }, func: () => {
        const check = (globalThis as never as { jhHasForm: () => number }).jhHasForm;
        return Math.min(...Array.from({ length: 5 }, () => {
          const t = performance.now();
          check();
          return performance.now() - t;
        }));
      } });
      return r.result as number;
    });
    console.log(`hasForm on a 5,000 element page: ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(50);
  });
});
