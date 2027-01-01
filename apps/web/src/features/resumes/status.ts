import { copy, type GeneralView, type WorkState } from '@jh/shared';
import { shortDate } from '@/lib/format';

/** A job's company as its resume's screens name it: '' where the post names none (they then go by the job's title). */
export const named = (company: string) => (company === copy.clientNotNamed ? '' : company);

/** The states the page waits on, with what it says meanwhile. */
export const WORK: Record<WorkState, string> = { printing: 'Making your PDF…', reading: 'Reading your resume…' };

/** The line under the general resume's header: which file applications get. Null in an error state, and before there is anything to approve. */
export function statusLine(v: GeneralView): string | null {
  if (v.state === 'check-failed' || v.state === 'unmatched' || v.state === 'chrome-failed') return null;
  if (!v.approvedAt) return v.state === 'not-read' ? null : `Not approved. Applications still get ${v.uploadedName ?? 'no resume file'}.`;
  if (v.looks) return `Approved ${shortDate(v.approvedAt)}. The look changed since; approve again to send this version.`;
  return v.changed
    ? `Changed since you approved it on ${shortDate(v.approvedAt)}. Applications get the approved copy until you approve again.`
    : `Approved ${shortDate(v.approvedAt)}. Applications get ${v.generalName}.`;
}

/** Which resume Apply for me sends for a job with none of its own. Null: nothing is to be said, it is off or the general resume is not read. */
export const applyOwn = (v: GeneralView | undefined, applyOn: boolean) => (!applyOn || !v ? null : v.approvedAt ? 'general' : v.uploadedName ? 'uploaded' : 'none');
export type Own = ReturnType<typeof applyOwn>;
export const applySays = (own: Own, verb: string) => (own === null ? null : own === 'none' ? 'Apply for me has no resume file to send.' : `${verb} your ${own} resume.`);
