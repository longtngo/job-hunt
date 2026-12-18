import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { addDays, localDay, type JobSummary } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { usePatchJob, useSetStatus } from '@/api/hooks';
import { OutcomeDialog } from '@/features/shared/OutcomeDialog';
import { dayLabel, dueLabel, upNext } from '@/lib/follow-up';
import { companyLabel, jobAndTitle } from '@/lib/format';
import { afterGone, focusAfterUndo, focusFallback, focusLost, watchMoved } from '@/lib/return-focus';
import { statusLabel } from '@/features/shared/MetaLine';
import { firstNames, InboxSection } from './InboxSection';

/** Jobs whose follow-up day has come, oldest first; hidden when none has. */
export function UpNext({ jobs, onOpen }: { jobs: JobSummary[]; onOpen: (id: number) => void }) {
  const patch = usePatchJob();
  const setStatus = useSetStatus();
  const [abandoning, setAbandoning] = useState<JobSummary | null>(null);
  // Where focus goes as the dialog closes (returnTo): the dialog has no trigger, so Keep hands it back to the Abandon that opened it,
  // and a confirm points it at the row taking this one's place (or the page's focus home) before the dialog goes.
  const from = useRef<HTMLElement | null>(null);
  const today = localDay();
  const due = upNext(jobs, today);
  // The job left Up next (another tab changed it, or the list emptied) while its dialog was open: drop the dialog, or it would reopen when the job is due again; `from` points at the removed row's Abandon, so clear it and the dialog's own close hands focus to the page's focus home.
  if (abandoning && !due.some((d) => d.id === abandoning.id)) { from.current = null; setAbandoning(null); }
  // The Up next button `act` of the row for job `id`, if listed.
  const btn = (id: number | undefined, act: string) => document.querySelector<HTMLElement>(`li[data-job-id="${id}"] [data-act="${act}"]`);
  // The row that will take this one's place when it leaves: the next, else the previous.
  const heirOf = (id: number) => { const i = due.findIndex((d) => d.id === id); return (due[i + 1] ?? due[i - 1])?.id; };
  // The row leaves the list, so a toast says what happened and Undo puts back the day and the reason (clearing the day drops the reason).
  // mutateAsync, as "I applied": a second click before the first settles keeps both toasts. Errors toast from the MutationCache.
  const move = (j: JobSummary, followUpOn: string | null) => {
    // At the press: the row that will take this one's place, and whether the user moves focus meanwhile.
    const heir = heirOf(j.id);
    const moved = watchMoved();
    return patch.mutateAsync({ id: j.id, followUpOn }).then(
      () => {
        afterGone(
          () => !document.querySelector(`li[data-job-id="${j.id}"]`),
          () => {
            const b = btn(heir, followUpOn ? 'week' : 'dismiss');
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
  // One request at a time in the list: a Dismiss Undo after an Abandon would 400.
  const busy = patch.isPending || setStatus.isPending;
  if (!due.length) return null;
  return (
    <InboxSection id="inbox-upnext" title="Up next" count={due.length} summary={firstNames(due.map((j) => `${companyLabel(j)}${j.title ? ` - ${j.title}` : ''}`))} className="mb-5">
      <ul className="divide-y rounded-lg border bg-card max-sm:[&_button]:min-h-10">
        {due.map((j) => (
          <li key={j.id} data-job-id={j.id} tabIndex={-1} className="px-3.5 py-2.5">
            <div className="truncate font-semibold" data-testid="up-next-name">{companyLabel(j)}{j.title && ` - ${j.title}`}</div>
            <div className="flex flex-wrap gap-x-2.5 text-xs text-muted-foreground">
              <span>{statusLabel(j.status)}</span>
              <span className={j.followUpOn === today ? 'text-mid' : 'text-lo'}>{j.followUpOn && dueLabel(j.followUpOn, today)}</span>
            </div>
            {j.followUpReason && <div className="mt-0.5 text-[12.5px] text-muted-foreground">{j.followUpReason}</div>}
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Button size="sm" variant="outline" onClick={() => onOpen(j.id)}>Open</Button>
              <Button size="sm" variant="outline" data-act="dismiss" disabled={busy} onClick={() => move(j, null)}>Dismiss</Button>
              <Button size="sm" variant="outline" data-act="week" disabled={busy} onClick={() => move(j, addDays(today, 7))}>+1 week</Button>
              <Button size="sm" variant="outline" data-act="abandon" disabled={busy} onClick={(e) => { from.current = e.currentTarget; setAbandoning(j); }}>Abandon</Button>
            </div>
          </li>
        ))}
      </ul>
      {abandoning && (
        <OutcomeDialog
          job={abandoning}
          preset="Abandoned"
          fixed
          returnTo={from}
          onCancel={() => setAbandoning(null)}
          onConfirm={(outcome, note) => {
            // As the Inbox's Pass: focus goes at once, as the dialog closes (returnTo), to the next row's Abandon (else the previous one's);
            // with no other row returnTo is empty and the dialog's own close hands focus to the page's focus home. The row is hidden while the request is out, so the button that had focus would be gone.
            // A failed request brings the row back: focus goes to its Abandon unless the user moved it (it is still on what we chose, or on the focus home the dialog's close chose when there was no row, or lost).
            // The error toasts from the MutationCache.
            const { id, status } = abandoning;
            const to = btn(heirOf(id), 'abandon');
            from.current = to;
            setAbandoning(null);
            // Done: the page may swap the heading we chose (the last Inbox job leaving turns "To decide" into "Inbox clear"), which drops focus on <body>.
            void setStatus.mutateAsync({ id, from: status, status: 'done', outcome, ...(note && { note }) }).then(
              () => afterGone(() => !to?.isConnected, focusFallback, watchMoved()),
              () => afterGone(() => !!btn(id, 'abandon'), () => btn(id, 'abandon')?.focus(), () => false, () => focusLost(null) || document.activeElement === (to ?? document.querySelector('[role="tabpanel"][data-state="active"] [data-focus-home]'))),
            );
          }}
        />
      )}
    </InboxSection>
  );
}
