import { describe, expect, it } from 'vitest';
import { dialOption, placeOption } from './place';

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

// Greenhouse's Country box beside the phone: every option ends in a dial code.
const DIAL = ['Canada +1', 'United States Minor Outlying Islands +1', 'United States +1', 'Guinea +224', 'Papua New Guinea +675', 'Georgia +995'];

describe('dialOption', () => {
  it('the country of the city, with a phone written with its own code agreeing', () => {
    expect(dialOption(DIAL, 'Austin, TX', '5125550100')).toBe('United States +1');
    expect(dialOption(DIAL, 'Austin, TX', '+1 512 555 0100')).toBe('United States +1');
    expect(dialOption(DIAL, 'Austin, TX', '+44 20 7946 0000')).toBeNull();
  });

  it('a country named in the place, and a US state standing for the US', () => {
    expect(dialOption(DIAL, 'Conakry, Conakry, Guinea', '')).toBe('Guinea +224');
    expect(dialOption(DIAL, 'Atlanta, GA', '')).toBe('United States +1');
    expect(dialOption(DIAL, 'Tbilisi, Tbilisi, Georgia', '')).toBe('Georgia +995');
  });

  it('no place with no region, or a region the list has no country for', () => {
    expect(dialOption(DIAL, 'London', '')).toBeNull();
    expect(dialOption(DIAL, 'Vancouver, BC', '')).toBeNull();
  });

  it('nothing unless every option ends in a dial code, and exactly one hits', () => {
    const plain = DIAL.map((o) => o.replace(/\s*\+\d+$/, ''));
    expect(dialOption(plain, 'Austin, TX', '')).toBeNull();
    expect(dialOption([...DIAL, 'Other'], 'Austin, TX', '')).toBeNull();
    expect(dialOption([...DIAL, 'USA +1'], 'Austin, TX', '')).toBeNull();
    expect(dialOption([], 'Austin, TX', '')).toBeNull();
  });
});
