import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { useJob } from '@/api/hooks';
import { notFound } from '@/api/client';
import type { Lists } from './ActionBar';
import { JobView } from './JobView';
import { NoteDialog, type NoteRequest } from './MoveNote';

const NOTICE_BODY = 'grid justify-items-start gap-3 px-5 py-5 text-sm text-muted-foreground';
// The head of the panel for a job that is not on screen: the title and the job's number.
function NoticeHead({ id, title, onClose }: { id: number; title: string; onClose: () => void }) {
  return (
    <div className="flex items-start gap-3.5 border-b px-5 pt-4 pb-3">
      <div className="min-w-0 flex-1">
        <SheetTitle className="text-lg leading-tight">{title}</SheetTitle>
        <SheetDescription>Job #{id}</SheetDescription>
      </div>
      <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
    </div>
  );
}
// The panel for a job that is not on screen: a head with the title and the job's number, then what happened and what to do.
function Notice({ id, title, onClose, children }: { id: number; title: string; onClose: () => void; children: React.ReactNode }) {
  return <><NoticeHead id={id} title={title} onClose={onClose} /><div className={NOTICE_BODY}>{children}</div></>;
}
// Loading and "not here" share this one tree, so the status line stays mounted and its text changes in place: a live region that mounts
// together with its text is skipped by some screen readers.
function Missing({ id, gone, onClose, onInbox, lists }: { lists?: Lists; id: number | null; gone: boolean; onClose: () => void; onInbox?: () => void }) {
  return (
    <>
      {gone && id != null ? <NoticeHead id={id} title="This job isn't here any more" onClose={onClose} /> : <SheetTitle className="sr-only">Job detail</SheetTitle>}
      <div className={NOTICE_BODY}>
        <p role="status">{gone ? 'It was deleted, or the link comes from a different copy of the app. Nothing else on this page is affected.' : 'Loading'}</p>
        {gone && onInbox && <Button onClick={onInbox}>Back to Inbox</Button>}
      </div>
    </>
  );
}

/** The job in a panel over the page. `onOpen` switches the panel to another job (a possible duplicate's other job); `onLearned` takes you to what the scorer learned. */
export function DetailSheet({ id, onClose, onOpen = () => undefined, onLearned = () => undefined, onOpenRun = () => undefined, onChat = () => undefined, onInbox, onRule, lists }: { lists?: Lists; /** Opens the setting that filtered the job (a selector in Settings). */ onRule?: (target: string) => void; id: number | null; onClose: () => void; onOpen?: (id: number) => void; onLearned?: () => void; /** Opens an apply run in the run panel (Open run, the step-log link). */ onOpenRun?: (runId: number, jobId: number) => void; /** Opens the job's side chat (the sheet then closes). */ onChat?: (jobId: number) => void; /** "Back to Inbox" in the notice for a job that is not there: shows the Inbox and closes the job (one step for the caller). */ onInbox?: () => void }) {
  const qc = useQueryClient();
  const { data, error, refetch } = useJob(id);
  const gone = id != null && notFound(error);
  const lastPress = useRef(-Infinity);
  // Here, not in the job's view: the box is opened from a message that may outlive the job it was about.
  const [note, setNote] = useState<NoteRequest | null>(null);
  // What was typed in the note box and not saved, by move; gone once the panel is closed.
  const drafts = useRef(new Map<number, string>());
  useEffect(() => { if (id === null) drafts.current.clear(); }, [id]);
  return (
    <>
    <Sheet open={id != null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        showCloseButton={false} aria-describedby={undefined}
        // Radix hears Escape on the document before the focused element does: one inside a box with its own Escape (the client name box) is left to it.
        onEscapeKeyDown={(e) => {
          if (e.target instanceof Element && e.target.closest('[data-own-escape]')) return e.preventDefault();
          // A score edit open in the tab on show (one left waiting and come back to holds no focus): this Escape drops it.
          // With a save out it is the panel's again. Asked of the client: the button may not be drawn disabled yet.
          const cancel = !qc.isMutating({ mutationKey: ['score-save', id] }) && document.querySelector<HTMLButtonElement>('[data-esc-cancel]');
          if (cancel) { e.preventDefault(); cancel.click(); }
        }}
        // Opens on the heading: the first button decides the job, and an Enter that opened the panel must not press it.
        onOpenAutoFocus={(e) => { e.preventDefault(); const c = e.currentTarget as HTMLElement | null; (c?.querySelector<HTMLElement>('[data-job-title]') ?? c)?.focus(); }}
        className="gap-0 overflow-y-auto overscroll-contain p-0 data-[side=right]:w-full data-[side=right]:max-w-full data-[side=right]:sm:w-[600px] data-[side=right]:sm:max-w-[600px]">
        {data && data.id === id ? <JobView key={data.id} d={data} lists={lists} onClose={onClose} onOpen={onOpen} onLearned={onLearned} onRule={onRule} onOpenRun={onOpenRun} onChat={onChat} onNote={setNote} lastPress={lastPress} Title={SheetTitle} />
          : gone ? <Missing id={id} gone onClose={onClose} onInbox={onInbox} />
          : id != null && error ? (
            <Notice id={id} title="Couldn't load this job" onClose={onClose}>
              <p role="alert" className="text-lo">Something went wrong loading it.</p>
              <p>Check the connection (this app runs on your own machine) and try again. The link keeps its address, so reloading also retries.</p>
              <Button onClick={() => void refetch()}>Retry</Button>
            </Notice>
          ) : <Missing id={id} gone={false} onClose={onClose} />}
      </SheetContent>
    </Sheet>
    {note && <NoteDialog key={note.eventId} request={note} draft={drafts.current.get(note.eventId)} onDraft={(t) => { if (t === undefined) drafts.current.delete(note.eventId); else drafts.current.set(note.eventId, t); }} onClose={() => setNote((n) => (n?.eventId === note.eventId ? null : n))} />}
    </>
  );
}
