// The tags: what the tenth review found.
import { describe, expect, it } from 'vitest';
import type { Answer } from './fill-overlay';
import { answerAs, click, content, doc, input, pair, radios, stripOpen, stop, wait, until, FORM, Drawn, app, page, drawn, stateOf, find, button, mouse, focused, shot, filled, setup } from './fill-overlay';

describe('the tags on the fields (real Chrome)', () => {
  setup();

  it('I1: an edit then Tab goes on; Looks right on a strip over an edited field still moves on', async () => {
    await filled();
    await page.focus('[name=years]');
    await page.keyboard.press('End');
    await page.keyboard.type('5');
    await page.keyboard.press('Tab');
    expect(await focused()).toBe('heard');
    await click('Written by AI', 'Why us');
    await page.click('[name=why]');
    await page.keyboard.type(' Truly.');
    await click('Looks right', 'Why us');
    await until(() => stateOf('Why us'), (s) => s === 'edited');
    await wait(400);
    expect(await focused()).not.toBe('');
  });

  it.each([
    ['scrolls out of the window', () => page.evaluate(() => scrollTo(0, 2000)), 'years'],
    ['is removed', () => page.evaluate(() => document.querySelector('[name=years]')!.parentElement!.remove()), 'heard'],
  ])('I1: the cursor on our button goes to a field when its own %s', async (_how, act, to) => {
    await filled(doc(`${FORM}<div style="height:2000px"></div>`));
    await page.focus('[name=years]');
    await page.keyboard.press('Tab');
    await find((d) => d.focused);
    await act();
    await until(focused, (name) => name === to, 3_000);
  });

  it('I2: a font the page names is never asked for by a character of our words', async () => {
    const faces = ['-apple-system', 'Segoe UI', 'Roboto', 'system-ui'].map((f, i) => `@font-face{font-family:"${f}";src:url(/font-${i});unicode-range:U+6F22}`);
    app.state.answers['Years of TypeScript'] = { ai: '7', quote: '漢 board' };
    app.state.asked.length = 0;
    await filled(doc(`<style>${faces.join('')}</style>${FORM}`));
    await click('Written by AI', 'Years of TypeScript');
    await find((d) => d.cls === 'src');
    await wait(800);
    expect(app.state.asked.filter((p) => p.startsWith('/font-'))).toEqual([]);
  });

  it.each([
    ['low in the window', 1440, 800],
    ['at 200% zoom', 720, 450],
  ])('I3: a long source %s scrolls, and the strip leaves the answer in sight', async (name, width, height) => {
    app.state.answers['Years of TypeScript'] = { ai: '7', quote: 'Ran the night dispatch board for a fleet. '.repeat(30) };
    await filled(doc(`<div style="height:600px"></div>${FORM}<div style="height:600px"></div>`));
    await page.setViewportSize({ width, height });
    await page.evaluate(() => scrollTo(0, document.querySelector('[name=years]')!.getBoundingClientRect().bottom + scrollY - innerHeight + 4));
    // The bar lies over tags it has no reason to leave; with the cursor in this field it moves off the field and its tag.
    await page.evaluate(() => document.querySelector<HTMLElement>('[name=years]')!.focus({ preventScroll: true }));
    await wait(900);
    await click('Written by AI', 'Years of TypeScript');
    const [strip, src] = [await find((d) => d.cls === 'strip'), await find((d) => d.cls === 'src')];
    const field = (await page.locator('[name=years]').boundingBox())!;
    expect(strip.y + strip.h <= field.y || strip.y >= field.y + field.height).toBe(true);
    expect(src.h).toBeLessThan(100);
    await shot(`long-${width}`);
    await click('Looks right', 'Years of TypeScript');
    await until(() => stateOf('Years'), (s) => s === 'checked');
  });

  it('I4: Looks right can be pressed by a field at the right edge of a window with a scroll bar', async () => {
    // A scroll bar that takes room, which the window's own width counts.
    await filled(doc(`<style>::-webkit-scrollbar{width:15px;background:#ccc}form{max-width:none;padding:20px 0 300px}</style><div style="height:2000px;position:relative"><div style="position:absolute;right:0;width:110px">${input('Years of TypeScript', 'years')}</div></div>`));
    expect(await page.evaluate(() => innerWidth - document.documentElement.clientWidth)).toBe(15);
    await click('Written by AI', 'Years of TypeScript');
    await shot('right-edge');
    await click('Looks right', 'Years of TypeScript');
    await until(() => stateOf('Years'), (s) => s === 'checked');
  });

  it('I5: words the page changes under the press stay to check, until they have been seen', async () => {
    await filled();
    await click('Written by AI', 'Years of TypeScript');
    await button('Looks right', 'Years of TypeScript');
    await page.evaluate(() => addEventListener('pointerdown', () => ((document.querySelector('[name=years]') as HTMLInputElement).value = '99'), true));
    await click('Looks right', 'Years of TypeScript');
    await wait(400);
    expect([await page.inputValue('[name=years]'), await stateOf('Years')]).toEqual(['99', 'ai']);
    await click('Looks right', 'Years of TypeScript');
    await until(() => stateOf('Years'), (s) => s === 'checked');
  });

  it('I6b, M1: the page hears no press, key or cursor of ours', async () => {
    await filled();
    await page.evaluate(() => {
      const heard = ((window as unknown as { __heard: string[] }).__heard = [] as string[]);
      for (const type of ['pointerdown', 'mousedown', 'click', 'keydown', 'keyup', 'focusin'])
        document.addEventListener(type, (e) => (e.target as Element).matches('[data-jh-tags]') && heard.push(type));
    });
    await click('Written by AI', 'Years of TypeScript');
    // Drawn a frame after the press: a Tab before that goes on to the next field, and closes it.
    await until(stripOpen, Boolean);
    await page.keyboard.press('j');
    await page.keyboard.press('Tab');
    await click('Looks right', 'Years of TypeScript');
    await until(() => stateOf('Years'), (s) => s === 'checked');
    expect(await page.evaluate(() => (window as unknown as { __heard: string[] }).__heard)).toEqual([]);
  });

  it('M6: a second click that is too early lands on nothing of the page', async () => {
    await filled(doc(`<div style="height:500px"></div>${FORM}<div style="height:900px"></div>`));
    await page.locator('[name=years]').scrollIntoViewIfNeeded();
    await click('Written by AI', 'Years of TypeScript');
    await button('Looks right', 'Years of TypeScript');
    await wait(900);
    const at = await button('Looks right', 'Years of TypeScript');
    await page.evaluate(() => {
      const w = window as unknown as { __on: number };
      w.__on = 0;
      addEventListener('pointerdown', (e) => !(e.target as Element).matches('[data-jh-tags]') && w.__on++, true);
    });
    await mouse(at);
    await wait(300);
    await mouse(at);
    await wait(300);
    expect(await page.evaluate(() => (window as unknown as { __on: number }).__on)).toBe(0);
  });

  it('I7: no reason or tag lies over words of the page; the reason then shows on hover', async () => {
    const hint = 'Yearly, before tax, in USD.';
    await filled(doc(FORM.replace(input('Salary expectations', 'pay'), `<label style="margin:0">Salary expectations<input name="pay" required></label><p id="hint" style="margin:2px 0 30px">${hint}</p>`)));
    const words = (await page.locator('#hint').boundingBox())!;
    const over = (d: Drawn) => d.w > 0 && d.x < words.x + words.width / 2 && d.x + d.w > words.x && d.y < words.y + words.height && d.y + d.h > words.y;
    await wait(400);
    expect((await drawn()).filter((d) => (d.cls.startsWith('why') || d.cls.startsWith('kind')) && over(d))).toEqual([]);
    // With no free place the reason is not drawn until its tag is pointed at.
    expect((await drawn()).filter((d) => d.data === 'Pay is never guessed. No saved answer.' && d.w > 0)).toEqual([]);
    const tag = await find((d) => d.cls === 'kind left' && d.label.includes('Pay is never guessed. No saved answer.'));
    await page.mouse.move(tag.x + tag.w / 2, tag.y + tag.h / 2);
    await find((d) => d.data === 'Pay is never guessed. No saved answer.' && d.w > 0);
    await shot('reason-on-hover');
  });

  it('I7: a tag goes elsewhere when words stand beside its field', async () => {
    const beside = `<label style="position:relative">Years of TypeScript<input name="years" required><span id="side" style="position:absolute;left:100%;bottom:10px;margin-left:8px;white-space:nowrap">in whole years, please</span></label>`;
    // The span is part of the label, so of the question's name too: the app answers by that.
    app.state.answers['Years of TypeScript in whole years, please'] = { ai: '7' };
    await filled(doc(FORM.replace(input('Years of TypeScript', 'years'), beside)));
    const words = (await page.locator('#side').boundingBox())!;
    await wait(400);
    const tag = await find((d) => d.tag === 'button' && d.label.startsWith('Written by AI: Years'));
    expect(tag.x < words.x + words.width && words.x < tag.x + tag.w && tag.y < words.y + words.height && words.y < tag.y + tag.h).toBe(false);
  });

  it('M3: nothing of ours is printed', async () => {
    await filled();
    await click('Written by AI', 'Years of TypeScript');
    await page.emulateMedia({ media: 'print' });
    await wait(400);
    expect((await drawn()).filter((d) => d.w > 0 && d.h > 0)).toEqual([]);
  });

  it('M4, M5: no outline over a sticky header, and no icon on a neighbour', async () => {
    const two = `<div style="display:flex;gap:6px">${input('Full name', 'name')}${input('Middle name', 'middle', '')}</div>`;
    await filled(doc(`<header style="position:sticky;top:0;height:60px;background:#888">Careers</header>${FORM.replace(input('Full name', 'name'), two)}<div style="height:900px"></div>`));
    const nick = (await page.locator('[name=middle]').boundingBox())!;
    expect((await drawn()).filter((d) => d.cls.startsWith('mini') && d.w > 0 && d.x + d.w > nick.x && d.x < nick.x + nick.width && d.y < nick.y + nick.height && d.y + d.h > nick.y)).toEqual([]);
    const field = (await page.locator('[name=years]').boundingBox())!;
    await page.evaluate((y) => scrollTo(0, y), field.y - 40);
    await wait(500);
    expect((await drawn()).filter((d) => d.cls.startsWith('box') && d.w > 0 && d.y < 60 && d.y + d.h > 30)).toEqual([]);
    await shot('sticky');
  });

  // Backlog 268: the cursor lands on the answer chosen, not on the first option of the question.
  /** The keyboard on the Looks right of the second question, as `onLooksRight` does, on a form whose third is `inner`. */
  async function looksRightOf(inner: string, x: Record<string, Answer>): Promise<void> {
    answerAs({ 'Full name': 'Ada', 'Years of TypeScript': { ai: '7' }, ...x });
    await filled(doc([input('Full name', 'name'), input('Years of TypeScript', 'years'), inner].join('')));
    await content('next');
    await until(stripOpen, (v) => v);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    expect((await find((d) => d.focused)).label).toBe('Looks right: Years of TypeScript');
    await wait(900);
  }
  /** What the page shows for the Yes button of the pair. */
  const yesPressed = () =>
    page.evaluate(() => [...document.querySelectorAll('[data-field-path=sponsor] button')].find((b) => b.textContent?.trim() === 'Yes')?.getAttribute('aria-pressed') ?? 'none');
  /** The value of the radio the cursor is on, and of the checked one of the group. */
  const move = () =>
    page.evaluate(() => ({ on: (document.activeElement as HTMLInputElement | null)?.value ?? '', checked: document.querySelector<HTMLInputElement>('input[name=move]:checked')?.value ?? '' }));

  it('268: Looks right lands on the No of a Yes/No pair, and a second Enter changes nothing', async () => {
    await looksRightOf(pair, { 'Need sponsorship': { ai: 'No' } });
    await page.keyboard.press('Enter');
    expect(await stop()).toBe('No');
    // Past the 700 ms an Enter stays ours: this one is the page's, and presses the button under the cursor.
    await wait(1_200);
    await page.keyboard.press('Enter');
    expect(await yesPressed()).toBe('false');
    expect(await stateOf('Need sponsorship?')).toBe('ai');
  });

  it('268: Looks right lands on the No of a radio group, and a second Space changes nothing', async () => {
    await looksRightOf(radios, { Relocate: { ai: 'No' } });
    await page.keyboard.press('Enter');
    expect((await move()).on).toBe('n');
    await wait(1_200);
    await page.keyboard.press('Space');
    expect(await move()).toEqual({ on: 'n', checked: 'n' });
    expect(await stateOf('Relocate?')).toBe('ai');
  });

  it('268: Looks right pressed by the mouse lands on the No of a Yes/No pair', async () => {
    await looksRightOf(pair, { 'Need sponsorship': { ai: 'No' } });
    await click('Looks right', 'Years of TypeScript');
    expect(await stop()).toBe('No');
  });
});
