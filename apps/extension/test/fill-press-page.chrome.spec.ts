// The pill among the page's own things, and the menu, the keyboard and the hotkey (real Chrome).
import { describe, expect, it } from 'vitest';
import { TEXTS } from '../src/texts';
import { question } from './ask-popup';
import { FORM, SETTLED, wait, boxOf, overlap, until, h, page, runs, pill, centre, open, press, saysCovered, accepted, TARGETS, OUT_AND_BACK, tabs, setup } from './fill-press';

describe('a press that is the person\'s (real Chrome)', () => {
  setup();

  it.each(TARGETS)('the host taken out and put back for each frame: %s takes nothing', async (_name, make) => {
    const t = await make();
    await page.evaluate(OUT_AND_BACK);
    await wait(SETTLED);
    await page.mouse.click(...t.at);
    await wait(500);
    expect(await t.taken()).toBe(0);
  });

  it('a host taken out and put back once: the pill is drawn again, waits, and then takes the press', async () => {
    const b = await accepted();
    await page.evaluate(() => {
      const h = document.querySelector('[data-jh-corner]')!;
      h.remove();
      document.documentElement.append(h);
    });
    await wait(300);
    await page.mouse.click(...centre(b));
    await wait(200);
    expect(await runs()).toBe(0);
    await wait(SETTLED);
    await press(b);
    expect(await runs()).toBe(1);
  });

  it('a chat launcher with a wide shadow lies under the pill: the press is taken', async () => {
    const b = await accepted();
    await page.evaluate(() => {
      const d = document.createElement('div');
      d.style.cssText = 'position:fixed;right:0;bottom:0;width:80px;height:80px;border-radius:50%;background:#06c;box-shadow:0 0 120px 80px #000;z-index:2147483647';
      document.body.append(d);
    });
    await wait(SETTLED);
    await press(b);
    expect(await runs()).toBe(1);
  });

  it.each([
    ['full screen', `document.querySelector('#fs').click()`],
    ['its own dialog open', `const d = document.createElement('dialog'); document.body.append(d); d.showModal();`],
  ])('a page with %s lies over the round button, as it did', async (name, script) => {
    await open(FORM + '<button id="fs" type="button" onclick="document.body.requestFullscreen()">full</button>');
    const button = (await boxOf(page, 'btn'))!;
    if (name === 'full screen') await page.click('#fs');
    else await page.evaluate(script);
    await wait(500);
    await page.mouse.click(...centre(button), { button: 'right' });
    await wait(300);
    expect((await boxOf(page, 'menu'))?.height ?? 0).toBe(0);
  });

  it('Tab goes from the button to the pill, Escape in the page closes neither, and Enter asks', async () => {
    await open();
    await page.focus('form button');
    expect(await tabs(3)).toEqual([TEXTS.appName, TEXTS.menuChevron, TEXTS.fillMenu]);
    await page.keyboard.press('Escape');
    expect(await pill()).not.toBeNull();
    await wait(SETTLED);
    await page.keyboard.press('Enter');
    await question(h);
    expect(await runs()).toBe(1);
  });

  it.each([
    ['bottom right', 1220, 740], ['bottom left', 0, 740], ['lower left', 90, 640], ['bottom centre', 620, 740], ['top left', 0, 0],
  ])('with the button %s, pill, bar, menu and button never lie on each other', async (_name, x, y) => {
    await h.worker.evaluate((pos) => chrome.storage.local.set({ pos }), { x, y });
    const at = await open();
    const button = (await boxOf(page, 'btn'))!;
    expect(overlap(at, button)).toBe(false);
    await press(at);
    await (await question(h, true)).click('yes');
    await until(() => boxOf(page, 'jh-bar'), 'no bar');
    expect(await pill()).toBeNull();
    expect(overlap((await boxOf(page, 'jh-bar'))!, button)).toBe(false);
    await page.mouse.click(button.x + 22, button.y + 22, { button: 'right' });
    await until(async () => (await boxOf(page, 'menu'))?.height, 'no menu');
    expect(await pill()).toBeNull();
    expect(overlap((await boxOf(page, 'menu'))!, button)).toBe(false);
  });

  it.each([['above', 1220, 740], ['below', 1220, 0]])('the menu item starts from a menu opened %s, and is guarded like the pill', async (side, x, y) => {
    await h.worker.evaluate((pos) => chrome.storage.local.set({ pos }), { x, y });
    await open();
    const chev = (await boxOf(page, 'chev'))!;
    const button = (await boxOf(page, 'btn'))!;
    await page.mouse.click(...centre(chev));
    await until(async () => (await boxOf(page, 'menu'))?.height, 'no menu');
    const menu = (await boxOf(page, 'menu'))!;
    expect(menu.y > button.y, 'the menu did not open on the side this arm is about').toBe(side === 'below');
    const first: [number, number] = [menu.x + menu.width / 2, menu.y + 17];
    expect(await pill(), 'the pill shows beside the open menu').toBeNull();
    await wait(300);
    await page.mouse.click(...first);
    await wait(300);
    expect(await runs()).toBe(0);
    await wait(SETTLED);
    await page.mouse.click(...first);
    await wait(500);
    expect(await runs()).toBe(1);
    expect(await saysCovered()).toBe(false);
  });

  it('the pill sits to the right of a button at the left edge, wholly on screen', async () => {
    await h.worker.evaluate(() => chrome.storage.local.set({ pos: { x: 0, y: 600 } }));
    const b = await open();
    expect(b.x).toBeGreaterThan(44);
    await press(b);
    expect(await runs()).toBe(1);
  });

  it('a hidden site still asks when the hotkey is pressed', async () => {
    await h.worker.evaluate(() => chrome.storage.local.set({ hidden: ['127.0.0.1'] }));
    try {
      await page.goto(await h.serveFixture(FORM), { waitUntil: 'load' });
      await wait(1_500);
      expect(await pill()).toBeNull();
      await h.worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        await (globalThis as never as { jhOnCommand: (c: string, t: { id: number }) => Promise<void> }).jhOnCommand('fill-form', { id: tab.id! });
      });
      expect(await (await question(h)).run('document.getElementById("question").textContent')).toBe(TEXTS.askSite('127.0.0.1'));
    } finally {
      await h.worker.evaluate(() => chrome.storage.local.remove('hidden'));
    }
  });
});
