import { Fragment, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { isOut, kindOf, lineOf, openAsk, wordDiff, type Block, type Gap, type ResumeDoc, type Run, type TextBlock, type WordingChange, type WordingDraft, type WordingView } from '@jh/shared';
import { HoverCard } from 'radix-ui';
import { Button } from '@/components/ui/button';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { ACT } from './LineEditor';

export const isChecked = (c: WordingChange) => c.status === 'new' && c.checked === lineOf(c) && !openAsk(c);
/** An answered change that reads as its line always did (a Yes moved the record under it): it draws nothing and has no card. */
export const quiet = (c: WordingChange) => c.status === 'new' && c.lineId !== null && c.kind === 'reworded' && c.ai === c.old && lineOf(c) === c.old && !openAsk(c);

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
    let part: ReactNode = p.s;
    if (p.i) part = <i>{part}</i>;
    if (p.b) part = <b>{part}</b>;
    if (p.m) part = <Mark className={Mark === 'del' ? 'line-through decoration-lo' : cn('bg-hi/20 text-inherit', !card && 'shadow-[0_2px_0_var(--hi)]')}>{part}</Mark>;
    return <span key={n}>{part}</span>;
  });
}

/** `card`: what a changed line's hover card holds. */
type Acts = { onPick: (changeId: string) => void; onCheck: (change: WordingChange) => void; card: (change: WordingChange) => ReactNode };

/** The press of a line that is no button of its own. */
export const pressable = (run: () => void) => ({
  role: 'button', tabIndex: 0, onClick: run,
  onKeyDown: (e: KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    run();
  },
});

/** The pointer can go into the card; it takes no focus, and the side notes hold the same card for the keyboard. */
function Hover({ children, card, open, onOpen }: { children: ReactNode; card: ReactNode; open?: boolean; onOpen?: (open: boolean) => void }) {
  return (
    <HoverCard.Root openDelay={200} closeDelay={150} open={open} onOpenChange={onOpen}>
      <HoverCard.Trigger asChild>{children}</HoverCard.Trigger>
      <HoverCard.Portal>
        {/* Under or over the line, never across it: a card with too little room there scrolls. */}
        <HoverCard.Content role="group" aria-label="About this line" side="bottom" sideOffset={6} collisionPadding={12}
          className="z-50 max-h-(--radix-hover-card-content-available-height) w-[min(300px,calc(100vw-24px))] overflow-y-auto rounded-lg border bg-popover px-3.5 py-3 text-sm text-popover-foreground shadow-md">
          {card}
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}

/** Room for the check after a no-break space: no line breaks between it and the last word, so it never wraps alone,
 * and the button, out of the flow, leaves the line as tall as a plain one. */
export function Tick({ change: c, said, onCheck }: { change: WordingChange; said: string; onCheck: (change: WordingChange) => void }) {
  const checked = isChecked(c);
  return (
    <span data-check className="relative pr-6 whitespace-nowrap compact:z-auto!">
      {'\u00a0'}
      <Button variant="ghost" size="icon-xs" aria-pressed={checked} aria-label={`Checked: ${said.slice(0, 60)}`} title={checked ? 'Checked' : 'Mark as checked'}
        className={cn('absolute top-1/2 left-1 z-[5] -translate-y-1/2 active:not-aria-[haspopup]:-translate-y-1/2 compact:left-0 compact:size-11', checked ? 'text-hi' : 'text-muted-foreground')} onClick={() => onCheck(c)}>
        <Check aria-hidden className="size-3.5" strokeWidth={3} />
      </Button>
    </span>
  );
}

/** What a marked line is, where its marked words do not say it. */
export const KindTag = ({ kind }: { kind: string }) => kind !== 'Reworded' && <span className="ml-1.5 rounded border border-hi px-1 font-sans text-[11px] leading-none font-semibold whitespace-nowrap text-hi">{kind}</span>;

/** A line a suggestion changes: its new words marked until it is checked. Hover shows its card; on a phone a press asks for it.
 * `question`: what stands under it, instead of the hover card that would cover it. */
function ChangedLine({ block, change: c, onPick, onCheck, card, question, locked }: Acts & { block: TextBlock; change: WordingChange; question?: ReactNode; locked?: boolean }) {
  const compact = useCompact();
  const [open, setOpen] = useState(false);
  const text = lineOf(c);
  // A locked copy has no ticks: every change stays marked.
  const checked = !locked && isChecked(c);
  const kind = kindOf(c);
  // Locked, the words are the only way to the card, so a key and a press open it at every size.
  const press = compact ? () => onPick(c.id) : locked ? () => setOpen(true) : null;
  const words = <span {...(press && pressable(press))} className="rounded-sm"><Words text={text} runs={block.runs} head={labelEnd(block, text)} marked={checked ? [] : wordDiff(c.old, text).added} /></span>;
  return (
    <>
      <p data-change={c.id} data-line={block.ids[0]} tabIndex={-1} className={cn('outline-none', blockClass(block))}>
        {compact || question ? words : <Hover card={card(c)} {...(locked && { open, onOpen: setOpen })}>{words}</Hover>}
        {!locked && !openAsk(c) && <Tick change={c} said={text} onCheck={onCheck} />}
        {!checked && <KindTag kind={kind} />}
      </p>
      {question && <div className="my-1.5 rounded-lg border border-hi p-2.5 font-sans text-sm">{question}</div>}
    </>
  );
}

/** Where a left-out line stood. A press or the pointer shows its card. */
function GapLine({ change: c, line, onPick, onCheck, card, locked }: Acts & { change: WordingChange; line: string; locked?: boolean }) {
  const compact = useCompact();
  const [open, setOpen] = useState(false);
  const button = (
    <button type="button" className="rounded-md border border-dashed border-neutral-500 px-2 py-0.5 font-sans text-[13px] text-neutral-700 compact:min-h-11"
      onClick={() => (compact ? onPick(c.id) : setOpen(true))}>1 line left out</button>
  );
  return (
    <p data-change={c.id} data-line={line} tabIndex={-1} className="my-1 ml-5 outline-none compact:ml-0">
      {compact ? button : <Hover card={card(c)} open={open} onOpen={setOpen}>{button}</Hover>}
      {!locked && <Tick change={c} said={c.old} onCheck={onCheck} />}
    </p>
  );
}

/** A skills row is "Label: rest", and the print sets the label bold (its `th`) over the label's own runs. With no ": " it is 0. */
export const labelEnd = (b: TextBlock, text: string) => (b.kind === 'pair' ? text.indexOf(': ') + 1 : 0);

const BULLET = "relative ml-9 compact:ml-5 before:absolute before:-left-4 before:content-['•']";
export const blockClass = (b: TextBlock) => cn(b.kind === 'bullet' && BULLET, b.kind === 'label' && 'mt-2 mb-1 ml-5 compact:ml-0', (b.kind === 'pair' || (b.kind === 'plain' && b.ids.length === 0)) && 'ml-5 compact:ml-0');

/** `press`: given on a job's draft, where a head says where it is changed. A certification takes no press: it prints, and
 * My career is where it is changed, so it has no button and nothing stands under it (backlog 298). */
export function Head({ block: b, press }: { block: Exclude<Block, TextBlock>; press?: { open: boolean; toggle: () => void; career: () => void } }) {
  const p = b.kind === 'certification' ? undefined : press;
  const acts = p && pressable(p.toggle);
  return (
    <>
      {b.kind === 'job' ? (
        <div {...acts} aria-expanded={p?.open} className="mt-4 rounded-sm">
          <p className="text-[15px] font-bold"><span>{b.lines[0]}</span></p>
          <p className="ml-5 compact:ml-0"><span>{b.lines[1]}</span></p>
        </div>
      ) : b.kind === 'certification' ? (
        // The print's own look: the year in the left column, the name bold and the issuer after it.
        <div className="mt-1 flex gap-3 rounded-sm">
          <span className="w-20 shrink-0">{b.head.dates}</span>
          <div className="min-w-0">{b.lines.map((l, n) => <p key={n}><span><Words text={l} runs={[{ s: b.head.title, b: true }]} /></span></p>)}</div>
        </div>
      ) : (
        <div {...acts} aria-expanded={p?.open} className="mt-1 flex gap-3 rounded-sm">
          <span className="w-20 shrink-0">{b.head.dates}</span>
          <div className="min-w-0">{b.lines.map((l, n) => <p key={n} className={cn(n === 0 && 'font-bold')}><span>{l}</span></p>)}</div>
        </div>
      )}
      {p?.open && (
        <div className="my-1.5 flex flex-wrap items-center gap-2 rounded-lg border p-2.5 font-sans text-sm">
          <span>Change it in My career.</span>
          <Button variant="outline" className={ACT} onClick={p.career}>Open My career</Button>
        </div>
      )}
    </>
  );
}

/** What a job's draft adds to the page (248): the left-out places, the questions under their lines, and every record line's editor. */
export type JobActs = {
  gaps: Gap[];
  question: (change: WordingChange) => ReactNode;
  /** The open editor of an unchanged line, by line id. */
  editor: (lineId: string) => ReactNode;
  onEdit: (lineId: string) => void;
  career: () => void;
};

/** The draft resume in the print's look. `ids`: change id to the line it prints as. */
export function DraftDocument({ contact, doc, draft, ids, job, locked, onPick, onCheck, card }: Acts & { contact: WordingView['contact']; doc: ResumeDoc; draft: WordingDraft; ids: Record<string, string>; job?: JobActs; /** A stored copy: its changes are read, not acted on. */ locked?: { gaps: Gap[] } }) {
  const [head, setHead] = useState<string | null>(null);
  // A change kept at its old words shows as any line.
  const changed = new Map(draft.changes.filter((c) => c.status === 'new' && !quiet(c)).map((c) => [ids[c.id], c]));
  const gaps = (job?.gaps ?? locked?.gaps ?? []).flatMap((g) => {
    const change = draft.changes.find((c) => c.id === g.changeId && isOut(c));
    return change ? [{ ...g, change }] : [];
  });
  /** A record line's open editor stands where the line is, or was, whatever the draft makes of the line meanwhile. */
  const editorAt = (line: string, change?: WordingChange) => {
    const editor = job?.editor(line);
    if (!editor) return null;
    const question = change && job!.question(change);
    return (
      <Fragment key={`e${line}`}>
        <div data-line={line} data-change={change?.id} className="my-1.5 rounded-lg border border-hi p-2.5">{editor}</div>
        {question && <div className="my-1.5 rounded-lg border border-hi p-2.5 font-sans text-sm">{question}</div>}
      </Fragment>
    );
  };
  const gapsAt = (at: (g: Gap) => boolean) => gaps.filter(at).map((g) => editorAt(ids[g.changeId], g.change)
    ?? <GapLine key={g.changeId} locked={!!locked} change={g.change} line={ids[g.changeId]} onPick={onPick} onCheck={onCheck} card={card} />);
  return (
    <article aria-label={locked ? 'Resume' : 'Draft resume'}
      // The second press of a double click lands beside the editor the first one opened: the focus stays in it.
      onMouseDown={(e) => { if (e.detail > 1 && document.activeElement?.matches('[data-editor]') && !(e.target as Element).closest('textarea, button')) e.preventDefault(); }}
      className="paper mx-auto w-full max-w-204 border bg-white px-14 py-12 font-[Carlito,Calibri,sans-serif] text-sm leading-snug text-black wrap-anywhere compact:px-3 compact:py-3.5 compact:text-[15px] compact:[&_p>span]:relative compact:[&_p>span]:z-10">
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
            const before = gapsAt((g) => g.section === n && g.index === k);
            if ('head' in b) return <Fragment key={k}>{before}<Head block={b} press={job && { open: head === b.id, toggle: () => setHead(head === b.id ? null : b.id), career: job.career }} /></Fragment>;
            const change = changed.get(b.ids[0]);
            // A record line, and only one: a job's skills line and a bare label have none.
            const id = job && b.ids[0];
            const editor = id ? editorAt(id, change) : null;
            const line = () => {
              if (change) return <ChangedLine key={change.id} locked={!!locked} block={b} change={change} onPick={onPick} onCheck={onCheck} card={card} question={job?.question(change)} />;
              const words = <Words text={b.text} runs={b.runs} head={labelEnd(b, b.text)} />;
              return (
                <p className={blockClass(b)}>
                  {id ? <span {...pressable(() => job!.onEdit(id))} data-line={id} aria-label={`Edit: ${b.text}`} className="cursor-text rounded-sm hover:bg-neutral-100">{words}</span> : words}
                </p>
              );
            };
            return <Fragment key={editor ? `e${id}` : change?.id ?? k}>{before}{editor ?? line()}</Fragment>;
          })}
          {gapsAt((g) => g.section === n && g.index >= s.blocks.length)}
        </section>
      ))}
      {gapsAt((g) => g.section >= doc.sections.length)}
    </article>
  );
}
