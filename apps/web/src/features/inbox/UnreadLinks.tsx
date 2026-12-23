import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronLeftIcon } from 'lucide-react';
import { copy, type JobSummary } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useLostSave, usePatchJob, useRun, useSetSource, useSetSourceFile } from '@/api/hooks';
import { jobInSentence, linkLabel } from '@/lib/format';
import { focusAfterUndo } from '@/lib/return-focus';

// Text typed for a link, in memory per query client: it waits with its link through Archive and Undo, until it is used or cancelled.
const typed = new WeakMap<QueryClient, Map<number, string>>();
const H = 'h-9 max-[839px]:h-11';

function PasteForm({ job: j, onClose }: { job: JobSummary; onClose: () => void }) {
  const qc = useQueryClient();
  const drafts = typed.get(qc) ?? typed.set(qc, new Map()).get(qc)!;
  const [text, setText] = useState(() => drafts.get(j.id) ?? '');
  const id = useId();
  const source = useSetSource();
  const file = useSetSourceFile();
  const track = useLostSave();
  const pick = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);
  const busy = source.isPending || file.isPending;
  const refused = source.error ?? file.error;
  // Failing once this form is gone, only a toast can say so.
  const send = (p: Promise<unknown>) => {
    const t = track(`source-${j.id}`, copy.lost.source(jobInSentence(j)));
    void p.then(() => drafts.delete(j.id), t.failed);
  };
  return (
    <form className="mt-2 grid w-full gap-1.5 rounded-lg border p-3" onSubmit={(e) => { e.preventDefault(); file.reset(); send(source.mutateAsync({ id: j.id, text })); }}>
      <p className="text-muted-foreground">The app reads, researches and scores the job from what you give it.</p>
      <Label htmlFor={id}>Text of the job post</Label>
      <Textarea ref={box} id={id} rows={6} className="min-h-32 max-[839px]:text-base" aria-describedby={refused ? `${id}-e` : undefined} placeholder="Title, company, place and the full description" value={text}
        onChange={(e) => { setText(e.target.value); drafts.set(j.id, e.target.value); }} />
      <div className="grid justify-items-start gap-1">
        <span className="text-muted-foreground">or</span>
        <b className="font-semibold">A PDF of the post</b>
        <span className="text-muted-foreground">In your browser, press Print, then Save as PDF.</span>
        <Button type="button" variant="outline" className={H} disabled={busy} onClick={() => pick.current?.click()}>{file.isPending ? 'Reading the PDF…' : 'Choose a PDF'}</Button>
        <input ref={pick} type="file" hidden tabIndex={-1} aria-label="PDF of the job post" accept=".pdf,application/pdf" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { source.reset(); send(file.mutateAsync({ id: j.id, file: f })); } }} />
      </div>
      {refused && <p id={`${id}-e`} role="alert" className="text-lo">{refused.message}</p>}
      <div className="flex gap-2">
        <Button type="submit" className={H} disabled={busy || !text.trim()}>Read it</Button>
        <Button type="button" variant="outline" className={H} onClick={() => { drafts.delete(j.id); onClose(); }}>Cancel</Button>
      </div>
    </form>
  );
}

/** The links that could not be read, each with its ways out. */
export function UnreadLinks({ jobs, onOpen, onBack }: { jobs: JobSummary[]; onOpen: (id: number) => void; onBack: () => void }) {
  const run = useRun();
  const patch = usePatchJob();
  const [pasting, setPasting] = useState<number | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const archive = (list: JobSummary[]) => {
    void Promise.allSettled(list.map((j) => patch.mutateAsync({ id: j.id, archived: true }).then(() => j))).then((done) => {
      const gone = done.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])); // a refusal toasts from the MutationCache
      if (!gone.length) return;
      toast(gone.length === 1 ? `Archived ${linkLabel(gone[0].url) || jobInSentence(gone[0])}.` : `Archived ${gone.length} links.`, {
        duration: 6000,
        action: { label: 'Undo', onClick: () => focusAfterUndo(`article[data-job-id="${gone[0].id}"]`, Promise.all(gone.map((j) => patch.mutateAsync({ id: j.id, archived: false })))) },
      });
    });
  };
  return (
    <section aria-labelledby="inbox-unread" data-focus-group className="px-4 py-3">
      <Button variant="ghost" className={`-ml-2.5 ${H}`} onClick={onBack}><ChevronLeftIcon />Inbox</Button>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="inbox-unread" data-focus-home tabIndex={-1} ref={(h) => { if (h && !h.dataset.shown) { h.dataset.shown = 'true'; h.focus(); } }} className="min-w-0 flex-1 basis-40 text-xl font-semibold outline-none">Links that could not be read</h2>
        {jobs.length > 1 && <Button variant="outline" className={H} disabled={patch.isPending} onClick={() => archive(jobs)}>Archive all {jobs.length}</Button>}
      </div>
      <p className="mt-1 text-muted-foreground">{jobs.length ? 'Try the link again, give the app the text or a PDF, or archive it.' : 'No links are left.'}</p>
      {jobs.map((j) => {
        const label = j.url ? linkLabel(j.url) : jobInSentence(j);
        return (
          <article key={j.id} data-job-id={j.id} tabIndex={-1} className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-3 outline-none">
            <div className="min-w-0 flex-1 basis-56">
              {j.url ? <a href={j.url} target="_blank" rel="noopener noreferrer" className="inline-block py-1 break-all text-primary underline underline-offset-4 max-[839px]:py-3">{label}</a> : <p>{label}</p>}
              <p className="wrap-anywhere text-muted-foreground">{j.error?.message}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {j.error && j.error.kind !== 'site_blocked' && <Button variant="outline" className={H} disabled={run.isPending} aria-label={`Try again: ${label}`} onClick={() => run.mutate({ id: j.id, kind: j.error!.run })}>Try again</Button>}
              <Button variant="outline" className={H} aria-expanded={pasting === j.id} aria-label={`Paste text or PDF for ${label}`} onClick={(e) => { opener.current = e.currentTarget; setPasting(pasting === j.id ? null : j.id); }}>Paste text or PDF</Button>
              <Button variant="outline" className={H} aria-label={`Open ${label}`} onClick={() => onOpen(j.id)}>Open</Button>
              <Button variant="outline" className={H} aria-label={`Archive ${label}`} onClick={(e) => { if (e.detail < 2) archive([j]); }}>Archive</Button>
            </div>
            {pasting === j.id && <PasteForm job={j} onClose={() => { setPasting(null); opener.current?.focus(); }} />}
          </article>
        );
      })}
    </section>
  );
}
