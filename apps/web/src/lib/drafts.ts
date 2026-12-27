import { useEffect, useRef, useState } from 'react';
import { useIsMutating, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { holdUnload } from '@/features/profile/leave';

/** Whatever drops a draft also ends its question before a reload. */
class Drafts extends Map<string, unknown> {
  override delete(key: string) { holdUnload(key, false); return super.delete(key); }
}
/** Keeps `value` under `key`. `typed`: it holds words of the person's, so a reload or a closed tab asks first. */
export function hold<T>(drafts: Map<string, T>, key: string, value: T, typed = true) {
  drafts.set(key, value);
  holdUnload(key, typed);
}

const all = new WeakMap<QueryClient, Map<string, unknown>>();
/** What was typed and not saved, kept by key while the app is open: a form left with its job comes back as it was. */
export function useDrafts<T>() {
  const qc = useQueryClient();
  return (all.get(qc) ?? all.set(qc, new Drafts()).get(qc)!) as Map<string, T>;
}

/** The fields of a form the person has changed, and only those: the rest follow what the server says now. */
export function useDraft<T extends object>(key: string, saved: T, /** Whether these changes hold words of the person's (`hold`). */ typed: (mine: Partial<T>) => boolean = () => true) {
  const drafts = useDrafts<Partial<T>>();
  const [left] = useState(() => drafts.get(key));
  const [mine, setMine] = useState<Partial<T>>(left ?? {});
  const set = <K extends keyof T>(k: K, v: T[K]) => setMine((m) => {
    const next = { ...m, [k]: v };
    if (JSON.stringify(v) === JSON.stringify(saved[k])) delete next[k];
    if (Object.keys(next).length) hold(drafts, key, next, typed(next)); else drafts.delete(key);
    return next;
  });
  // For a form that stays on screen after it is saved or discarded.
  const clear = () => { drafts.delete(key); setMine({}); };
  return { value: { ...saved, ...mine } as T, set, clear, dirty: Object.keys(mine).length > 0, /** Found waiting: it takes no focus. */ left: !!left };
}

/** A save of the form at `key`, which belongs to the key and not to the view: every view of the form sees it is out, and when it lands
 * the form closes. While it is out the form is read-only, so nothing typed can be lost or half saved. A form the person dropped
 * meanwhile (and perhaps opened again) is left alone. */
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
    /** `done` and `failed` are the pressing view's own, and run though it has gone. */
    save: (send: () => Promise<unknown>, done: () => void, failed: () => void = () => undefined) => {
      if (qc.isMutating({ mutationKey })) return;
      const at = drafts.get(dropped);
      flow.mutate(() => send().then(
        () => { const same = drafts.get(dropped) === at; done(); return same; }, // `done` drops the draft: it closes the form
        () => { failed(); return false; },
      ));
    },
  };
}
