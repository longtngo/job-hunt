import type { ReactNode } from 'react';
import { copy, type HistoryItem, type JobRef, type JobSummary } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { useApplyAgain, useNotDuplicate, useRun } from '@/api/hooks';
import { jobInSentence, shortDate } from '@/lib/format';
import { cn } from '@/lib/utils';

const ITEM: Record<HistoryItem['kind'], (h: HistoryItem) => string> = {
  applied: (h) => `You applied on ${shortDate(h.at)}`,
  done: (h) => (h.outcome === 'Abandoned' ? `You set it aside on ${shortDate(h.at)}` : `${h.outcome ?? 'Done'} on ${shortDate(h.at)}`),
  archived: (h) => `Archived on ${shortDate(h.at)}`,
  inbox: () => 'In your Inbox',
};
/** The other job's dated events, one line. */
export const historyLine = (h: HistoryItem[]) => h.map((x) => ITEM[x.kind](x)).join(' · ');
/** The dot colour of one history item, shared by the note and the sheet's history list: rejected red, applied green, in the Inbox amber, the rest muted. */
export const eventDot = (x: Pick<HistoryItem, 'kind' | 'outcome'>) => (x.outcome === 'Rejected' ? 'bg-lo' : x.kind === 'applied' ? 'bg-hi' : x.kind === 'inbox' ? 'bg-mid' : 'bg-muted-foreground');
/** The one dot for a whole history: that of the first item that is a rejection, else an application, else in the Inbox. */
const tone = (h: HistoryItem[]) => eventDot(h.find((x) => x.outcome === 'Rejected') ?? h.find((x) => x.kind === 'applied') ?? h.find((x) => x.kind === 'inbox') ?? { kind: 'archived' });

/** The other job's dated events as one line behind a tone dot (the card note, the sheet's history list). */
export const History = ({ h }: { h: HistoryItem[] }) => h.length > 0 ? <div className="mt-1 flex items-center gap-1.5 text-foreground"><i aria-hidden className={cn('size-2 shrink-0 rounded-full', tone(h))} /><span>{historyLine(h)}</span></div> : null;

/** The other job's name as a link; a span with role=button, not a <button>: a native button is atomic and would jump to its own line instead of wrapping inside the sentence. The note's box swallows the click, so it opens that job and never the row it sits in. */
export const OtherLink = ({ o, onOpen, text }: { o: JobRef; onOpen: (id: number) => void; text?: string }) => {
  const open = () => onOpen(o.id);
  return (
    <span role="button" tabIndex={0} className="cursor-pointer font-semibold text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      onClick={open} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); open(); } }}>
      {text ?? `${jobInSentence(o)} - ${o.title}`}
    </span>
  );
};

/** The grey box; it swallows clicks, so nothing in it opens the row it sits in. */
export const NoteBox = ({ children }: { children: ReactNode }) => (
  <div className="mt-2 rounded-md bg-muted px-3 py-2 text-[12.5px] wrap-anywhere text-muted-foreground" onClick={(e) => e.stopPropagation()}>{children}</div>
);

// The grey box on the card and in the sheet, for a flagged copy, a job blocked by an applied copy, or a failed AI check.
export function DuplicateNote({ job: j, onOpen }: { job: JobSummary; onOpen: (id: number) => void }) {
  const notDuplicate = useNotDuplicate();
  const again = useApplyAgain();
  const run = useRun();
  const other = j.duplicateOf ?? j.blockedBy ?? null;
  const overridden = <div className="mt-1 text-hi">{copy.copies.overridden} <Button variant="link" size="sm" className="h-auto p-0 underline max-sm:min-h-0!" disabled={again.isPending} onClick={() => again.mutate({ id: j.id, on: false })}>Undo</Button></div>;
  const failed = j.matchFailed && (
    <>
      <b>{copy.copies.failedBold}</b> {copy.copies.failedRest}
      <div className="mt-1.5 text-foreground"><Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate({ id: j.id, kind: 'match' })}>{copy.copies.checkAgain}</Button></div>
    </>
  );
  if (!other) {
    // Apply anyway with no job named: the server keeps naming none, so the choice and its Undo show, and a failed check still says so.
    if (j.applyAgain) return <NoteBox>{overridden}{failed}</NoteBox>;
    // Blocked by a job whose read is unreadable: nothing to name, so no Not the same job, but Apply anyway still works.
    if (j.copyBlock) return (
      <NoteBox>
        <span className="text-lo">{copy.copies.off}</span>
        <div className="mt-1.5 text-foreground"><ConfirmButton size="sm" disabled={again.isPending} label={copy.copies.applyAnyway} onConfirm={() => again.mutate({ id: j.id, on: true })} /></div>
      </NoteBox>
    );
    return failed ? <NoteBox>{failed}</NoteBox> : null;
  }
  const ai = !!j.duplicateOf && j.matchedBy === 'ai';
  const history = other.history ?? [];
  return (
    <NoteBox>
      <div>{ai ? copy.copies.aiLead : copy.copies.lead} <OtherLink o={other} onOpen={onOpen} />.{ai && ` ${copy.copies.aiTail}`}</div>
      <History h={history} />
      {j.applyAgain ? (
        overridden
      ) : (
        <>
          {j.copyBlock ? <div className="mt-1 text-lo">{copy.copies.off}</div> : j.stopped && <div className="mt-1">{copy.copies.scoresIt}</div>}
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-foreground">
            <Button size="sm" variant="outline" disabled={notDuplicate.isPending} onClick={() => notDuplicate.mutate(j.id)}>{copy.copies.notSame}</Button>
            {j.copyBlock && <ConfirmButton size="sm" disabled={again.isPending} label={copy.copies.applyAnyway} onConfirm={() => again.mutate({ id: j.id, on: true })} />}
          </div>
        </>
      )}
    </NoteBox>
  );
}
