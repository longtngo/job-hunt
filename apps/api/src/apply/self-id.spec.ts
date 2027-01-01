import { ApplyDetails, type SavedAnswer } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { applyAi, CANDIDATE, isDecline, isVoluntary, type MapOut, mapInputs, resolveRules, selfIdTopic, type SelfIdTopic } from './resolve';
import type { Field } from './extract';
import { leftWhy } from '../fill/policy';
import { BASE, DON, I4, ON, planOf, ROWS, row, rulePlan, TODAY } from './self-id.fixture';

const CHANGED = [22, 45, 46, 50, 51, 52, 53, 54, 55, 57, 58, 60, 63, 64, 65, 66, 68, 69, 70, 72, 73, 74, 75, 79, 81, 82, 83, 84, 85, 86, 88, 98, 101, 103, 104, 111, 112];
/** Held and optional (a consent box, being old enough, citizenship): left blank. */
const SKIPPED = [60, 63, 64, 65, 66, 68, 69, 70, 85, 86, 101];
const saved = (question: string, answer: string): SavedAnswer => ({ id: 1, key: question.toLowerCase(), question, answer, uses: 0, lastUsedOn: null, secret: false });

describe('one list of personal questions', () => {
  it('I1: switch off, eight answers set: only the newly voluntary rows change, asked or filled from the profile', () => {
    const now = ROWS.map((_, i) => planOf(row(i), BASE));
    expect(now.flatMap((p, i) => (p !== TODAY[i] ? [i] : []))).toEqual(CHANGED);
    // 112: "Racial identity" lists the saved race word for word, so it is filled instead (accepted)
    for (const i of CHANGED) expect([i, now[i]]).toEqual([i, i === 112 ? 'select:Asian(profile)' : SKIPPED.includes(i) ? 'SKIP' : 'ASK']);
  });

  it('I1: the four new keys and a switch that is not true are never read', () => {
    const four = { gender: BASE.gender, race: BASE.race, veteran: BASE.veteran, disability: BASE.disability };
    const plans = (d: object) => ROWS.map((_, i) => planOf(row(i), d as ApplyDetails));
    for (const d of [BASE, { ...BASE, fillSelfId: false }, { ...BASE, fillSelfId: 'yes' }]) expect(plans(d)).toEqual(plans(four));
  });

  it.each([
    'What is your sexuality?', 'Sexual identity', 'Are you Latine?', 'Are you of Spanish origin?', 'Are you gay, lesbian or bisexual?', 'Are you heterosexual?', 'Are you queer?',
    'How do you identify (optional)', 'Racial identity', 'Racial group', 'Racial origin',
    'Please select\n\nHe/him\nShe/her', 'Orientation\n\nStraight\nGay', 'Please select\n\nAsian\nBlack or African American\nWhite',
    'Are you 18 or older?\nq_1 What is your religion?',
    // an unknown ending is asked, not sent: only the known work objects are ordinary
    'How do you identify your heritage?', 'How do you identify culturally?', 'How do you identify your cultural background?', 'How do you identify your ancestry?', 'How do you identify your national origin?',
    'How do you self-identify your identity?', 'How do you identify, if at all?', 'How do you identify and describe your heritage?', 'How do you identify or describe yourself?', 'How do you identify?', 'How do you self-identify?', 'How do you identify as a woman?',
    'Do you identify as non-binary?', 'Do you identify as nonbinary?', 'Are you non binary?', 'Do you identify as genderqueer?', 'Are you gender non-conforming?', 'Do you identify as gender nonconforming?', 'Do you identify as non-binary or genderqueer?',
    'Do you have a condition that limits a major life activity?', 'Do you have a condition that substantially limits a major life activity?', 'Do you have a physical or mental condition that limits one or more of your major life activities?',
    'How do you identify with any religion?', 'How do you identify with a particular faith?', 'How do you identify with a religious group?', 'How do you identify with a culture?', 'How do you identify with a community?', 'How do you identify with the following communities?', 'How do you identify with your heritage?', 'How do you identify with your cultural background?', 'How do you identify with any underrepresented groups?', 'How do you identify with a minority group?', 'How do you identify with an Indigenous nation?', 'How do you identify which community you belong to?', 'How do you identify which of these identities apply to you?', 'How do you identify the groups you belong to?', 'How do you identify where you are from?',
    'How do you identify with the role of women in tech?', 'How do you identify with your values?', 'How do you identify with our role models from your culture?', 'How do you identify when asked about your heritage?',
  ])('I7 voluntary: %j', (t) => expect(isVoluntary(t)).toBe(true));

  it.each([
    'Do you have experience with trans-Atlantic logistics?', 'Are you trans-Atlantic certified?', 'Do you have experience with gay rights advocacy organizations?', 'Have you worked with clients in Latin America?', 'Which T-shirt color would you like?\n\nBlack\nWhite', 'Which island office do you prefer?\n\nPacific Islander Hub\nNative Hawaiian Center',
    'Which office?\n\nWhite Plains, NY\nBlack Mountain, NC', 'Pronunciation guide\n\nHe/him', 'Hair\n\nStraight\nCurly',
    'Are you at least 18 years old?', 'Are you 21 or over?', 'Are you at least 18 years of age? *',
    'Are you at least eighteen (18) years of age?', 'Are you 18 years of age or above?', 'Are you 18 years of age?', 'I am at least 18 years of age', 'Which Spanish originals have you translated?', 'Have you led racial equity programs?',
    'How do you identify a good candidate?', 'How do you identify risks in a project?', 'How do you identify customer needs?', 'How do you identify yourself as a leader?', 'How do you identify as a team player?', 'How do you identify which tasks to prioritize?',
    'How do you identify with our mission?', 'Are you a non-binary thinker?', 'Do you have any conditions on your offer?',
    'How do you identify with our values?', "How do you identify with the company's values?", 'How do you identify root causes?',
  ])('I7 ordinary: %j', (t) => expect(isVoluntary(t)).toBe(false));

  it('non-binary and major life activity questions are never rememberable and never sent', () => {
    for (const label of ['Do you identify as non-binary?', 'Do you have a condition that limits a major life activity?']) {
      const f = { ...row(45), label };
      expect(resolveRules([f], { details: BASE, resumeName: null, saved: [], answers: {} }).plans[0].ask).toMatchObject({ reason: 'voluntary', rememberable: false });
      expect([mapInputs([], BASE, [saved(label, 'x')]).sent, leftWhy(f, true)]).toEqual([[], 'voluntary']);
    }
  });

  it('I7: a newly voluntary question is never rememberable and never sent as a saved answer', () => {
    expect(resolveRules([row(45)], { details: BASE, resumeName: null, saved: [], answers: {} }).plans[0].ask).toMatchObject({ reason: 'voluntary', rememberable: false });
    expect(mapInputs([], BASE, [saved('What is your religion?', 'x'), saved('Years of Go', '8')]).sent.map((s) => s.question)).toEqual(['Years of Go']);
  });
});

const TOPICS: Record<number, SelfIdTopic> = { 0: 'race', 1: 'race', 2: 'pronouns', 3: 'gender', 4: 'race', 5: 'orientation', 6: 'race', 8: 'hispanic', 9: 'veteran', 10: 'disability',
  11: 'veteran', 12: 'disability', 13: 'hispanic', 15: 'gender', 16: 'gender', 17: 'pronouns', 18: 'gender', 19: 'gender', 21: 'transgender', 23: 'hispanic', 28: 'disability', 29: 'disability',
  33: 'gender', 34: 'gender', 35: 'gender', 36: 'gender', 37: 'gender', 40: 'race', 41: 'pronouns', 42: 'pronouns', 43: 'orientation', 44: 'gender', 47: 'gender', 48: 'hispanic', 49: 'veteran',
  110: 'gender', 111: 'orientation', 72: 'orientation', 73: 'orientation', 74: 'orientation', 75: 'orientation', 88: 'pronouns', 89: 'race', 95: 'gender', 96: 'pronouns', 99: 'veteran', 100: 'hispanic', 103: 'race', 104: 'race', 112: 'race' };

describe('switch on: self-identification', () => {
  it('selfIdTopic per row; every other row is null (I4 among them)', () => {
    expect(ROWS.map((_, i) => selfIdTopic(row(i)))).toEqual(ROWS.map((_, i) => TOPICS[i] ?? null));
  });

  const YN = ['Yes', 'No'];
  const at = (o: Partial<Field>): Field => ({ ...row(45), ...o });
  const text = (label: string) => at({ label });
  const yesNo = (label: string) => at({ label, kind: 'radio', options: YN });

  it('I10: a question the shared vocabulary does not call voluntary has no topic', () => {
    // The shapes read the label without punctuation, the vocabulary reads it as written.
    expect(selfIdTopic(yesNo('Are you a "woman"?'))).toBeNull();
  });

  it('a label that only mentions a topic word is asked, as a text box and as a Yes/No list: nothing typed, nothing for the AI', () => {
    const ordinary = ['Have you ever been convicted of a sex offense?', 'Describe your experience working with veterans', 'Are you a veteran of early-stage startups?',
      'Do you have experience with disability insurance claims?', 'Which pronouns should our support bot use for customers?'];
    for (const f of ordinary.flatMap((l) => [text(l), yesNo(l)])) expect([f.label, f.kind, selfIdTopic(f), rulePlan(f, ON)]).toEqual([f.label, f.kind, null, 'ASK']);
  });

  it('a text box gets an answer typed only when it names its subject; yes/no and by-value wordings are asked', () => {
    for (const l of ['Are you a woman?', 'Are you Asian?', 'Are you Hispanic/Latino?', 'Veteran Status']) expect([l, rulePlan(text(l), ON)]).toEqual([l, 'ASK']);
  });

  it('the usual wordings of a self-ID question keep their topic', () => {
    const want: [Field, SelfIdTopic][] = [
      [text('What gender do you identify as?'), 'gender'], [text('Please identify your race'), 'race'], [text('Gender identity'), 'gender'],
      [text('Please share your pronouns (Optional)'), 'pronouns'], [text('Preferred Pronouns'), 'pronouns'],
      [yesNo('Are you a veteran or active member of the United States Armed Forces?'), 'veteran'],
      [at({ label: 'Are you African-American?', kind: 'radio', options: ['Black or African American', 'White'] }), 'race'],
      [text('Which gender identity best describes you?'), 'gender'], [text('Racial or ethnic origin'), 'race'],
      [yesNo('Are you of Hispanic or Latino origin?'), 'hispanic'], [yesNo('Do you consider yourself Hispanic or Latino?'), 'hispanic'],
      [yesNo('Do you consider yourself to have a disability?'), 'disability'], [yesNo('Do you consider yourself a protected veteran?'), 'veteran'],
      [yesNo('Do you consider yourself to be transgender?'), 'transgender'],
      // as the reader joins an element id to the question under it
      [at({ label: 'Self-identification', kind: 'radio', options: YN, attrs: 'x1v      Are you a protected veteran?' }), 'veteran'],
    ];
    for (const [f, t] of want) expect([f.label, selfIdTopic(f)]).toEqual([f.label, t]);
  });

  it('a topic word in the label or nearby text that is no self-ID question stops what comes after it', () => {
    expect(selfIdTopic(at({ label: 'Have you worked with veterans?', kind: 'radio', options: YN, attrs: 'Are you a protected veteran?' }))).toBeNull();
    expect(selfIdTopic(at({ label: 'Please select', kind: 'select', options: ['He/him', 'She/her'], attrs: 'Which pronouns should the bot use?' }))).toBeNull();
  });

  it('a topic word inside an element id does not stop the options; one in prose does', () => {
    const list = (attrs: string) => selfIdTopic(at({ label: 'Please select', kind: 'select', options: ['Male', 'Female'], attrs }));
    expect(['eeo-gender-select     ', 'gender-2     ', 'Race and ethnicity data are voluntary.'].map(list)).toEqual(['gender', 'gender', null]);
  });

  it('switch on: exact option, typed text, else left for the vol call (I6: Yes/No list, buttons)', () => {
    const want: Record<number, string> = { 2: 'check:She/her(profile)', 3: 'select:Female(profile)', 8: 'LEFT', 13: 'LEFT', 17: 'fill:She/her(profile)', 19: 'LEFT', 21: 'LEFT',
      41: 'fill:She/her(profile)', 42: 'select:She/Her(profile)', 43: 'select:Heterosexual or straight(profile)', 44: 'select:Female(profile)', 72: 'LEFT', 74: 'check:Heterosexual or straight(profile)',
      88: 'check:She/her(profile)', 89: 'select:Asian(profile)', 95: 'LEFT', 99: 'LEFT' };
    for (const [i, p] of Object.entries(want)) expect([i, rulePlan(row(+i), ON)]).toEqual([i, p]);
  });

  it('I4: two topics, LGBTQ+, trans, assigned at birth, served, impairment, neurodivergent, accommodation, secret, one race term: asked with the switch on', () => {
    for (const i of I4.filter((i) => i !== 98)) expect([i, rulePlan(row(i), ON)]).toEqual([i, 'ASK']);
  });

  it('I4: assigned at birth, trans and two topics stay asked even where an option equals the saved answer', () => {
    for (const label of ['What sex were you assigned at birth?', 'Gender or trans status', 'Gender and sexual orientation']) {
      const f = at({ label, kind: 'select', options: ['Male', 'Female'] });
      expect([label, rulePlan(f, ON)]).toEqual([label, 'ASK']);
    }
  });

  it('a gender list saying cis, trans or assigned at birth is asked, not mapped by the AI, switch on or off', () => {
    const lists = [['Cisgender man', 'Cisgender woman', 'Transgender man', 'Transgender woman', 'Non-binary'], ['Woman', 'Man', 'Trans woman', 'Trans man'], ['Cis woman', 'Cis man'], ['Female assigned at birth', 'Male assigned at birth'],
      ['Woman (assigned female at birth)', 'Woman (assigned male at birth)', 'Man (assigned male at birth)', 'Man (assigned female at birth)'], ['Man', 'Woman', 'Transman', 'Transwoman', 'Non-binary'], ['Woman', 'Man', 'Male-to-female', 'Female-to-male'], ['Woman (AFAB)', 'Woman (AMAB)'],
      ['Woman', 'Man', 'Transmasculine', 'Transfeminine'], ['Woman', 'Man', 'MTF', 'FTM']];
    for (const label of ['Gender', 'Gender identity']) for (const options of lists) {
      const f = at({ label, kind: 'select', options });
      for (const d of [BASE, ON]) expect([label, options, planOf(f, d), mapInputs([f], d, []).vol]).toEqual([label, options, 'ASK', []]);
    }
    const exact = at({ label: 'Gender', kind: 'select', options: ['Female', 'Male', 'Transgender', 'Non-binary'] });
    for (const d of [BASE, ON]) expect(planOf(exact, d)).toBe('select:Female(profile)');
    // a decline still takes the one decline option
    const decline = at({ label: 'Gender', kind: 'select', options: ['Trans woman', 'Trans man', 'Prefer not to say'] });
    expect(planOf(decline, DON)).toBe('select:Prefer not to say(profile)');
  });

  it('a word that only starts like trans or ends like MtF does not stop the voluntary call', () => {
    const f = at({ label: 'Gender', kind: 'select', options: ['Woman', 'Man', 'Transfer', 'Fabulous'] });
    expect(planOf(f, BASE)).toBe('VOL:Female|Gender');
  });

  it('a list names the topic only under a generic label', () => {
    const list = (label: string) => selfIdTopic(at({ label, kind: 'select', options: ['Male', 'Female'] }));
    expect(['', 'Please choose one', 'Self-identification', 'Voluntary (optional)'].map(list)).toEqual(['gender', 'gender', 'gender', 'gender']);
    expect(['Do you prefer a male or female interviewer?', 'Which mentor would you like?'].map(list)).toEqual([null, null]);
  });

  const asked = (o: Partial<Field>) => [o.label, o.attrs, o.options, rulePlan(at(o), ON), leftWhy(at(o), true)];
  const mustAsk = (o: Partial<Field>) => expect(asked(o)).toEqual([o.label, o.attrs, o.options, 'ASK', 'voluntary']);

  it('the options name no topic when the nearby text is not generic, under a generic label', () => {
    for (const [label, attrs] of [['Please select', 'Your spouse'], ['', 'Do you prefer a male or female interviewer?'], ['Please select one', 'Interviewer preference']])
      mustAsk({ label, attrs, kind: 'radio', options: ['Male', 'Female'] });
  });

  it('brackets do not hide nearby text from the generic check', () => {
    for (const attrs of ['(Your spouse)', '(Interviewer preference)']) mustAsk({ label: 'Please select', attrs, kind: 'radio', options: ['Male', 'Female'] });
  });

  it('a label saying orientation takes no other topic from its options', () => {
    for (const options of [['Male', 'Female'], ['Male', 'Female', 'Decline to self-identify']]) mustAsk({ label: 'Orientation', attrs: '', kind: 'radio', options });
  });

  it('nearby text saying orientation takes no other topic from the options', () => {
    mustAsk({ label: '', attrs: 'Orientation', kind: 'radio', options: ['Male', 'Female'] });
    mustAsk({ label: 'Please select', attrs: 'Orientation', kind: 'radio', options: ['He/him', 'She/her'] });
  });

  it('brackets do not hide a subject in the label from the generic check', () => {
    mustAsk({ label: 'Please select (interviewer)', attrs: '', kind: 'radio', options: ['Male', 'Female'] });
  });

  it('a react-select id, an underscored id and autocomplete="off" do not hide a list', () => {
    for (const attrs of ['question_39063642002 off', '4023134002 off'])
      expect([attrs, rulePlan(at({ label: 'How do you identify?', attrs, kind: 'select', options: ['Male', 'Female'] }), ON)]).toEqual([attrs, 'select:Female(profile)']);
  });

  it('a bracketed "mark all", "check all" or "required" leaves a label generic', () => {
    const fills = (label: string, o: Partial<Field>) => [label, rulePlan(at({ ...o, label }), ON)];
    const races = row(0).options;
    for (const label of ['How do you identify? (mark all that apply)', 'Which best describes you? (Check all that apply)'])
      expect(fills(label, { kind: 'checkbox', options: races })).toEqual([label, 'check:Asian(profile)']);
    expect(fills('Please select (required)', { kind: 'select', options: ['Male', 'Female'] })).toEqual(['Please select (required)', 'select:Female(profile)']);
  });

  it('"how do you identify", however it goes on, is voluntary and never in the main AI call', () => {
    for (const l of ['How do you identify yourself?', 'How do you identify ethnically?', 'How do you identify racially?', 'How do you identify - select one', 'How do you identify (optional)',
      'How do you identify your heritage?', 'How do you identify culturally?', 'How do you identify your cultural background?', 'How do you identify your ancestry?', 'How do you identify your national origin?', 'How do you self-identify your identity?', 'How do you identify, if at all?',
      'How do you identify with any religion?', 'How do you identify with a particular faith?', 'How do you identify with a religious group?', 'How do you identify with a culture?', 'How do you identify with a community?', 'How do you identify with the following communities?', 'How do you identify with your heritage?', 'How do you identify with your cultural background?', 'How do you identify with any underrepresented groups?', 'How do you identify with a minority group?', 'How do you identify with an Indigenous nation?', 'How do you identify which community you belong to?', 'How do you identify which of these identities apply to you?', 'How do you identify the groups you belong to?'])
      expect([l, leftWhy(text(l)), mapInputs([text(l)], BASE, []).mainFields]).toEqual([l, 'voluntary', []]);
    for (const l of ['How do you identify with our mission?', 'How do you identify a good candidate?', 'How do you identify risks in a project?', 'How do you identify customer needs?', 'How do you identify yourself as a leader?', 'How do you identify as a team player?', 'How do you identify which tasks to prioritize?',
      'How do you identify with our values?', "How do you identify with the company's values?"])
      expect([l, leftWhy(text(l))]).toEqual([l, null]);
  });

  it('nearby text names no topic under a label that asks for something of its own', () => {
    for (const [label, attrs] of [['Custom', 'customPronounsTextField  Write here...     Pronouns'], ['Prefer to self-describe', 'selfDescribe     Gender'], ['Please specify', 'gender-other   Gender'], ['Comments', 'Gender']])
      mustAsk({ label, attrs, kind: 'text', options: [] });
  });

  it('I5: a decline answer: exact option first, else the one decline option, else optional skip / required ask; never typed', () => {
    const want: Record<number, [string, string]> = { 34: ['select:Decline to self-identify(profile)', 'select:Decline to self-identify(profile)'], 33: ["select:I don't wish to answer(profile)", "select:I don't wish to answer(profile)"],
      8: ['select:Decline To Self Identify(profile)', 'select:Decline To Self Identify(profile)'], 10: ['select:I do not want to answer(profile)', 'select:I do not want to answer(profile)'],
      96: ['SKIP', 'ASK'], 2: ['SKIP', 'ASK'], 41: ['SKIP', 'ASK'], 13: ['SKIP', 'ASK'] };
    for (const [i, [opt, req]] of Object.entries(want)) expect([i, rulePlan(row(+i), DON), rulePlan(row(+i, { required: true }), DON)]).toEqual([i, opt, req]);
  });

  it('DECLINE matches the three stored decline values only, and real decline options', () => {
    const stored = (['gender', 'race', 'veteran', 'disability', 'hispanic', 'pronouns', 'orientation', 'transgender'] as const).flatMap((k) => ApplyDetails.shape[k].unwrap().options as readonly string[]);
    expect([...new Set(stored)].filter(isDecline)).toEqual(['Decline to self-identify', 'I do not wish to answer', 'Decline to answer']);
    for (const o of ['Decline To Self Identify', "I don't wish to answer", 'I don’t wish to answer', 'I prefer not to answer', 'Prefer not to say', 'I do not want to answer', 'Decline self-identify', 'I choose not to disclose']) expect([o, isDecline(o)]).toEqual([o, true]);
    for (const o of ['Prefer to self-describe', 'Other', 'None of the above', 'No, I do not have a disability']) expect([o, isDecline(o)]).toEqual([o, false]);
  });

  it('an unknown stored answer is unset; a switch that is not true is off; I9: typed and card answers win', () => {
    expect(rulePlan(row(8), { ...ON, hispanic: 'Maybe' } as never)).toBe('ASK');
    expect(rulePlan(row(2), { ...BASE, fillSelfId: 'yes' } as never)).toBe('ASK');
    expect(rulePlan(row(3, { userValue: true, value: 'Male' }), ON)).toBe('keep:Male(typed)');
    expect(rulePlan(row(3), ON, { r3: { value: 'Male', source: 'asked' } })).toBe('select:Male(asked)');
  });
});

describe('one voluntary call per field', () => {
  it('I3: one vol input per field, one detail of its own topic, the question sentence only', () => {
    const vol = mapInputs([4, 10, 13, 72, 99, 100].map((i) => row(i)), ON, []).vol;
    expect(vol.map((v) => [v.field.id, v.input.fields.length, v.input.fields[0].detail, v.input.candidate, v.input.saved])).toEqual(
      [['r4', 1, 'Asian', {}, []], ['r10', 1, 'No', {}, []], ['r13', 1, 'No', {}, []], ['r72', 1, 'Heterosexual or straight', {}, []], ['r99', 1, 'I am not a protected veteran', {}, []], ['r100', 1, 'No', {}, []]]);
    expect(vol.map((v) => v.input.fields[0].label)).toEqual(['Race', 'Disability Status', 'Voluntary Self-Identification\nAre you Hispanic or Latino?', 'How do you identify?',
      'Self-identification\nDo you identify as a protected veteran?', 'Voluntary Self-Identification\nAre you Hispanic or Latino?']);
    expect(JSON.stringify(vol.map((v) => v.input))).not.toMatch(/Please read the definitions|equal opportunity|q_hisp|q-84aa/);
  });

  it('the question sentence is cut at 200 characters', () => {
    const attrs = `Are you Hispanic or Latino (${'x'.repeat(300)})?`;
    expect(mapInputs([row(13, { attrs })], ON, []).vol.map((v) => v.input.fields[0].label)).toEqual([`Voluntary Self-Identification\n${attrs.slice(0, 200)}`]);
  });

  it('a field with no option list is in no vol input, and off mode asks it', () => {
    const typed = row(3, { kind: 'text', options: [] });
    expect(mapInputs([typed], ON, []).vol).toEqual([]);
    expect(rulePlan(row(3, { kind: 'text', options: ['Man', 'Woman'] }), BASE)).toBe('ASK');
  });

  it('on: a decline or unset answer never reaches a vol input; off keeps today', () => {
    expect(mapInputs([row(4)], { ...ON, race: 'Decline to self-identify' }, []).vol).toEqual([]);
    expect(mapInputs([row(4)], { fillSelfId: true }, []).vol).toEqual([]);
    expect(mapInputs([row(4)], { ...BASE, race: 'Decline to self-identify' }, []).vol.map((v) => v.input.fields[0].detail)).toEqual(['Decline to self-identify']);
  });

  it('I2: no voluntary field in the main call, on or off; candidate keys are the allow-list', () => {
    for (const d of [BASE, ON]) {
      const left = ROWS.flatMap((_, i) => resolveRules([row(i)], { details: d, resumeName: null, saved: [], answers: {} }).leftover);
      // r98, another person's question, is left out here: the rules never leave one over (saved or asked)
      const m = mapInputs(left.filter((f) => f.id !== 'r98'), d, []);
      expect(m.mainFields.filter((f) => selfIdTopic(f) || isVoluntary([f.label, f.attrs, ...f.options].join('\n'))).map((f) => f.id)).toEqual([]);
      expect(Object.keys(m.main.candidate).every((k) => (CANDIDATE as readonly string[]).includes(k))).toBe(true);
      expect(JSON.stringify(m.main)).not.toMatch(/fillSelfId|She\/her|Heterosexual or straight|I am not a protected veteran/);
    }
    expect(mapInputs([row(98)], ON, []).vol).toEqual([]);
    // pay wins over a self-ID list or nearby question: no detail typed or sent, and the salary handling stays
    const pay: Partial<Field>[] = [
      { label: 'Salary range', kind: 'select', options: ['Man', 'Woman', 'Under 50k'] },
      { label: 'Expected salary', kind: 'select', options: ['Under 50k', 'Over 50k'], attrs: 'What is your gender?' },
      { label: 'Expected salary', kind: 'text', options: [], attrs: 'What is your gender?' },
    ];
    for (const o of pay) {
      const x = row(0, o);
      expect([o.label, o.kind, selfIdTopic(x), rulePlan(x, ON)]).toEqual([o.label, o.kind, null, rulePlan(x, BASE)]);
      const r = resolveRules([x], { details: ON, resumeName: null, saved: [], answers: {} });
      expect(r.leftover).toEqual([]);
    }
  });

  it('applyAi: a voluntary field keeps only an exact option the AI took from the profile, never on a secret or another section', () => {
    const out = (value: string, basis = 'profile') => ({ fields: [{ id: 'r73', value, basis, essay: false }] }) as MapOut;
    const plan = (value: string, basis?: string, extra = {}) => applyAi([row(73, extra)], out(value, basis))[0];
    expect(plan('Gay', 'guess')).toMatchObject({ action: 'ask', ask: { reason: 'voluntary' } });
    expect(plan('Heterosexual')).toMatchObject({ action: 'select', value: 'Heterosexual', source: 'guess' });
    expect(plan('Hetero')).toMatchObject({ action: 'ask' });
    for (const extra of [{ section: 'References' }, { name: 'ssn' }]) expect(plan('Heterosexual', 'profile', extra).value).toBeUndefined();
    // a topic read through punctuation, with no voluntary word in the text, is handled as its topic (as before this task)
    const dotted = { label: 'Gen.der', options: ['Man'] };
    expect(applyAi([row(73, dotted)], null)[0]).toMatchObject({ action: 'ask', ask: { reason: 'voluntary' } });
    expect(plan('Man', 'profile', dotted)).toMatchObject({ action: 'select', value: 'Man' });
  });
});

describe('backlog 290: the standard disability form is known by its choices', () => {
  // The real question, as the reader gives it from the site's own page (copied 2026-12-31): a radio under a label that
  // names nothing, whose nearby text is the first option's own aria-label.
  const OPTIONS = ['Yes, I have a disability, or have had one in the past', 'No, I do not have a disability and have not had one in the past', 'I do not want to answer'];
  const ATTRS = 'Application_questions_Self_Identification_of_Disability_Status_ID-YES_REV_2026   Yes, I have a disability, or have had one in the past, Please check one of the boxes below:  ';
  const q = (o: Partial<Field> = {}): Field => ({ ...row(0), kind: 'radio', label: 'Please check one of the boxes below:', options: OPTIONS, attrs: ATTRS, required: true, ...o });
  /** A profile with the switch as asked and one saved disability answer; undefined: nothing saved at all. */
  type Saved = ApplyDetails['disability'];
  const profileWith = (disability: Saved | undefined, on = true): ApplyDetails => {
    const d: ApplyDetails = { ...(on ? ON : BASE) };
    if (disability === undefined) delete d.disability;
    else d.disability = disability;
    return d;
  };
  const VALUES: (Saved | undefined)[] = ['No', 'Yes', 'I do not wish to answer', undefined];

  it('the choices name the topic, and the option text is taken out of the nearby text', () => {
    // The real nearby text, an empty one, and one that holds real prose beside the option: only the first two are generic.
    expect([selfIdTopic(q()), selfIdTopic(q({ attrs: '' })), selfIdTopic(q({ attrs: `We are an equal opportunity employer. ${OPTIONS[0]}` }))])
      .toEqual(['disability', 'disability', null]);
  });

  it('switch on: each saved value goes the way "Disability Status" with the same options goes', () => {
    // I10: a loose match is never typed, so "No" and "Yes" go to the voluntary call carrying the detail; a decline takes its one option.
    expect(VALUES.map((v) => [v, rulePlan(q(), profileWith(v))]))
      .toEqual([['No', 'LEFT'], ['Yes', 'LEFT'], ['I do not wish to answer', 'check:I do not want to answer(profile)'], [undefined, 'ASK']]);
    const same = q({ label: 'Disability Status', kind: 'select', options: ['Select...', ...OPTIONS] });
    expect(VALUES.map((v) => [v, rulePlan(same, profileWith(v))]))
      .toEqual([['No', 'LEFT'], ['Yes', 'LEFT'], ['I do not wish to answer', 'select:I do not want to answer(profile)'], [undefined, 'ASK']]);
  });

  it('switch on: the voluntary call carries the question and the saved detail, and nothing of the profile', () => {
    const d = profileWith('No');
    const { leftover } = resolveRules([q()], { details: d, saved: [], answers: {}, resumeName: null });
    const m = mapInputs(leftover, d, []);
    expect(m.mainFields).toEqual([]);
    expect(m.vol.map((v) => [v.input.fields[0].detail, v.input.fields[0].label, v.input.candidate, v.input.saved]))
      .toEqual([['No', 'Please check one of the boxes below:', {}, []]]);
    expect(mapInputs(leftover, profileWith('I do not wish to answer'), []).vol).toEqual([]);
  });

  it('switch off: nothing changes, and the question is left for the user', () => {
    expect([rulePlan(q(), BASE), leftWhy(q(), true), leftWhy(q(), false)]).toEqual(['ASK', null, 'voluntary']);
  });

  it('stays as today: a bare Yes/No list, one side only, accommodation wording, another question over these options', () => {
    const cases: [string, Field][] = [
      ['a bare Yes/No list', q({ options: ['Yes', 'No'], attrs: '' })],
      ['only the Yes option', q({ options: [OPTIONS[0]], attrs: '' })],
      ['only the No option', q({ options: [OPTIONS[1]], attrs: '' })],
      ['an accommodation option', q({ options: [...OPTIONS, 'Yes, and I need an accommodation'] })],
      ['an accommodation question', q({ label: 'Do you need an accommodation for a disability?' })],
      ["another person's question", q({ label: 'Does a family member have a disability?' })],
      ["another person's section", q({ section: 'Emergency contact' })],
    ];
    // Every one of these is what it is today (measured 2027-01-01 before the change).
    expect(cases.map(([n, f]) => [n, selfIdTopic(f), rulePlan(f, ON), leftWhy(f, true), leftWhy(f, false)])).toEqual([
      ['a bare Yes/No list', null, 'LEFT', null, null],
      ['only the Yes option', null, 'ASK', 'voluntary', 'voluntary'],
      ['only the No option', null, 'ASK', 'voluntary', 'voluntary'],
      ['an accommodation option', null, 'ASK', 'voluntary', 'voluntary'],
      ['an accommodation question', null, 'ASK', 'voluntary', 'voluntary'],
      ["another person's question", null, 'ASK', 'voluntary', 'voluntary'],
      ["another person's section", null, 'ASK', 'voluntary', 'voluntary'],
    ]);
  });

  it('a label is generic only when every one of its words is, however it goes on', () => {
    const list = (label: string) => selfIdTopic(q({ label, options: ['Male', 'Female'], attrs: '' }));
    expect(['Please check one of the boxes below', 'Please select one of the following', 'Please choose one of the boxes below'].map(list)).toEqual(['gender', 'gender', 'gender']);
    expect(['Please check one of the boxes below: Which mentor would you like?', 'Please check one of the interviewer boxes'].map(list)).toEqual([null, null]);
  });
});
