import { render, screen } from '@testing-library/react';
import { job } from '../../test/fixtures';
import { MetaLine } from './MetaLine';

describe('MetaLine', () => {
  it.each([
    [{ status: 'ingested', daysInStatus: 0 }, 'Today in Inbox'],
    [{ status: 'initialized', daysInStatus: 1 }, '1 day in Inbox'], // a job still being read (or failed reading) is in the Inbox
    [{ status: 'applied', daysInStatus: 4 }, '4 days in Applied'],
    [{ status: 'done', daysInStatus: 0 }, 'Today in Done'],
  ] as const)('days in status reads as words: %o', (o, text) => {
    render(<MetaLine job={job(1, o)} />);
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
});
