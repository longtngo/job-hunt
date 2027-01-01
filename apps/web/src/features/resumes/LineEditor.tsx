import { WORDING_MAX_TEXT } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

// Grows a second line rather than leave its box: large text on a phone.
export const ACT = 'h-auto min-h-8 py-1 whitespace-normal compact:min-h-11';
/** The same on a card, where a long label wraps. */
export const ACT_FIT = `${ACT} max-w-full shrink`;

/** `unchanged`: nothing was typed in it. `error`: what its last save was refused for. */
export type Editing = { text: string; unchanged: boolean; readOnly: boolean; error?: string };
export type EditorActs = { onType: (text: string) => void; onSave: () => void; onCancel: () => void };

/** A line's editor, on its card or in place in the text. `id`: what brings the focus to it. */
export function LineEditor({ id, editing, onType, onSave, onCancel }: EditorActs & { id: string; editing: Editing }) {
  return (
    <form className="grid gap-2 font-sans text-sm" onSubmit={(e) => { e.preventDefault(); onSave(); }}>
      <Textarea aria-label="Your words" data-editor={id} maxLength={WORDING_MAX_TEXT} readOnly={editing.readOnly} value={editing.text} onChange={(e) => onType(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onSave(); }
          // Escape leaves only what was not typed in: typed words go by Cancel alone.
          else if (e.key === 'Escape' && editing.unchanged) onCancel();
        }} />
      {editing.error && <p role="alert" className="text-destructive">{editing.error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className={ACT_FIT}>{editing.error ? 'Try again' : 'Save line'}</Button>
        <Button type="button" variant="outline" className={ACT_FIT} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
