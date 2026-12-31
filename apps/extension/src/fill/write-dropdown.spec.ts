// @vitest-environment jsdom
// The writer: react-select, typeaheads and Ashby's questions.
import type { Field } from '@jh/shared/form-scan';
import { ASHBY_CSS, ASHBY_LIVE, typeahead } from '../../test/fixtures/forms/api-fixtures';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { gestureSince, noteInput, readBack, readFields, restore, writeField } from './write';
import { idle } from './dropdown';
import { wait, keyIn, press, $ as find, target, fill, NAME_EMAIL, page, load, BOXES, COUNTRY, shows, open, setCover, mouse } from '../../test/write-jsdom';

// A test's title prints its function's own source, so `$` is to be a plain local name in it.
const $ = find;

describe('react-select', () => {
  it('picks the exact option, which the page keeps, and takes it back', async () => {
    BOXES(COUNTRY);
    const t = target('Country');
    expect(await writeField(t, fill('Mexico'))).toBe('ok');
    expect(shows('country')).toBe('Mexico');
    expect(open('country')).toBe(false);
    expect(readBack(t)).toBe('Mexico');
    expect(await restore(t, '')).toBe(true);
    expect(shows('country')).toBe('');
  });

  it('cannot take back a box with no way to clear it', async () => {
    BOXES({ ...COUNTRY, clearable: false });
    const t = target('Country');
    await writeField(t, fill('Mexico'));
    expect(await restore(t, '')).toBe(false);
    expect(shows('country')).toBe('Mexico');
  });

  it('accepts a shorter text the box shows for a dial code', async () => {
    BOXES({ ...COUNTRY, options: ['Canada +1'], shown: { 'Canada +1': '+1' } });
    expect(await writeField(target('Country'), fill('Canada +1'))).toBe('ok');
  });

  it.each<[string, string, string]>([
    ['its own number', 'United States +1', 'ok'],
    ['another number', 'Canada +2', 'refused'],
  ])('"+ 1" shown with a space, for the option with %s: %s', async (_what, option, want) => {
    BOXES({ ...COUNTRY, options: [option], shown: { [option]: '+ 1' } });
    expect(await writeField(target('Country'), fill(option))).toBe(want);
  });

  it.each<[string, string, string]>([
    ['its own number', 'Jersey +44 1534', 'ok'],
    ['another number', 'Isle of Man +44 1624', 'refused'],
  ])('a number with a space inside, "+44 1534", for the option with %s: %s', async (_what, option, want) => {
    BOXES({ ...COUNTRY, options: [option], shown: { [option]: '+44 1534' } });
    expect(await writeField(target('Country'), fill(option))).toBe(want);
  });

  it('types into a box that lists only what is typed, and waits for a slow list', async () => {
    BOXES({ id: 'city', label: 'City', options: ['Paris', 'Paris, TX'], async: true, delay: 1_500 });
    expect(await writeField(target('City'), fill('Paris'))).toBe('ok');
    expect(shows('city')).toBe('Paris');
    expect(document.activeElement).toBe(document.body);
  }, 10_000);

  it('gives up on a list that takes too long, closed and empty', async () => {
    BOXES({ id: 'city', label: 'City', options: ['Paris'], async: true, delay: 5_000 });
    expect(await writeField(target('City'), fill('Paris'))).toBe('refused');
    expect(open('city')).toBe(false);
    expect($('#city').value).toBe('');
    expect(document.activeElement).toBe(document.body);
  }, 10_000);

  it('an option that is not there: refused, and the box beside it is untouched', async () => {
    BOXES(COUNTRY, { ...COUNTRY, id: 'other', label: 'Other', value: ['Canada'] });
    expect(await writeField(target('Country'), fill('Spain'))).toBe('refused');
    expect(shows('country')).toBe('');
    expect(open('country')).toBe(false);
    expect($('#country').value).toBe('');
    expect(shows('other')).toBe('Canada');
  }, 10_000);

  it('a page that moves the box to another option: refused and cleared', async () => {
    BOXES({ ...COUNTRY, wrong: { Mexico: 'Canada' } });
    expect(await writeField(target('Country'), fill('Mexico'))).toBe('refused');
    expect(shows('country')).toBe('');
  });

  it('a choice made after a pick of ours was refused stays', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame'] });
    BOXES({ ...COUNTRY, options: ['Canada', 'Mexico', 'Peru'], wrong: { Mexico: 'Canada' } });
    const run = writeField(target('Country'), fill('Mexico'));
    // The pick is judged at 300 ms; the scroll is held until 400 ms, and only then is our pick taken out.
    setTimeout(() => ($<HTMLElement>('.select__single-value').textContent = 'Peru'), 350);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await run).toBe('refused');
    expect(shows('country')).toBe('Peru');
  });

  it('an option they click during the read-back stays', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame'] });
    BOXES({ ...COUNTRY, options: ['Canada', 'Mexico', 'Peru'], wrong: { Mexico: 'Canada' } });
    const run = writeField(target('Country'), fill('Mexico'));
    setTimeout(() => {
      $('#country').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      const theirs = [...document.querySelectorAll<HTMLElement>('[role=option]')].find((o) => o.textContent === 'Peru') as HTMLElement;
      mouse(theirs);
      theirs.click();
    }, 100);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await run).toBe('refused');
    expect(shows('country')).toBe('Peru');
  });

  it('a value that arrives when no option was clicked stays', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame'] });
    BOXES(COUNTRY);
    // An option inside a link is never clicked: refused at once, with no pick of ours.
    const select = $<HTMLElement>('.select');
    const link = document.createElement('a');
    link.href = '#';
    select.replaceWith(link);
    link.append(select);
    const run = writeField(target('Country'), fill('Mexico'));
    // The scroll is still held: the box gets a value nobody clicked for it here (the page's own).
    setTimeout(() => {
      $('#country').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      ([...document.querySelectorAll<HTMLElement>('[role=option]')].find((o) => o.textContent === 'Canada') as HTMLElement).click();
    }, 200);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await run).toBe('refused');
    expect(shows('country')).toBe('Canada');
  });

  it('a box that cannot be seen is not even opened', async () => {
    BOXES(COUNTRY);
    const t = target('Country');
    setCover(document.body);
    expect(await writeField(t, fill('Mexico'))).toBe('not-seen');
    expect($('#country').dataset['opens']).toBeUndefined();
  });

  it('a box that holds a value is left', async () => {
    BOXES({ ...COUNTRY, value: ['Canada'] });
    expect(await writeField(target('Country'), fill('Mexico'))).toBe('busy');
    expect(shows('country')).toBe('Canada');
  });

  describe('between opening and picking', () => {
    const slow = () => BOXES({ ...COUNTRY, slow: 500 });
    const during = async (change: () => void, result: string) => {
      slow();
      const t = target('Country');
      setTimeout(change, 200);
      expect(await writeField(t, fill('Mexico'))).toBe(result);
      expect(shows('country')).toBe('');
      expect(open('country')).toBe(false);
    };

    it('the question is renamed: gone', () => during(() => ($('#country-label').textContent = 'Country of birth'), 'gone'));
    it('the address changes: gone', () => during(() => history.pushState(null, '', '/another-job'), 'gone'));
    it('it is covered: not-seen', () => during(() => (setCover(document.body)), 'not-seen'));
    it('the user goes to type elsewhere: busy, and keeps the cursor (I16)', async () => {
      await during(() => (press(), $('[name=name]').focus()), 'busy');
      expect(document.activeElement).toBe($('[name=name]'));
    });
  });

  it('the user types into the box itself: it is left to them', async () => {
    BOXES({ ...COUNTRY, slow: 500 });
    const el = $('#country');
    setTimeout(() => {
      press();
      el.focus();
      el.value = 'Ca';
      keyIn(el);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, 200);
    expect(await writeField(target('Country'), fill('Mexico'))).toBe('busy');
    expect(el.value).toBe('Ca');
    expect(document.activeElement).toBe(el);
  });

  it('nothing opens while the user types, and 32 characters typed meanwhile all stay (I16)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'setInterval', 'requestAnimationFrame'] });
    BOXES(COUNTRY);
    const t = target('Country');
    const name = $('[name=name]');
    name.focus();
    let done: string | undefined;
    const run = writeField(t, fill('Mexico')).then((r) => (done = r));
    for (let i = 0; i < 32; i++) {
      name.value += 'a';
      noteInput({ isTrusted: true });
      await vi.advanceTimersByTimeAsync(100);
    }
    expect($('#country').dataset['opens']).toBeUndefined();
    name.blur();
    await vi.advanceTimersByTimeAsync(6_000);
    await run;
    expect(done).toBe('ok');
    expect(name.value).toBe('a'.repeat(32));
  });

  it('a user who never stops: left after 60 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'setInterval', 'requestAnimationFrame'] });
    BOXES(COUNTRY);
    const t = target('Country');
    $('[name=name]').focus();
    let done: string | undefined;
    void writeField(t, fill('Mexico')).then((r) => (done = r));
    await vi.advanceTimersByTimeAsync(59_000);
    expect(done).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(done).toBe('busy');
  });

  it('goes back to an earlier choice', async () => {
    BOXES(COUNTRY);
    const t = target('Country');
    await writeField(t, fill('Mexico'));
    expect(await restore(t, 'Canada')).toBe(true);
    expect(shows('country')).toBe('Canada');
  });

  it('a shorter text that is no dial code is not the pick', async () => {
    BOXES({ ...COUNTRY, options: ['North Korea'], shown: { 'North Korea': 'Korea' } });
    expect(await writeField(target('Country'), fill('North Korea'))).toBe('refused');
    expect(shows('country')).toBe('');
  });

  it('a box the page fills meanwhile: busy, and its choice stays', async () => {
    BOXES({ ...COUNTRY, slow: 500 });
    const input = $('#country');
    const box = input.closest('.select__value-container')!;
    // The mimic repaints its box: the page's value is put back after each paint.
    setTimeout(() => {
      const hold = () => box.querySelector('.select__single-value') || box.insertAdjacentHTML('afterbegin', '<div class="select__single-value">Canada</div>');
      new MutationObserver(hold).observe(box, { childList: true });
      hold();
    }, 200);
    expect(await writeField(target('Country'), fill('Mexico'))).toBe('busy');
  });

  it('nothing is typed into a box renamed before the typing', async () => {
    BOXES({ id: 'city', label: 'City', options: ['Paris'], async: true });
    const input = vi.fn();
    $('#city').addEventListener('input', input);
    setTimeout(() => ($('#city-label').textContent = 'Birth city'), 100);
    expect(await writeField(target('City'), fill('Paris'))).toBe('gone');
    expect(input).not.toHaveBeenCalled();
  });

  it('every scroller around the box is put back', async () => {
    BOXES(COUNTRY);
    const scroller = $<HTMLElement>('#application-form');
    let top = 40;
    Object.defineProperty(scroller, 'scrollTop', { get: () => top, set: (v: number) => (top = v), configurable: true });
    scroller.scrollTo = ((o: ScrollToOptions) => (top = o.top as number)) as typeof scroller.scrollTo;
    // react-select scrolls its menu into view.
    $('#country').addEventListener('keydown', () => (top = 300));
    await writeField(target('Country'), fill('Mexico'));
    expect(top).toBe(40);
  });

  it('gives focus back to what had it', async () => {
    BOXES({ id: 'city', label: 'City', options: ['Paris'], async: true });
    document.body.insertAdjacentHTML('beforeend', '<button id="b">b</button>');
    $<HTMLElement>('#b').focus();
    expect(await writeField(target('City'), fill('Paris'))).toBe('ok');
    expect(document.activeElement).toBe($('#b'));
  });

  it.each<[string, () => HTMLElement, boolean]>([
    ['a ticked box', () => $('#x [type=checkbox]'), false],
    ['a text area', () => $('#x textarea'), true],
    ['a select', () => $('#x select'), true],
    ['an editable block', () => $('#x [contenteditable]'), true],
    ['a field in a component of the page', () => $<HTMLElement>('#host').shadowRoot!.querySelector('input') as HTMLElement, true],
  ])('%s with focus holds a dropdown: %s', async (_case, el, holds) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame'] });
    await vi.advanceTimersByTimeAsync(10_000_000);
    document.body.innerHTML = '<div id="x"><input type="checkbox"><textarea></textarea><select></select><div contenteditable tabindex="0">a</div></div><div id="host"></div>';
    $<HTMLElement>('#host').attachShadow({ mode: 'open' }).innerHTML = '<input>';
    // jsdom has no isContentEditable.
    Object.defineProperty($<HTMLElement>('[contenteditable]'), 'isContentEditable', { value: true });
    el().focus();
    const done = vi.fn();
    void idle().then(done);
    await vi.advanceTimersByTimeAsync(500);
    expect(done.mock.calls.length).toBe(holds ? 0 : 1);
    (document.activeElement as HTMLElement).blur();
    $<HTMLElement>('#host').shadowRoot!.querySelector('input')!.blur();
    await vi.advanceTimersByTimeAsync(500);
    expect(done).toHaveBeenCalled();
  });

  it('two at once: one menu after the other', async () => {
    BOXES({ ...COUNTRY, slow: 200 }, { ...COUNTRY, id: 'other', label: 'Other', slow: 200 });
    const [a, b] = [target('Country'), target('Other')];
    let most = 0;
    const look = setInterval(() => (most = Math.max(most, document.querySelectorAll('.select__menu').length)), 10);
    onTestFinished(() => clearInterval(look));
    expect(await Promise.all([writeField(a, fill('Mexico')), writeField(b, fill('Canada'))])).toEqual(['ok', 'ok']);
    expect(most).toBe(1);
  });

  it.each(['data-jh-corner', 'data-jh-plus', 'data-jh-tags', 'data-theirs'])('a press, a key or a click on a %s host: theirs only when the host is not ours', async (mark) => {
    document.body.innerHTML = `<span ${mark}></span>`;
    await wait(5);
    const at = performance.now() - 1;
    for (const type of ['pointerdown', 'keydown', 'click']) noteInput({ isTrusted: true, type, composedPath: () => [$('span'), document.body] });
    expect(gestureSince(at)).toBe(mark === 'data-theirs');
  });

  it('idle: only trusted keys count, and a focused field holds it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame'] });
    page('<button>b</button>');
    // Past any key an earlier test stamped with the real clock.
    await vi.advanceTimersByTimeAsync(10_000_000);
    const done = vi.fn();
    noteInput({ isTrusted: false });
    void idle().then(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalled();
    for (const block of [() => noteInput({ isTrusted: true }), () => $('[name=name]').focus()]) {
      done.mockClear();
      block();
      void idle().then(done);
      await vi.advanceTimersByTimeAsync(900);
      expect(done).not.toHaveBeenCalled();
      $('[name=name]').blur();
      await vi.advanceTimersByTimeAsync(300);
      expect(done).toHaveBeenCalled();
    }
    done.mockClear();
    $<HTMLElement>('button').focus();
    void idle().then(done);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(done).toHaveBeenCalled();
  });
});

describe('a typeahead', () => {
  const box = (o: Parameters<typeof typeahead>[0]) => {
    load(typeahead(o).replace('<form onsubmit="return false">', `<form onsubmit="return false">${NAME_EMAIL}`));
    return target(o.label ?? 'Select your country');
  };
  const value = () => $('#ta').value;

  it.each<[string, Parameters<typeof typeahead>[0]]>([
    ['at once', { options: ['Canada', 'Chile'] }],
    ['after a debounced lookup', { options: ['Canada'], listDelay: 800 }],
    ['after a stale list', { options: ['Canada'], staleList: 400 }],
  ])('picks an option that shows %s and gives focus back', async (_case, o) => {
    const t = box(o);
    expect(await writeField(t, fill('Canada'))).toBe('ok');
    expect(value()).toBe('Canada');
    expect(document.activeElement).toBe(document.body);
  });

  it.each<[string, Parameters<typeof typeahead>[0]]>([
    ['with no list', { options: null }],
    ['with no exact option', { options: ['Canada East'] }],
    ['whose click does nothing', { options: ['Canada', 'Chile'], inertClick: true }],
    ['whose click empties it', { options: ['Canada'], readBack: 'empty' }],
  ])('a box %s: refused and left empty', async (_case, o) => {
    const t = box(o);
    expect(await writeField(t, fill('Canada'))).toBe('refused');
    expect(value()).toBe('');
    expect(document.activeElement).toBe(document.body);
  }, 10_000);

  it('a box whose page completes the typed text as it is left: emptied', async () => {
    const t = box({ options: ['Canada East'] });
    $('#ta').addEventListener('blur', () => ($('#ta').value = 'Canada East'), { once: true });
    expect(await writeField(t, fill('Canada'))).toBe('refused');
    expect(value()).toBe('');
  }, 10_000);

  it('a box whose click does nothing and that completes the text as it is left: emptied', async () => {
    const t = box({ options: ['Canada', 'Chile'], inertClick: true });
    $('#ta').addEventListener('blur', () => ($('#ta').value = 'Canada East'), { once: true });
    expect(await writeField(t, fill('Canada'))).toBe('refused');
    expect(value()).toBe('');
  }, 10_000);

  it("picks the user's place from a list that writes it its own way", async () => {
    const options = [
      'Houston, Texas, United States',
      'Houston, Mississippi, United States',
      'Houston, Missouri, United States',
      'Houston, British Columbia, Canada',
      'Houston, Alaska, United States',
    ];
    const t = box({ options });
    expect(await writeField(t, fill('Houston, TX'))).toBe('ok');
    expect(value()).toBe(options[0]);
  });

  it('picks the country a short name stands for', async () => {
    const t = box({ options: ['Canada', 'United States', 'United Kingdom'] });
    expect(await writeField(t, fill('US'))).toBe('ok');
    expect(value()).toBe('United States');
  });

  it('takes no place from a list still changing', async () => {
    const t = box({ options: ['Houston, Texas, United States'], staleList: 150 });
    // The list shown first names the country only.
    $('#ta').addEventListener('input', () => ($<HTMLElement>('[role=option]').textContent = 'United States'));
    expect(await writeField(t, fill('Houston, TX'))).toBe('ok');
    expect(value()).toBe('Houston, Texas, United States');
  });

  it('waits while its options are disabled', async () => {
    const t = box({ options: ['Canada', 'Chile'], resort: true });
    const at: number[] = [];
    document.addEventListener('click', () => at.push(performance.now()), { capture: true, once: true });
    const started = performance.now();
    expect(await writeField(t, fill('Canada'))).toBe('ok');
    expect(at[0] - started).toBeGreaterThan(500);
  });

  it('skips an option the page hides', async () => {
    const t = box({ options: ['Canada'], hidden: 'Canada' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(await writeField(t, fill('Canada'))).toBe('ok');
    // The mimic's real option says it was clicked; the hidden one has no handler.
    expect(log).toHaveBeenCalledWith('jh-click');
  });

  it('with transparent text: not-seen, nothing typed', async () => {
    const t = box({ options: ['Canada'] });
    $<HTMLElement>('#ta').style.color = 'rgba(0, 0, 0, 0)';
    expect(await writeField(t, fill('Canada'))).toBe('not-seen');
    expect(value()).toBe('');
  });

  it('covered once the text is typed: not-seen, and the text is taken out', async () => {
    const t = box({ options: ['Canada'], listDelay: 600 });
    setTimeout(() => (setCover(document.body)), 300);
    expect(await writeField(t, fill('Canada'))).toBe('not-seen');
    expect(value()).toBe('');
    expect(document.activeElement).toBe(document.body);
  });

  it('emptying it on undo leaves no list open and no focus on it', async () => {
    const t = box({ options: ['Canada'] });
    await writeField(t, fill('Canada'));
    expect(await restore(t, '')).toBe(true);
    expect(value()).toBe('');
    expect(document.activeElement).toBe(document.body);
  });

  it('never types more than maxlength', async () => {
    const t = box({ options: ['Canada'] });
    $('#ta').maxLength = 3;
    const input = vi.fn();
    $('#ta').addEventListener('input', input);
    expect(await writeField(t, fill('Canada'))).toBe('refused');
    expect(input).not.toHaveBeenCalled();
  });
});

describe('Ashby’s captured questions', () => {
  it('a radio group and a Yes/No pair', async () => {
    load(`${ASHBY_CSS}<form>${NAME_EMAIL}${ASHBY_LIVE.radio}${ASHBY_LIVE.yesno}</form>`);
    const fields = readFields();
    const radio = fields.find((f) => f.kind === 'radio') as Field;
    const pair = fields.find((f) => f.kind === 'buttons') as Field;
    // The capture carries no script: what Ashby's does with a press.
    for (const b of document.querySelectorAll('button')) {
      b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', () => b.setAttribute('aria-pressed', 'true'));
    }
    const at = (f: Field) => ({ el: $(`[data-jh-f="${f.id}"]`) as Element, field: f });
    expect(await writeField(at(radio), fill(radio.options[1]))).toBe('ok');
    expect(await writeField(at(pair), fill(pair.options[0]))).toBe('ok');
    expect(readBack(at(radio))).toBe(radio.options[1]);
    expect(readBack(at(pair))).toBe(pair.options[0]);
  });
});
