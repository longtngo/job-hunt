import type { GeneralView, WorkState } from '@jh/shared';
import { shortDate } from '@/lib/format';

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
