import { AutoDismiss, autoDismissAfterRefreshNote, autoDismissNote, belowLine, clearsLine } from './auto-dismiss';

const on = { enabled: true, below: 5, quiet: false };
const job = { status: 'ingested' as const, archived: false, progress: undefined, score: 3, movedBack: false };

describe('clearsLine', () => {
  it('judges the score as shown, one decimal', () => {
    expect(clearsLine(4.95, 5)).toBe(true);
    expect(clearsLine(4.94, 5)).toBe(false);
    expect(clearsLine(null, 5)).toBe(false);
  });
});

describe('belowLine', () => {
  it('a job the user moved back is never below', () => expect(belowLine({ ...job, score: 1, movedBack: true }, on)).toBe(false));
  it('score equal to the line stays', () => {
    expect(belowLine({ ...job, score: 5 }, on)).toBe(false);
    expect(belowLine({ ...job, score: 4.9 }, on)).toBe(true);
  });
  it('compares the score as shown (one decimal), not the raw value', () => {
    expect(belowLine({ ...job, score: 4.96 }, on)).toBe(false); // shown 5.0
    expect(belowLine({ ...job, score: 4.94 }, on)).toBe(true); // shown 4.9
  });
  it('off is never below', () => expect(belowLine(job, { ...on, enabled: false })).toBe(false));
  it.each([['applied', false], ['done', false], ['initialized', true], ['ingested', true]] as const)(
    'only Inbox statuses: %s -> %s',
    (status, want) => expect(belowLine({ ...job, status }, on)).toBe(want),
  );
  it('archived is never below', () => expect(belowLine({ ...job, archived: true }, on)).toBe(false));
  it('job with a run in flight is not below the line', () =>
    expect(belowLine({ ...job, progress: { step: 1, label: 'Reading' } }, on)).toBe(false));
  it('no score is never below', () => expect(belowLine({ ...job, score: null }, on)).toBe(false));
  it('a job whose decision is still owed is never below', () => expect(belowLine({ ...job, score: 1, owed: true }, on)).toBe(false));
});

describe('AutoDismiss', () => {
  it.each([0, 11, 5.5])('rejects %s', (below) => expect(AutoDismiss.safeParse({ enabled: true, below }).success).toBe(false));
  it('rejects unknown keys', () => expect(AutoDismiss.safeParse({ ...on, x: 1 }).success).toBe(false));
});

it('note formats one decimal', () =>
  expect(autoDismissNote(3, 5)).toBe('Auto-dismissed: fit score 3.0 is below your line of 5.'));

it('the note after a research refresh formats one decimal', () =>
  expect(autoDismissAfterRefreshNote(6.5, 7)).toBe('Auto-dismissed after a research refresh: fit score 6.5 is below your line of 7.'));
