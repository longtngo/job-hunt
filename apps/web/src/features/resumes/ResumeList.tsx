import type { ReactNode } from 'react';
import type { JobResumeRow } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { dayOrToday } from '@/lib/format';
import { fold } from '@/lib/match';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { named } from './status';

/** Waiting for the person: a draft, or an approved copy the record has moved past. */
export const toReview = (r: JobResumeRow) => r.state === 'draft' || (r.state === 'approved' && !!r.outdated);
/** What the page lists, by group; a run under way or one that failed is on its job's tab. */
const GROUPS = [['To review', toReview], ['Approved', (r: JobResumeRow) => r.state === 'approved' && !r.outdated], ['Sent', (r: JobResumeRow) => r.state === 'sent']] as const;
export const listed = (rows: JobResumeRow[]) => rows.filter((r) => GROUPS.some(([, has]) => has(r)));

const chip = (text: string, tone: string) => <span className={cn('flex-none rounded-full px-2 py-px text-xs font-semibold whitespace-nowrap', tone)}>{text}</span>;
const chipOf = (r: JobResumeRow) => (r.state === 'sent' ? chip('Sent', 'bg-muted text-muted-foreground') : r.state === 'draft' ? chip('To review', 'bg-mid-soft text-mid') : r.outdated ? chip('Out of date', 'bg-mid-soft text-mid') : chip('Approved', 'bg-hi-soft text-hi'));

/** The Resumes tab's list: the general resume (`general`), then each job's by group. `picked`: the row open beside it. */
export function ResumeList({ general, rows, failed, onRetry, picked, onPick, find, onFind, onInbox }: {
  general: ReactNode; rows: JobResumeRow[] | undefined; failed: boolean; onRetry: () => void; picked: number | null; onPick: (jobId: number) => void;
  find: string; onFind: (q: string) => void; onInbox: () => void;
}) {
  const compact = useCompact();
  const all = rows && listed(rows);
  const plain = (s: string) => fold(s).toLowerCase();
  const q = plain(find.trim());
  const found = all?.filter((r) => plain(`${named(r.company)} ${r.title}`).includes(q));
  return (
    <>
      {!!all?.length && (
        <div className="border-b px-3.5 py-2.5">
          <input type="search" aria-label="Find a resume" placeholder="Find a resume" value={find} onChange={(e) => onFind(e.target.value)}
            className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 compact:h-11 compact:text-base" />
        </div>
      )}
      {general}
      {failed && !rows && <div className="grid justify-items-start gap-2 px-3.5 py-4 text-sm"><p role="alert">Could not load your resumes.</p><Button variant="outline" className="compact:h-11" onClick={onRetry}>Try again</Button></div>}
      {all && !all.length && (
        <div className="px-3.5 py-4">
          <h2 className="text-base font-semibold">No optimized resumes yet</h2>
          <p className="mt-1 mb-3 text-sm text-muted-foreground">Open a job and press Create resume.</p>
          <Button className="h-11" onClick={onInbox}>Go to Inbox</Button>
        </div>
      )}
      {!!all?.length && !found!.length && <p className="px-3.5 py-4 text-sm text-muted-foreground">No resume matches.</p>}
      {GROUPS.map(([name, has]) => {
        const mine = found?.filter(has) ?? [];
        return !!mine.length && (
          <section key={name} aria-label={name}>
            <h2 className="border-b bg-muted px-3.5 py-1 text-xs font-semibold text-muted-foreground">{name} {mine.length}</h2>
            {mine.map((r) => (
              <button key={r.jobId} type="button" data-resume-row={r.jobId} aria-current={!compact && picked === r.jobId ? 'true' : undefined} onClick={() => onPick(r.jobId)}
                className={cn('block min-h-11 w-full border-b px-3.5 py-2.5 text-left text-sm', !compact && picked === r.jobId ? 'bg-accent' : 'hover:bg-muted')}>
                <span className="flex flex-wrap items-center justify-between gap-x-2"><strong className="min-w-0 flex-[1_1_10rem] wrap-anywhere">{named(r.company) || r.title}</strong>{chipOf(r)}</span>
                {named(r.company) && <span className="block truncate" title={r.title}>{r.title}</span>}
                <span className="block truncate text-muted-foreground">{r.state === 'draft' ? 'Made' : r.state === 'sent' ? 'Sent' : 'Approved'} {dayOrToday(r.at)}{r.done && '. Job is Done'}</span>
              </button>
            ))}
          </section>
        );
      })}
    </>
  );
}
