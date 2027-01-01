import { useContext, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { kindOf, type Gap, type JobResumeView, type ResumeDoc, type WordingChange, type WordingDraft, type WordingView } from '@jh/shared';
import { type As, downloadJobResume, useDeleteJobResume, useJobResumeAct } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { toast } from '@/lib/messages';
import { useCompact } from '@/lib/use-compact';
import { Cannot } from './Cannot';
import { DownloadMenu } from './DownloadMenu';
import { DraftDocument } from './DraftDocument';
import { ACT } from './LineEditor';
import { OpenJobReview } from './open-review';
import { applySays, type Own } from './status';
import { LineSheet, OldWords } from './WordingCard';

export const BOX = 'grid justify-items-start gap-2 rounded-xl border px-3.5 py-3 wrap-anywhere';

/** What a marked line was, and why it changed: read, not acted on. */
function Was({ change: c }: { change: WordingChange }) {
  return (
    <div className="grid gap-2 wrap-anywhere">
      <p className="font-semibold">{kindOf(c)}</p>
      <OldWords change={c} />
      <p className="text-muted-foreground">{c.reason || 'You changed this.'}</p>
    </div>
  );
}

/** The clean-up took the file; the words are here. */
export const Cleaned = () => <p className={BOX}>Files cleaned up. Download makes them again.</p>;

/** Deletes the job's resume, after a second press. `sent`: also the copy that went out. */
export function DeleteResume({ jobId, sent, label = 'Delete resume' }: { jobId: number; sent?: boolean; label?: string }) {
  const del = useDeleteJobResume(jobId, sent);
  return (
    <>
      <ConfirmButton label={label} confirmLabel="Delete?" size="default" className={ACT} disabled={del.isPending} onConfirm={() => { void del.mutateAsync().then(() => toast('Resume deleted.'), () => undefined); }} />
      {del.error && <p role="alert" className="basis-full text-destructive">{del.error.message}</p>}
    </>
  );
}

/** Downloads the job's stored copy or its draft. */
export function DownloadResume({ jobId, of }: { jobId: number; of: 'draft' | 'approved' }) {
  const download = useMutation({ mutationFn: (as: As) => downloadJobResume(jobId, of, as) });
  return <DownloadMenu className={ACT} disabled={download.isPending} onPick={download.mutate} />;
}

export type Show = 'final' | 'changes';
/** Final or Changes, for a copy made for a job. */
export function ShowSwitch({ show, onShow }: { show: Show; onShow: (show: Show) => void }) {
  return (
    <div role="group" aria-label="Show" className="flex gap-0.5 rounded-lg bg-muted p-0.5">
      {([['Final', 'final'], ['Changes', 'changes']] as const).map(([label, v]) => (
        <Button key={v} variant="ghost" aria-pressed={show === v} className="h-auto min-h-8 py-1 text-muted-foreground aria-pressed:bg-card aria-pressed:font-semibold aria-pressed:text-foreground aria-pressed:ring-2 aria-pressed:ring-primary compact:min-h-11" onClick={() => onShow(v)}>{label}</Button>
      ))}
    </div>
  );
}

/** A stored copy, read only. What cannot be read is null: nothing is drawn from half of it. */
export function StoredCopy({ copy: { doc, contact, draft, ids, gaps }, changes }: { copy: { doc: ResumeDoc | null; contact: WordingView['contact']; draft: WordingDraft | null; ids: Record<string, string>; gaps: Gap[] }; changes: boolean }) {
  const compact = useCompact();
  const [picked, setPicked] = useState<string | null>(null);
  const sheet = draft?.changes.find((c) => c.id === picked);
  return (
    <>
      {changes && !(doc && draft && contact) ? <p>The changes cannot be shown.</p>
        : doc && contact && (
          <div className="rounded-lg bg-muted p-2">
            <DraftDocument contact={contact} doc={doc} ids={ids} draft={changes ? draft! : { terms: [], changes: [], missing: [], jobs: 0, removed: 0 }}
              locked={{ gaps: changes ? gaps : [] }} onPick={setPicked} onCheck={() => undefined} card={(c) => <Was change={c} />} />
          </div>
        )}
      <LineSheet open={compact && !!sheet} onClose={() => setPicked(null)}>{sheet && <div className="text-sm"><Was change={sheet} /></div>}</LineSheet>
    </>
  );
}

/** The approved copy of a job's resume (backlog 248): as it reads, or with its changes. `newer`: a draft waits over it. */
export function ApprovedView({ view, own, newer }: { view: JobResumeView; own: Own; newer: boolean }) {
  const approved = view.approved!;
  const { jobId } = view;
  const { outdated } = approved;
  const open = useContext(OpenJobReview);
  const reopen = useJobResumeAct(jobId, 'reopen');
  const [show, setShow] = useState<Show>('final');
  // Edit and Update are one thing: the approved draft again, on today's record. The window opens once it is there.
  const edit = () => { void reopen.mutateAsync().then(() => open(jobId), () => undefined); };
  return (
    <div className="grid gap-3">
      {newer && <p className={BOX}>This is your approved version. A newer draft waits for review.</p>}
      {!newer && outdated && (
        <div className={`${BOX} border-mid bg-mid-soft`}>
          <h3 className="font-semibold">Out of date: {outdated.what}</h3>
          {/* Serious: a head, a figure or the contact. Else only wording. */}
          <p>This version has the old {outdated.serious ? 'details' : 'words'}.</p>
          <Button className={ACT} disabled={reopen.isPending} onClick={edit}>Update resume</Button>
        </div>
      )}
      {approved.cleaned && <Cleaned />}
      {!newer && view.cannot && <Cannot cannot={view.cannot} className={BOX} />}
      <div className="flex flex-wrap items-center gap-2 compact:flex-col compact:items-start">
        {newer ? null : outdated ? <h3 className="font-semibold">Your approved version</h3> : (
          <>
            <span className="inline-flex items-center gap-1 rounded-full bg-hi-soft px-2.5 py-0.5 text-xs font-semibold text-hi"><Check aria-hidden className="size-3.5" />Approved</span>
            <span className="text-muted-foreground">{['Fill the form attaches it.', applySays(own, 'Apply for me still sends')].filter(Boolean).join(' ')}</span>
          </>
        )}
        <span className="flex-1 compact:hidden" />
        <ShowSwitch show={show} onShow={setShow} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <DownloadResume jobId={jobId} of="approved" />
        {!newer && !outdated && <Button variant="outline" className={ACT} disabled={reopen.isPending} onClick={edit}>Edit</Button>}
        <DeleteResume jobId={jobId} />
      </div>
      {reopen.error && <p role="alert" className="text-destructive">{reopen.error.message}</p>}
      <StoredCopy copy={approved} changes={show === 'changes'} />
    </div>
  );
}
