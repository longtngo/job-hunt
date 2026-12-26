import { focusManager, MutationCache, onlineManager, QueryCache, QueryClient } from '@tanstack/react-query';
import { toast } from '@/lib/messages';
import { noAnswer, notFound } from './client';

// TanStack only listens for visibilitychange, which does not fire when another window (a terminal, another browser window) had focus.
const onFocus = (handleFocus: () => void) => {
  const listener = () => handleFocus();
  for (const e of ['visibilitychange', 'focus']) window.addEventListener(e, listener, false);
  return () => { for (const e of ['visibilitychange', 'focus']) window.removeEventListener(e, listener); };
};

export const createQueryClient = () => {
  focusManager.setEventListener(onFocus);
  const queryCache = new QueryCache();
  // A job that answered 404 stops loading (see useJob), so the cached 404 would outlive the job being created: drop it once nothing shows it
  // (a job still shown, or watched by another hook, has an observer and stays). Two moments: the last observer leaves, or the 404 lands after it left
  // (a sheet closed while the request was in flight; the fetch is not cancelled). Keyed to 'job' only: other 404s are refetched on mount anyway.
  // The remove() inside the loop emits 'removed' ahead of the rest of this event's listeners; nothing else in the app listens to this cache.
  queryCache.subscribe((e) => {
    if ((e.type === 'observerRemoved' || e.type === 'updated') && e.query.queryKey[0] === 'job' && notFound(e.query.state.error) && e.query.getObserversCount() === 0) queryCache.remove(e.query);
  });
  const mutationCache: MutationCache = new MutationCache({
    // Writes of one scope take turns: one made with no connection while another is out would be sent when that one ends, so it is refused.
    onMutate: (_v, m) => {
      const turn = m.options.scope?.id;
      if (turn && !onlineManager.isOnline() && mutationCache.getAll().some((o) => o !== m && o.options.scope?.id === turn && o.state.status === 'pending')) throw noAnswer();
    },
    onError: (e, _v, _c, m) => { if (!m.meta?.silent) toast.error(e.message); },
  });
  return new QueryClient({
    queryCache,
    // One retry for a blip; none for a 404, which is the answer (a link to a job or run that is gone), so its notice shows at once.
    // A write never waits for the connection: one pressed without it fails at once, with its message, and nothing is sent later.
    defaultOptions: { queries: { retry: (n, e) => !notFound(e) && n < 1 }, mutations: { networkMode: 'always' } },
    mutationCache,
  });
};
