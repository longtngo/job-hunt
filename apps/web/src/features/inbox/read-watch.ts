import type { QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { JobsData } from '@jh/shared';
import { jobInSentence } from '@/lib/format';

// Links read again from the list, per query client: the list keeps one while it is read, then says it was tried.
const retries = new WeakMap<QueryClient, Map<number, 'reading' | 'tried'>>();
export const retriesOf = (qc: QueryClient) => retries.get(qc) ?? retries.set(qc, new Map()).get(qc)!;

/** Says how a read the user asked for ended, good or bad, wherever they are by then. Call once the server has taken the request (the
 * list has been read again by then, so a job with no step running has ended). It listens to the list's cache, not to a component. */
export function sayWhenRead(qc: QueryClient, id: number, label: string, open: (id: number) => void, onEnd: () => void = () => undefined) {
  let stop = () => undefined as void;
  let done = false;
  const look = () => {
    const data = qc.getQueryData<JobsData>(['jobs']);
    const j = data?.jobs.find((x) => x.id === id);
    if (done || !data || j?.progress || (j?.status === 'initialized' && !j.error)) return;
    done = true;
    stop();
    onEnd();
    if (!j) return; // gone from the list: nothing to say of it
    if (j.status === 'initialized' && j.error?.run === 'read') toast.error(`Could not read ${label}. ${j.error.message}`, { id: `read-${id}` });
    else toast(`${jobInSentence(j, true)} is in To decide.`, { id: `read-${id}`, action: { label: 'Open', onClick: () => open(id) } });
  };
  stop = qc.getQueryCache().subscribe(look);
  look();
}
