import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from '@/lib/messages';
import { ChevronLeftIcon } from 'lucide-react';
import { copy, type JobSummary, type PipelineKind } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { stillSo, useLostSave, usePatchJob, useRun, useSetSource, useSetSourceFile } from '@/api/hooks';
import { jobInSentence, linkLabel } from '@/lib/format';
import { focusAfterUndo } from '@/lib/return-focus';
import { retriesOf, sayWhenRead } from './read-watch';
import { useKeptFocus } from './use-kept-focus';

// Text typed for a link, in memory per query client: it waits with its link through Archive and Undo, until it is used or cancelled.
const typed = new WeakMap<QueryClient, Map<number, string>>();
const H = 'h-9 max-[839px]:h-11 [@media(height<480px)]:h-11';

function PasteForm({ job: j, onClose, onSent, asked }: { job: JobSummary; onClose: () => void; onSent: () => void; /** True once, when the user's press opened this form. */ asked: () => boolean }) {
  const qc = useQueryClient();
  const drafts = typed.get(qc) ?? typed.set(qc, new Map()).get(qc)!;
  const [text, setText] = useState(() => drafts.get(j.id) ?? '');
  const id = useId();
  const source = useSetSource();
  const file = useSetSourceFile();
  const track = useLostSave();
  const pick = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  // Only the press takes the keyboard: a link that left and came back by a poll or an Undo must not.
  useEffect(() => { if (asked()) box.current?.focus(); }, []);
  const busy = source.isPending || file.isPending;
  const refused = source.error ?? file.error;
  // Failing once this form is gone, only a toast can say so.
  const send = (p: Promise<unknown>) => {
    const t = track(`source-${j.id}`, copy.lost.source(jobInSentence(j)));
    void p.then(() => { drafts.delete(j.id); onSent(); }, t.failed);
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

/** The links that could not be read, each with its ways out. `jobs`: every job, since one being read again stays here until it is read. */
export function UnreadLinks({ jobs: all, unread, onOpen, onBack }: { jobs: JobSummary[]; unread: JobSummary[]; onOpen: (id: number) => void; /** None beside the list, which is the way out there. */ onBack?: () => void }) {
  const qc = useQueryClient();
  const tried = retriesOf(qc);
  const jobs = all.filter((j) => unread.includes(j) || (j.progress && tried.get(j.id) === 'reading'));
  const asked = useRef<number | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Read again before a reload: the list no longer holds it, and it may yet come back.
  const elsewhere = all.filter((j) => j.status === 'initialized' && j.progress && !j.byHand && !jobs.includes(j)).length;
  const run = useRun();
  const again = (j: JobSummary, kind: PipelineKind, label: string) => {
    void run.mutateAsync({ id: j.id, kind }).then(() => {
      tried.set(j.id, 'reading');
      sayWhenRead(qc, j.id, label, onOpen, () => tried.set(j.id, 'tried'));
    }, () => undefined); // the MutationCache toasts a refusal
  };
  const patch = usePatchJob();
  const putBack = usePatchJob({ silent: true }); // a refused Undo is said by the message itself
  const [pasting, setPasting] = useState<number | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const archived = useRef(-Infinity);
  const archive = (list: JobSummary[]) => {
    void Promise.allSettled(list.map((j) => patch.mutateAsync({ id: j.id, archived: true }).then(() => j))).then((done) => {
      const gone = done.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])); // a refusal toasts from the MutationCache
      if (!gone.length) return;
      const said = gone.length === 1 ? `The link ${linkLabel(gone[0].url) || jobInSentence(gone[0])} is back.` : `${gone.length} links are back.`;
      toast(gone.length === 1 ? `Archived ${linkLabel(gone[0].url) || jobInSentence(gone[0])}.` : `Archived ${gone.length} links.`, { undo: { said, failed: "Couldn't undo the archiving.", run: () => {
        const back = Promise.all(gone.map((j) => stillSo(j.id, (now) => now.archived).then(() => putBack.mutateAsync({ id: j.id, archived: false }))));
        focusAfterUndo(`article[data-job-id="${gone[0].id}"]`, back);
        return back;
      } } });
    });
  };
  return (
    <section aria-labelledby="inbox-unread" data-focus-group className="px-4 py-3">
      {onBack && <Button data-free="" variant="ghost" className={`-ml-2.5 ${H}`} onClick={onBack}><ChevronLeftIcon />Inbox</Button>}
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="inbox-unread" data-focus-home tabIndex={-1} ref={(h) => { heading.current = h; if (h && !h.dataset.shown) { h.dataset.shown = 'true'; h.focus(); } }} className="min-w-0 flex-1 basis-40 text-xl font-semibold outline-none">Links that could not be read</h2>
        {jobs.length > 1 && <Button variant="outline" className={H} disabled={patch.isPending} onClick={() => { heading.current?.focus(); archive(jobs); }}>Archive all {jobs.length}</Button>}
      </div>
      <p className="mt-1 text-muted-foreground">{jobs.length ? 'Try the link again, give the app the text or a PDF, or archive it.' : elsewhere ? `Reading ${elsewhere === 1 ? '1 link' : `${elsewhere} links`}.` : 'No links are left.'}</p>
      {jobs.map((j) => {
        const label = j.url ? linkLabel(j.url) : jobInSentence(j);
        const reading = !!j.progress;
        return (
          <article key={j.id} data-job-id={j.id} tabIndex={-1} className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-3 outline-none">
            <div className="min-w-0 flex-1 basis-56">
              {j.url ? <a href={j.url} target="_blank" rel="noopener noreferrer" className="inline-block py-1 break-all text-primary underline underline-offset-4 max-[839px]:py-3">{label}</a> : <p>{label}</p>}
              <p className="wrap-anywhere text-muted-foreground" role={reading ? 'status' : undefined}>
                {reading ? `Reading it again, step ${j.progress!.at ?? j.progress!.step} of ${j.progress!.of ?? 4}` : `${tried.get(j.id) === 'tried' ? 'Tried again just now. ' : ''}${j.error?.message ?? ''}`}
              </p>
            </div>
            {!reading && <div className="flex flex-wrap gap-2">
              {j.error && j.error.kind !== 'site_blocked' && <Button variant="outline" className={H} disabled={run.isPending} aria-label={`Try again: ${label}`} onClick={() => again(j, j.error!.run, label)}>Try again</Button>}
              <Button variant="outline" className={H} aria-expanded={pasting === j.id} aria-label={`Paste text or PDF for ${label}`} onClick={(e) => { opener.current = e.currentTarget; asked.current = j.id; setPasting(pasting === j.id ? null : j.id); }}>Paste text or PDF</Button>
              <Button data-free="" variant="outline" className={H} aria-label={`Open ${label}`} onClick={() => onOpen(j.id)}>Open</Button>
              <Button variant="outline" className={H} aria-label={`Archive ${label}`} onClick={() => {
                const now = performance.now();
                if (now - archived.current < 350) return; // the second press of a double lands on the next link's button
                archived.current = now;
                archive([j]);
              }}>Archive</Button>
            </div>}
            {pasting === j.id && !reading && <PasteForm job={j} onClose={() => { setPasting(null); opener.current?.focus(); }}
              asked={() => { const yes = asked.current === j.id; asked.current = null; return yes; }}
              onSent={() => {
                setPasting(null);
                toast('Reading it now. The job shows up in To decide.');
                sayWhenRead(qc, j.id, label, onOpen);
              }} />}
          </article>
        );
      })}
    </section>
  );
}

/** The same page in the job's place (beside the list, or a phone's page), where no list holds its focus for it. */
export function UnreadSide(p: Parameters<typeof UnreadLinks>[0]) {
  const kept = useKeptFocus();
  return <div {...kept} className="h-full min-h-0 overflow-y-auto [&_[data-variant=outline]:not(:hover):not([aria-expanded=true])]:bg-card"><div className="mx-auto max-w-[760px]"><UnreadLinks {...p} /></div></div>;
}
