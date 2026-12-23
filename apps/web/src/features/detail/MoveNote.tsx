import { useId, useState } from 'react';
import { toast } from 'sonner';
import type { Ended, JobDetail } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useSetMoveNote } from '@/api/hooks';
import { jobInSentence } from '@/lib/format';
import { noteLabel } from './moveToast';

/** The box for the note of the move that finished a job. `old`: the note it has now, '' for none. */
export interface NoteRequest { id: number; eventId: number; old: string; ended: Ended | undefined; name: string }

// `duplicate` is the app's own word on a "Same copy" move, never the user's reason.
const userNote = (d: JobDetail) => (d.doneMove?.note === 'duplicate' ? '' : (d.doneMove?.note ?? ''));
export const noteRequest = (d: JobDetail, eventId: number, ended = d.ended): NoteRequest => ({ id: d.id, eventId, old: userNote(d), ended, name: jobInSentence(d) });

/** Progress: the reason or note of the user's own finishing move, and the button that adds or changes it. */
export function MoveNoteLine({ d, onNote }: { d: JobDetail; onNote: (r: NoteRequest) => void }) {
  if (!d.doneMove) return null;
  const note = userNote(d);
  const label = noteLabel(d.ended, !!note);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {note && <p className="min-w-0 wrap-anywhere">{label.endsWith('reason') ? 'Your reason' : 'Your note'}: {note}</p>}
      <Button variant="outline" className="h-9 max-sm:h-11" onClick={() => onNote(noteRequest(d, d.doneMove!.eventId))}>{label}</Button>
    </div>
  );
}

/** The one place a note is typed. Saved on Save, with its own Undo (the old note back); Cancel drops the edit. */
export function NoteDialog({ request: r, onClose }: { request: NoteRequest; onClose: () => void }) {
  const [text, setText] = useState(r.old);
  const save = useSetMoveNote();
  const errId = useId();
  const reason = noteLabel(r.ended, false).endsWith('reason');
  const send = () => {
    const note = text.trim();
    if (note === r.old) return onClose();
    void save.mutateAsync({ id: r.id, eventId: r.eventId, note }).then(
      () => {
        onClose();
        toast(!note ? `The ${reason ? 'reason' : 'note'} is removed.` : reason ? 'Reason saved.' : 'Note saved.', {
          duration: 6000,
          action: { label: 'Undo', onClick: () => void save.mutateAsync({ id: r.id, eventId: r.eventId, note: r.old }).catch((e: Error) => toast.error(e.message)) },
        });
      },
      () => undefined, // shown in the box, which keeps the text
    );
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader><DialogTitle>{reason ? 'Reason' : 'Note'} for {r.name}</DialogTitle></DialogHeader>
        <Textarea aria-label={reason ? 'Reason' : 'Note'} aria-describedby={save.error ? errId : undefined} rows={3} value={text} onChange={(e) => setText(e.target.value)} className="max-sm:text-base" />
        {save.error && <p id={errId} role="alert" className="text-xs text-lo">{save.error.message}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={save.isPending} onClick={send}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
