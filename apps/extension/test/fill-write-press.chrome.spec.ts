// A press or a late move during a write: nothing of ours is sent.
import { describe, expect, it } from 'vitest';
import { wait, NAME_EMAIL, page, open, TEXT32, PRESS, SEND, SENT, sent, SLOW_SEND, TA, LATER, MICROTASK, TIMER, setup } from './fill-write';

describe('writing into a page (real Chrome)', () => {
  setup();

  describe('a press, a late move and an answer given with the mouse (review of fix 2)', () => {
    it.each<[string, string[]]>([
      ['its list never comes', ['Rome']],
      ['there is no list at all', []],
    ])('Submit with a 1.5 s check while a typeahead waits and %s: nothing we typed is sent (R1)', async (_case, opts) => {
      const w = await open(`<form>${NAME_EMAIL}${TA(opts, 100)}${SEND}</form>${SENT}${SLOW_SEND}`);
      await w.run('globalThis.x = put("City", "Paris"); 0');
      await wait(400);
      expect(await page.inputValue('#c')).toBe('Paris');
      await page.click('#send');
      await wait(1_900);
      expect(await sent()).toEqual([expect.objectContaining({ city: '' })]);
      expect(await w.run('x')).toBe('busy');
    });

    it.each([20, 100, 200])('their Submit with a %s ms check, on a page busy 50 ms on input, while a typeahead waits: sent once, without our text (O2)', async (check) => {
      const busy = 'for (const end = performance.now() + 50; performance.now() < end; )';
      const w = await open(
        `<form>${NAME_EMAIL}${TA(['Rome'], 100, busy)}${SEND}</form>${SENT}<script>document.getElementById('send').onclick = (e) => setTimeout(() => e.target.form.requestSubmit(), ${check})</script>`,
      );
      await w.run('globalThis.x = put("City", "Paris"); 0');
      await wait(400);
      expect(await page.inputValue('#c')).toBe('Paris');
      await page.click('#send');
      await wait(600);
      expect(await sent()).toEqual([expect.objectContaining({ city: '' })]);
      expect(await w.run('x')).toBe('busy');
    });

    it.each([
      ['a microtask', MICROTASK, 150, 80],
      ['a 0 ms timer', TIMER, 150, 80],
      // Human speed: the write starts 40 ms after a key, which the old window of 50 ms took for the key's own move.
      ['a microtask', MICROTASK, 80, 40],
      ['a 0 ms timer', TIMER, 80, 40],
    ])('32 characters typed while the page moves focus in %s: all in their field (R2)', async (_when, move, delay, after) => {
      const w = await open(
        `<form>${NAME_EMAIL}<label>Pick<input id="p"></label><label>Other<input id="o"></label></form><script>document.getElementById('p').oninput = () => { window.__moved = true; const o = document.getElementById('o'); ${move} }</script>`,
      );
      await page.focus('[name=name]');
      // The write starts between two keys, more than 10 ms after the last: a key just before it leaves the page's move.
      await w.run(`globalThis.x = new Promise((r) => addEventListener("keydown", () => setTimeout(r, ${after}), { capture: true, once: true })).then(() => put("Pick", "a")); 0`);
      await page.keyboard.type(TEXT32, { delay });
      expect(await w.run('x')).toBe('ok');
      expect(await page.evaluate(() => (window as unknown as { __moved: boolean }).__moved)).toBe(true);
      expect([await page.inputValue('[name=name]'), await page.inputValue('#o')]).toEqual([TEXT32, '']);
    });

    it.each(['microtask', 'timer'] as const)('“Yes” pressed during a text write, the page sends on change from a %s: 0 sent (R3)', async (when) => {
      const w = await open(
        `<form>${NAME_EMAIL}<label id="l">Pick<input id="p" name="p"></label>${PRESS}</form>${SENT}<script>document.getElementById('p').addEventListener('change', (e) => { const f = e.target.form; ${LATER[when]} })</script>`,
      );
      await w.run('globalThis.x = put("Pick", "a"); 0');
      await wait(130);
      await page.click('#yes');
      // The question is renamed: the write is put back.
      await page.evaluate(() => (document.getElementById('l')!.firstChild!.textContent = 'Other'));
      expect(await w.run('x')).toBe('gone');
      await wait(200);
      expect(await page.inputValue('#p')).toBe('');
      expect(await sent()).toEqual([]);
    });

    it.each(['microtask', 'timer'] as const)('“Yes” pressed during a typeahead write, the page sends on input from a %s: 0 sent (R3)', async (when) => {
      const w = await open(`<form>${NAME_EMAIL}${TA(['Paris'], 900, LATER[when])}${PRESS}</form>${SENT}`);
      await w.run('globalThis.x = put("City", "Paris"); 0');
      await wait(400);
      await page.click('#yes');
      expect(await w.run('x')).toBe('busy');
      await wait(200);
      expect(await page.inputValue('#c')).toBe('');
      expect(await sent()).toEqual([]);
    });
  });
});
