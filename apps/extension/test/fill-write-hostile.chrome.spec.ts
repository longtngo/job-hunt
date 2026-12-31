// Writing into hostile pages.
import { describe, expect, it } from 'vitest';
import { ghPage, rsBox } from './fixtures/forms/api-fixtures';
import { wait, NAME_EMAIL, DOC, world, q, h, page, writer, open, boxes, TEXT32, CANADA, PLACEMENT, painted, active, SENDS, submits, clickPill, LOGGED, log, FILLING, setup } from './fill-write';

describe('writing into a page (real Chrome)', () => {
  setup();

  describe('hostile pages (review of Task 8)', () => {
    it.each([['number', '12e', '"5"'], ['date', '1225', '"2027-01-31"']])('a half-typed %s is not empty', async (type, keys, value) => {
      const w = await open(`<form>${NAME_EMAIL}<label>Pick<input type="${type}" id="p"></label></form>`);
      await page.focus('#p');
      await page.keyboard.type(keys, { delay: 60 });
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      expect(await page.evaluate(() => (document.getElementById('p') as HTMLInputElement).validity.badInput)).toBe(true);
      expect(await w.run(`put("Pick", ${value})`)).toBe('busy');
      expect(await page.evaluate(() => (document.getElementById('p') as HTMLInputElement).validity.badInput)).toBe(true);
    });

    it.each([['number', '5 years'], ['date', '31/12/2026']])('a wrong format for a %s is refused', async (type, value) => {
      const w = await open(`<form>${NAME_EMAIL}<label>Pick<input type="${type}" id="p"></label></form>`);
      expect(await w.run(`put("Pick", ${q(value)})`)).toBe('refused');
      expect(await page.inputValue('#p')).toBe('');
    });

    it.each<[string, string, string]>([
      ['text', '<label>Pick<input id="p"></label>', 'put("Pick","a")'],
      ['select', '<label>Pick<select id="p"><option value="">-</option><option>a</option></select></label>', 'put("Pick","a")'],
      ['radio', '<fieldset><legend>Pick</legend><label><input type="radio" id="p" name="p">a</label></fieldset>', 'put("Pick","a")'],
      ['file', '<label>Pick<input type="file" id="p"></label>', 'file("Pick")'],
    ])('a change handler of a %s that sends the form: nothing is sent', async (_kind, html, call) => {
      const w = await open(SENDS(html));
      expect(await w.run(call)).toBe('ok');
      expect(await submits()).toBe(0);
    });

    it.each(['click', 'Enter', 'Space'])('the user’s own %s on a button lets the submit through', async (how) => {
      const w = await open(SENDS('<label>Pick<input id="p"></label>'));
      if (how === 'click') await page.click('#other');
      else {
        await page.focus('#other');
        await page.keyboard.press(how);
      }
      await page.evaluate(() => ((window as unknown as { __submits: number }).__submits = 0));
      // Held: nothing is written, and the page's own submit is theirs.
      expect(await w.run('put("Pick","a")')).toBe('busy');
      await page.evaluate(() => document.querySelector('form')!.requestSubmit());
      expect(await submits()).toBe(1);
    });

    it.each(['a press on our own pill', 'Space in a textarea', 'a click on plain text', 'a click on a radio'])(
      'no sign of sending: %s, then a write sends nothing (N2, N3)',
      async (what) => {
        const w = await open(
          `${SENDS('<label>Pick<input id="p"></label><label>Why<textarea id="why"></textarea></label><label><input type="radio" id="r">r</label><button type="button">Submit application</button>')}<p id="txt">text</p><style>body{min-height:100vh}</style>`,
        );
        if (what.endsWith('pill')) {
          await wait(2_500);
          await clickPill();
        } else if (what.startsWith('Space')) {
          await page.focus('#why');
          await page.keyboard.type('I am', { delay: 80 });
        } else await page.click(what.endsWith('radio') ? '#r' : '#txt');
        await wait(150);
        await page.evaluate(() => {
          (document.activeElement as HTMLElement).blur();
          (window as unknown as { __submits: number }).__submits = 0;
        });
        expect(await w.run('put("Pick","a")')).toBe('ok');
        expect(await submits()).toBe(0);
      },
    );

    it('their button validates for 1.5 s while a fill runs: sent once, nothing written in between (N4)', async () => {
      const w = await open(LOGGED('setTimeout(() => e.target.form.requestSubmit(), 1500)'));
      await w.run(FILLING);
      await wait(700);
      await page.click('#send');
      await wait(1_900);
      await w.run('go = false; 0');
      const seen = await log();
      expect(seen.filter((x) => x === 'submit')).toHaveLength(1);
      expect(seen.slice(seen.indexOf('press'), seen.indexOf('submit'))).toEqual(['press']);
      expect(seen.indexOf('write')).toBeLessThan(seen.indexOf('press'));
    });

    it('nothing was sent: writes go on after 5 s, and send nothing (N4)', async () => {
      const w = await open(LOGGED(''));
      await page.click('#send');
      await wait(1_500);
      expect(await w.run('put("Pick","a")')).toBe('busy');
      await wait(4_000);
      expect(await w.run('put("Pick","a")')).toBe('ok');
      expect(await log()).toEqual(['press', 'write']);
    });

    it('six one-character boxes that move the cursor on keep their character while others are written (N1)', async () => {
      const w = await open(
        `<form>${NAME_EMAIL}${[1, 2, 3, 4, 5, 6].map((i) => `<input class="d" id="d${i}" maxlength="1" aria-label="Digit ${i}">`).join('')}${Array.from({ length: 8 }, (_, i) => `<label>Q${i}<input></label>`).join('')}</form>` +
          `<script>const d = [...document.querySelectorAll('.d')]; d.forEach((e, i) => e.addEventListener('input', () => d[i + 1] && d[i + 1].focus()))</script>`,
      );
      await page.focus('#d1');
      await w.run('globalThis.filling = (async () => { const out = []; for (let i = 0; i < 8; i++) out.push(await put("Q" + i, "x")); return out; })(); 0');
      await wait(40);
      await page.keyboard.type('123456', { delay: 150 });
      expect(await w.run('filling')).toEqual(Array(8).fill('ok'));
      expect(await page.evaluate(() => [...document.querySelectorAll<HTMLInputElement>('.d')].map((e) => e.value).join('|'))).toBe('1|2|3|4|5|6');
    });

    it('a page where Enter moves from name to email, while another field is written (N1)', async () => {
      const w = await open(
        `<form onsubmit="return false">${NAME_EMAIL}<label>Q<input></label></form><script>document.querySelector('[name=name]').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); document.querySelector('[name=email]').focus() } }</script>`,
      );
      await page.focus('[name=name]');
      await w.run('globalThis.q = put("Q", "x"); 0');
      await page.keyboard.type('Al');
      await page.keyboard.press('Enter');
      await wait(500);
      await page.keyboard.type('b@c.d');
      await w.run('q');
      expect([await page.inputValue('[name=name]'), await page.inputValue('[name=email]')]).toEqual(['Al', 'b@c.d']);
    });

    it('a menu that scrolls the page to itself: no other position is painted', async () => {
      const w = await open(`<form><div style="height:600px"></div>${NAME_EMAIL}${ghPage(rsBox(CANADA), { form: (i) => i })}</form>${PLACEMENT}`);
      expect(await w.run('put("Country","Canada")')).toBe('ok');
      await wait(300);
      expect(await painted()).toEqual([0]);
    });

    it('a wheel while a box is picked: the position is the user’s', async () => {
      const w = await open(`${boxes(CANADA)}<div style="height:3000px"></div>`);
      await w.run('globalThis.l = put("Country", "Canada"); 0');
      await wait(120);
      await page.mouse.move(500, 600);
      await page.mouse.wheel(0, 400);
      await w.run('l');
      await wait(300);
      expect(await page.evaluate(() => scrollY)).toBeGreaterThan(300);
    });

    it('a dialog that closes on Escape stays open', async () => {
      const w = await open(
        `<div role="dialog">${boxes(CANADA)}</div><script>document.addEventListener('keydown', (e) => e.key === 'Escape' && document.querySelector('[role=dialog]').remove(), true)</script>`,
      );
      expect(await w.run('put("Country", "Canada")')).toBe('ok');
      expect(await page.locator('[role=dialog]').count()).toBe(1);
      expect(await page.locator('.select__menu').count()).toBe(0);
    });

    it('a frame opens a menu only when the page around it is quiet', async () => {
      const child = await h.serveFixture(DOC + boxes(CANADA));
      await page.goto(await h.serveFixture(`${DOC}<input id="top"><iframe src="${child}" style="width:600px;height:400px"></iframe>`), { waitUntil: 'load' });
      const w = await world(page, writer, true);
      await page.focus('#top');
      // Told nothing about the page around: not quiet, however long it waits. Stopped, so that the control need not wait a minute's turn.
      await w.run('globalThis.stop = new AbortController(); globalThis.l = jhW.writeField(at("Country"), { id: "x", required: false, state: "fill", value: "Canada", from: "details" }, undefined, stop.signal); 0');
      await page.keyboard.type(TEXT32, { delay: 60 });
      expect(await page.inputValue('#top')).toBe(TEXT32);
      expect(await page.frames()[1].locator('#c').getAttribute('data-opens')).toBeNull();
      expect(await w.run('stop.abort(); l')).toBe('busy');
      // Told that it is quiet, the same box in the same frame is picked.
      expect(await w.run('jhW.writeField(at("Country"), { id: "x", required: false, state: "fill", value: "Canada", from: "details" }, async () => true)')).toBe('ok');
    });

    it.each<[string, string, string]>([
      ['a text field', '<label>Pick<input id="p"></label>', 'oninput'],
      ['a text field in its change handler', '<label>Pick<input id="p"></label>', 'onchange'],
      ['a select', '<label>Pick<select id="p"><option value="">-</option><option>a</option></select></label>', 'oninput'],
    ])('typing at human speed while %s that moves the focus is written: every character stays put', async (_kind, html, on) => {
      const w = await open(`<form>${NAME_EMAIL}${html}<label>Other<input id="o"></label></form><script>document.getElementById('p').${on} = () => document.getElementById('o').focus()</script>`);
      await page.focus('[name=name]');
      const typed = page.keyboard.type(TEXT32, { delay: 80 });
      await wait(600);
      expect(await w.run('put("Pick","a")')).toBe('ok');
      await typed;
      expect(await page.inputValue('[name=name]')).toBe(TEXT32);
      expect(await page.inputValue('#o')).toBe('');
      expect(await active()).toBe('name');
    });

    it('typing at human speed while each plain kind is written', async () => {
      const w = await open(
        `<form>${NAME_EMAIL}<label>T<input></label><label>S<select><option value="">-</option><option>a</option></select></label><fieldset><legend>R</legend><label><input type="radio" name="r">a</label></fieldset><label>F<input type="file"></label><div style="height:2000px"></div><label>B<textarea></textarea></label></form>`,
      );
      await page.focus('[name=name]');
      const typed = page.keyboard.type(TEXT32, { delay: 80 });
      for (const call of ['put("T","x")', 'put("S","a")', 'put("R","a")', 'file("F")', 'put("B","x")']) expect(await w.run(call)).toBe('ok');
      await typed;
      expect(await page.inputValue('[name=name]')).toBe(TEXT32);
    });

    it('filtered to nothing: not written', async () => {
      const w = await open(`<style>#p{filter:opacity(0)}</style><form>${NAME_EMAIL}<label>Pick<input id="p"></label></form>`);
      expect(await w.run('put("Pick","a")')).not.toBe('ok');
      expect(await page.inputValue('#p')).toBe('');
    });
  });
});
