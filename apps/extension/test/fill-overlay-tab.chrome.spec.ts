// Tab, dialogs that hold the cursor, and our tags.
import { describe, expect, it } from 'vitest';
import { ghPage, rsBox } from './fixtures/forms/api-fixtures';
import { wait, until, SUBMITS, CSS, doc, h, page, load, press, drawn, entries, kinds, shot, filled, EVERY, CHOICES, answerAs, stop, walk, both, AI3, three, trap, TRAPS, setup } from './fill-overlay';

describe('the tags on the fields (real Chrome)', () => {
  setup();

  it.each([
    ['a page', () => doc(EVERY())],
    ['a native dialog', () => `${doc(`<dialog id="d" style="width:700px;max-height:none">${EVERY()}<button type="button">Submit application</button></dialog>`)}<script>document.getElementById('d').showModal(); document.activeElement.blur()</script>`],
    [
      'a page with a react-select',
      () =>
        `<!doctype html><meta charset="utf-8">${CSS}${SUBMITS}` +
        ghPage(EVERY(rsBox({ id: 'visa', label: 'Visa', options: ['Yes', 'No'] })), { form: (i) => `<form id="f">${i}<label>CV<input type="file" name="cv"></label><button>Submit application</button></form>` }),
    ],
  ])('C1: Tab through %s visits the same stops with our tags as without, both ways', async (kind, html) => {
    answerAs(CHOICES);
    await page.setViewportSize({ width: 1440, height: 2000 });
    await load(html());
    const plain = await both();
    expect(plain.forward.ours).toBe(0);
    await load(html());
    await press();
    await until(entries, (e) => e.length > 0 && e.every((x) => x.state !== 'writing'));
    await until(kinds, (k) => k.includes('Written by AI'));
    await wait(600);
    const tagged = await both();
    expect(tagged.forward.stops).toEqual(plain.forward.stops);
    expect(tagged.back.stops).toEqual(plain.back.stops);
    if (kind.includes('dialog')) {
      // Words only, which could not be pressed (review I6a).
      expect((await drawn()).filter((d) => d.tag === 'button' || d.cls.startsWith('box'))).toEqual([]);
      expect([tagged.forward.ours, tagged.back.ours]).toEqual([0, 0]);
      await shot('modal');
    } else expect(Math.min(tagged.forward.ours, tagged.back.ours)).toBeGreaterThanOrEqual(4);
  });

  it.each(TRAPS)('S1: a dialog that takes the cursor back %s never holds Tab on a tagged field', async (_how, js) => {
    answerAs(three);
    await page.setViewportSize({ width: 1440, height: 1100 });
    await load(trap(js));
    // Not from inside the dialog: a field with the cursor is not written.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await press();
    // The first field may hold the cursor by the page's own doing, and then stays unwritten.
    await until(kinds, (k) => k.filter((x) => x === 'Written by AI').length === 3);
    await wait(600);
    await page.focus('[name=name]');
    const forward = await walk('Tab', 'send');
    const back = await walk('Shift+Tab', 'name');
    for (const stops of [forward.stops, back.stops]) expect(stops).toEqual(expect.arrayContaining(['notice', 'why']));
  });

  it('S2: Tab past Submit goes on out of the page, not to our tags', async () => {
    answerAs(three);
    await filled(doc(AI3));
    await wait(600);
    await page.focus('#f button');
    const after: string[] = [];
    // Past the corner and the bar, which are ours too and stand in the page's order; the tags do not.
    for (let i = 0; i < 30 && after.at(-1) !== 'name'; i++) {
      await page.keyboard.press('Tab');
      await wait(60);
      after.push(await stop());
    }
    expect(after.at(-1)).toBe('name');
    expect(after).not.toContain('ours');
  });

  it('S2: in a vendor’s frame Tab past Submit reaches the page after the frame', async () => {
    answerAs(three);
    const GH = 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=9';
    await h.context.route('https://job-boards.greenhouse.io/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: doc(AI3) }));
    await h.worker.evaluate(() => chrome.storage.local.set({ fillSites: ['https://job-boards.greenhouse.io acme'] }));
    await load(`<!doctype html><title>Careers</title><iframe src="${GH}" style="width:100%;height:600px;border:0"></iframe><button id="after">About us</button>`);
    const inner = page.frameLocator('iframe');
    await inner.locator('[name=name]').waitFor();
    await wait(1_500);
    await press();
    await until(() => inner.locator('[name=years]').inputValue(), (v) => v === '7');
    await wait(900);
    await inner.locator('#f button').focus();
    for (let i = 0; i < 4 && (await page.evaluate(() => document.activeElement?.id)) !== 'after'; i++) {
      await page.keyboard.press('Tab');
      await wait(60);
    }
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('after');
  });
});
