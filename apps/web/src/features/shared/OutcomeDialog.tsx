import { useState } from 'react';
import { Outcome, type JobSummary } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { label } from './MetaLine';

export interface OutcomeDialogProps { job: JobSummary; preset: Outcome; onConfirm: (outcome: Outcome, note: string) => void; onCancel: () => void }

export function OutcomeDialog({ job, preset, onConfirm, onCancel }: OutcomeDialogProps) {
  const [outcome, setOutcome] = useState<Outcome>(preset);
  const [note, setNote] = useState('');
  return (
    <Dialog open onOpenChange={(o) => !o && onCancel()}>
      <DialogContent>
        <DialogHeader><DialogTitle>How did {job.company ?? 'this job'} end?</DialogTitle></DialogHeader>
        <RadioGroup value={outcome} onValueChange={(v) => setOutcome(Outcome.parse(v))} className="flex-row gap-4">
          {Outcome.options.map((o) => (
            <div key={o} className="flex items-center gap-2"><RadioGroupItem value={o} id={`outcome-${o}`} /><Label htmlFor={`outcome-${o}`}>{o}</Label></div>
          ))}
        </RadioGroup>
        <div className="grid gap-1.5"><Label htmlFor="outcome-note">Note (optional)</Label><Textarea id="outcome-note" value={note} onChange={(e) => setNote(e.target.value)} /></div>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>Keep in {label(job.status)}</Button>
          <Button onClick={() => onConfirm(outcome, note.trim())}>Move to Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
