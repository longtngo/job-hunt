import { outcomeWord } from '@/lib/company';
import { messageBox, toast } from '@/lib/messages';
import type { NoteRequest, SaveNote } from './MoveNote';
import { ApiError } from '@/api/client';
import { endedWord, statusLabel, type Ended, type JobSummary, type Status } from '@jh/shared';
import { jobInSentence } from '@/lib/format';
import { fullWake } from './snooze';

/** A move's target in the words the plan agreed: the Inbox status is "To decide" here. */
export const targetLabel = (s: string) => (s === 'ingested' ? 'To decide' : statusLabel(s));

/** The message after a move from the status menu or Resume. `j` is the job as it was before the move. A resume to where it was reads "back to";
 * a finished job sent to To decide says its outcome was cleared. `eventId` null: the move wrote nothing, so there is nothing to Undo.
 * `followUpCleared`: the move answered a follow-up that was due, which the server then cleared.
 * `finish`: the user ended the job, said by how; the message holds a box for the reason or note, saved by `save`. `said`: other words for it. */
export function moveToast(j: JobSummary, to: Status, eventId: number | null, undo: (eventId: number) => Promise<unknown>, finish?: { ended: Ended; save: SaveNote }, followUpCleared?: boolean, said?: string) {
  const name = jobInSentence(j);
  const text = said ? said
    : finish ? (finish.ended === 'passed' ? `Passed on ${name}.` : `Finished ${name}: ${finish.ended === 'withdrew' ? 'I withdrew' : endedWord(finish.ended).toLowerCase()}.`)
    : j.status === 'done' && to === 'ingested' ? `Moved ${name} to ${targetLabel(to)}. The outcome${outcomeWord(j) && ` (${outcomeWord(j)})`} was cleared.`
    : j.status === 'snoozed' && to === (j.snoozedFrom ?? 'ingested') ? `Moved ${name} back to ${targetLabel(to)}.`
    : `Moved ${name} to ${targetLabel(to)}.`;
  toast(followUpCleared ? `${text} Follow-up cleared.` : text, typeof eventId === 'number' ? {
    undo: { said: backIn(j), failed: `Couldn't undo the move of ${name}.`, run: () => undo(eventId) },
    ...(finish && { box: noteBox({ id: j.id, eventId, old: '', ended: finish.ended, name: jobInSentence(j) }, finish.save) }),
  } : {});
}

/** What an Undo of a move says: where the job is again. A copy that was waiting on the user has no list to name. */
const backIn = (j: JobSummary) => (j.status === 'initialized' ? `${jobInSentence(j, true)} is as it was.` : `${jobInSentence(j, true)} is back in ${targetLabel(j.status)}.`);

/** A reason for what the user chose (a pass, a withdrawal), a note for what happened to them. */
export const noteWord = (ended: Ended | undefined) => (ended === 'passed' || ended === 'withdrew' ? 'reason' : 'note');

/** The message's box for the reason or note of the finishing move. */
function noteBox(r: NoteRequest, save: SaveNote) {
  const word = noteWord(r.ended);
  return messageBox({
    words: `note:${r.id}`,
    label: word === 'reason' ? 'Reason' : 'Note', placeholder: word === 'reason' ? 'Why? (optional)' : 'Add a note (optional)',
    failed: `Couldn't save the ${word} for ${r.name}.`, send: (text) => save(r, text),
  });
}

/** The message after a snooze (a time from the menu, Specify or Change date). A new date on a snoozed job writes no event (eventId null): its
 * Undo is `change`, which puts the old date back. */
export function snoozeToast(j: JobSummary, until: Date | null, eventId: number | null, undo: (eventId: number) => Promise<unknown>, change?: () => Promise<unknown>, said?: string) {
  const back = change ?? (typeof eventId === 'number' ? () => undo(eventId) : undefined);
  toast(said ?? `Snoozed ${jobInSentence(j)}${until ? ` until ${fullWake(until)}` : ', no wake date'}.`,
    back ? { undo: { said: change ? `The snooze of ${jobInSentence(j)} is as it was.` : backIn(j), failed: `Couldn't undo the snooze of ${jobInSentence(j)}.`, run: back } } : {});
}

/** A refused or failed move: the job stays where it was, and Try again sends the same move. A 409 (the job moved since the view the user
 * chose from) offers no Try again: the same move would be refused again, and one re-sent from the fresh view is not the move they chose. */
export function moveFailedToast(j: JobSummary, e: Error, retry: () => void, verb: 'move' | 'snooze' = 'move') {
  const stale = e instanceof ApiError && e.status === 409;
  toast.error(`Couldn't ${verb} ${jobInSentence(j)}. ${e.message}`, stale ? {} : { action: { label: 'Try again', onClick: retry } });
}
