// @vitest-environment jsdom
// Backlog 306: the reader takes a radiogroup of buttons a page draws itself (no native input), and the gap finder reads
// a required star the page draws with CSS. jsdom has no layout and no pseudo-element styles, so the stand-ins are the
// writer's and the star's content is stubbed; what real layout decides is in test/fill-drawn-radios.chrome.spec.ts.
import { quietScan, scanArgs } from '@jh/shared/form-scan';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gaps, readFields } from './write';
import { page } from '../../test/write-jsdom';

/** A question and a radiogroup of buttons the page draws, as Rippling does: each button its own words. */
const drawn = (id: string, question: string, words: string[], more = '', star = '') =>
  `<p id=${id}>${question} ${star}</p><div role=radiogroup aria-labelledby=${id} ${more}>${words
    .map((w) => `<div role=radio tabindex=0 aria-label="${w}" aria-checked="false">${w}</div>`)
    .join('')}</div>`;

describe('the reader takes a radiogroup the page draws', () => {
  it('four buttons with their own words become a radio field, and the gap is gone', () => {
    page(drawn('q1', 'Do you have 10 years of experience?', ['Strong No', 'No', 'Yes', 'Strong Yes']));
    const fields = readFields();
    const field = fields.find((f) => f.kind === 'radio' && f.label === 'Do you have 10 years of experience?');
    expect(field).toMatchObject({ kind: 'radio', options: ['Strong No', 'No', 'Yes', 'Strong Yes'], required: false, found: true });
    expect(gaps().some((g) => g.label === 'Do you have 10 years of experience?')).toBe(false);
  });

  it.each<[string, string, string[]]>([
    ['two buttons with the same words are no choice', 'q', ['Yes', 'Yes']],
    ['one button is no group', 'q', ['Yes']],
    ['a wordless button is no choice', 'q', ['Yes', '']],
  ])('not taken: %s', (_name, id, words) => {
    page(drawn(id, 'Do you have experience?', words));
    expect(readFields().some((f) => f.kind === 'radio' && f.label === 'Do you have experience?')).toBe(false);
  });

  it('not taken: a button switched off', () => {
    page(`<p id=q>Do you have experience? </p><div role=radiogroup aria-labelledby=q><div role=radio tabindex=0 aria-disabled="true" aria-label="Yes">Yes</div><div role=radio tabindex=0 aria-label="No">No</div></div>`);
    expect(readFields().some((f) => f.kind === 'radio' && f.label === 'Do you have experience?')).toBe(false);
  });

  it('not taken: a group in a link', () => {
    page(`<p id=q>Do you have experience? </p><a href="/x"><div role=radiogroup aria-labelledby=q><div role=radio tabindex=0 aria-label="Yes">Yes</div><div role=radio tabindex=0 aria-label="No">No</div></div></a>`);
    expect(readFields().some((f) => f.kind === 'radio' && f.label === 'Do you have experience?')).toBe(false);
  });

  it('not taken: a group in a button that sends', () => {
    page(`<p id=q>Do you have experience? </p><button><div role=radiogroup aria-labelledby=q><div role=radio tabindex=0 aria-label="Yes">Yes</div><div role=radio tabindex=0 aria-label="No">No</div></div></button>`);
    expect(readFields().some((f) => f.kind === 'radio' && f.label === 'Do you have experience?')).toBe(false);
  });

  it('not taken: a question with no words', () => {
    page(`<div role=radiogroup><div role=radio tabindex=0 aria-label="Yes">Yes</div><div role=radio tabindex=0 aria-label="No">No</div></div>`);
    expect(readFields().some((f) => f.kind === 'radio' && f.options.join() === 'Yes,No')).toBe(false);
  });

  it('native radios and switches stay as the reader reads them, not taken here', () => {
    page(`<p id=q>Do you have experience? </p><div role=radiogroup aria-labelledby=q><input type=radio name=n value=Yes><input type=radio name=n value=No></div>`);
    // The reader reads the native pair itself; the drawn path makes no second field of it.
    expect(readFields().filter((f) => f.kind === 'radio' && f.label === 'Do you have experience?')).toHaveLength(1);
  });
});

describe('the gap finder reads a star drawn with CSS', () => {
  // jsdom answers no pseudo-element styles; the star's content is stubbed by class, as the page's CSS would draw it.
  const jh = window.getComputedStyle;
  afterEach(() => vi.stubGlobal('getComputedStyle', jh));
  const starred = (inner: string) => {
    page(inner);
    vi.stubGlobal('getComputedStyle', (el: Element, pseudo?: string) => {
      const base = jh(el) as CSSStyleDeclaration;
      if (!pseudo) return base;
      const content = el.matches('.st') ? '"*"' : 'none';
      return new Proxy(base, { get: (t, p) => (p === 'content' ? content : Reflect.get(t, p)) });
    });
    return quietScan(scanArgs({ formKnown: false, written: {}, nextId: 1 })).gaps;
  };

  it('an empty element drawing a star after the question makes it required', () => {
    const gaps = starred(drawn('q', 'Do you have 10 years of experience?', ['Yes', 'No'], '', '<span class=st></span>'));
    expect(gaps).toContainEqual({ id: expect.any(String), label: 'Do you have 10 years of experience?', required: true, kind: 'choice' });
  });

  it('the question without a star is not required', () => {
    const gaps = starred(drawn('q', 'Have you worked with leadership?', ['Yes', 'No']));
    expect(gaps).toContainEqual({ id: expect.any(String), label: 'Have you worked with leadership?', required: false, kind: 'choice' });
  });

  it('a star that belongs to the next question is not this one\'s', () => {
    const gaps = starred(
      drawn('q1', 'Do you have experience?', ['Yes', 'No']) + drawn('q2', 'Have you worked with leadership?', ['Yes', 'No'], '', '<span class=st></span>'),
    );
    expect(gaps.find((g) => g.label === 'Do you have experience?')?.required).toBe(false);
    expect(gaps.find((g) => g.label === 'Have you worked with leadership?')?.required).toBe(true);
  });
});