// readPage on Ashby's checkbox-group questions: one field per question, titled by the question, on real headless Chrome.
import { describe, expect, it } from 'vitest';
import { isSecret, readPage } from './extract';
import { cold, on } from './test/forms';
import { ASHBY_CSS, ASHBY_LIVE } from './test/ashby-live';

const A = ASHBY_LIVE;
const PAGE = `${ASHBY_CSS}<form method=post>${A.checkboxHear}${A.checkboxOrientation}${A.checkboxEthnicity}${A.checkboxCommunities}<button type=submit>Submit</button></form>`;

const HEAR = [
  'Word of Mouth',
  'Techqueria',
  'Company Award',
  'Social Media (excluding job advertisements on Linkedin)',
  'Press Article',
  'Friend/Acquaintance',
  'Industry Event',
  'Recruiter',
  'Company Careers Page',
  'Job Advertisement (Linkedin, Glassdoor, Indeed)',
];
const ORIENTATION = [
  'Bisexual',
  'Lesbian',
  'Gay',
  'Queer',
  'Heterosexual / straight',
  'Other',
  'I prefer not to answer',
];
const ETHNICITY = [
  'Asian or Asian American',
  'Black or African American',
  'Hispanic or Latine',
  'Indigenous or Native American',
  'Native Hawaiian or Other Pacific Islander',
  'White',
  'Other',
  'I prefer not to answer',
];
const COMMUNITIES = [
  'Person with disability',
  'Neurodiverse',
  'Veteran',
  'Parent',
  'Refugee or immigrant',
  'None of the above',
  'I prefer not to answer',
];
const SELECT_ALL = ' Please select all that apply.';
const QUESTIONS: [string, boolean, string[]][] = [
  ['How did you hear about this job?', true, HEAR],
  [
    `How do you identify your sexual orientation?${SELECT_ALL}`,
    false,
    ORIENTATION,
  ],
  [`Which ethnicity(ies) do you identify with?${SELECT_ALL}`, false, ETHNICITY],
  [
    `Which of the following communities do you belong to?${SELECT_ALL}`,
    false,
    COMMUNITIES,
  ],
];

// Two questions outside Ashby's container whose checkboxes share one name: main's reader makes ONE field of the four
// (labelled by the first legend). Recorded by running this arm on main before the change.
const CONTROL =
  '<fieldset><legend>Languages</legend><label><input type=checkbox name="skills[]" value=py> Python</label><label><input type=checkbox name="skills[]" value=go> Go</label></fieldset>' +
  '<fieldset><legend>Tools</legend><label><input type=checkbox name="skills[]" value=dk> Docker</label><label><input type=checkbox name="skills[]" value=git> Git</label></fieldset>';

describe('readPage: Ashby checkbox groups', () => {
  it(
    'reads each question as one field with its own title',
    () =>
      on(PAGE, async (page) => {
        const r = await readPage(page, cold);
        const boxes = r.fields.filter((f) => f.kind === 'checkbox');
        expect(boxes.map((f) => [f.label, f.required, f.options])).toEqual(
          QUESTIONS,
        );
        const optionTexts = new Set(QUESTIONS.flatMap(([, , o]) => o));
        for (const f of boxes)
          expect(optionTexts.has(f.label), f.label).toBe(false);
        // The 32 inputs are spread over the four fields; none is stamped twice.
        const stamps = await page
          .locator('input[type=checkbox][data-jh-f]')
          .evaluateAll((els) => els.map((e) => e.getAttribute('data-jh-f')));
        expect(new Set(stamps).size).toBe(4);
        expect(stamps.length).toBe(32);
      }),
    60000,
  );

  it(
    'keeps main grouping for same-named checkboxes outside Ashby',
    () =>
      on(
        `<form method=post>${CONTROL}<button type=submit>Submit</button></form>`,
        async (page) => {
          const r = await readPage(page, cold);
          expect(
            r.fields.map((f) => ({
              kind: f.kind,
              label: f.label,
              required: f.required,
              options: f.options,
              name: f.name,
            })),
          ).toEqual([
            {
              kind: 'checkbox',
              label: 'Languages',
              required: false,
              options: ['Python', 'Go', 'Docker', 'Git'],
              name: 'skills[]',
            },
          ]);
        },
      ),
    60000,
  );

  it(
    'leaves Ashby radios, typeaheads and Yes/No pairs as they were',
    () =>
      on(
        `${ASHBY_CSS}<form method=post>${A.typeaheadRequired}${A.radio}${A.consentRadio}${A.yesno}${A.checkboxHear}<button type=submit>Submit</button></form>`,
        async (page) => {
          const r = await readPage(page, cold);
          // The first four rows are exactly what main reads (measured on main before the change).
          expect(
            r.fields
              .slice(0, 4)
              .map((f) => [f.kind, f.label, f.required, f.options]),
          ).toEqual([
            ['combobox', 'Select your country of employment', true, []],
            [
              'radio',
              'What is your current notice period (if applicable)?',
              true,
              ['1-2 weeks', '3-4 weeks', '1 month', '2 months', '3+ months'],
            ],
            [
              'radio',
              'By submitting your application, you are agreeing not to use AI interview tools during the TRM interview process unless explicitly permitted in the interview materials or by a TRM interviewer.',
              true,
              ['I agree'],
            ],
            [
              'buttons',
              'Do you have at least 8 years of operating software?',
              true,
              ['Yes', 'No'],
            ],
          ]);
          expect(
            r.fields
              .slice(4)
              .map((f) => [f.kind, f.label, f.required, f.options]),
          ).toEqual([['checkbox', ...QUESTIONS[0]]]);
        },
      ),
    60000,
  );

  it(
    'does not merge two text inputs inside one Ashby container',
    () =>
      on(
        '<form method=post><div data-field-path=p><label>First<input name=a></label><label>Last<input name=b></label></div><button type=submit>Submit</button></form>',
        async (page) => {
          const r = await readPage(page, cold);
          expect(r.fields.map((f) => [f.kind, f.label])).toEqual([
            ['text', 'First'],
            ['text', 'Last'],
          ]);
        },
      ),
    60000,
  );

  const BOX = (n: string) =>
    `<label><input type=checkbox name="${n}">${n}</label>`;
  const SHAPE = async (html: string) => {
    let out: [string, string, string[]][] = [];
    await on(
      `<form method=post>${html}<button type=submit>Submit</button></form>`,
      async (page) => {
        out = (await readPage(page, cold)).fields.map((f) => [
          f.kind,
          f.label,
          f.options,
        ]);
      },
    );
    return out;
  };

  it('reads two checkbox questions inside one container as two fields', async () => {
    const fields = await SHAPE(
      `<div data-field-path=p><fieldset><label for=zz>First question?</label>${BOX('A1')}${BOX('A2')}</fieldset><fieldset><label for=zz>Second question?</label>${BOX('B1')}${BOX('B2')}</fieldset></div>`,
    );
    expect(fields).toEqual([
      ['checkbox', 'First question?', ['A1', 'A2']],
      ['checkbox', 'Second question?', ['B1', 'B2']],
    ]);
  }, 60000);

  it('keeps a consent checkbox beside a group out of the group', async () => {
    const fields = await SHAPE(
      `<div data-field-path=p><fieldset><label for=zz>Pick?</label>${BOX('A1')}${BOX('A2')}</fieldset>${BOX('I agree')}</div>`,
    );
    expect(fields.map((f) => f[2])).toEqual([['A1', 'A2'], ['I agree']]);
  }, 60000);

  it('reads sibling containers nested in an outer one as separate fields', async () => {
    const fields = await SHAPE(
      `<div data-field-path=outer><div data-field-path=q1><fieldset>${BOX('A1')}${BOX('A2')}</fieldset></div><div data-field-path=q2><fieldset>${BOX('B1')}${BOX('B2')}</fieldset></div></div>`,
    );
    expect(fields.map((f) => f[2])).toEqual([
      ['A1', 'A2'],
      ['B1', 'B2'],
    ]);
  }, 60000);

  it('groups by the nearest container when a fieldset inside the outer one wraps two inner containers', async () => {
    const fields = await SHAPE(
      `<div data-field-path=outer><fieldset><div data-field-path=q1>${BOX('A1')}${BOX('A2')}</div><div data-field-path=q2>${BOX('B1')}${BOX('B2')}</div></fieldset></div>`,
    );
    expect(fields.map((f) => f[2])).toEqual([['A1'], ['A2'], ['B1'], ['B2']]);
  }, 60000);

  it('does not join a checkbox outside a container whose path equals its name', async () => {
    const fields = await SHAPE(
      `<div data-field-path=dup>${BOX('A1')}</div>${BOX('dup')}`,
    );
    expect(fields.map((f) => f[2])).toEqual([['A1'], ['dup']]);
  }, 60000);

  it('reads a fieldset wrapping two containers as two fields', async () => {
    const fields = await SHAPE(`<fieldset><div data-field-path=a>${BOX('A1')}</div><div data-field-path=b>${BOX('B1')}</div></fieldset>`);
    expect(fields.map((f) => f[2])).toEqual([['A1'], ['B1']]);
  }, 60000);

  it('reads two consent checkboxes in one container with no fieldset as two fields', async () => {
    const fields = await SHAPE(`<div data-field-path=p>${BOX('I agree to the terms')}${BOX('I agree to be contacted')}</div>`);
    expect(fields.map((f) => f[2])).toEqual([['I agree to the terms'], ['I agree to be contacted']]);
  }, 60000);

  it('reads two radio names in one container as two fields', async () => {
    const R = (name: string, v: string) => `<label><input type=radio name=${name} value=${v}>${v}</label>`;
    const fields = await SHAPE(`<div data-field-path=p><fieldset>${R('x', 'X1')}${R('x', 'X2')}${R('y', 'Y1')}${R('y', 'Y2')}</fieldset></div>`);
    expect(fields.map((f) => f[2])).toEqual([['X1', 'X2'], ['Y1', 'Y2']]);
  }, 60000);

  it('titles a question by its own title, not an outer fieldset legend around its container', async () => {
    const T = (n: string) => `<label><input type=checkbox name=tools value="${n}">${n}</label>`;
    const fields = await SHAPE(`<fieldset><legend>Additional questions</legend><div data-field-path=q><label for=zz>Which tools do you use?</label>${T('Vim')}${T('Emacs')}</div></fieldset>`);
    expect(fields.map((f) => [f[1], f[2]])).toEqual([['Which tools do you use?', ['Vim', 'Emacs']]]);
  }, 60000);

  it('names each option of a fieldset group by its input, and no other checkbox', async () => {
    const N = (n: string, t: string) => `<label><input type=checkbox name="${n}">${t}</label>`;
    let got: unknown[] = [];
    await on(
      `<form method=post><div data-field-path=q><fieldset>${N('n1', 'One')}${N('n2', 'Two')}</fieldset></div><label><input type=checkbox name=c1 value=a>CA</label><label><input type=checkbox name=c1 value=b>CB</label><button type=submit>Submit</button></form>`,
      async (page) => {
        got = (await readPage(page, cold)).fields.map((f) => [f.options, f.optionNames]);
      },
    );
    expect(got).toEqual([[['One', 'Two'], ['n1', 'n2']], [['CA', 'CB'], undefined]]);
  }, 60000);

  it('a question whose first option is "Passport" is not secret, and its name is its container path', async () => {
    let got: unknown[] = [];
    await on(
      `<form method=post><div data-field-path=docs><fieldset><label for=zz>Which documents can you provide?</label>${BOX('Passport')}${BOX('Utility bill')}</fieldset></div><button type=submit>Submit</button></form>`,
      async (page) => {
        got = (await readPage(page, cold)).fields.map((f) => [isSecret(f), f.name, f.optionNames]);
      },
    );
    expect(got).toEqual([[false, 'docs', ['Passport', 'Utility bill']]]);
  }, 60000);
});
