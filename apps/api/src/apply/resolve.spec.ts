import { prompts, type ApplyDetails, type SavedAnswer } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { type Field, isSecret } from './extract';
import { savedKey } from './saved-answers';
import { applyAi, isEssay, isSalary, isVoluntary, mapPromptInput, matchOption, resolveRules, type ResolveCtx, unmarked } from './resolve';

let n = 0;
const f = (label: string, o: Partial<Field> = {}): Field => ({
  id: `f${++n}`, kind: 'text', label, name: null, required: false, options: [], value: '', stamped: false, userValue: false, formValue: '', attrs: '', placeholder: null, section: '', ...o,
});
const details: ApplyDetails = { fullName: 'Ada King Lovelace', email: 'ada@x.io', phone: '5550100', city: 'London', authorizedUs: 'Yes' };
const ctx = (o: Partial<ResolveCtx> = {}): ResolveCtx => ({ details, resumePath: '/r/resume.pdf', saved: [], answers: {}, ...o });
const saved = (question: string, answer: string, key = question.toLowerCase()): SavedAnswer => ({ id: 1, key, question, answer, uses: 0, lastUsedOn: null, secret: false });
const one = (field: Field, c: ResolveCtx = ctx()) => {
  const r = resolveRules([field], c);
  return { plan: r.plans[0], leftover: r.leftover };
};

describe('matchOption', () => {
  it('options exact', () => {
    expect(matchOption(['Canada', 'United States'], ' united states ')).toEqual({ option: 'United States', loose: false });
    expect(matchOption(['Yes, I am', 'No'], 'Yes')).toEqual({ option: 'Yes, I am', loose: true });
    expect(matchOption(['Yes', 'No'], 'No, now or later')).toEqual({ option: 'No', loose: true });
    expect(matchOption(['Not sure', 'No'], 'No')).toEqual({ option: 'No', loose: false });
    // whole words only: "No" is not inside "Not sure"
    expect(matchOption(['Not sure', 'Maybe'], 'No')).toBeNull();
    expect(matchOption(['Senior engineer', 'Manager'], 'senior')).toEqual({ option: 'Senior engineer', loose: true });
    expect(matchOption(['Canada', 'United States'], 'USA')).toBeNull();
    expect(matchOption(['Canada'], '  ')).toBeNull();
    expect(matchOption(['Retired', 'Not currently employed'], 'Not employed')).toEqual({ option: 'Not currently employed', loose: true });
    expect(matchOption(['—', 'Other'], '?')).toBeNull();
    expect(matchOption(['Visa holder', 'US citizen'], 'I am a US citizen')).toEqual({ option: 'US citizen', loose: true });
  });

  it('options that differ only by symbols: the option whose text is the answer wins; an ambiguous answer is no match; a symbol-only text matches by its text', () => {
    expect(matchOption(['< 1 year', '> 1 year'], '> 1 year')).toEqual({ option: '> 1 year', loose: false });
    expect(matchOption(['< 1 year', '> 1 year'], ' > 1 YEAR ')).toEqual({ option: '> 1 year', loose: false });
    expect(matchOption(['$100k+', '$100k'], '$100k')).toEqual({ option: '$100k', loose: false });
    expect(matchOption(['< 1 year', '> 1 year'], '1 year')).toBeNull();
    expect(matchOption(['Yes!', 'Yes?'], 'yes')).toBeNull();
    expect(matchOption(['—', 'Yes'], '—')).toEqual({ option: '—', loose: false });
    expect(matchOption(['—', '-', 'Yes'], '-')).toEqual({ option: '-', loose: false });
    expect(matchOption(['—', 'Yes'], '?')).toBeNull();
    expect(matchOption(['yes.', 'No'], 'Yes')).toEqual({ option: 'yes.', loose: false });
    const lvl = f('Experience', { kind: 'select', required: true, options: ['< 1 year', '> 1 year'] });
    expect(applyAi([lvl], { fields: [{ id: lvl.id, value: '> 1 year', basis: 'guess', essay: false }] })[0]).toMatchObject({ action: 'select', value: '> 1 year', source: 'guess' });
  });

  it('a symbol-only answer compares by its trimmed text (padding aside)', () => {
    expect(matchOption(['N/A', 'Yes'], ' n/a ')).toEqual({ option: 'N/A', loose: false });
    expect(matchOption(['—', 'Yes'], '  —  ')).toEqual({ option: '—', loose: false });
    expect(matchOption(['—', '–', 'Yes'], ' – ')).toEqual({ option: '–', loose: false });
  });

  it('loose needs every word of the shorter text in the option; a tie is no match (A8)', () => {
    expect(matchOption(['United Kingdom', 'United States'], 'United States of America')).toEqual({ option: 'United States', loose: true });
    expect(matchOption(['Not sure', 'Maybe'], 'Not applicable')).toBeNull();
    expect(matchOption(['Yes, I am', 'Yes, but later'], 'Yes')).toBeNull();
    expect(matchOption(['Yes, I am', 'No'], 'Yes')).toEqual({ option: 'Yes, I am', loose: true });
  });

  it('a Country select gets an option, never a non-option', () => {
    const country = f('Country', { kind: 'select', options: ['Canada', 'United States'], required: true });
    const ai = (value: string) => ({ fields: [{ id: country.id, value, basis: 'guess' as const, essay: false }] });
    expect(applyAi([country], ai('united states'))).toEqual([{ fieldId: country.id, action: 'select', value: 'United States', source: 'guess' }]);
    const [p] = applyAi([country], ai('USA'));
    expect(p.action).toBe('ask');
    expect(p.value).toBeUndefined();
    expect(p.ask).toMatchObject({ reason: 'required', kind: 'choice', options: ['Canada', 'United States'] });
  });

  it('a profile value that is no exact option sets nothing: the field is left for the AI', () => {
    const r = one(f('Are you authorized to work in the United States?', { kind: 'radio', options: ['Yes, I am authorized', 'No'] }));
    expect(r.plan).toBeUndefined();
    expect(r.leftover).toHaveLength(1);
  });

  it('an overlap is no match on employment, saved answers, salary and voluntary fields', () => {
    const emp: ApplyDetails = { ...details, employment: 'Employed, open to offers' };
    expect(one(f('Employment status', { kind: 'select', options: ['Employed', 'Unemployed', 'Open to offers'] }), ctx({ details: emp }))).toMatchObject({ plan: undefined, leftover: [{ label: 'Employment status' }] });
    const hybrid = f('Are you open to working in a hybrid setting?', { kind: 'radio', options: ['Yes', 'No', 'Remote only'] });
    expect(one(hybrid, ctx({ saved: [saved(hybrid.label, 'No, I only work remotely', savedKey(hybrid.label))] }))).toMatchObject({ plan: undefined, leftover: [{ id: hybrid.id }] });
    const sal = f('Desired salary', { kind: 'select', options: ['$100k-$130k', '$130k+'] });
    expect(one(sal, ctx({ saved: [saved(sal.label, '120000', savedKey(sal.label))] })).plan?.ask).toMatchObject({ reason: 'salary' });
    const vol = f('Employment status', { kind: 'radio', options: ['Employed', 'Unemployed', 'Protected veteran'] });
    const c = ctx({ details: emp });
    expect(one(vol, c).plan?.ask).toMatchObject({ reason: 'voluntary' });
    expect(mapPromptInput([vol], emp, []).fields).toEqual([]);
    // a saved voluntary detail that overlaps exactly one option is still asked
    expect(one(f('Veteran status', { kind: 'radio', options: ['Protected veteran', 'Not a veteran'] }), ctx({ details: { veteran: 'I am a protected veteran' } })).plan?.ask).toMatchObject({ reason: 'voluntary' });
  });

  it('a saved salary that is no exact option is asked with the saved answer shown', () => {
    const sal = f('Desired salary', { kind: 'select', options: ['$100k-$130k', '$130k+'] });
    expect(one(sal, ctx({ saved: [saved(sal.label, '120000', savedKey(sal.label))] })).plan?.ask).toMatchObject({ reason: 'salary', context: 'Your saved answer: 120000' });
    expect(one(f('Desired salary', { kind: 'select', options: ['$100k-$130k', '$130k+'] })).plan?.ask).toMatchObject({ reason: 'salary', context: null });
  });

  it('an exact option is set across case and punctuation', () => {
    expect(one(f('Will you now or in the future require sponsorship?', { kind: 'select', options: ['yes.', 'No'] }), ctx({ details: { ...details, sponsorship: 'Yes' } })).plan).toMatchObject({ action: 'select', value: 'yes.', source: 'profile' });
  });

  it('a profile value on an option field is the option', () => {
    expect(one(f('Are you authorized to work in the US?', { kind: 'select', options: ['Yes', 'No'] })).plan).toMatchObject({ action: 'select', value: 'Yes', source: 'profile' });
    // no option matches: not filled by the rule
    const r = one(f('Are you authorized to work in the US?', { kind: 'select', options: ['Citizen', 'Visa holder'] }));
    expect(r.plan).toBeUndefined();
    expect(r.leftover).toHaveLength(1);
  });
});

describe('resolveRules', () => {
  it('profile rules by label', () => {
    const fields = [f('Full name'), f('First name'), f('Last name'), f('Email address'), f('Mobile phone'), f('City'), f('LinkedIn profile'), f('Portfolio')];
    const { plans, leftover } = resolveRules(fields, ctx({ details: { ...details, linkedin: 'in/ada', website: 'ada.dev' } }));
    expect(plans.map((p) => [p.action, p.value, p.source])).toEqual([
      ['fill', 'Ada King Lovelace', 'profile'], ['fill', 'Ada', 'profile'], ['fill', 'King Lovelace', 'profile'], ['fill', 'ada@x.io', 'profile'],
      ['fill', '5550100', 'profile'], ['fill', 'London', 'profile'], ['fill', 'in/ada', 'profile'], ['fill', 'ada.dev', 'profile'],
    ]);
    expect(leftover).toEqual([]);
  });

  const full: ApplyDetails = { ...details, linkedin: 'in/ada', website: 'ada.dev', sponsorship: 'No, now or later', employment: 'Not employed', earliestStart: 'June' };
  const byProfile = (label: string) => one(f(label), ctx({ details: full })).plan?.source === 'profile';
  it('profile rules: must-hit labels', () => {
    const hit = [
      'First Name*', 'Last name', 'Full name (required)', 'Email', 'E-mail address', 'Phone', 'Mobile phone number', 'City', 'Location',
      'LinkedIn Profile', 'Website', 'Portfolio URL', 'Legal first name (optional)', 'Surname:',
      'Are you legally authorized to work in the United States?', 'Are you authorized to work in the U.S.?', 'Authorized to work in the US*',
      'Will you now or in the future require sponsorship for employment visa status (e.g., H-1B visa status)?', 'Do you require visa sponsorship?',
      'Will you require sponsorship now or in the future?',
      'Employment status', 'Current employment status', 'Are you currently employed?',
      'Start date', 'Earliest start date', 'When can you start?', 'Available start date',
      'Phone (optional)', 'Email (e.g. ada@x.io)', 'Are you authorized to work in the US? (required)',
    ];
    expect(hit.filter((l) => !byProfile(l))).toEqual([]);
    expect(one(f('First Name*'), ctx({ details: full })).plan.value).toBe('Ada');
    expect(one(f('Are you legally authorized to work in the United States?'), ctx({ details: full })).plan.value).toBe('Yes');
    expect(one(f('Do you require visa sponsorship?'), ctx({ details: full })).plan.value).toBe('No, now or later');
    expect(one(f('Are you currently employed?'), ctx({ details: full })).plan.value).toBe('Not employed');
    expect(one(f('When can you start?'), ctx({ details: full })).plan.value).toBe('June');
  });

  it('profile rules: must-miss labels', () => {
    const miss = [
      'Name of current employer', 'Name pronunciation', 'Relocation assistance needed?', 'Which office location are you applying to?', 'Phone extension',
      'Years of mobile development experience', 'Emergency contact phone', 'How did you hear about us? (LinkedIn, Indeed, referral)', 'Referrer email',
      'Referrer first name', 'Referrer last name', 'Recruiter LinkedIn URL', 'How did you find us on LinkedIn?', 'Are you currently employed by a government agency?', 'GitHub username', 'Company website', 'Manager email',
      'Are you authorized to work in Canada?', 'Who authorized your last work permit?',
      'Do you have a sponsor?', 'Sponsor name', 'Does your current employer sponsor your visa?',
      'Employment status of your spouse', 'Previous employment',
      'Start date of your last job', 'Employment start date', 'Project start date',
      'Phone (emergency contact)', 'Name (reference)', 'Website (company)', 'LinkedIn (referral)', 'Start date (for employer)', 'Phone (work)',
      // any other parenthetical is kept, so the anchored rule misses
      'Name (parent or guardian)', 'Phone (spouse)',
      // no excluded word: only the anchoring stops these
      'Spouse first name', 'Spouse last name', 'Spouse email', 'City of birth', 'Preferred work location',
      // an example parenthetical is dropped, so only the exclusion stops these
      'Phone (e.g. work number)', 'Website (e.g. company site)', 'Email (e.g. your manager)', 'Name (e.g. school contact)',
    ];
    expect(miss.filter(byProfile)).toEqual([]);
  });

  it('an unset profile value leaves the field to the AI', () => {
    expect(one(f('Website')).leftover).toHaveLength(1);
    expect(one(f('Last name'), ctx({ details: { fullName: 'Ada' } })).leftover).toHaveLength(1);
  });

  it('resume only on resume field', () => {
    const fields = [f('Resume', { kind: 'file' }), f('Cover letter', { kind: 'file' }), f('Portfolio', { kind: 'file' })];
    expect(resolveRules(fields, ctx()).plans.map((p) => [p.action, p.value, p.source])).toEqual([
      ['upload', '/r/resume.pdf', 'resume-file'], ['skip', undefined, undefined], ['skip', undefined, undefined],
    ]);
    expect(resolveRules(fields, ctx({ resumePath: null })).plans.map((p) => p.action)).toEqual(['skip', 'skip', 'skip']);
    expect(resolveRules(fields, ctx()).leftover).toEqual([]);
  });

  it('user value kept', () => {
    expect(one(f('Email', { value: 'me@y.io', userValue: true })).plan).toEqual({ fieldId: `f${n}`, action: 'keep', value: 'me@y.io', source: 'typed' });
    // the user's value wins over an answer given this run too
    const g = f('Why us?', { kind: 'textarea', value: 'typed', userValue: true });
    expect(one(g, ctx({ answers: { [g.id]: { value: 'answered', source: 'asked' } } })).plan.action).toBe('keep');
  });

  it('answered this run', () => {
    const a = f('Salary expectations');
    const b = f('Gender', { kind: 'select', options: ['Male', 'Female'] });
    const c = f('Notes', { required: true });
    const d = f('Pick one', { kind: 'select', options: ['A', 'B'], required: true });
    const { plans } = resolveRules([a, b, c, d], ctx({ answers: { [a.id]: { value: '150k', source: 'asked' }, [b.id]: { value: 'female', source: 'asked' }, [c.id]: { skip: true }, [d.id]: { value: 'Z', source: 'asked' } } }));
    expect(plans.slice(0, 3)).toEqual([
      { fieldId: a.id, action: 'fill', value: '150k', source: 'asked' },
      { fieldId: b.id, action: 'select', value: 'Female', source: 'asked' },
      { fieldId: c.id, action: 'skip' },
    ]);
    // an answer that is no option is asked again for its own reason; optional and neither voluntary nor salary: left blank
    expect(plans[3]).toMatchObject({ action: 'ask', ask: { reason: 'required', kind: 'choice' } });
    const opt = f('Pick one', { kind: 'select', options: ['A', 'B'] });
    const vol = f('Gender', { kind: 'select', options: ['Male', 'Female'], required: true });
    const sal = f('Salary band', { kind: 'select', options: ['<100k', '100k+'] });
    const r = resolveRules([opt, vol, sal], ctx({ answers: Object.fromEntries([opt, vol, sal].map((x) => [x.id, { value: 'Z', source: 'asked' as const }])) })).plans;
    expect(r.map((p) => [p.action, p.ask?.reason])).toEqual([['skip', undefined], ['ask', 'voluntary'], ['ask', 'salary']]);
  });

  it('voluntary unset asks', () => {
    const g = f('Gender', { kind: 'select', options: ['Male', 'Female', 'Decline to self-identify'] });
    expect(one(g).plan).toMatchObject({ action: 'ask', ask: { reason: 'voluntary', kind: 'choice', options: g.options, label: 'Gender', fieldId: g.id } });
    expect(one(g, ctx({ details: { gender: 'Female' } })).plan).toMatchObject({ action: 'select', value: 'Female', source: 'profile' });
    // unmatched, loose or free text: asked, never guessed
    expect(one(f('Gender', { kind: 'select', options: ['Woman', 'Man'] }), ctx({ details: { gender: 'Female' } })).plan.ask?.reason).toBe('voluntary');
    expect(one(f('Veteran status', { kind: 'radio', options: ['I am a protected veteran', 'I am not a veteran'] }), ctx({ details: { veteran: 'I am not a protected veteran' } })).plan.ask?.reason).toBe('voluntary');
    expect(one(f('Race'), ctx({ details: { race: 'Asian' } })).plan.ask?.reason).toBe('voluntary');
    // no profile detail answers these: always asked, even with a saved answer
    const hisp = f('Are you Hispanic/Latino?', { kind: 'radio', options: ['Yes', 'No'] });
    expect(one(hisp, ctx({ details: { race: 'Hispanic or Latino' }, saved: [saved('Are you Hispanic/Latino?', 'Yes', 'are you hispaniclatino')] })).plan).toMatchObject({ action: 'ask', ask: { reason: 'voluntary' } });
    expect(one(f('Sexual orientation', { kind: 'select', options: ['Yes'] }), ctx({ details: { gender: 'Male', race: 'Asian' } })).plan.ask?.reason).toBe('voluntary');
    expect(mapPromptInput([hisp, f('Sexual orientation')], details, [saved('Sexual orientation', 'x')])).toMatchObject({ fields: [], saved: [] });
    // a saved answer is never used for a voluntary field
    expect(one(f('Disability status'), ctx({ saved: [saved('Disability status', 'No')] })).plan.ask?.reason).toBe('voluntary');
  });

  it('a saved C++ answer does not fill the C# field (A7)', () => {
    const c = ctx({ saved: [saved('C++', 'Expert', savedKey('C++'))] });
    expect(one(f('C#'), c).plan).toBeUndefined();
    expect(one(f('C'), c).plan).toBeUndefined();
    expect(one(f('C++'), c).plan).toMatchObject({ action: 'fill', value: 'Expert', source: 'saved' });
  });

  it('saved answer used', () => {
    expect(one(f('How did you hear about us? *'), ctx({ saved: [saved('How did you hear about us?', 'A friend', 'how did you hear about us')] })).plan).toMatchObject({ action: 'fill', value: 'A friend', source: 'saved' });
    expect(one(f('Remote?', { kind: 'select', options: ['Yes', 'No'] }), ctx({ saved: [saved('Remote?', 'yes', 'remote')] })).plan).toMatchObject({ action: 'select', value: 'Yes', source: 'saved' });
    expect(one(f('Remote?', { kind: 'select', options: ['Yes', 'No'] }), ctx({ saved: [saved('Remote?', 'Sometimes', 'remote')] })).leftover).toHaveLength(1);
    // a label with no words never matches an empty key
    expect(one(f('*'), ctx({ saved: [saved('', 'x', '')] })).leftover).toHaveLength(1);
  });

  it('a saved salary is used as asked, so it is reviewed', () => {
    expect(one(f('What are your salary expectations?'), ctx({ saved: [saved('What are your salary expectations?', '150k', 'what are your salary expectations')] })).plan).toMatchObject({ action: 'fill', value: '150k', source: 'asked' });
  });

  it('salary asks even with a profile minimum', () => {
    const c = ctx({ details, saved: [] });
    expect(one(f('Desired salary', { required: true }), c).plan).toMatchObject({ action: 'ask', ask: { reason: 'salary', kind: 'text' } });
    expect(one(f('Compensation expectations', { kind: 'select', options: ['<100k', '100k+'] }), c).plan.ask).toMatchObject({ reason: 'salary', kind: 'choice' });
  });

  it('essay asks', () => {
    expect(one(f('Anything else?', { kind: 'textarea' })).plan).toMatchObject({ action: 'ask', ask: { reason: 'essay', kind: 'essay', draft: null } });
    expect(one(f('Why do you want to work here?')).plan.ask?.kind).toBe('essay');
    expect(one(f('Describe a project (200 words)')).plan.ask?.kind).toBe('essay');
    expect(one(f('Tell us about you', { kind: 'select', options: ['a'] })).leftover).toHaveLength(1);
  });

  it('anything else is left over in order', () => {
    const a = f('Country');
    const b = f('T-shirt size');
    expect(resolveRules([a, f('Email'), b], ctx()).leftover).toEqual([a, b]);
  });
});

describe('question view', () => {
  it('a plain question is not secret; a select keeps its placeholder out of the options and says it', () => {
    expect(one(f('Desired salary', { required: true })).plan.ask).toMatchObject({ placeholder: null });
    const sel = f('Compensation expectations', { kind: 'select', options: ['Select...', '<100k', '100k+'], placeholder: 'Select...' });
    expect(one(sel).plan.ask).toMatchObject({ kind: 'choice', options: ['<100k', '100k+'], placeholder: 'Select...' });
    expect(one(f('Compensation expectations', { kind: 'select', options: ['<100k', '100k+'] })).plan.ask).toMatchObject({ options: ['<100k', '100k+'], placeholder: null });
  });
});

describe('applyAi', () => {
  it('ai unknown required asks, optional skips', () => {
    const req = f('Years of Rust', { required: true });
    const opt = f('Twitter');
    const ok = f('Years of TypeScript');
    const box = f('Relocate?', { kind: 'checkbox', options: ['I will relocate'] });
    const ai = {
      fields: [
        { id: req.id, value: '5', basis: 'unknown' as const, essay: false },
        { id: opt.id, value: null, basis: 'guess' as const, essay: false },
        { id: ok.id, value: '6', basis: 'resume' as const, essay: false },
        { id: box.id, value: 'I will relocate', basis: 'saved' as const, essay: false },
      ],
    };
    expect(applyAi([req, opt, ok, box], ai)).toEqual([
      { fieldId: req.id, action: 'ask', ask: { fieldId: req.id, label: 'Years of Rust', kind: 'text', options: [], required: true, reason: 'required', context: null, draft: null, rememberable: true, placeholder: null, lookups: 0, folders: [] } },
      { fieldId: opt.id, action: 'skip' },
      { fieldId: ok.id, action: 'fill', value: '6', source: 'guess' },
      { fieldId: box.id, action: 'check', value: 'I will relocate', source: 'guess' },
    ]);
  });

  it('no AI answer: required asks, optional skips; a non-exact option value is no answer', () => {
    const req = f('Clearance', { required: true });
    const opt = f('Nickname');
    expect(applyAi([req, opt], null).map((p) => p.action)).toEqual(['ask', 'skip']);
    expect(applyAi([req, opt], { fields: [{ id: req.id, value: '  ', basis: 'guess', essay: false }] }).map((p) => p.action)).toEqual(['ask', 'skip']);
    const lvl = (required: boolean) => f('Level', { kind: 'radio', required, options: ['Senior engineer', 'Staff engineer'] });
    const [r, o] = [lvl(true), lvl(false)];
    const ai = (x: Field, value: string) => applyAi([x], { fields: [{ id: x.id, value, basis: 'guess', essay: false }] })[0];
    expect(ai(r, 'Senior')).toMatchObject({ action: 'ask', ask: { reason: 'required' } });
    expect(ai(o, 'Senior').action).toBe('skip');
    expect(ai(r, 'senior engineer')).toMatchObject({ action: 'check', value: 'Senior engineer', source: 'guess' });
  });
});

describe('mapPromptInput', () => {
  it('map prompt has no voluntary data', () => {
    const d: ApplyDetails = { ...details, gender: 'Male', race: 'Asian', veteran: 'I am a protected veteran', disability: 'Yes', sponsorship: 'No, now or later', basicsConfirmed: true };
    const fields = [f('Country'), f('Gender identity', { kind: 'select', options: ['Male', 'Female'] }), f('Veteran status')];
    const input = mapPromptInput(fields, d, [saved('Gender', 'Male'), saved('How did you hear?', 'A friend')]);
    const text = prompts.applyMap({ ...input, job: { company: 'Acme', title: 'Eng' }, resume: null });
    expect(text).not.toMatch(/Male|Asian|veteran|Gender|Disab|basicsConfirmed/i);
    expect(text).toContain('Country');
    expect(text).toContain('A friend');
    expect(input.candidate).toEqual({ fullName: 'Ada King Lovelace', email: 'ada@x.io', phone: '5550100', city: 'London', authorizedUs: 'Yes', sponsorship: 'No, now or later' });
    expect(input.fields).toEqual([{ id: fields[0].id, label: 'Country', type: 'text', required: false }]);
  });
});

describe('voluntary by option texts (I15)', () => {
  const comm = f('Which communities do you belong to?', { kind: 'checkbox', options: ['I am a protected veteran', 'Person with disability', 'None of these'] });
  it('a question whose options name a voluntary topic is asked and never reaches the AI', () => {
    expect(one(comm).plan).toMatchObject({ action: 'ask', ask: { reason: 'voluntary', options: comm.options } });
    expect(mapPromptInput([comm], { ...details, veteran: 'I am a protected veteran' }, []).fields).toEqual([]);
    // even with a profile detail that exactly matches an option, an option-only match is asked
    expect(one(comm, ctx({ details: { ...details, veteran: 'I am a protected veteran' } })).plan.action).toBe('ask');
    expect(isVoluntary('Which communities do you belong to?')).toBe(false);
  });
  it('a non-voluntary option list stays out', () => {
    const c = f('Country', { kind: 'select', options: ['United States', 'Canada'] });
    expect(one(c).leftover).toEqual([c]);
    expect(mapPromptInput([c], details, []).fields).toHaveLength(1);
  });
  it('an answer that is no option is asked again as voluntary, not skipped or required', () => {
    const p = one(comm, ctx({ answers: { [comm.id]: { value: 'Something else', source: 'asked' } } })).plan;
    expect(p).toMatchObject({ action: 'ask', ask: { reason: 'voluntary' } });
  });
  it('a text field has no options to read', () => {
    expect(one(f('Anything', { kind: 'text', options: ['Veteran'] })).leftover).toHaveLength(1);
  });
  it('the label alone picks the profile key: options never change it', () => {
    const g = f('Gender', { kind: 'select', options: ['Male', 'Female', 'I am a protected veteran'] });
    expect(one(g, ctx({ details: { ...details, gender: 'Male', veteran: 'I am a protected veteran' } })).plan).toMatchObject({ action: 'select', value: 'Male', source: 'profile' });
  });
});

describe('label tests', () => {
  it('isVoluntary, isSalary, isEssay', () => {
    expect(['Gender', 'Sex', 'Race', 'Ethnicity', 'Veteran status', 'Disability'].every(isVoluntary)).toBe(true);
    expect(isVoluntary('Essex office?')).toBe(false);
    expect(['Are you Hispanic/Latino?', 'Sexual orientation', 'Do you identify as LGBTQ+?', 'Are you transgender?', 'Pronouns', 'Latinx heritage'].every(isVoluntary)).toBe(true);
    expect(isVoluntary('Years of experience')).toBe(false);
    expect(['Desired pay', 'Salary', 'Compensation', 'Pay expectations'].every(isSalary)).toBe(true);
    expect(isSalary('Payroll system')).toBe(false);
    expect(isEssay(f('Bio', { kind: 'textarea' }))).toBe(true);
    expect(isEssay(f('Cover letter'))).toBe(true);
    expect(isEssay(f('Cover letter', { kind: 'file' }))).toBe(false);
    expect(isEssay(f('Name'))).toBe(false);
  });
});

describe('secret fields (never to the AI, never guessed)', () => {
  const secrets = [
    f('Social Security Number', { required: true }),
    f('Tax ID', { required: true }),
    f('Identifier', { required: true, name: 'ssn' }),
    f('Number', { required: true, attrs: 'x one-time-code' }),
  ];
  it('a required one is asked; an optional one skipped; none reaches mapPromptInput', () => {
    for (const s of secrets) {
      const { plan, leftover } = one(s);
      expect(plan).toMatchObject({ fieldId: s.id, action: 'ask', ask: { reason: 'required', label: s.label } });
      expect(leftover).toEqual([]);
      const opt = { ...s, id: `${s.id}o`, required: false };
      expect(one(opt)).toEqual({ plan: { fieldId: opt.id, action: 'skip' }, leftover: [] });
    }
    const r = resolveRules([...secrets, f('Nickname')], ctx());
    expect(mapPromptInput(r.leftover, details, []).fields.map((x) => x.label)).toEqual(['Nickname']);
  });
  it('an answer the user gave to it is sent', () => {
    const s = f('Social Security Number', { required: true });
    expect(one(s, ctx({ answers: { [s.id]: { value: '123', source: 'asked' } } })).plan).toMatchObject({ action: 'fill', value: '123', source: 'asked' });
  });
});

describe('isSecret', () => {
  const SECRET = ['Password', 'passwd', 'pw', 'new-password', 'current-password', 'OTP', 'one-time-code', 'One-time code', 'Verification code', 'Enter the verification code', 'token', 'auth_token', 'g-recaptcha-response', 'CAPTCHA', 'csrf', 'xsrf1', '_csrf_token', 'Secret', 'client_secret', 'PIN', 'user_pin', 'SSN', 'ssn', 'Social Security Number', 'social_security', 'Tax ID', 'tax_id', 'SIN', 'National ID', 'Passport number', 'Birth date', 'birthdate', 'bday', 'Date of birth', 'DOB', 'SWIFT code', 'swift_bic', 'PAN number', 'PAN card', 'pan_no', 'Card expiry', 'Expiration date of card', 'card_expiration', 'SIN number'];
  const BENIGN = ['Zip code', 'Postal code', 'postal-code', 'Adobe experience', 'Your opinion', 'Shipping address', 'Security clearance', 'Social media', 'Tax status', 'Referral code', 'Promo code', 'Secretary experience', 'Wisconsin', 'Typing speed', 'Spinnaker', 'Opinion', 'Country code', 'Mapping tools', 'Years of Swift', 'Pan-European', 'Visa expiry', 'Expiration date of work permit', 'SIN-wave', 'Pandas experience'];
  it('every secret label, name or autocomplete matches; no benign one does', () => {
    expect(SECRET.length).toBe(44);
    for (const x of SECRET) {
      expect([x, isSecret(f(x))]).toEqual([x, true]);
      expect([x, isSecret(f('Field', { name: x }))]).toEqual([x, true]);
      expect([x, isSecret(f('Field', { attrs: `id ${x}` }))]).toEqual([x, true]);
    }
    expect(BENIGN.filter((x) => isSecret(f(x, { name: x.toLowerCase().replace(/ /g, '_') })))).toEqual([]);
  });
  it('letter bounds on the short tokens', () => {
    expect(['TIN', 'tin', 'Your TIN'].map((x) => isSecret(f(x)))).toEqual([true, true, true]);
    expect(['Dobson', 'Tinkering', 'Destination', 'Pinterest', 'Sinclair'].filter((x) => isSecret(f(x)))).toEqual([]);
  });
  it('a benign label is resolved as before: a required zip code goes to the AI, not asked', () => {
    expect(one(f('Zip code', { required: true })).leftover).toHaveLength(1);
  });
});

describe('saved secret rows (review round 3)', () => {
  const rows = [saved('Social Security Number', '078-05-1120'), saved('Your PIN', '4321', 'your pin'), saved('Favourite colour', 'Teal')];
  it('never reach the AI prompt input', () => {
    expect(mapPromptInput([f('Nickname')], details, rows).saved).toEqual([{ q: 'Favourite colour', a: 'Teal' }]);
  });
  it('still fill the exact-matching field', () => {
    expect(one(f('Social Security Number', { required: true }), ctx({ saved: rows })).plan).toMatchObject({ action: 'fill', value: '078-05-1120', source: 'saved' });
  });
});

describe('final review: more identifiers are secret (S3)', () => {
  // The probe's labels that read plain on 581c2bb.
  const SECRET = ['National Insurance number', 'NI number', "Driver's licence number", 'Bank account number', 'Routing number', "Mother's maiden name", 'Credit card number', 'CVV', 'Aadhaar number', 'Personal number (personnummer)', 'Security question answer', 'IBAN'];
  const MORE = ["Driver's license number", 'Account number', 'SWIFT/BIC', 'Sort code', 'CVC', 'Security code', 'Card number', 'Debit card', 'Card expiry', 'Maiden name', 'PAN', 'NRIC', 'NHS number', 'Medicare number', 'Tax file number'];
  const BENIGN = ['Full name', 'Email', 'Phone', 'City', 'Zip code', 'Your opinion', 'Tax status', 'Years of Rust', 'LinkedIn profile', 'Earliest start date', 'Company name', 'Japan or remote?', 'Previous employer', 'Panel interview availability', 'Account manager experience', 'Banking sector experience', 'Licensed to practise?', 'Card game designer'];
  it('the 12 probe labels and the other listed identifiers are secret; 18 benign labels are not', () => {
    expect(SECRET.filter((x) => !isSecret(f(x)))).toEqual([]);
    expect(MORE.filter((x) => !isSecret(f(x)))).toEqual([]);
    expect(BENIGN.length).toBe(18);
    expect(BENIGN.filter((x) => isSecret(f(x)))).toEqual([]);
  });
  it('a saved answer with a run of 7+ digits never reaches the AI prompt; a short number does', () => {
    const rows = [saved('Account', '12345678'), saved('Card', '4111 1111 1111 1111'), saved('Ref', '12-34-56.78'), saved('Years of Rust', '5'), saved('Postcode', 'SW1A 1AA')];
    expect(mapPromptInput([f('Nickname')], details, rows).saved).toEqual([{ q: 'Years of Rust', a: '5' }, { q: 'Postcode', a: 'SW1A 1AA' }]);
  });
});

describe('final review: someone else\'s details by section (C1)', () => {
  const ref = (label: string, o: Partial<Field> = {}) => f(label, { section: 'Professional reference', ...o });
  it('Name, Email, Phone in a reference section are never filled from the profile: asked when required, else skipped', () => {
    const r = resolveRules([ref('Name', { required: true }), ref('Email', { required: true, kind: 'email' }), ref('Phone', { kind: 'tel' })], ctx());
    expect(r.plans.map((p) => p.action)).toEqual(['ask', 'ask', 'skip']);
    expect(r.plans[0].ask).toMatchObject({ label: 'Name', reason: 'required', context: 'Professional reference' });
    expect(r.leftover).toEqual([]);
  });
  it('nor from a saved answer, nor sent to the AI', () => {
    const r = resolveRules([ref('Favourite colour')], ctx({ saved: [saved('Favourite colour', 'Teal')] }));
    expect(r.plans).toEqual([{ fieldId: expect.any(String), action: 'skip' }]);
    expect(r.leftover).toEqual([]);
  });
  it('every listed word, in the section or the label', () => {
    for (const s of ['References', 'Referee 1', 'Emergency contact', 'Next of kin', 'Guarantor', 'Supervisor', 'Your manager', 'Spouse', 'Parent or guardian'])
      expect([s, one(f('Name', { section: s, required: true })).plan.action]).toEqual([s, 'ask']);
    expect(one(f('Supervisor email', { kind: 'email', required: true })).plan.action).toBe('ask');
  });
  it('control: a plain Contact information section still fills from the profile', () => {
    const r = resolveRules([f('Name', { section: 'Contact information' }), f('Email', { section: 'Contact information', kind: 'email' })], ctx());
    expect(r.plans.map((p) => [p.action, p.value])).toEqual([['fill', 'Ada King Lovelace'], ['fill', 'ada@x.io']]);
  });
  it('the user\'s own answer to such a field is used', () => {
    const s = ref('Name', { required: true });
    expect(one(s, ctx({ answers: { [s.id]: { value: 'Grace Hopper', source: 'asked' } } })).plan).toMatchObject({ action: 'fill', value: 'Grace Hopper', source: 'asked' });
  });
});

describe('sanitize 2, batch A', () => {
  const file = (label: string, o: Partial<Field> = {}) => f(label, { kind: 'file', ...o });
  it('A7: the resume goes to a file field its section or nearby text calls the resume (Greenhouse, Workday)', () => {
    const gh = file('Attach', { section: 'Resume/CV *', required: true });
    const wd = file('Select files', { section: 'Resume', attrs: 'cv' });
    const near = file('', { attrs: 'upload_1 Curriculum vitae' });
    for (const x of [gh, wd, near]) expect(one(x).plan).toMatchObject({ action: 'upload', value: '/r/resume.pdf', source: 'resume-file' });
    expect(one(file('Cover Letter', { section: 'Resume/CV' })).plan.action).toBe('skip');
    expect(one(file('Portfolio', { required: true })).plan.action).toBe('skip');
  });

  it('A10: voluntary and exact options compare on normalised words', () => {
    expect(matchOption(['Decline To Self Identify'], 'Decline to self-identify')).toEqual({ option: 'Decline To Self Identify', loose: false });
    expect(matchOption(['Not a veteran', 'Decline  to self-identify.'], 'decline to self identify')).toEqual({ option: 'Decline  to self-identify.', loose: false });
    expect(matchOption(['I do not want to answer'], 'I do not wish to answer')).toBeNull();
    expect(matchOption(['—'], '?')).toBeNull();
    const gender = f('Gender', { kind: 'select', options: ['Select...', 'Male', 'Decline To Self Identify'], required: true });
    expect(one(gender, ctx({ details: { ...details, gender: 'Decline to self-identify' } })).plan).toMatchObject({ action: 'select', value: 'Decline To Self Identify', source: 'profile' });
    const dis = f('Disability status', { kind: 'select', options: ['Yes', 'No', 'I do not want to answer'], required: true });
    expect(one(dis, ctx({ details: { ...details, disability: 'I do not wish to answer' } })).plan).toMatchObject({ action: 'ask', ask: { reason: 'voluntary' } });
  });

  it('A11: more name labels fill from the profile', () => {
    const names = (label: string) => one(f(label), ctx()).plan;
    expect(names('Legal Name - First Name')).toMatchObject({ value: 'Ada', source: 'profile' });
    expect(names('Legal Name - Last Name')).toMatchObject({ value: 'King Lovelace', source: 'profile' });
    for (const l of ['Legal first name', 'Given name(s)']) expect(names(l)).toMatchObject({ value: 'Ada', source: 'profile' });
    for (const l of ['Family name', 'Surname']) expect(names(l)).toMatchObject({ value: 'King Lovelace', source: 'profile' });
    expect(one(f('Referrer first name')).plan).toBeUndefined();
  });

  it('A8: "currently authorized to work" fills from the profile', () => {
    expect(one(f('Are you currently authorized to work in the US?')).plan).toMatchObject({ value: 'Yes', source: 'profile' });
  });

  it('A2: a voluntary word in any of the field texts asks it; every label source is tested for a secret', () => {
    const near = f('Applicant', { attrs: 'x Gender' });
    expect(one(near).plan).toMatchObject({ action: 'ask', ask: { reason: 'voluntary' } });
    expect(mapPromptInput([near], details, []).fields).toEqual([]);
    const ssn = f('Tax', { attrs: 'x Social Security Number', required: true });
    expect(one(ssn).plan).toMatchObject({ action: 'ask', ask: { reason: 'required', rememberable: false } });
  });

  it('A13: a voluntary or secret question is not rememberable; the rest are', () => {
    const q = (x: Field) => one(x).plan.ask;
    expect(q(f('Gender', { kind: 'select', options: ['Male', 'Female'] }))).toMatchObject({ reason: 'voluntary', rememberable: false });
    expect(q(f('Social Security Number', { required: true }))).toMatchObject({ rememberable: false });
    expect(q(f('Desired salary'))).toMatchObject({ reason: 'salary', rememberable: true });
    expect(q(f('Why us?', { kind: 'textarea' }))).toMatchObject({ reason: 'essay', rememberable: true });
  });
});

describe('voluntary words are whole words', () => {
  it('grace, embrace and terrace are not race; real labels still are', () => {
    for (const l of ['Grace period', 'Embrace change', 'Terrace', 'Brace yourself', 'Surplus', 'Essex office']) expect([l, isVoluntary(l)]).toEqual([l, false]);
    for (const l of ['Race', 'Race/Ethnicity', 'Your race', 'Gender', 'Gender identity', 'Veteran status', 'Are you a protected veteran?', 'Disability status', 'Hispanic or Latino', 'Sexual orientation', 'Pronouns', 'LGBTQ+', 'Transgender', 'Sex'])
      expect([l, isVoluntary(l)]).toEqual([l, true]);
  });
});

describe('the required mark', () => {
  it('strips trailing marks and stays linear on a long run of stars (a hostile label)', () => {
    expect(unmarked('Full name * (required) ✱ ')).toBe('Full name');
    expect(unmarked('Rate (1-5)')).toBe('Rate (1-5)');
    const t = Date.now();
    expect(unmarked(`Full name${'*'.repeat(300)} x`)).toBe(`Full name${'*'.repeat(300)} x`);
    expect(Date.now() - t).toBeLessThan(200);
  });
});

describe('a Yes/No pair', () => {
  const pair = (label: string, o: Partial<Field> = {}) => f(label, { kind: 'buttons', options: ['Yes', 'No'], required: true, ...o });
  it('is answered from the profile with one of its options', () => {
    const p = pair('Are you authorized to work in the United States?');
    expect(one(p).plan).toEqual({ fieldId: p.id, action: 'check', value: 'Yes', source: 'profile' });
  });
  it('goes to the AI, then is asked as a choice', () => {
    const r = one(pair('Have you heard of TRM before applying?'));
    expect(r.leftover).toHaveLength(1);
    expect(applyAi(r.leftover, null)[0].ask).toMatchObject({ kind: 'choice', options: ['Yes', 'No'], reason: 'required' });
  });
  it('asks when the AI value matches no option', () => {
    const q = pair('Q');
    expect(applyAi([q], { fields: [{ id: q.id, value: 'Maybe', basis: 'resume' }] } as never)[0].action).toBe('ask');
  });
  it('asks a voluntary pair, never from the profile', () => {
    const v = f('Self-identification', { kind: 'buttons', options: ['Yes', 'No'], attrs: 'Are you a protected veteran?' });
    expect(one(v).plan).toMatchObject({ action: 'ask', ask: { kind: 'choice', reason: 'voluntary', rememberable: false } });
  });
  it('asks a voluntary pair even when the profile holds an exact option', () => {
    const c = ctx({ details: { ...details, disability: 'Yes' } });
    const q = pair('Do you require an accommodation due to a disability?');
    expect(one(q, c).plan).toMatchObject({ action: 'ask', ask: { kind: 'choice', reason: 'voluntary' } });
    const t = f('Self-identification', { kind: 'buttons', options: ['Yes', 'No'], attrs: 'Do you have a disability?' });
    expect(one(t, c).plan).toMatchObject({ action: 'ask', ask: { reason: 'voluntary' } });
  });
});

describe('a typeahead', () => {
  it('is asked as free text, with no options', () => {
    expect(applyAi([f('Country', { kind: 'combobox', required: true })], null)[0].ask).toMatchObject({ kind: 'text', options: [] });
  });
  it('is filled with the answer given', () => {
    const q = f('Country', { kind: 'combobox' });
    const c = ctx({ answers: { [q.id]: { value: 'United States of America', source: 'asked' } } });
    expect(one(q, c).plan).toMatchObject({ action: 'fill', value: 'United States of America', source: 'asked' });
  });
});

describe('a combobox the runner listed options for (a react-select box)', () => {
  const box = (label: string, options: string[], o: Partial<Field> = {}) => f(label, { kind: 'combobox', required: true, options, chosen: [], ...o });
  it('is asked as a choice of its options; one with no options stays a text question', () => {
    const c = ctx();
    expect(applyAi([box('Country', ['Canada', 'Mexico'])], null)[0].ask).toMatchObject({ kind: 'choice', options: ['Canada', 'Mexico'] });
    expect(applyAi([box('Location (City)', [])], null)[0].ask).toMatchObject({ kind: 'text', options: [] });
    // Its options count as its texts: options naming a voluntary topic make it voluntary, whatever its title.
    expect(one(box('Which applies to you?', ['Hispanic or Latino', 'Not Hispanic or Latino']), c).plan.ask).toMatchObject({ kind: 'choice', reason: 'voluntary' });
  });
  it('lands on an exact option only: the profile "Yes" is "Yes"; an overlap goes to the AI, with the options', () => {
    const q = 'Are you legally authorized to work in the United States?';
    expect(one(box(q, ['Yes', 'No'])).plan).toMatchObject({ action: 'fill', value: 'Yes', source: 'profile' });
    const worded = box(q, ['Yes, I am', 'No']);
    expect(one(worded).leftover).toEqual([worded]);
    expect(mapPromptInput([worded], details, []).fields[0]).toMatchObject({ options: ['Yes, I am', 'No'] });
    expect(applyAi([worded], { fields: [{ id: worded.id, value: 'Yes', basis: 'guess', essay: false }] })[0]).toMatchObject({ action: 'ask' });
    expect(applyAi([worded], { fields: [{ id: worded.id, value: 'Yes, I am', basis: 'guess', essay: false }] })[0]).toMatchObject({ action: 'fill', value: 'Yes, I am', source: 'guess' });
    // An answer that is no option is asked again; an unlisted box takes the text as typed.
    const asked = box('Country', ['Canada', 'Mexico']);
    expect(one(asked, ctx({ answers: { [asked.id]: { value: 'Canadia', source: 'asked' } } })).plan).toMatchObject({ action: 'ask' });
    const free = box('Location (City)', []);
    expect(one(free, ctx({ answers: { [free.id]: { value: 'Austin', source: 'asked' } } })).plan).toMatchObject({ action: 'fill', value: 'Austin' });
  });
});
