import { type KeyboardEvent } from 'react';
import { Check } from 'lucide-react';
import { kindOf, lineOf, openAsk, wordDiff, type Block, type ResumeDoc, type Run, type TextBlock, type WordingChange, type WordingDraft, type WordingView } from '@jh/shared';
import { HoverCard } from 'radix-ui';
import { Button } from '@/components/ui/button';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';

export const isChecked = (c: WordingChange) => c.status === 'new' && c.checked === lineOf(c) && !openAsk(c);

/** `text` cut where its look changes: bold up to `head`, a run's bold or italics, and the words `marked` names (by their place among the words). */
function pieces(text: string, runs: Run[], marked: boolean[], head: number) {
  const look = Array.from({ length: text.length }, () => ({ b: false, i: false, m: false }));
  const set = (from: number, length: number, key: 'b' | 'i' | 'm') => { for (let n = from; n < from + length; n++) look[n][key] = true; };
  set(0, head, 'b');
  // Each run's first place after the one before, as the print has it.
  let done = 0;
  for (const run of runs) {
    const at = text.indexOf(run.s, done);
    if (at < 0) continue;
    if (run.b) set(at, run.s.length, 'b');
    if (run.i) set(at, run.s.length, 'i');
    done = at + run.s.length;
  }
  // The space between two marked words is marked with them.
  let end = -1;
  Array.from(text.matchAll(/\S+/g)).forEach((word, n, all) => {
    if (!marked[n]) return;
    set(word.index, word[0].length, 'm');
    if (marked[n - 1] && end >= 0) set(end, word.index - end, 'm');
    end = n + 1 < all.length ? word.index + word[0].length : -1;
  });
  const out: { s: string; b: boolean; i: boolean; m: boolean }[] = [];
  for (let n = 0; n < text.length; n++) {
    const last = out.at(-1);
    const now = look[n];
    if (last && last.b === now.b && last.i === now.i && last.m === now.m) last.s += text[n];
    else out.push({ s: text[n], ...now });
  }
  return out;
}

/** `card`: on a card a mark is a fill alone. */
export function Words({ text, runs = [], marked = [], head = 0, as: Mark = 'mark', card }: { text: string; runs?: Run[]; marked?: boolean[]; head?: number; as?: 'mark' | 'del'; card?: boolean }) {
  return pieces(text, runs, marked, head).map((p, n) => {
    let part: React.ReactNode = p.s;
    if (p.i) part = <i>{part}</i>;
    if (p.b) part = <b>{part}</b>;
    if (p.m) part = <Mark className={Mark === 'del' ? 'line-through decoration-lo' : cn('bg-hi/20 text-inherit', !card && 'shadow-[0_2px_0_var(--hi)]')}>{part}</Mark>;
    return <span key={n}>{part}</span>;
  });
}

/** `card`: what a changed line's hover card holds. */
type Acts = { onPick: (changeId: string) => void; onCheck: (change: WordingChange) => void; card: (change: WordingChange) => React.ReactNode };

/** A line a suggestion changes: its new words marked until it is checked. Hover shows its card; on a phone a press asks for it. */
function ChangedLine({ block, change: c, onPick, onCheck, card }: Acts & { block: TextBlock; change: WordingChange }) {
  const compact = useCompact();
  const text = lineOf(c);
  const checked = isChecked(c);
  const kind = kindOf(c);
  const press = compact ? {
    role: 'button', tabIndex: 0, onClick: () => onPick(c.id),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      onPick(c.id);
    },
  } : {};
  const words = <span {...press} className="rounded-sm"><Words text={text} runs={block.runs} head={labelEnd(block, text)} marked={checked ? [] : wordDiff(c.old, text).added} /></span>;
  return (
    <p data-change={c.id} tabIndex={-1} className={cn('outline-none', blockClass(block))}>
      {compact ? words : (
        // The pointer can go into the card; it takes no focus, and the side notes hold the same card for the keyboard.
        <HoverCard.Root openDelay={200} closeDelay={150}>
          <HoverCard.Trigger asChild>{words}</HoverCard.Trigger>
          <HoverCard.Portal>
            {/* Under or over the line, never across it: a card with too little room there scrolls. */}
            <HoverCard.Content role="group" aria-label="About this line" side="bottom" sideOffset={6} collisionPadding={12}
              className="z-50 max-h-(--radix-hover-card-content-available-height) w-[min(300px,calc(100vw-24px))] overflow-y-auto rounded-lg border bg-popover px-3.5 py-3 text-sm text-popover-foreground shadow-md">
              {card(c)}
            </HoverCard.Content>
          </HoverCard.Portal>
        </HoverCard.Root>
      )}
      {!openAsk(c) && (
        // Room for the check after a no-break space: no line breaks between it and the last word, so it never wraps alone,
        // and the button, out of the flow, leaves the line as tall as a plain one.
        <span data-check className="relative pr-6 whitespace-nowrap compact:z-auto!">
          {'\u00a0'}
          <Button variant="ghost" size="icon-xs" aria-pressed={checked} aria-label={`Checked: ${text.slice(0, 60)}`} title={checked ? 'Checked' : 'Mark as checked'}
            className={cn('absolute top-1/2 left-1 z-[5] -translate-y-1/2 active:not-aria-[haspopup]:-translate-y-1/2 compact:left-0 compact:size-11', checked ? 'text-hi' : 'text-muted-foreground')} onClick={() => onCheck(c)}>
            <Check aria-hidden className="size-3.5" strokeWidth={3} />
          </Button>
        </span>
      )}
      {!checked && kind !== 'Reworded' && <span className="ml-1.5 rounded border border-hi px-1 font-sans text-[11px] leading-none font-semibold whitespace-nowrap text-hi">{kind}</span>}
    </p>
  );
}

/** A skills row is "Label: rest", and the print sets the label bold (its `th`) over the label's own runs. With no ": " it is 0. */
const labelEnd = (b: TextBlock, text: string) => (b.kind === 'pair' ? text.indexOf(': ') + 1 : 0);

const BULLET = "relative ml-9 compact:ml-5 before:absolute before:-left-4 before:content-['•']";
const blockClass = (b: TextBlock) => cn(b.kind === 'bullet' && BULLET, b.kind === 'label' && 'mt-2 mb-1 ml-5 compact:ml-0', (b.kind === 'pair' || (b.kind === 'plain' && b.ids.length === 0)) && 'ml-5 compact:ml-0');

function Head({ block: b }: { block: Exclude<Block, TextBlock> }) {
  if (b.kind === 'job') return (
    <div className="mt-4">
      <p className="text-[15px] font-bold"><span>{b.lines[0]}</span></p>
      <p className="ml-5 compact:ml-0"><span>{b.lines[1]}</span></p>
    </div>
  );
  return (
    <div className="mt-1 flex gap-3">
      <span className="w-20 shrink-0">{b.head.dates}</span>
      <div className="min-w-0">{b.lines.map((l, n) => <p key={n} className={cn(n === 0 && 'font-bold')}><span>{l}</span></p>)}</div>
    </div>
  );
}

/** The draft resume in the print's look. `ids`: change id to the line it prints as. */
export function DraftDocument({ contact, doc, draft, ids, onPick, onCheck, card }: Acts & { contact: WordingView['contact']; doc: ResumeDoc; draft: WordingDraft; ids: Record<string, string> }) {
  // A change kept at its old words shows as any line.
  const changed = new Map(draft.changes.filter((c) => c.status === 'new').map((c) => [ids[c.id], c]));
  return (
    <article aria-label="Draft resume" className="paper mx-auto w-full max-w-204 border bg-white px-14 py-12 font-[Carlito,Calibri,sans-serif] text-sm leading-snug text-black wrap-anywhere compact:px-3 compact:py-3.5 compact:text-[15px] compact:[&_p>span]:relative compact:[&_p>span]:z-10">
      {/* On a phone the text lies over the 44 px of a check beside it, so a press on a word is the word's. */}
      {contact && (
        <header>
          <p className="text-[38px] leading-tight compact:text-[28px]">{contact.name}</p>
          <p className="flex flex-wrap justify-between gap-x-3">{contact.city && <span>{contact.city}</span>}<span>{contact.reach}</span></p>
        </header>
      )}
      {doc.sections.map((s, n) => (
        <section key={n}>
          {/* The print template's own orange rule. */}
          <h3 className="mt-4 mb-2 -ml-2.5 border-l-[3px] border-[#ff8000] pl-1.5 text-xl compact:ml-0">{s.title}</h3>
          {s.blocks.map((b, k) => {
            if ('head' in b) return <Head key={k} block={b} />;
            const change = changed.get(b.ids[0]);
            return change
              ? <ChangedLine key={change.id} block={b} change={change} onPick={onPick} onCheck={onCheck} card={card} />
              : <p key={k} className={blockClass(b)}><Words text={b.text} runs={b.runs} head={labelEnd(b, b.text)} /></p>;
          })}
        </section>
      ))}
    </article>
  );
}
