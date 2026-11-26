import { copy, type JobSummary } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { useNotDuplicate } from '@/api/hooks';
import { jobInSentence } from '@/lib/format';

// A job that stopped after its read because another job on the board is the same role; its buttons never open the row itself.
export function DuplicateNote({ job: j, onOpen }: { job: JobSummary; onOpen: (id: number) => void }) {
  const notDuplicate = useNotDuplicate();
  if (!j.duplicateOf) return null;
  const other = j.duplicateOf;
  return (
    <>
      <div className="mt-1.5 text-xs text-muted-foreground">{copy.duplicateOf(jobInSentence(other), other.title)}</div>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); onOpen(other.id); }}>Open the other</Button>
        <Button size="sm" variant="outline" disabled={notDuplicate.isPending} onClick={(e) => { e.stopPropagation(); notDuplicate.mutate(j.id); }}>Not a duplicate</Button>
      </div>
    </>
  );
}
