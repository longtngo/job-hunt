import { describe, expect, it } from 'vitest';
import { neverSaved } from './private-answers';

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
