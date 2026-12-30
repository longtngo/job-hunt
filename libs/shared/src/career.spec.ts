import { describe, expect, it } from 'vitest';
import { ItemState, normDates } from './career';

describe('normDates', () => {
  it.each([
    ['  may 2026 – december 2026 ', 'May 2026 - Dec 2026'],
    ['Sept. 2019 to now', 'Sep 2019 - Present'],
    ['2008-2009', '2008 - 2009'],
    ['2012', '2012'],
    ['May 2026 - 2026', 'May 2026 - 2026'],
    ['', ''],
  ])('reads %j', (typed, stored) => expect(normDates(typed)).toBe(stored));

  it.each(['Junk 2026', 'Ma 2026', 'Dec 2022 - Jan 2019', '2018 - 2019 - 2020', 'Present', 'since 2019', '2019 - soon'])('refuses %j', (typed) =>
    expect(normDates(typed)).toBeNull());
});

describe('ItemState', () => {
  const state = { id: 'c1', source: 'resume', status: 'in' };

  it('takes back a long line joined from many', () => expect(ItemState.safeParse({ ...state, src: 'a'.repeat(20_000), text: 'a'.repeat(20_000) }).success).toBe(true));

  it.each([
    ['id', 'a'.repeat(41)], ['box', 'a'.repeat(41)], ['src', 'a'.repeat(50_001)], ['text', 'a'.repeat(50_001)], ['adds', 'a'.repeat(50_001)],
    ['degree', 'a'.repeat(2001)], ['school', 'a'.repeat(2001)], ['year', 'a'.repeat(201)], ['name', 'a'.repeat(2001)], ['issuer', 'a'.repeat(2001)],
    ['skills', ['a'.repeat(201)]], ['skills', Array(501).fill('a')],
  ])('refuses %s past its limit', (key, value) => expect(ItemState.safeParse({ ...state, [key]: value }).success).toBe(false));
});
