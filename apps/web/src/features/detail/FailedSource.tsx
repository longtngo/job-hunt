import { useId, useRef, useState } from 'react';
import { TriangleAlertIcon } from 'lucide-react';
import { inputRefused } from '@/api/client';
import { copy, type JobDetail } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useLostSave, useRun, useSetSource, useSetSourceFile } from '@/api/hooks';
import { jobInSentence } from '@/lib/format';
import { FailureTail } from './RunHistory';

/** The reason ends its own sentence so the advice after it reads as a second one; a raw error often has no full stop. */
const sentence = (m: string) => m.trimEnd().replace(/(?<![.!?])$/, '.');

// A failed read: the reason, then three ways out. The typed path and text stay when the server refuses them.
// Archive skips a double click's second click (detail 2): it lands on what the first put there, the next job's button or this one relabelled.
// `inline`: a failed re-read above the sections of a job past the Inbox, whose action row's menu holds Archive.
export function FailedSource({ job: j, onArchive, inline = false }: { job: JobDetail; onArchive: () => void; inline?: boolean }) {
  const [pdf, setPdf] = useState('');
  const [text, setText] = useState('');
  const setSource = useSetSource();
  const track = useLostSave();
  const run = useRun();
  const setFile = useSetSourceFile();
  const pick = useRef<HTMLInputElement>(null);
  // A chosen file is read at once; the server refuses anything that is not a PDF it can read.
  const readFile = (file: File) => {
    const t = track(`source-${j.id}`, copy.lost.source(jobInSentence(j)));
    setSource.reset();
    setFile.mutateAsync({ id: j.id, file }).catch(t.failed);
  };
  const path = pdf.trim();
  // A path wins over pasted text. Failing once this is gone (the panel closed, or the read moved on), only a toast can say so.
  const read = () => {
    const t = track(`source-${j.id}`, copy.lost.source(jobInSentence(j)));
    setFile.reset();
    setSource.mutateAsync({ id: j.id, ...(path ? { pdfPath: path } : { text }) }).catch(t.failed);
  };
  const err = j.error;
  const errId = useId();
  const pdfRefused = inputRefused(setSource.error) && setSource.error.message.startsWith("Couldn't read a PDF at that path"); // the one 400 that is about the path box
  const refused = setSource.error ?? setFile.error;
  const said = refused ? errId : undefined; // the refusal under both boxes: each points at it while it shows
  return (
    <div className={inline ? undefined : 'px-5 pb-6'}>
      {err && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-mid-soft px-3 py-2 text-sm">
          <TriangleAlertIcon aria-hidden className="size-4 shrink-0 text-mid" />
          <p className="min-w-0 flex-1 basis-40 wrap-anywhere"><b>Couldn't read the post. </b>{sentence(err.message)}</p>
          {err.kind !== 'site_blocked' && j.url !== '' && <Button variant="outline" className="ml-auto h-9 bg-background max-[839px]:h-11" disabled={run.isPending} onClick={() => run.mutate({ id: j.id, kind: 'read', fromLink: true })}>Try again</Button>}
        </div>
      )}
      <p className="mt-3 text-sm">Give the app the post another way and it will parse, research and score it from that.</p>
      {err?.kind === 'unknown' && <FailureTail id={j.id} run={err.run} />}
      <div className="mt-3 grid gap-1.5">
        <Label htmlFor="pdf-path">PDF file path</Label>
        <Input id="pdf-path" aria-invalid={pdfRefused || undefined} aria-describedby={said} value={pdf} placeholder="/home/you/Downloads/job-post.pdf" onChange={(e) => setPdf(e.target.value)} />
        <p className="text-xs text-muted-foreground">Save the posting as PDF from your browser (Print, Save as PDF), then paste its path.</p>
      </div>
      <div className="my-3 text-center text-xs text-muted-foreground">or</div>
      <div className="grid gap-1.5">
        <Label htmlFor="paste-text">Paste the job post text</Label>
        <Textarea id="paste-text" aria-describedby={said} rows={7} value={text} placeholder="Title, company, location and the full description" onChange={(e) => setText(e.target.value)} />
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">or</span>
          <Button variant="outline" className="h-9 max-[839px]:h-11" disabled={setFile.isPending || setSource.isPending} onClick={() => pick.current?.click()}>{setFile.isPending ? 'Reading the PDF…' : 'choose a PDF file'}</Button>
          <input ref={pick} type="file" hidden tabIndex={-1} aria-label="PDF of the job post" accept=".pdf,application/pdf" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) readFile(f); }} />
        </div>
      </div>
      {refused && <p id={errId} role="alert" className="mt-2 text-xs text-lo">{refused.message}</p>}
      <div className="mt-3 flex gap-1.5">
        <Button disabled={setSource.isPending || setFile.isPending || !(path || text.trim())} onClick={read}>Read it</Button>
        {!inline && <Button variant="ghost" onClick={(e) => { if (e.detail < 2) onArchive(); }}>{j.archived ? 'Restore' : 'Archive'}</Button>}
      </div>
    </div>
  );
}
