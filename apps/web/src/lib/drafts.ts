import { useQueryClient, type QueryClient } from '@tanstack/react-query';

const all = new WeakMap<QueryClient, Map<string, unknown>>();
/** What was typed and not saved, kept by key while the app is open: a form left with its job comes back as it was. */
export function useDrafts<T>() {
  const qc = useQueryClient();
  return (all.get(qc) ?? all.set(qc, new Map()).get(qc)!) as Map<string, T>;
}
