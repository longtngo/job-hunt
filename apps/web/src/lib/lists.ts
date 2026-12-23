import { awayApplying, isSystemStatus, type DuplicateEntry, type JobSummary, type RejectedEntry } from '@jh/shared';
import { upNext } from './follow-up';

/** Every place a job can be and its name, in the order they are listed. */
export const PLACE_NAMES = {
  decide: 'To decide', follow: 'Follow up', applying: 'Applying', applied: 'Applied', screening: 'Screening', interviewing: 'Interviewing', offered: 'Offered',
  negotiation: 'Negotiation', snoozed: 'Snoozed', filtered: 'Filtered', unread: 'Could not be read', finished: 'Finished',
} as const;
export type JobPlace = keyof typeof PLACE_NAMES;
export const PLACES = Object.keys(PLACE_NAMES) as JobPlace[];

/** `today` is the browser's calendar day; the two lists are GET /api/jobs's own. */
export interface PlaceContext { today: string; rejected: readonly Pick<RejectedEntry, 'jobId'>[]; duplicates?: readonly Pick<DuplicateEntry, 'jobId'>[] }

/** Is the job in the Follow up list: a due date, and neither put off (Snoozed) nor with the agent. An undecided job is in it while it
 * stays in To decide, so a list asks this, not `placeOf`. */
export const inFollowUp = (j: JobSummary, today: string) => upNext([j], today).length > 0 && j.status !== 'snoozed' && !awayApplying(j);

/** The one place a job is in. */
export function placeOf(j: JobSummary, { today, rejected, duplicates = [] }: PlaceContext): JobPlace {
  if (awayApplying(j)) return 'applying';
  if (!isSystemStatus(j.status) && inFollowUp(j, today)) return 'follow';
  // ponytail: a scan per job; index the ids if the rejected list ever grows into the thousands.
  const mine = (e: { jobId: number }) => e.jobId === j.id;
  if (rejected.some(mine) || duplicates.some(mine)) return 'filtered';
  // A copy stopped by its flag waits for the user's answer, so it is one to decide; so is a job being read.
  if (j.status === 'initialized') return j.error && !j.progress && !j.stopped ? 'unread' : 'decide';
  if (j.status === 'ingested') return 'decide';
  return j.status === 'done' ? 'finished' : j.status;
}
