import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ESSAY_INSTRUCTIONS_MAX, type ProfileData } from '@jh/shared';
import { Textarea } from '@/components/ui/textarea';
import { usePatchProfile } from '@/api/hooks';
import { useDraft, useSave } from '@/lib/drafts';
import { focusLost } from '@/lib/return-focus';
import { cn } from '@/lib/utils';
import { useUnsaved } from './leave';
import { Act, BOX, Section } from './SettingRow';

const KEY = 'settings:essay-instructions';
const PLACEHOLDER = 'Example: Keep it under 200 words. Name one real project.';
const NOTE = 'It still invents no facts and keeps the form\'s length limit.';
const FAILED = 'Couldn\'t save. Check your connection and try again.';
const num = (x: number) => x.toLocaleString('en-US');

/**
 * Application answers: how every essay draft in Fill the form should read. Its own draft and its own Save, so it never touches the
 * application details above it. The counter counts what the API stores (the trimmed text), so what the screen allows is what is taken.
 */
export function EssayInstructions({ p }: { p: ProfileData }) {
  const saved = p.essayInstructions ?? '';
  const { value: v, set, clear, dirty, left } = useDraft(KEY, { text: saved });
  const put = usePatchProfile(); // its own: the details above keep theirs
  const box = useRef<HTMLDivElement>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const next = useRef(saved); // what will be saved: where focus goes once the box is closed
  const cancels = useRef(0); // a save answered after a Cancel closes nothing and clears nothing; one sent after it does
  const [open, setOpen] = useState(left); // a draft found waiting opens again, and takes no focus
  const quiet = useRef(left); // only that first time: Edit pressed later takes it
  // The page was left: nothing to look for, also when the answer to a save comes after that.
  const here = useRef(false);
  const looking = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => { here.current = true; return () => { here.current = false; clearTimeout(looking.current); }; }, []);

  /** Closes the box and puts focus on what opened it: Edit when text is saved, Add instructions when none is. */
  const close = (to: string) => {
    // Whether focus was here: a press on the box's own buttons, or nothing at all. A press elsewhere (the leaving question's) keeps it.
    const mine = focusLost(null) || !!box.current?.contains(document.activeElement);
    flushSync(() => setOpen(false));
    if (!mine) return;
    // That button is drawn once the saved text lands: look for it, a moment at a time.
    let tries = 20;
    const settle = () => {
      if (!here.current || !focusLost(null)) return; // somewhere else since: it stays there
      const at = document.querySelector<HTMLElement>(to.trim() ? '#essay-instructions [data-edit]' : '#essay-instructions [data-add]');
      if (at) at.focus({ preventScroll: true });
      else if (--tries > 0) looking.current = setTimeout(settle, 25);
    };
    settle();
  };
  // A save that was left and come back to closes this box too; a fast one is closed by its own press below.
  const flow = useSave(KEY, () => close(next.current));

  const t = v.text.trim();
  const n = t.length; // the same count the API takes, so 2,000 on the screen is never refused
  const over = n - ESSAY_INSTRUCTIONS_MAX;
  const tooLong = over > 0;
  const overId = `${KEY}-over`;

  // Edit or Add opens the box with the cursor at the end; a draft found waiting takes no focus.
  useEffect(() => {
    if (!open) return;
    if (quiet.current) { quiet.current = false; return; }
    const el = ta.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [open]);

  /** Answers whether it was saved: the leaving question goes on only when every form says so. */
  const save = () => new Promise<boolean>((done) => {
    if (flow.busy) return done(false);
    if (tooLong) { ta.current?.focus(); return done(false); } // Save does nothing but move focus to the box: nothing is sent, nothing is cut off
    if (!dirty) { clear(); close(saved); return done(true); } // nothing changed: it only closes
    next.current = t;
    const at = cancels.current;
    flow.save(() => put.mutateAsync({ essayInstructions: t }), () => { if (cancels.current === at) { clear(); close(next.current); } done(true); }, () => done(false));
  });
  const cancel = () => { cancels.current++; flow.drop(); put.reset(); clear(); close(saved); };
  useUnsaved(dirty, { name: 'Essay instructions', busy: flow.busy, save, discard: cancel });

  return (
    <Section id="essay-instructions" title="Essay instructions" hint="Every essay draft in Fill the form follows these.">
      {open ? (
        <div ref={box} className="grid gap-2 py-2.5">
          <Textarea ref={ta} aria-label="Essay instructions" placeholder={PLACEHOLDER} readOnly={flow.busy} rows={6}
            className={cn('min-h-32 max-h-[420px] wrap-anywhere', BOX)}
            aria-invalid={tooLong || undefined} aria-describedby={tooLong ? overId : undefined}
            value={v.text} onChange={(e) => set('text', e.target.value)} />
          {tooLong && <p id={overId} role="alert" className="text-sm text-destructive">{num(over)} {over === 1 ? 'character' : 'characters'} too many. Shorten it to save.</p>}
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span>{NOTE}</span>
            <span data-count>{num(n)} of {num(ESSAY_INSTRUCTIONS_MAX)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Act busy={flow.busy} onClick={() => void save()}>Save</Act>
            <Act variant="ghost" onClick={cancel}>Cancel</Act>
            {put.isError && <span role="alert" className="text-sm text-destructive">{FAILED}</span>}
          </div>
        </div>
      ) : saved ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b py-2.5 text-sm">
          <div className="min-w-0 flex-1 basis-48 wrap-anywhere whitespace-pre-wrap">{saved}</div>
          <Act data-edit variant="ghost" className="ml-auto" onClick={() => setOpen(true)}>Edit</Act>
        </div>
      ) : (
        <Act data-add onClick={() => setOpen(true)}>Add instructions</Act>
      )}
    </Section>
  );
}