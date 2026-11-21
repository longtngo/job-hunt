import { isEmptyProfile, type Preferences } from '@jh/shared';

/** Nothing to score against, from a profile row or a run's snapshot of it. */
export const profileIsEmpty = (p: { resumeText: string | null; linkedinText: string | null; prefsJson: string }): boolean =>
  isEmptyProfile({ resumeText: p.resumeText, linkedinText: p.linkedinText, preferences: JSON.parse(p.prefsJson) as Partial<Preferences> });
