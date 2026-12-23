import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

// Text typed in Settings and not saved. Every way out asks here first: the App wraps each of its own in `leave`, the form that holds the
// text registers with `useUnsaved`, and closing the tab gets the browser's own question.
type Unsaved = { name: string; save: () => Promise<boolean>; discard: () => void };
const forms = new Set<{ current: Unsaved }>();
let ask: (() => void) | null = null;
const heard = new Set<() => void>();
const set = (next: (() => void) | null) => { ask = next; heard.forEach((f) => f()); };
const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };

export const unsaved = () => forms.size > 0;
/** Goes now, or once the person has said what happens to what they typed. */
export const leave = (go: () => void) => { if (forms.size) set(go); else go(); };

/** Registers a form while it holds unsaved text. `save` answers whether it was saved. */
export function useUnsaved(dirty: boolean, form: Unsaved) {
  const ref = useRef(form);
  ref.current = form;
  useEffect(() => {
    if (!dirty) return;
    forms.add(ref);
    window.addEventListener('beforeunload', warn);
    return () => {
      forms.delete(ref);
      if (!forms.size) window.removeEventListener('beforeunload', warn);
    };
  }, [dirty]);
}

export function LeaveDialog() {
  const go = useSyncExternalStore((f) => { heard.add(f); return () => { heard.delete(f); }; }, () => ask);
  const [saving, setSaving] = useState(false);
  const name = [...forms][0]?.current.name;
  useEffect(() => () => { ask = null; }, []); // the App gone: nothing waits
  const away = () => {
    const to = ask;
    // Cleared here, not left to the forms' effects: `to` may be a Back that asks again before React has drawn.
    forms.clear();
    window.removeEventListener('beforeunload', warn);
    set(null);
    to?.();
  };
  const save = () => {
    setSaving(true);
    // A refusal keeps the person on the page, where the form says why.
    void Promise.all([...forms].map((f) => f.current.save())).then((ok) => { setSaving(false); if (ok.every(Boolean)) away(); else set(null); });
  };
  return (
    <Dialog open={!!go} onOpenChange={(o) => { if (!o && !saving) set(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Save your changes?</DialogTitle>
          <DialogDescription>{name} changes are not saved.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" className="h-9 max-[839px]:h-11" disabled={saving} onClick={() => set(null)}>Stay here</Button>
          <Button variant="outline" className="h-9 max-[839px]:h-11" disabled={saving} onClick={() => { [...forms].forEach((f) => f.current.discard()); away(); }}>Discard</Button>
          <Button className="h-9 max-[839px]:h-11" disabled={saving} onClick={save}>{saving ? 'Saving...' : 'Save'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
