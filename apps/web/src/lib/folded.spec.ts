import type { HistoryItem, JobRef, JobsData } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { withDays, withNames } from '@/features/activity/logic';
import { namedJobs, standingOf } from './folded';

const at = '2026-12-04T12:00:00.000Z';
const of = (status: JobRef['status'], history: HistoryItem[] = [], archived = false) => standingOf({ status, history, archived } as JobRef);
const done = (o: Partial<HistoryItem> = {}): HistoryItem => ({ kind: 'done', at, ...o });

describe('standingOf', () => {
  it.each([
    ['your pass', of('done', [done({ ended: 'passed' })]), 'you passed Dec 4'],
    ['the app\'s own move', of('done', [done({ outcome: 'Abandoned' })]), 'filtered Dec 4'],
    ['you withdrew', of('done', [done({ ended: 'withdrew' })]), 'you withdrew Dec 4'],
    ['rejected', of('done', [done({ ended: 'rejected' })]), 'rejected Dec 4'],
    ['a closed post, however it ended', of('done', [done({ closed: true, ended: 'passed' })]), 'post closed Dec 4'],
    ['the newest move', of('done', [done({ ended: 'passed', at: '2026-12-01T12:00:00.000Z' }), done({ ended: 'rejected' })]), 'rejected Dec 4'],
    ['applied', of('applied', [{ kind: 'applied', at }]), 'you applied Dec 4'],
    ['a stage after applying', of('screening', [{ kind: 'applied', at: '2026-12-01T12:00:00.000Z' }]), 'in Screening'],
    ['undecided', of('ingested'), 'in To decide'],
    ['still being read', of('initialized'), 'in To decide'],
    ['archived, whatever it was', of('done', [done({ ended: 'passed' }), { kind: 'archived', at }], true), 'archived Dec 4'],
  ])('%s', (_n, got, said) => { expect(got).toBe(said); });
});

it('a link you finished reads in Activity as it did as a job', () => {
  const data = { jobs: [], folded: [{ jobId: 7, company: 'Co', title: 'Cook', url: 'https://x.test/7', ended: 'passed' }] } as unknown as JobsData;
  const [r] = withNames(withDays([{ at, kind: 'status', who: 'you', jobId: 7, failed: false, applied: false, text: 'Finished: Abandoned', detail: null }]), namedJobs(data));
  expect([r.text, r.kind]).toEqual(['Passed', 'dismiss']);
});
