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
});
