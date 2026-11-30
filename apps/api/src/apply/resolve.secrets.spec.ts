// Which labels read as secret (isSecret): never recorded from a body, never sent to the AI or guessed.
import { describe, expect, it } from 'vitest';
import { type Field, isSecret } from './extract';

const f = (label: string): Field => ({
  id: 'f1', kind: 'text', label, name: null, required: false, options: [], value: '', stamped: false, userValue: false, formValue: '', attrs: '', placeholder: null, section: '',
});

describe('secret-looking labels: number and ID forms', () => {
  it('number and ID forms are secret, dates and statuses are not', () => {
    const secret = ['Tax identification number', 'Taxpayer ID', 'TFN', 'Government ID', 'ID number', 'Alien registration number', 'A-number', 'Visa number', 'Work permit number', 'Health insurance number', 'Medical aid number', 'Security answer', 'Answer to your security question', 'Sozialversicherungsnummer', 'Steuer-ID', 'Numéro de sécurité sociale', 'CPF', 'PESEL', 'BSN'];
    for (const l of secret) expect([l, isSecret({ name: null, attrs: '', label: l })]).toEqual([l, true]);
    const fine = ['Visa expiry', 'Work permit expiration', 'Visa status', 'Valid number of years', 'Enter a number', 'Paid time off', 'Cpfx'];
    for (const l of fine) expect([l, isSecret({ name: null, attrs: '', label: l })]).toEqual([l, false]);
  });
});

describe('birth dates and national ids in German, French, Spanish, Italian and Portuguese', () => {
  it('are secret', () => {
    for (const l of ['Geburtsdatum', 'Date de naissance', 'Fecha de nacimiento', 'DNI', 'NIE', 'Codice fiscale', 'NIF', 'Número de NIF', 'DNI / NIE *'])
      expect([l, isSecret(f(l))]).toEqual([l, true]);
  });
  it('benign labels that contain the letters are not', () => {
    for (const l of ['Niece', 'Nielsen', 'Fiscal year', 'Dniester', 'Nifty', 'Niederlassung', 'Nationality', 'Date of availability', 'Naissance de projet', 'Manifest', 'Unified'])
      expect([l, isSecret(f(l))]).toEqual([l, false]);
  });
});
