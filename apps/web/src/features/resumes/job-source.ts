import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import { plural, type JobResumePut, type JobResumeView, type ReviewView } from '@jh/shared';
import { ApiError } from '@/api/client';
import { type As, approvedNews, downloadJobResume, jobResumeKey, useApproveJobResume, useAskJobResume, useStopAskJobResume, useGeneralResume, useJobResume, useJobResumeAct, usePutJobResume, useUndoJobResume } from '@/api/hooks';
import { toast } from '@/lib/messages';
import { openFacts } from './FoundFacts';
import { putChanges, type Patch, type ReviewSource } from './review-source';
import { named } from './status';

export const jobSourceKey = (jobId: number) => `job:${jobId}`;

/** The save of one press: the changes as they stand, and only the answer pressed (backlog 248). */
export function toJobPut({ review }: JobResumeView, patch: Patch): JobResumePut {
  const changes: JobResumePut['changes'] = putChanges(review?.draft?.changes, patch, review?.draft?.missing);
  if (patch.line) changes.push({ ...patch.line, status: 'new', ok: false, checked: null, typed: true });
  return {
    updatedAt: review!.updatedAt!, changes,
    answer: patch.term === undefined ? null : { term: patch.term, was: patch.was!, now: patch.answer! },
    yes: patch.yes ?? null,
  };
}

/** A save that left nothing to show (the general resume cannot be built just now) is said, not drawn. */
const shown = (v: JobResumeView): ReviewView => {
  if (v.review) return v.review;
  throw new ApiError(409, v.cannot?.reason ?? 'It changed. Look again.');
};

/** A job's draft as the window's source, but for what only the window's owner knows: where Back goes, and the boxes. */
export function useJobSource(jobId: number) {
  const read = useJobResume(jobId);
  const approve = useApproveJobResume(jobId);
  const put = usePutJobResume(jobId);
  const download = useMutation({ mutationFn: (as: As) => downloadJobResume(jobId, 'draft', as) });
  const qc = useQueryClient();
  const ask = useAskJobResume(jobId);
  const stop = useStopAskJobResume(jobId);
  // Which resume goes out when a job has none of its own.
  const general = useGeneralResume(true).data;
  const mine = general && !general.approvedAt ? 'uploaded' : 'general';
  const view = read.data;
  const waiting = openFacts(view);
  // A press on a found fact saves too: Approve waits for it as it does for any save.
  const writing = useIsMutating({ mutationKey: ['job-resume', jobId], exact: true }) > 0;
  const source: Omit<ReviewSource, 'back' | 'boxes' | 'empty' | 'career'> = {
    key: jobSourceKey(jobId),
    title: view ? `Resume for ${named(view.company) || view.title}` : 'Resume',
    // Once: a title that stands in the heading is not said under it.
    sub: () => (waiting ? `${plural(waiting, 'fact')} not answered` : view && named(view.company) ? view.title : undefined),
    waiting,
    view: { data: view?.review ?? undefined, isPending: read.isPending, refetch: read.refetch },
    put: (patch) => put.mutateAsync((v) => toJobPut(v, patch)).then(shown),
    putting: writing,
    approve,
    download,
    words: { box: 'Also in the post, not on your resume', legend: '× I have not', counts: false, none: `No changes. Your ${mine} resume already fits this post.` },
    anyLine: true,
    sides: [`Your ${mine} resume`, view ? `For ${named(view.company) || view.title}` : ''],
    ask: {
      // The draft as it is now: a line saved a moment ago is in it.
      send: (text) => ask.mutateAsync({ text, updatedAt: qc.getQueryData<JobResumeView>(jobResumeKey(jobId))?.review?.updatedAt ?? 0 }),
      stop: () => stop.mutate(),
      out: ask.isPending || !!view?.asking,
    },
    why: () => null,
  };
  return { read, source };
}

/** Says what was just done, with its Undo: the view names it, and the server refuses it once anything newer happened. */
export function useJobUndo(jobId: number) {
  const qc = useQueryClient();
  const undo = useUndoJobResume(jobId);
  return (said: string, done: string, failed: string, after?: () => void) => {
    const u = qc.getQueryData<JobResumeView>(jobResumeKey(jobId))?.undo;
    // "Approved."'s Undo is known by name, so that what makes it stale takes it away.
    const name = u?.was === 'approve' ? approvedNews(jobId) : undefined;
    toast(said, u ? { id: name, undo: { control: name, said: done, failed, run: () => undo.mutateAsync(u).then(after) } } : undefined);
  };
}
/** Keep the approved version: the draft goes, said with an Undo. `kept` runs before the message, `undone` after its Undo. */
export function useKeepApproved(jobId: number) {
  const qc = useQueryClient();
  const keep = useJobResumeAct(jobId, 'keep');
  const undoIt = useJobUndo(jobId);
  const keepApproved = (kept?: () => void, undone?: () => void) => {
    // Read before the answer, which has no draft. `wrote`: a + or a Yes of the dropped draft stays on the record.
    const wrote = qc.getQueryData<JobResumeView>(jobResumeKey(jobId))?.review?.draft?.wrote;
    return keep.mutateAsync().then(() => {
      kept?.();
      undoIt(`Your newer edits were dropped.${wrote ? ' What you added to your record stays.' : ''}`, 'Your edits are back.', "Couldn't bring your edits back.", undone);
    });
  };
  return { keep, keepApproved };
}
