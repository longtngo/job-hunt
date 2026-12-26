import { describe, expect, it } from 'vitest';
import { decodeEntities, htmlToText } from './feed';

describe('decodeEntities', () => {
  // m19: the entity map must not be reachable through the prototype chain - feed text is untrusted, and a bare
  // `ENTITIES[name]` lookup resolves keys like `constructor`/`toString` to Object.prototype members (a function
  // is not nullish, so `?? m` never fires) and injects native-code text into stored snippets. Unknown - and
  // prototype - keys stay literal, exactly like any other unrecognized entity.
  it('prototype-chain keys stay literal: &constructor; and &CONSTRUCTOR; are unknown entities', () => {
    const out = decodeEntities('A &constructor; B &CONSTRUCTOR; C &lt;D&gt;');
    expect(out).toBe('A &constructor; B &CONSTRUCTOR; C <D>');
    expect(out).not.toContain('function');
    expect(out).not.toContain('[native code]');
  });

  // m20: raw `&nbsp;` decodes to U+00A0 like any named entity (JS \s matches it, so htmlToText's collapse
  // folds it to a plain space). WWR itself double-escapes (&amp;nbsp;), so single-pass decode leaves the
  // literal text `&nbsp;` in its snippets - see the measurement note at feed.ts ENTITIES.
  it('decodes &nbsp; to U+00A0', () => {
    expect(decodeEntities('Acme&nbsp;Corp')).toBe('Acme\u00a0Corp');
  });

  it('decodes numeric references (decimal, hex, either case) and &hellip;', () => {
    expect(decodeEntities('Zone &#038; Co')).toBe('Zone & Co');
    expect(decodeEntities('a&#x27;b &#X4A;')).toBe("a'b J");
    expect(decodeEntities('more&hellip;')).toBe('more…');
  });

  it('decodes at both edges of each valid code point range', () => {
    expect(decodeEntities('&#1;&#xD7FF;&#xE000;&#x10FFFF;')).toBe(
      '\u0001\ud7ff\ue000\u{10ffff}',
    );
  });

  // feed text is untrusted: String.fromCodePoint throws RangeError out of range, which would fail the whole board
  it.each([
    '&#0;',
    '&#xD800;',
    '&#xDFFF;',
    '&#x110000;',
    '&#99999999999;',
    '&#;',
    '&#x;',
    '&#12a;',
  ])(
    'invalid numeric reference %s stays literal without spoiling its neighbours',
    (ref) => {
      expect(decodeEntities(`&amp; ${ref} &#65;`)).toBe(`& ${ref} A`);
    },
  );

  it('decodes once: an escaped numeric reference stays a literal reference', () => {
    expect(decodeEntities('&amp;#60;')).toBe('&#60;');
  });
});

describe('htmlToText', () => {
  it('drops left-to-right and right-to-left marks, raw or as numeric references, before trimming', () => {
    expect(htmlToText('\u200eConnectWise')).toBe('ConnectWise');
    expect(htmlToText('&#x200E; Acme\u200f Co &#8207;')).toBe('Acme Co');
  });

  // Board feeds are untrusted and capped at 2 MB: unclosed tags must not make the strip quadratic.
  it('strips 1 MB of unclosed tags in linear time', () => {
    const input = '<a'.repeat(500_000);
    const t0 = performance.now();
    const out = htmlToText(input);
    expect(performance.now() - t0).toBeLessThan(200);
    expect(out).toBe(input);
  });

  it.each([
    ['a <b>bold</b> c', 'a bold c'],
    ['C < 6 and D > 2', 'C < 6 and D > 2'],
    ['<a href="x">y</a>', 'y'],
    ['x <a', 'x <a'],
    ['<p>x</p> <a <b', 'x <a <b'],
    ['<a title="1<b">y</a>', 'y'],
  ])('strips tags only: %j', (html, text) => {
    expect(htmlToText(html)).toBe(text);
  });
});
