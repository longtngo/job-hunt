// What `gate` adds to the lists policy.spec.ts already walks: the new consent wordings, the narrowed look-alikes, and the weak signs.
import { describe, expect, it } from 'vitest';
import { gate, heldCount, isCut, isPay } from './held';

type Texts = Parameters<typeof gate>[0];
const f = (label: string, o: Partial<Texts> = {}): Texts => ({ label, name: null, attrs: '', section: '', ...o });
const consentSection = { section: 'Privacy Policy' };

describe('gate', () => {
  it.each([
    'I am consenting to the use of AI for evaluating my candidacy', 'I’m consenting to the check of my application',
    'Please type YES', 'Type "I agree" below', 'Type accept to go on', "Type 'consent'",
  ])('%j is consent', (label) => expect(gate(f(label), false)).toBe('consent'));

  it.each([
    'I agree to relocation cost repayment if I leave within 12 months', 'I agree to relocate and repay the costs if I leave within a year', 'I agree to relocate to Austin and repay the costs',
  ])('%j is consent', (label) => expect(gate(f(label), false)).toBe('consent'));

  it.each([
    'I authorize Acme to conduct a background check', 'I consent to a background check', 'I certify that I am at least 18 years of age and that all my answers are true',
    'I agree to the terms of the background check disclosure and waive my right to sue', 'Do you consent to a background check and release us from liability?',
    'Do you agree to a drug test and to repay its cost?',
    'Do you consent to a background check? You also consent to arbitration.', 'Before you start, do you agree to a drug test?', 'Do you agree to a drug test if hired and arbitration?',
  ])('%j is consent, not only-you', (label) => expect(gate(f(label), false)).toBe('consent'));

  it('a question under a background-check heading, or with terms in an option, is consent', () => {
    expect(gate(f('Do you agree?', { section: 'Background check', kind: 'select', options: ['Yes', 'No'] }), true)).toBe('consent');
    expect(gate(f('Do you consent to a background check?', { kind: 'select', options: ['Yes, and I release all claims', 'No'] }), false)).toBe('consent');
  });

  it.each([
    'Do you consent to a background check?', 'Do you agree to a drug test?', 'Would you agree to a background check if offered the job?',
    'Will you consent to undergo a pre-employment drug screening and background check? *',
  ])('%j, the question and no more, is only-you', (label) => expect(gate(f(label, { kind: 'select', options: ['Yes', 'No'] }), false)).toBe('you'));

  it.each([
    'Do you agree to relocate if required?', 'Do you agree to relocate within 30 days?', 'Do you agree to relocate to São Paulo?', 'Do you agree to relocate to the New York office?',
    'Do you agree to relocating?', 'Do you agree to relocation?', 'I agree to relocate.', 'Would you agree to relocate for this role? *',
  ])('%j is ordinary', (label) => expect(gate(f(label, { attrs: `q1  ${label}` }), true)).toBeNull());

  it.each([
    'I agree to relocate to Austin. I will repay all relocation costs if I leave within a year.', 'I agree to relocate. I will repay them.',
    'I agree to relocate (and to repay the costs if I leave).', 'I agree to relocate. My start is Monday.', 'I agree to relocate to Austin and sign a bond', 'Before I start I agree to relocate', 'Do you agree to relocate (required)?',
    'Do you agree to relocate at your own expense?',
  ])('%j is consent', (label) => expect(gate(f(label), false)).toBe('consent'));

  it('a required mark is taken off the options too', () => {
    expect(gate(f('Statement', { kind: 'select', options: ['Accept ✱', 'Decline'] }), false)).toBe('consent');
  });

  it.each(['Do you agree to relocate to St. Louis?', 'Do you agree to relocate to Washington, D.C.?', 'Do you agree to relocate? ✱'])('%j is ordinary', (label) => expect(gate(f(label), true)).toBeNull());

  it.each([
    'I agree to relocate to Austin under the company scheme', 'I agree to relocate to Austin per my manager', 'I agree to relocate to Austin as discussed', 'I agree to relocate to Austin in our company scheme',
    'I agree to relocate to Austin by company rules', 'I agree to relocate to Austin subject to review', 'I agree to relocate to Austin according to company rules',
    'I agree to relocate to the relocation agreement', 'I agree to relocate to meet my contract', 'I agree to relocate to get reimbursement', 'I agree to relocate to avoid clawback', 'I agree to relocate to honour my offer letter',
    'I agree to relocate to follow company policy', 'I agree to relocate to Washington D.C. I will forfeit my bonus',
    'I agree to relocate to Austin pursuant to law', 'I agree to relocate to Austin following company rules', 'I agree to relocate to Austin using my savings',
    'I agree to relocate to Austin forfeiting my bonus', 'I agree to relocate to Austin costing me nothing', 'I agree to relocate to get it expensed',
    'I agree to relocate to Austin losing my bonus', 'I agree to relocate to Austin assuming all risk', 'I agree to relocate to Austin despite the clause', 'I agree to relocate to Austin without support',
  ])('%j is consent, not a place', (label) => expect(gate(f(label), false)).toBe('consent'));

  it('a background-check question with other consent on the field is consent', () => {
    const q = 'Do you consent to a background check?';
    expect(gate(f(q, { kind: 'select', options: ['Yes, I have read and agree to the FCRA notice', 'No'] }), false)).toBe('consent');
    expect(gate(f(q, { kind: 'select', options: ['Yes, I acknowledge', 'No'] }), false)).toBe('consent');
    expect(gate(f(q, { attrs: 'By submitting you accept' }), false)).toBe('consent');
    // Its own label again in the nearby text is not another consent.
    expect(gate(f('Would you agree to a pre-employment drug test?', { attrs: 'q7 Would you agree to a pre-employment drug test?' }), false)).toBe('you');
  });

  it.each([
    'as described in the attached policy', 'as set out in our policies', 'as part of the agreement', 'as stated in the notice',
  ])('a background check "%s" is consent', (tail) => expect(gate(f(`Do you consent to a background check ${tail}?`), false)).toBe('consent'));

  it.each([
    'Why are you looking to make a change?', 'What impact are you looking to make?', 'Your current package manager', 'What current package do you maintain on npm?', 'The current package you maintain',
  ])('%j is not pay', (label) => expect(isPay(f(label))).toBe(false));

  it('the field\'s own name is no other consent, an option is', () => {
    const q = 'Do you consent to a background check?';
    expect(gate(f(q, { name: 'background_check_consent' }), false)).toBe('you');
    expect(gate(f(q, { name: 'background_check_consent', kind: 'select', options: ['I consent', 'No'] }), false)).toBe('consent');
  });

  it('a mark at the front is no part of the words', () => expect(gate(f('* Signature'), false)).toBe('signature'));

  it('a marked placeholder is still no option of a citizenship list', () => {
    expect(gate(f('Status', { kind: 'select', options: ['Status ✱', 'US citizen', 'Green card holder'], placeholder: 'Status ✱' }), false)).toBe('you');
  });

  it('100k marks in an option are read in under 200 ms', () => {
    const x = f('Pick one', { kind: 'select', options: [`-${'*'.repeat(100_000)}x`, 'US citizen'] });
    const at = performance.now();
    gate(x, true);
    expect(performance.now() - at).toBeLessThan(200);
  });

  it('relocation terms outside the label keep it consent', () => {
    expect(gate(f('Do you agree to relocate?', { attrs: 'You will repay the costs' }), false)).toBe('consent');
  });

  it.each([
    'We consent to the checks', 'I, the undersigned, certify this', 'I do certify this', 'I also accept this', 'I expressly consent to calls', 'I affirm this is all true', 'I swear my answers are truthful',
    'Do you agree with the above statement?', 'Data Processing Consent', 'WhatsApp opt-in', 'Do you give Acme consent to store your data?', 'Subscribe to our newsletter',
    'Sign up for job alerts', 'At-Will Employment Acknowledgement', 'May we send text messages to your phone?', 'May we send you SMS messages?', 'Can we text you?',
  ])('%j is consent (wording)', (label) => expect(gate(f(label), false)).toBe('consent'));

  it.each([
    'Have you ever been arrested?', 'Any pending criminal charges?', 'Are you on parole?', 'Are you on probation?', 'Have you been found guilty of an offence?',
    'Are you a US Person as defined by ITAR?', 'Are you a lawful permanent resident?', 'Are you either a citizen or resident of any of the following countries?',
  ])('%j is only-you (wording)', (label) => expect(gate(f(label), false)).toBe('you'));

  it.each([
    'What is your current package?', 'Desired annual package', 'Rate per hour', 'Ideal annual income', 'How much are you looking to make?', 'How much money are you looking to make?', 'What annual package do you expect?', 'What current package do you have?', 'Is $120,000 within your range?', 'The range is $90k. Does it work?',
  ])('%j is pay (wording)', (label) => expect(isPay(f(label))).toBe(true));

  it.each([
    'Consent management platform experience', 'Have you built opt-in flows?', 'Do you agree to relocate?', 'Which package manager do you use?', 'What range of budgets have you managed?',
  ])('%j is ordinary (look-alike)', (label) => expect([gate(f(label), true), isPay(f(label))]).toEqual([null, false]));

  it('100k characters of "waive " are read in under 200 ms', () => {
    const x = f('Pick one', { kind: 'select', options: ['waive '.repeat(16_700), 'No'] });
    const at = performance.now();
    gate(x, true);
    expect(performance.now() - at).toBeLessThan(200);
  });

  it('a background check provider form is still the user\'s own', () => expect(gate(f('Are you willing to complete our background check provider form?'), false)).toBe('you'));

  it.each([
    'Do you agree to relocate to Austin?', 'Do you agree to relocate?', 'By selecting a team, which would you prefer?', 'Have you worked with background check vendors such as Checkr?', 'Describe your drug testing software experience',
  ])('%j is not held', (label) => expect(gate(f(label), true)).toBeNull());

  it('a consent heading holds what offers choices, and only when asked for the weak signs', () => {
    const list = f('Notice period', { ...consentSection, kind: 'select', options: ['2 weeks', '1 month'] });
    expect([gate(list, true), gate(list, false)]).toEqual(['consent', null]);
    expect(gate(f('Notice period', { ...consentSection, kind: 'combobox', options: [] }), true)).toBe('consent'); // choices not listed
    expect(gate(f('Notice period', { ...consentSection, kind: 'text' }), true)).toBeNull();
  });

  it('a box alone is the user\'s own, not consent, and only when asked for the weak signs', () => {
    const box = f('Open to weekends', { kind: 'checkbox', options: ['Open to weekends'] });
    expect([gate(box, true), gate(box, false)]).toEqual(['you', null]);
  });
});

describe('isPay, isCut, heldCount', () => {
  it('wage and hour law is not pay', () => {
    expect(['Wage and hour compliance', 'Wage & hour compliance', 'Expected wage'].map((l) => isPay(f(l)))).toEqual([false, false, true]);
  });

  it('a label is cut when the reader or the server says so', () => {
    expect([isCut({ label: `${'x'.repeat(297)}...` }), isCut({ label: 'x'.repeat(299) }), isCut({ label: 'x', cut: true })]).toEqual([true, false, true]);
  });

  it('counts the held fields, not the secret or the plain ones', () => {
    expect(heldCount([f('Signature'), f('Password'), f('Nickname'), f('Open to weekends', { kind: 'checkbox', options: ['Yes'] })])).toBe(2);
  });
});
