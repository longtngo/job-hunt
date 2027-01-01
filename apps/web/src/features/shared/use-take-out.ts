import { copy } from '@jh/shared';
import { useUndoUnfold, useUnfold } from '@/api/hooks';
import type { NamedJob } from '@/lib/folded';
import { jobInSentence } from '@/lib/format';
import { toast } from '@/lib/messages';

/** Different job on a folded link, from any of its places: the message with its Undo. `said` is what Undo says, `undone` places focus for
 * it. Resolves to whether the link was taken out; a refusal is the MutationCache's to say. */
export function useTakeOut() {
  const unfold = useUnfold();
  const undo = useUndoUnfold();
  return (job: NamedJob, said: string, undone: (back: Promise<unknown>) => void) => {
    const name = jobInSentence(job);
    return unfold.mutateAsync({ id: job.id }).then(({ eventId }) => {
      toast(copy.folded.own([job.title, name].filter(Boolean).join(', ')), { undo: { said, failed: `Couldn't undo the answer on ${name}.`, run: () => {
        const back = undo.mutateAsync({ id: job.id, eventId });
        undone(back);
        return back;
      } } });
      return true;
    }, () => false);
  };
}
