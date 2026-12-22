import { toast } from 'sonner';
import type { JobSummary } from '@jh/shared';
import { usePatchJob } from '@/api/hooks';
import { jobAndTitle } from '@/lib/format';
import { focusAfterUndo } from '@/lib/return-focus';

/** Archive closes the panel and the job leaves every list, so a toast says which one went and Undo restores it (as Add jobs' Restore does).
 * On an already archived job it restores instead.
 * mutateAsync, as "I applied": Undo runs after the panel has unmounted. Errors toast from the MutationCache. */
export function useArchive(d: Pick<JobSummary, 'id' | 'company' | 'companySource' | 'via' | 'url' | 'title' | 'archived'>, onClose: () => void, after?: () => { go: () => void; reopen: () => void }) {
  const patch = usePatchJob();
  return () => {
    // An archived job's button reads Restore: the panel stays, its Archived badge goes. mutate: the MutationCache toasts a failure.
    if (d.archived) return patch.mutate({ id: d.id, archived: false });
    // `after`: where the panel goes (decided before the archive applies) and what Undo reopens; without it, close.
    const { go, reopen } = after?.() ?? { go: onClose, reopen: () => undefined };
    return patch.mutateAsync({ id: d.id, archived: true }).then(
      () => {
        go();
        toast(`Archived ${jobAndTitle(d)}.`, {
          duration: 6000,
          action: { label: 'Undo', onClick: () => focusAfterUndo(`article[data-job-id="${d.id}"]`, patch.mutateAsync({ id: d.id, archived: false }).then(reopen)) },
        });
      },
      () => undefined,
    );
  };
}
