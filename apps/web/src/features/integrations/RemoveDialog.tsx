import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useLostSave, useRemoveLinkedin } from '@/api/hooks';
import { DANGER } from '@/features/profile/SettingRow';

export function RemoveDialog({ chars, onClose }: { chars: number; onClose: () => void }) {
  const remove = useRemoveLinkedin();
  const track = useLostSave();
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !remove.isPending) onClose(); }}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Remove LinkedIn?</DialogTitle>
          <DialogDescription>
            {chars > 0
              ? `Logs the app's browser out of LinkedIn and removes your LinkedIn profile text (${chars.toLocaleString()} characters) from the app. Earlier database backups on this server still hold a copy. Fit scores using it become out of date.`
              : "Logs the app's browser out of LinkedIn."}{' '}
            LinkedIn job links are then read without a login.
          </DialogDescription>
        </DialogHeader>
        {remove.isError && <p role="alert" className="text-sm text-destructive">{remove.error.message}</p>}
        <DialogFooter>
          <Button variant="ghost" disabled={remove.isPending} onClick={onClose}>Cancel</Button>
          <Button variant="destructive" className={DANGER} disabled={remove.isPending} onClick={() => { const s = track('linkedin-remove', "Couldn't remove LinkedIn. Nothing was changed."); remove.mutateAsync().then(() => s.alive() && onClose(), s.failed); }}>{remove.isPending ? 'Removing…' : 'Remove'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
