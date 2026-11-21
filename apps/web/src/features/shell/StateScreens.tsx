import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

const Box = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="flex flex-1 items-center justify-center p-10">
    <div className="max-w-md rounded-xl border bg-card p-6 text-center shadow-sm">
      <h2 className="mb-2 text-lg font-semibold">{title}</h2>
      {children}
    </div>
  </div>
);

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
    <div className="flex justify-center gap-2">
      <Button onClick={onAdd}>Add jobs</Button>
      <Button variant="ghost" onClick={onProfile}>Set up your profile first</Button>
    </div>
  </Box>
);
