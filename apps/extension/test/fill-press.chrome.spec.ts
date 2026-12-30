// The "Fill the form" pill in real Chrome (design I2, I9, I10): a press that is the person's starts, every other one does not.
import { describe, expect, it } from 'vitest';
import { FORM, SETTLED, wait, scriptClick, POPOVER, OVER_PILL, h, page, runs, pill, centre, open, press, saysCovered, accepted, setup } from './fill-press';

describe('a press that is the person\'s (real Chrome)', () => {
  setup();

  it('a plain press starts: the control for every case below', async () => {
    await press(await open());
    expect(await runs()).toBe(1);
    expect(await saysCovered()).toBe(false);
  });

  it('a page with no application shows no pill', async () => {
    await page.goto(await h.serveFixture('<!doctype html><form><input name="q" type="search"><button>Search</button></form>'), { waitUntil: 'load' });
    await wait(1_500);
    expect(await pill()).toBeNull();
  });

  it('click() and a made-up click on the pill itself start nothing', async () => {
    await accepted();
    await scriptClick(page, 'pill');
    await wait(500);
    expect(await runs()).toBe(0);
  });

  // Each leaves the pill where a real press lands on it, so only the guard stands between the press and a start.
  it.each([
    ['a popover of the page over the pill', OVER_PILL],
    ['the host moved into a masked box', `const box = document.createElement('div');
      box.style.cssText = 'position:fixed;inset:0;mask-image:linear-gradient(rgba(0,0,0,0.01),rgba(0,0,0,0.01))';
      document.body.append(box); box.append(document.querySelector('[data-jh-corner]'));`],
  ])('%s: no start, and it says so', async (_name, script) => {
    await accepted();
    await page.evaluate(script);
    await wait(SETTLED);
    await page.mouse.click(...centre((await pill())!));
    await wait(500);
    expect(await runs()).toBe(0);
    expect(await saysCovered()).toBe(true);
  });

  it('the pill partly outside the window: no start, and it says so', async () => {
    await h.worker.evaluate(() => chrome.storage.local.set({ pos: { x: 100, y: 300 } }));
    await accepted();
    // Narrow enough that the pill, which leads right of a button this far left, reaches past the edge.
    await page.setViewportSize({ width: 260, height: 800 });
    await wait(SETTLED);
    const b = (await pill())!;
    expect(b.x).toBeLessThan(255);
    expect(b.x + b.width).toBeGreaterThan(260);
    await page.mouse.click(b.x + 5, b.y + b.height / 2);
    await wait(500);
    expect(await runs()).toBe(0);
    expect(await saysCovered()).toBe(true);
  });

  it('page rules on the host move and fade nothing: the press is still taken', async () => {
    const before = await accepted();
    await page.addStyleTag({ content: `span[data-jh-corner]{--jh-x:0px!important;--jh-y:0px!important;left:0!important;top:0!important;opacity:0!important;transform:scale(12)!important;
      mask-image:linear-gradient(transparent,transparent)!important;zoom:3!important;visibility:hidden!important}` });
    await page.evaluate(() => document.querySelector('[data-jh-corner]')!.setAttribute('style', 'display:none!important'));
    await wait(SETTLED);
    expect(await pill()).toEqual(before);
    await press(before);
    expect(await runs()).toBe(1);
  });

  it('a page that registers a custom property under our names does not move the pill', async () => {
    const before = await accepted();
    await page.addStyleTag({ content: ['--jh-x', '--jh-y'].map((n) => `@property ${n}{syntax:"<length>";inherits:false;initial-value:400px}`).join('') });
    await wait(SETTLED);
    expect(await pill()).toEqual(before);
    await press(before);
    expect(await runs()).toBe(1);
  });

  it('a cover taken away between the two clicks of a double-click: no start', async () => {
    const b = await accepted();
    await page.evaluate(POPOVER('inset:0;width:100%;height:100%', `d.addEventListener('mousedown', () => d.remove());`));
    await wait(SETTLED);
    await page.mouse.click(...centre(b));
    // Past the observer's first report of the uncovered pill: only the 700 ms rule stands here.
    await wait(300);
    await page.mouse.click(...centre(b));
    await wait(500);
    expect(await runs()).toBe(0);
  });

  it('a pill moved under the pointer less than 700 ms ago says nothing and starts nothing; settled, it starts', async () => {
    await accepted();
    // A smaller window re-places the button, and the pill with it.
    await page.setViewportSize({ width: 900, height: 600 });
    await wait(300);
    const b = (await pill())!;
    await page.mouse.click(...centre(b));
    await wait(200);
    expect(await runs()).toBe(0);
    expect(await saysCovered()).toBe(false);
    await wait(SETTLED);
    await press(b);
    expect(await runs()).toBe(1);
  });

  it('the second click of a double-click on the pill does not reach a button under it', async () => {
    const html = FORM + `<button id="under" type="button" style="position:fixed;right:0;bottom:0;width:400px;height:120px;z-index:2147483647"
      onclick="window.__n=(window.__n||0)+1">Submit</button>`;
    const b = await open(html);
    const clicked = () => page.evaluate(() => (window as unknown as { __n?: number }).__n ?? 0);
    // As high as a page can put it: only what we hold in the top layer lies over it.
    await page.mouse.click(1270, 795);
    expect(await clicked(), 'the button under the pill does not work at all').toBe(1);
    await page.mouse.click(...centre(b));
    await wait(120);
    await page.mouse.click(...centre(b));
    await wait(500);
    expect(await clicked()).toBe(1);
    expect(await runs()).toBe(1);
  });
});
