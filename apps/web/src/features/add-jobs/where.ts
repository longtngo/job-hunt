import { localDay, type JobsData, type JobSummary, type Status } from '@jh/shared';
import { columnLabel } from '@/features/shared/MetaLine';
import { PLACE_NAMES, placeOf } from '@/lib/lists';

/** The list or page a job you already have is in, by its name now. Read from what the app already holds; a job it does not hold yet is
 * named by its status. */
export function placeName(data: JobsData | undefined, job: JobSummary | { id: number; status: Status }): string {
  const full = 'title' in job ? job : data?.jobs.find((j) => j.id === job.id);
  if (full) return PLACE_NAMES[placeOf(full, { today: localDay(), rejected: data?.rejected ?? [], duplicates: data?.duplicates, closed: data?.closed })];
  // A link folded into a job you have (backlog 289) is in Filtered until you answer it.
  if (data?.folded?.some((f) => f.jobId === job.id && f.waiting)) return PLACE_NAMES.filtered;
  return job.status === 'done' ? PLACE_NAMES.finished : columnLabel(job.status);
}
