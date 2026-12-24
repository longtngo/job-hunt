import { useRef } from 'react';
import { useUploadResume } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { cn } from 'cn';
import { Skeleton } from '@/components/ui/skeleton';

type BoxProps = { title: string; children?: React.ReactNode; alert?: boolean; lead?: React.ReactNode; className?: string; home?: boolean };
// With `alert`, only the heading and lead are announced; children (buttons, details) stay outside the live region.
/** `home`: the heading is the page's resting place for focus. */
export const Box = ({ title, children, alert, lead, className, home }: BoxProps) => {
  const head = <><h2 tabIndex={home ? -1 : undefined} data-focus-home={home || undefined} className="mb-2 text-lg font-semibold outline-none">{title}</h2>{lead}</>;
  return (
    <div className={cn('flex min-h-0 flex-1 justify-center overflow-y-auto p-10 max-sm:p-4', className)}>
      <div className={cn('my-auto h-fit max-w-md min-w-0 rounded-xl border bg-card p-6 text-center shadow-sm', alert && 'w-full')}>
        {alert ? <div role="alert">{head}</div> : head}
        {children}
      </div>
    </div>
  );
};

export const LoadingScreen = () => (
  <div className="flex flex-col gap-3 p-4" aria-label="Loading">
    {[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full" />)}
  </div>
);

export const ErrorScreen = ({ onRetry }: { onRetry: () => void }) => (
  <Box title="Can't reach the job hunt server">
    <p className="mb-4 text-sm text-muted-foreground">
      Nothing was lost; your data stays on this computer. Start the server with <code>pnpm nx serve api</code>, then try again.
    </p>
    <Button onClick={onRetry}>Try again</Button>
  </Box>
);

const ACT = 'h-auto min-h-9 whitespace-normal max-[839px]:min-h-11 [@media(height<480px)]:min-h-11';
/** No jobs: with no resume or preferences to compare them with, that comes first. */
export function EmptyScreen({ noProfile, onAdd, onSearch }: { noProfile: boolean; onAdd: () => void; onSearch: () => void }) {
  const up = useUploadResume();
  const file = useRef<HTMLInputElement>(null);
  if (noProfile) {
    return (
      <Box title="Start with your resume" home>
        <p className="mb-4 text-sm text-muted-foreground">Job hunt compares every job with your resume and preferences, then puts the best fits here.</p>
        <Button className={ACT} aria-disabled={up.isPending || undefined} onClick={() => { if (!up.isPending) file.current?.click(); }}>{up.isPending ? 'Uploading...' : 'Upload resume'}</Button>
        <input ref={file} type="file" className="sr-only" tabIndex={-1} aria-label="Resume file" accept=".pdf,.docx" onChange={(e) => { const f = e.target.files?.[0]; if (f) up.mutate(f); e.target.value = ''; }} />
        {up.isError && <p role="alert" className="mt-3 text-sm text-destructive">{up.error.message}</p>}
      </Box>
    );
  }
  return (
    <Box title="No jobs yet" home>
      <p className="mb-4 text-sm text-muted-foreground">Paste links to job posts. Each one is read, the company is researched, and your fit is scored from 0 to 10. A search can find jobs for you too.</p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button className={ACT} onClick={onAdd}>Add jobs</Button>
        <Button variant="outline" className={ACT} onClick={onSearch}>Set up a search</Button>
      </div>
    </Box>
  );
}
