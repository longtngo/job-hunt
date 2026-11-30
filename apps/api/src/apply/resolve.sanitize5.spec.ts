// Sanitize round 5, resolving: identifiers in other languages are secret (F5).
import { describe, expect, it } from 'vitest';
import { type Field, isSecret } from './extract';

const f = (label: string): Field => ({
  id: 'f1', kind: 'text', label, name: null, required: false, options: [], value: '', stamped: false, userValue: false, formValue: '', attrs: '', placeholder: null, section: '',
});

describe('F5: birth dates and national ids in German, French, Spanish, Italian and Portuguese', () => {
  it('are secret', () => {
    for (const l of ['Geburtsdatum', 'Date de naissance', 'Fecha de nacimiento', 'DNI', 'NIE', 'Codice fiscale', 'NIF', 'Número de NIF', 'DNI / NIE *'])
      expect([l, isSecret(f(l))]).toEqual([l, true]);
  });
  it('benign labels that contain the letters are not', () => {
    for (const l of ['Niece', 'Nielsen', 'Fiscal year', 'Dniester', 'Nifty', 'Niederlassung', 'Nationality', 'Date of availability', 'Naissance de projet', 'Manifest', 'Unified'])
      expect([l, isSecret(f(l))]).toEqual([l, false]);
  });
});
