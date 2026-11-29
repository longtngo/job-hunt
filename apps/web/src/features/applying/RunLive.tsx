import { useEffect, useState } from 'react';
import type { ApplyFrame } from '@jh/shared';
import { pollFrames } from '@/api/hooks';
import { LiveFrame } from '@/features/live/LiveFrame';
import { Spin } from './StepList';

type Shown = { jpeg: string; path: string; host: string } | null;

/**
 * The apply browser's page for one run: pulls `apply/live` and shows only frames that carry this `runId` (a frame of
 * another run, or of none, never replaces what this run showed). Input goes to this run's own route, only while `enabled`.
 * `ended`: the run has left the slot, so no frame can come; the last one stays. The panel keys it by run, so a new run starts blank.
 */
export function RunLive({ runId, enabled, you, ended = false }: { runId: number; enabled: boolean; you: boolean; ended?: boolean }) {
  const [shown, setShown] = useState<Shown>(null);
  useEffect(() => {
    if (ended) return;
    const ac = new AbortController();
    void (async () => {
      let after = 0; // answered at once: every frame has seq >= 1
      while (!ac.signal.aborted) {
        let f: ApplyFrame | undefined;
        try { f = await pollFrames<ApplyFrame>(after, ac.signal, 'apply/live'); } catch {
          // ponytail: a failed poll waits 1 s and asks again, with no "connection lost" state; add one if the API restarts often.
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }
        if (ac.signal.aborted) return;
        if (f) { // none: 204, nothing changed within 15 s
          after = f.seq;
          const { jpeg, path = '', host = '' } = f;
          if (f.runId === runId && jpeg) setShown({ jpeg, path, host });
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    })();
    return () => ac.abort();
  }, [runId, ended]);

  return (
    <LiveFrame
      jpeg={shown?.jpeg ?? null} path={shown?.path ?? ''} host={shown?.host ?? ''} enabled={enabled && !!shown} you={you}
      imgAlt="Live view of the application page" inputLabel="Application page: click and type here" inputPath={`apply/runs/${runId}/input`}
      placeholder={
        <div className="absolute inset-0 flex items-center justify-center gap-2 p-4 text-sm text-muted-foreground">
          {ended ? 'The page is closed.' : <><Spin /> Opening the post…</>}
        </div>
      }
    />
  );
}
