import { roleKey } from './role-key';

describe('roleKey', () => {
  it.each([
    ['case', ['Acme', 'Senior Engineer'], ['ACME', 'senior engineer']],
    ['punctuation', ['Acme, Inc.', 'Senior Engineer (Backend)'], ['Acme Inc', 'Senior Engineer - Backend']],
    ['extra and odd spaces', ['  Acme\t Inc ', 'Senior\n\nEngineer'], ['Acme Inc', 'Senior Engineer']],
    ['an accent written as one or two code points', ['Café Co', 'Engineer'], ['Café Co', 'Engineer']],
  ])('same key across %s', (_, a, b) => {
    expect(roleKey(a[0], a[1])).toBe(roleKey(b[0], b[1]));
    expect(roleKey(a[0], a[1])).not.toBeNull();
  });

  it('keeps accents and other letters as they are', () => {
    expect(roleKey('Café', 'Ingénieur')).toBe('café\ningénieur');
    expect(roleKey('Café', 'Engineer')).not.toBe(roleKey('Cafe', 'Engineer'));
    expect(roleKey('株式会社', 'エンジニア')).toBe('株式会社\nエンジニア');
    expect(roleKey('Tata', 'हिंदी अनुवादक')).toBe('tata\nहिंदी अनुवादक'); // vowel signs are combining marks, not punctuation
  });

  it('keeps company and title apart, so words cannot move between them', () => {
    expect(roleKey('Acme Eng', 'Lead')).not.toBe(roleKey('Acme', 'Eng Lead'));
  });

  it.each([
    ['', 'Engineer'], ['Acme', ''], ['  ', 'Engineer'], ['Acme', '!!! ---'], [null, 'Engineer'], ['Acme', undefined],
  ])('no key when company or title is empty: %j / %j', (company, title) => {
    expect(roleKey(company, title)).toBeNull();
  });
});
