import { useId, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

type Of = 'form question' | 'job post line';

/** Outside text held to three lines. "Show all" is there only when text is really cut (measured, also after a resize). */
export function Clamp({ text, of, id, className, as: Tag = 'blockquote' }: { text: string; of: Of; id?: string; className?: string; as?: 'blockquote' | 'span' }) {
  const ref = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const over = () => ref.current!.scrollHeight > ref.current!.clientHeight + 1;
  useLayoutEffect(() => {
    const el = ref.current!;
    // Open, nothing is cut: what was measured closed stands, so the button stays.
    // A button with focus stays: removing it would drop the focus to the body.
    const measure = () => { if (!open) setCut(over() || document.activeElement === button.current); };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [open, text]);
  const word = open ? 'Show less' : 'Show all';
  return (
    <>
      <Tag ref={ref as React.Ref<never>} id={id} className={cn(className, '[overflow-wrap:anywhere]', !open && 'line-clamp-3')}>“{text}”</Tag>
      {cut && (
        <button ref={button} type="button" onBlur={() => { if (!open) setCut(over()); }} aria-expanded={open} aria-label={`${word} of the ${of}`} className="inline-flex min-h-8 cursor-pointer items-center justify-self-start text-xs font-medium text-primary underline underline-offset-4 compact:min-h-11 compact:min-w-11" onClick={() => setOpen(!open)}>{word}</button>
      )}
    </>
  );
}

/** Text someone else wrote, with where it is from: never a heading of the app's. */
export function Quoted({ from, text, of, ids, rule = 'border-mid' }: { from: string; text: string; of: Of; ids?: { caption: string; quote: string }; rule?: string }) {
  return (
    <figure className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
      <figcaption id={ids?.caption} className="text-xs text-muted-foreground">{from}</figcaption>
      <Clamp text={text} of={of} id={ids?.quote} className={cn('border-l-2 pl-2', rule)} />
    </figure>
  );
}

/** A quote and what it means for you, one gap apart; the ids name both to a focus or an answer box. */
export function useQuoteIds() {
  const id = useId();
  return { caption: `${id}c`, quote: `${id}q`, notice: `${id}n`, why: `${id}w` };
}
