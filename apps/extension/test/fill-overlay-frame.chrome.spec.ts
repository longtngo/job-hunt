// The tags' buttons in a vendor's frame, and a held or second Enter.
import { describe, expect, it } from 'vitest';
import { wait, until, Drawn, h, page, tabId, stateOf, mouse, onLooksRight, filledFrame, inFrame, inner3, years, OK, opened, stop, toStripOk, setup } from './fill-overlay';

describe('the tags on the fields (real Chrome)', () => {
  setup();

  it.each(['bar', 'round button'])('Looks right is pressed in a company’s frame that our %s lies over', async (over) => {
    await filledFrame();
    if (over === 'round button') await h.worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'fill-ui', state: { name: 'gone' } }, { frameId: 0 }), tabId);
    await mouse(await opened());
    await until(years, (s) => s === 'checked');
  });

  it('a press no person made is refused in a frame', async () => {
    await filledFrame();
    await opened();
    await inFrame(OK);
    await wait(500);
    expect(await years()).toBe('ai');
  });

  it('a press on a button covered inside the frame is refused, and says so', async () => {
    const inner = await filledFrame();
    const at = await opened();
    // By keyboard: a mouse would not reach the button at all. From the toggle: check, cross, the strip's Looks right.
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
    // Over the button only: a cover over the field would take the tags away altogether.
    await inner.locator('body').evaluate((_b, r) => {
      const cover = document.createElement('div');
      cover.popover = 'manual';
      cover.style.cssText = `position:fixed;inset:auto;left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;margin:0;border:0;padding:0;background:rgba(0,0,0,.01)`;
      document.body.append(cover);
      cover.showPopover();
    }, { x: at.x, y: at.y, w: at.w, h: at.h });
    await wait(900);
    await page.keyboard.press('Enter');
    await until(() => inFrame(), (f) => f.drawn.some((d) => d.data === 'Something covers this button.'));
    expect(await years()).toBe('ai');
  });

  it('a button that moved under the pointer is refused until it has stood there', async () => {
    const inner = await filledFrame();
    const was = await opened();
    await inner.locator('#f').evaluate((f) => (f.style.marginTop = '60px'));
    const now = (await until(() => inner3(OK), (d) => d.y > was.y + 40)) as Drawn;
    await mouse(now);
    await wait(500);
    expect(await years()).toBe('ai');
    await wait(900);
    await mouse((await inner3(OK)) as Drawn);
    await until(years, (s) => s === 'checked');
  });

  it.each([150, 400, 600])('S3: a second Enter %i ms after Looks right, held for a second, sends nothing', async (gap) => {
    await onLooksRight();
    await page.keyboard.press('Enter');
    await wait(gap);
    await page.keyboard.down('Enter');
    await wait(500);
    for (let i = 0; i < 15; i++) {
      await page.keyboard.down('Enter');
      await wait(33);
    }
    await page.keyboard.up('Enter');
    await wait(300);
    // afterEach: no submit.
    expect(await stop()).toBe('ours');
  });

  it('once our press is let go and the settle time is over, Enter in the field is the user’s again', async () => {
    await onLooksRight();
    await page.keyboard.press('Enter');
    await until(() => stateOf('Years'), (s) => s === 'checked');
    await page.focus('[name=why]');
    await page.keyboard.press('End');
    await wait(900);
    await page.keyboard.press('Enter');
    await page.keyboard.type('mine');
    expect(await page.inputValue('[name=why]')).toBe('Engines.\nmine');
  });

  it('C2: Enter again soon after Looks right sends nothing', async () => {
    await onLooksRight();
    await page.keyboard.press('Enter');
    await until(() => stateOf('Years'), (s) => s === 'checked');
    expect(await stop()).toBe('ours');
    await wait(400);
    await page.keyboard.press('Enter');
    await wait(300);
    // afterEach: no submit.
  });

  it('C2: Enter held on Looks right sends nothing and adds no line', async () => {
    await onLooksRight();
    await page.keyboard.down('Enter');
    for (let i = 0; i < 12; i++) {
      await wait(120);
      await page.keyboard.down('Enter');
    }
    await page.keyboard.up('Enter');
    expect([await stop(), await page.inputValue('[name=why]')]).toEqual(['ours', 'Engines.']);
    // Onto a text box: held Enter there adds nothing either.
    await toStripOk();
    await wait(900);
    await page.keyboard.down('Enter');
    for (let i = 0; i < 6; i++) {
      await wait(120);
      await page.keyboard.down('Enter');
    }
    await page.keyboard.up('Enter');
    // On to a text area: the cursor waits on its strip.
    expect([await stop(), await page.inputValue('[name=why]')]).toEqual(['ours', 'Engines.']);
  });
});
