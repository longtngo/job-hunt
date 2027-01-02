import { describe, expect, it } from 'vitest';
import { countryOption, dialOption, placeOption, stateOf, stateOption } from './place';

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

const NAMES = ['Canada', 'United States', 'United Kingdom'];

describe('countryOption', () => {
  it('a name of one of the three picks the option that is another name of it', () => {
    expect(countryOption([...NAMES], 'US')).toBe('United States');
    expect(countryOption([...NAMES], 'U.S.')).toBe('United States');
    expect(countryOption([...NAMES], 'usa')).toBe('United States');
    expect(countryOption(['USA', 'Canada'], 'United States')).toBe('USA');
    expect(countryOption([...NAMES], 'UK')).toBe('United Kingdom');
    expect(countryOption([...NAMES, 'United Arab Emirates'], 'UAE')).toBe('United Arab Emirates');
  });

  it('only the country and nothing more, and exactly one of them', () => {
    expect(countryOption(['United States Minor Outlying Islands'], 'US')).toBeNull();
    expect(countryOption(['US Citizen', 'Other'], 'US')).toBeNull();
    expect(countryOption(['United States +1'], 'US')).toBeNull();
    expect(countryOption(['USA', 'United States'], 'US')).toBeNull();
    expect(countryOption(['GB', 'Great Britain'], 'uk')).toBeNull();
  });

  it('no other country, and nothing in the list to pick', () => {
    expect(countryOption([...NAMES], 'Canada')).toBeNull();
    expect(countryOption([...NAMES], 'U.S. of A')).toBeNull();
    expect(countryOption([...NAMES], 'Yes')).toBeNull();
    expect(countryOption([...NAMES], '')).toBeNull();
    expect(countryOption(['Canada'], 'US')).toBeNull();
    expect(countryOption([], 'US')).toBeNull();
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

// Backlog 305: the state of the profile's city, for a question that asks which state one lives or works from.
describe('stateOf', () => {
  it('the state of a US city, written by its code or its name', () => {
    expect(stateOf('Austin, TX')).toBe('Texas');
    expect(stateOf('Austin, Texas')).toBe('Texas');
    expect(stateOf('Austin, TX, United States')).toBe('Texas');
    expect(stateOf('Austin, Texas, U.S.')).toBe('Texas');
    expect(stateOf('Brooklyn, New York')).toBe('New York');
    expect(stateOf('Washington, DC')).toBe('District of Columbia');
    expect(stateOf('Washington, D.C.')).toBe('District of Columbia');
  });

  it('nothing for a city that is not in the US, or with no state to read', () => {
    expect(stateOf('London')).toBeNull();
    expect(stateOf('Austin')).toBeNull();
    expect(stateOf('')).toBeNull();
    expect(stateOf('Toronto, ON')).toBeNull();
    expect(stateOf('Toronto, ON, Canada')).toBeNull();
    expect(stateOf('Vancouver, BC')).toBeNull();
    expect(stateOf('Austin, TX, Canada')).toBeNull();
    expect(stateOf('Conakry, Conakry, Guinea')).toBeNull();
  });

  it('a region that is also a foreign one reads as the US state, the reading place.ts already makes', () => {
    // The ponytail named in this file's own comment on `placeOption`: with no country named, "Tbilisi, Georgia" and
    // "Perth, WA" read as US cities. The state rule takes that reading, and the answer is marked to check.
    expect(stateOf('Tbilisi, Georgia')).toBe('Georgia');
    expect(stateOf('Perth, WA')).toBe('Washington');
  });
});

describe('stateOption', () => {
  const NAMES = ['Alabama', 'Alaska', 'Texas', 'New York'];
  const CODES = ['AL', 'AK', 'TX', 'NY'];

  it('the one option that is the state, in the way the list writes it', () => {
    expect(stateOption(NAMES, 'Texas')).toBe('Texas');
    expect(stateOption(CODES, 'Texas')).toBe('TX');
    expect(stateOption(['Texas (TX)', 'California (CA)'], 'Texas')).toBe('Texas (TX)');
    expect(stateOption(['TX, Texas', 'CA, California'], 'Texas')).toBe('TX, Texas');
    expect(stateOption(['US-TX', 'US-CA'], 'Texas')).toBe('US-TX');
    expect(stateOption(['TX, USA', 'CA'], 'Texas')).toBe('TX, USA');
    expect(stateOption(['texas', 'california'], 'Texas')).toBe('texas');
    expect(stateOption(['New York'], 'New York')).toBe('New York');
    expect(stateOption(['NY'], 'New York')).toBe('NY');
  });

  it('nothing for the country, for several spellings of it, or for a list with no such state', () => {
    expect(stateOption(['United States', 'Canada'], 'Texas')).toBeNull();
    expect(stateOption(['US', 'USA'], 'Texas')).toBeNull();
    expect(stateOption(['United States of America'], 'Texas')).toBeNull();
    expect(stateOption(['Texas', 'TX'], 'Texas')).toBeNull(); // both spellings: which one the list means is not ours to pick
    expect(stateOption(['Texas', 'Texas (TX)'], 'Texas')).toBeNull();
    expect(stateOption(NAMES, 'Hawaii')).toBeNull();
    expect(stateOption([], 'Texas')).toBeNull();
    expect(stateOption(NAMES, 'Typos')).toBeNull();
    expect(stateOption(['Oregon or Washington'], 'Oregon')).toBeNull(); // the code "OR" inside another option is no option
    expect(stateOption(['Maine'], 'Maryland')).toBeNull();
  });
});
