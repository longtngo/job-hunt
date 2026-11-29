// Sanitize round 4, resolving: a resume field with a generic label inside its section (R2), secret-looking labels (X1).
import type { ApplyDetails } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { type Field, isSecret } from './extract';
import { resolveRules, type ResolveCtx } from './resolve';

let n = 0;
const f = (label: string, o: Partial<Field> = {}): Field => ({
  id: `f${++n}`, kind: 'file', label, name: null, required: false, options: [], value: '', stamped: false, userValue: false, formValue: '', attrs: '', placeholder: null, section: '', ...o,
});
const details: ApplyDetails = { fullName: 'Ada Lovelace', email: 'ada@x.io' };
const ctx: ResolveCtx = { details, resumePath: '/r/resume.pdf', saved: [], answers: {} };
const uploads = (fields: Field[]) => resolveRules(fields, ctx).plans.map((p) => p.action === 'upload');

describe('R2: a generic label inside a resume section is the resume', () => {
  it('each generic label under "Resume/CV" uploads', () => {
    for (const l of ['Upload a file', 'Attach a file', 'Drop file here', 'Add file', 'Upload PDF', 'Drag and drop or click to upload', 'Your documents'])
      expect([l, uploads([f(l, { section: 'Resume/CV' })])]).toEqual([l, [true]]);
  });
  it('another document never does: Transcript under "Resume & Documents", Photo ID, Cover letter', () => {
    for (const l of ['Transcript', 'Photo', 'ID', 'Cover letter', 'Writing sample', 'Certificate', 'References', 'Portfolio'])
      expect([l, uploads([f(l, { section: 'Resume & Documents' })])]).toEqual([l, [false]]);
  });
});

describe('X1: secret-looking labels', () => {
  it('number and ID forms are secret, dates and statuses are not', () => {
    const secret = ['Tax identification number', 'Taxpayer ID', 'TFN', 'Government ID', 'ID number', 'Alien registration number', 'A-number', 'Visa number', 'Work permit number', 'Health insurance number', 'Medical aid number', 'Security answer', 'Answer to your security question', 'Sozialversicherungsnummer', 'Steuer-ID', 'Numéro de sécurité sociale', 'CPF', 'PESEL', 'BSN'];
    for (const l of secret) expect([l, isSecret({ name: null, attrs: '', label: l })]).toEqual([l, true]);
    const fine = ['Visa expiry', 'Work permit expiration', 'Visa status', 'Valid number of years', 'Enter a number', 'Paid time off', 'Cpfx'];
    for (const l of fine) expect([l, isSecret({ name: null, attrs: '', label: l })]).toEqual([l, false]);
  });
});
