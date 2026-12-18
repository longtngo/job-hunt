import { describe, expect, it } from 'vitest';
import { inHowLong } from './snooze';

const MIN = 60_000, HOUR = 60 * MIN;
const at = (ms: number) => inHowLong(new Date(1_000_000 + ms), 1_000_000);

describe('inHowLong', () => {
  it('minutes under an hour, never below 1', () => {
    expect([at(5 * MIN), at(59 * MIN), at(59 * MIN + 59_000), at(10_000)]).toEqual(['in 5 min', 'in 59 min', 'in 59 min', 'in 1 min']);
  });
  it('whole hours (floor) from an hour up to 2 days', () => {
    expect([at(HOUR), at(90 * MIN), at(47 * HOUR + 59 * MIN)]).toEqual(['in 1 h', 'in 1 h', 'in 47 h']);
  });
  it('whole days (floor) from 2 days', () => {
    expect([at(48 * HOUR), at(60 * HOUR), at(72 * HOUR), at(366 * 24 * HOUR)]).toEqual(['in 2 d', 'in 2 d', 'in 3 d', 'in 366 d']);
  });
});
