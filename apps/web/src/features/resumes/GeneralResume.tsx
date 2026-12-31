import { useRef, type Ref } from 'react';
import { Check, ChevronLeftIcon, Download } from 'lucide-react';
import { plural, working } from '@jh/shared';
import { useApproveResume, useCareer, useDownloadResume, useGeneralResume, useLostSave, useResumeView, useUploadResume } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { statusLine, WORK } from './status';

const alertLine = (text: string) => <p role="alert" className="flex-none border-b px-4 py-2 text-sm text-destructive">{text}</p>;

/** A state said in the middle of the page, with the one thing to press about it. */
export const message = (text: string, button?: { label: string; press: () => void }) => (
  <div className="m-auto grid max-w-md justify-items-center gap-3 px-5 py-10 text-center">
    <p className="text-sm wrap-anywhere">{text}</p>
    {button && <Button className="h-11" onClick={button.press}>{button.label}</Button>}
  </div>
);

/** The general resume: what applications get, the reading view and Approve. `onBack`: given on a phone, where this is a page. */
export function GeneralResume({ titleRef, onCareer, onProfile, onBack }: { titleRef?: Ref<HTMLHeadingElement>; onCareer: () => void; onProfile: () => void; onBack?: () => void }) {
  const compact = useCompact();
  const general = useGeneralResume(useCareer().data?.on === true);
  const v = general.data;
  const ready = v?.state === 'ready';
  const view = useResumeView(ready ? v.hash : null);
  const approve = useApproveResume();
  const download = useDownloadResume();
  const up = useUploadResume();
  const track = useLostSave();
  const file = useRef<HTMLInputElement>(null);

  const line = v ? statusLine(v) : null;
  // Nothing to approve while the approved copy is what the record says.
  const offer = ready && (!v.approvedAt || v.changed || v.looks);
  // Held until the draft it approves is on screen. A refusal reads the draft again, so what is shown is what there is.
  const approveButton = offer && (
    <Button className={cn(compact && 'h-11 shrink-0')} disabled={!view.data || approve.isPending} onClick={() => approve.mutate(v.hash!, { onError: () => { void general.refetch(); } })}>
      {approve.isPending ? 'Approving…' : <><Check />Approve</>}
    </Button>
  );
  const upload = (f: File) => up.mutateAsync(f).catch(track('resume-upload', "Couldn't upload your resume. Nothing was changed.").failed);

  let body: React.ReactNode;
  if (!v) body = general.isError ? message('Could not load your resume.', { label: 'Try again', press: () => { void general.refetch(); } }) : <div className="p-4"><Skeleton className="h-60 w-full" /></div>;
  else if (working(v.state)) body = (
    <div role="status" className="m-auto flex items-center gap-2 px-5 py-10 text-sm">
      <span aria-hidden className="inline-block size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />{WORK[v.state]}
    </div>
  );
  else if (!ready) body = message(v.reason ?? 'Could not make your resume.', v.action === 'career' ? { label: v.state === 'not-read' ? 'Read my resume' : 'Open My career', press: onCareer } : v.action === 'profile' ? { label: 'Open Application answers', press: onProfile } : { label: 'Try again', press: () => { void general.refetch(); } });
  else if (view.data) body = (
    <>
      {/* An empty sandbox: the resume's text is the person's own, and it runs no script and has no origin here. */}
      <iframe sandbox="" srcDoc={view.data.html} title="General resume" className="min-h-40 w-full max-w-204 flex-1 self-center border bg-white p-2 min-[840px]:p-10" />
      {v.check && <p className="pt-2 text-center text-sm text-muted-foreground">{plural(v.check.pages, 'page')}. It may run longer than your uploaded file.</p>}
    </>
  );
  else body = view.isError ? message('Could not show your resume.', { label: 'Try again', press: () => { void general.refetch(); void view.refetch(); } }) : <Skeleton className="h-full min-h-60 w-full" />;

  return (
    <section aria-label="General resume" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {onBack && <div className="flex-none border-b px-1 py-1"><Button variant="ghost" className="h-11" onClick={onBack}><ChevronLeftIcon aria-hidden />Resumes</Button></div>}
      <div className="flex flex-none flex-wrap items-center gap-2 border-b px-4 py-2">
        <h2 ref={titleRef} tabIndex={-1} data-focus-home className="min-w-0 flex-1 truncate text-base font-semibold outline-none">General resume</h2>
        {!compact && approveButton}
        {ready && (
          <Button variant="outline" size={compact ? 'icon' : 'default'} className={cn(compact && 'size-11')} aria-label="Download" title="Download" disabled={download.isPending} onClick={() => download.mutate()}>
            <Download />{!compact && 'Download'}
          </Button>
        )}
        <Button variant="outline" className={cn(compact && 'h-11')} disabled={up.isPending || approve.isPending} onClick={() => file.current?.click()}>{up.isPending ? 'Uploading…' : 'Replace'}</Button>
        <input ref={file} type="file" className="sr-only" tabIndex={-1} aria-label="Resume file" accept=".pdf,.docx" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ''; }} />
      </div>
      {line && (
        <div data-status className={cn('flex flex-none items-center gap-2 border-b px-4 py-2 text-sm', v!.approvedAt && !v!.changed && !v!.looks ? 'bg-hi-soft' : 'bg-muted')}>
          <p role="status" className="min-w-0 flex-1 wrap-anywhere">{line}</p>
          {compact && approveButton}
        </div>
      )}
      {approve.error && alertLine(approve.error.message)}
      {up.error && alertLine(up.error.message)}
      <div className="flex min-h-0 flex-1 flex-col overflow-auto bg-muted p-2 min-[840px]:p-4">{body}</div>
    </section>
  );
}
