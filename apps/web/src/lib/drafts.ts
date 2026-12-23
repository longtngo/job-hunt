import { useEffect, useRef, useState } from 'react';
import { useIsMutating, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';

const all = new WeakMap<QueryClient, Map<string, unknown>>();
/** What was typed and not saved, kept by key while the app is open: a form left with its job comes back as it was. */
export function useDrafts<T>() {
  const qc = useQueryClient();
  return (all.get(qc) ?? all.set(qc, new Map()).get(qc)!) as Map<string, T>;
}

/** The fields of a form the person has changed, and only those: the rest follow what the server says now. */
export function useDraft<T extends object>(key: string, saved: T) {
  const drafts = useDrafts<Partial<T>>();
  const [left] = useState(() => drafts.get(key));
  const [mine, setMine] = useState<Partial<T>>(left ?? {});
  const set = <K extends keyof T>(k: K, v: T[K]) => setMine((m) => {
    const next = { ...m, [k]: v };
    if (JSON.stringify(v) === JSON.stringify(saved[k])) delete next[k];
    if (Object.keys(next).length) drafts.set(key, next); else drafts.delete(key);
    return next;
  });
  return { value: { ...saved, ...mine } as T, set, /** Found waiting: it takes no focus. */ left: !!left };
}

/** A save of the form at `key`, which belongs to the key and not to the view: every view of the form sees it is out, and when it lands
 * the form closes. A landing save removes only what it saved: text typed while it was out stays and the form stays open, and a form the
 * person dropped meanwhile (and perhaps opened again) is left alone. */
export function useSave(key: string, close: () => void) {
  const qc = useQueryClient();
  const drafts = useDrafts<unknown>();
  const dropped = `dropped:${key}`;
  const mutationKey = ['form-save', key];
  const flow = useMutation({ mutationKey, mutationFn: (send: () => Promise<boolean>) => send() });
  const busy = useIsMutating({ mutationKey }) > 0;
  const was = useRef(busy);
  useEffect(() => {
    if (was.current && !busy && qc.getMutationCache().findAll({ mutationKey }).at(-1)?.state.data === true) close();
    was.current = busy;
  });
  return {
    busy,
    /** The person leaving the form. */
    drop: () => { drafts.delete(key); drafts.set(dropped, Symbol()); },
    /** `done`, `failed` and `newer` are the pressing view's own, and run though it has gone. `newer` runs in place of `done` when text was
     * typed after the send; `rest` is that text, already kept at `key`.
     * ponytail: a field typed back to what it held before the save reads as not typed; upgrade path: drafts keep what the form showed. */
    save: (send: () => Promise<unknown>, done: () => void, failed: () => void = () => undefined, newer?: (rest: object) => void) => {
      if (qc.isMutating({ mutationKey })) return;
      const at = drafts.get(dropped);
      const sent = drafts.get(key) as Record<string, unknown> | undefined;
      flow.mutate(() => send().then(
        () => {
          if (drafts.get(dropped) !== at) { done(); return false; }
          const now = drafts.get(key) as Record<string, unknown> | undefined;
          const rest = Object.entries(now ?? {}).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(sent?.[k]));
          if (now !== sent && rest.length) {
            const kept = Object.fromEntries(rest);
            drafts.set(key, kept);
            newer?.(kept);
            return false;
          }
          drafts.delete(key);
          done(); // closes the form
          return true;
        },
        () => { failed(); return false; },
      ));
    },
  };
}
