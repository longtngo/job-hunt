import { AutoDismiss, autoDismissAfterRefreshNote, autoDismissNote, belowLine, readRefreshNote } from './auto-dismiss';

const on = { enabled: true, below: 5 };
const job = { status: 'ingested' as const, archived: false, progress: undefined, score: 3 };

describe('belowLine', () => {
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
});

describe('AutoDismiss', () => {
  it.each([0, 11, 5.5])('rejects %s', (below) => expect(AutoDismiss.safeParse({ enabled: true, below }).success).toBe(false));
  it('rejects unknown keys', () => expect(AutoDismiss.safeParse({ ...on, x: 1 }).success).toBe(false));
});

it('note formats one decimal', () =>
  expect(autoDismissNote(3, 5)).toBe('Auto-dismissed: fit score 3.0 is below your line of 5.'));

it('the note after a research refresh formats one decimal', () =>
  expect(autoDismissAfterRefreshNote(6.5, 7)).toBe('Auto-dismissed after a research refresh: fit score 6.5 is below your line of 7.'));

describe('readRefreshNote', () => {
  it('reads score and line back from the note it pairs with', () => {
    expect(readRefreshNote(autoDismissAfterRefreshNote(6.5, 7))).toEqual({ score: 6.5, below: 7 });
    expect(readRefreshNote(autoDismissAfterRefreshNote(0, 10))).toEqual({ score: 0, below: 10 });
  });
  it.each([
    null, '', autoDismissNote(3, 5), `x ${autoDismissAfterRefreshNote(3, 5)}`, `${autoDismissAfterRefreshNote(3, 5)} and more`,
    'Auto-dismissed after a research refresh: fit score 3 is below your line of 5.',
  ])('anything else is no refresh note: %j', (n) => expect(readRefreshNote(n)).toBeNull());
});
