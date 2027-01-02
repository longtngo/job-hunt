// Resolving the resume: it goes to one file slot, the best-labelled, and no other document ever takes it.
import type { ApplyDetails } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import type { Field } from './extract';
import { resolveRules, resumeSlot, type ResolveCtx } from './resolve';

let n = 0;
const f = (label: string, o: Partial<Field> = {}): Field => ({
  id: `f${++n}`, kind: 'file', label, name: null, required: false, options: [], value: '', stamped: false, userValue: false, formValue: '', attrs: '', placeholder: null, section: '', ...o,
});
const details: ApplyDetails = { fullName: 'Ada Lovelace', email: 'ada@x.io' };
const ctx = (o: Partial<ResolveCtx> = {}): ResolveCtx => ({ details, resumeName: 'resume.pdf', saved: [], answers: {}, ...o });
const uploads = (fields: Field[], c = ctx()) => resolveRules(fields, c).plans.map((p) => p.action === 'upload');

describe('the resume goes to one slot, the best-labelled', () => {
  it('the resume plan value is the file name string (the run record keeps a name)', () => {
    const [plan] = resolveRules([f('Resume')], ctx({ resumeName: 'AD-Resume.pdf' })).plans;
    expect(plan).toMatchObject({ action: 'upload', value: 'AD-Resume.pdf', source: 'resume-file' });
  });
  it.each(['Résumé*', 'Re\u0301sume\u0301*', 'Resumé', 'RÉSUMÉ', 'CV / Résumé', 'Upload your résumé', 'Currículum vitae'])('however the word is written: %j (backlog 302)', (label) => {
    expect(uploads([f('Photo'), f(label)])).toEqual([false, true]);
    expect(uploads([f('Attach', { section: label })])).toEqual([true]);
    expect(uploads([f('Cover letter', { section: label })])).toEqual([false]);
  });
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
    expect(resumeSlot([a, b, c], 'resume.pdf')).toBe(c.id);
    expect(resumeSlot([a, b], 'resume.pdf')).toBe(b.id);
    expect(resumeSlot([a, b, c], null)).toBeUndefined();
    expect(resumeSlot([a], 'resume.pdf')).toBeUndefined();
  });
});

describe('a generic label inside a resume section is the resume', () => {
  it('each generic label under "Resume/CV" uploads', () => {
    for (const l of ['Upload a file', 'Attach a file', 'Drop file here', 'Add file', 'Upload PDF', 'Drag and drop or click to upload', 'Your documents'])
      expect([l, uploads([f(l, { section: 'Resume/CV' })])]).toEqual([l, [true]]);
  });
  it('another document never does: Transcript under "Resume & Documents", Photo ID, Cover letter', () => {
    for (const l of ['Transcript', 'Photo', 'ID', 'Cover letter', 'Writing sample', 'Certificate', 'References', 'Portfolio'])
      expect([l, uploads([f(l, { section: 'Resume & Documents' })])]).toEqual([l, [false]]);
  });
});
