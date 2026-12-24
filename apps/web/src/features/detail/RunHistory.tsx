import type { PipelineKind, RunRow } from '@jh/shared';
import { useRuns } from '@/api/hooks';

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
      <summary className="cursor-pointer text-muted-foreground compact:py-3">Details</summary>
      <pre aria-label="Raw error" className="mt-1 max-h-48 overflow-auto rounded-md bg-muted p-2 text-[11.5px] whitespace-pre-wrap">{lines.slice(-TAIL_LINES).join('\n')}</pre>
    </details>
  );
}
