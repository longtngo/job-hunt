import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ChevronDown, ChevronRight, LoaderCircle } from 'lucide-react';
import type { SkillKind } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { readFold, saveFold } from '@/lib/folds';
import { cn } from '@/lib/utils';

/* What the parts of My skills share. */

export const KINDS: [SkillKind, string, string][] = [
  ['language', 'Languages', 'Language'], ['framework', 'Frameworks', 'Framework'], ['database', 'Databases', 'Database'],
  ['cloud', 'Cloud', 'Cloud'], ['tool', 'Tools', 'Tool'], ['practice', 'Ways of working', 'Way of working'],
];
/* At large text a button's words wrap rather than leave the screen. */
export const WRAPS = 'h-auto min-h-9 max-w-full shrink py-1 whitespace-normal compact:min-h-11 max-[840px]:h-auto';
const FOLDS = 'jh-skill-folds';

/** What a control shows from its choice until that save settles: the newest choice wins, and a failed one goes back. */
export function usePicked<T>() {
  const [picked, setPicked] = useState<ReadonlyMap<string, T>>(new Map()); // a Map: a skill named "constructor" has no choice
  const turns = useRef(new Map<string, number>());
  const pick = (key: string, value: T, out: Promise<unknown>) => {
    const turn = (turns.current.get(key) ?? 0) + 1;
    turns.current.set(key, turn);
    setPicked((p) => new Map(p).set(key, value));
    void out.finally(() => { if (turns.current.get(key) === turn) setPicked((p) => { const next = new Map(p); next.delete(key); return next; }); });
  };
  return [picked, pick] as const;
}

/** Folds as left on this device; `q`, a search, opens them all and keeps nothing. */
export function useFolds() {
  const [mine, setMine] = useState<Record<string, boolean>>({});
  return {
    open: (id: string, def: boolean) => mine[id] ?? !(readFold(FOLDS, id) ?? !def),
    set: (id: string, open: boolean) => { setMine((m) => ({ ...m, [id]: open })); if (!id.startsWith('q-')) saveFold(FOLDS, id, !open); },
    forget: () => setMine((m) => Object.fromEntries(Object.entries(m).filter(([id]) => !id.startsWith('q-')))),
  };
}
export type Folds = ReturnType<typeof useFolds>;

export function Fold({ id, title, extra, def = true, folds, children }: { id: string; title: string; extra?: React.ReactNode; def?: boolean; folds: Folds; children: React.ReactNode }) {
  const open = folds.open(id, def);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section className="mt-3">
      <h2 className="text-base font-semibold">
        <button type="button" aria-expanded={open} className="flex min-h-11 w-full items-center gap-2 rounded-lg text-left hover:bg-muted" onClick={() => folds.set(id, !open)}>
          <Chevron aria-hidden className="size-4 shrink-0" /><span>{title}</span><span className="text-sm font-normal text-muted-foreground">{extra}</span>
        </button>
      </h2>
      {open && <div>{children}</div>}
    </section>
  );
}

/** The leading button of a box (`data-source`): where focus goes once a press in it is answered. */
export const nextIn = (box: Element | null) => box?.querySelector<HTMLElement>('[data-next]') ?? null;

/** A held Enter presses no more: the buttons of a box take each other's place. */
const onceAKey = (e: React.KeyboardEvent) => { if (e.repeat && e.key === 'Enter') e.preventDefault(); };

/**
 * A press of the leading button of `box`, which may go with what it starts. Focus waits on the box for the answer, however late or
 * refused, then goes to the button that stands there, unless the person moved it. `detail`: the click's.
 */
export function useBoxPress(box: RefObject<HTMLElement | null>) {
  const out = useRef<HTMLElement | null>(null); // the button whose answer is waited for: another one may be pressed meanwhile
  return (action: { mutate: (v: void, o: { onSettled: () => void }) => void }, detail = 0) => {
    const own = box.current!;
    const button = nextIn(own);
    const waiting = !!button && out.current === button;
    // The second click of a double one may land on what took the button's place: it is no press, and takes no focus from it.
    if (detail > 1) { if (waiting) own.focus({ preventScroll: true }); return; }
    own.focus({ preventScroll: true });
    if (waiting) return;
    out.current = button;
    action.mutate(undefined, {
      onSettled: () => {
        if (out.current === button) out.current = null;
        requestAnimationFrame(() => { if (document.activeElement === own) nextIn(own)?.focus(); });
      },
    });
  };
}

/** The box of one source of skills: what it says, a spinner while it reads, then its buttons. */
export const SourceBox = ({ ref, words, busy, className, children }: { ref: React.Ref<HTMLDivElement>; words: React.ReactNode; busy: boolean; className?: string; children: React.ReactNode }) => (
  <div ref={ref} data-source tabIndex={-1} onKeyDown={onceAKey} className={cn('mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-3.5 py-2.5 text-sm outline-none', className)}>
    <div className="min-w-0 flex-1 basis-40 wrap-anywhere">{words}</div>
    {busy && <LoaderCircle aria-hidden className="size-5 shrink-0 animate-spin motion-reduce:animate-none" />}
    {children}
  </div>
);

/** A Stop that goes by itself when the run ends hands its focus on. */
export function StopButton(p: React.ComponentProps<typeof Button>) {
  const ref = useRef<HTMLButtonElement>(null);
  // A layout effect's clean-up runs while the button is still on the page.
  useLayoutEffect(() => {
    const el = ref.current;
    const box = el?.closest<HTMLElement>('[data-source]') ?? null;
    return () => { if (document.activeElement === el) queueMicrotask(() => (nextIn(box) ?? box)?.focus()); };
  }, []);
  return <Button ref={ref} {...p} />;
}
