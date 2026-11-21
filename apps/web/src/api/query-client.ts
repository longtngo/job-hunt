import { MutationCache, QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

export const createQueryClient = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: 1 } },
    mutationCache: new MutationCache({ onError: (e, _v, _c, m) => { if (!m.meta?.silent) toast.error(e.message); } }),
  });
