// An answer the person gives during a write stays theirs.
import { describe, expect, it } from 'vitest';
import { wait, NAME_EMAIL, page, open, PRESS, SEND, SENT, sent, SLOW_SEND, TA, SELF, clickDuringWrite, setup } from './fill-write';

describe('writing into a page (real Chrome)', () => {
  setup();

  describe('a press, a late move and an answer given with the mouse (review of fix 2)', () => {
    it('their own file, picked while our upload is pending, stays and is sent', async () => {
      const w = await open(
        `<form>${NAME_EMAIL}<label>CV<input type="file" id="f" name="cv"></label>${SEND}</form>${SENT}${SLOW_SEND}<script>const f = document.getElementById('f'); f.addEventListener('change', () => (f.value = ''), { once: true })</script>`,
      );
      await w.run('globalThis.x = file("CV"); 0');
      await wait(700);
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#f')]);
      await chooser.setFiles({ name: 'mine.pdf', mimeType: 'application/pdf', buffer: Buffer.from('x') });
      // Past the upload's 10 s: the writer gives up then.
      expect(await w.run('x')).toBe('busy');
      await page.click('#send');
      await wait(1_900);
      expect(await sent()).toEqual([expect.objectContaining({ cv: 'mine.pdf' })]);
    }, 30_000);

    it.each([
      [50, 20],
      [200, 80],
    ])('“Yes” clicked while our write runs, the page busy %s ms and sending from a 0 ms timer: 0 sent (F1)', async (busy, lead) => {
      const w = await open(SELF(busy, PRESS));
      const got: number[] = [];
      for (let i = 0; i < 10; i++) got.push(await clickDuringWrite(w, '#yes', lead));
      expect(got).toEqual(Array(10).fill(0));
    }, 60_000);

    it.each([
      ['a submit button', ''],
      ['a handler that waits for two promises', '(async () => { await 0; await 0; f.requestSubmit() })()'],
      ['a handler with a 0 ms timer', 'setTimeout(() => f.requestSubmit(), 0)'],
    ])('their own Submit clicked in that window, by %s: sent (F1)', async (_how, js) => {
      const btn = js ? `<button type="button" id="go" onclick="const f = this.form; ${js}">Go</button>` : '<button id="go">Go</button>';
      const w = await open(SELF(200, btn));
      await page.evaluate(() => ((window as unknown as { __auto: boolean }).__auto = false));
      const got: number[] = [];
      for (let i = 0; i < 6; i++) got.push(await clickDuringWrite(w, '#go', 80));
      expect(got).toEqual(Array(6).fill(1));
    }, 60_000);

    it('a click into a typeahead box we are waiting in changes nothing: our text is taken out (N1)', async () => {
      const w = await open(`<form>${NAME_EMAIL}${TA(['Rome'], 100)}</form>`);
      await w.run('globalThis.x = put("City", "Paris"); 0');
      await wait(500);
      await page.click('#c');
      expect(await w.run('x')).toBe('refused');
      expect(await page.inputValue('#c')).toBe('');
    });

    it.each(['queueMicrotask(go)', 'setTimeout(go, 0)'])('the page redraws the focused box by %s: the cursor and the typing stay (N2)', async (how) => {
      const w = await open(
        `<form>${NAME_EMAIL}<label>Pick<input id="p"></label></form><script>document.getElementById('p').oninput = () => { const go = () => { const o = document.querySelector('[name=name]'); const n = o.cloneNode(); n.value = o.value; o.replaceWith(n); n.focus(); n.setSelectionRange(99, 99) }; ${how} }</script>`,
      );
      await page.focus('[name=name]');
      await page.keyboard.type('abc');
      await wait(200);
      expect(await w.run('put("Pick", "a")')).toBe('ok');
      await page.keyboard.type('def');
      expect(await page.inputValue('[name=name]')).toBe('abcdef');
    });

    it('their file, put in by the page’s drop zone while our upload is pending, stays (N3)', async () => {
      const w = await open(
        `<form>${NAME_EMAIL}<label>CV<input type="file" id="f" name="cv"></label></form><script>const f = document.getElementById('f'); f.addEventListener('change', () => (f.value = ''), { once: true })</script>`,
      );
      await w.run('globalThis.x = file("CV"); 0');
      await wait(700);
      // As a drop zone does it: by script, with no event a browser would trust.
      await page.evaluate(() => {
        const d = new DataTransfer();
        d.items.add(new File(['x'], 'mine.pdf'));
        (document.getElementById('f') as HTMLInputElement).files = d.files;
      });
      expect(await w.run('x')).toBe('refused');
      expect(await page.evaluate(() => [...(document.getElementById('f') as HTMLInputElement).files!].map((x) => x.name))).toEqual(['mine.pdf']);
    }, 30_000);

    // el.click() makes Chrome raise a trusted input and change: they are ours, and must not look like an answer of theirs.
    it('a radio our click chose is still put back when the page renames the question', async () => {
      const w = await open(
        `<form>${NAME_EMAIL}<fieldset><legend id="l">Pick</legend><label><input type="radio" id="ra" name="r" value="a">a</label><label><input type="radio" name="r" value="b">b</label></fieldset></form><script>document.getElementById('ra').onchange = () => (document.getElementById('l').textContent = 'Other')</script>`,
      );
      expect(await w.run('put("Pick", "a")')).toBe('gone');
      expect(await page.isChecked('#ra')).toBe(false);
    });

    it('their radio choice 100 ms after ours stays', async () => {
      const w = await open(
        `<form>${NAME_EMAIL}<fieldset><legend>Pick</legend><label><input type="radio" id="ra" name="r" value="a">a</label><label><input type="radio" id="rb" name="r" value="b">b</label></fieldset>${SEND}</form>${SENT}${SLOW_SEND}`,
      );
      await w.run('globalThis.x = put("Pick", "a"); 0');
      await wait(100);
      await page.click('#rb');
      await page.click('#send');
      await wait(1_900);
      expect(await w.run('x')).toBe('busy');
      expect(await sent()).toEqual([expect.objectContaining({ r: 'b' })]);
    });
  });
});
