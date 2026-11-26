import { job } from '../../test/fixtures';
import { doneHideDays, isOld, visibleDone } from './doneFilter';

const now = Date.parse('2026-11-20T12:00:00Z');
const ago = (d: number) => new Date(now - d * 86_400_000).toISOString();
const done = (id: number, d: number) => job(id, { status: 'done', statusChangedAt: ago(d) });

describe('visibleDone', () => {
  const jobs = [done(1, 6), done(2, 8), done(3, 7)];
  it('N=7: 6 d old visible, 8 d old hidden, exactly 7 d visible (more than N hides)', () => {
    expect(visibleDone(jobs, now, 7, false).map((j) => j.id)).toEqual([1, 3]);
  });
  it('showOld returns everything', () => {
    expect(visibleDone(jobs, now, 7, true).map((j) => j.id)).toEqual([1, 2, 3]);
  });
  it('an unparseable date is kept visible, never hidden', () => {
    const bad = job(4, { status: 'done', statusChangedAt: 'garbage' });
    expect(isOld(bad, now, 7)).toBe(false);
    expect(visibleDone([bad], now, 7, false)).toEqual([bad]);
  });
  it('counts local calendar days, as the card says: a move at 22:01 is 1 day old at 00:01 and 2 days old the next midnight', () => {
    const TZ = process.env['TZ'];
    process.env['TZ'] = 'America/New_York';
    try {
      const late = job(5, { status: 'done', statusChangedAt: '2026-11-26T03:01:00Z' }); // 22:01 on Nov 25 in New York
      expect(isOld(late, Date.parse('2026-11-27T04:59:00Z'), 1)).toBe(false); // 23:59 on Nov 26: 1 day, exactly N
      expect(isOld(late, Date.parse('2026-11-27T05:01:00Z'), 1)).toBe(true); // 00:01 on Nov 27: 2 days, though only 26 hours
    } finally {
      if (TZ === undefined) delete process.env['TZ'];
      else process.env['TZ'] = TZ;
    }
  });
  it('days comes from the argument', () => {
    expect(visibleDone(jobs, now, 3, false)).toEqual([]);
  });
});

describe('doneHideDays', () => {
  afterEach(() => localStorage.clear());
  it('defaults to 7; reads a positive integer', () => {
    expect(doneHideDays()).toBe(7);
    localStorage.setItem('jh.doneHideDays', '14');
    expect(doneHideDays()).toBe(14);
  });
  it.each(['0', '-3', 'abc', '2.5', ''])('falls back to 7 for %j', (v) => {
    localStorage.setItem('jh.doneHideDays', v);
    expect(doneHideDays()).toBe(7);
  });
  it('falls back to 7 when storage throws', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(doneHideDays()).toBe(7);
    spy.mockRestore();
  });
});
