import { copy, type JobSummary } from '@jh/shared';
import { Badge } from './MetaLine';

export const YoursBadge = ({ children }: { children: string }) => <Badge className="bg-accent font-semibold text-primary">{children}</Badge>;

/** Some criteria rated by you, the score not all yours: the tile still reads "fit", so this says how much of it is yours. */
export function RatedBadge({ job }: { job: Pick<JobSummary, 'ratedByYou' | 'scoreYours'> }) {
  if (job.ratedByYou <= 0 || job.scoreYours) return null;
  return <div className="mt-1"><YoursBadge>{copy.yours.ratedOf5(job.ratedByYou)}</YoursBadge></div>;
}
