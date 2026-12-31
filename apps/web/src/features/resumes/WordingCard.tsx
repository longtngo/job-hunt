import { type MouseEvent } from 'react';
import { Check, PencilIcon, Undo2Icon } from 'lucide-react';
import { kindOf, lineOf, openAsk, wordDiff, WORDING_MAX_TEXT, type WordingChange } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { isChecked, Words } from './DraftDocument';

/** Focus goes to the thing acted on: the first one drawn (a side card comes before the same card in a hover card). */
export const focusTitle = (key: string) => Array.from(document.querySelectorAll<HTMLElement>('[data-title]')).find((el) => el.dataset.title === key)?.focus();

type Press = (e: MouseEvent) => void;
export type CardActs = {
  onOld: Press; onNew: Press; onRight: Press; onCheck: Press;
  onEdit: () => void; onType: (text: string) => void; onSave: () => void; onCancel: () => void;
};

// Grows a second line rather than leave the card: large text on a phone.
const ACT = 'h-auto min-h-8 max-w-full shrink py-1 whitespace-normal compact:min-h-11';

/** What a change is and what can be done with it. `editing`: its open editor, with what the last save was refused for. */
export function WordingCard({ change: c, editing, ...on }: CardActs & { change: WordingChange; editing?: { text: string; unchanged: boolean; readOnly: boolean; error?: string } }) {
  const diff = wordDiff(c.old, lineOf(c));
  const old = c.status === 'old';
  const ask = openAsk(c);
  // A new line under a job has no old words and no AI words: it is taken out and put back.
  const note = c.lineId === null;
  const edited = !note && c.text !== c.ai;
  const checked = isChecked(c);
  const useOld = <Button variant="outline" className={ACT} onClick={on.onOld}><Undo2Icon aria-hidden />{note ? 'Take it out' : 'Use the old words'}</Button>;
  return (
    <div className="grid gap-2 wrap-anywhere">
      <div className="flex items-start gap-2">
        <h4 tabIndex={-1} data-title={`c:${c.id}`} className="min-w-0 flex-1 rounded-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50">{old ? (note ? 'Taken out' : 'Old words kept') : kindOf(c)}</h4>
        {!old && !ask && !editing && (
          <Button variant="ghost" size="icon-sm" aria-pressed={checked} aria-label={`Checked: ${lineOf(c).slice(0, 60)}`} title={checked ? 'Checked' : 'Mark as checked'}
            className={cn('-my-1 compact:size-11', checked ? 'text-hi' : 'text-muted-foreground')} onClick={on.onCheck}>
            <Check aria-hidden strokeWidth={3} />
          </Button>
        )}
      </div>
      {editing ? (
        <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); on.onSave(); }}>
          <Textarea aria-label="Your words" data-editor={c.id} maxLength={WORDING_MAX_TEXT} readOnly={editing.readOnly} value={editing.text} onChange={(e) => on.onType(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); on.onSave(); }
              // Escape leaves only what was not typed in: typed words go by Cancel alone.
              else if (e.key === 'Escape' && editing.unchanged) on.onCancel();
            }} />
          {editing.error && <p role="alert" className="text-destructive">{editing.error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className={ACT}>{editing.error ? 'Try again' : 'Save'}</Button>
            <Button type="button" variant="outline" className={ACT} onClick={on.onCancel}>Cancel</Button>
          </div>
        </form>
      ) : (
        <>
          <p className={cn(old && 'text-muted-foreground')}><Words card text={lineOf(c) || c.text} marked={old ? [] : diff.added} /></p>
          {!old && c.old && (
            <div className="text-muted-foreground">
              <div className="text-xs font-semibold">Was</div>
              <p><Words text={c.old} marked={diff.removed} as="del" /></p>
            </div>
          )}
          {!old && <p className="text-muted-foreground">{c.reason}</p>}
          {ask && <p className="font-medium">Check {ask.join(', ')}: is it right here?</p>}
          <div className="flex flex-wrap gap-2">
            {ask && <Button className={ACT} onClick={on.onRight}>It's right</Button>}
            {ask ? useOld
              : old || edited ? <Button variant="outline" className={ACT} onClick={on.onNew}><Undo2Icon aria-hidden />{note ? 'Put it back' : 'Use the new version'}</Button>
                : useOld}
            <Button variant="outline" className={ACT} onClick={on.onEdit}><PencilIcon aria-hidden />Edit</Button>
          </div>
        </>
      )}
    </div>
  );
}
