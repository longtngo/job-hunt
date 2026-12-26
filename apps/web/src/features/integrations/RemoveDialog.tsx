import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useApplyEnabled, useLostSave, useRemoveGreenhouse, useRemoveLinkedin } from '@/api/hooks';
import { CONTROL, DANGER } from '@/features/profile/SettingRow';

/** Removing an account signs it out and has no Undo, so it asks first. */
function Ask({ name, children, remove, id, lost, onClose }: { name: string; children: ReactNode; remove: ReturnType<typeof useRemoveLinkedin>; /** Of the message shown if it fails after the page is gone. */ id: string; lost: string; onClose: () => void }) {
  const track = useLostSave();
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !remove.isPending) onClose(); }}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Remove {name}?</DialogTitle>
          <DialogDescription>{children}</DialogDescription>
        </DialogHeader>
        {remove.isError && <p role="alert" className="text-sm text-destructive">{remove.error.message}</p>}
        <DialogFooter>
          <Button variant="ghost" className={CONTROL} disabled={remove.isPending} onClick={onClose}>Cancel</Button>
          <Button variant="destructive" className={`${CONTROL} ${DANGER}`} disabled={remove.isPending} onClick={() => { const s = track(id, lost); remove.mutateAsync().then(() => s.alive() && onClose(), s.failed); }}>{remove.isPending ? 'Removing…' : 'Remove'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RemoveDialog({ chars, onClose }: { chars: number; onClose: () => void }) {
  return (
    <Ask name="LinkedIn" remove={useRemoveLinkedin()} id="linkedin-remove" lost="Couldn't remove LinkedIn. Nothing was changed." onClose={onClose}>
      {chars > 0
        ? `Logs the app's browser out of LinkedIn and removes your LinkedIn profile text (${chars.toLocaleString()} characters) from the app. Earlier database backups on this server still hold a copy. Fit scores using it become out of date.`
        : "Logs the app's browser out of LinkedIn."}{' '}
      LinkedIn job links are then read without a login.
    </Ask>
  );
}

export function RemoveGreenhouseDialog({ onClose }: { onClose: () => void }) {
  const applyOn = useApplyEnabled(); // off: the text does not mention Apply for me
  return (
    <Ask name="Greenhouse" remove={useRemoveGreenhouse()} id="greenhouse-remove" lost="Couldn't remove Greenhouse. Try again." onClose={onClose}>
      Logs the app's browser out of Greenhouse and takes it off this page.{applyOn && ' Apply for me then fills Greenhouse forms itself.'}
    </Ask>
  );
}
