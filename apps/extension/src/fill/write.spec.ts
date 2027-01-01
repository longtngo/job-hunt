// @vitest-environment jsdom
// The writer over a React form and captured markup. What real layout decides is in test/fill-write*.chrome.spec.ts.
import type { FillItem } from '@jh/shared';
import { LEVER_CSS, LEVER_LIVE, ghChip, ghUpload, ghUploaded } from '../../test/fixtures/forms/api-fixtures';
import { type State } from '../../test/fixtures/forms/app';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { allSeen, clickPlanned, fire, readBack, readFields, restore, writeField, type Target } from './write';
import { armGuard } from '../content/submit-guard';
import { wait, keyIn, press, $, target, fill, RESUME, NAME_EMAIL, page, react, rerender, BOXES, COUNTRY, shows, setCover } from '../../test/write-jsdom';

describe('the framework holds what was written', () => {
  it.each<[string, string, keyof State, unknown]>([
    ['Full name', 'Ada', 'name', 'Ada'],
    ['Email', 'ada@example.com', 'email', 'ada@example.com'],
    ['Phone', '4155552671', 'phone', '(415) 555-2671'],
    ['Why us', 'Because.', 'why', 'Because.'],
    ['Country', 'Canada', 'country', 'ca'],
    ['Level', 'Senior', 'level', 'Senior'],
    ['Perks', 'Meals', 'perks', ['Meals']],
    ['Remote ok?', 'No', 'remote', 'No'],
    ['City', 'Boston, MA', 'city', 'Boston, MA'],
  ])('%s', async (label, value, key, held) => {
    const state = await react();
    expect(await writeField(target(label), fill(value))).toBe('ok');
    await rerender();
    expect(state()[key]).toEqual(held);
  });

  it('a file', async () => {
    const state = await react();
    const t = target('Resume');
    expect(await writeField(t, RESUME)).toBe('ok');
    await rerender();
    expect(state().resume).toBe('cv.pdf');
    expect(readBack(t)).toBe('cv.pdf');
  });

  it('control: a value set with no event reaches no state', async () => {
    const state = await react();
    $('#name').value = 'Ada';
    await rerender();
    expect(state().name).toBe('');
  });
});

describe('nothing is sent (I1)', () => {
  const submits = () => {
    const seen = { n: 0 };
    document.addEventListener('submit', (e) => {
      seen.n++;
      e.preventDefault();
    });
    return seen;
  };

  it('a typeless pair button changes the state and submits nothing', async () => {
    const state = await react();
    const count = submits();
    expect(await writeField(target('Remote ok?'), fill('Yes'))).toBe('ok');
    expect(state().remote).toBe('Yes');
    expect(count.n).toBe(0);
  });

  it('control: the same button clicked unguarded submits once', async () => {
    await react();
    const count = submits();
    $<HTMLElement>('button[aria-pressed]').click();
    expect(count.n).toBe(1);
  });

  it('the guard stays 100 ms after the click, for a page that submits late', async () => {
    await react();
    const count = submits();
    const t = target('Remote ok?');
    const button = $<HTMLButtonElement>('button[aria-pressed]');
    button.addEventListener('click', () => {
      setTimeout(() => $<HTMLFormElement>('form').requestSubmit(), 50);
      setTimeout(() => $<HTMLFormElement>('form').requestSubmit(), 200);
    });
    expect(clickPlanned(button, t)).toBe(true);
    await wait(150);
    expect(count.n).toBe(0);
    await wait(150);
    expect(count.n).toBe(1);
  });

  it('two clicks close together: the first disarm leaves the second armed', async () => {
    await react();
    const count = submits();
    armGuard(true);
    armGuard(true);
    armGuard(false);
    $<HTMLFormElement>('form').requestSubmit();
    armGuard(false);
    expect(count.n).toBe(0);
    $<HTMLFormElement>('form').requestSubmit();
    expect(count.n).toBe(1);
  });
});

describe('clickPlanned takes only the planned control', () => {
  const clicks = (el: Element) => {
    const seen = { n: 0 };
    el.addEventListener('click', (e) => {
      seen.n++;
      e.preventDefault();
    });
    return seen;
  };
  const refused = (el: Element, t: Target) => {
    const count = clicks(el);
    expect(clickPlanned(el, t)).toBe(false);
    expect(count.n).toBe(0);
  };
  const HTML =
    '<fieldset><legend>Level</legend><label><input type="radio" name="level">Junior</label><label><input type="radio" name="level">Senior</label></fieldset>' +
    '<label>Agree<input type="checkbox" id="other"></label><a href="/x">Apply</a><button id="send">Send</button>';

  it('its own radio, nothing else', () => {
    page(HTML);
    const t = target('Level');
    const own = $('[name=level]');
    refused($('#other'), t);
    refused($('a'), t);
    refused($('#send'), t);
    expect(clickPlanned(own, t)).toBe(true);
    expect((own as HTMLInputElement).checked).toBe(true);
  });

  it('not a radio moved into another form, nor one inside a link', () => {
    page(HTML);
    const t = target('Level');
    const [a, b] = [...document.querySelectorAll('[name=level]')];
    document.body.insertAdjacentHTML('beforeend', '<form id="two"></form>');
    $('#two').append(b.closest('label') as Element);
    refused(b, t);
    const link = document.createElement('a');
    link.href = '/x';
    a.replaceWith(link);
    link.append(a);
    refused(a, t);
  });

  it('a pair button only while it says whether it is pressed', async () => {
    await react();
    const t = target('Remote ok?');
    const button = $('button[aria-pressed]');
    button.removeAttribute('aria-pressed');
    refused(button, t);
  });

  it('an option only from the box’s own list, and no submit or link posing as one', () => {
    page(
      '<div><label for="c">City</label><input id="c" role="combobox" aria-autocomplete="list" data-field-path="c" aria-controls="l">' +
        '</div><ul id="l" role="listbox"><li role="option">A</li><li><button role="option">B</button></li><li><a href="/x" role="option">C</a></li></ul>' +
        '<ul role="listbox"><li role="option" id="stray">D</li></ul>',
    );
    $('#c').closest('div')?.setAttribute('data-field-path', 'c');
    const t = target('City');
    refused($('#stray'), t);
    refused($('button[role=option]'), t);
    refused($('a[role=option]'), t);
    expect(clickPlanned($('li[role=option]'), t)).toBe(true);
  });
});

describe('a write is left unless the field is the one, empty and seen', () => {
  const name = () => target('Full name');
  const untouched = async (t: Target, result: string) => {
    expect(await writeField(t, fill('Ada'))).toBe(result);
    expect($('[name=name]')?.value ?? '').not.toBe('Ada');
  };

  it('relabelled: gone (I14)', async () => {
    page('');
    const t = name();
    $('label').firstChild!.textContent = 'Referrer name';
    await untouched(t, 'gone');
  });

  it('options changed: gone', async () => {
    page('<label>Pick<select name="p"><option value="">-</option><option>a</option></select></label>');
    const t = target('Pick');
    $('select').insertAdjacentHTML('beforeend', '<option>b</option>');
    expect(await writeField(t, fill('a'))).toBe('gone');
    expect($<HTMLSelectElement>('select').value).toBe('');
  });

  it('hidden by the page: not-seen; removed with no one to take its place: gone', async () => {
    page('');
    const t = name();
    $<HTMLElement>('[name=name]').style.display = 'none';
    await untouched(t, 'not-seen');
    $('[name=name]').closest('label')!.remove();
    await untouched(t, 'gone');
  });

  it('drawn anew: found by kind, name and label, once', async () => {
    page('');
    const t = name();
    const old = t.el;
    document.body.innerHTML = `<form>${NAME_EMAIL}</form>`;
    expect(await writeField(t, fill('Ada'))).toBe('ok');
    expect($('[name=name]').value).toBe('Ada');
    expect(t.el).not.toBe(old);
  });

  it('drawn anew twice over: gone, neither is written', async () => {
    page('');
    const t = name();
    document.body.innerHTML = `<form>${NAME_EMAIL}<label>Full name<input name="name"></label></form>`;
    expect(await writeField(t, fill('Ada'))).toBe('gone');
    expect([...document.querySelectorAll<HTMLInputElement>('[name=name]')].map((e) => e.value)).toEqual(['', '']);
  });

  it('drawn anew by the write itself: read back from the new one', async () => {
    page('');
    const el = $('[name=name]');
    el.addEventListener('input', () => {
      const copy = el.cloneNode() as HTMLInputElement;
      copy.value = el.value;
      el.replaceWith(copy);
    });
    expect(await writeField(name(), fill('Ada'))).toBe('ok');
  });

  it.each<[string, string, string]>([
    ['text already there', '<label>Pick<input name="p" value="mine"></label>', 'mine'],
    ['a select off its default', '<label>Pick<select name="p"><option value="">-</option><option>a</option><option>mine</option></select></label>', ''],
    ['a radio already chosen', '<fieldset><legend>Pick</legend><label><input type="radio" name="p" checked>a</label><label><input type="radio" name="p">mine</label></fieldset>', ''],
    ['a box already ticked', '<fieldset><legend>Pick</legend><label><input type="checkbox" name="p" checked>mine</label><label><input type="checkbox" name="p">a</label></fieldset>', ''],
  ])('%s: busy', async (_case, html) => {
    page(html);
    const t = target('Pick');
    // A user's choice is one the page did not load with.
    const select = document.querySelector('select');
    if (select) select.selectedIndex = 2;
    const before = document.body.innerHTML + [...document.querySelectorAll('input')].map((e) => `${e.value}${e.checked}`).join();
    expect(await writeField(t, fill('a'))).toBe('busy');
    expect(document.body.innerHTML + [...document.querySelectorAll('input')].map((e) => `${e.value}${e.checked}`).join()).toBe(before);
  });

  it('a pair already pressed: busy', async () => {
    const state = await react();
    $<HTMLElement>('button[aria-pressed]').addEventListener('click', (e) => e.preventDefault());
    const t = target('Remote ok?');
    $<HTMLElement>('button[aria-pressed]').click();
    await wait(20);
    expect(await writeField(t, fill('No'))).toBe('busy');
    expect(state().remote).toBe('Yes');
  });

  it('a file already chosen: busy', async () => {
    const state = await react();
    const t = target('Resume');
    expect(await writeField(t, RESUME)).toBe('ok');
    expect(await writeField(t, { ...RESUME, name: 'other.pdf' } as FillItem)).toBe('busy');
    expect(state().resume).toBe('cv.pdf');
  });

  it('focused: busy (I16)', async () => {
    page('');
    const t = name();
    $('[name=name]').focus();
    await untouched(t, 'busy');
  });

  it('covered: not-seen, and nothing is scrolled for good', async () => {
    page('<div id="over">x</div>');
    setCover($('#over'));
    await untouched(name(), 'not-seen');
  });

  it('under 10 px high: not-seen', async () => {
    page('');
    $<HTMLElement>('[name=name]').dataset['h'] = '5';
    await untouched(name(), 'not-seen');
  });

  it('see-through: a pair, which the reader lists whatever its opacity', async () => {
    const state = await react();
    const t = target('Remote ok?');
    $<HTMLElement>('[data-field-path=remote]').style.opacity = '0.05';
    expect(await writeField(t, fill('Yes'))).toBe('not-seen');
    expect(state().remote).toBe('');
  });

  it.each<[string, (el: HTMLElement) => void]>([
    ['a mask on the field', (el) => (el.style.maskImage = 'linear-gradient(red, blue)')],
    ['a fading scroller around it', (el) => (el.closest('form')!.style.maskImage = 'linear-gradient(red, transparent)')],
    ['transparent text', (el) => (el.style.color = 'rgba(0, 0, 0, 0)')],
    ['text in the colour under it', (el) => ((el.style.color = 'rgb(250, 250, 250)'), (el.closest('form')!.style.backgroundColor = 'rgb(255, 255, 255)'))],
  ])('%s: not-seen', async (_case, style) => {
    page('');
    const t = name();
    style($<HTMLElement>('[name=name]'));
    await untouched(t, 'not-seen');
  });

  it('written: dim but readable, and white text on a dark box', async () => {
    page('');
    const el = $<HTMLElement>('[name=name]');
    el.style.opacity = '0.99';
    el.style.color = 'rgb(255, 255, 255)';
    el.style.backgroundColor = 'rgb(0, 0, 0)';
    expect(await writeField(name(), fill('Ada'))).toBe('ok');
  });

  it('a trap with a visible label is not stood in for by it', async () => {
    page('<label for="t">Website</label><input id="t" name="w">');
    const t = target('Website');
    $<HTMLElement>('#t').dataset['h'] = '2';
    expect(await writeField(t, fill('x'))).toBe('not-seen');
    expect($('#t').value).toBe('');
  });

  it('a field in a closed shadow root: not-seen', async () => {
    page('<div id="host"></div>');
    const root = $<HTMLElement>('#host').attachShadow({ mode: 'closed' });
    root.innerHTML = '<input>';
    const t = { el: root.firstElementChild as Element, field: name().field };
    expect(await writeField(t, fill('Ada'))).toBe('not-seen');
    expect((t.el as HTMLInputElement).value).toBe('');
  });

  // These ask `allSeen` itself: `writeField` reads the page again first, and in jsdom that read refuses some of them.
  const seenName = () => allSeen([$('[name=name]')], 'text');

  it.each(['parentElement', 'assignedSlot'])('a form with a field named %s: a faded or masked box above it still hides', (named) => {
    for (const [hide, seen] of [['', true], ['opacity: 0.05', false], ['mask-image: linear-gradient(red, blue)', false]] as const) {
      // The field of that name stands outside the box.
      document.body.innerHTML = `<div id="box" style="${hide}"><form id="f">${NAME_EMAIL}</form></div><input type="hidden" form="f" name="${named}">`;
      // As the browser has it (LegacyOverrideBuiltIns), which jsdom does not: the field's name hides the form's own property.
      Object.defineProperty($('#f'), named, { value: $(`[name=${named}]`) });
      expect(seenName()).toBe(seen);
    }
  });

  it.each<[string, ShadowRootMode, string, string, boolean]>([
    ['in an open tree that hides nothing', 'open', '', '', true],
    ['faded around the slot', 'open', 'opacity: 0.05', '', false],
    ['masked around the slot', 'open', 'mask-image: linear-gradient(red, blue)', '', false],
    ['faded around the host', 'open', '', 'opacity: 0.05', false],
    ['in a closed tree, whatever is in it', 'closed', '', '', false],
  ])('slotted and %s', (_case, mode, inner, outer, seen) => {
    // The form is light DOM, drawn in a slot of a shadow root: `inner` around the slot, `outer` around the host.
    document.body.innerHTML = `<div style="${outer}"><div id="host"><form>${NAME_EMAIL}</form></div></div>`;
    const root = $<HTMLElement>('#host').attachShadow({ mode });
    root.innerHTML = `<div style="${inner}"><slot></slot></div>`;
    vi.stubGlobal('chrome', { dom: { openOrClosedShadowRoot: (e: Element) => (e.id === 'host' ? root : null) } });
    onTestFinished(() => void vi.stubGlobal('chrome', undefined));
    expect(seenName()).toBe(seen);
  });

  it.each<[string, string]>([
    ['longer than maxlength', '<label>Pick<input maxlength="2"></label>'],
    ['readonly', '<label>Pick<input readonly></label>'],
    ['not a number', '<label>Pick<input type="number"></label>'],
  ])('%s: refused, nothing written', async (_case, html) => {
    page(html);
    const el = $('form label:last-child input');
    const input = vi.fn();
    el.addEventListener('input', input);
    expect(await writeField(target('Pick'), fill('abc'))).toBe('refused');
    expect(el.value).toBe('');
    expect(input).not.toHaveBeenCalled();
  });

  it('an item that is not for this kind: refused', async () => {
    page('');
    expect(await writeField(name(), RESUME)).toBe('refused');
    expect(await writeField(name(), { id: 'x', required: false, state: 'keep' })).toBe('refused');
    expect($('[name=name]').value).toBe('');
  });

  it('a choice that is not offered: refused', async () => {
    page('<label>Pick<select><option value="">-</option><option>a</option></select></label>');
    expect(await writeField(target('Pick'), fill('zzz'))).toBe('refused');
    expect($<HTMLSelectElement>('select').selectedIndex).toBe(0);
  });

  it('a radio choice that is not offered: refused', async () => {
    page('<fieldset><legend>Pick</legend><label><input type="radio" name="p">a</label></fieldset>');
    expect(await writeField(target('Pick'), fill('zzz'))).toBe('refused');
    expect($('[name=p]').checked).toBe(false);
  });

  it('two options of one text: the one the item names', async () => {
    page('<label>Pick<select><option value="">-</option><option value="1">a</option><option value="2">a</option></select></label>');
    expect(await writeField(target('Pick'), fill('a', 2))).toBe('ok');
    expect($<HTMLSelectElement>('select').value).toBe('2');
  });
});

describe('which field, more', () => {
  it('turned into another kind: gone', async () => {
    page('<label>Pick<input></label>');
    const t = target('Pick');
    $('form label:last-child input').type = 'email';
    expect(await writeField(t, fill('a'))).toBe('gone');
  });

  it('drawn anew under another name: gone', async () => {
    page('<label>Pick<input name="a"></label>');
    const t = target('Pick');
    page('<label>Pick<input name="b"></label>');
    expect(await writeField(t, fill('x'))).toBe('gone');
    expect($('[name=b]').value).toBe('');
  });

  it('a new element is given no id the page already carries', () => {
    page('');
    $('[name=name]').dataset['jhF'] = '900';
    const ids = readFields().map((f) => Number(f.id));
    expect(Math.min(...ids)).toBeGreaterThan(900);
    expect(readFields().map((f) => Number(f.id))).toEqual(ids);
  });

  it('a select with an option that has no text', async () => {
    page('<label>Pick<select><option value=""></option><option value="">-</option><option value="1">a</option></select></label>');
    expect(await writeField(target('Pick'), fill('a'))).toBe('ok');
    expect($<HTMLSelectElement>('select').value).toBe('1');
  });

  it('a select goes back to the default the page had', async () => {
    page('<label>Pick<select><option value="x">None</option><option value="1" selected>Some</option><option value="2">a</option></select></label>');
    const t = target('Pick');
    await writeField(t, fill('a'));
    expect(await restore(t, '')).toBe(true);
    expect($<HTMLSelectElement>('select').value).toBe('1');
  });
});

describe('what stands in for a control, and what is under its text', () => {
  const short = (sel: string) => ($<HTMLElement>(sel).dataset['h'] = '1');

  it('a styled radio is seen through its label', async () => {
    page('<fieldset><legend>Pick</legend><input type="radio" id="r" name="p"><label for="r">a</label></fieldset>');
    short('#r');
    setCover($('label[for=r]'));
    expect(await writeField(target('Pick'), fill('a'))).toBe('ok');
  });

  it('a floating label over a box is its own', async () => {
    page('<label for="t">Pick</label><input id="t">');
    setCover($('label[for=t]'));
    expect(await writeField(target('Pick'), fill('a'))).toBe('ok');
  });

  it('Greenhouse’s file is seen through its group', async () => {
    document.body.innerHTML = `<form id="application-form">${NAME_EMAIL}${ghUpload('resume', 'Resume/CV', true)}</form>`;
    short('#resume');
    short('label[for=resume]');
    setCover($('.button-container'));
    expect(await writeField(target('Resume/CV *'), RESUME)).toBe('ok');
  });

  it('Lever’s file is seen through the link it lies in', async () => {
    document.body.innerHTML = `${LEVER_CSS}<form id="application-form"><ul>${LEVER_LIVE.fullName}${LEVER_LIVE.resume}</ul></form>`;
    for (const l of document.querySelectorAll<HTMLElement>('label')) l.dataset['h'] = '1';
    setCover($('.default-label'));
    expect(await writeField(target('Resume/CV ✱'), RESUME)).toBe('ok');
  });

  it('a name the page already shows for a file: busy', async () => {
    document.body.innerHTML = `${LEVER_CSS}<form id="application-form"><ul>${LEVER_LIVE.fullName}${LEVER_LIVE.resume}</ul></form>`;
    $<HTMLElement>('.filename').textContent = 'saved.pdf';
    expect(await writeField(target('Resume/CV ✱'), RESUME)).toBe('busy');
  });

  it('a chip’s own buttons are no part of the name', async () => {
    document.body.innerHTML = `<form id="application-form">${NAME_EMAIL}${ghUpload('resume', 'Resume/CV', true)}</form>`;
    $('#resume').addEventListener('change', () => $('[role=group]').insertAdjacentHTML('beforeend', ghChip('cv.pdf')));
    expect(await writeField(target('Resume/CV *'), RESUME)).toBe('ok');
  });

  it('white text with nothing under it: not-seen; over a picture it cannot be told', async () => {
    page('');
    const el = $<HTMLElement>('[name=name]');
    el.style.color = 'rgb(255, 255, 255)';
    expect(await writeField(target('Full name'), fill('a'))).toBe('not-seen');
    $<HTMLElement>('form').style.backgroundImage = 'url(x.png)';
    expect(await writeField(target('Full name'), fill('a'))).toBe('ok');
  });

  it('a short number that comes back punctuated is not taken for the same', async () => {
    page('<label>Pick<input type="tel"></label>');
    const el = $('[type=tel]');
    el.addEventListener('change', () => el.value !== '' && (el.value = '1-2'));
    expect(await writeField(target('Pick'), fill('12'))).toBe('refused');
  });
});

describe('read back', () => {
  const name = () => target('Full name');
  const change = (to: string, after = 100) => $('[name=name]').addEventListener('change', (e) => setTimeout(() => ((e.target as HTMLInputElement).value = to), after));

  it('a page that drops the value: refused', async () => {
    page('');
    change('');
    expect(await writeField(name(), fill('Ada'))).toBe('refused');
  });

  it('a page that puts its own there: refused and emptied again', async () => {
    page('');
    change('Bob');
    expect(await writeField(name(), fill('Ada'))).toBe('refused');
    expect($('[name=name]').value).toBe('');
  });

  it('keys since the write: left as it is, the user may have typed it', async () => {
    page('');
    change('Grace');
    setTimeout(() => keyIn($('[name=name]')), 150);
    expect(await writeField(name(), fill('Ada'))).toBe('busy');
    expect($('[name=name]').value).toBe('Grace');
  });

  it('focused by the time it is read: not emptied under the cursor', async () => {
    page('');
    change('Grace');
    setTimeout(() => (press(), $('[name=name]').focus()), 150);
    expect(await writeField(name(), fill('Ada'))).toBe('doubt');
    expect($('[name=name]').value).toBe('Grace');
  });

  it('a radio the page takes back after the click is refused, not judged at once', async () => {
    page('<fieldset><legend>Pick</legend><label><input type="radio" name="p">a</label></fieldset>');
    const el = $('[name=p]');
    el.addEventListener('click', () => setTimeout(() => (el.checked = false), 100));
    expect(await writeField(target('Pick'), fill('a'))).toBe('refused');
  });

  it('only a phone may come back punctuated', async () => {
    page('<label>Pick<input name="p"></label>');
    const el = $('[name=p]');
    el.addEventListener('change', () => (el.value = '(415) 555-2671'));
    expect(await writeField(target('Pick'), fill('4155552671'))).toBe('refused');
  });

  it.each(['(415) 555-9999', '(415) 555-26', '99999 (415) 555-2671'])('a phone shown as %s is not the number written', async (shown) => {
    page('<label>Pick<input type="tel"></label>');
    const el = $('[type=tel]');
    el.addEventListener('change', () => el.value !== '' && (el.value = shown));
    expect(await writeField(target('Pick'), fill('4155552671'))).toBe('refused');
  });

  // Backlog 288: a box with its own country picker keeps the number national and holds the country beside it, so the code
  // we wrote is not in what it shows (intl-tel-input 29.5.13, measured in b288/page).
  it('a box that keeps the number national shows the same number without the code: ok', async () => {
    page('<label>Pick<input type="tel"></label>');
    const el = $('[type=tel]');
    el.addEventListener('change', () => el.value !== '' && (el.value = '4155552671'));
    expect(await writeField(target('Pick'), fill('+14155552671'))).toBe('ok');
  });

  it.each(['415555267', '4155552672', '5552671'])('a box showing %s after +1 is not that number', async (shown) => {
    page('<label>Pick<input type="tel"></label>');
    const el = $('[type=tel]');
    el.addEventListener('change', () => el.value !== '' && (el.value = shown));
    expect(await writeField(target('Pick'), fill('+14155552671'))).toBe('refused');
  });
});

describe('a file', () => {
  it('a page that empties the input: refused', async () => {
    page('<label>Resume<input type="file"></label>');
    const el = $('[type=file]');
    el.addEventListener('change', () => el.files!.length && setTimeout(() => (el.files = [] as unknown as FileList), 50));
    expect(await writeField(target('Resume'), RESUME)).toBe('refused');
  });

  it('the input still holds it, whatever name the page shows: ok', async () => {
    document.body.innerHTML = `${LEVER_CSS}<form id="application-form"><ul>${LEVER_LIVE.fullName}${LEVER_LIVE.resume}</ul></form>`;
    $('[type=file]').addEventListener('change', () => ($<HTMLElement>('.filename').textContent = 'old.pdf'));
    expect(await writeField(target('Resume/CV ✱'), RESUME)).toBe('ok');
  });

  it('Lever’s resume', async () => {
    document.body.innerHTML = `${LEVER_CSS}<form id="application-form"><ul>${LEVER_LIVE.fullName}${LEVER_LIVE.resume}</ul></form>`;
    $('[type=file]').addEventListener('change', (e) => ($<HTMLElement>('.filename').textContent = (e.target as HTMLInputElement).files![0]?.name ?? ''));
    const t = target('Resume/CV ✱');
    expect(await writeField(t, RESUME)).toBe('ok');
    expect(readBack(t)).toBe('cv.pdf');
  });

  const greenhouse = () => {
    document.body.innerHTML = `<form id="application-form">${NAME_EMAIL}${ghUpload('resume', 'Resume/CV', true)}</form>`;
    const el = $('#resume');
    el.addEventListener('change', () => (el.closest('.field-wrapper') as Element).outerHTML = ghUploaded('resume', 'Resume/CV', el.files![0].name));
    return el;
  };

  it('Greenhouse’s group takes the input away and shows the name: ok, and it cannot be undone', async () => {
    greenhouse();
    const t = target('Resume/CV *');
    expect(await writeField(t, RESUME)).toBe('ok');
    expect(readBack(t)).toBe('cv.pdf');
    expect(await restore(t, '')).toBe(false);
  });
});

describe('restore', () => {
  it.each([[true, false, 'Canada'], [false, true, '']])(
    'a dropdown waiting for quiet while the page shows another job (%s) is left as it is',
    async (moves, ok, holds) => {
      BOXES(COUNTRY);
      const t = target('Country');
      const href = location.href;
      onTestFinished(() => history.replaceState(null, '', href));
      expect(await writeField(t, fill('Canada'))).toBe('ok');
      let asked = 0;
      const topIdle = async () => {
        if (asked++) return true;
        if (moves) history.pushState(null, '', '/another-job');
        return false;
      };
      expect(await restore(t, '', topIdle)).toBe(ok);
      expect(shows('country')).toBe(holds);
    },
  );

  it.each<[string, string, keyof State, unknown]>([
    ['Full name', 'Ada', 'name', ''],
    ['Country', 'Canada', 'country', ''],
    ['Perks', 'Meals', 'perks', []],
    ['City', 'Boston, MA', 'city', ''],
  ])('%s', async (label, value, key, was) => {
    const state = await react();
    const t = target(label);
    const before = readBack(t);
    expect(await writeField(t, fill(value))).toBe('ok');
    expect(await restore(t, before)).toBe(true);
    await rerender();
    expect(state()[key]).toEqual(was);
  });

  it('a file', async () => {
    const state = await react();
    const t = target('Resume');
    await writeField(t, RESUME);
    expect(await restore(t, '')).toBe(true);
    expect(state().resume).toBe('');
    expect(await restore(t, 'earlier.pdf')).toBe(false);
  });

  it.each([
    ['Level', 'Senior', 'level'],
    ['Remote ok?', 'No', 'remote'],
  ] as const)('%s with no earlier choice cannot be', async (label, value, key) => {
    const state = await react();
    const t = target(label);
    await writeField(t, fill(value));
    expect(await restore(t, '')).toBe(false);
    expect(state()[key]).toBe(value);
  });

  it('a radio back to an earlier choice', async () => {
    const state = await react();
    const t = target('Level');
    await writeField(t, fill('Senior'));
    expect(await restore(t, 'Junior')).toBe(true);
    expect(state().level).toBe('Junior');
  });

  it('never under the cursor, nor into another question', async () => {
    const state = await react();
    const t = target('Full name');
    await writeField(t, fill('Ada'));
    $('#name').focus();
    expect(await restore(t, '')).toBe(false);
    $('#name').blur();
    $('label[for=name]').textContent = 'Referrer';
    expect(await restore(t, '')).toBe(false);
    expect(state().name).toBe('Ada');
  });
});

it('a page whose change opens a dialog that keeps the cursor: it stays in the dialog', () => {
  document.body.innerHTML = '<input id="prev"><input id="w"><dialog open><input id="m"></dialog>';
  const inside = $('#m');
  const trap = (e: Event) => void (e.target !== inside && inside.focus());
  onTestFinished(() => removeEventListener('focusin', trap, true));
  $('#prev').focus();
  $('#w').addEventListener('change', () => {
    inside.focus();
    addEventListener('focusin', trap, true);
  });
  fire($('#w'));
  expect(document.activeElement).toBe(inside);
});
