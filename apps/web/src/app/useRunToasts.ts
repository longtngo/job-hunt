import { useEffect, useRef } from 'react';
import { applyCopy, noUsableApply, type ApplyData, type ApplyRunView } from '@jh/shared';
import { toast } from '@/lib/messages';

/** Ends the person made themselves, or that are no end: nothing to tell them. */
const OWN: readonly string[] = ['closed-by-you', 'not-sent', 'removed', 'job-moved', 'copy-pending'];

/** What a run has to say to a person who is not looking at it: it needs them, or it ended. */
function news(r: ApplyRunView): string | null {
  const co = r.company ?? 'A job';
  if (r.control === 'user') return null;
  if (r.state === 'review') return `${co}: check the page before it is sent.`;
  if (r.state === 'confirm') return `${co}: did the application go through?`;
  if (r.state === 'submitted') return `Application to ${r.company ?? 'the job'} submitted.`;
  if (r.state === 'waiting') {
    if (!r.turn) return null;
    if (r.turn === 'question') return `${co}: the agent has a question for you.`;
    const { title } = applyCopy.turn[r.turn];
    return `${co}: ${typeof title === 'string' ? title : title(co)}`;
  }
  if (r.state !== 'stopped' && r.state !== 'closed') return null;
  if (r.reason === 'by-you' || OWN.includes(r.reason ?? '')) return null;
  if (noUsableApply(r)) return `${co}: ${applyCopy.couldnt[r.reason as 'no-apply']}`;
  return `${co}: ${applyCopy.finished({ ...r, jobBack: false }, '')}`;
}

/** One message with Open, once, when a run comes to need the person or ends off screen. Called once, from the App: nothing is said about what
 * the first read finds. */
export function useRunToasts(apply: ApplyData | undefined, onScreen: (runId: number) => boolean, open: (runId: number) => void) {
  const opener = useRef(open);
  opener.current = open; // a message outlives the render that made it
  const seen = useRef<Map<number, { state: string; said: string | null }>>(null);
  useEffect(() => {
    if (!apply) return;
    const first = !seen.current;
    const before = (seen.current ??= new Map());
    for (const r of [apply.now, ...apply.queue, ...apply.finished]) {
      if (!r) continue;
      const was = before.get(r.id);
      const said = news(r);
      before.set(r.id, { state: r.state, said });
      // A stopped run that closes later has been told already.
      if (first || !said || was?.said === said || (was?.state === 'stopped' && r.state === 'closed') || onScreen(r.id)) continue;
      toast(said, { id: `run-${r.id}`, waits: true, action: { label: 'Open', onClick: () => opener.current(r.id) } });
    }
  }, [apply]);
}
