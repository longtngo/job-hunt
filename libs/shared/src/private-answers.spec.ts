import { describe, expect, it } from 'vitest';
import { asksSelfId, neverSaved } from './private-answers';

const f = (label: string, more: object = {}) => ({ label, name: '', attrs: '', options: [], section: '', ...more }) as never;
describe('answers that are never saved', () => {
  it.each(['Gender', 'Race', 'What is your ethnicity?', 'Are you a protected veteran?', 'Disability status', 'Sexual orientation', 'Do you identify as transgender?'])('self-ID: %s', (l) => expect(neverSaved(f(l))).toBe('self-id'));
  it('a question of a self-identification section, whatever it is called', () => expect(neverSaved(f('Please select', { section: 'Voluntary Self-Identification' }))).toBe('self-id'));
  it.each(['Password', 'Confirm password', 'Security code', 'Verification code', 'Social Security Number'])('a secret: %s', (l) => expect(neverSaved(f(l))).toBe('secret'));
  it.each(['First name', 'Why do you want to work here?', 'Postal code', 'Country code', 'Do you need a visa?'])('kept: %s', (l) => expect(neverSaved(f(l))).toBeNull());
  it.each(['Woman', 'Asian', 'Bisexual', 'Lesbian, gay or bisexual', 'Non-binary', 'Black or African American', 'White (not Hispanic or Latino)', 'I am a man', 'He/him', 'Hispanic or Latino', 'Gay or lesbian'])('a box that is self-ID by itself: %s', (l) => expect(neverSaved(f(l))).toBe('self-id'));
  it('a list is told by its choices', () => {
    expect(neverSaved(f('Pick one', { options: ['Asian', 'Black or African American', 'Other'] }))).toBe('self-id');
    for (const options of [['Man', 'Woman'], ['Straight', 'Gay or lesbian', 'Other']]) expect(neverSaved(f('Pick one', { options }))).toBe('self-id');
    for (const options of [['Remote', 'Hybrid'], ['Yes', 'No', 'I do not wish to answer'], ['LinkedIn', 'Black Tech Nation'], ['Black', 'White'], ['East Asian markets', 'Indigenous languages', 'White-label products']]) expect(neverSaved(f('Pick one', { options }))).toBeNull();
  });
  it.each(['Enter the code we emailed you', 'Confirmation code', 'Choose a passphrase', 'Enter the 6-digit code', 'Code you received', 'Enter the code', 'Enter the code sent to jane@x.com', 'Enter the 6 characters we emailed you', 'Code from your authenticator app'])('a code: %s', (l) => expect(neverSaved(f(l))).toBe('secret'));
  it.each(['Link to code you wrote', 'Referral code', 'Manager', 'Whitepaper link', 'Straightforward?', 'Zip code', 'Have you written authentication code?', 'How many years have you maintained login code?', 'Do you agree to our email code of conduct?', 'Referral code (if you were sent one)'])('kept: %s', (l) => expect(neverSaved(f(l))).toBeNull());
});

// Backlog 310: a "how did you hear" question is not a self-identification one by its choices, so its answer may be kept.
describe('"How did you hear about us?" is not self-ID by its choices', () => {
  const heard = (label: string, options: string[], more: object = {}) => f(label, { options, ...more });
  it.each(['Latinas in Tech', 'Women Who Code', 'Black Tech Pipeline', 'Lesbians Who Tech', 'Out in Tech', 'Disability:IN', 'Veterans job board'])('kept with one choice of %j', (g) =>
    expect(neverSaved(heard('How did you hear about us?', [g]))).toBeNull());
  it('kept with three of them beside LinkedIn, Indeed and Other', () =>
    expect(neverSaved(heard('How did you hear about us?', ['LinkedIn', 'Latinas in Tech', 'Disability:IN', 'Veterans job board', 'Indeed', 'Other']))).toBeNull());
  // `asksSelfId` is the reading the rule is in. `neverSaved` alone would say "self-id" for these by its own list check,
  // whatever the rule does, so it is asserted beside it and not instead of it.
  it.each<[string, string[]]>([
    ['a gender list', ['Male', 'Female', 'Non-binary']],
    ['a race list', ['Asian', 'Black or African American', 'White', 'Hispanic or Latino']],
    ['pronouns', ['he/him', 'she/her', 'they/them']],
    ['an orientation list', ['Straight', 'Gay', 'Bisexual']],
    ['a list of identities no other list names', ['Two-spirit', 'Non-binary']],
  ])('still self-id: %s', (_, options) => {
    const q = heard('How did you hear about us?', options);
    expect([asksSelfId(q), neverSaved(q)]).toEqual([true, 'self-id']);
  });
  it('still self-id in a self-identification section', () =>
    expect(neverSaved(heard('How did you hear about us?', ['LinkedIn', 'Other'], { section: 'Voluntary self-identification' }))).toBe('self-id'));
  it('still self-id when the label asks for the gender too', () =>
    expect(neverSaved(heard('How did you hear about us? Please also state your gender', ['LinkedIn', 'Other']))).toBe('self-id'));
  it('still self-id under another label, as today', () =>
    expect(neverSaved(heard('Which of these groups do you belong to?', ['Latinas in Tech', 'Women Who Code']))).toBe('self-id'));
});
