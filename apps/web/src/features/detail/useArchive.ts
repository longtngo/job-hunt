import { toast } from 'sonner';
import type { JobDetail } from '@jh/shared';
import { usePatchJob } from '@/api/hooks';
import { jobAndTitle } from '@/lib/format';
import { focusAfterUndo } from '@/lib/return-focus';

/** Archive closes the panel and the job leaves every list, so a toast says which one went and Undo restores it (as Add jobs' Restore does).
 * mutateAsync, as "I applied": Undo runs after the panel has unmounted. Errors toast from the MutationCache. */
export function useArchive(d: JobDetail, onClose: () => void) {
  const patch = usePatchJob();
  return () =>
    patch.mutateAsync({ id: d.id, archived: true }).then(
      () => {
        onClose();
        toast(`Archived ${jobAndTitle(d)}.`, {
          duration: 6000,
          action: { label: 'Undo', onClick: () => focusAfterUndo(`article[data-job-id="${d.id}"]`, patch.mutateAsync({ id: d.id, archived: false })) },
        });
      },
      () => undefined,
    );
}
