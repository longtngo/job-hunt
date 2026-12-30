// An honest press is taken at the widths and zooms a person has (real Chrome).
import { describe, expect, it } from 'vitest';
import { FORM, SETTLED, wait, Box, boxOf, until, h, page, runs, pill, forget, setup } from './fill-press';

describe('a press that is the person\'s (real Chrome)', () => {
  setup();

  // One plain and one with everything changed. 378 / 1.25 = 302.4: a window of no whole width, where rounding could put
  // the menu past the edge and an honest press would be refused.
  it.each([[1440, 1, 'light'], [378, 1.25, 'dark']] as const)(
    'an honest press at %i px, zoom %f, %s: the pill, and the menu above and below, are taken', async (width, zoom, theme) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme: theme });
      const html = theme === 'dark' ? FORM.replace('min-height:100vh', 'min-height:100vh;background:#111;color:#eee;color-scheme:dark') : FORM;
      const zoomTab = () => h.worker.evaluate(async (z) => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        await chrome.tabs.setZoom(tab.id!, z);
      }, zoom);
      /** Boxes and the mouse are both in CSS px, at any tab zoom. */
      const click = (b: Box, dy?: number, button: 'left' | 'right' = 'left') =>
        page.mouse.click(b.x + b.width / 2, b.y + (dy ?? b.height / 2), { button });
      const at = async () => {
        await page.goto(await h.serveFixture(html), { waitUntil: 'load' });
        await zoomTab();
        await until(pill, 'no pill');
        await wait(SETTLED);
      };
      try {
        await at();
        await click((await pill())!);
        await wait(500);
        expect(await runs(), 'the pill').toBe(1);
        for (const [side, y] of [['above', 4_000], ['below', 0]] as const) {
          await forget();
          await h.worker.evaluate((pos) => chrome.storage.local.set({ pos }), { x: 4_000, y });
          await at();
          const button = (await boxOf(page, 'btn'))!;
          await click(button, undefined, 'right');
          await until(async () => (await boxOf(page, 'menu'))?.height, 'no menu');
          await wait(SETTLED);
          const menu = (await boxOf(page, 'menu'))!;
          expect(menu.y > button.y).toBe(side === 'below');
          await click(menu, 17);
          await wait(500);
          expect(await runs(), `the menu ${side}`).toBe(1);
        }
      } finally {
        await zoomTab().catch(() => undefined);
        await h.worker.evaluate(async () => {
          const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          await chrome.tabs.setZoom(tab.id!, 1);
        });
      }
    });
});
