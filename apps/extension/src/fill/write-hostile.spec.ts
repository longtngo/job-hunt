// @vitest-environment jsdom
// The writer against a page that changes or sends under it, and the person acting during a write.
import type { Field } from '@jh/shared/form-scan';
import { ghUpload, ghUploaded, typeahead } from '../../test/fixtures/forms/api-fixtures';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { noteInput, readBack, readFields, restore, touched, writeField } from './write';
import { idle, menuOpen } from './dropdown';
import { armGuard, ours } from '../content/submit-guard';
import { wait, keyIn, press, $, target, fill, RESUME, NAME_EMAIL, page, mouse, load, BOXES, COUNTRY, shows, open, submitsSeen, sends, act, once } from '../../test/write-jsdom';

describe('a gone field is only itself again (C1)', () => {
  const EMAIL = '<label>Email<input type="email" name="email"></label>';
  const NAME = '<label>Full name<input name="name"></label>';
  const gone = async (before: string, change: () => void) => {
    document.body.innerHTML = before;
    const field = readFields().find((f) => f.label === 'Email') as Field;
    const t = { el: document.querySelector(`[data-jh-f="${field.id}"]`) as Element, field };
    change();
    expect(await writeField(t, fill('me@x.com'))).toBe('gone');
    expect([...document.querySelectorAll<HTMLInputElement>('input')].map((e) => e.value).join('')).toBe('');
  };
  const remove = (sel: string) => () => $(sel).remove();

  it('the same label in another section', () =>
    gone(`<form><div id="me"><h3>You</h3>${NAME}${EMAIL}</div><div><h3>Emergency contact</h3>${NAME}${EMAIL}</div></form>`, remove('#me')));
  it('the only other one, under another section', () =>
    gone(`<form>${NAME}<div id="me"><h3>You</h3>${EMAIL}</div></form>`, () => ($('#me').innerHTML = `<h3>Emergency contact</h3>${EMAIL}`)));
  it('the same label in the form that moved into its place', () =>
    gone(`<form id="a">${NAME}${EMAIL}</form><form>${NAME}${EMAIL}</form>`, remove('#a')));
  it('the same label in a form at another place, as many forms as before', () =>
    gone(`<form><label>Note<input></label></form><form>${NAME}${EMAIL}</form>`, () => (document.body.innerHTML = `<form>${NAME}${EMAIL}</form><form><label>Note<input></label></form>`)));
  it('a form that sends somewhere else', () =>
    gone(`<form action="/a">${NAME}${EMAIL}</form>`, () => (document.body.innerHTML = `<form action="/b">${NAME}${EMAIL}</form>`)));
  it('one of two that read the same', () => gone(`<form>${NAME}<p id="one">${EMAIL}</p><p>${EMAIL}</p></form>`, remove('#one')));

  it('the element itself, moved under another section', () =>
    gone(`<form>${NAME}<div><h3>You</h3><p id="p">${EMAIL}</p></div><div id="them"><h3>Referee</h3></div></form>`, () => $('#them').append($('#p'))));

  it('a select drawn anew with other options', async () => {
    page('<label>Pick<select><option value="">-</option><option>a</option></select></label>');
    const t = target('Pick');
    page('<label>Pick<select><option value="">-</option><option>a</option><option>b</option></select></label>');
    expect(await writeField(t, fill('a'))).toBe('gone');
    expect($<HTMLSelectElement>('select').value).toBe('');
  });
});

describe('the page renames the question as it hears the write (C2)', () => {
  const rename = () => ($('#q').textContent = 'Name of your referee');
  const Q = '<span id="q">Pick</span>';

  it.each<[string, string, () => unknown]>([
    ['text', `<label>${Q}<input id="p"></label>`, () => $('#p').value],
    ['select', `<label>${Q}<select id="p"><option value="">-</option><option>a</option></select></label>`, () => $('#p').value],
    ['checkbox', `<fieldset><legend id="q">Pick</legend><label><input type="checkbox" id="p" name="c">a</label><label><input type="checkbox" name="c">b</label></fieldset>`, () => ($('#p').checked ? 'ticked' : '')],
    ['radio', `<fieldset><legend id="q">Pick</legend><label><input type="radio" id="p" name="r">a</label><label><input type="radio" name="r">b</label></fieldset>`, () => ($('#p').checked ? 'chosen' : '')],
    ['number', `<label>${Q}<input type="number" id="p"></label>`, () => $('#p').value],
  ])('%s: gone, and put back', async (kind, html, held) => {
    page(html);
    const t = target('Pick');
    once('#p', 'change', rename);
    expect(await writeField(t, fill(kind === 'number' ? '5' : 'a'))).toBe('gone');
    expect(held()).toBe('');
  });

  it('later than the event, before the read back: still caught', async () => {
    page(`<label>${Q}<input id="p"></label>`);
    once('#p', 'input', () => setTimeout(rename, 100));
    expect(await writeField(target('Pick'), fill('Ada'))).toBe('gone');
    expect($('#p').value).toBe('');
  });

  it('a page that hides the field as it hears the write: gone, and put back', async () => {
    page(`<label>Pick<input id="p"></label>`);
    once('#p', 'input', (el) => (el.style.display = 'none'));
    expect(await writeField(target('Pick'), fill('Ada'))).toBe('gone');
    expect($('#p').value).toBe('');
  });

  it('typed into since: theirs, not put back', async () => {
    page(`<label>${Q}<input id="p"></label>`);
    once('#p', 'input', rename);
    setTimeout(() => keyIn($('#p')), 100);
    expect(await writeField(target('Pick'), fill('Ada'))).toBe('gone');
    expect($('#p').value).toBe('Ada');
  });

  it('a file: gone, and taken out', async () => {
    page(`<label>${Q}<input type="file" id="p"></label>`);
    once('#p', 'change', rename);
    expect(await writeField(target('Pick'), RESUME)).toBe('gone');
    expect($('#p').files).toHaveLength(0);
  });

  it('a file input the page hides once it has the file: ok', async () => {
    page(`<label>Pick<input type="file" id="p"></label>`);
    once('#p', 'change', (el) => (el.closest('label')!.style.display = 'none'));
    expect(await writeField(target('Pick'), RESUME)).toBe('ok');
  });

  it('Greenhouse’s group renamed as it takes the input away: gone', async () => {
    document.body.innerHTML = `<form id="application-form">${NAME_EMAIL}${ghUpload('resume', 'Resume/CV', true)}</form>`;
    once('#resume', 'change', (el) => (el.closest('.field-wrapper')!.outerHTML = ghUploaded('resume', 'Cover letter', 'cv.pdf')));
    expect(await writeField(target('Resume/CV *'), RESUME)).toBe('gone');
  });

  it('react-select: gone, and cleared', async () => {
    BOXES({ ...COUNTRY, relabel: 'Country of birth' });
    expect(await writeField(target('Country'), fill('Mexico'))).toBe('gone');
    expect(shows('country')).toBe('');
    expect(open('country')).toBe(false);
  });

  it('a typeahead: gone, and emptied', async () => {
    load(typeahead({ options: ['Canada'] }).replace('<form onsubmit="return false">', `<form onsubmit="return false">${NAME_EMAIL}`));
    const t = target('Select your country');
    document.addEventListener('click', () => (document.querySelector('[data-field-path] label')!.textContent = 'Birth country'), { once: true });
    expect(await writeField(t, fill('Canada'))).toBe('gone');
    expect($('#ta').value).toBe('');
  });
});

describe('the guard holds for every write, and never holds the person (C3)', () => {
  it.each<[string, string, string]>([
    ['text', '<label>Pick<input id="p"></label>', 'input'],
    ['select', '<label>Pick<select id="p"><option value="">-</option><option>a</option></select></label>', 'change'],
    ['radio', '<fieldset><legend>Pick</legend><label><input type="radio" id="p" name="r">a</label></fieldset>', 'change'],
    ['file', '<label>Pick<input type="file" id="p"></label>', 'change'],
  ])('a page that sends on change of a %s sends nothing', async (kind, html, type) => {
    page(html);
    const count = submitsSeen();
    const t = target('Pick');
    $('#p').addEventListener(type, sends);
    expect(await writeField(t, kind === 'file' ? RESUME : fill('a'))).toBe('ok');
    expect(count.n).toBe(0);
  });

  it('for 100 ms after, and no longer', async () => {
    page('<label>Pick<input id="p"></label>');
    const count = submitsSeen();
    once('#p', 'input', () => {
      setTimeout(sends, 50);
      setTimeout(sends, 200);
    });
    await writeField(target('Pick'), fill('a'));
    expect(count.n).toBe(1);
  });

  it.each(['keydown', 'blur', 'focusout'])('a react-select page that sends on %s sends nothing', async (type) => {
    BOXES(COUNTRY);
    const count = submitsSeen();
    const t = target('Country');
    $('#country').addEventListener(type, sends);
    expect(await writeField(t, fill('Mexico'))).toBe('ok');
    expect(count.n).toBe(0);
  });

  it.each(['focus', 'input', 'blur'])('a typeahead page that sends on %s sends nothing', async (type) => {
    load(typeahead({ options: ['Canada'] }).replace('<form onsubmit="return false">', `<form>${NAME_EMAIL}`));
    const count = submitsSeen();
    const t = target('Select your country');
    $('#ta').addEventListener(type, sends);
    expect(await writeField(t, fill('Canada'))).toBe('ok');
    expect(count.n).toBe(0);
  });

  const SEND_PAGE =
    '<button id="b"><span id="in">Go</span></button><input type="submit" id="is"><input type="image" id="ii" alt="i"><input type="button" id="ib"><a href="#x" id="a">l</a><div role="button" id="rb">r</div>' +
    '<p id="text">text</p><input type="radio" id="radio"><input type="checkbox" id="box"><input id="line"><input type="email" id="mail"><textarea id="area"></textarea><div contenteditable id="rich">a</div>' +
    '<button><span data-jh-plus id="plus">+</span></button><span data-jh-corner id="corner" role="button">fill</span>';

  it.each<[string, string, string, string | undefined, number]>([
    ['a click on a button', '#b', 'click', undefined, 1],
    ['a click inside a button', '#in', 'click', undefined, 1],
    ['a click on a submit input', '#is', 'click', undefined, 1],
    ['a click on an image input', '#ii', 'click', undefined, 1],
    ['a click on a button input', '#ib', 'click', undefined, 1],
    ['a click on a link', '#a', 'click', undefined, 1],
    ['a click on a role=button', '#rb', 'click', undefined, 1],
    ['Enter in a text input', '#line', 'keydown', 'Enter', 1],
    ['Enter in an email input', '#mail', 'keydown', 'Enter', 1],
    ['a click on text', '#text', 'click', undefined, 0],
    ['a click on a radio', '#radio', 'click', undefined, 0],
    ['a click on a checkbox', '#box', 'click', undefined, 0],
    ['a click in a text input', '#line', 'click', undefined, 0],
    ['Space in a textarea', '#area', 'keydown', ' ', 0],
    ['Space in a text input', '#line', 'keydown', ' ', 0],
    ['another key in a text input', '#line', 'keydown', 'a', 0],
    ['Enter in a textarea', '#area', 'keydown', 'Enter', 0],
    ['Enter in an editable block', '#rich', 'keydown', 'Enter', 0],
    ['Enter on a radio', '#radio', 'keydown', 'Enter', 0],
    ['a click on our badge inside their button', '#plus', 'click', undefined, 0],
    ['a click on our own pill', '#corner', 'click', undefined, 0],
  ])('%s', (_case, sel, type, key, sent) => {
    page(SEND_PAGE);
    const count = submitsSeen();
    act(sel, type, key);
    armGuard(true);
    sends();
    armGuard(false);
    expect(count.n).toBe(sent);
  });

  it.each<[number, number]>([
    [4_900, 1],
    [5_100, 0],
  ])('a submit %s ms after their click: %s sent', (ago, sent) => {
    page('<button id="b">Go</button>');
    const count = submitsSeen();
    const now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now);
    act('#b', 'click');
    clock.mockReturnValue(now + ago);
    armGuard(true);
    sends();
    armGuard(false);
    expect(count.n).toBe(sent);
  });

  it('a click the page made is nobody’s', () => {
    page('<button id="b">Go</button>');
    const count = submitsSeen();
    act('#b', 'click', undefined, false);
    armGuard(true);
    sends();
    armGuard(false);
    expect(count.n).toBe(0);
  });

  it('their own Submit works while we fill', async () => {
    page('<label>Pick<input id="p"></label><button id="b">Go</button>');
    const count = submitsSeen();
    // Their press is its own task, never inside one of our dispatches: it comes while our write reads back.
    once('#p', 'input', () =>
      setTimeout(() => {
        act('#b', 'click');
        sends();
        // A check of theirs that takes a moment: the hold lets it through while we are still armed.
        setTimeout(sends, 10);
      }),
    );
    await writeField(target('Pick'), fill('a'));
    expect(count.n).toBe(2);
  });
});

describe('after they mean to send, writes are held for 5 s (N4)', () => {
  it('no new write and no restore starts; both go on after', async () => {
    page('<label>Pick<input id="p"></label><label>Two<input id="q"></label><button id="b">Go</button>');
    const [t, u] = [target('Pick'), target('Two')];
    await writeField(u, fill('z'));
    const now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now);
    act('#b', 'click');
    clock.mockReturnValue(now + 4_900);
    const input = vi.fn();
    document.querySelector('form')!.addEventListener('input', input);
    expect(await writeField(t, fill('a'))).toBe('busy');
    expect(await restore(u, '')).toBe(false);
    expect(input).not.toHaveBeenCalled();
    clock.mockReturnValue(now + 5_100);
    expect(await writeField(t, fill('a'))).toBe('ok');
    expect(await restore(u, '')).toBe(true);
  });

  it('a put-back under the hold sends nothing', async () => {
    page('<label id="l">Pick<input id="p"></label><button id="b">Go</button>');
    const count = submitsSeen();
    const t = target('Pick');
    $('#p').addEventListener('change', sends);
    // Set from the write's own change, so it cannot come before the write however slow the machine is.
    once('#p', 'change', () =>
      setTimeout(() => {
        act('#b', 'click');
        $('#l').firstChild!.textContent = 'Other';
      }, 50),
    );
    expect(await writeField(t, fill('a'))).toBe('gone');
    expect($('#p').value).toBe('');
    expect(count.n).toBe(0);
  });

  it('a dropdown stops before its pick', async () => {
    BOXES({ ...COUNTRY, slow: 500 });
    $('#application-form').insertAdjacentHTML('beforeend', '<button type="button" id="b">Go</button>');
    setTimeout(() => act('#b', 'click'), 200);
    expect(await writeField(target('Country'), fill('Mexico'))).toBe('busy');
    expect(shows('country')).toBe('');
    expect(open('country')).toBe(false);
  });

  it('idle waits the 5 s out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    await vi.advanceTimersByTimeAsync(10_000_000);
    page('<button id="b">Go</button>');
    act('#b', 'click');
    const done = vi.fn();
    void idle().then(done);
    await vi.advanceTimersByTimeAsync(4_800);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect(done).toHaveBeenCalled();
  });
});

describe('a press to send ends a wait for a list (R1)', () => {
  it('the typed text is out before a page that checks first sends it', async () => {
    load(typeahead({ options: null }).replace('<form onsubmit="return false">', `<form>${NAME_EMAIL}<button type="button" id="b">Go</button>`));
    const t = target('Select your country');
    const run = writeField(t, fill('Canada'));
    await wait(200);
    expect($('#ta').value).toBe('Canada');
    act('#b', 'click');
    await wait(200);
    expect($('#ta').value).toBe('');
    expect(await run).toBe('busy');
  });
});

describe('a press to send after the pick leaves the picked value (O2)', () => {
  it('Submit while we read the pick back', async () => {
    load(typeahead({ options: ['Canada'] }).replace('<form onsubmit="return false">', `<form>${NAME_EMAIL}<button type="button" id="b">Go</button>`));
    const t = target('Select your country');
    const run = writeField(t, fill('Canada'));
    // The guard hears their press first; `dropdown.ts` hears the event itself.
    const theirs = () => (act('#b', 'click'), $('#b').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    document.addEventListener('click', () => setTimeout(theirs, 20), { once: true });
    await run;
    expect($('#ta').value).toBe('Canada');
  });
});

describe('a send the page raises a moment after our dispatch is ours (R3)', () => {
  const LATER = { microtask: (f: () => void) => queueMicrotask(f), timer: (f: () => void) => void setTimeout(f) };

  it.each(['microtask', 'timer'] as const)('a put-back under the hold, sent from a %s', async (when) => {
    page('<label id="l">Pick<input id="p"></label><button id="b">Go</button>');
    const count = submitsSeen();
    const t = target('Pick');
    $('#p').addEventListener('change', () => LATER[when](sends));
    // Their press starts after the page's first timer: set after it, from the same change.
    once('#p', 'change', () =>
      setTimeout(() => {
        act('#b', 'click');
        $('#l').firstChild!.textContent = 'Other';
      }, 50),
    );
    expect(await writeField(t, fill('a'))).toBe('gone');
    await wait(20);
    expect($('#p').value).toBe('');
    expect(count.n).toBe(0);
  });

  it('their press after our dispatch sends in the same task', async () => {
    page('<label>Pick<input id="p"></label><button id="b">Go</button>');
    const count = submitsSeen();
    const t = target('Pick');
    void writeField(t, fill('a'));
    act('#b', 'click');
    sends();
    expect(count.n).toBe(1);
  });

  it('the mark is gone after a 0 ms timer: their slow check sends', async () => {
    page('<label>Pick<input id="p"></label><button id="b">Go</button>');
    const count = submitsSeen();
    act('#b', 'click');
    ours(() => undefined);
    await wait(10);
    sends();
    expect(count.n).toBe(1);
  });
});

describe('focus the page moves a moment later is given back (R2)', () => {
  const HTML = '<label>Pick<input id="p"></label><label>Other<input id="o"></label>';
  const LATER = { microtask: (f: () => void) => queueMicrotask(f), timer: (f: () => void) => void setTimeout(f) };
  const run = async (when: keyof typeof LATER, before?: () => void, between?: () => void) => {
    page(HTML);
    const t = target('Pick');
    $('[name=name]').focus();
    $('#p').addEventListener('input', () => LATER[when](() => (between?.(), $('#o').focus())), { once: true });
    before?.();
    const done = writeField(t, fill('a'));
    await wait(20);
    const at = document.activeElement;
    await done;
    return at;
  };

  it.each(['microtask', 'timer'] as const)('from a %s', async (when) => {
    expect(await run(when)).toBe($('[name=name]'));
  });

  it('not when they acted since our dispatch', async () => {
    expect(await run('timer', undefined, press)).toBe($('#o'));
  });

  // The clock is held: how long the write takes to reach its dispatch is the machine's.
  it.each<[number, string]>([
    [9, '#o'],
    [11, '[name=name]'],
  ])('a press %s ms before it: the cursor ends in %s', async (ago, where) => {
    const now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now);
    const before = () => (press(), clock.mockReturnValue(now + ago));
    expect(await run('timer', before)).toBe($(where));
  });

  it('a change raised by the move itself is no act of theirs', async () => {
    expect(await run('timer', undefined, () => mouse($('[name=name]'), 'change'))).toBe($('[name=name]'));
  });

  it('a later dispatch’s own move is not taken back by an earlier look', async () => {
    load(typeahead({ options: ['Canada East'] }).replace('<form onsubmit="return false">', `<form onsubmit="return false">${NAME_EMAIL}`));
    const t = target('Select your country');
    const focused = vi.fn();
    $('#ta').addEventListener('focus', focused);
    expect(await writeField(t, fill('Canada'))).toBe('refused');
    await wait(20);
    expect(document.activeElement).toBe(document.body);
    // Never back into the box we left: a widget would open its list again.
    expect(focused).toHaveBeenCalledTimes(1);
  }, 10_000);

  it('a box that moves focus from a timer as it is left', async () => {
    load(typeahead({ options: ['Canada'] }).replace('<form onsubmit="return false">', `<form onsubmit="return false">${NAME_EMAIL}`));
    const t = target('Select your country');
    $('#ta').addEventListener('blur', () => setTimeout(() => $('[name=email]').focus()), { once: true });
    expect(await writeField(t, fill('Canada'))).toBe('ok');
    await wait(20);
    expect(document.activeElement).toBe(document.body);
  });
});

describe('an answer given with the mouse stays (R)', () => {
  const RADIOS = '<fieldset><legend>Pick</legend><label><input type="radio" id="ra" name="r" value="a">a</label><label><input type="radio" id="rb" name="r" value="b">b</label></fieldset>';

  it.each(['click', 'input', 'change'])('their %s on the other radio while we read back', async (type) => {
    page(RADIOS);
    const t = target('Pick');
    setTimeout(() => {
      $('#rb').checked = true;
      mouse($('#rb'), type);
    }, 100);
    expect(await writeField(t, fill('a'))).toBe('busy');
    expect($('#rb').checked).toBe(true);
  });

  it('their click into a text box is no answer, but it is an act: a text the page changed stays, in doubt', async () => {
    page('<label>Pick<input id="p"></label>');
    const t = target('Pick');
    once('#p', 'change', (el) => (el.value = 'WRONG'));
    setTimeout(() => mouse($('#p')), 100);
    expect(await writeField(t, fill('a'))).toBe('doubt');
    expect($('#p').value).toBe('WRONG');
  });

  it('a file the page put in for them, with no event of theirs, stays', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    page('<label>Pick<input type="file" id="p"></label>');
    const t = target('Pick');
    once('#p', 'change', (el) => ((el as HTMLInputElement).files = [] as unknown as FileList));
    const done = writeField(t, RESUME);
    await vi.advanceTimersByTimeAsync(700);
    $('#p').files = [new File(['x'], 'mine.pdf')] as unknown as FileList;
    await vi.advanceTimersByTimeAsync(11_000);
    expect(await done).toBe('refused');
    expect([...$('#p').files!].map((f) => f.name)).toEqual(['mine.pdf']);
  });

  it('what our own click raises is not theirs', async () => {
    page('<label>Pick<input id="p"></label>');
    const t = target('Pick');
    once('#p', 'change', (el) => {
      mouse(el, 'input');
      el.value = 'WRONG';
    });
    expect(await writeField(t, fill('a'))).toBe('refused');
    expect($('#p').value).toBe('');
  });

  it('their own file, picked while our upload is pending', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    page('<label>Pick<input type="file" id="p"></label>');
    const t = target('Pick');
    once('#p', 'change', (el) => ((el as HTMLInputElement).files = [] as unknown as FileList));
    const done = writeField(t, RESUME);
    await vi.advanceTimersByTimeAsync(700);
    $('#p').files = [new File(['x'], 'mine.pdf')] as unknown as FileList;
    mouse($('#p'), 'change');
    await vi.advanceTimersByTimeAsync(11_000);
    expect(await done).toBe('busy');
    expect([...$('#p').files!].map((f) => f.name)).toEqual(['mine.pdf']);
  });
});

describe('a half-typed number or date is not empty (C4)', () => {
  const half = (el: Element) => Object.defineProperty(el, 'validity', { configurable: true, value: { badInput: true } });

  it('busy, and nothing is written', async () => {
    page('<label>Pick<input type="number" id="p"></label>');
    const t = target('Pick');
    half($('#p'));
    const input = vi.fn();
    $('#p').addEventListener('input', input);
    expect(await writeField(t, fill('5'))).toBe('busy');
    expect(input).not.toHaveBeenCalled();
  });

  it('not restored over, nor put back over', async () => {
    page('<label>Pick<input type="number" id="p"></label>');
    const t = target('Pick');
    expect(await writeField(t, fill('5'))).toBe('ok');
    half($('#p'));
    expect(await restore(t, '')).toBe(false);
    expect($('#p').value).toBe('5');
    delete ($('#p') as unknown as { validity?: unknown }).validity;
    $('#p').value = '';
    once('#p', 'input', (el) => {
      half(el);
      el.value = '7';
    });
    expect(await writeField(t, fill('5'))).toBe('refused');
    expect($('#p').value).toBe('7');
  });
});

describe('only keys in this field stop the put-back (I1)', () => {
  it('typing in another field since: what the page shows stays, in doubt', async () => {
    page('<label>Pick<input id="p"></label>');
    once('#p', 'change', (el) => (el.value = 'WRONG'));
    setTimeout(() => keyIn($('[name=name]')), 100);
    expect(await writeField(target('Pick'), fill('Ada'))).toBe('doubt');
    expect($('#p').value).toBe('WRONG');
  });

  it('a field the page emptied holds nothing to be in doubt about', async () => {
    page('<label>Pick<input id="p"></label>');
    once('#p', 'change', (el) => (el.value = ''));
    setTimeout(() => keyIn($('[name=name]')), 100);
    expect(await writeField(target('Pick'), fill('Ada'))).toBe('refused');
  });

  it('react-select moved by the page while the user types elsewhere: cleared', async () => {
    BOXES({ ...COUNTRY, wrong: { Mexico: 'Canada' } });
    setTimeout(() => keyIn($('[name=name]')), 100);
    expect(await writeField(target('Country'), fill('Mexico'))).toBe('refused');
    expect(shows('country')).toBe('');
  });
});

describe('focus the page moves is given back (I4)', () => {
  const HTML = '<label>Pick<input id="p"></label><label>Pick one<select id="s"><option value="">-</option><option>a</option></select></label><label>Other<input id="o"></label>';
  const move = () => $('#o').focus();

  it.each([['Pick'], ['Pick one']])('%s: back to the field the user was in', async (label) => {
    page(HTML);
    const t = target(label);
    once(label === 'Pick' ? '#p' : '#s', 'change', move);
    $('[name=name]').focus();
    expect(await writeField(t, fill('a'))).toBe('ok');
    expect(document.activeElement).toBe($('[name=name]'));
  });

  it('back in the same task, before the next key can land elsewhere', async () => {
    page(HTML);
    const t = target('Pick');
    once('#p', 'input', move);
    $('[name=name]').focus();
    const run = writeField(t, fill('a'));
    expect(document.activeElement).toBe($('[name=name]'));
    expect(await run).toBe('ok');
  });

  it('a page that redraws the focused box a moment later keeps the cursor in the new one (N2)', async () => {
    page(HTML);
    const t = target('Pick');
    $('[name=name]').focus();
    once('#p', 'input', () =>
      setTimeout(() => {
        const next = $('[name=name]').cloneNode() as HTMLInputElement;
        $('[name=name]').replaceWith(next);
        next.focus();
      }),
    );
    expect(await writeField(t, fill('a'))).toBe('ok');
    expect(document.activeElement).toBe($('[name=name]'));
  });

  it('nowhere stays nowhere', async () => {
    page(HTML);
    once('#p', 'input', move);
    await writeField(target('Pick'), fill('a'));
    expect(document.activeElement).toBe(document.body);
  });

  it.each([['the page’s', false], ['the user’s own key’s', true]])('a move after our dispatch is %s and stays (N1)', async (_whose, key) => {
    page(HTML);
    const t = target('Pick');
    $('[name=name]').focus();
    const run = writeField(t, fill('a'));
    // Set after the write: a slow machine would else run it before our own look after the dispatch.
    setTimeout(() => {
      if (key) keyIn($('[name=name]'));
      move();
    }, 100);
    expect(await run).toBe('ok');
    expect(document.activeElement).toBe($('#o'));
  });

  it('from nowhere, a field the user has typed into since stays theirs', async () => {
    page(HTML);
    setTimeout(() => (move(), keyIn($('#o'))), 100);
    await writeField(target('Pick'), fill('a'));
    expect(document.activeElement).toBe($('#o'));
  });

  it('where the user pressed stays', async () => {
    page(HTML);
    setTimeout(() => (press(), move()), 100);
    await writeField(target('Pick'), fill('a'));
    expect(document.activeElement).toBe($('#o'));
  });

  it('on restore too', async () => {
    page(HTML);
    const t = target('Pick');
    await writeField(t, fill('a'));
    once('#p', 'change', move);
    await restore(t, '');
    expect(document.activeElement).toBe(document.body);
  });

  it('moved by a pick in a dropdown', async () => {
    BOXES(COUNTRY);
    const t = target('Country');
    document.addEventListener('click', () => $('[name=name]').focus(), { once: true });
    expect(await writeField(t, fill('Mexico'))).toBe('ok');
    expect(document.activeElement).toBe(document.body);
  });
});

describe('a menu closes without a key (I3)', () => {
  it('writing: only the keys for the box itself', async () => {
    BOXES(COUNTRY);
    const keys: string[] = [];
    const on = (e: KeyboardEvent) => keys.push(e.key);
    document.addEventListener('keydown', on, true);
    onTestFinished(() => document.removeEventListener('keydown', on, true));
    await writeField(target('Country'), fill('Mexico'));
    expect(keys).toEqual(['ArrowDown']);
    expect(open('country')).toBe(false);
  });

  it('a box the user has moved on from is closed without taking the cursor', async () => {
    BOXES({ ...COUNTRY, slow: 500 });
    const focused = vi.fn();
    $('#country').addEventListener('focus', focused);
    setTimeout(() => (press(), $('[name=name]').focus()), 200);
    expect(await writeField(target('Country'), fill('Mexico'))).toBe('busy');
    expect(open('country')).toBe(false);
    expect(focused).not.toHaveBeenCalled();
  });
});

describe('opening a menu moves no scroll position (I2, I6)', () => {
  const scroller = () => {
    const el = $<HTMLElement>('#application-form');
    const at = { top: 40 };
    Object.defineProperty(el, 'scrollTop', { get: () => at.top, set: (v: number) => (at.top = v), configurable: true });
    el.scrollTo = ((o: ScrollToOptions) => (at.top = o.top as number)) as typeof el.scrollTo;
    return at;
  };
  /** react-select's menu placement: a scroll in steps, one a frame. */
  const animate = (at: { top: number }, painted: number[]) =>
    $('#country').addEventListener('keydown', () => {
      let step = 0;
      const next = () => {
        at.top = 100 + step;
        if (++step < 16) requestAnimationFrame(next);
      };
      next();
      const look = () => {
        painted.push(at.top);
        if (painted.length < 20) requestAnimationFrame(() => setTimeout(look));
      };
      queueMicrotask(() => requestAnimationFrame(() => setTimeout(look)));
    });

  it('an animated one is held back before each frame, to the end', async () => {
    // Frames and the hold's clock are one fake time: on a busy machine real frames outlast the hold.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'performance'] });
    BOXES(COUNTRY);
    const at = scroller();
    const painted: number[] = [];
    animate(at, painted);
    const run = writeField(target('Country'), fill('Mexico'));
    await vi.runAllTimersAsync();
    await run;
    expect(at.top).toBe(40);
    expect(painted.length).toBe(20);
    expect(new Set(painted.slice(1))).toEqual(new Set([40]));
  });

  it('a wheel since it opened: the position is theirs', async () => {
    BOXES({ ...COUNTRY, slow: 500 });
    const at = scroller();
    setTimeout(() => {
      noteInput({ isTrusted: true, type: 'wheel' });
      at.top = 400;
    }, 100);
    await writeField(target('Country'), fill('Mexico'));
    expect(at.top).toBe(400);
  });

  it('a scroll long after the menu opened, with no event to tell it by, is left', async () => {
    BOXES({ ...COUNTRY, slow: 900 });
    const at = scroller();
    // Nothing to type into: typing would open the menu's hold again.
    $('#country').setAttribute('maxlength', '0');
    // Timed from the menu opening: the hold (400 ms) is counted from there, and the pick gives up at 500 ms.
    $('#country').addEventListener('keydown', () => setTimeout(() => (at.top = 400), 450), { once: true });
    expect(await writeField(target('Country'), fill('Mexico'))).toBe('refused');
    expect(at.top).toBe(400);
  });
});

describe('a frame asks the page around it (I5)', () => {
  it('nothing opens until the page around is quiet', async () => {
    BOXES(COUNTRY);
    let quiet = false;
    const run = writeField(target('Country'), fill('Mexico'), async () => quiet);
    await wait(400);
    expect($('#country').dataset['opens']).toBeUndefined();
    quiet = true;
    expect(await run).toBe('ok');
  });

  it('idle waits for it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    await vi.advanceTimersByTimeAsync(10_000_000);
    let quiet = false;
    const done = vi.fn();
    void idle(async () => quiet).then(done);
    await vi.advanceTimersByTimeAsync(500);
    expect(done).not.toHaveBeenCalled();
    quiet = true;
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toHaveBeenCalled();
  });

  it('a frame that is told nothing is never idle; the top document is', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    await vi.advanceTimersByTimeAsync(10_000_000);
    const done = vi.fn();
    vi.stubGlobal('window', { top: null });
    onTestFinished(() => void vi.stubGlobal('window', globalThis));
    void idle().then(done);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(done).not.toHaveBeenCalled();
    vi.stubGlobal('window', globalThis);
    Object.assign(globalThis, { top: globalThis });
    await vi.advanceTimersByTimeAsync(200);
  });

  it('a box typed into only once the page around is quiet again', async () => {
    BOXES({ id: 'city', label: 'City', options: ['Paris'], async: true });
    const t = target('City');
    let asked = 0;
    const input = vi.fn();
    $('#city').addEventListener('input', input);
    expect(await writeField(t, fill('Paris'), async () => ++asked === 1)).toBe('busy');
    expect(input).not.toHaveBeenCalled();
  });

  it('the person starts while the page around is asked: not quiet', async () => {
    BOXES(COUNTRY);
    let asked = 0;
    const run = writeField(target('Country'), fill('Mexico'), async () => {
      if (++asked === 1) keyIn(document.body);
      return true;
    });
    await wait(400);
    expect($('#country').dataset['opens']).toBeUndefined();
    expect(await run).toBe('ok');
  });

  it('a restore that is no longer wanted while it waits empties nothing', async () => {
    BOXES(COUNTRY);
    const t = target('Country');
    expect(await writeField(t, fill('Mexico'))).toBe('ok');
    let quiet = false;
    const stop = new AbortController();
    const done = restore(t, '', async () => quiet, undefined, stop.signal);
    await wait(300);
    stop.abort();
    quiet = true;
    expect(await done).toBe(false);
    expect(readBack(t)).toBe('Mexico');
  });

  it('writeField and restore hand it on', async () => {
    BOXES(COUNTRY);
    const t = target('Country');
    const around = vi.fn(async () => true);
    await writeField(t, fill('Mexico'), around);
    expect(around).toHaveBeenCalled();
    around.mockClear();
    await restore(t, '', around);
    expect(around).toHaveBeenCalled();
  });
});

describe('a file takes its time (I7)', () => {
  const uploading = (after: number | null) => {
    document.body.innerHTML = `<form id="application-form">${NAME_EMAIL}${ghUpload('resume', 'Resume/CV', true)}</form>`;
    once('#resume', 'change', (el) => {
      const wrap = el.closest('.field-wrapper')!;
      el.files = [] as unknown as FileList;
      if (after !== null) setTimeout(() => (wrap.outerHTML = ghUploaded('resume', 'Resume/CV', 'cv.pdf')), after);
    });
    return target('Resume/CV *');
  };

  it('the name shown after a second: ok', async () => {
    const t = uploading(1_200);
    expect(await writeField(t, RESUME)).toBe('ok');
    expect(await restore(t, '')).toBe(false);
  });

  it.each([
    [9_000, 'ok'],
    [null, 'refused'],
  ])('the name shown after %s ms: %s', async (after, result) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame'] });
    const t = uploading(after);
    let done: string | undefined;
    void writeField(t, RESUME).then((r) => (done = r));
    await vi.advanceTimersByTimeAsync(8_500);
    expect(done).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(done).toBe(result);
  });
});

describe('minors', () => {
  const select = (inner: string) => {
    page(`<label>Pick<select id="p"><option value="">-</option>${inner}</select></label>`);
    return target('Pick');
  };

  it.each<[string, string, string]>([
    ['two that send other values', '<option value="u">Other</option><option value="c">Other</option>', 'refused'],
    ['two that are not written the same', '<option value="o">Other</option><option value="o">Other </option>', 'refused'],
    ['two that are the same', '<option value="o">Other</option><option value="o">Other</option>', 'ok'],
    ['a disabled one', '<option disabled>Other</option>', 'refused'],
    ['one of a disabled group', '<optgroup disabled><option>Other</option></optgroup>', 'refused'],
  ])('%s: %s', async (_case, html, result) => {
    expect(await writeField(select(html), fill('Other'))).toBe(result);
    expect($<HTMLSelectElement>('#p').selectedIndex).toBe(result === 'ok' ? 1 : 0);
  });

  it('a disabled placeholder can still be gone back to', async () => {
    page('<label>Pick<select id="p"><option value="" disabled selected>-</option><option>a</option></select></label>');
    const t = target('Pick');
    await writeField(t, fill('a'));
    expect(await restore(t, '')).toBe(true);
    expect($<HTMLSelectElement>('#p').selectedIndex).toBe(0);
  });

  it('two radios that read the same and send other values: neither', async () => {
    page('<fieldset><legend>Pick</legend><label><input type="radio" name="r" value="1">a</label><label><input type="radio" name="r" value="2">a</label></fieldset>');
    expect(await writeField(target('Pick'), fill('a'))).toBe('refused');
    expect(document.querySelectorAll(':checked')).toHaveLength(0);
  });

  it.each<[string, string]>([
    ['Other </li><li role="option">Other', 'refused'],
    ['Other</li><li role="option">Other', 'ok'],
  ])('a list with %s: %s', async (items, result) => {
    page('<div data-field-path="c"><label for="c">City</label><input id="c" role="combobox" aria-autocomplete="list" aria-controls="l"></div>');
    const t = target('City');
    $('#c').addEventListener('input', () => {
      if (!$('#c').value) return;
      document.body.insertAdjacentHTML('beforeend', `<ul id="l" role="listbox"><li role="option">${items}</li></ul>`);
      $('#l li').addEventListener('click', () => $('#l').remove());
    });
    expect(await writeField(t, fill('Other'))).toBe(result);
  }, 10_000);

  it.each<[string, string, string, string]>([
    ['the field', 'filter', 'opacity(0)', 'not-seen'],
    ['around it', 'filter', 'blur(1px) opacity(5%)', 'not-seen'],
    ['a faint one', 'filter', 'opacity(0.05)', 'not-seen'],
    ['half', 'filter', 'opacity(0.5)', 'ok'],
    ['a shadow', 'filter', 'drop-shadow(0px 0px 2px gray)', 'ok'],
  ])('filtered, %s: %s %s: %s', async (where, prop, value, result) => {
    page('<label>Pick<input id="p"></label>');
    // The dropdown test before this one: its menu counts as open for a moment more.
    await vi.waitUntil(() => !menuOpen());
    const t = target('Pick');
    (where === 'around it' ? $<HTMLElement>('form') : $<HTMLElement>('#p')).style.setProperty(prop, value);
    expect(await writeField(t, fill('a'))).toBe(result);
  });
});

it('O4: a Tab or Shift in a field is no sign the person changed it; a typed key is', async () => {
  page('<label>Pick<input id="p"></label>');
  const t = target('Pick');
  const key = (name: string) => noteInput({ isTrusted: true, type: 'keydown', key: name, composedPath: () => [t.el] });
  const at = performance.now();
  await wait(5);
  key('Tab');
  key('Shift');
  expect(touched(t, at)).toBe(false);
  key('a');
  expect(touched(t, at)).toBe(true);
});
