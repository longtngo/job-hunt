import { job } from '../test/fixtures';
import { dayLabel, dueLabel, upNext } from './follow-up';

describe('follow-up', () => {
  it('dayLabel reads the stored day as that calendar day, in every timezone', () => {
    const TZ = process.env.TZ;
    try {
      for (const tz of ['America/Los_Angeles', 'Pacific/Kiritimati', 'UTC']) {
        process.env.TZ = tz;
        expect(dayLabel('2026-11-25'), tz).toBe('Wed, Nov 25');
        expect(dayLabel('2027-01-01', false), tz).toBe('Jan 1');
      }
    } finally {
      if (TZ === undefined) delete process.env.TZ;
      else process.env.TZ = TZ;
    }
  });

  it('dueLabel: due today, overdue by whole days, nothing for a later day', () => {
    expect(dueLabel('2026-11-22', '2026-11-22')).toBe('Due today');
    expect(dueLabel('2026-11-21', '2026-11-22')).toBe('1 day overdue');
    expect(dueLabel('2026-12-30', '2027-01-02')).toBe('3 days overdue');
    expect(dueLabel('2026-11-23', '2026-11-22')).toBeNull();
  });

  it('upNext: due or overdue, not archived, not Done, oldest first', () => {
    const today = '2026-11-22';
    const jobs = [
      job(1, { followUpOn: '2026-11-22' }),
      job(2, { followUpOn: '2026-11-23' }),
      job(3, { followUpOn: '2026-11-19', status: 'applied' }),
      job(4, { followUpOn: '2026-11-01', archived: true }),
      job(5, { followUpOn: '2026-11-01', status: 'done', outcome: 'Rejected' }),
      job(6),
      job(7, { followUpOn: '2025-12-31', status: 'screening' }),
    ];
    expect(upNext(jobs, today).map((j) => j.id)).toEqual([7, 3, 1]);
  });
});
