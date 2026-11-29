// Sanitize round 3, resolving: the resume goes to one slot (C1), voluntary words need word boundaries (C5).
import type { ApplyDetails } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import type { Field } from './extract';
import { isVoluntary, resolveRules, resumeSlot, type ResolveCtx } from './resolve';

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
  it('the exclusion runs on label, section and attrs; a labelled other document never takes it from its section', () => {
    expect(uploads([f('Attach', { section: 'Transcript and resume' })])).toEqual([false]);
    expect(uploads([f('', { attrs: 'cover_letter resume' })])).toEqual([false]);
    expect(uploads([f('Portfolio', { section: 'Resume' }), f('Attach', { section: 'Resume' })])).toEqual([false, true]);
  });
  it('resumeSlot: none without a resume path or a resume field; with two, the first labelled for it', () => {
    const [a, b, c] = [f('Portfolio', { required: true }), f('Attach', { section: 'Resume' }), f('CV')];
    expect(resumeSlot([a, b, c], '/r/resume.pdf')).toBe(c.id);
    expect(resumeSlot([a, b], '/r/resume.pdf')).toBe(b.id);
    expect(resumeSlot([a, b, c], null)).toBeUndefined();
    expect(resumeSlot([a], '/r/resume.pdf')).toBeUndefined();
  });
});

describe('C5: voluntary words are whole words', () => {
  it('grace, embrace and terrace are not race; real labels still are', () => {
    for (const l of ['Grace period', 'Embrace change', 'Terrace', 'Brace yourself', 'Surplus', 'Essex office']) expect([l, isVoluntary(l)]).toEqual([l, false]);
    for (const l of ['Race', 'Race/Ethnicity', 'Your race', 'Gender', 'Gender identity', 'Veteran status', 'Are you a protected veteran?', 'Disability status', 'Hispanic or Latino', 'Sexual orientation', 'Pronouns', 'LGBTQ+', 'Transgender', 'Sex'])
      expect([l, isVoluntary(l)]).toEqual([l, true]);
  });
});
