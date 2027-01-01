import { type MouseEvent, type ReactNode } from 'react';
import { Check, PencilIcon, Undo2Icon, XIcon } from 'lucide-react';
import { escapeRegExp, isOut, kindOf, lineOf, numberTokens, openAsk, wordDiff, type WordingChange } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { justOpened } from '@/lib/too-soon';
import { cn } from '@/lib/utils';
import { isChecked, Words } from './DraftDocument';
import { FigureQuestion, type Figure } from './FigureQuestion';
import { ACT_FIT, LineEditor, type Editing, type EditorActs } from './LineEditor';

/** Focus goes to the thing acted on: the first one drawn (a side card comes before the same card in a hover card). */
export const focusTitle = (key: string) => Array.from(document.querySelectorAll<HTMLElement>('[data-title]')).find((el) => el.dataset.title === key)?.focus();

type Press = (e: MouseEvent) => void;
export type CardActs = EditorActs & { onOld: Press; onNew: Press; onRight: Press; onCheck: Press; onEdit: () => void };

/** A record line only the person changed, on a job's draft: there are no AI words to go back to, only theirs and the old. */
export const mineOnly = (c: WordingChange) => c.lineId !== null && c.kind === 'reworded' && !c.terms.length && c.ai === c.old;

/** The words to check, as the line writes them. A figure the old line had, now before another word, is quoted with that word. */
export function asked(c: WordingChange, words: string[]): string {
  const line = lineOf(c);
  const was = numberTokens(c.old);
  return words.map((word) => {
    const now = numberTokens(line).find((t) => t.token === word);
    const had = was.filter((t) => t.token === word);
    if (now?.after && had.length && !had.some((t) => t.after === now.after)) return `“${line.slice(now.at, line.toLowerCase().indexOf(now.after, now.end) + now.after.length)}”`;
    return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(word)}(?![\\p{L}\\p{N}])`, 'iu').exec(line)?.[0] ?? word;
  }).join(', ');
}

/** What a changed line said, where its words differ (a moved line may keep them); a left-out one is shown as it was. */
export function OldWords({ change: c }: { change: WordingChange }) {
  if (c.status === 'old' || !c.old || lineOf(c) === c.old) return null;
  const out = isOut(c);
  return (
    <div className="text-muted-foreground">
      <div className="text-xs font-semibold">{out ? 'The line' : 'Was'}</div>
      <p>{out ? c.old : <Words text={c.old} marked={wordDiff(c.old, lineOf(c)).removed} as="del" />}</p>
    </div>
  );
}

/** The phone's sheet about one line: open while there is something to show. */
export function LineSheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      {/* The tap that opened it, or the second of a double tap, presses nothing in it. */}
      <SheetContent ref={justOpened} side="bottom" showCloseButton={false} aria-describedby={undefined} className="max-h-[75dvh] gap-0 overflow-auto">
        <SheetHeader className="flex-row items-center justify-between">
          <SheetTitle>About this line</SheetTitle>
          <SheetClose asChild><Button variant="ghost" size="icon" className="size-11" aria-label="Close"><XIcon aria-hidden /></Button></SheetClose>
        </SheetHeader>
        <div className="px-4 pb-4">{children}</div>
      </SheetContent>
    </Sheet>
  );
}

/** What a change is and what can be done with it. `editing`: its open editor. `job`: a job's draft names its buttons by kind (248).
 * `question`: an open question about a new figure. `under`: it stands under its line (250), which has the words and the check; the old words
 * are beside it, or `was`, here. */
export function WordingCard({ change: c, editing, job, question, under, ...on }: CardActs & { change: WordingChange; editing?: Editing; job?: boolean; question?: Figure; under?: { was: boolean } }) {
  const diff = wordDiff(c.old, lineOf(c));
  const old = c.status === 'old';
  const ask = openAsk(c);
  // A new line under a job has no old words and no AI words: it is taken out and put back.
  const note = c.lineId === null;
  const edited = !note && c.text !== c.ai && !(job && mineOnly(c));
  const checked = isChecked(c);
  const out = isOut(c);
  const back = note ? 'Take it out' : job && c.kind === 'moved' ? (lineOf(c) === c.old ? 'Move it back' : 'Undo the move and words') : job && c.kind === 'out' ? 'Put it back' : 'Use the old words';
  const look = under ? { variant: 'link' as const, className: `${ACT_FIT} min-h-6 px-0 py-0 underline` } : { variant: 'outline' as const, className: ACT_FIT };
  const useOld = <Button {...look} onClick={on.onOld}>{!under && <Undo2Icon aria-hidden />}{back}</Button>;
  return (
    <div className={cn('grid gap-2 wrap-anywhere', under && 'gap-1 compact:gap-2')}>
      <div className="flex items-start gap-2">
        <h4 tabIndex={-1} data-title={`c:${c.id}`} className={cn('min-w-0 flex-1 rounded-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50', under && !old && 'sr-only')}>{old ? (note ? 'Taken out' : 'Old words kept') : kindOf(c)}</h4>
        {!under && !old && !ask && !editing && (
          <Button variant="ghost" size="icon-sm" aria-pressed={checked} aria-label={`Checked: ${(lineOf(c) || c.old).slice(0, 60)}`} title={checked ? 'Checked' : 'Mark as checked'}
            className={cn('-my-1 compact:size-11', checked ? 'text-hi' : 'text-muted-foreground')} onClick={on.onCheck}>
            <Check aria-hidden strokeWidth={3} />
          </Button>
        )}
      </div>
      {editing ? (
        <LineEditor id={c.id} editing={editing} onType={on.onType} onSave={on.onSave} onCancel={on.onCancel} />
      ) : (
        <>
          {!under && !out && <p className={cn(old && 'text-muted-foreground')}><Words card text={lineOf(c) || c.text} marked={old ? [] : diff.added} /></p>}
          {(!under || under.was) && <OldWords change={c} />}
          {!old && <p className="text-muted-foreground">{c.reason || (under && 'You changed this.')}</p>}
          {question ? <FigureQuestion {...question} /> : ask && <p className="font-medium">Check {asked(c, ask)}: is it right here?</p>}
          <div className={cn('flex flex-wrap gap-2', under && 'gap-x-5')}>
            {ask && !question && <Button className={ACT_FIT} onClick={on.onRight}>It's right</Button>}
            {question ? null : ask ? useOld
              : old || edited ? <Button {...look} onClick={on.onNew}>{!under && <Undo2Icon aria-hidden />}{note && !job ? 'Put it back' : 'Use the new version'}</Button>
                : useOld}
            {!out && <Button {...look} onClick={on.onEdit}>{!under && <PencilIcon aria-hidden />}Edit</Button>}
          </div>
        </>
      )}
    </div>
  );
}
