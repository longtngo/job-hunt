import { STATUSES, type JobSummary } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { filteredKinds, inFollowUp, inboxLists, PLACE_NAMES, PLACES, placeOf, type JobPlace, boardLists } from './lists';

const TODAY = '2026-12-22';
const job = (o: Partial<JobSummary> = {}) => ({ id: 1, status: 'ingested', archived: false, followUpOn: null, stopped: false, ...o }) as JobSummary;
const at = (o: Partial<JobSummary>, ctx: { rejected?: { jobId: number }[]; duplicates?: { jobId: number }[] } = {}) => placeOf(job(o), { today: TODAY, rejected: [], ...ctx });

describe('placeOf', () => {
  // [status, not due, due today or earlier]
  const TABLE: Record<(typeof STATUSES)[number], [JobPlace, JobPlace]> = {
    initialized: ['decide', 'decide'], ingested: ['decide', 'decide'], applied: ['applied', 'follow'], screening: ['screening', 'follow'],
    interviewing: ['interviewing', 'follow'], offered: ['offered', 'follow'], negotiation: ['negotiation', 'follow'], snoozed: ['snoozed', 'snoozed'],
    done: ['finished', 'finished'],
  };
  it.each(STATUSES)('%s, with and without a due follow-up', (status) => {
    const [notDue, due] = TABLE[status];
    expect(at({ status })).toBe(notDue);
    expect(at({ status, followUpOn: '2026-12-23' })).toBe(notDue);
    expect(at({ status, followUpOn: TODAY })).toBe(due);
    expect(at({ status, followUpOn: '2026-11-01' })).toBe(due);
  });
  it('a job the app rejected or moved as a copy is filtered, until it is moved on', () => {
    expect(at({ status: 'done' }, { rejected: [{ jobId: 1 }] })).toBe('filtered');
    expect(at({ status: 'done' }, { duplicates: [{ jobId: 1 }] })).toBe('filtered');
    expect(at({ status: 'done' }, { rejected: [{ jobId: 2 }], duplicates: [{ jobId: 3 }] })).toBe('finished');
  });
  it('a stopped copy waits to be decided, its failed read included', () => {
    expect(at({ status: 'initialized', stopped: true })).toBe('decide');
    expect(at({ status: 'initialized', stopped: true, error: { run: 'read', kind: 'unknown', message: 'x' } })).toBe('decide');
  });
  it('the Follow up list takes every due job, undecided ones too, but not a snoozed, finished or agent-held one', () => {
    const due = (o: Partial<JobSummary>) => inFollowUp(job({ followUpOn: TODAY, ...o }), TODAY);
    expect(STATUSES.filter((status) => due({ status }))).toEqual(['initialized', 'ingested', 'applied', 'screening', 'interviewing', 'offered', 'negotiation']);
    expect(due({ followUpOn: '2026-12-23' })).toBe(false);
    expect(due({ archived: true })).toBe(false);
    expect(due({ applying: { runId: 1, state: 'queued' } })).toBe(false);
    expect(due({ applying: { runId: 1, state: 'stopped' } })).toBe(true);
  });
  it('a failed read is unread, unless it is being read again', () => {
    expect(at({ status: 'initialized', error: { run: 'read', kind: 'unknown', message: 'x' } })).toBe('unread');
    expect(at({ status: 'initialized', error: { run: 'read', kind: 'unknown', message: 'x' }, progress: { step: 1, label: 'Reading' } })).toBe('decide');
    expect(at({ status: 'ingested', error: { run: 'read', kind: 'unknown', message: 'x' } })).toBe('decide');
  });
  it.each([['starting', 'applying'], ['running', 'applying'], ['waiting', 'applying'], ['review', 'applying'], ['submitting', 'applying'], ['queued', 'applying'], ['confirm', 'applying'], ['stopped', 'decide']] as const)('a %s apply run puts the job in %s', (state, place) => {
    expect(at({ applying: { runId: 1, state }, followUpOn: TODAY })).toBe(place);
  });
  it('Finished and Snoozed win over an open apply run, as a stage does on the Board', () => {
    const run = { runId: 1, state: 'confirm' as const };
    expect(at({ status: 'done', applying: run })).toBe('finished');
    expect(at({ status: 'snoozed', applying: run })).toBe('snoozed');
    expect(boardLists([job({ status: 'done', applying: run })], { today: TODAY, rejected: [] }).finished).toHaveLength(1);
  });
  it('only a failed read is a link that could not be read: failed research or scoring is one to decide', () => {
    for (const run of ['research', 'score', 'screen', 'match'] as const) expect(at({ status: 'initialized', error: { run, kind: 'unknown', message: 'x' } })).toBe('decide');
  });
  it('names the places in one ordered list', () => {
    expect(PLACES.map((p) => PLACE_NAMES[p])).toEqual(['To decide', 'Follow up', 'Applying', 'Applied', 'Screening', 'Interviewing', 'Offered', 'Negotiation', 'Snoozed', 'Filtered', 'Could not be read', 'Finished']);
  });
});

describe('closed posts', () => {
  const jobs = [1, 2, 3, 4, 5, 6].map((id) => job({ id, status: 'done' }));
  const e = (jobId: number, day: number) => ({ jobId, at: `2026-12-${day}T10:00:00.000Z` });
  const rejected = [e(1, 20), e(2, 21)], duplicates = [e(3, 14), e(4, 15)], closed = [e(5, 10), e(6, 11)];
  const filtered = (ctx: object) => inboxLists(jobs, { today: TODAY, rejected, duplicates, ...ctx }).filtered.map((j) => j.id);

  it('a closed job is filtered, not finished, on the Board too', () => {
    const ctx = { today: TODAY, rejected: [], closed: [{ jobId: 1 }] };
    expect(placeOf(job({ status: 'done' }), ctx)).toBe('filtered');
    expect(boardLists([job({ status: 'done', statusChangedAt: '2026-12-01T00:00:00Z' })], ctx).finished).toEqual([]);
  });
  it('Filtered lists closed, then copies, then low scores, each newest first', () => {
    expect(filtered({ closed })).toEqual([6, 5, 4, 3, 2, 1]);
  });
  it('each job in Filtered has its one reason', () => {
    expect([...filteredKinds({ rejected, duplicates, closed })]).toEqual([[1, 'score'], [2, 'score'], [3, 'copy'], [4, 'copy'], [5, 'closed'], [6, 'closed']]);
  });
  it('with no `closed` (an older API) the order is newest first, whatever the reason', () => {
    expect(filtered({ rejected: [...rejected, ...closed] })).toEqual([2, 1, 4, 3, 6, 5]);
  });
});
