import type { Preferences } from './schemas';

/** The work mode the preferences form starts on; saving the form untouched is not a preference. */
export const DEFAULT_WORK_MODE: Preferences['workMode'] = 'remote-or-hybrid';

/** Longest LinkedIn profile text kept (pasted or read from a file); a long real profile is about 20,000 characters. */
export const LINKEDIN_MAX = 50_000;

const blank = (s: string | null | undefined) => !s?.trim();

/** True when there is nothing to score against: no resume, no LinkedIn text, and every preference unset or at its default. */
export function isEmptyProfile(p: { resumeText?: string | null; linkedinText?: string | null; preferences: Partial<Preferences> }): boolean {
  const f = p.preferences;
  return (
    blank(p.resumeText) && blank(p.linkedinText) &&
    blank(f.minSalary) && blank(f.titles) && blank(f.companySize) && blank(f.note) &&
    !f.locations?.length && !f.preferredTech?.length && !f.dealbreakers?.length &&
    (f.workMode === undefined || f.workMode === 'any' || f.workMode === DEFAULT_WORK_MODE)
  );
}
