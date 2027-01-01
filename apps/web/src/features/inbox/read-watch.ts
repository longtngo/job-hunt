import type { QueryClient } from '@tanstack/react-query';
import { toast } from '@/lib/messages';
import { localDay, type JobsData } from '@jh/shared';
import { linkNamed } from '@/lib/folded';
import { jobInSentence } from '@/lib/format';
import { PLACE_NAMES, placeOf } from '@/lib/lists';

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
    // Still on its way. Archived, or stopped as a possible copy, is an end too.
    if (done || !data || (j && !j.archived && (j.progress || (j.status === 'initialized' && !j.error && !j.stopped)))) return;
    done = true;
    stop();
    onEnd();
    // Folded into a job you have (backlog 289): no job any more, but in Filtered. One you added yourself is said by the app (useFoldedToasts).
    const link = j ? undefined : data.folded?.find((f) => f.jobId === id && f.waiting);
    if (link) return void (link.mine || toast(`${jobInSentence(linkNamed(link), true)} is in ${PLACE_NAMES.filtered}.`, { id: `read-${id}`, waits: true, action: { label: 'Open', onClick: () => open(id) } }));
    if (!j || j.archived) return; // the person put it away: nothing to say of it
    if (j.status === 'initialized' && j.error?.run === 'read') toast.error(`Could not read ${label}. ${j.error.message}`, { id: `read-${id}`, waits: true });
    else toast(`${jobInSentence(j, true)} is in ${PLACE_NAMES[placeOf(j, { today: localDay(), rejected: data.rejected, duplicates: data.duplicates, closed: data.closed })]}${j.stopped ? ', as a possible copy' : ''}.`, { id: `read-${id}`, waits: true, kind: { name: 'read', n: 1, many: (n) => `${n} jobs were read.` }, action: { label: 'Open', onClick: () => open(id) } });
  };
  stop = qc.getQueryCache().subscribe(look);
  look();
}
