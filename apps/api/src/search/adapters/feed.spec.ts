import { describe, expect, it } from 'vitest';
import { decodeEntities } from './feed';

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
});
