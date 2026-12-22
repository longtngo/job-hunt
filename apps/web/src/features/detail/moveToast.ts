import { toast } from 'sonner';
import { ApiError } from '@/api/client';
import { statusLabel, type JobSummary, type Status } from '@jh/shared';
import { jobInSentence } from '@/lib/format';
import { fullWake } from './snooze';

/** A move's target in the words the plan agreed: the Inbox status is "To decide" here. */
export const targetLabel = (s: string) => (s === 'ingested' ? 'To decide' : statusLabel(s));

/** The toast after a move from the status menu or Resume. `j` is the job as it was before the move. A resume to where it was reads "back to";
 * a Done job sent to To decide says its outcome was cleared. `eventId` null: the move wrote nothing, so there is nothing to Undo. */
export function moveToast(j: JobSummary, to: Status, eventId: number | null, undo: (eventId: number) => void) {
  const name = jobInSentence(j);
  const text =
    j.status === 'done' && to === 'ingested' ? `Moved ${name} to ${targetLabel(to)}. The outcome${j.outcome ? ` (${j.outcome})` : ''} was cleared.`
    : j.status === 'snoozed' && to === (j.snoozedFrom ?? 'ingested') ? `Moved ${name} back to ${targetLabel(to)}.`
    : `Moved ${name} to ${targetLabel(to)}.`;
  toast(text, { duration: 6000, ...(typeof eventId === 'number' && { action: { label: 'Undo', onClick: () => undo(eventId) } }) });
}

/** The toast after a snooze (a time from the menu, Specify or Change…). A Change… writes no event (eventId null), so no Undo. */
export function snoozeToast(j: JobSummary, until: Date | null, eventId: number | null, undo: (eventId: number) => void) {
  toast(`Snoozed ${jobInSentence(j)}${until ? ` until ${fullWake(until)}` : ', no wake date'}.`, { duration: 6000, ...(typeof eventId === 'number' && { action: { label: 'Undo', onClick: () => undo(eventId) } }) });
}

/** A refused or failed move: the job stays where it was, and Try again sends the same move. A 409 (the job moved since the view the user
 * chose from) offers no Try again: the same move would be refused again, and one re-sent from the fresh view is not the move they chose. */
export function moveFailedToast(j: JobSummary, e: Error, retry: () => void, verb: 'move' | 'snooze' = 'move') {
  const stale = e instanceof ApiError && e.status === 409;
  toast.error(`Couldn't ${verb} ${jobInSentence(j)}. ${e.message}`, { duration: 6000, ...(!stale && { action: { label: 'Try again', onClick: retry } }) });
}
