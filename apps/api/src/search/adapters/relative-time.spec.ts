// Idea 15 task 9: the brief's FIXED table for relative posted times (lane cards render "Just posted", "3 days ago", ...).
import { describe, expect, it } from 'vitest';
import { parseRelativePosted } from './relative-time';

const NOW = new Date('2026-12-07T00:00:00.000Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const WEEK = 604_800_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe('parseRelativePosted', () => {
  it('"Just posted" and "1 minute ago" map to now (the brief pins these two tokens)', () => {
    expect(parseRelativePosted('Just posted', NOW)).toEqual(NOW);
    expect(parseRelativePosted('just posted', NOW)).toEqual(NOW);
    expect(parseRelativePosted('  JUST POSTED\n', NOW)).toEqual(NOW);
    expect(parseRelativePosted('1 minute ago', NOW)).toEqual(NOW);
  });

  it('N minute/hour/day/week(s) ago -> now - N*unit (each unit and both singular/plural forms)', () => {
    expect(parseRelativePosted('1 minute ago', NOW)).toEqual(NOW); // the pinned token wins over the table row
    expect(parseRelativePosted('5 minutes ago', NOW)).toEqual(ago(5 * MIN));
    expect(parseRelativePosted('1 hour ago', NOW)).toEqual(ago(HOUR));
    expect(parseRelativePosted('3 hours ago', NOW)).toEqual(ago(3 * HOUR));
    expect(parseRelativePosted('1 day ago', NOW)).toEqual(ago(DAY));
    expect(parseRelativePosted('2 days ago', NOW)).toEqual(ago(2 * DAY));
    expect(parseRelativePosted('1 week ago', NOW)).toEqual(ago(WEEK));
    expect(parseRelativePosted('2 weeks ago', NOW)).toEqual(ago(2 * WEEK));
    expect(parseRelativePosted('54 hours ago', NOW)).toEqual(ago(54 * HOUR));
  });

  it('unparseable -> null, which passes windowing unfiltered (never a guessed date)', () => {
    for (const t of [
      'Yesterday', 'Today', '3 months ago', '30+ days ago', 'Just now', '5 minutes', 'ago 5 minutes',
      'minutes ago', '-2 days ago', '$5 ago', '|', '[', '*', '', '   ', '2 days in ago',
      '99999999999999999999 days ago', // overflow to an Invalid Date must still be null, not a poisoned date
    ]) {
      expect(parseRelativePosted(t, NOW), t).toBeNull();
    }
  });
});
