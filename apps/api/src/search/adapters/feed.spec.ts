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
});