// @vitest-environment jsdom
// The engine over the real writer: what the person picks while an Undo or a Put back waits, and lists shown late. See test/write-engine.ts.
import type { Field } from '@jh/shared/form-scan';
import { typeahead } from '../../test/fixtures/forms/api-fixtures';
import { describe, expect, it, onTestFinished } from 'vitest';
import { gave, noteInput, readFields, touched, writeField } from './write';
import { counts } from './engine';
import { keyIn, press, $, target, fill, NAME_EMAIL, mouse, load } from '../../test/write-jsdom';
import { REQ, VALUES, run, name, leave, shows, boxes, real, COLOURS, filled, pick, shownLate, setup } from '../../test/write-engine';

describe('the engine over the real writer (review of 9a)', () => {
  setup();

  it.each([
    ['with no act of theirs is taken out', false, '', 'cleared'],
    ['after they pass through the box stays, to check', true, 'Canada, North America', 'ai'],
  ])('N3 (round 4): a choice the page shows in other words %s', async (_what, passed, left, state) => {
    const w = await filled();
    const value = target('Country').el.closest('.select__control')!.querySelector('.select__single-value')!;
    value.textContent = 'Canada, North America';
    if (passed) {
      noteInput({ isTrusted: true, type: 'keydown', key: 'Tab', composedPath: () => [target('Country').el] });
      w.engine.blur(target('Country').el.getAttribute('data-jh-f')!);
    }
    void w.engine.undo();
    await run(20_000);
    expect([shows('Country'), w.states()['Country']]).toEqual([left, state]);
  });

  it.each([0, 100, 600])('N1: Undo of three dropdowns, then their own pick in the last %s ms later stays', async (ms) => {
    const w = await filled();
    void w.engine.undo();
    await run(ms);
    await pick('Colour', 'Canada');
    await run(20_000);
    expect(COLOURS.map(shows)).toEqual(['', '', 'Canada']);
  });

  it('N1: Undo waits for the cursor in a text field: their pick in the meantime stays', async () => {
    const w = await filled();
    void w.engine.undo();
    await run(50);
    name().focus();
    await run(5_000);
    await pick('Colour', 'Canada');
    await run(3_000);
    leave();
    await run(20_000);
    expect(shows('Colour')).toBe('Canada');
  });

  it('N1: Clear pressed twice, then their pick, stays', async () => {
    const w = await filled();
    const id = readFields().find((f) => f.label.startsWith('Colour'))!.id;
    void w.engine.clear(id);
    void w.engine.clear(id);
    for (let t = 0; shows('Colour') && t < 3_000; t += 20) await run(20);
    await pick('Colour', 'Canada');
    await run(20_000);
    expect(shows('Colour')).toBe('Canada');
  });

  it('N2 (round 4): an option that a list picks as the mouse goes down is theirs', async () => {
    load(`<div role="combobox" id="c" aria-controls="l"></div><ul id="l" role="listbox"><li role="option">Paris</li></ul>`);
    const box = $('#c');
    const from = performance.now() - 1;
    mouse($('[role=option]'), 'pointerdown');
    expect(gave({ el: box, field: {} as Field }, from)).toBe(true);
  });

  it('N5 (round 4): Enter on an open list picks; text typed in its search box gives nothing', () => {
    load('<input role="combobox" aria-expanded="false">');
    const box = $('input');
    const given = () => gave({ el: box, field: {} as Field }, from);
    const from = performance.now() - 1;
    keyIn(box);
    noteInput({ isTrusted: true, type: 'input', composedPath: () => [box] });
    noteInput({ isTrusted: true, type: 'keydown', key: 'Enter', composedPath: () => [box] });
    expect([touched({ el: box, field: {} as Field }, from), given()]).toEqual([true, false]);
    box.setAttribute('aria-expanded', 'true');
    noteInput({ isTrusted: true, type: 'keydown', key: 'ArrowDown', composedPath: () => [box] });
    expect(given()).toBe(false);
    noteInput({ isTrusted: true, type: 'keydown', key: 'Enter', composedPath: () => [box] });
    expect(given()).toBe(true);
  });

  it.each(['click', 'pointerdown'])('round 4: a %s on a choice gives, one into a text box does not', (type) => {
    load('<input type="radio" id="r"><input id="t">');
    const from = performance.now() - 1;
    mouse($('#t'), type);
    mouse($('#r'), type);
    expect(['#t', '#r'].map((q) => gave({ el: $(q), field: {} as Field }, from))).toEqual([false, true]);
  });

  it('N4 (round 4): a pair the page hides for a moment after the answer is ours when it is back', async () => {
    load(`<form>${REQ}<div data-field-path="r"><label for="r">Remote ok?</label><div id="pair"><button aria-pressed="false">Yes</button><button aria-pressed="false">No</button><input type="checkbox" name="r" tabindex="-1" style="display:none"></div></div></form>`);
    const [yes] = document.querySelectorAll('button');
    const pair = $('#pair');
    yes.addEventListener('click', () => {
      yes.setAttribute('aria-pressed', 'true');
      pair.style.display = 'none';
      setTimeout(() => (pair.style.display = ''), 1_000);
    });
    VALUES['Remote ok?'] = 'Yes';
    onTestFinished(() => void delete VALUES['Remote ok?']);
    const w = real();
    void w.engine.start();
    await run(10_000);
    w.engine.refresh();
    expect([yes.getAttribute('aria-pressed'), w.states()['Remote ok?']]).toEqual(['true', 'ai']);
  });

  it.each([
    ['their pick in the page\'s calendar', true, '2026-05-09'],
    ['the page\'s own change', false, ''],
  ])('N1 (round 4): a date changed by %s', async (_what, act, left) => {
    load(`<form>${REQ}<label>Start<input type="date" name="d" required></label></form>`);
    VALUES['Start'] = '2026-05-01';
    onTestFinished(() => void delete VALUES['Start']);
    const w = real();
    void w.engine.start();
    await run(5_000);
    const date = $<HTMLInputElement>('input[type=date]');
    expect(date.value).toBe('2026-05-01');
    if (act) press();
    date.value = '2026-05-09';
    void w.engine.undo();
    await run(10_000);
    expect([date.value, w.states()['Start']]).toEqual([left, act ? 'ai' : 'cleared']);
  });

  it('O3: the very answer, picked by hand while a Put back waits, stays through Undo', async () => {
    boxes('Country');
    const w = real();
    void w.engine.start();
    await run(15_000);
    const id = readFields().find((f) => f.label.startsWith('Country'))!.id;
    void w.engine.clear(id);
    await run(10_000);
    name().focus();
    void w.engine.putBack(id);
    await run(1_000);
    await pick('Country', 'Canada');
    leave();
    await run(20_000);
    expect(w.states()['Country']).toBe('typed');
    void w.engine.undo();
    await run(20_000);
    expect(shows('Country')).toBe('Canada');
  });

  it('O4: a pair whose question changes once answered stays ours, to check', async () => {
    load(`<form>${REQ}<div data-field-path="r"><label for="r">Remote ok?</label><div><button aria-pressed="false">Yes</button><button aria-pressed="false">No</button><input type="checkbox" name="r" tabindex="-1" style="display:none"></div></div></form>`);
    const [yes] = document.querySelectorAll('button');
    yes.addEventListener('click', () => {
      yes.setAttribute('aria-pressed', 'true');
      $('[data-field-path] label').textContent = 'Fully remote ok?';
    });
    VALUES['Remote ok?'] = VALUES['Fully remote ok?'] = 'Yes';
    onTestFinished(() => {
      delete VALUES['Remote ok?'];
      delete VALUES['Fully remote ok?'];
    });
    const w = real();
    void w.engine.start();
    await run(10_000);
    expect(yes.getAttribute('aria-pressed')).toBe('true');
    expect(Object.entries(w.states()).find(([label]) => label.includes('emote'))?.[1]).toBe('ai');
  });

  it('N2: an answer of ours refused, then chosen by them: theirs, and Undo leaves it', async () => {
    load(`<form>${REQ}<label>Colour<select name="c" required><option value="">Pick</option><option>Blue</option><option>Red</option></select></label></form>`);
    const sel = $<HTMLSelectElement>('select');
    sel.addEventListener('change', () => (sel.selectedIndex = 0), { once: true });
    const w = real();
    void w.engine.start();
    await run(5_000);
    expect(w.states()['Colour']).toBe('left');
    sel.focus();
    press();
    await run(10);
    sel.selectedIndex = 2;
    mouse(sel, 'change');
    w.engine.refresh();
    sel.blur();
    w.engine.blur(sel.getAttribute('data-jh-f')!);
    expect(w.states()['Colour']).toBe('typed');
    void w.engine.undo();
    await run(20_000);
    expect([shows('Colour'), shows('Email'), w.states()['Colour']]).toEqual(['Red', '', 'typed']);
  });

  it('N3: Try again while an Undo waits for the cursor, then Stop: nothing is left writing', async () => {
    boxes('Country');
    const w = real();
    void w.engine.start();
    await run(15_000);
    name().focus();
    void w.engine.undo();
    await run(3_000);
    expect(w.states()['Country']).toBe('writing');
    void w.engine.retry();
    await run(10_000);
    w.engine.stop();
    await run(60_000);
    expect([w.states()['Country'], shows('Country')]).toEqual(['ai', 'Canada']);
  });

  it('I1: picked in the calendar of the page while our write is read back: it stays, to check, and Undo leaves it', async () => {
    load(`<form>${REQ}</form>`);
    name().addEventListener('change', () => setTimeout(() => (press(), (name().value = 'May 9')), 100), { once: true });
    const w = real();
    void w.engine.start();
    await run(5_000);
    expect([shows('Full name'), w.states()['Full name'], counts(w.engine.entries()).check]).toEqual(['May 9', 'ai', 2]);
    void w.engine.undo();
    await run(5_000);
    expect([shows('Full name'), shows('Email'), w.states()['Full name']]).toEqual(['May 9', '', 'ai']);
  });

  it('I2: shown late after Try again, before the new answer, and left: still ours, and Undo takes it out', async () => {
    const w = await shownLate();
    w.app.pending = true;
    void w.engine.retry();
    await run(2_000);
    expect(shows('Full name')).toBe('Ann Lee');
    w.engine.blur(name().getAttribute('data-jh-f')!);
    // The other one is still awaited.
    expect([w.states()['Full name'], counts(w.engine.entries()).check]).toEqual(['ai', 1]);
    void w.engine.undo();
    await run(5_000);
    expect([shows('Full name'), w.states()['Full name']]).toEqual(['', 'cleared']);
  });

  it('I2: shown late as the new answer is written: ours, and Undo does not take our text for what was there', async () => {
    const w = await shownLate();
    const answered = w.app;
    answered.pending = true;
    void w.engine.retry();
    await run(2_000);
    answered.polled = { replies: [{ id: 'r2', job: null, items: w.asks[1].map((f) => ({ id: f.id, required: true, state: 'fill', value: f.label.startsWith('Full') ? 'Ann Lee' : 'a@b.co', from: 'ai' })) }], gone: [], failed: [] };
    await run(5_000);
    expect([w.states()['Full name'], shows('Full name')]).toEqual(['ai', 'Ann Lee']);
    void w.engine.undo();
    await run(5_000);
    expect([shows('Full name'), w.states()['Full name']]).toEqual(['', 'cleared']);
  });

  it.each([
    ['while the cursor is in it', () => undefined],
    ['after the page moved the cursor out again', () => (dispatchEvent(new Event('blur')), name().focus(), name().blur())],
  ])('I4: picked in a frame inside the page, Undo %s: it stays', async (_when, then) => {
    load(`<form>${REQ}<iframe></iframe></form>`);
    const w = real();
    void w.engine.start();
    await run(5_000);
    $('iframe').focus();
    name().value = 'May 9';
    then();
    w.engine.refresh();
    void w.engine.undo();
    await run(5_000);
    expect([shows('Full name'), shows('Email'), w.states()['Full name']]).toEqual(['May 9', '', 'ai']);
  });

  it('3: told to stop while the option is still to come: not picked, and what was typed is taken out', async () => {
    load(typeahead({ options: ['Canada'], listDelay: 1_500 }).replace('<form onsubmit="return false">', `<form onsubmit="return false">${NAME_EMAIL}`));
    const t = target('Select your country');
    const stop = new AbortController();
    let result: unknown;
    void writeField(t, fill('Canada'), undefined, stop.signal).then((r) => (result = r));
    await run(1_000);
    expect($('#ta').value).toBe('Canada');
    stop.abort();
    await run(5_000);
    expect([result, $('#ta').value]).toEqual(['busy', '']);
  });
});
