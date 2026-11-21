import { focusManager, MutationCache, QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

// TanStack only listens for visibilitychange, which does not fire when another window (a terminal, another browser window) had focus.
const onFocus = (handleFocus: () => void) => {
  const listener = () => handleFocus();
  for (const e of ['visibilitychange', 'focus']) window.addEventListener(e, listener, false);
  return () => { for (const e of ['visibilitychange', 'focus']) window.removeEventListener(e, listener); };
};

export const createQueryClient = () => {
  focusManager.setEventListener(onFocus);
  return new QueryClient({
    defaultOptions: { queries: { retry: 1 } },
    mutationCache: new MutationCache({ onError: (e, _v, _c, m) => { if (!m.meta?.silent) toast.error(e.message); } }),
  });
};
