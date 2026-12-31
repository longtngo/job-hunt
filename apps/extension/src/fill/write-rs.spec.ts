// @vitest-environment jsdom
// Real react-select boxes, read and picked through the page helper.
import { rsAsk, rsHelper } from '@jh/shared';
import {
  mountBoxes,
  type RealBox,
} from '../../test/fixtures/forms/api-fixtures';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { noteInput, norm, readFields, restore, writeField } from './write';
import {
  $ as find,
  page,
  BOXES,
  wait,
  target,
  fill,
  press,
  mouse,
  setCover,
  shows,
  COUNTRY as COUNTRY_MIMIC,
} from '../../test/write-jsdom';

// A test's title prints its function's own source, so `$` is to be a plain local name in it.
const $ = find;

const show = (...boxes: RealBox[]) => {
  page('<div id="rs"></div>');
  mountBoxes($('#rs'), boxes);
};
const COUNTRY: RealBox = {
  id: 'country',
  label: 'Country',
  options: ['Canada', 'Chile'],
};
const optionsOf = () =>
  Object.fromEntries(
    readFields()
      .filter((f) => f.kind === 'combobox')
      .map((f) => [f.label, f.options]),
  );

describe('without the helper (first: it cannot be taken out of the document)', () => {
  it('a real box reads with no options (I4)', () => {
    show(COUNTRY);
    expect(optionsOf()).toEqual({ Country: [] });
  });
});

describe('the reader', () => {
  beforeEach(() => rsHelper());

  it('reads each box from its props, opening nothing and moving no focus (I1)', async () => {
    show(
      COUNTRY,
      {
        id: 'fruit',
        label: 'Fruit',
        options: [{ group: 'G1', options: ['Apple', 'Banana'] }, 'Carrot'],
      },
      {
        id: 'door',
        label: 'Door',
        options: ['Open', 'Closed'],
        disabled: ['Closed'],
      },
      { id: 'dup', label: 'Dup', options: ['Same', 'Same ', 'Other'] },
      {
        id: 'perks',
        label: 'Perks',
        options: ['Gym', 'Meals'],
        multi: true,
        plain: true,
      },
    );
    const focused = document.activeElement;
    expect(optionsOf()).toEqual({
      Country: ['Canada', 'Chile'],
      Fruit: ['Apple', 'Banana', 'Carrot'],
      Door: ['Open'],
      Dup: ['Same', 'Same', 'Other'],
      Perks: ['Gym', 'Meals'],
    });
    await wait(20); // the open log is a MutationObserver's
    expect([
      (globalThis as unknown as { rsLog: string[] }).rsLog,
      document.activeElement,
    ]).toEqual([[], focused]);
  });

  it('reads as the helper picks: a label read with odd spaces, controls and bidi marks is the one the pick finds (I3 parity)', () => {
    show({ id: 'q', label: 'Q', options: [' Ye\u202as\u0007  X\t', 'No'] });
    expect(optionsOf()).toEqual({ Q: ['Yes X', 'No'] });
    expect(rsAsk($('#q'), { op: 'pick', label: 'Yes X' })).toEqual({
      ok: true,
    });
  });

  it('a box whose page draws its own option text reads with no options; the box beside it still does', () => {
    show({ ...COUNTRY, id: 'code', label: 'Code', format: 'string' }, COUNTRY);
    expect(optionsOf()).toEqual({
      Code: [],
      Country: ['Canada', 'Chile'],
    });
  });

  it('a bidi mark between two spaces: one space, read and picked', async () => {
    show({ ...COUNTRY, options: ['Yes \u202a x', 'No'] });
    expect(optionsOf()).toEqual({ Country: ['Yes x', 'No'] });
    expect(await writeField(target('Country'), fill('Yes x'))).toBe('ok');
    expect(
      (globalThis as unknown as { rsValues: Record<string, string[]> })
        .rsValues['country'],
    ).toEqual(['Yes \u202a x']);
  });

  it('the helper, the reader and the writer read any mix of spaces, controls and bidi marks alike, and once is enough', () => {
    // \r, \v alone still part two words; \u0007, \u0085 and the bidi marks do not.
    const parts = [
      'a',
      ' ',
      '\n',
      '\t',
      '\r',
      '\v',
      '\u00a0',
      '\u0007',
      '\u0085',
      '\u202a',
      '\u2069',
    ];
    let all = [''];
    for (let i = 0; i < 3; i++)
      all = [...new Set(all.flatMap((s) => ['', ...parts].map((p) => s + p)))];
    // As they are (the ends), and between two letters (the middle).
    all = [...all, ...all.map((s) => `a${s}a`)];
    const want = all.map((t) =>
      [...t]
        .filter((c) => !['\u0007', '\u0085', '\u202a', '\u2069'].includes(c))
        .join('')
        .split(/[ \n\t\r\v\u00a0]+/)
        .filter(Boolean)
        .join(' '),
    );
    const helper = (labels: string[]) => {
      const el = document.createElement('input');
      Object.assign(el, {
        __reactFiber$x: {
          return: null,
          stateNode: {
            props: { options: labels, getOptionLabel: (o: string) => o },
            state: { selectValue: [] },
            selectOption: () => undefined,
            isOptionDisabled: () => false,
          },
        },
      });
      document.body.append(el);
      const got = rsAsk(el, { op: 'list' })?.['options'] as string[];
      el.remove();
      return got;
    };
    BOXES({ id: 'country', label: 'Country', options: ['Canada'] });
    let answer: string[] = [];
    $('#country').addEventListener('jh-rs-ask', () =>
      $('#country').dispatchEvent(
        new CustomEvent('jh-rs-said', {
          detail: JSON.stringify({ options: answer }),
        }),
      ),
    );
    /** The reader drops the empty ones. */
    const reader = (labels: string[]) => {
      answer = labels;
      return optionsOf()['Country'];
    };
    const full = want.filter(Boolean);
    expect(helper(all)).toEqual(want);
    expect(helper(want)).toEqual(want);
    expect(reader(all)).toEqual(full);
    expect(reader(full)).toEqual(full);
    expect(all.map(norm)).toEqual(want);
    expect(want.map(norm)).toEqual(want);
  });

  it.each<[string, string, string[]]>([
    ['an object', JSON.stringify({ options: { a: 1 } }), []],
    ['numbers', JSON.stringify({ options: [1, 2] }), []],
    ['not JSON', 'options', []],
    [
      'strings, normed, empty ones dropped',
      JSON.stringify({ options: ['  A\u202a ', '', 'B'] }),
      ['A', 'B'],
    ],
  ])(
    'a page that answers the ask itself, last, with %s (I8)',
    (_what, detail, want) => {
      BOXES({ id: 'country', label: 'Country', options: ['Canada'] }); // the mimic: no fiber, so only the page answers
      const say = (d: string) =>
        $('#country').dispatchEvent(
          new CustomEvent('jh-rs-said', { detail: d }),
        );
      $('#country').addEventListener('jh-rs-ask', () => {
        say(JSON.stringify({ options: ['first'] }));
        say(detail);
      });
      expect(optionsOf()).toEqual({ Country: want });
    },
  );
});

describe('the writer', () => {
  beforeEach(() => rsHelper());

  const values = () =>
    (globalThis as unknown as { rsValues: Record<string, string[]> }).rsValues;
  /** Every `type` event the document or window sees, as `read` reads it, until the test ends. */
  const record = (
    to: EventTarget,
    type: string,
    read: (e: Event) => string,
  ) => {
    const seen: string[] = [];
    const on = (e: Event) => void seen.push(read(e));
    to.addEventListener(type, on, true);
    onTestFinished(() => to.removeEventListener(type, on, true));
    return seen;
  };
  const keys = () =>
    record(document, 'keydown', (e) => (e as KeyboardEvent).key);
  const asks = () =>
    record(window, 'jh-rs-ask', (e) =>
      String(JSON.parse((e as CustomEvent).detail).op),
    );
  const box = (options: string[]): RealBox => ({ ...COUNTRY, options });

  it('picks through the helper on a box that opens only on trusted input, sending no key', async () => {
    show(COUNTRY);
    const sent = keys();
    expect(await writeField(target('Country'), fill('Canada'))).toBe('ok');
    expect(values()['country']).toEqual(['Canada']);
    expect(sent).toEqual([]);
    expect((globalThis as unknown as { rsLog: string[] }).rsLog).toEqual([
      'pick:country:Canada',
    ]);
  });

  it('a place the read options name is picked as that option', async () => {
    show(
      box([
        'Austin, Texas, United States',
        'Boston, Massachusetts, United States',
      ]),
    );
    expect(await writeField(target('Country'), fill('Austin, TX'))).toBe('ok');
    expect(values()['country']).toEqual(['Austin, Texas, United States']);
  });

  it('a short country name picks the country the read options name in full', async () => {
    show(box(['Canada', 'United States', 'United Kingdom']));
    expect(await writeField(target('Country'), fill('US'))).toBe('ok');
    expect(values()['country']).toEqual(['United States']);
  });

  it('a label the read did not list is never sent to the page; the keys are tried', async () => {
    show(COUNTRY);
    const t = target('Country');
    const sent = keys();
    const asked = asks();
    expect(await writeField(t, fill('Peru'))).toBe('refused');
    expect(asked).not.toContain('pick');
    expect(sent).toContain('ArrowDown');
    expect(values()['country']).toEqual([]);
  }, 10_000);

  it('the helper says no (two options read the same): the keys are tried, nothing is picked', async () => {
    show(box(['Same', 'Same ']));
    const sent = keys();
    expect(await writeField(target('Country'), fill('Same'))).toBe('refused');
    expect(sent).toContain('ArrowDown');
    expect(values()['country']).toEqual([]);
  }, 10_000);

  it('a pick the helper does not answer is no pick: the keys pick it', async () => {
    show({ ...COUNTRY, plain: true });
    const t = target('Country');
    const asked = asks();
    const mute = (e: Event) => {
      if (JSON.parse((e as CustomEvent).detail).op === 'pick')
        e.stopImmediatePropagation();
    };
    addEventListener('jh-rs-ask', mute, true);
    onTestFinished(() => removeEventListener('jh-rs-ask', mute, true));
    expect(await writeField(t, fill('Canada'))).toBe('ok');
    expect(asked).toContain('pick');
    expect(values()['country']).toEqual(['Canada']);
  }, 10_000);

  it('options that changed since the read: refused, nothing written', async () => {
    show(COUNTRY);
    const t = target('Country');
    mountBoxes($('#rs'), [box(['Peru'])]);
    expect(await writeField(t, fill('Canada'))).toBe('refused');
    expect(values()['country']).toEqual([]);
  }, 10_000);

  it('a page that answers the pick itself: only what the box shows counts', async () => {
    show(COUNTRY);
    const t = target('Country');
    const asked = asks();
    const forge = (e: Event) => {
      if (JSON.parse((e as CustomEvent).detail).op !== 'pick') return;
      e.stopImmediatePropagation();
      e.composedPath()[0].dispatchEvent(
        new CustomEvent('jh-rs-said', { detail: '{"ok":true}' }),
      );
    };
    addEventListener('jh-rs-ask', forge, true);
    onTestFinished(() => removeEventListener('jh-rs-ask', forge, true));
    expect(await writeField(t, fill('Canada'))).toBe('refused');
    expect(values()['country']).toEqual([]);
    expect(asked).not.toContain('clear'); // the box showed nothing of ours to take out
  });

  it('a box that cannot be seen is not picked through the helper either', async () => {
    show(COUNTRY);
    const t = target('Country');
    setCover(document.body);
    expect(await writeField(t, fill('Canada'))).toBe('not-seen');
    expect(values()['country']).toEqual([]);
  });

  it('a helper pick that leaves another option is taken out again', async () => {
    BOXES(COUNTRY_MIMIC); // no fiber: only the page answers
    const el = $('#country');
    el.addEventListener('jh-rs-ask', (e) => {
      const { op } = JSON.parse((e as CustomEvent).detail);
      if (op === 'clear') return;
      // Picks the first option, Canada, whatever was asked.
      if (op === 'pick')
        for (const key of ['ArrowDown', 'Enter'])
          el.dispatchEvent(
            new KeyboardEvent('keydown', { key, bubbles: true }),
          );
      el.dispatchEvent(
        new CustomEvent('jh-rs-said', {
          detail: JSON.stringify(
            op === 'pick' ? { ok: true } : { options: ['Canada', 'Mexico'] },
          ),
        }),
      );
    });
    expect(await writeField(target('Country'), fill('Mexico'))).toBe('refused');
    expect(shows('country')).toBe('');
  });

  it('a question renamed as the pick lands: gone, and the pick taken out', async () => {
    show(COUNTRY);
    const t = target('Country');
    const log = (globalThis as unknown as { rsLog: string[] }).rsLog;
    // The box logs from its onChange: renamed there, so the rename can never come before our pick.
    const push = log.push.bind(log);
    log.push = (...said) => {
      $('label[for=country]').textContent = 'Birth';
      return push(...said);
    };
    expect(await writeField(t, fill('Canada'))).toBe('gone');
    expect([...log]).toEqual(['pick:country:Canada', 'pick:country:']);
    expect(values()['country']).toEqual([]);
  });

  it('a helper pick waits while the person types elsewhere, and lands after', async () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'performance',
        'setInterval',
        'requestAnimationFrame',
      ],
    });
    show(COUNTRY);
    const t = target('Country');
    const name = $('[name=name]');
    name.focus();
    press();
    let done: string | undefined;
    const run = writeField(t, fill('Canada')).then((r) => (done = r));
    for (let i = 0; i < 32; i++) {
      name.value += 'a';
      noteInput({ isTrusted: true });
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(values()['country']).toEqual([]);
    name.blur();
    // In steps: React renders on a real task, which one long advance does not give it.
    for (let i = 0; i < 60; i++) await vi.advanceTimersByTimeAsync(100);
    await run;
    expect(done).toBe('ok');
    expect(name.value).toBe('a'.repeat(32));
  });

  describe('a page whose onChange moves the cursor to the phone number (Greenhouse Country)', () => {
    const PHONE_COUNTRY: RealBox = {
      id: 'dial',
      label: 'Dial code',
      options: ['Canada +2', 'United States +1'],
      format: 'flag',
      focusOnPick: 'phone',
    };
    const withPhone = (...boxes: RealBox[]) => {
      page(
        '<label>Phone<input type="tel" id="phone"></label><div id="rs"></div>',
      );
      mountBoxes($('#rs'), boxes);
    };

    it('both boxes are picked, and the cursor is not left in the phone number', async () => {
      withPhone(PHONE_COUNTRY, COUNTRY);
      expect(optionsOf()).toEqual({
        'Dial code': ['Canada +2', 'United States +1'],
        Country: ['Canada', 'Chile'],
      });
      const [first, second] = [target('Dial code'), target('Country')];
      expect(await writeField(first, fill('United States +1'))).toBe('ok');
      expect(document.activeElement).toBe(document.body);
      expect(await writeField(second, fill('Canada'))).toBe('ok');
      expect(values()).toEqual({
        dial: ['United States +1'],
        country: ['Canada'],
      });
    });

    it('a person who then goes to the phone number keeps the cursor there', async () => {
      withPhone(PHONE_COUNTRY);
      const t = target('Dial code');
      const phone = $('#phone');
      const log = (globalThis as unknown as { rsLog: string[] }).rsLog;
      const push = log.push.bind(log);
      // Their click, right after the pick: before the writer's last look at the cursor.
      log.push = (...said) => {
        queueMicrotask(() => {
          mouse(phone, 'pointerdown');
          phone.focus();
        });
        return push(...said);
      };
      expect(await writeField(t, fill('United States +1'))).toBe('ok');
      expect(document.activeElement).toBe(phone);
    });

    it('Undo does not leave the cursor in the phone number', async () => {
      withPhone(PHONE_COUNTRY);
      const t = target('Dial code');
      expect(await writeField(t, fill('United States +1'))).toBe('ok');
      $('#phone').blur();
      expect(await restore(t, '')).toBe(true);
      expect(values()['dial']).toEqual([]);
      expect(document.activeElement).toBe(document.body);
    });

    it('pressed from our panel (a closed tree, whose host takes no focus): picked and cleared, the cursor left nowhere', async () => {
      withPhone(PHONE_COUNTRY, COUNTRY);
      const host = document.body.appendChild(document.createElement('span'));
      host.setAttribute('data-jh-tags', '');
      const button = host
        .attachShadow({ mode: 'closed' })
        .appendChild(document.createElement('button'));
      const [first, second] = [target('Dial code'), target('Country')];
      button.focus();
      expect(document.activeElement).toBe(host);
      expect(await writeField(first, fill('United States +1'))).toBe('ok');
      expect(document.activeElement).toBe(document.body);
      expect(await writeField(second, fill('Canada'))).toBe('ok');
      button.focus();
      expect(await restore(first, '')).toBe(true);
      expect(document.activeElement).toBe(document.body);
      expect(await restore(second, '')).toBe(true);
      expect(values()).toEqual({ dial: [], country: [] });
    });
  });

  it('Undo empties a non-clearable single box; a multi is emptied by its Backspace (I11)', async () => {
    show(COUNTRY, {
      id: 'perks',
      label: 'Perks',
      options: ['Gym'],
      multi: true,
    });
    const one = target('Country');
    expect(await writeField(one, fill('Canada'))).toBe('ok');
    expect(await restore(one, '')).toBe(true);
    expect(values()['country']).toEqual([]);
    const many = target('Perks');
    expect(await writeField(many, fill('Gym'))).toBe('ok');
    expect(await restore(many, '')).toBe(true);
    expect(values()['perks']).toEqual([]);
  });
});
