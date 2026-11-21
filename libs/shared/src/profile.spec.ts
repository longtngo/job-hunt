import { DEFAULT_WORK_MODE, isEmptyProfile } from './profile';

const empty = { resumeText: null, linkedinText: null, preferences: {} };

describe('isEmptyProfile', () => {
  it.each([
    ['nothing stored', empty],
    ['blank texts', { resumeText: '  \n', linkedinText: '', preferences: {} }],
    ['the untouched form saved', { ...empty, preferences: { minSalary: '', workMode: DEFAULT_WORK_MODE, locations: [], titles: ' ', companySize: '', preferredTech: [], dealbreakers: [], note: '' } }],
    ['work mode any', { ...empty, preferences: { workMode: 'any' as const } }],
  ])('%s is empty', (_n, p) => {
    expect(isEmptyProfile(p)).toBe(true);
  });

  it.each([
    ['resume', { ...empty, resumeText: 'Ten years of TypeScript' }],
    ['linkedin', { ...empty, linkedinText: 'About me' }],
    ['minSalary', { ...empty, preferences: { minSalary: '100k' } }],
    ['work mode', { ...empty, preferences: { workMode: 'remote-only' as const } }],
    ['locations', { ...empty, preferences: { locations: ['Berlin'] } }],
    ['titles', { ...empty, preferences: { titles: 'Staff' } }],
    ['companySize', { ...empty, preferences: { companySize: '50' } }],
    ['preferredTech', { ...empty, preferences: { preferredTech: ['ts'] } }],
    ['dealbreakers', { ...empty, preferences: { dealbreakers: ['onsite'] } }],
    ['note', { ...empty, preferences: { note: 'x' } }],
  ])('%s makes it non-empty', (_n, p) => {
    expect(isEmptyProfile(p)).toBe(false);
  });
});
