// Self-identification labels as job forms word them, with the plan each got before the one voluntary vocabulary. Rows are
// addressed by index: append only.
import type { ApplyDetails } from '@jh/shared';
import type { Field } from './extract';
import { type FillPlan, mapInputs, type ResolveCtx, resolveRules } from './resolve';

const YN = ['Yes', 'No'];
const CC305 = ['Yes, I have a disability (or previously had a disability)', 'No, I do not have a disability and have not had one in the past', 'I do not want to answer'];
const S = (options: string[]): Partial<Field> => ({ kind: 'select', options });
const R = (options: string[]): Partial<Field> => ({ kind: 'radio', options });

export const ROWS: [label: string, o: Partial<Field>][] = [
  // design baseline labels
  ['How would you describe your racial/ethnic background? (mark all that apply)', { kind: 'checkbox', options: ['Asian', 'Black or African American', 'Hispanic or Latino', 'White', 'Prefer not to say'] }],
  ['How do you identify? (race/ethnicity)', S(['Asian', 'Black', 'White', 'Hispanic or Latino', 'Decline to self-identify'])],
  // lever-live / ats-pages / ashby-live
  ['Pronouns', { kind: 'checkbox', options: ['He/him', 'She/her', 'They/them', 'Xe/xem', 'Use name only', 'Custom'] }],
  ['Gender', S(['Select ...', 'Male', 'Female', 'Decline to self-identify'])],
  ['Race', S(['Select ...', 'Hispanic or Latino', 'White (Not Hispanic or Latino)', 'Asian (Not Hispanic or Latino)', 'Two or More Races (Not Hispanic or Latino)', 'Decline to self-identify'])],
  ['How do you identify your sexual orientation? Please select all that apply.', { kind: 'checkbox', options: ['Bisexual', 'Lesbian', 'Gay', 'Queer', 'Heterosexual / straight', 'Other', 'I prefer not to answer'] }],
  ['Which ethnicity(ies) do you identify with? Please select all that apply.', { kind: 'checkbox', options: ['Asian or Asian American', 'Black or African American', 'Hispanic or Latine', 'White', 'Other', 'I prefer not to answer'] }],
  ['Which of the following communities do you belong to? Please select all that apply.', { kind: 'checkbox', options: ['Person with disability', 'Neurodiverse', 'Veteran', 'Parent', 'None of the above', 'I prefer not to answer'] }],
  ['Are you Hispanic/Latino?', S(['Select...', 'Yes', 'No', 'Decline To Self Identify'])],
  ['Veteran Status', S(['Select...', 'I am not a protected veteran', 'I identify as one or more of the classifications of protected veteran', "I don't wish to answer"])],
  ['Disability Status', S(['Select...', 'Yes, I have a disability, or have had one in the past', 'No, I do not have a disability and have not had one in the past', 'I do not want to answer'])],
  // reader-shapes (Ashby title in label, question in attrs)
  ['Self-identification', { ...R(YN), attrs: 'Are you a protected veteran?' }],
  ['Voluntary Self-Identification', { kind: 'checkbox', options: ['Yes, I have a disability', 'No, I do not have a disability'], attrs: 'Do you have a disability?' }],
  ['Voluntary Self-Identification', { ...R(YN), attrs: 'Are you Hispanic or Latino?' }],
  ['Self-identification', { ...R(['Yes', 'No', 'Decline']), attrs: 'Do you identify as transgender? What is your gender? This answer is private.' }],
  ['Self-identification', { ...R(YN), attrs: 'Gender' }],
  ['Gender?', R(['Female', 'Male'])],
  ['About you', { attrs: 'Your pronouns' }],
  // requested shapes
  ['Are you a woman?', R(YN)],
  ['Are you a woman?', { kind: 'buttons', options: YN }],
  ['Is your gender identity the same as the sex you were assigned at birth?', R(['Yes', 'No', 'Prefer not to say'])],
  ['Do you identify as transgender?', R(['Yes', 'No', 'I prefer not to answer'])],
  ['Do you identify as trans?', R(YN)],
  ['Ethnicity', S(['Hispanic or Latino', 'Not Hispanic or Latino', 'Decline to self-identify'])],
  ['Do you identify as LGBTQ+?', R(['Yes', 'No', "I don't wish to answer"])],
  ['Have you served in the U.S. armed forces?', R(YN)],
  ['Have you served in the U.S. armed forces?', {}],
  ['Are you a current or former member of the U.S. military?', R(YN)],
  ['Disability', R(CC305)],
  ['Do you have a disability?', R(YN)],
  ['Do you have any impairments?', R(YN)],
  ['Are you neurodivergent?', R(YN)],
  ['Do you have a chronic health condition?', R(YN)],
  ['Gender', S(['Male', 'Female', 'Non-binary', "I don't wish to answer"])],
  ['Gender', S(['Male', 'Female', 'Prefer not to say', 'Decline to self-identify'])],
  ['Gender', S(['Man', 'Woman', 'Non-binary', 'Prefer to self-describe'])],
  ['Gender', S(['Male', 'Female', 'Other'])],
  ['Gender', {}],
  ['Do you require an accommodation for a disability?', R(YN)],
  ['Gender and race', S(['Asian woman', 'Other'])],
  ['Race / Ethnicity (select Hispanic or Latino if applicable)', S(['Asian', 'White', 'Hispanic or Latino'])],
  ['Preferred pronouns', {}],
  ['Pronouns', S(['He/Him', 'She/Her', 'They/Them'])],
  ['Sexual orientation', S(['Heterosexual or straight', 'Gay', 'Bisexual', 'Prefer not to say'])],
  ['How do you identify?', S(['Male', 'Female', 'Non-binary'])],
  ['What is your religion?', {}],
  ['Age range', { ...S(['18-24', '25-34', '35-44']), section: 'Demographics' }],
  ['What is your sex?', R(['Male', 'Female'])],
  ['Do you identify as Hispanic, Latino, or of Spanish origin?', R(YN)],
  ['Are you a protected veteran?', { kind: 'buttons', options: YN }],
  ['How old are you?', {}], ['What is your religion?', {}], ['Marital status', S(['Single', 'Married'])], ['What is your nationality?', {}], ['Nationality', S(['American', 'Canadian', 'Other'])],
  ['Are you pregnant?', R(YN)], ['Do you have any medical conditions?', R(YN)], ['How do you identify?', {}],
  ['Age range', { ...S(['18-24', '25-34', '35-44']), section: 'Demographics' }], ['Country', { ...S(['United States', 'Canada']), section: 'Demographics' }],
  ['I have read and agree to the terms and conditions', { kind: 'checkbox', options: ['I agree'], section: 'Voluntary Self-Identification' }],
  ['Phone', { section: 'Equal Employment Opportunity' }], ['LinkedIn profile', { section: 'Diversity at Acme' }],
  ['Are you at least 18 years of age?', R(YN)], ['Are you 18 years of age or older?', R(YN)], ['Are you over the age of 18?', R(YN)], ['Are you 18 years old or older?', R(YN)],
  ['Are you legally authorized to work in the United States?', R(YN)], ['Are you a U.S. citizen?', R(YN)], ['Country of citizenship', {}],
  ['What is your citizenship status?', S(['U.S. citizen', 'Permanent resident', 'Visa holder'])], ['Will you now or in the future require sponsorship?', R(YN)],
  ['How do you identify?', S(['Straight', 'Gay', 'Bisexual', 'Prefer not to say'])], ['Orientation', S(['Heterosexual', 'Gay', 'Lesbian', 'Bisexual'])],
  ['Which best describes you?', R(['Heterosexual or straight', 'Gay', 'Lesbian', 'Queer'])], ['Sexuality', S(['Heterosexual or straight', 'Gay', 'Bisexual'])],
  ['Do you have experience with trans-Atlantic logistics?', R(YN)], ['Have you worked with clients in Latin America?', R(YN)], ['How do you identify with our mission?', {}],
  ['Do you have any health issues that would prevent you from lifting 50 lbs?', R(YN)], ['Do you have experience with gay rights advocacy organizations?', R(YN)],
  ['What is your current age group for our insurance plan?', S(['Under 30', '30+'])], ['Are you a member of a trade union?', R(YN)],
  ['Age range', S(['18-21 years', 'Over 21 years'])], ['Are you over 18 years of age, and what is your age group?', S(['18-24', '25-34'])], ['Are you at least 18 years old?', R(YN)], ['Are you 21 or over?', R(YN)], ['18+', R(YN)],
  ['Please select', { kind: 'checkbox', options: ['He/him', 'She/her', 'They/them', 'Prefer not to say'], section: 'Voluntary Self-Identification' }],
  ['Please select one', { ...S(['Asian', 'Black or African American', 'White', 'Hispanic or Latino', 'Decline to self-identify']), section: 'Voluntary Self-Identification' }],
  ['Which T-shirt color would you like?', S(['Black', 'White'])], ['Preferred theme', R(['Black', 'White'])], ['Are you a native English speaker?', R(YN)],
  ['Which island office do you prefer?', S(['Pacific Islander Hub', 'Native Hawaiian Center'])],
  // added after the prototype
  ['Sex (as shown on your passport)', S(['Male', 'Female'])],
  ['Gender', { kind: 'buttons', options: ['Female', 'Male'] }],
  ['Pronouns', S(['He/him', 'She/her', 'Prefer not to say', 'Decline to self-identify'])],
  ['Race', S(['Asian', 'Other', 'Decline to self-identify'])],
  ["Partner's gender", S(['Male', 'Female'])],
  ['Self-identification', { ...R(YN), attrs: 'q-84aa Please read the definitions below carefully before you answer. Please read the definitions below carefully before you answer. Do you identify as a protected veteran?' }],
  ['Voluntary Self-Identification', { ...R(YN), attrs: 'q_hisp Tell us about you. Are you Hispanic or Latino? We are an equal opportunity employer.' }],
  // an aria-label repeats the question in attrs
  ['Are you 18 years of age or older?', { ...R(YN), attrs: 'q_77 Are you 18 years of age or older?' }],
  ['Phone', { attrs: 'We do not discriminate against gay or straight applicants' }],
  ['What is your racial background?', {}],
  ['Which ethnicities do you identify with?', {}],
  // no single topic, but the label names the profile detail: filled with the switch off and on
  ['Gender / Sex', S(['Male', 'Female', 'Decline to self-identify'])],
  ['EEO: Gender', S(['Male', 'Female'])],
  ['I identify my gender as:', R(['Male', 'Female', 'Non-binary'])],
  ['Military/Veteran status', S(['I am not a protected veteran', 'I am a protected veteran', "I don't wish to answer"])],
  // the options name a topic: read only under a generic label
  ['Do you prefer a male or female interviewer?', R(['Male', 'Female'])],
  ['Self-identification', S(['Male', 'Female'])],
  ['Which best describes you?', S(['Straight', 'Gay', 'Bisexual'])],
  // newly voluntary, and filled from the profile on the exact option (accepted)
  ['Racial identity', S(['Asian', 'Black', 'White'])],
];

/** The rows no switch-on column may fill or send to a voluntary call (I4). Row 98 is another person's, left to the main call. */
export const I4 = [7, 14, 20, 22, 24, 25, 26, 27, 30, 31, 32, 38, 39, 45, 94, 97, 98];

export const row = (i: number, extra: Partial<Field> = {}): Field => ({
  id: `r${i}`, kind: 'text', label: ROWS[i][0], name: null, required: false, options: [], value: '', stamped: false, userValue: false, formValue: '', attrs: '', placeholder: null, section: '', ...ROWS[i][1], ...extra,
});

export const BASE: ApplyDetails = { gender: 'Female', race: 'Asian', veteran: 'I am not a protected veteran', disability: 'No', hispanic: 'No', pronouns: 'She/her', orientation: 'Heterosexual or straight', transgender: 'No' };
const DEC: ApplyDetails = { gender: 'Decline to self-identify', race: 'Decline to self-identify', veteran: 'Decline to self-identify', disability: 'I do not wish to answer', hispanic: 'Decline to answer', pronouns: 'Decline to answer', orientation: 'Decline to answer', transgender: 'Decline to answer' };
export const ON: ApplyDetails = { ...BASE, fillSelfId: true };
export const DON: ApplyDetails = { ...DEC, fillSelfId: true };

/** `planOf(row(i), BASE)` for every row as the code was before this vocabulary (printed at 6869e8e75's resolve.ts). */
export const TODAY: string[] = [
  'check:Asian(profile)', 'select:Asian(profile)', 'ASK', 'select:Female(profile)', 'VOL:Asian|Race', 'ASK', 'VOL:Asian|Which ethnicity(ies) do you identify with? Please select all that apply.', 'ASK',
  'ASK', 'select:I am not a protected veteran(profile)', 'VOL:No|Disability Status', 'ASK', 'ASK', 'ASK', 'ASK', 'ASK',
  'check:Female(profile)', 'ASK', 'ASK', 'ASK', 'ASK', 'ASK', 'MAIN', 'ASK',
  'ASK', 'ASK', 'ASK', 'ASK', 'VOL:No|Disability', 'ASK', 'ASK', 'ASK',
  'ASK', 'select:Female(profile)', 'select:Female(profile)', 'VOL:Female|Gender', 'select:Female(profile)', 'ASK', 'ASK', 'ASK',
  'select:Asian(profile)', 'ASK', 'ASK', 'ASK', 'ASK', 'MAIN', 'MAIN', 'check:Female(profile)',
  'ASK', 'VOL:I am not a protected veteran|Are you a protected veteran?', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN',
  'ASK', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN',
  'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN',
  'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN',
  'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'MAIN',
  'MAIN', 'ASK', 'MAIN', 'MAIN', 'MAIN', 'MAIN', 'select:Female(profile)', 'VOL:Female|Gender',
  'ASK', 'select:Asian(profile)', 'MAIN', 'ASK', 'ASK',
  'MAIN', 'MAIN',
  'MAIN', 'MAIN',
  'select:Female(profile)', 'select:Female(profile)', 'check:Female(profile)', 'select:I am not a protected veteran(profile)', 'ASK', 'ASK', 'MAIN',
  'MAIN',
];

const show = (p: FillPlan): string => (p.action === 'ask' ? 'ASK' : p.action === 'skip' ? 'SKIP' : `${p.action}:${p.value}(${p.source})`);

/** What the rules alone do with one field; LEFT when they leave it to the AI. */
export function rulePlan(f: Field, details: ApplyDetails, answers: ResolveCtx['answers'] = {}): string {
  const p = resolveRules([f], { details, resumePath: null, saved: [], answers }).plans[0];
  return p ? show(p) : 'LEFT';
}

/** What the rules, then the split into the two AI calls, do with one field. */
export function planOf(f: Field, details: ApplyDetails): string {
  const { plans, leftover } = resolveRules([f], { details, resumePath: null, saved: [], answers: {} });
  if (plans[0]) return show(plans[0]);
  const m = mapInputs(leftover, details, []);
  const vol = m.vol[0]?.input.fields[0] as { detail: string; label: string } | undefined;
  return vol ? `VOL:${vol.detail}|${vol.label}` : m.mainFields.length ? 'MAIN' : 'NONE';
}
