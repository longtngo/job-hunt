import { initialOf } from './initial';

describe('initialOf', () => {
  it.each([
    ['Long Ngo', 'L'], ['lena', 'L'], ['ßen', 'ß'], ['(Ada) Lovelace', 'A'], ['​Zoe', 'Z'], ['🙂 Sam', '🙂'], ['李雷', '李'], ['7 Eleven', '7'],
  ])('%j -> %j', (name, want) => expect(initialOf(name)).toBe(want));

  it('a letter that uppercases to one grapheme gives that one', () => expect(['ǅ', 'Ǆ']).toContain(initialOf('ǆemal')));

  it.each([[''], ['  '], [null], [undefined], ['---'], ['​']])('%j -> null', (name) => expect(initialOf(name)).toBeNull());
});
