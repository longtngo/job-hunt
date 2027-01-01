import { useEffect, useRef } from 'react';
import type { JobResumeRow } from '@jh/shared';
import { toast } from '@/lib/messages';
import { named } from './status';

export const newsId = (jobId: number) => `resume-${jobId}`;

/** That job's Resume tab, its page on the Resumes tab or nothing: an element out of sight does not count. */
export const onScreen = (jobId: number) => [...document.querySelectorAll(`[data-resume-of="${jobId}"]`)].some((el) => !el.closest('[hidden], [inert]'));

/** Says that a resume has landed or was not made (backlog 248). Only what changes while the app is open: the first read is what was there
 * already, so opening the app again repeats nothing. */
export function useResumeNews(rows: JobResumeRow[] | undefined, reviewing: number | null, onReview: (jobId: number) => void, onShow: (jobId: number) => void) {
  const was = useRef<Map<number, JobResumeRow> | null>(null);
  const review = useRef(onReview), show = useRef(onShow);
  review.current = onReview;
  show.current = onShow;
  useEffect(() => {
    if (!rows) return;
    const before = was.current;
    was.current = new Map(rows.map((r) => [r.jobId, r]));
    if (!before) return;
    for (const r of rows) {
      const old = before.get(r.jobId);
      // A run ends from "making", or from nothing where it was over before the list was read. A failed one tried again ends from "failed".
      // From "approved" it is an Undo or an Edit, not news.
      const ended = !old || old.state === 'making' || (old.state === 'failed' && old.at !== r.at);
      if (!ended || (r.state !== 'draft' && r.state !== 'failed') || reviewing === r.jobId || onScreen(r.jobId)) continue;
      const company = named(r.company) || r.title || 'this job';
      const made = r.state === 'draft';
      toast(made ? `Resume for ${company} is ready.` : `The resume for ${company} was not made.`, {
        id: newsId(r.jobId), waits: true,
        action: made ? { label: 'Review', onClick: () => review.current(r.jobId) } : { label: 'Show', onClick: () => show.current(r.jobId) },
      });
    }
  }, [rows]);
}
