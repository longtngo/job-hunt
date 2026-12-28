import { storedRun } from './stored-json';

describe('storedRun', () => {
  it('keeps lastUrl and reopenOf', () => {
    const r = storedRun('{"lastUrl":"https://x.example/a","reopenOf":7}');
    expect(r?.lastUrl).toBe('https://x.example/a');
    expect(r?.reopenOf).toBe(7);
  });

  it.each([5, '', null])('drops lastUrl %j', (lastUrl) => {
    expect(storedRun(JSON.stringify({ lastUrl }))).not.toHaveProperty('lastUrl');
  });

  it.each(['7', 0, -1, 1.5, null])('drops reopenOf %j', (reopenOf) => {
    expect(storedRun(JSON.stringify({ reopenOf }))).not.toHaveProperty('reopenOf');
  });
});
