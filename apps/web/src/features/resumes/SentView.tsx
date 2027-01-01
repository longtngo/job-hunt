import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ChevronLeftIcon, Download, Lock } from 'lucide-react';
import type { JobResumeView } from '@jh/shared';
import { type As, downloadSentResume } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { dayOrToday } from '@/lib/format';
import { BOX, Cleaned, DeleteResume, ShowSwitch, StoredCopy, type Show } from './ApprovedView';
import { DownloadMenu } from './DownloadMenu';
import { ACT } from './LineEditor';
import { named } from './status';

type Sent = NonNullable<JobResumeView['sent']>;
const WHAT = { job: 'the resume made for this job', general: 'your general resume', uploaded: 'your uploaded resume' };

/** What the employer has (backlog 249): read and downloaded, never changed. `onBack`: to the job's own resume, which was not the one sent.
 * `page`: on the Resumes page, where the job's own can be deleted. */
export function SentView({ jobId, company, sent, onBack, page }: { page?: boolean; jobId: number; company: string; sent: Sent; onBack?: () => void }) {
  const [show, setShow] = useState<Show>('final');
  const download = useMutation({ mutationFn: (as: As) => downloadSentResume(jobId, sent, as) });
  const own = sent.source === 'job';
  return (
    <section aria-label="What you sent" className="grid gap-3">
      {onBack && <Button variant="ghost" className={`${ACT} justify-self-start`} onClick={onBack}><ChevronLeftIcon aria-hidden />Back to this job&apos;s resume</Button>}
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold"><Lock aria-hidden className="size-3.5" />Sent {dayOrToday(sent.at)}</span>
        <span className="min-w-0 text-muted-foreground wrap-anywhere">{own ? `What ${named(company) || 'the employer'} has. It cannot be changed.` : `${sent.name}, ${WHAT[sent.source]} as it was then.`}</span>
        <span className="flex-1 compact:hidden" />
        {own && <ShowSwitch show={show} onShow={setShow} />}
        {/* Word is made of the words: an uploaded file has none kept apart. */}
        {sent.copy ? <DownloadMenu className={ACT} disabled={download.isPending} onPick={download.mutate} />
          : <Button variant="outline" className={ACT} disabled={download.isPending} onClick={() => download.mutate('pdf')}><Download aria-hidden />Download</Button>}
        {/* The job's own went out too, maybe before the one shown. */}
        {page && !onBack && <DeleteResume jobId={jobId} sent label={own ? undefined : "Delete this job's resume"} />}
      </div>
      {sent.cleaned && <Cleaned />}
      {sent.copy ? <StoredCopy copy={sent.copy} changes={own && show === 'changes'} /> : <p>Download it to read it.</p>}
    </section>
  );
}

/** Another resume than the job's own went out: said above whatever the job's own is at. */
export function SentOther({ sent, onSee }: { sent: Sent; onSee: () => void }) {
  return (
    <div className={BOX}>
      <h3 className="font-semibold">You sent {WHAT[sent.source]}, {dayOrToday(sent.at)}</h3>
      <Button variant="outline" className={ACT} onClick={onSee}>See what you sent</Button>
    </div>
  );
}
