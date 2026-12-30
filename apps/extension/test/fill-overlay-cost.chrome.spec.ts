// Long tasks with 150 fields. It measures time, so vitest.config.mts runs it with no other file beside it.
import { describe, expect, it } from 'vitest';
import { wait, until, doc, input, app, page, load, press, drawn, entries, setup } from './fill-overlay';

describe('the tags on the fields (real Chrome)', () => {
  setup();

  it('150 fields: scrolling and resizing make no long task over 50 ms', async () => {
    const many = Array.from({ length: 150 }, (_, i) => input(`Question ${i}`, `q${i}`)).join('');
    app.state.answers = Object.fromEntries(
      Array.from({ length: 150 }, (_, i) => [`Question ${i}`, i % 3 === 0 ? { ai: `a${i}` } : i % 3 === 1 ? `d${i}` : { left: 'pay' }]),
    );
    await load(doc(many));
    await press();
    await until(entries, (e) => e.length >= 150 && e.every((x) => x.state !== 'writing'), 90_000);
    await wait(2_000);
    await page.evaluate(() => {
      const g = window as unknown as { long: number[] };
      g.long = [];
      new PerformanceObserver((list) => g.long.push(...list.getEntries().map((e) => e.duration))).observe({ type: 'longtask' });
    });
    for (let i = 0; i < 20; i++) {
      await page.mouse.wheel(0, 400);
      await wait(60);
    }
    for (const width of [1024, 800, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await wait(300);
    }
    const long = await page.evaluate(() => (window as unknown as { long: number[] }).long);
    console.log('long tasks', JSON.stringify(long));
    expect((await drawn()).filter((d) => d.cls.startsWith('kind')).length).toBeGreaterThan(3);
    expect(long.filter((d) => d > 50)).toEqual([]);
  }, 180_000);
});
