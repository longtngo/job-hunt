import type { Ref } from 'react';
import { ChevronLeftIcon } from 'lucide-react';
import type { JobResumeRow } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { JobResumeTab } from './JobResumeTab';
import { named } from './status';

/** One job's resume on the Resumes tab. `onBack`: given on a phone, where this is a page. */
export function JobResumePage({ row, titleRef, onOpenJob, onBack }: { row: JobResumeRow; titleRef?: Ref<HTMLHeadingElement>; onOpenJob: (jobId: number) => void; onBack?: () => void }) {
  const company = named(row.company);
  return (
    <section aria-label={`Resume for ${company || row.title}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {onBack && <div className="flex-none border-b px-1 py-1"><Button variant="ghost" className="h-11" onClick={onBack}><ChevronLeftIcon aria-hidden />Resumes</Button></div>}
      <div className="flex flex-none flex-wrap items-center gap-2 border-b px-4 py-2">
        <div className="min-w-32 flex-1 wrap-anywhere">
          <h2 ref={titleRef} tabIndex={-1} data-focus-home className="text-base font-semibold outline-none">{company || row.title}</h2>
          {company && <p className="text-sm text-muted-foreground">{row.title}</p>}
        </div>
        <Button variant="outline" className="compact:h-11" onClick={() => onOpenJob(row.jobId)}>Open job</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2 text-sm min-[840px]:p-4">
        <JobResumeTab key={row.jobId} jobId={row.jobId} page />
      </div>
    </section>
  );
}
