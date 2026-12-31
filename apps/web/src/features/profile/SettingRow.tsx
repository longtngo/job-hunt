import { useCallback, useLayoutEffect, useRef } from 'react';
import { forgetUndo, toast, type Undo, undoEpoch } from '@/lib/messages';
import { Button } from '@/components/ui/button';
import { focusAfterUndo, focusLost } from '@/lib/return-focus';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';

/** Heights and text size of a settings control: taller, and 16 px text, in the phone layout. */
export const CONTROL = 'h-9 max-[840px]:h-11 [@media(height<480px)]:h-11';
/** A choice in a list saves once, this long after the last change. */
export const LINE_DEBOUNCE_MS = 300;
export const BOX = 'text-sm max-[840px]:text-base md:text-sm max-[840px]:md:text-base';
export const SELECT = cn('max-w-full min-w-0 rounded-lg border border-input bg-card px-2 aria-disabled:opacity-50', CONTROL, BOX);

/** `data-mark`: what a link into Settings marks for a moment. Its heading is an h2: links look for `#<id> h2` and focus it. */
export const Section = ({ id, title, hint, children }: { id?: string; title?: string; hint?: string; children: React.ReactNode }) => (
  <section id={id} data-mark className="scroll-mt-4 rounded-lg py-3">
    {title && <h2 tabIndex={-1} className="text-base font-semibold outline-none">{title}</h2>}
    {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
    <div className="mt-1">{children}</div>
  </section>
);

/** One setting on one line: name and hint on the left, control on the right. Too narrow, the control takes the next line. */
export function SettingRow({ id, label, hint, error, below, width = 'w-70 max-[840px]:w-44', text, children }: { id: string; label: React.ReactNode; hint?: React.ReactNode; error?: React.ReactNode; below?: React.ReactNode; width?: string; text?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b py-2.5 text-sm">
      <div className={cn('min-w-0 flex-1 basis-40 wrap-anywhere max-[840px]:basis-32', text)}>
        <label id={`${id}-l`} htmlFor={id}>{label}</label>
        {hint && <p id={`${id}-h`} className="text-muted-foreground">{hint}</p>}
        {error && <p id={`${id}-m`} role="alert" className="text-destructive">{error}</p>}
      </div>
      <div className={cn('flex max-w-full justify-end', width)}>{children}</div>
      {/* Under the whole row, full width: what a row says beyond its hint. */}
      {below && <div className="basis-full empty:hidden">{below}</div>}
    </div>
  );
}

/** A switch off is outlined, so its knob reads without colour. */
export const TRACK = 'border border-muted-foreground bg-card after:bg-muted-foreground';

/** A switch that keeps focus: presses are ignored while `disabled`, never blocked by the element. */
export function Toggle({ id, on, label, disabled, title, describedBy, onFlip }: { id?: string; on: boolean; label: string; disabled?: boolean; title?: string; describedBy?: string; onFlip: () => void }) {
  return (
    <button id={id} type="button" role="switch" aria-checked={on} aria-label={label} title={title} aria-disabled={disabled} aria-describedby={describedBy} onClick={() => { if (!disabled) onFlip(); }}
      className={cn(TRACK, 'relative h-6 w-11 flex-none rounded-full transition-colors after:absolute after:top-[0.1875rem] after:left-[0.1875rem] after:size-4 after:rounded-full after:transition-[left] aria-checked:border-primary aria-checked:bg-primary aria-checked:after:left-[1.4375rem] aria-checked:after:bg-white aria-disabled:opacity-50 max-[840px]:before:absolute max-[840px]:before:-inset-x-0 max-[840px]:before:-inset-y-[11px] [@media(height<480px)]:before:absolute [@media(height<480px)]:before:inset-x-0 [@media(height<480px)]:before:-inset-y-[11px]')} />
  );
}

/** A decision for the message's Undo button and for Z. `at`: what it was about, where focus goes once it is taken back. */
export const undoOf = (said: string, failed: string, run: () => Promise<unknown>, at: string | (() => HTMLElement | null)): Undo =>
  ({ said, failed, run: () => { const out = run(); focusAfterUndo(() => still(typeof at === 'string' ? document.querySelector<HTMLElement>(at) : at()), out); return out; } });

/** Focus the app moves by itself never lands on a control that acts (a second Enter would press it): the heading of its section, else the
 * page's title, stands in for a button or a switch. A field or a list to pick from keeps it. */
const still = (el: HTMLElement | null) => (el?.matches('button, a') ? (el.closest('section, [data-mark]')?.querySelector<HTMLElement>('h2[tabindex]') ?? document.querySelector<HTMLElement>('[data-focus-home]')) : el);

/** The skills could not be read: said so, with its Try again. */
export const SkillsLost = ({ retry }: { retry: () => void }) => (
  <div role="alert" className="flex flex-wrap items-center gap-3 py-1.5 text-sm">
    <p>Couldn&apos;t load your skills.</p>
    <Button type="button" variant="outline" className={CONTROL} onClick={retry}>Try again</Button>
  </div>
);

/** A choice was saved. One that makes the app stop more (`saved`) is said with no Undo; call `forgetUndo` at its press. */
export const saved = (label: string, control: string) => { toast(`Saved: ${label}`, { id: `set-${control}` }); };

/** A choice was saved: says so, with its Undo. `control`: the element's id, where focus returns. */
export function undoable(label: string, control: string, undo: () => Promise<unknown>) {
  // Resolves to nothing: `undo` answers with the value it replaced, which the message would show as its own words.
  toast(`Saved: ${label}`, { id: `set-${control}`, undo: { ...undoOf(`Changed back: ${label}`, `Couldn't change back: ${label}.`, () => undo().then(() => undefined), `#${control}`), control } });
}

/**
 * A change of something that lets the app send or decide by itself, taken as it is pressed. Returns how to say it is saved: the change
 * that makes the app stop more (`stricter`) has no Undo and takes this setting's earlier ones with it; the other keeps its Undo, unless
 * a stricter one was pressed meanwhile.
 */
export function guarded(control: string, stricter: boolean) {
  if (stricter) forgetUndo(control);
  const at = undoEpoch(control);
  return (label: string, undo: () => Promise<unknown>) => (stricter || at !== undoEpoch(control) ? saved(label, control) : undoable(label, control, undo));
}

/** Enter in a one-line field saves what was typed, as in a form with one field (a browser submits no other without a submit button). */
export const enterSaves = (dirty: boolean, save: () => unknown) => (e: React.KeyboardEvent) => {
  if (e.key !== 'Enter' || e.defaultPrevented || e.nativeEvent.isComposing || !(e.target instanceof HTMLInputElement)) return;
  e.preventDefault();
  if (dirty) void save();
};

/** Where focus goes when the Save bar leaves with it: the heading of the part `near` (the field last typed in) is in, else the page's
 * title. Call once the bar is gone (`flushSync` what takes it away). */
export const toTitle = (near?: Element | null) => {
  if (!focusLost(null)) return;
  const own = near?.isConnected ? near.closest('section')?.querySelector<HTMLElement>('h2[tabindex]') : null;
  if (own) show(own);
  // The first that takes it. A page with a heading of its own has no title to mark: its row in the list beside it, or on a phone (the
  // list hidden) its way back to the list.
  for (const sel of ['[data-focus-home]', '[data-page][aria-current="page"]', '[data-settings-back]']) {
    if (!focusLost(null)) return;
    document.querySelector<HTMLElement>(sel)?.focus();
  }
};

/** Focus without jumping: the page moves only as far as it must to show it. */
export const show = (el: HTMLElement) => { el.focus({ preventScroll: true }); el.scrollIntoView?.({ block: 'nearest' }); };

/** For a page whose controls come and go with what they do (Log out takes Log out away): when the focused one is gone, focus goes to
 * the next row of its list, else the heading of the part it was in, else the page's title. Never to a button. */
export function useKeepFocus() {
  const box = useRef<HTMLDivElement | null>(null);
  // A ref callback, not an effect: a page draws its box only once its data is in.
  const ref = useCallback((root: HTMLDivElement | null) => {
    box.current = root;
    if (!root) return;
    let at: Element[] = []; // the focused control and what holds it, innermost first
    let near: (Element | null)[] = []; // the rows beside its row (`data-row`), next first
    const seen = (e: Event) => {
      at = [];
      for (let n = e.target as Element | null; n && n !== root; n = n.parentElement) at.push(n);
      const row = (e.target as Element).closest('[data-row]');
      near = row ? [row.nextElementSibling, row.previousElementSibling] : [];
    };
    root.addEventListener('focusin', seen);
    const watch = new MutationObserver(() => {
      if (!at.length || at[0].isConnected || !focusLost(null)) return;
      const to = near.find((n) => n?.isConnected) ?? at.find((n) => n.isConnected && n.matches('[data-mark]'))?.querySelector('h2[tabindex]');
      if (to) show(to as HTMLElement);
      at = [];
      toTitle();
    });
    watch.observe(root, { childList: true, subtree: true });
    return () => { box.current = null; root.removeEventListener('focusin', seen); watch.disconnect(); };
  }, []);
  return { ref, box };
}

/** A button that waits without losing focus: a press is ignored while `busy` (a disabled button drops focus to the page). */
export function Act({ busy, onClick, className, ...rest }: Omit<React.ComponentProps<typeof Button>, 'onClick'> & { busy?: boolean; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void }) {
  return <Button type="button" variant="outline" {...rest} aria-disabled={busy || undefined} className={cn(CONTROL, 'aria-disabled:opacity-50', className)} onClick={(e) => { if (!busy) onClick(e); }} />;
}

/** A destructive button's tint is lighter in the dark, so its red text reads (4.5:1); not while it asks for the second press. */
export const DANGER = 'dark:[&:not(.bg-warning)]:bg-destructive/10';

/** Amber: something failed or needs an answer. */
export const WARN = 'rounded-lg bg-mid-soft px-3.5 py-2.5 text-sm text-mid';

/** The one Save for a page's typed fields. */
export function SaveBar({ name, busy, error, onSave, onDiscard }: { name: string; busy: boolean; error?: React.ReactNode; onSave: () => void; onDiscard: () => void }) {
  const compact = useCompact();
  const bar = useRef<HTMLDivElement>(null);
  // The bar is stuck over the foot of what scrolls: that much is kept clear, so a focused control is never under it. It grows with its error. The phone layout scrolls another box: found again when the layout changes.
  useLayoutEffect(() => {
    const el = bar.current!;
    let pane = el.parentElement;
    while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
    const to = pane ?? document.documentElement;
    const watch = new ResizeObserver(() => { to.style.scrollPaddingBottom = `${el.offsetHeight + 6}px`; });
    watch.observe(el);
    return () => { watch.disconnect(); to.style.scrollPaddingBottom = ''; };
  }, [compact]);
  return (
    <div ref={bar} role="region" aria-label="Unsaved changes" className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-2 border-t bg-card px-4 py-2.5 text-sm">
      <span className="min-w-0 flex-1 basis-32"><b>{name}:</b> not saved yet</span>
      <Button type="button" variant="outline" className={CONTROL} disabled={busy} onClick={onDiscard}>Discard</Button>
      <Button type="button" className={CONTROL} disabled={busy} onClick={onSave}>{busy ? 'Saving...' : 'Save'}</Button>
      {error && <div role="alert" className="basis-full text-destructive">{error}</div>}
    </div>
  );
}
