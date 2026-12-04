// readPage on Greenhouse's react-select dropdowns and Attach uploads (the saved markup; react-select's behaviour mimicked in
// test/react-select.ts): each box reads as one combobox with its label, required flag and shown values, each upload as a
// file field under its group's question; nothing is left unread.
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { type Field, readPage } from './extract';
import { cold, form, on } from './test/forms';
import { GH_FIRST_NAME, ghPage, ghPhone, ghUpload, rsBox, type RsBox } from './test/react-select';

const T = 60_000;
const COUNTRY: RsBox = { id: 'country', label: 'Country', required: true, options: ['United States', 'Canada', 'Canada +1', 'Mexico'] };
const LOCATION: RsBox = { id: 'candidate-location', label: 'Location (City)', required: true, async: true, options: ['Austin, Texas, United States', 'Boston, Massachusetts, United States'] };
const SPONSOR_Q = 'Will you now, or in the future, require sponsorship for employment visa status?';
const SPONSOR: RsBox = { id: 'question_39063642002', label: SPONSOR_Q, required: true, options: ['Yes', 'No'] };
const IDENTITY_Q = 'How would you describe your gender identity? (mark all that apply)';
const IDENTITY: RsBox = { id: '4023134002', label: IDENTITY_Q, multi: true, options: ['Man', 'Non-binary', 'Woman', 'I prefer not to answer'] };
const GENDER: RsBox = { id: 'gender', label: 'Gender', clearable: true, value: ['Decline To Self Identify'], options: ['Male', 'Female', 'Decline To Self Identify'] };
const PAGE = ghPage(
  GH_FIRST_NAME + ghPhone(COUNTRY) + rsBox(LOCATION) + ghUpload('resume', 'Resume/CV', true) + ghUpload('cover_letter', 'Cover Letter', false) + rsBox(SPONSOR) + rsBox(IDENTITY) + rsBox(GENDER),
);

type Row = [Field['kind'], string, boolean, string, string[] | undefined];
const row = (f: Field): Row => [f.kind, f.label, f.required, f.value, f.chosen];
/** The control of the box whose input has id `id`. */
const control = (p: Page, id: string) => p.locator(`[id="${id.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\a ')}"]`).locator('xpath=ancestor::div[contains(@class, "select__control")]');
const choose = async (p: Page, id: string, option: string) => {
  await control(p, id).click();
  await p.getByRole('option', { name: option, exact: true }).click();
};

describe('readPage: Greenhouse react-select boxes and Attach uploads', () => {
  it('G1: five boxes read as comboboxes and both uploads as files under their question; nothing unread', async () => {
    await on(PAGE, async (p) => {
      const r = await readPage(p, cold);
      expect(r.fields.map(row)).toEqual([
        ['text', 'First Name *', true, '', undefined],
        ['combobox', 'Country *', true, '', []],
        ['tel', 'Phone *', true, '', undefined],
        ['combobox', 'Location (City) *', true, '', []],
        ['file', 'Resume/CV *', true, '', undefined],
        ['file', 'Cover Letter', false, '', undefined],
        ['combobox', `${SPONSOR_Q} *`, true, '', []],
        ['combobox', IDENTITY_Q, false, '', []],
        ['combobox', 'Gender', false, 'Decline To Self Identify', ['Decline To Self Identify']],
      ]);
      expect(r.unread).toEqual([]);
      // The reader opens no menu: a box's options are listed only by the runner.
      expect(r.fields.filter((f) => f.kind === 'combobox').map((f) => f.options)).toEqual([[], [], [], [], []]);
    });
  }, T);

  it('G2: a picked single and a picked multi read back what they show, in value, chosen and formValue', async () => {
    await on(PAGE, async (p) => {
      await choose(p, 'country', 'Canada');
      await choose(p, IDENTITY.id, 'Woman');
      await choose(p, IDENTITY.id, 'Non-binary');
      const r = await readPage(p, cold);
      const by = (l: string) => r.fields.find((f) => f.label === l);
      expect([by('Country *'), by(IDENTITY_Q)].map((f) => f && [f.value, f.chosen, f.formValue, f.userValue])).toEqual([
        ['Canada', ['Canada'], 'Canada', true],
        ['Woman, Non-binary', ['Woman', 'Non-binary'], 'Woman, Non-binary', true],
      ]);
      // What the agent wrote stays the agent's (an option field's rule).
      const again = await readPage(p, { formKnown: true, written: { [by('Country *')?.id ?? '']: 'Canada' }, nextId: r.nextId });
      expect(again.fields.find((f) => f.label === 'Country *')?.userValue).toBe(false);
    });
  }, T);

  it('G3: text typed into a box, nothing picked, is no value: the box reads empty, nothing chosen', async () => {
    await on(PAGE, async (p) => {
      await p.locator('#candidate-location').pressSequentially('Aus');
      const f = (await readPage(p, cold)).fields.find((x) => x.label === 'Location (City) *');
      expect(f && [f.value, f.chosen, f.formValue]).toEqual(['', [], '']);
    });
  }, T);

  it('G4: a box whose id has a space, a newline, $, |, [, * and a leading - reads with its label and its pick', async () => {
    const id = '-q 1$|[*\nz';
    await on(ghPage(GH_FIRST_NAME + rsBox({ id, label: 'Odd id?', required: true, options: ['Yes', 'No'] }) + ghUpload('resume', 'Resume/CV', true)), async (p) => {
      await choose(p, id, 'No');
      const r = await readPage(p, cold);
      expect(r.fields.map(row)[1]).toEqual(['combobox', 'Odd id? *', true, 'No', ['No']]);
      expect(r.unread).toEqual([]);
    });
  }, T);

  it('G5: an upload group reads required from its aria-required, star or none', async () => {
    const bare = ghUpload('resume', 'Resume/CV', true).replace('<span class="required">*</span>', '');
    expect(bare).not.toBe(ghUpload('resume', 'Resume/CV', true));
    await on(ghPage(GH_FIRST_NAME + bare + ghUpload('cover_letter', 'Cover Letter', false)), async (p) => {
      expect((await readPage(p, cold)).fields.map((f) => [f.label, f.required])).toEqual([
        ['First Name *', true],
        ['Resume/CV', true],
        ['Cover Letter', false],
      ]);
    });
  }, T);
});

describe('readPage: what is not a react-select box or an upload group', () => {
  const kinds = async (html: string) => {
    let out: [string, string][] = [];
    await on(html, async (p) => {
      out = (await readPage(p, cold)).fields.map((f) => [f.kind, f.label]);
    });
    return out;
  };
  const LIVE = '<span id="react-select-x-live-region"></span>';
  const BOX = '<input type=text role=combobox aria-autocomplete=list aria-label="Pick one" id=o>';

  it('C1: the phone widget\'s country search box in its hidden dialog stays unread', async () => {
    await on(PAGE, async (p) => {
      const r = await readPage(p, cold);
      expect(r.fields.filter((f) => f.attrs.startsWith('iti-0__search-input') || f.label === 'Search')).toEqual([]);
    });
  }, T);
  it('C2: a list box whose ancestor holds a react-select deeper down, not its live region as a child, is no react-select', async () => {
    expect(await kinds(ghPage(`<div>${BOX}${rsBox(SPONSOR)}</div>`, { form }))).toEqual([
      ['text', 'Pick one'],
      ['combobox', `${SPONSOR_Q} *`],
    ]);
  }, T);
  it('C3: a live region beside the 7th ancestor is too far up', async () => {
    const deep = (n: number) => `<div>${LIVE}${'<div>'.repeat(n)}${BOX}${'</div>'.repeat(n)}</div>`;
    expect(await kinds(ghPage(deep(6), { form }))).toEqual([['text', 'Pick one']]);
    expect(await kinds(ghPage(deep(5), { form }))).toEqual([['combobox', 'Pick one']]);
  }, T);
  it('C3b: only react-select\'s own live region marks a box: another live region, or another react-select id, does not', async () => {
    const beside = (span: string) => `<div>${span}${BOX}</div>`;
    expect(await kinds(ghPage(beside(LIVE.replace('react-select-x', 'x')), { form }))).toEqual([['text', 'Pick one']]);
    expect(await kinds(ghPage(beside(LIVE.replace('live-region', 'placeholder')), { form }))).toEqual([['text', 'Pick one']]);
    expect(await kinds(ghPage(beside(LIVE), { form }))).toEqual([['combobox', 'Pick one']]);
  }, T);
  it('C4: a box whose input the page hides (visibility:hidden) is not read', async () => {
    const hidden = rsBox(SPONSOR).replace('remix-css-19bb58m"', 'remix-css-19bb58m" style="visibility:hidden"');
    expect(hidden).not.toBe(rsBox(SPONSOR));
    expect(await kinds(ghPage(hidden + rsBox(GENDER), { form }))).toEqual([['combobox', 'Gender']]);
  }, T);
  it('C5: a box under a see-through (opacity:0) wrapper is not read', async () => {
    expect(await kinds(ghPage(`<div style="opacity:0">${rsBox(SPONSOR)}</div>${rsBox(GENDER)}`, { form }))).toEqual([['combobox', 'Gender']]);
  }, T);
  it('C6: a group with 2 file inputs is not shown through the group, and its question stays unread', async () => {
    await on(ghPage(ghUpload('samples', 'Work samples', true, { files: 2 }) + GH_FIRST_NAME, { form }), async (p) => {
      const r = await readPage(p, cold);
      expect(r.fields.map((f) => f.kind)).toEqual(['text']);
      expect(r.unread).toEqual(['Work samples *']);
    });
  }, T);
  it('C7: a role=group with no aria-labelledby is no upload group', async () => {
    const unnamed = ghUpload('resume', 'Resume/CV', false).replace(/ aria-labelledby="[^"]*"/, '');
    expect(unnamed).not.toBe(ghUpload('resume', 'Resume/CV', false));
    expect(await kinds(ghPage(unnamed + GH_FIRST_NAME, { form }))).toEqual([['text', 'First Name *']]);
  }, T);
});
