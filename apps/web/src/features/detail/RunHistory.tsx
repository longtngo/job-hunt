import { useState } from 'react';
import { ResearchOutput } from '@jh/shared';
import { Button } from '@/components/ui/button';
import type { PipelineKind, RunRow } from '@jh/shared';
import { useRuns } from '@/api/hooks';
import { dateTime } from '@/lib/format';
import { safeJson } from '@/lib/utils';
import { Facts } from './Sections';

// Earlier research runs, inline. The newest finished run is the one the Company section already shows.
export function ViewOlder({ done }: { done: RunRow[] }) {
  const [open, setOpen] = useState(false);
  const older = done.slice(0, -1);
  return (
    <>
      <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setOpen(!open)}>{open ? 'Hide older' : 'View older'}</Button>
      {open && older.map((r) => {
        const out = ResearchOutput.safeParse(safeJson(r.outputJson));
        return (
          <div key={r.id} className="mt-2">
            <div className="text-xs text-muted-foreground">Run of {dateTime(r.createdAt)}</div>
            {out.success ? <Facts facts={out.data.facts} /> : <p className="text-xs text-lo">This run's output could not be read.</p>}
          </div>
        );
      })}
    </>
  );
}

const TAIL_LINES = 20;

// Unknown failure: the stored error's technical tail (stack, after the message line the card already shows) of the newest failed run
// of the card's failed step, last lines only, collapsed behind Details.
// `run` is the root failure's step (what jobs.service reports), so a newer `blocked` run of a later step never hides it.
export function FailureTail({ id, run }: { id: number; run: PipelineKind }) {
  const failed = (useRuns(id, run).data ?? []).filter((r: RunRow) => r.state === 'failed' && r.error).sort((a, b) => b.id - a.id)[0];
  if (!failed?.error) return null;
  const lines = failed.error.split('\n').slice(1);
  return (
    <details className="mt-2 text-xs">
      <summary className="cursor-pointer text-muted-foreground">Details</summary>
      <pre aria-label="Raw error" className="mt-1 max-h-48 overflow-auto rounded-md bg-muted p-2 text-[11.5px] whitespace-pre-wrap">{lines.slice(-TAIL_LINES).join('\n')}</pre>
    </details>
  );
}
