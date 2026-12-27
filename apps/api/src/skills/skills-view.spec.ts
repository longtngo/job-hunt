import { words } from './skills-view';

describe('words of a skill name', () => {
  it('drops the dots a word ends in', () => {
    expect(words('Knows Go... and ASP.NET.')).toEqual(['know', 'go', 'and', 'asp', '.net']);
  });

  it('takes a long run of dots inside a word in linear time', () => {
    const name = `a${'.'.repeat(100_000)}b`;
    const start = performance.now();
    words(name);
    expect(performance.now() - start).toBeLessThan(50);
  });
});
