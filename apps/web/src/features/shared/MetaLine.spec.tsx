import { render, screen } from '@testing-library/react';
import { job } from '../../test/fixtures';
import { MetaLine } from './MetaLine';

describe('MetaLine', () => {
  const TZ = process.env['TZ'];
  afterEach(() => {
    vi.useRealTimers();
    if (TZ === undefined) delete process.env['TZ'];
    else process.env['TZ'] = TZ;
  });
  const moved = '2026-11-26T03:01:00Z'; // 22:01 on Nov 25 in New York
  it.each([
    [{ status: 'ingested' }, '2026-11-26T04:59:00Z', 'Today in Inbox'],
    [{ status: 'initialized' }, '2026-11-26T05:01:00Z', '1 day in Inbox'], // a job still being read (or failed reading) is in the Inbox
    [{ status: 'applied' }, '2026-11-29T20:00:00Z', '4 days in Applied'],
    [{ status: 'done' }, '2026-11-26T04:59:00Z', 'Today in Done'],
    [{ status: 'done' }, '2026-11-26T05:01:00Z', '1 day in Done'], // past local midnight, though under 3 hours later
    [{ status: 'applied' }, '2026-11-25T04:00:00Z', 'Today in Applied'], // a browser clock behind the server's never reads "-1 days"
  ] as const)('days in status count local calendar days: %o at %s', (o, now, text) => {
    process.env['TZ'] = 'America/New_York';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    render(<MetaLine job={job(1, { ...o, statusChangedAt: moved })} />);
    expect(screen.getByText(text)).toBeTruthy();
  });

  it.each([['Remote', 'Remote'], ['remote ', 'Remote'], [' HYBRID', 'Hybrid']] as const)('a location %j that only repeats the work mode %j shows once', (location, workMode) => {
    render(<MetaLine job={job(1, { location, workMode })} />);
    expect(screen.getAllByText((t) => t.trim().toLowerCase() === workMode.toLowerCase())).toHaveLength(1);
  });
  it('a location that only contains the work mode still shows', () => {
    render(<MetaLine job={job(1, { location: 'Remote (US)', workMode: 'Remote' })} />);
    expect(screen.getByText('Remote (US)')).toBeTruthy();
  });
  it('a real place shows beside the work mode', () => {
    render(<MetaLine job={job(1, { location: 'Berlin', workMode: 'Remote' })} />);
    expect(screen.getByText('Remote')).toBeTruthy();
    expect(screen.getByText('Berlin')).toBeTruthy();
  });

  it('shows the short salary, not the posted one', () => {
    render(<MetaLine job={job(1, { salary: '$177,000.00 - $284,000.00', salaryShort: '$177K/yr - $284K/yr' })} />);
    expect(screen.getByText('$177K/yr - $284K/yr')).toBeTruthy();
    expect(screen.queryByText(/\$177,000\.00/)).toBeNull();
  });
});
