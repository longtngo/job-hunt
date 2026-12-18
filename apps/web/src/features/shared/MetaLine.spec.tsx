import { render, screen } from '@testing-library/react';
import { copy } from '@jh/shared';
import { job } from '../../test/fixtures';
import { MetaLine, WokeBadge } from './MetaLine';

describe('MetaLine', () => {
  // The API sends "Not listed" for a read post with no location or salary (jobs.service); an unread job sends null.
  it.each([
    ['as the API sends a hand job with neither', { location: copy.notListed, salary: copy.notListed, salaryShort: copy.notListed }],
    ['as null', { location: null, salary: null, salaryShort: null }],
  ] as const)('a missing location and salary each say which is missing, %s', (_, o) => {
    render(<MetaLine job={job(1, o)} />);
    expect(screen.getByText(copy.locationNotListed)).toBeTruthy();
    expect(screen.getByText(copy.salaryNotListed)).toBeTruthy();
    expect(screen.queryByText(copy.notListed)).toBeNull();
  });

  it('a known location and salary show as they are', () => {
    render(<MetaLine job={job(1, { location: 'Berlin', salaryShort: '$100k' })} />);
    expect(screen.getByText('Berlin')).toBeTruthy();
    expect(screen.getByText('$100k')).toBeTruthy();
    expect(screen.queryByText(/not listed/i)).toBeNull();
  });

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

  // The Inbox's To decide rows, the Board card and the detail all render this line: one wording for a job moved back.
  it.each([
    ['2026-11-26T04:59:00Z', 'Moved back by you today'],
    ['2026-11-29T20:00:00Z', 'Moved back by you Nov 25'],
  ] as const)('a job moved back out of Rejected reads when you moved it back, not its days in the Inbox: now %s', (now, text) => {
    process.env['TZ'] = 'America/New_York';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    render(<MetaLine job={job(1, { status: 'ingested', movedBack: true, statusChangedAt: moved })} />);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText(/in Inbox/)).toBeNull();
  });
  it.each([
    ['2026-11-26T04:59:00Z', 'Woke today'],
    ['2026-11-29T20:00:00Z', 'Woke Nov 25'],
  ] as const)('a woken job reads when it came back, not "Moved back by you" nor its days: now %s', (now, text) => {
    process.env['TZ'] = 'America/New_York';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    // movedBack is also set for a job woken into To decide (the server widens it); wokeAt wins.
    render(<MetaLine job={job(1, { status: 'ingested', movedBack: true, wokeAt: moved, statusChangedAt: moved })} />);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText(/Moved back/)).toBeNull();
    expect(screen.queryByText(/in Inbox/)).toBeNull();
    expect(screen.queryByText(/Back from snooze/)).toBeNull();
  });
  it('the Woke badge is a clock and the word Woke', () => {
    render(<WokeBadge />);
    expect(screen.getByText('Woke')).toBeTruthy();
    expect(document.querySelector('svg.lucide-clock[aria-hidden="true"]')).toBeTruthy();
  });
  it('a line given its own days keeps them over the woken wording', () => {
    render(<MetaLine job={job(1, { wokeAt: moved })} days="Moved to Done Nov 1" />);
    expect(screen.getByText('Moved to Done Nov 1')).toBeTruthy();
    expect(screen.queryByText(/Woke/)).toBeNull();
  });
  it('a line given its own days (a rejected card) keeps them over the moved-back wording', () => {
    render(<MetaLine job={job(1, { status: 'ingested', movedBack: true })} days="Moved to Done Nov 1" />);
    expect(screen.getByText('Moved to Done Nov 1')).toBeTruthy();
    expect(screen.queryByText(/Moved back/)).toBeNull();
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
