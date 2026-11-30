import { useState } from 'react';
import { useJobs } from '@/api/hooks';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { matches } from '@/lib/match';

/** Picks a live job to chat about; Enter takes the first match. */
export function JobPicker({ onPick, onClose }: { onPick: (jobId: number) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const jobs = (useJobs().data?.jobs ?? []).filter((j) => !j.archived && (!needle || matches(j, needle)));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Side chat about…</DialogTitle>
          <DialogDescription className="sr-only">Pick the job to ask about.</DialogDescription>
        </DialogHeader>
        <Input autoFocus aria-label="Search jobs" placeholder="Search jobs" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && jobs[0]) onPick(jobs[0].id); }} />
        <ul className="max-h-72 overflow-auto">
          {jobs.map((j) => (
            <li key={j.id}>
              <button type="button" className="w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent" onClick={() => onPick(j.id)}>
                <b>{j.company}</b> <span className="text-muted-foreground">· {j.title}</span>
              </button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
