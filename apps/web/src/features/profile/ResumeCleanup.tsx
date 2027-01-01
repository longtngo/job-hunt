import { useState } from 'react';
import { CLEAN_DAYS, plural, type ResumeCleanup as View } from '@jh/shared';
import { usePurgeResumes, useResumeCleanup, useResumeDays } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Input } from '@/components/ui/input';
import { toast } from '@/lib/messages';
import { cn } from '@/lib/utils';
import { named } from '@/features/resumes/status';
import { BOX, CONTROL, SettingRow } from './SettingRow';

/** Days after Done until the files go: saved when the field is left, or with Enter. */
function Days({ saved }: { saved: number }) {
  const [typed, setTyped] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const set = useResumeDays();
  const save = () => {
    if (typed === null) return;
    const days = CLEAN_DAYS.safeParse(/^\d+$/.test(typed.trim()) ? Number(typed) : undefined);
    setBad(!days.success);
    if (!days.success) return;
    if (days.data === saved) return setTyped(null);
    set.mutate(days.data, { onSuccess: () => { setTyped(null); toast(`Files are cleaned up ${plural(days.data, 'day')} after Done.`); } });
  };
  const error = bad ? 'Enter a whole number from 1 to 3650.' : set.error && `Could not save: ${set.error.message}`;
  return (
    <SettingRow id="clean-days" label="Clean up files" hint="Days after a job is Done. The text stays." error={error} width="w-auto items-center gap-2">
      <Input id="clean-days" type="number" min={1} max={3650} readOnly={set.isPending} className={cn('w-24 bg-card text-right', CONTROL, BOX)} aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'clean-days-h clean-days-m' : 'clean-days-h'} value={typed ?? String(saved)} onChange={(e) => setTyped(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
      days
    </SettingRow>
  );
}

/** Purge now: says what goes, the sent ones by name, and asks for a second press. What it deletes is what stands here, or nothing. */
function Purge({ purge: { key, jobs }, onResumes }: { purge: View['purge']; onResumes?: () => void }) {
  const purge = usePurgeResumes();
  const sent = jobs.filter((j) => j.sent);
  return (
    <div className="grid gap-2 border-b py-2.5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <div className="min-w-0 flex-1 basis-40 wrap-anywhere">
          <h4 id="purge-now" className="font-normal">Purge now</h4>
          <p className="text-muted-foreground">
            {jobs.length
              ? <>Deletes {jobs.length === 1 ? '1 resume of a Done job' : `${jobs.length} resumes of Done jobs`}, and the text. This cannot be undone. {onResumes && <Button variant="link" className="h-auto p-0 compact:min-h-11" onClick={onResumes}>See them</Button>}</>
              : 'Nothing to purge.'}
          </p>
        </div>
        {/* A list that changed is another question: the first press does not count for it. */}
        {!!jobs.length && <ConfirmButton key={key} label={`Purge ${plural(jobs.length, 'resume')}`} confirmLabel="Purge for good?" size="default" className="compact:h-11" disabled={purge.isPending}
          onConfirm={() => purge.mutate(key, { onSuccess: () => toast(`${plural(jobs.length, 'resume')} purged.`) })} />}
      </div>
      {!!sent.length && (
        <div>
          <p id="purge-sent">{sent.length === jobs.length ? (sent.length === 1 ? 'It was sent:' : 'All were sent:') : `${sent.length} of them ${sent.length === 1 ? 'was' : 'were'} sent:`}</p>
          <ul aria-labelledby="purge-sent" tabIndex={sent.length > 8 ? 0 : undefined} className="max-h-40 list-disc overflow-y-auto pl-5 wrap-anywhere">
            {sent.map((j) => <li key={j.jobId}>{[named(j.company), j.title].filter(Boolean).join(', ') || `Job ${j.jobId}`}</li>)}
          </ul>
        </div>
      )}
      {purge.error && <p role="alert" className="text-destructive">{purge.error.message}</p>}
    </div>
  );
}

/** Under the Optimized resumes switch while it is on (backlog 251). */
export function ResumeCleanup({ onResumes }: { onResumes?: () => void }) {
  const read = useResumeCleanup();
  if (read.isError && !read.data) return <div className="grid justify-items-start gap-2 border-b py-2.5 text-sm"><p role="alert">Could not load the clean-up settings.</p><Button variant="outline" className="compact:h-11" onClick={() => { void read.refetch(); }}>Try again</Button></div>;
  if (!read.data) return null;
  return <><Days saved={read.data.days} /><Purge purge={read.data.purge} onResumes={onResumes} /></>;
}
