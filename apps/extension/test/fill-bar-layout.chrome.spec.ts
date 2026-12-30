// The bar never covers a sticky Submit or a focused field.
import { describe, expect, it } from 'vitest';
import { wait, doc, FORM, app, page, by, click, drawn, shot, filled, overlaps, framedForm, sticky, LONG, longForm, setup } from './fill-bar';

describe('the fill bar (real Chrome)', () => {
  setup();

  it.each([
    ['no type, form=', '<button form="f" id="send" style="width:auto">Submit application</button>'],
    ['type=button', '<button type="button" id="send" style="width:auto">Submit application</button>'],
  ])('I6: a sticky button that sends (%s) is never under the bar', async (_n, button) => {
    await filled(sticky(button));
    for (const [w, ht] of [[1440, 900], [800, 700]] as const) {
      await page.setViewportSize({ width: w, height: ht });
      await wait(500);
      expect(overlaps((await page.locator('#send').boundingBox())!, await by('bar')), `${w}`).toBe(false);
    }
  });

  it.each([720, 1100])('I7: in a %i px vendor frame no focused field and no Submit is under the bar', async (width) => {
    app.state.answers = Object.fromEntries(LONG.slice(0, 9).map((q, i) => [q, i % 3 ? 'x' : { ai: 'y' }]));
    await framedForm(longForm, `width:min(100%,${width}px);height:1750px`, ['<header style="height:80px;background:#eee">Acme</header>', '<footer style="height:200px;background:#eee">Foot</footer>']);
    const inner = page.frameLocator('iframe');
    const under = async (name: string) => {
      const r = (await inner.locator(name).boundingBox())!;
      const b = await by('bar');
      return overlaps(r, b) && r.y < page.viewportSize()!.height && r.y + r.height > 0;
    };
    const covered: string[] = [];
    for (const [w, ht] of [[1280, 720], [1024, 768], [800, 700]] as const) {
      await page.setViewportSize({ width: w, height: ht });
      await page.evaluate(() => scrollTo(0, 0));
      await inner.locator('[name=q0]').focus();
      for (const n of [...LONG.map((_, i) => `q${i}`), 'why', 'cv']) {
        for (let i = 0; i < 8 && !(await inner.locator(`[name=${n}]`).evaluate((e) => document.activeElement === e && document.hasFocus())); i++) {
          await page.keyboard.press('Tab');
          await wait(40);
        }
        await wait(300);
        if (await under(`[name=${n}]`)) covered.push(`${w} ${n}`);
      }
      await shot(`i7-frame${width}-${w}-fields`);
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight - innerHeight - 200));
      await wait(600);
      if (await under('#send')) covered.push(`${w} Submit`);
      await shot(`i7-frame${width}-${w}-submit`);
    }
    expect(covered).toEqual([]);
  }, 120_000);

  it('under 640 px every button, row and fold of the bar is a 44 px target', async () => {
    await page.setViewportSize({ width: 390, height: 700 });
    await filled();
    await click('list');
    await by('rows');
    const targets = (await drawn()).filter((d) => !d.hidden && (d.tag === 'button' || d.tag === 'summary'));
    expect(targets.map((d) => d.tag)).toContain('summary');
    expect(targets.filter((d) => d.w < 44 || d.h < 44).map((d) => `${d.k} ${d.w}x${d.h}`)).toEqual([]);
  });

  it('I7: with nothing free the bar is small until the field is left', async () => {
    await page.setViewportSize({ width: 800, height: 600 });
    await filled(doc(`<div style="height:300px"></div>${FORM}`));
    await page.locator('[name=why]').evaluate((e) => {
      e.setAttribute('style', 'height:490px');
      e.scrollIntoView({ block: 'center' });
    });
    await page.focus('[name=why]');
    await by('show');
    expect(overlaps((await page.locator('[name=why]').boundingBox())!, await by('bar'))).toBe(false);
    await shot(`i7-small`);
    await page.focus('[name=nick]');
    await by('sum');
  });
});
