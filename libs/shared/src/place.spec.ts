import { describe, expect, it } from 'vitest';
import { placeOption } from './place';

// The lists as measured on Ashby.
const HOUSTON = [
  'Houston, Texas, United States',
  'Houston, Mississippi, United States',
  'Houston, Missouri, United States',
  'Houston, British Columbia, Canada',
  'Houston, Alaska, United States',
];
const COUNTRIES = ['Australia', 'Austria', 'Belarus', 'Cyprus', 'Mauritius', 'Russia', 'United States', 'Honduras', 'Tunisia', 'South Sudan', 'Uzbekistan', 'Turkmenistan', 'Guinea-Bissau', 'Burkina Faso', 'United Arab Emirates'];

describe('placeOption', () => {
  it('city and region, a state code and its name counting as one', () => {
    expect(placeOption(HOUSTON, 'Houston, TX')).toBe('Houston, Texas, United States');
    expect(placeOption(HOUSTON, 'Houston, Texas')).toBe('Houston, Texas, United States');
  });

  it('else the state, else the country', () => {
    expect(placeOption(['United States', 'Texas'], 'Houston, TX')).toBe('Texas');
    expect(placeOption(COUNTRIES, 'Houston, TX')).toBe('United States');
  });

  it('a state named like a country gives way to a US option', () => {
    expect(placeOption(['Georgia', 'United States'], 'Atlanta, GA')).toBe('United States');
    expect(placeOption(['Georgia', 'Texas'], 'Atlanta, GA')).toBe('Georgia');
  });

  it('nothing for a place with no region, two hits in a tier, or a region the list does not have', () => {
    expect(placeOption(COUNTRIES, 'United States')).toBeNull();
    expect(placeOption(['United States', 'USA'], 'Houston, TX')).toBeNull();
    expect(placeOption(HOUSTON, 'Vancouver, BC')).toBeNull();
    expect(placeOption(['Python', 'TypeScript', 'Go'], 'Python, TypeScript')).toBeNull();
    expect(placeOption(['Python', 'TypeScript', 'Go'], 'Python, TypeScript, Go')).toBeNull();
  });
});
