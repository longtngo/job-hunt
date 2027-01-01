import { useContext, useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { plural, type ReviewDraft } from '@jh/shared';
import { useApplyEnabled, useGeneralResume, useJobResume, useJobResumeAct } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { unsay } from '@/lib/messages';
import { ApprovedView, BOX, DeleteResume, DownloadResume } from './ApprovedView';
import { Cannot } from './Cannot';
import { DraftDocument, isChecked, quiet } from './DraftDocument';
import { useKeepApproved } from './job-source';
import { ACT } from './LineEditor';
import { OpenJobReview } from './open-review';
import { SentOther, SentView } from './SentView';
import { applyOwn, applySays } from './status';
import { newsId } from './useResumeNews';

/** "4 changes, 1 by you, 2 of 5 checked": the draft as the window's list counts it, the person's own apart. */
export function counted({ changes }: ReviewDraft): string {
  const shown = changes.filter((c) => !quiet(c));
  const live = shown.filter((c) => c.status === 'new');
  const mine = live.filter((c) => c.text !== c.ai).length;
  const undone = shown.length - live.length;
  const checked = live.filter(isChecked).length;
  return [plural(live.length - mine, 'change'), mine && `${mine} by you`, undone && `${undone} undone`, checked && (checked === live.length ? 'all checked' : `${checked} of ${live.length} checked`)].filter(Boolean).join(', ');
}

const STEPS = ['Read the job post', 'Picked your facts', "Writing in the post's words", 'Checking numbers and dates'];
const spin = <span aria-hidden className="inline-block size-4 flex-none animate-spin rounded-full border-2 border-current border-t-transparent" />;

/** A job's resume by its state (backlog 248): the job's Resume tab, and with `page` the body of its page on the Resumes tab.
 * `sent`: opened to see what was sent, whichever resume that was. */
export function JobResumeTab({ jobId, page, sent = false }: { jobId: number; page?: boolean; sent?: boolean }) {
  const [seeSent, setSeeSent] = useState(sent);
  const read = useJobResume(jobId);
  const general = useGeneralResume(true);
  const make = useJobResumeAct(jobId, 'make');
  const stop = useJobResumeAct(jobId, 'stop');
  const { keep, keepApproved } = useKeepApproved(jobId);
  const open = useContext(OpenJobReview);
  // Its "ready" message is old news once this is on screen.
  useEffect(() => { unsay(newsId(jobId)); }, [jobId, read.data?.state]);

  const view = read.data;
  const applyOn = useApplyEnabled();
  // A refused press is about the view it was made on.
  const stamp = [view?.state, view?.error, view?.review?.updatedAt, view?.approved?.at].join('|');
  useEffect(() => { make.reset(); stop.reset(); keep.reset(); }, [stamp]);
  if (!view && read.isError) return <div className="grid justify-items-start gap-2"><p role="alert">Could not load this resume.</p><Button variant="outline" className={ACT} onClick={() => { void read.refetch(); }}>Try again</Button></div>;
  if (!view || general.isPending) return <Skeleton className="h-32 w-full" />;
  // Which resume goes out while this job has none of its own.
  const own = applyOwn(general.data, applyOn);
  const goes = (verb: string) => own && <p>{applySays(own, verb)}</p>;
  const failed = [make, stop, keep].map((m) => m.error && <p key={m.error.message} role="alert" className="text-destructive">{m.error.message}</p>);
  const cannot = view.cannot && <Cannot cannot={view.cannot} />;
  const start = (label: string) => <Button className={ACT} disabled={!!view.cannot || make.isPending} onClick={() => make.mutate()}>{label}</Button>;
  const { draft } = view.review ?? {};
  if (view.sent && (view.state === 'sent' || seeSent)) {
    return <div data-resume-of={jobId} className="grid gap-3"><SentView page={page} jobId={jobId} company={view.company} sent={view.sent} onBack={view.state === 'sent' ? undefined : () => setSeeSent(false)} /></div>;
  }

  return (
    <div data-resume-of={jobId} className="grid gap-3">
      {view.sent && <SentOther sent={view.sent} onSee={() => setSeeSent(true)} />}
      {view.state === 'none' && (
        <>
          <div className={BOX}>
            <h3 className="font-semibold">No optimized resume for this job</h3>
            {goes('Apply for me sends')}
            {cannot}
            {start('Create resume')}
          </div>
          <p className="text-muted-foreground">It takes about a minute. You check it first.</p>
        </>
      )}
      {view.state === 'making' && (
        <div className={BOX}>
          <h3 role="status" className="flex items-center gap-2 font-semibold">{spin}Making your resume</h3>
          <ul aria-label="Steps" className="grid gap-1">
            {STEPS.map((step, n) => (
              <li key={step} className={n > 2 ? 'flex items-center gap-2 text-muted-foreground' : 'flex items-center gap-2'}>
                {n < 2 ? <Check aria-hidden className="size-4 flex-none text-hi" /> : n === 2 ? spin : <span aria-hidden className="size-4 flex-none" />}
                {step}{n < 2 && <span className="sr-only">, done</span>}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">You can leave this page.</p>
          <Button variant="outline" className={ACT} disabled={stop.isPending} onClick={() => stop.mutate()}>Stop</Button>
        </div>
      )}
      {view.state === 'failed' && (
        <div className={BOX}>
          <h3 className="font-semibold">The resume was not made</h3>
          <p>{view.error}</p>
          {goes('Apply for me uses')}
          {cannot}
          {/* A draft that cannot be read is only got past by deleting it: Try again is refused. */}
          {!view.unreadable && start('Try again')}
          {view.unreadable && view.approved && <p>This also deletes your approved version.</p>}
          <DeleteResume jobId={jobId} />
        </div>
      )}
      {view.state === 'draft' && (page && !view.approved ? (
        <>
          {cannot}
          <div className="flex flex-wrap items-center gap-2">
            <Button className={ACT} onClick={() => open(jobId)}>Review resume</Button>
            {view.review && <DownloadResume jobId={jobId} of="draft" />}
            <DeleteResume jobId={jobId} />
          </div>
          {view.review && draft && (
            <div className="rounded-lg bg-muted p-2">
              <DraftDocument contact={view.review.contact} doc={view.review.doc!} ids={view.review.ids} draft={{ ...draft, changes: [] }} locked={{ gaps: [] }} onPick={() => undefined} onCheck={() => undefined} card={() => null} />
            </div>
          )}
        </>
      ) : (
        <div className={BOX}>
          <h3 className="font-semibold">Your resume is ready to review</h3>
          {draft && <p>{counted(draft)}. {view.approved ? 'Your approved version stays until then.' : 'You approve it, then you can download it.'}</p>}
          {cannot}
          <Button className={ACT} onClick={() => open(jobId)}>Review resume</Button>
          {view.approved && <Button variant="outline" className={ACT} disabled={keep.isPending} onClick={() => { void keepApproved().catch(() => undefined); }}>Keep the approved version</Button>}
        </div>
      ))}
      {failed}
      {view.approved && (view.state === 'approved' || view.state === 'draft') && <ApprovedView view={view} own={own} newer={view.state === 'draft'} />}
    </div>
  );
}
