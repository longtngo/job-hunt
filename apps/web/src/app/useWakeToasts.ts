import { useEffect, useRef } from 'react';
import { toast } from '@/lib/messages';
import type { JobSummary } from '@jh/shared';
import { targetLabel } from '@/features/detail/moveToast';
import { jobInSentence } from '@/lib/format';

// Keys already toasted, for the life of the page: a remount or a second refetch never repeats one.
const shown = new Set<string>();

/** "<company> is back in <state>." with Open (no Undo; "<N> jobs are back from snooze." when three or more come in one list) once for each job the waker brings back while the app is open. Called once, from the App: the
 * first list loaded sets the cutoff (its newest `wokeAt`, so nothing toasts on load and the browser's clock does not matter); a job
 * whose `wokeAt` is newer than that, in a later list, toasts. A job woken while the app was closed shows only its badge. */
export function useWakeToasts(jobs: JobSummary[] | undefined, open: (id: number) => void) {
  const opener = useRef(open);
  opener.current = open; // a message outlives the render that made it
  const cutoff = useRef<number | null>(null);
  useEffect(() => {
    if (!jobs) return;
    const woke = jobs.flatMap((j) => { const at = j.wokeAt ? Date.parse(j.wokeAt) : NaN; return Number.isFinite(at) ? [{ j, at }] : []; });
    if (cutoff.current === null) { cutoff.current = Math.max(0, ...woke.map((w) => w.at)); return; }
    const fresh = woke.filter(({ j, at }) => at > cutoff.current! && !shown.has(`wake-${j.id}-${j.wokeAt}`));
    for (const { j } of fresh) shown.add(`wake-${j.id}-${j.wokeAt}`);
    // Three or more in one refetch (the app was asleep) make one toast, not a stack.
    const kind = (n: number) => ({ name: 'wake', n, many: (all: number) => `${all} jobs are back from snooze.` });
    if (fresh.length >= 3) return void toast(`${fresh.length} jobs are back from snooze.`, { id: `wake-batch-${fresh.map(({ j }) => `${j.id}-${j.wokeAt}`).join()}`, waits: true, kind: kind(fresh.length) });
    for (const { j } of fresh) toast(`${jobInSentence(j, true)} is back in ${targetLabel(j.status)}.`, { id: `wake-${j.id}-${j.wokeAt}`, waits: true, kind: kind(1), action: { label: 'Open', onClick: () => opener.current(j.id) } });
  }, [jobs]);
}
