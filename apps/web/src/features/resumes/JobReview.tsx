import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { JobResumeView } from '@jh/shared';
import { notFound } from '@/api/client';
import { jobResumeKey } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { useDrafts } from '@/lib/drafts';
import { plural, shortDate } from '@/lib/format';
import { useCompact } from '@/lib/use-compact';
import { BOX, FoundFacts, openFacts } from './FoundFacts';
import { message } from './GeneralResume';
import { useJobSource, useJobUndo, useKeepApproved } from './job-source';
import { ACT } from './LineEditor';
import { hasWords } from './wording-drafts';
import { named } from './status';
import { WordingReview } from './WordingReview';

/** The full-window review of one job's resume (backlog 248). `from`: it was opened on the Resumes page; else Back names the company.
 * `onOpen`: opens this window again, for a message's Undo once it has closed. */
export function JobReview({ jobId, from, onClose, onOpen, onOpenJob, onCareer }: {
  jobId: number; from: 'Resumes' | null; onClose: () => void; onOpen: (jobId: number) => void; onOpenJob: (jobId: number) => void; onCareer: () => void;
}) {
  const qc = useQueryClient();
  const drafts = useDrafts<unknown>();
  const compact = useCompact();
  const { read, source } = useJobSource(jobId);
  const { keep, keepApproved } = useKeepApproved(jobId);
  const undoIt = useJobUndo(jobId);
  const view = read.data;
  const now = () => qc.getQueryData<JobResumeView>(jobResumeKey(jobId));

  // No draft here (approved elsewhere, deleted, a job that is gone, the switch off): nothing to review. Not by a copy read earlier.
  const none = notFound(read.error) || (read.isFetchedAfterMount && !!view && view.state !== 'draft');
  // With words not sent, or a refused Approve, the window stays and says what happened: closing would leave it unsaid.
  useEffect(() => { if (none && (notFound(read.error) || !(source.approve.error || hasWords(drafts, source.key)))) onClose(); }, [none]);

  /** Leaving a reopened draft that says what the approved copy says drops it, unsaid. Anything that could still change it: it stays. */
  const keepIfSame = () => {
    const v = now();
    if (v?.state !== 'draft' || !v.review || !v.approved || v.edited) return;
    if (qc.isMutating({ mutationKey: ['job-resume', jobId] })) return;
    // Words typed and not saved go with the draft's line.
    if (hasWords(drafts, source.key)) return;
    keep.mutate();
  };
  // The browser's own Back takes the window without asking it. Heard first, while this is still mounted.
  const left = useRef(keepIfSame);
  left.current = keepIfSame;
  useEffect(() => {
    const pop = () => {
      if (new URLSearchParams(window.location.search).get('review') === String(jobId)) return;
      // On a phone Back closes an open sheet first.
      if (compact && document.querySelector('[role="dialog"][data-state="open"]')) return;
      left.current();
    };
    window.addEventListener('popstate', pop, true);
    return () => window.removeEventListener('popstate', pop, true);
  }, [jobId, compact]);

  const approved = () => {
    onClose();
    const left = openFacts(view);
    undoIt(left ? `Approved. ${plural(left, 'fact')} from your files not used.` : 'Approved.', 'Approve undone.', "Couldn't undo the approval.", () => onOpen(jobId));
  };
  const same = view?.same;
  const boxes = (
    <>
      {view && <FoundFacts jobId={jobId} view={view} onAnswered={() => { if (source.approve.error) source.approve.reset(); }} />}
      {same && (
        <div className={BOX}>
          <p className="font-semibold">You already applied to {view.company} on {shortDate(same.at)}</p>
          <p>For {same.title}{same.more > 0 && `, and ${same.more} more there`}. Check that both resumes agree.</p>
          <Button variant="outline" className={ACT} onClick={() => onOpenJob(same.jobId)}>Open that job</Button>
        </div>
      )}
      {view?.approved && (
        <div className={BOX}>
          <p>Your approved version stays until you approve this.</p>
          {keep.error && <p role="alert" className="text-destructive">{keep.error.message}</p>}
          <Button variant="outline" className={ACT} disabled={keep.isPending} onClick={() => { void keepApproved(onClose, () => onOpen(jobId)).catch(() => { void read.refetch(); }); }}>Keep the approved version</Button>
        </div>
      )}
    </>
  );

  const empty = (close: () => void) => {
    if (read.isError && !view) return message('Could not load this resume.', { label: 'Try again', press: () => { void read.refetch(); } });
    if (view?.state === 'approved') return message('This resume was approved in another window.', { label: 'Back', press: close });
    if (view?.state === 'none') return message('This resume was deleted in another window.', { label: 'Back', press: close });
    const cannot = view?.cannot;
    if (!cannot) return message('There is no draft to review.', { label: 'Back', press: close });
    return message(cannot.reason ?? 'Could not make your resume.', cannot.action === 'career' ? { label: 'Open My career', press: onCareer }
      : { label: 'Back', press: close });
  };

  return <WordingReview source={{ ...source, back: from ?? (named(view?.company ?? '') || 'the job'), boxes, empty, career: onCareer }} onClose={() => { keepIfSame(); onClose(); }} onApproved={approved} />;
}
