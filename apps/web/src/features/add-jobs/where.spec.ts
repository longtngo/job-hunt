import type { JobsData } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { job } from '../../test/fixtures';
import { placeName } from './where';

describe('placeName', () => {
  it('a job whose post closed is in Filtered, not Finished', () => {
    const data = { jobs: [job(1, { status: 'done' })], rejected: [], noProfile: false, line: 5, closed: [{ jobId: 1, eventId: 10, at: '2026-12-01T00:00:00.000Z', reason: { code: 'gone' }, unseen: false }] } as JobsData;
    expect(placeName(data, data.jobs[0])).toBe('Filtered');
  });

  it('a folded link is in Filtered while it waits, not after it is cleared', () => {
    const data = { jobs: [], rejected: [], noProfile: false, line: 5, folded: [{ jobId: 2, waiting: true }, { jobId: 3, waiting: false }] } as unknown as JobsData;
    expect([2, 3].map((id) => placeName(data, { id, status: 'done' }))).toEqual(['Filtered', 'Finished']);
  });
});
