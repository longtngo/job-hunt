import { useEffect, useId, useRef, useState } from 'react';
import { saveTaken, sendBox, toast } from '@/lib/messages';
import type { Ended, JobDetail } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { stillSo, useSetMoveNote } from '@/api/hooks';
import { jobInSentence } from '@/lib/format';
import { focusFallback, focusLost, focusRest } from '@/lib/return-focus';
import { jobControl } from './job-control';
import { noteWord } from './moveToast';

/** The box for the note of the move that finished a job. `old`: the note it has now, '' for none. */
export interface NoteRequest { id: number; eventId: number; old: string; ended: Ended | undefined; name: string }

// `duplicate` is the app's own word on a "Same copy" move, never the user's reason.
const userNote = (d: JobDetail) => (d.doneMove?.note === 'duplicate' ? '' : (d.doneMove?.note ?? ''));
export const noteRequest = (d: JobDetail, eventId: number, ended = d.ended): NoteRequest => ({ id: d.id, eventId, old: userNote(d), ended, name: jobInSentence(d) });

/** The one way a reason or note is saved. Resolves with how to say so, with its own Undo (the old words back). */
function useNoteSave() {
  const save = useSetMoveNote();
  const send = (r: NoteRequest, note: string) => save.mutateAsync({ id: r.id, eventId: r.eventId, note }).then(() => (waits: boolean) => {
    const word = noteWord(r.ended);
    toast(!note ? `The ${word} is removed.` : word === 'reason' ? 'Reason saved.' : 'Note saved.', { waits, undo: {
      said: r.old ? `The ${word} for ${r.name} is as it was.` : `The ${word} for ${r.name} is removed.`, failed: `Couldn't undo the ${word} for ${r.name}.`,
      run: () => stillSo(r.id, (now) => userNote(now) === note).then(() => save.mutateAsync({ id: r.id, eventId: r.eventId, note: r.old })),
    } });
  });
  return { send, pending: save.isPending, error: save.error };
}
export type SaveNote = ReturnType<typeof useNoteSave>['send'];
export const useSaveNote = () => useNoteSave().send;

/** The job's header: the reason or note of the user's own finishing move, and the button that adds or changes it. */
export function MoveNoteLine({ d, onNote }: { d: JobDetail; onNote: (r: NoteRequest) => void }) {
  if (!d.doneMove) return null;
  const note = userNote(d);
  const word = noteWord(d.ended);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
      {note && <p className="min-w-0 wrap-anywhere">Your {word}: {note}</p>}
      <Button variant="outline" className="h-9 max-[839px]:h-11 [@media(height<480px)]:h-11" aria-label={note ? `Change the ${word}` : undefined} onClick={() => onNote(noteRequest(d, d.doneMove!.eventId))}>{note ? 'Change' : `Add a ${word}`}</Button>
    </div>
  );
}

/** The one place a note is typed. Saved on Save, with its own Undo (the old note back). Cancel drops the edit; Escape or a click outside keeps
 * it (`draft`, held by the host until saved or the job's panel is closed). */
export function NoteDialog({ request: r, draft, onDraft, onClose }: { request: NoteRequest; draft?: string; onDraft: (text: string | undefined) => void; onClose: () => void }) {
  const [text, setText] = useState(draft ?? r.old);
  const box = useRef<HTMLTextAreaElement>(null);
  // What had focus when the box opened: a control of the job takes it back.
  const from = useRef(document.activeElement);
  const done = () => { onDraft(undefined); onClose(); };
  // Words still in a message go first: what is saved here is the later word.
  useEffect(() => sendBox(), []);
  const back = (e: Event) => {
    e.preventDefault();
    const view = document.querySelector('[data-job-view]');
    const was = from.current;
    if (view) return (was instanceof HTMLElement && view.contains(was) ? was : jobControl())?.focus();
    focusFallback(String(r.id));
    if (focusLost(null)) focusRest();
  };
  const save = useNoteSave();
  const errId = useId();
  const reason = noteWord(r.ended) === 'reason';
  const send = () => {
    const note = text.trim();
    if (note === r.old) return done();
    void save.send(r, note).then(
      (said) => { done(); said(false); },
      () => undefined, // shown in the box, which keeps the text
    );
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent aria-describedby={undefined} onOpenAutoFocus={(e) => { e.preventDefault(); box.current?.focus(); }} onCloseAutoFocus={back}>
        <DialogHeader><DialogTitle>{reason ? 'Reason' : 'Note'} for {r.name}</DialogTitle></DialogHeader>
        <Textarea ref={box} aria-label={reason ? 'Reason' : 'Note'} aria-describedby={save.error ? errId : undefined} rows={3} value={text} onChange={(e) => { setText(e.target.value); onDraft(e.target.value); }} className="max-sm:text-base pointer-coarse:text-base" />
        {save.error && <p id={errId} role="alert" className="text-xs text-lo">{save.error.message}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={done}>Cancel</Button>
          <Button data-saves disabled={save.pending} onClick={() => { saveTaken(); send(); }}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
