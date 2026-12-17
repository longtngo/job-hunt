import { useState } from 'react';
import { isSystemStatus, Outcome, type JobSummary } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { jobInSentence } from '@/lib/format';
import { statusLabel } from './MetaLine';

export interface OutcomeDialogProps { job: JobSummary; preset: Outcome; onConfirm: (outcome: Outcome, note: string) => void; onCancel: () => void; returnTo?: React.RefObject<HTMLElement | null>; /** Only Abandoned is offered (no radios), as for a job still in the Inbox. */ fixed?: boolean }

export function OutcomeDialog({ job, preset, onConfirm, onCancel, returnTo, fixed }: OutcomeDialogProps) {
  const [outcome, setOutcome] = useState<Outcome>(preset);
  const [note, setNote] = useState('');
  // A job still in the Inbox was never applied to, so passing on it can only be Abandoned.
  const inbox = isSystemStatus(job.status);
  const abandonOnly = inbox || !!fixed;
  const name = job.company ? jobInSentence(job) : 'this job';
  return (
    <Dialog open onOpenChange={(o) => !o && onCancel()}>
      {/* `returnTo`: where focus goes on close instead of what had it on open (gone, or never focused: a status menu choice). */}
      <DialogContent onCloseAutoFocus={(e) => { if (returnTo?.current) { e.preventDefault(); if (returnTo.current.isConnected) returnTo.current.focus(); } }}>
        <DialogHeader><DialogTitle>{inbox ? `Pass on ${name}?` : fixed ? `Abandon ${name}?` : `How did ${name} end?`}</DialogTitle></DialogHeader>
        {!abandonOnly && (
          <RadioGroup value={outcome} onValueChange={(v) => setOutcome(Outcome.parse(v))} className="flex-row gap-4">
            {Outcome.options.map((o) => (
              <div key={o} className="flex items-center gap-2"><RadioGroupItem value={o} id={`outcome-${o}`} /><Label htmlFor={`outcome-${o}`}>{o}</Label></div>
            ))}
          </RadioGroup>
        )}
        <div className="grid gap-1.5"><Label htmlFor="outcome-note">Note (optional)</Label><Textarea id="outcome-note" value={note} onChange={(e) => setNote(e.target.value)} /></div>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>Keep in {statusLabel(job.status)}</Button>
          <Button onClick={() => onConfirm(abandonOnly ? 'Abandoned' : outcome, note.trim())}>{inbox ? 'Pass' : fixed ? 'Abandon' : 'Move to Done'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
