import { toast } from 'sonner';
import { addDays, localDay, type JobSummary } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { usePatchJob } from '@/api/hooks';
import { dayLabel, dueLabel, upNext } from '@/lib/follow-up';
import { companyLabel, jobAndTitle } from '@/lib/format';
import { afterGone, focusAfterUndo, focusFallback, watchMoved } from '@/lib/return-focus';
import { statusLabel } from '@/features/shared/MetaLine';

/** Jobs whose follow-up day has come, oldest first; hidden when none has. */
export function UpNext({ jobs, onOpen }: { jobs: JobSummary[]; onOpen: (id: number) => void }) {
  const patch = usePatchJob();
  const today = localDay();
  const due = upNext(jobs, today);
  // The row leaves the list, so a toast says what happened and Undo puts back the day and the reason (clearing the day drops the reason).
  // mutateAsync, as "I applied": a second click before the first settles keeps both toasts. Errors toast from the MutationCache.
  const move = (j: JobSummary, followUpOn: string | null) => {
    // At the press: the row that will take this one's place (the next, else the previous), and whether the user moves focus meanwhile.
    const i = due.findIndex((d) => d.id === j.id);
    const heir = (due[i + 1] ?? due[i - 1])?.id;
    const moved = watchMoved();
    return patch.mutateAsync({ id: j.id, followUpOn }).then(
      () => {
        afterGone(
          () => !document.querySelector(`li[data-job-id="${j.id}"]`),
          () => {
            const b = document.querySelector<HTMLElement>(`li[data-job-id="${heir}"] [data-act="${followUpOn ? 'week' : 'done'}"]`);
            if (b) b.focus(); else focusFallback();
          },
          moved,
        );
        toast(`Follow-up for ${jobAndTitle(j)} ${followUpOn ? `moved to ${dayLabel(followUpOn)}` : 'cleared'}.`, {
        duration: 6000,
        action: {
          label: 'Undo',
          onClick: () => focusAfterUndo(`li[data-job-id="${j.id}"]`, patch.mutateAsync({ id: j.id, followUpOn: j.followUpOn, ...(j.followUpReason && { followUpReason: j.followUpReason }) })),
        },
      });
      },
      () => undefined,
    );
  };
  if (!due.length) return null;
  const title = `Up next (${due.length})`;
  return (
    <section aria-label={title} className="mb-5">
      <h2 id="inbox-upnext" tabIndex={-1} className="mb-2 text-lg font-semibold outline-none">{title}</h2>
      <ul className="divide-y rounded-lg border bg-card max-sm:[&_button]:min-h-10">
        {due.map((j) => (
          <li key={j.id} data-job-id={j.id} tabIndex={-1} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 py-2.5">
            <div className="min-w-0 flex-1 basis-60">
              <div className="truncate font-semibold" data-testid="up-next-name">{companyLabel(j)}{j.title && ` - ${j.title}`}</div>
              <div className="flex flex-wrap gap-x-2.5 text-xs text-muted-foreground">
                <span>{statusLabel(j.status)}</span>
                <span className={j.followUpOn === today ? 'text-mid' : 'text-lo'}>{j.followUpOn && dueLabel(j.followUpOn, today)}</span>
              </div>
              {j.followUpReason && <div className="mt-0.5 text-[12.5px] text-muted-foreground">{j.followUpReason}</div>}
            </div>
            <div className="flex gap-1.5">
              <Button size="sm" variant="outline" onClick={() => onOpen(j.id)}>Open</Button>
              <Button size="sm" variant="outline" data-act="done" disabled={patch.isPending} onClick={() => move(j, null)}>Done for now</Button>
              <Button size="sm" variant="outline" data-act="week" disabled={patch.isPending} onClick={() => move(j, addDays(today, 7))}>+1 week</Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
