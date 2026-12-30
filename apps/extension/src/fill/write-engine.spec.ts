// @vitest-environment jsdom
// The engine over the real writer: Stop, Undo and Put back around dropdowns. See test/write-engine.ts.
import { describe, expect, it } from 'vitest';
import { readFields, writeField } from './write';
import { listOptions } from './dropdown';
import { press, target, fill, mouse, load } from '../../test/write-jsdom';
import { REQ, run, name, leave, shows, boxes, real, COLOURS, filled, pick, setup } from '../../test/write-engine';

describe('the engine over the real writer (review of 9a)', () => {
  setup();

  it('3: a pick that waits for quiet is dropped by Stop', async () => {
    boxes('Country');
    const w = real();
    w.app.focusAt = 2;
    void w.engine.start();
    await run(5_000);
    w.engine.stop();
    await run(20_000);
    leave();
    await run(10_000);
    expect([shows('Country'), w.states()['Country'], w.last()]).toEqual(['', 'left', 'stopped']);
  });

  it('4: Put back that waits for the person, then Stop: nothing says writing and the answer can still be put back', async () => {
    load(`<form>${REQ}</form>`);
    const w = real();
    void w.engine.start();
    await run(5_000);
    void w.engine.undo();
    await run(5_000);
    name().focus();
    void w.engine.putBack();
    await run(1_000);
    w.engine.stop();
    leave();
    await run(20_000);
    expect([w.states()['Full name'], shows('Full name'), w.states()['Email']]).toEqual(['cleared', '', 'ai']);
    void w.engine.putBack();
    await run(5_000);
    expect([w.states()['Full name'], shows('Full name')]).toEqual(['ai', 'Ann Lee']);
  });

  it('5: Put back pressed twice on a dropdown leaves the answer marked ours', async () => {
    boxes('Country');
    const w = real();
    void w.engine.start();
    await run(15_000);
    void w.engine.undo();
    await run(20_000);
    name().focus();
    void w.engine.putBack();
    await run(50);
    void w.engine.putBack();
    await run(1_000);
    leave();
    await run(20_000);
    expect([shows('Country'), w.states()['Country']]).toEqual(['Canada', 'ai']);
  });

  it('6: the cursor left in a field: every dropdown is left after one 60 s', async () => {
    boxes('Country', 'City', 'Colour');
    const w = real();
    name().focus();
    void w.engine.start();
    await run(63_000);
    expect([w.states()['Country'], w.states()['City'], w.states()['Colour']]).toEqual(['left', 'left', 'left']);
  });

  it.each([true, false])('7: the form is swapped for another that asks the same words (told of it: %s)', async (told) => {
    load(`<form action="/apply">${REQ}</form>`);
    const w = real();
    w.app.pending = true;
    void w.engine.start();
    await run(100);
    load(`<form action="/refer-a-friend">${REQ}</form>`);
    if (told) w.engine.refresh();
    w.app.polled = { replies: [{ id: 'r1', job: null, items: w.answer(w.asks[0]) }], gone: [], failed: [] };
    await run(8_000);
    expect([shows('Full name'), shows('Email')]).toEqual(['', '']);
  });

  it('9: Undo with the cursor left in a field takes the others out at once', async () => {
    load(`<form>${REQ}</form>`);
    const w = real();
    void w.engine.start();
    await run(5_000);
    name().focus();
    void w.engine.undo();
    await run(2_000);
    expect([shows('Email'), shows('Full name'), w.last()]).toEqual(['', 'Ann Lee', 'undoing']);
    leave();
    await run(5_000);
    expect([shows('Full name'), w.last()]).toEqual(['', 'undone']);
  });

  it('3: a pick that waits for quiet ends at once when told to', async () => {
    boxes('Country');
    const country = target('Country');
    name().focus();
    const stop = new AbortController();
    let result: unknown;
    void writeField(country, fill('Canada'), undefined, stop.signal).then((r) => (result = r));
    await run(1_000);
    stop.abort();
    await run(500);
    expect(result).toBe('busy');
  });

  it.each(['while it waits for quiet', 'as the page around answers'])('3: a box is not opened once told to stop %s', async (when) => {
    boxes('Country');
    const country = target('Country');
    const stop = new AbortController();
    if (when === 'while it waits for quiet') name().focus();
    let result: unknown = 'waiting';
    const top = async () => (when === 'while it waits for quiet' || stop.abort(), true);
    void listOptions(country, top, stop.signal).then((r) => (result = r));
    await run(1_000);
    stop.abort();
    leave();
    await run(5_000);
    expect([result, (country.el as HTMLElement).dataset['opens']]).toEqual([null, undefined]);
  });

  it('N5 (round 4): they pick the option that already stands there: theirs, and Undo leaves it', async () => {
    const w = await filled();
    await pick('Country', 'Canada');
    void w.engine.undo();
    await run(20_000);
    expect([COLOURS.map(shows), w.states()['Country']]).toEqual([['Canada', '', ''], 'typed']);
  });

  it('N2 (round 4): an option taken as the mouse goes down, while a Put back waits, stays through Undo', async () => {
    const w = await filled();
    const id = readFields().find((f) => f.label.startsWith('Country'))!.id;
    void w.engine.clear(id);
    await run(10_000);
    name().focus();
    void w.engine.putBack(id);
    await run(1_000);
    press();
    const el = target('Country').el;
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await run(0);
    const canada = [...document.querySelectorAll('[role=option]')].find((o) => o.textContent === 'Canada') as HTMLElement;
    // The list is gone before any click: the press is all that is heard.
    mouse(canada, 'pointerdown');
    canada.click();
    leave();
    await run(20_000);
    void w.engine.undo();
    await run(20_000);
    expect([shows('Country'), w.states()['Country']]).toEqual(['Canada', 'typed']);
  });
});
