import { readFold, saveFold } from './folds';

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe('folds', () => {
  it('readFold returns undefined when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(readFold('k', 'a')).toBeUndefined();
  });
  it('saveFold does not throw when storage throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(() => saveFold('k', 'a', true)).not.toThrow();
  });
  it('saveFold then readFold round-trips and keeps other ids', () => {
    saveFold('k', 'a', true);
    saveFold('k', 'b', false);
    expect(readFold('k', 'a')).toBe(true);
    expect(readFold('k', 'b')).toBe(false);
    expect(readFold('k', 'c')).toBeUndefined();
    expect(JSON.parse(localStorage.getItem('k') ?? '')).toEqual({ a: true, b: false });
  });
  it('keeps each key apart', () => {
    saveFold('k1', 'a', true);
    expect(readFold('k2', 'a')).toBeUndefined();
  });
  it.each(['{bad', '[1]', 'null', '{"a":"yes"}', '{"a":1}'])('ignores %s', (raw) => {
    localStorage.setItem('k', raw);
    expect(readFold('k', 'a')).toBeUndefined();
  });
});

describe('saveFold over unreadable storage', () => {
  afterEach(() => localStorage.clear());
  it.each(['{bad', '[1]', 'null'])('starts afresh over %s', (raw) => {
    localStorage.setItem('k', raw);
    saveFold('k', 'a', true);
    expect(JSON.parse(localStorage.getItem('k') ?? '')).toEqual({ a: true });
  });
});
