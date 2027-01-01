// The fill's bar and its list (ui-spec states, I8, I9): the counts, the keyboard, and what it never lies on.
import { describe, expect, it } from 'vitest';
import { wait, until, doc, FORM, h, app, page, tabId, drawn, by, words, sum, click, focused, shot, notOnBody, filled, overlaps, everywhere, setup } from './fill-bar';

describe('the fill bar (real Chrome)', () => {
  setup();

  it('filled: the counts, Next to check, the list, and no answer in the top frame', async () => {
    await filled();
    await sum('2 to check, 2 left for you');
    expect((await words()).join('|')).not.toContain('Ada');
    await everywhere('filled');
    await click('list');
    await by('rows');
    const rows = (await drawn()).filter((d) => d.k.startsWith('go:') && !d.hidden);
    expect(rows.map((d) => d.label)).toEqual([
      'Years of TypeScript: Written by AI', 'Why us: Written by AI', 'Salary expectations: Pay is never guessed',
      'A very long label that goes on and on about what the company would like to hear from you, at length: Not in your details',
    ]);
    // One line each, whatever the page wrote.
    expect(Math.max(...rows.map((d) => d.h))).toBeLessThan(40);
    expect((await drawn()).map((d) => d.text + d.data + d.label).join('|')).not.toContain('Ada Lovelace');
    await everywhere('list');
    await click(rows[1].k);
    // A text area: the cursor waits on its strip, one of ours.
    await until(() => page.evaluate(() => !!document.activeElement?.matches('[data-jh-tags]')), (v) => v);
    await click('next');
    await until(focused, (n) => n === 'pay');
  });

  it('a row’s Enter does not go on into the field', async () => {
    await filled();
    await click('list');
    const rows = (await drawn()).filter((d) => d.k.startsWith('go:'));
    await wait(900);
    await click(rows[1].k);
    await until(() => page.evaluate(() => !!document.activeElement?.matches('[data-jh-tags]')), (v) => v);
    await page.keyboard.press('Enter');
    expect(await page.inputValue('[name=why]')).toBe('Because of the engines.');
  });

  // holdEnter is shared with the tags: a second Enter, held, is kept from the form as long as it is held.
  it.each([['Next to check', 'next', 150], ['Next to check', 'next', 600], ['a list row', 'go', 150], ['a list row', 'go', 600]] as const)(
    'Enter on %s, then a second one %s %i ms later held for a second, sends nothing', async (_n, which, gap) => {
      // Every required field answered: with one empty, the browser would refuse to send and the row could not fail.
      app.state.answers['Salary expectations'] = '1';
      app.state.answers['A very long label that goes on and on about what the company would like to hear from you, at length'] = 'x';
      await filled();
      // The mouse brings the cursor into the bar, and List opens; the keyboard goes on from there.
      await click('list');
      await by('rows');
      for (let i = 0; i < 8; i++) {
        const at = (await drawn()).find((d) => d.focused)?.k ?? '';
        if (at === 'next' && which === 'next') break;
        if (at.startsWith('go:') && which === 'go') break;
        await page.keyboard.press('Tab');
      }
      await wait(900);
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
      // afterEach: no submit. And the cursor did get to the answer: on ours (the tags' host), not in its text box.
      expect(await focused()).toBe('span');
    });

  it('the first Escape closes what was opened last', async () => {
    await filled();
    await click('list');
    await by('rows');
    await page.keyboard.press('Escape');
    await until(drawn, (all) => !all.some((d) => d.k === 'rows'));
    await notOnBody();
  });

  it('minimised stays for the run, and Show opens it again', async () => {
    await filled();
    await click('min');
    const show = await by('show');
    expect(show.label).toBe('Job hunt: 2 to check, 2 left for you. Show');
    expect(show.focused).toBe(true);
    await everywhere('minimised');
    await page.fill('[name=pay]', '1');
    await wait(1_000);
    await by('show');
    await click('show');
    await by('sum');
    await notOnBody();
  });

  it('never lies on the focused field or on Submit', async () => {
    // One run: a second press would read the form again, and put the scroll back after us.
    await filled();
    for (const [w, ht] of [[1440, 900], [1280, 800], [1024, 640], [800, 600]] as const) {
      await page.setViewportSize({ width: w, height: ht });
      for (const selector of ['[name=pay]', '[name=nick]', '#send']) {
        await page.focus(selector);
        await page.locator(selector).evaluate((el) => el.scrollIntoView({ block: 'end' }));
        await wait(400);
        const box = (await page.locator(selector).boundingBox())!;
        const bar = await by('bar');
        expect(overlaps(box, bar), `${w}x${ht} ${selector} ${JSON.stringify([box, bar.cls, bar.y, bar.h, await focused()])}`).toBe(false);
      }
      await page.evaluate(() => scrollTo(0, 0));
    }
  });

  it('never lies on the button that sends the form, wherever the cursor is', async () => {
    await filled();
    for (const [w, ht] of [[1024, 640], [800, 600]] as const) {
      await page.setViewportSize({ width: w, height: ht });
      await page.evaluate(() => {
        (document.querySelector('[name=name]') as HTMLElement).focus({ preventScroll: true });
        scrollTo(0, document.body.scrollHeight);
      });
      await wait(500);
      const box = (await page.locator('#send').boundingBox())!;
      const bar = await by('bar');
      expect(overlaps(box, bar), `${w}x${ht} ${JSON.stringify([box, bar.y, bar.h])}`).toBe(false);
    }
  });

  it('a tag opened after the bar does not come to lie on it', async () => {
    await page.setViewportSize({ width: 800, height: 600 });
    // Room above, so that the field can be brought down to the bar.
    await filled(doc(`<div style="height:600px"></div>${FORM}`));
    // The tag under this field, by the field's right end, into the bar's place.
    const bar = await by('bar');
    await page.evaluate((top) => scrollBy(0, document.querySelector('[name=years]')!.getBoundingClientRect().bottom - top - 10), bar.y);
    await wait(600);
    const tag = () =>
      h.worker.evaluate(async (id) => {
        const [r] = await chrome.scripting.executeScript({
          target: { tabId: id },
          func: () => {
            const dom = (chrome as unknown as { dom: { openOrClosedShadowRoot: (el: Element) => ShadowRoot } }).dom;
            const root = dom.openOrClosedShadowRoot(document.querySelector<HTMLElement>('[data-jh-tags]')!);
            const el = [...root.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Written by AI: Years'));
            const b = el!.getBoundingClientRect();
            return { x: b.x, y: b.y, w: b.width, h: b.height, label: el!.getAttribute('aria-label')! };
          },
        });
        return r.result!;
      }, tabId);
    // Renamed by the page: the tag is built, and opened, anew.
    await page.evaluate(() => (document.querySelector('[name=years]')!.parentElement!.firstChild as ChildNode).replaceWith('Years with TypeScript'));
    const at = await until(tag, (t) => t.label.endsWith('Years with TypeScript'));
    await wait(400);
    const now = await by('bar');
    const [x, y] = [Math.max(at.x, now.x) + 4, Math.max(at.y, now.y) + 4];
    expect([x < Math.min(at.x + at.w, now.x + now.w), y < Math.min(at.y + at.h, now.y + now.h)], JSON.stringify([at, now.x, now.y, now.w, now.h])).toEqual([true, true]);
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.getAttributeNames().join(), [x, y])).toBe('data-jh-corner');
  });

  it('a dialog of the page’s own: the bar is not drawn over it, and comes back', async () => {
    await filled();
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<dialog><p>Terms</p></dialog>');
      document.querySelector('dialog')!.showModal();
    });
    await until(drawn, (all) => all[0]?.hidden === true);
    await shot(`dialog`);
    await page.evaluate(() => document.querySelector('dialog')!.close());
    await by('sum');
  });
});
