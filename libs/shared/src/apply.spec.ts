import { APPLY_STATES, ApplyDetails, ApplyMapOutput, MARKED, markOf, applyCopy, awayApplying, needsYouOf, noUsableApply, protectedApplying, possessive, type ApplyState, type ApplyReason } from './apply';
import type { Status } from './schemas';

describe('apply', () => {
  it.each<[ApplyState, ApplyReason | null, boolean]>([
    ['waiting', null, true], ['review', null, true], ['confirm', null, true], ['stopped', 'no-apply', true], ['stopped', 'unreachable', true], ['stopped', 'needs-file', true],
    ['running', null, false], ['stopped', 'by-you', false], ['queued', null, false], ['submitted', null, false], ['closed', 'no-apply', false],
  ])('needsYouOf(%s, %s) = %s', (state, reason, want) => expect(needsYouOf({ state, reason })).toBe(want));

  // Stop puts the job back: only a run the agent still holds (or one waiting on Did it go through?) keeps its job out of the Inbox.
  it('awayApplying: queued through submitting and confirm are away; stopped, closed, submitted and no run are not', () => {
    const away = APPLY_STATES.filter((state) => awayApplying({ applying: { state } }));
    expect(away).toEqual(['starting', 'running', 'waiting', 'review', 'submitting', 'queued', 'confirm']);
    expect(awayApplying({})).toBe(false);
    expect(awayApplying({ applying: { state: 'later' as ApplyState } })).toBe(false); // an unknown state shows the job
  });

  it('protectedApplying: every open run, stopped included; not closed, submitted or no run', () => {
    expect(APPLY_STATES.filter((state) => protectedApplying({ applying: { state } }))).toEqual(['starting', 'running', 'waiting', 'review', 'submitting', 'stopped', 'queued', 'confirm']);
    expect(protectedApplying({})).toBe(false);
  });

  it('MARKED', () => {
    expect(MARKED).toEqual({ profile: null, 'resume-file': null, saved: null, today: null, asked: 'you answered', essay: 'you answered', 'essay-edited': 'you answered', drafted: 'check', typed: 'you answered', guess: 'check', loose: 'check', aimed: 'aimed at AI', 'left-blank': 'left blank' });
  });

  it('ApplyDetails: four new answers end with "Decline to answer"; fillSelfId is a boolean', () => {
    const opts = (k: 'hispanic' | 'pronouns' | 'orientation' | 'transgender') => ApplyDetails.shape[k].unwrap().options;
    expect([opts('hispanic'), opts('transgender')]).toEqual([['No', 'Yes', 'Decline to answer'], ['No', 'Yes', 'Decline to answer']]);
    expect(opts('pronouns')).toEqual(['He/him', 'She/her', 'They/them', 'Decline to answer']);
    expect(opts('orientation')).toEqual(['Heterosexual or straight', 'Gay', 'Lesbian', 'Bisexual', 'Asexual', 'Queer', 'Decline to answer']);
    expect(ApplyDetails.parse({ fillSelfId: false })).toEqual({ fillSelfId: false });
    expect(() => ApplyDetails.parse({ fillSelfId: 'yes' })).toThrow();
  });

  it('ApplyDetails rejects a value outside its options and keeps a partial', () => {
    expect(() => ApplyDetails.parse({ gender: 'Other' })).toThrow();
    expect(() => ApplyDetails.parse({ nope: 'x' })).toThrow();
    expect(ApplyDetails.parse({ city: ' Oslo ' })).toEqual({ city: 'Oslo' });
  });

  it('one rule says which rows are marked: every source with a word, blanks included, and any it does not know', () => {
    expect(['profile', 'saved', 'today', 'asked', 'guess', 'aimed', 'left-blank', 'new-kind', 'constructor'].map((s) => markOf(s as never))).toEqual([null, null, null, 'you answered', 'check', 'aimed at AI', 'left blank', 'check', 'check']);
  });
  it('the required-blank line', () => {
    expect(applyCopy.review.requiredBlank).toBe('You left a required question blank. The form may refuse it.');
  });
  it('review counts read singular at 1', () => {
    const c = applyCopy.review;
    expect(c.table(1)).toBe('What will be sent (1 field)');
    expect(c.table(11)).toBe('What will be sent (11 fields)');
    expect(c.bold(1, 'Submit application')).toBe('Check the 1 marked field, then press Submit application.');
    expect(c.bold(3, 'Send this page')).toBe('Check the 3 marked fields, then press Send this page.');
  });

  it.each([['no-apply', true], ['unreachable', true], ['needs-file', true], ['by-you', false], ['timed-out', false], [null, false]] as const)('noUsableApply(%s) = %s', (reason, want) => expect(noUsableApply({ reason })).toBe(want));

  it('possessive: a name ending in s takes only the apostrophe', () => {
    expect(possessive('Northwind Robotics')).toBe("Northwind Robotics'");
    expect(possessive('ACME LABS')).toBe("ACME LABS'");
    expect(possessive('Acme')).toBe("Acme's");
    expect(possessive('')).toBe('');
    expect(applyCopy.turn['sign-in'].title('Northwind Robotics')).toBe("Northwind Robotics' careers site wants you to sign in.");
    expect(applyCopy.turn['sign-in'].title('Acme')).toBe("Acme's careers site wants you to sign in.");
  });

  it('sanitize 2: the unread note and reason (A12)', () => {
    expect(applyCopy.review.reasons.unread).toBe("It stopped because part of this page couldn't be read.");
    expect(applyCopy.review.unread(['Authorized to work?', 'Pronouns'])).toBe("Part of this page wasn't read: Authorized to work?, Pronouns. Check it before sending.");
    // L2: no second full stop after a label that already ends in . ? ! or :
    for (const end of ['?', '!', ':', '.']) expect(applyCopy.review.unread([`Pronouns${end}`])).toBe(`Part of this page wasn't read: Pronouns${end} Check it before sending.`);
  });

  it('review reasons omit a zero half', () => {
    const r = applyCopy.review.reasons;
    expect(r.answered(2, 1)).toBe('It stopped because you answered 2 questions and it guessed 1 field.');
    expect(r.answered(0, 1)).toBe('It stopped because it guessed 1 field.');
    expect(r.answered(1, 0)).toBe('It stopped because you answered 1 question.');
  });

  it('not-sent copy follows whether the form was filled', () => {
    expect(applyCopy.notSent(true)).toBe('Not submitted.');
    expect(applyCopy.notSent(false)).toBe('Nothing was sent.');
    expect(applyCopy.finished({ state: 'closed', reason: 'closed-by-you', filled: true, jobBack: false }, '')).toBe('Stopped by you, not submitted');
    expect(applyCopy.finished({ state: 'closed', reason: 'timed-out', filled: false, jobBack: false }, '')).toBe('Timed out, nothing sent');
    expect(applyCopy.timedOut(true, 10).join(' ')).toContain('Not submitted.');
    expect(applyCopy.timedOut(true, 10).join(' ')).not.toContain('discards');
    expect(applyCopy.timedOut(false, 10).join(' ')).toContain('Nothing was sent. The site discards');
  });

  it('keep-open copy carries the run\'s minutes (v3 at 10)', () => {
    expect(applyCopy.closing('0:58', false, 10)).toBe('Closes in 0:58. Nothing was sent. The form has had no clicks or keys for 9 minutes; any use keeps it open another 10 minutes.');
    expect(applyCopy.closing('0:58', true, 1)).toBe('Closes in 0:58. Not submitted. The form has had no clicks or keys for under a minute; any use keeps it open another 1 minute.');
    expect(applyCopy.timedOut(false, 10).join(' ')).toMatch(/^Closed after 10 minutes without use\. /);
    expect(applyCopy.timedOut(true, 1).join(' ')).toMatch(/^Closed after 1 minute without use\. Not submitted\. This job/);
    // L6: nothing filled, nothing to finish; a hung page that ends on its own stopped responding
    expect(applyCopy.stopped(false, 25)).toEqual(['Stopped. Nothing was sent.', 'Nothing was filled in, so there is nothing to finish here. It closes after 25 minutes without use; any click or key in it restarts the 25 minutes.']);
    expect(applyCopy.finished({ state: 'closed', reason: 'crash', filled: false, jobBack: true }, '')).toBe('The page stopped responding. Nothing was sent. · back in the Inbox');
    expect(applyCopy.stopped(true, 25)).toEqual(['Stopped. Not submitted.', 'The filled form stays open so you can finish it yourself. It closes after 25 minutes without use; any click or key in it restarts the 25 minutes.']);
  });

  it('finished lines', () => {
    const f = (state: ApplyState, reason: ApplyReason | null, filled = false, jobBack = false) => applyCopy.finished({ state, reason, filled, jobBack }, 'Nov 21, 16:05');
    const sub = (jobStatus: Status | null) => applyCopy.finished({ state: 'submitted', reason: null, filled: true, jobBack: false, jobStatus }, 'Nov 21, 16:05');
    expect(sub('applied')).toBe('Nov 21, 16:05 · now in Applied');
    expect(sub('done')).toBe('Nov 21, 16:05 · now in Finished');
    expect(sub('ingested')).toBe('Nov 21, 16:05 · now in Inbox');
    expect(sub('snoozed')).toBe('Nov 21, 16:05 · now in Snoozed');
    expect(sub(null)).toBe('Nov 21, 16:05');
    // Archived: the job is in no list, so no "now in"; not archived reads as before.
    const arch = (jobArchived: boolean) => applyCopy.finished({ state: 'submitted', reason: null, filled: true, jobBack: false, jobStatus: 'applied', jobArchived }, 'Nov 21, 16:05');
    expect(arch(true)).toBe('Nov 21, 16:05 · archived');
    expect(arch(false)).toBe('Nov 21, 16:05 · now in Applied');
    expect(f('submitted', null)).toBe('Nov 21, 16:05');
    expect(f('closed', 'closed-by-you', true, true)).toBe('Stopped by you, not submitted · back in the Inbox');
    expect(f('closed', 'timed-out')).toBe('Timed out, nothing sent');
    expect(f('closed', 'crash', true)).toBe('The page stopped responding. Not submitted.');
    expect(f('stopped', 'no-apply')).toBe("Couldn't apply · no Apply button");
    expect(f('stopped', 'needs-file', false, true)).toBe("Couldn't apply · needs a file · back in the Inbox");
    expect(f('closed', 'job-moved')).toBe('Removed: the job moved');
  });
  it('copy-pending: queued again, so never "back in the Inbox"', () => {
    expect(applyCopy.finished({ state: 'closed', reason: 'copy-pending', filled: false, jobBack: true }, '')).toBe('Stopped: you may already have applied to this posting, so it waits in the queue for your answer');
  });
  it('names the two copy reasons', () => {
    expect(applyCopy.finished({ state: 'closed', reason: 'copy-applied', filled: false, jobBack: false }, '')).toBe('Removed: a copy of a job you already applied to');
    expect(applyCopy.finished({ state: 'closed', reason: 'applied-before', filled: false, jobBack: false }, '')).toBe('Stopped: you already applied to this posting');
  });
});

it('ApplyMapOutput takes an optional saved index: a number, null or absent; never a string', () => {
  const row = { id: 'f1', value: null, basis: 'saved', essay: false };
  expect(ApplyMapOutput.parse({ fields: [{ ...row, saved: 2 }] }).fields[0].saved).toBe(2);
  expect(ApplyMapOutput.parse({ fields: [{ ...row, saved: null }] }).fields[0].saved).toBeNull();
  expect(ApplyMapOutput.parse({ fields: [row] }).fields[0].saved).toBeUndefined();
  expect(ApplyMapOutput.safeParse({ fields: [{ ...row, saved: '1' }] }).success).toBe(false);
  expect(ApplyMapOutput.parse({ fields: [{ ...row, saved: 1.5 }] }).fields[0].saved).toBe(1.5); // a float reaches applyAi and is refused there
});
