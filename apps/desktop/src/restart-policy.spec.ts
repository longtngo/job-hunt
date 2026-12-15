import { RestartPolicy } from './restart-policy';

describe('RestartPolicy', () => {
  it('backs off 1s, 5s, 30s then gives up', () => {
    const p = new RestartPolicy();
    expect(p.next(0)).toEqual({ action: 'restart', delayMs: 1000 });
    expect(p.next(10)).toEqual({ action: 'restart', delayMs: 5000 });
    expect(p.next(20)).toEqual({ action: 'restart', delayMs: 30000 });
    expect(p.next(30)).toEqual({ action: 'give-up' });
    expect(p.next(299_999)).toEqual({ action: 'give-up' });
  });
  it('restarts again once the entries are 5 minutes old', () => {
    const p = new RestartPolicy();
    p.next(0);
    p.next(1);
    p.next(2);
    expect(p.next(299_999)).toEqual({ action: 'give-up' }); // t=0 is 299.999 s old: still counted
    expect(p.next(300_000)).toEqual({ action: 'restart', delayMs: 30000 }); // t=0 aged out; 1 and 2 remain
  });
  it('does not count a give-up as a restart', () => {
    const p = new RestartPolicy();
    for (let i = 0; i < 3; i++) p.next(i);
    for (let i = 0; i < 50; i++) p.next(1000 + i);
    expect(p.next(300_000)).toEqual({ action: 'restart', delayMs: 30000 }); // 0 aged out; 1, 2 remain; give-ups left no entries
  });
});
