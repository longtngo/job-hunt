import { describe, expect, it } from 'vitest';
import { canMove, isSystemStatus, SNOOZABLE, STATUSES } from './schemas';

describe('canMove', () => {
  it('lets exactly these states be snoozed', () => {
    expect(SNOOZABLE).toEqual(['ingested', 'applied', 'screening', 'interviewing', 'offered', 'negotiation']);
  });
  it('matches the rule for every pair', () => {
    expect(STATUSES.length).toBe(9);
    for (const a of STATUSES)
      for (const b of STATUSES) {
        const want = a !== b && ((b === 'snoozed' && SNOOZABLE.includes(a)) || (a === 'snoozed' && b !== 'initialized') || (a === 'done' && b === 'ingested') || (!isSystemStatus(b) && b !== 'snoozed' && a !== 'snoozed'));
        expect(canMove(a, b), `${a} -> ${b}`).toBe(want);
      }
  });
  it('pins the rule\'s edge cases', () => {
    expect(canMove('done', 'snoozed')).toBe(false);
    expect(canMove('snoozed', 'initialized')).toBe(false);
    expect(canMove('applied', 'ingested')).toBe(false);
    expect(canMove('snoozed', 'ingested')).toBe(true);
  });
  it('refuses a status that does not exist, in either position', () => {
    expect(canMove('nope', 'applied')).toBe(false);
    expect(canMove('applied', 'nope')).toBe(false);
    expect(canMove('snoozed', 'nope')).toBe(false);
    expect(canMove('nope', 'snoozed')).toBe(false);
  });
});
