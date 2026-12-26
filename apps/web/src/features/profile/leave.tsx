import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toTitle } from './SettingRow';

// Text typed in Settings and not saved. Every way out asks here first: the App wraps each of its own in `leave`, the form that holds the
// text registers with `useUnsaved`, and closing the tab gets the browser's own question.
type Unsaved = { name: string; busy?: boolean; save: () => Promise<boolean>; discard: () => void };
const forms = new Set<{ current: Unsaved }>();
let ask: (() => void) | null = null;
const heard = new Set<() => void>();
let version = 0;
const changed = () => { version++; heard.forEach((f) => f()); };
const set = (next: (() => void) | null) => { ask = next; changed(); };
const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };

export const unsaved = () => forms.size > 0;
// Words that wait outside a form (a refused note): they stop nothing inside the app, only the tab's closing and reloading.
const held = new Set<string>();
const guard = () => { if (forms.size || held.size) window.addEventListener('beforeunload', warn); else window.removeEventListener('beforeunload', warn); };
export const holdUnload = (key: string, on: boolean) => { if (on) held.add(key); else held.delete(key); guard(); };
let wrong: (() => HTMLElement | null | undefined) | null = null;
/** For a form that cannot save: focus goes to the field that is wrong, at once, or once the leave question has closed. Answers false. */
export const wrongField = (field: () => HTMLElement | null | undefined) => {
  if (ask) wrong = field;
  else setTimeout(() => field()?.focus());
  return Promise.resolve(false);
};
/** Goes now, or once the person has said what happens to what they typed. */
export const leave = (go: () => void) => { if (forms.size) set(go); else go(); };

/** Registers a form while it holds unsaved text. `save` answers whether it was saved. */
export function useUnsaved(dirty: boolean, form: Unsaved) {
  const ref = useRef(form);
  ref.current = form;
  useEffect(() => {
    if (!dirty) return;
    forms.add(ref);
    guard();
    changed();
    return () => {
      forms.delete(ref);
      guard();
      changed();
    };
  }, [dirty]);
  useEffect(() => changed(), [form.busy]);
}

export function LeaveDialog() {
  useSyncExternalStore((f) => { heard.add(f); return () => { heard.delete(f); }; }, () => version);
  const go = ask;
  const [pressed, setSaving] = useState(false);
  const out = [...forms].some((f) => f.current.busy); // a save already sent
  const saving = pressed || out;
  const wasOut = useRef(false);
  useEffect(() => {
    const landed = wasOut.current && !out;
    wasOut.current = out;
    if (!ask || pressed) return;
    if (!forms.size) away(); // it landed: nothing is unsaved, so go on
    else if (landed) set(null); // refused: stay, where the form says why
  });
  const name = [...forms][0]?.current.name;
  useEffect(() => () => { ask = null; }, []); // the App gone: nothing waits
  const away = () => {
    const to = ask;
    // Cleared here, not left to the forms' effects: `to` may be a Back that asks again before React has drawn.
    forms.clear();
    guard();
    set(null);
    to?.();
  };
  const save = () => {
    setSaving(true);
    // A refusal keeps the person on the page, where the form says why.
    void Promise.all([...forms].map((f) => f.current.save())).then((ok) => { setSaving(false); if (ok.every(Boolean)) away(); else set(null); });
  };
  return (
    <Dialog open={!!go} onOpenChange={(o) => { if (!o && !pressed) set(null); }}>
      {/* What asked may be gone (a menu's item): then the page's title, not nothing. */}
      <DialogContent onCloseAutoFocus={(e) => {
        const to = wrong?.();
        wrong = null;
        if (to) { e.preventDefault(); to.focus(); } else setTimeout(() => toTitle());
      }}>
        <DialogHeader>
          <DialogTitle>Save your changes?</DialogTitle>
          <DialogDescription>{out ? `Saving ${name} changes...` : `${name} changes are not saved.`}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" className="h-9 max-[839px]:h-11" disabled={pressed} onClick={() => set(null)}>Stay here</Button>
          <Button variant="outline" className="h-9 max-[839px]:h-11" disabled={saving} onClick={() => { [...forms].forEach((f) => f.current.discard()); away(); }}>Discard</Button>
          <Button className="h-9 max-[839px]:h-11" disabled={saving} onClick={save}>{saving ? 'Saving...' : 'Save'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
