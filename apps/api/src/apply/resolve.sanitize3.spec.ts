// Sanitize round 3, resolving: the resume goes to one slot (C1), voluntary words need word boundaries (C5).
import type { ApplyDetails } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import type { Field } from './extract';
import { canAttach, isVoluntary, resolveRules, type ResolveCtx } from './resolve';

let n = 0;
const f = (label: string, o: Partial<Field> = {}): Field => ({
  id: `f${++n}`, kind: 'file', label, name: null, required: false, options: [], value: '', stamped: false, userValue: false, formValue: '', attrs: '', placeholder: null, section: '', ...o,
});
const details: ApplyDetails = { fullName: 'Ada Lovelace', email: 'ada@x.io' };
const ctx = (o: Partial<ResolveCtx> = {}): ResolveCtx => ({ details, resumePath: '/r/resume.pdf', saved: [], answers: {}, ...o });
const uploads = (fields: Field[], c = ctx()) => resolveRules(fields, c).plans.map((p) => p.action === 'upload');

describe('C1: the resume goes to one slot, the best-labelled', () => {
  const docs = { section: 'Resume & Documents' };
  it('under "Resume & Documents" only the Resume slot gets the file', () => {
    const fields = [f('Resume *', { ...docs, required: true }), f('Transcript', docs), f('Writing sample', docs), f('Attach', docs), f('Certificate of study', docs), f('References', docs)];
    expect(uploads(fields)).toEqual([true, false, false, false, false, false]);
  });
  it('a generic label under a resume section still uploads (Greenhouse, Workday); alone, the first generic one only', () => {
    expect(uploads([f('Attach', { section: 'Resume/CV *' })])).toEqual([true]);
    expect(uploads([f('Select files', { section: 'Resume', attrs: 'cv' })])).toEqual([true]);
    expect(uploads([f('Upload', { section: 'Resume' }), f('Attach', { section: 'Resume' })])).toEqual([true, false]);
  });
  it('the exclusion runs on label, section and attrs; a labelled non-resume never takes it from its section', () => {
    expect(uploads([f('Attach', { section: 'Transcript and resume' })])).toEqual([false]);
    expect(uploads([f('', { attrs: 'cover_letter resume' })])).toEqual([false]);
    expect(uploads([f('Your documents', { section: 'Resume' })])).toEqual([false]);
    expect(uploads([f('Your documents', { section: 'Resume' }), f('Attach', { section: 'Resume' })])).toEqual([false, true]);
  });
  it('canAttach: the resume path is set and the field is the resume', () => {
    expect(canAttach(f('Resume'), '/r/resume.pdf')).toBe(true);
    expect(canAttach(f('Resume'), null)).toBe(false);
    expect(canAttach(f('Portfolio', { required: true }), '/r/resume.pdf')).toBe(false);
  });
});

describe('C5: voluntary words are whole words', () => {
  it('grace, embrace and terrace are not race; real labels still are', () => {
    for (const l of ['Grace period', 'Embrace change', 'Terrace', 'Brace yourself', 'Surplus', 'Essex office']) expect([l, isVoluntary(l)]).toEqual([l, false]);
    for (const l of ['Race', 'Race/Ethnicity', 'Your race', 'Gender', 'Gender identity', 'Veteran status', 'Are you a protected veteran?', 'Disability status', 'Hispanic or Latino', 'Sexual orientation', 'Pronouns', 'LGBTQ+', 'Transgender', 'Sex'])
      expect([l, isVoluntary(l)]).toEqual([l, true]);
  });
});
