// Backlog 264: one click on a tag checks or clears an AI answer. What a user does with it, row by row.
import { describe, expect, it } from 'vitest';
import { ghPage, rsBox } from './fixtures/forms/api-fixtures';
import { AI3, answerAs, button, click, content, doc, drawn, entries, find, h, input, kinds, load, mouse, page, press, quick, stateOf, stop, stripOpen, tabId, tap, three, toStripOk, until, wait, filled, setup, CSS, SUBMITS, QUOTE, Drawn } from './fill-overlay';

const Y = 'Years of TypeScript';
const ready = async (more = {}) => {
  answerAs({ ...three, ...more });
  await filled(doc(AI3));
  await wait(900);
};
/** As `filled`, where no field is in the window yet, so no tag is drawn. */
const run = async (html: string) => {
  await load(html);
  await press();
  await until(entries, (e) => e.some((x) => x.state === 'ai') && e.every((x) => x.state !== 'writing'));
};
const value = (name = 'years') => page.inputValue(`[name=${name}]`);
const overlap = (a: Drawn, b: Drawn) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const tagOf = (label: string) => find((d) => d.k.startsWith('box:') && d.label.endsWith(label));
const heard = () => page.evaluate(() => {
  const w = window as unknown as { __on: number };
  w.__on = 0;
  addEventListener('pointerdown', (e) => !(e.target as Element).matches('[data-jh-tags]') && w.__on++, true);
});
const pagePresses = () => page.evaluate(() => (window as unknown as { __on: number }).__on);
/** Held for two seconds, as a key repeats. `afterEach` proves no submit. */
async function hold(key: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    await page.keyboard.down(key);
    await wait(33);
  }
  await page.keyboard.up(key);
  await wait(300);
}

describe('check and cross on a tag (real Chrome)', () => {
  setup();

  it('the check: one click, the tag says Checked and keeps the cursor, the page does not scroll', async () => {
    answerAs(three);
    await filled(doc(`<div style="height:500px"></div>${AI3}<div style="height:1500px"></div>`));
    // Part way down, so that a scroll either way would show.
    await page.evaluate(() => scrollTo(0, 300));
    await wait(900);
    for (const word of ['Looks right', 'Clear']) {
      const b = await quick(word, Y);
      expect(Math.min(b.w, b.h), word).toBeGreaterThanOrEqual(24);
    }
    await tap('Looks right', Y);
    await until(() => stateOf('Years'), (s) => s === 'checked');
    await find((d) => d.focused && d.label === `Checked: ${Y}`); // drawn a frame after the state says so
    expect([await value(), await stripOpen(), await page.evaluate(() => scrollY)]).toEqual(['7', false, 300]);
  });

  it('the cross, then Put back from the strip, by keyboard from the tag', async () => {
    await ready();
    await tap('Clear', Y);
    await until(() => value(), (v) => v === '');
    await find((d) => d.focused && d.label === `Cleared: ${Y}`);
    // Tag, toggle, strip, Put back.
    await page.keyboard.press('Tab');
    await wait(900);
    await page.keyboard.press('Enter');
    await until(stripOpen, (v) => v);
    await page.keyboard.press('Tab');
    expect((await find((d) => d.focused)).label).toBe(`Put back: ${Y}`);
    await wait(900);
    await page.keyboard.press('Enter');
    await until(() => value(), (v) => v === '7');
  });

  it('a cross 300 ms after the check, and a double click, act once and reach nothing of the page', async () => {
    await ready();
    const cross = await quick('Clear', Y);
    await heard();
    await tap('Looks right', Y);
    await wait(300);
    await mouse(cross);
    await wait(500);
    expect([await stateOf('Years'), await value(), await pagePresses()]).toEqual(['checked', '7', 0]);
    await wait(900);
    const ok = await quick('Looks right', 'Notice');
    await page.mouse.dblclick(ok.x + ok.w / 2, ok.y + ok.h / 2);
    await wait(400);
    expect([await stateOf('Notice'), await pagePresses(), await stripOpen()]).toEqual(['checked', 0, false]);
  });

  it('the tag check is taken with its own strip open', async () => {
    await ready({ [Y]: { ai: '7', quote: QUOTE } });
    await click('Written by AI', Y);
    await until(stripOpen, (v) => v);
    expect(overlap(await find((d) => d.cls === 'strip'), await tagOf(Y))).toBe(false);
    await tap('Looks right', Y);
    await until(() => stateOf('Years'), (s) => s === 'checked');
  });

  it('Enter held for two seconds after the app moved the cursor checks one and sends nothing', async () => {
    await ready();
    await content('next');
    await until(stripOpen, (v) => v);
    await toStripOk();
    await wait(900);
    await hold('Enter');
    expect([await stateOf('Years'), await stateOf('Notice'), await stop()]).toEqual(['checked', 'ai', 'ours']);
  });

  it('Space held after the last check does not untick its box: the cursor is on the tag', async () => {
    answerAs({ Stacks: { ai: 'Go' } });
    await load(doc('<fieldset><legend>Stacks</legend><label><input type="checkbox" name="stack" value="go">Go</label></fieldset>'));
    await press();
    await until(kinds, (k) => k.includes('Written by AI'));
    await content('next');
    await until(stripOpen, (v) => v);
    await toStripOk();
    await wait(900);
    // Held from the very press that checks: nothing is waited for between them.
    await page.keyboard.press('Space');
    await hold('Space');
    expect([await stateOf('Stacks'), await stop(), await page.isChecked('[name=stack]')]).toEqual(['checked', 'ours', true]);
  });

  it('words the page changes between the draw and the click are not approved: the strip asks', async () => {
    await ready();
    await page.evaluate(() => addEventListener('pointerdown', () => ((document.querySelector('[name=years]') as HTMLInputElement).value = '99'), { capture: true, once: true }));
    await tap('Looks right', Y);
    await until(stripOpen, (v) => v);
    expect(await stateOf('Years')).toBe('ai');
    await tap('Looks right', Y);
    await until(() => stateOf('Years'), (s) => s === 'checked');
  });

  it('after Stop the tags that are left still check', async () => {
    answerAs({ ...three, 'Why us': 'essay' as never });
    await load(doc(AI3));
    await press();
    await until(kinds, (k) => k.includes('Writing...') && k.includes('Written by AI'));
    await h.worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'fill-stop' }), tabId);
    await until(entries, (e) => e.every((x) => x.state !== 'writing'));
    await tap('Looks right', Y);
    await until(() => stateOf('Years'), (s) => s === 'checked');
  });

  it('a tag scrolled off screen comes back and checks', async () => {
    answerAs(three);
    await filled(doc(`<div style="height:400px"></div>${AI3}<div style="height:2000px"></div>`));
    await page.evaluate(() => scrollTo(0, 2000));
    await until(async () => (await drawn()).filter((d) => d.k.startsWith('tag-')).length, (n) => n === 0);
    await page.evaluate(() => scrollTo(0, 0));
    await tap('Looks right', Y);
    await until(() => stateOf('Years'), (s) => s === 'checked');
  });

  it('a press right after the page moved the field is said, not as covered, and checks nothing', async () => {
    answerAs(three);
    await filled(doc(`<div id="gap" style="height:100px"></div>${AI3}`));
    await wait(900);
    const was = await quick('Looks right', Y);
    await page.evaluate(() => (document.getElementById('gap')!.style.height = '160px'));
    await mouse(await until(() => quick('Looks right', Y), (d) => d.y > was.y + 40));
    await find((d) => d.cls === 'say' && d.text === 'The page just moved. Press again.');
    expect((await drawn()).filter((d) => d.data === 'Something covers this button.')).toEqual([]);
    expect(await stateOf('Years')).toBe('ai');
    await tap('Looks right', Y);
    await until(() => stateOf('Years'), (s) => s === 'checked');
  });

  it('two columns at 1280: the icon alone, its strip has both', async () => {
    await page.setViewportSize({ width: 1280, height: 900 });
    answerAs({ First: { ai: 'x' }, Second: { ai: 'y' } });
    const rows = Array.from({ length: 3 }, (_, i) => `<div style="display:flex;gap:16px">${input(`First ${i}`, `a${i}`)}${input(`Second ${i}`, `b${i}`)}</div>`).join('');
    await filled(doc(rows).replace('margin:0 0 34px', 'margin:0 0 6px'));
    await wait(900);
    const tight = (await drawn()).find((d) => d.cls === 'tag tight')!;
    const label = tight.label.replace('Written by AI: ', '');
    expect((await quick('Looks right', label)).w).toBe(0);
    // No tag lies on another: a click meant for one cannot act for the other.
    const tags = (await drawn()).filter((d) => (d.cls === 'tag' || d.cls === 'tag tight') && d.w > 0);
    for (const [i, a] of tags.entries()) for (const b of tags.slice(i + 1)) expect(overlap(a, b), `${a.label} on ${b.label}`).toBe(false);
    await mouse(await button('Written by AI', label));
    await until(stripOpen, (v) => v);
    for (const word of ['Looks right', 'Clear']) await button(word, label);
    await wait(900);
    await mouse(await button('Clear', label));
    await until(() => stateOf(label), (s) => s === 'cleared');
  });

  /** A field of 150 by 30 at this place, named for its question, with no words of the page beside it. */
  const at = (label: string, x: number, y: number, tag = 'input') =>
    `<${tag} name="${label}" aria-label="${label}" style="position:absolute;left:${x}px;top:${y}px;width:150px;height:30px;margin:0;padding:0">${tag === 'select' ? '<option value="">-</option><option>x</option></select>' : ''}`;
  const sheet = (inner: string) => `<!doctype html><meta charset="utf-8"><title>Apply</title>${SUBMITS}${inner}<input type="file" name="cv" aria-label="CV" style="position:absolute;left:8px;top:20px">`;

  it('a tag with no corner free is not drawn: gone to, the strip is off the field and no option has the cursor', async () => {
    await page.setViewportSize({ width: 800, height: 600 });
    answerAs({ First: { ai: 'x' }, Second: { ai: 'x' }, Third: { ai: 'x' } });
    await filled(
      sheet(`${at('First', 640, 420, 'select')}${at('Third', 640, 552, 'select')}${at('Second', 640, 486, 'select')}<button type="button" style="position:absolute;left:640px;top:584px;width:150px;height:14px">Send</button>`),
    );
    await wait(900);
    const gone = await find((d) => d.cls === 'tag tight off');
    const label = gone.label.replace('Written by AI: ', '');
    const id = (await entries()).find((e) => e.label === label)!.id;
    await h.worker.evaluate(({ t, id }) => chrome.tabs.sendMessage(t, { type: 'fill-do', what: 'go', id }), { t: tabId, id });
    const strip = await find((d) => d.cls === 'strip' && d.focused);
    const field = (await page.locator(`[name=${label}]`).boundingBox())!;
    expect(strip.y >= field.y + field.height || strip.y + strip.h <= field.y).toBe(true);
    expect(await stop()).toBe('ours');
  });

  it('three text answers checked by Enter, then Enter twice more: the form is not sent and its button not pressed', async () => {
    answerAs({ [Y]: { ai: '7' }, Notice: { ai: '2 weeks' }, City: { ai: 'Boston' } });
    await filled(doc(input(Y, 'years') + input('Notice', 'notice') + input('City', 'city')));
    await page.evaluate(() => document.querySelector('form button')!.addEventListener('click', () => document.body.setAttribute('data-clicked', '')));
    await content('next');
    for (let i = 0; i < 3; i++) {
      await until(stripOpen, (v) => v);
      await toStripOk();
      await wait(1_000);
      await page.keyboard.press('Enter');
    }
    for (let i = 0; i < 2; i++) {
      await wait(1_000);
      await page.keyboard.press('Enter');
    }
    await wait(500);
    // afterEach: no submit.
    expect((await entries()).filter((e) => e.state === 'checked')).toHaveLength(3);
    expect(await page.locator('body[data-clicked]').count()).toBe(0);
  });

  it('the last check, on the tag: the cursor stays on it', async () => {
    await ready();
    for (const label of [Y, 'Notice', 'Why us']) await tap('Looks right', label);
    await until(entries, (e) => e.filter((x) => x.state === 'checked').length === 3);
    // The tag is drawn a moment after the count.
    await find((d) => d.focused && d.label === 'Checked: Why us');
  });

  it('the check scrolled away under the cursor: Enter sends nothing, Tab goes on, and back in view it is the cursor’s again', async () => {
    answerAs(three);
    await filled(doc(`${AI3}<div style="height:2000px"></div>`));
    await page.focus('[name=years]');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    expect((await find((d) => d.focused)).label).toBe(`Looks right: ${Y}`);
    await page.evaluate(() => scrollTo(0, 2000));
    await wait(1_000);
    await page.keyboard.press('Enter');
    await wait(300);
    // afterEach: no submit.
    expect([await stop(), await stateOf('Years')]).toEqual(['body', 'ai']);
    await page.evaluate(() => scrollTo(0, 0));
    // On the tag as a whole, never back on the check: a Space meant to scroll would approve.
    await find((d) => d.focused && d.k.startsWith('box:'));
    await page.evaluate(() => scrollTo(0, 2000));
    await wait(1_000);
    for (let i = 0; i < 3 && (await stop()) === 'body'; i++) await page.keyboard.press('Tab');
    expect(await stop()).not.toBe('body');
  });

  it('Tab goes from the tag to the check, the cross, and on', async () => {
    await ready();
    await page.focus('[name=years]');
    const at: string[] = [];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Tab');
      at.push((await find((d) => d.focused)).label);
    }
    expect(at).toEqual([`Written by AI: ${Y}`, `Looks right: ${Y}`, `Clear: ${Y}`]);
    await page.keyboard.press('Tab');
    expect(await stop()).toBe('notice');
  });

  it('an essay’s tag is not under its own tall strip, and Read it approves nothing', async () => {
    const draft = 'Because of the engines, and the people who run them at night. '.repeat(120);
    await page.setViewportSize({ width: 1024, height: 600 });
    answerAs({ ...three, 'Why us': 'essay' as never });
    await load(doc(AI3));
    await press();
    await until(kinds, (k) => k.includes('Writing...'));
    answerAs({ ...three, 'Why us': { ai: draft } });
    await until(() => stateOf('Why us'), (s) => s === 'ai', 30_000);
    await page.locator('[name=why]').scrollIntoViewIfNeeded();
    await tap('Read it', 'Why us');
    await until(stripOpen, (v) => v);
    await wait(400);
    expect(overlap(await find((d) => d.cls === 'strip'), await tagOf('Why us'))).toBe(false);
    expect(await stateOf('Why us')).toBe('ai');
    await wait(900);
    await mouse(await button('Looks right', 'Why us'));
    await until(() => stateOf('Why us'), (s) => s === 'checked');
  });

  it('a long reason shown on hover leaves the field’s right edge in sight', async () => {
    const hint = '<p style="margin:2px 0 30px">Yearly, before tax, in the currency of the office you apply to.</p>';
    answerAs({ 'Salary expectations': { left: 'pay' } });
    await load(doc(`<label style="margin:0">Salary expectations<input name="pay" required></label>${hint}`));
    await press();
    await until(kinds, (k) => k.includes('Left for you'));
    const tag = await find((d) => d.cls === 'kind left');
    await mouse(tag);
    const why = await find((d) => d.cls === 'why tip' && d.w > 0);
    const field = (await page.locator('[name=pay]').boundingBox())!;
    expect(why.y >= field.y + field.height || why.y + why.h <= field.y).toBe(true);
  });

  const SELECT = '<label>Heard from<select name="heard"><option value="">Select...</option><option>A friend</option></select></label>';
  const NEXT: Record<string, { html: () => string; label: string; answer: string; chosen: () => Promise<unknown> }> = {
    'a select': { html: () => doc(input(Y, 'years') + SELECT), label: 'Heard from', answer: 'A friend', chosen: () => page.inputValue('[name=heard]') },
    'a custom dropdown': {
      html: () =>
        `<!doctype html><meta charset="utf-8">${CSS}${SUBMITS}` +
        ghPage(input(Y, 'years') + rsBox({ id: 'visa', label: 'Visa', options: ['Yes', 'No'] }), { form: (i) => `<form id="f">${i}<label>CV<input type="file" name="cv"></label><button>Submit application</button></form>` }),
      label: 'Visa',
      answer: 'No',
      chosen: () => page.locator('[class*=single-value]').textContent(),
    },
  };
  it.each([['a select', 'Enter'], ['a custom dropdown', 'Enter'], ['a custom dropdown', 'Space']] as const)(
    'on to %s: %s held leaves it unchecked and unchanged, the cursor on our own', async (kind, key) => {
      const next = NEXT[kind]!;
      answerAs({ [Y]: { ai: '7' }, [next.label]: { ai: next.answer } });
      await load(next.html());
      await press();
      await until(async () => [await stateOf('Years'), await stateOf(next.label)], (s) => s.every((x) => x === 'ai'));
      const before = await next.chosen();
      await content('next');
      await until(stripOpen, (v) => v);
      await toStripOk();
      await wait(900);
      // Space presses on release: one press checks, then the key is held on what comes next.
      if (key === 'Space') await page.keyboard.press(key);
      await hold(key);
      expect([await stateOf('Years'), await stateOf(next.label), await next.chosen(), await stop()]).toEqual(['checked', 'ai', before, 'ours']);
    });

  it('a double click on the cross clears once, puts nothing back and reaches nothing of the page', async () => {
    await ready();
    await heard();
    const cross = await quick('Clear', Y);
    await page.mouse.dblclick(cross.x + cross.w / 2, cross.y + cross.h / 2);
    await wait(900);
    expect([await stateOf('Years'), await value(), await pagePresses()]).toEqual(['cleared', '', 0]);
  });

  it('an answer in doubt has a check and no cross', async () => {
    await ready();
    // There before the doubt, so that its absence after says something.
    await quick('Clear', 'Why us');
    await page.mouse.click(5, 300);
    await page.evaluate(() => {
      const why = document.querySelector('[name=why]') as HTMLTextAreaElement;
      why.value = 'ENGINES.';
      why.className = 'x';
    });
    await wait(1_500);
    await quick('Looks right', 'Why us');
    expect((await drawn()).map((d) => d.label)).not.toContain('Clear: Why us');
  });

  it('low in the window the strip stands above its field, off its tag, and checks', async () => {
    answerAs({ [Y]: { ai: '7', quote: QUOTE } });
    await run(doc(`<div style="height:900px"></div>${input(Y, 'years')}<div style="height:900px"></div>`));
    await page.evaluate(() => scrollTo(0, document.querySelector('[name=years]')!.getBoundingClientRect().bottom + scrollY - innerHeight + 8));
    await wait(900);
    await click('Written by AI', Y);
    const [strip, field] = [await find((d) => d.cls === 'strip'), (await page.locator('[name=years]').boundingBox())!];
    expect(strip.y + strip.h).toBeLessThanOrEqual(field.y);
    expect(overlap(strip, await tagOf(Y))).toBe(false);
    await wait(900);
    await mouse(await button('Looks right', Y));
    await until(() => stateOf('Years'), (s) => s === 'checked');
  });

  it('Space on the tag or on the strip as a whole does not scroll the page', async () => {
    answerAs(three);
    await filled(doc(`${AI3}<div style="height:2000px"></div>`));
    await wait(900);
    await tap('Looks right', Y);
    await until(() => stateOf('Years'), (s) => s === 'checked');
    await find((d) => d.focused && d.k.startsWith('box:'));
    await page.keyboard.press('Space');
    await wait(500);
    expect(await page.evaluate(() => scrollY)).toBe(0);
    // On from Notice's strip to the text area: its strip holds the cursor.
    await content('next');
    await until(stripOpen, (v) => v);
    await toStripOk();
    await wait(900);
    await page.keyboard.press('Enter');
    await find((d) => d.cls === 'strip' && d.focused);
    const y = await page.evaluate(() => scrollY);
    await wait(900);
    await page.keyboard.press('Space');
    await wait(500);
    expect(await page.evaluate(() => scrollY)).toBe(y);
  });

  it('on a page that scrolls smoothly the cursor still ends on the next question’s strip', async () => {
    answerAs({ 'Heard from': { ai: 'A friend' } });
    await run(doc(`<style>html{scroll-behavior:smooth}</style><div style="height:3000px"></div>${SELECT}`).replace('</form>', '<div style="height:900px"></div></form>'));
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    await content('next');
    await find((d) => d.cls === 'strip' && d.focused);
  });
});
