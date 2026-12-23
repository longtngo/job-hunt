import { Button } from '@/components/ui/button';
import { cn } from 'cn';
import { Skeleton } from '@/components/ui/skeleton';

type BoxProps = { title: string; children?: React.ReactNode; alert?: boolean; lead?: React.ReactNode; className?: string };
// With `alert`, only the heading and lead are announced; children (buttons, details) stay outside the live region.
export const Box = ({ title, children, alert, lead, className }: BoxProps) => {
  const head = <><h2 className="mb-2 text-lg font-semibold">{title}</h2>{lead}</>;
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

export const EmptyScreen = ({ onAdd, onProfile }: { onAdd: () => void; onProfile: () => void }) => (
  <Box title="No jobs yet">
    <p className="mb-4 text-sm text-muted-foreground">Paste job links, one per line. Each one is read, the company researched, and your fit scored from 0 to 10.</p>
    <div className="flex flex-wrap justify-center gap-2">
      <Button className="h-auto min-h-9 whitespace-normal" onClick={onAdd}>Add jobs</Button>
      <Button variant="ghost" className="h-auto min-h-9 whitespace-normal" onClick={onProfile}>Set up your profile first</Button>
    </div>
  </Box>
);
