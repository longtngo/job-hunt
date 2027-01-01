// The tags on the fields (ui-spec "on a field"; I8, I9) in real Chrome: words, strip, Clear, keys.
import { describe, expect, it } from 'vitest';
import { QUOTE, SECOND_QUOTE, wait, until, doc, FORM, h, app, page, tabId, load, press, content, drawn, stateOf, kinds, find, button, stripOpen, mouse, click, middle, focused, shot, filled, boxes, toStripOk, setup } from './fill-overlay';

describe('the tags on the fields (real Chrome)', () => {
  setup();

  it('each field carries the word it needs, a detail only the quiet mark, and the page lays out as before', async () => {
    await load(doc(FORM));
    const before = await boxes();
    await press();
    await until(kinds, (k) => k.length === 5 && !k.includes('Writing...'));
    expect(await kinds()).toEqual(['Aimed at AI', 'Left for you', 'Written by AI', 'Written by AI', 'Written by AI']);
    const all = await drawn();
    expect(all.filter((d) => d.cls === 'mini').map((d) => d.label)).toEqual(['From your details: Full name']);
    expect(all.filter((d) => d.cls === 'why').map((d) => d.data).sort()).toEqual(['Aimed at AI. We left it empty.', 'Pay is never guessed. No saved answer.']);
    // Nickname and the CV are optional and left: nothing is drawn for them.
    expect(all.filter((d) => d.cls.startsWith('box'))).toHaveLength(5);
    expect(await boxes()).toEqual(before);
    // Right of the field while 140 px are free.
    const field = (await page.locator('[name=years]').boundingBox())!;
    expect((await button('Written by AI', 'Years of TypeScript')).x).toBeGreaterThanOrEqual(field.x + field.width);
    // Nothing of the user is in the page's markup, and the host says only what it is.
    const html = await page.content();
    for (const value of [QUOTE, SECOND_QUOTE]) expect(html).not.toContain(value);
    expect(await page.evaluate(() => [...document.querySelector('[data-jh-tags]')!.attributes].map((a) => a.name))).toEqual(['data-jh-tags']);
    await shot('filled-first');
  });

  it('the strip gives the source; Looks right goes to the next AI answer with the cursor on ours', async () => {
    await filled();
    await click('Written by AI', 'Years of TypeScript');
    expect((await find((d) => d.cls === 'src')).data).toBe(`Resume: “${QUOTE}”`);
    await click('Looks right', 'Years of TypeScript');
    await until(() => stateOf('Years'), (s) => s === 'checked');
    // A list is no text box: the cursor waits on its strip.
    await find((d) => d.cls === 'strip' && d.focused);
    await find((d) => d.cls === 'src' && d.data === `Resume: “${SECOND_QUOTE}”`);
    await click('Looks right', 'Heard from');
    await click('Looks right', 'Why us');
    await until(() => stateOf('Why us'), (s) => s === 'checked');
    // None left: the cursor stays on the last one's tag, and the strip closes.
    await until(stripOpen, (v) => !v);
    await find((d) => d.focused && d.k.startsWith('box:'));
    expect((await kinds()).filter((k) => k === 'Checked')).toHaveLength(3);
  });

  it('Clear empties the field and Put back stands where it stood, then writes it again', async () => {
    await filled();
    await click('Written by AI', 'Years of TypeScript');
    await wait(300);
    const clear = await button('Clear', 'Years of TypeScript');
    await click('Clear', 'Years of TypeScript');
    await until(() => page.inputValue('[name=years]'), (v) => v === '');
    await find((d) => d.label === 'Put back: Years of TypeScript');
    await find((d) => d.cls === 'strip' && d.focused);
    const back = await button('Put back', 'Years of TypeScript');
    expect(Math.abs(back.x - clear.x) + Math.abs(back.y - clear.y)).toBeLessThan(1);
    await click('Put back', 'Years of TypeScript');
    await until(() => page.inputValue('[name=years]'), (v) => v === '7');
    await button('Clear', 'Years of TypeScript');
  });

  it('the cursor taken back into the field while Clear is on its way stays there', async () => {
    await filled();
    await click('Written by AI', 'Years of TypeScript');
    await click('Clear', 'Years of TypeScript');
    await page.focus('[name=years]');
    await page.mouse.click(...(await middle('[name=years]')));
    await find((d) => d.label === 'Put back: Years of TypeScript');
    await wait(400);
    expect(await focused()).toBe('years');
  });

  it('an entry in doubt has no Clear (O4b)', async () => {
    await filled();
    await page.mouse.click(5, 300);
    await page.evaluate(() => {
      const why = document.querySelector('[name=why]') as HTMLTextAreaElement;
      why.value = 'BECAUSE OF THE ENGINES.';
      why.className = 'x';
    });
    await wait(1_500);
    await click('Written by AI', 'Why us');
    await find((d) => d.label === 'Looks right: Why us');
    expect((await drawn()).map((d) => d.label)).not.toContain('Clear: Why us');
  });

  it('a press by a script, or too soon after the button came up, does nothing', async () => {
    await filled();
    await click('Written by AI', 'Years of TypeScript');
    await mouse(await button('Looks right', 'Years of TypeScript'));
    await wait(400);
    expect(await stateOf('Years')).toBe('ai');
    await wait(700);
    await h.worker.evaluate(async (id) => {
      await chrome.scripting.executeScript({
        target: { tabId: id },
        func: () => {
          const dom = (chrome as unknown as { dom: { openOrClosedShadowRoot: (el: Element) => ShadowRoot } }).dom;
          const root = dom.openOrClosedShadowRoot(document.querySelector<HTMLElement>('[data-jh-tags]')!);
          [...root.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Looks right'))!.click();
        },
      });
    }, tabId);
    await wait(400);
    expect(await stateOf('Years')).toBe('ai');
    await click('Looks right', 'Years of TypeScript');
    await until(() => stateOf('Years'), (s) => s === 'checked');
  });

  it('a saved answer has its own tag, and its strip gives the question in two lines at most', async () => {
    app.state.answers['Years of TypeScript'] = { ai: '7', basis: 'saved', saved: 'How many years of TypeScript? '.repeat(12) };
    await load(doc(FORM));
    await press();
    await until(kinds, (k) => k.includes('Your saved answer'));
    await click('Your saved answer', 'Years of TypeScript');
    const question = await find((d) => d.cls === 'src clamp');
    // Two lines of 12px text, of the twelve the question would take.
    expect(question.h).toBeLessThan(40);
    expect(question.h).toBeGreaterThan(20);
    await shot('saved-strip');
  });

  it('Escape and the cursor going elsewhere close the strip; the keyboard reaches it by Tab', async () => {
    await filled();
    await page.focus('[name=years]');
    await find((d) => d.cls === 'say' && d.text === 'Written by AI, not checked');
    await page.keyboard.press('Tab');
    expect((await find((d) => d.focused)).label).toBe('Written by AI: Years of TypeScript');
    await wait(900);
    await page.keyboard.press('Enter');
    await until(stripOpen, (v) => v);
    expect((await toStripOk()).label).toBe('Looks right: Years of TypeScript');
    await page.keyboard.press('Escape');
    await until(stripOpen, (v) => !v);
    expect((await find((d) => d.focused)).label).toBe('Written by AI: Years of TypeScript');
    // Back from our first button to the field.
    await page.keyboard.press('Shift+Tab');
    expect(await focused()).toBe('years');
    await page.keyboard.press('Tab');
    expect((await find((d) => d.focused)).label).toBe('Written by AI: Years of TypeScript');
    // Past the check and the cross, our last buttons, Tab goes on from the field as the page has it.
    for (const word of ['Looks right', 'Clear']) {
      await page.keyboard.press('Tab');
      expect((await find((d) => d.focused)).label).toBe(`${word}: Years of TypeScript`);
    }
    await page.keyboard.press('Tab');
    expect(await focused()).toBe('heard');
    await click('Written by AI', 'Years of TypeScript');
    await until(stripOpen, (v) => v);
    // Neither a press the page made up nor a move of the cursor inside our own write closes it.
    await page.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    await content('our-focus');
    await wait(200);
    expect(await stripOpen()).toBe(true);
    await page.focus('[name=why]');
    await until(stripOpen, (v) => !v);
    await click('Written by AI', 'Years of TypeScript');
    await until(stripOpen, (v) => v);
    await page.focus('[name=nick]');
    await until(stripOpen, (v) => !v);
    await click('Written by AI', 'Years of TypeScript');
    await until(stripOpen, (v) => v);
    await page.mouse.click(5, 300);
    await until(stripOpen, (v) => !v);
  });

  it('a press of ours never takes the cursor out of the field the user types in', async () => {
    await filled();
    await click('Written by AI', 'Years of TypeScript');
    await click('Clear', 'Years of TypeScript');
    await page.click('[name=nick]');
    await page.keyboard.type('ada the first', { delay: 80 });
    expect([await focused(), await page.inputValue('[name=nick]')]).toEqual(['nick', 'ada the first']);
    // Typing still: a press on a tag of ours opens its strip and leaves the cursor where it is.
    await click('Written by AI', 'Why us');
    await find((d) => d.label === 'Looks right: Why us');
    expect(await focused()).toBe('nick');
  });

  it.each(['light', 'dark'] as const)('I9: the page’s find reads no quote, note or reason of ours (%s)', async (scheme) => {
    await page.emulateMedia({ colorScheme: scheme });
    await filled();
    const finds = (text: string) =>
      page.evaluate((t) => {
        getSelection()!.removeAllRanges();
        return (window as unknown as { find: (t: string) => boolean }).find(t);
      }, text);
    for (const [label, text] of [['Years of TypeScript', QUOTE], ['Heard from', SECOND_QUOTE]]) {
      await click('Written by AI', label);
      await find((d) => d.cls === 'src' && d.data.includes(text));
      expect(await finds(text)).toBe(false);
    }
    expect(await finds('Pay is never guessed. No saved answer.')).toBe(false);
    // The control: the same words in a plain element are found.
    await page.evaluate((t) => document.body.append(Object.assign(document.createElement('p'), { textContent: t })), QUOTE);
    expect(await finds(QUOTE)).toBe(true);
  });

  it('the tags follow scrolling, a resize and a field the page moves', async () => {
    await filled();
    const gap = async () => {
      const field = (await page.locator('[name=years]').boundingBox())!;
      const all = (await drawn()).filter((d) => d.cls === 'box ai');
      return Math.min(...all.map((b) => Math.abs(b.x + 3 - field.x) + Math.abs(b.y + 3 - field.y)));
    };
    await until(gap, (g) => g < 1.5);
    expect(Math.max(...(await content<number[]>('scroll')))).toBeLessThan(1.5);
    await page.mouse.wheel(0, -100);
    await until(gap, (g) => g < 1.5, 2_000);
    await page.setViewportSize({ width: 900, height: 700 });
    await until(gap, (g) => g < 1.5, 2_000);
    // No event and no change in the page's markup: a style rule alone, which nothing but the clock can see.
    await page.evaluate(() => void document.styleSheets[0].insertRule('form { padding-top: 90px !important }', document.styleSheets[0].cssRules.length));
    await until(gap, (g) => g < 1.5, 2_000);
  });

  it('a field scrolled out of a box of the page’s own has no tag over the rest of the page', async () => {
    // The box starts low in the window, so what is scrolled out of it is still inside the window.
    await filled(doc(`<div style="height:400px"></div><div id="scroll" style="height:260px;overflow:auto">${FORM}</div>`));
    const tagged = async () => (await drawn()).some((d) => d.label === 'Written by AI: Years of TypeScript');
    await until(tagged, (v) => v);
    await page.evaluate(() => (document.getElementById('scroll')!.scrollTop = 250));
    const field = (await page.locator('[name=years]').boundingBox())!;
    expect(field.y > 0 && field.y + field.height < 400).toBe(true);
    await until(tagged, (v) => !v, 3_000);
  });

  it('after Undo the tags go; what could not be taken back says so', async () => {
    app.state.answers['Relocate?'] = { ai: 'Yes' };
    await filled(doc(`${FORM}<fieldset><legend>Relocate?</legend><label><input type="radio" name="move" value="y" required>Yes</label><label><input type="radio" name="move" value="n">No</label></fieldset>`));
    await until(() => stateOf('Relocate'), (s) => s === 'ai');
    await content('undo');
    await until(() => stateOf('Relocate'), (s) => s === 'stuck');
    await until(kinds, (k) => k.join() === "Couldn't clear. Change it yourself.");
    await until(drawn, (all) => all.filter((d) => d.cls.startsWith('box') || d.cls === 'mini').length === 1);
    await shot('stuck');
  });

  it('a new run has its own tags only, and a next page has none', async () => {
    await filled();
    await wait(600);
    await press();
    await until(kinds, (k) => k.includes('Written by AI'));
    expect(await content('hosts')).toBe(1);
    await page.evaluate(() => history.pushState({}, '', '/another-job'));
    await until(drawn, (all) => !all.some((d) => d.cls.startsWith('kind') || d.cls.startsWith('box') || d.cls === 'mini'), 5_000);
  });
});
