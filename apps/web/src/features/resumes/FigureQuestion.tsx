import { type MouseEvent } from 'react';
import { Undo2Icon } from 'lucide-react';
import { WORDING_MAX_TEXT, type FigureAsk } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ACT_FIT } from './LineEditor';

/** What was typed and ticked on a question and not sent: the record's corrected line, and other lines by id. */
export type FigureTyped = { record?: string; ticks?: Record<string, boolean> };
export type Figure = {
  /** The change's id. */
  id: string;
  words: string[];
  figure: FigureAsk;
  typed: FigureTyped;
  /** A line the general resume prints would change. */
  general: boolean;
  /** A save is out. */
  busy: boolean;
  error?: string;
  onType: (typed: FigureTyped) => void;
  onYes: (e: MouseEvent) => void;
  onBack: (e: MouseEvent) => void;
};

/** The other lines "Yes" changes too: those ticked, one that says it the same way ticked beforehand. */
export const tickedOf = (figure: FigureAsk, { ticks }: FigureTyped) =>
  ('added' in figure ? [] : figure.also).filter((a) => a.now !== null && (ticks?.[a.lineId] ?? a.same)).map((a) => a.lineId);

const and = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0]);

/** "Is it true?" for a figure typed on a line (design 6.3): on the change's card and under its line in the text. */
export function FigureQuestion({ id, words, figure, typed, general, busy, error, onType, onYes, onBack }: Figure) {
  const many = words.length > 1;
  const fact = 'added' in figure ? null : figure;
  const record = typed.record ?? fact?.now ?? '';
  const ticked = tickedOf(figure, typed);
  return (
    <div data-question={id} className="grid justify-items-start gap-2 wrap-anywhere">
      <p className="font-medium">{and(words)} {many ? 'are' : 'is'} new on this line. {many ? 'Are they' : 'Is it'} true?</p>
      {general && <p>This also changes your general resume.</p>}
      {fact?.edit && (
        <label className="grid w-full gap-1">This line in your record needs the new figure:
          <Textarea maxLength={WORDING_MAX_TEXT} value={record} onChange={(e) => onType({ ...typed, record: e.target.value })} />
        </label>
      )}
      {!!fact?.also.length && <p>It also stands in {fact.also.length > 1 ? 'these lines' : 'this line'}:</p>}
      {fact?.also.map((a) => (
        <div key={a.lineId} className="grid justify-items-start gap-1 border-l-2 pl-2">
          <p className="text-muted-foreground">{a.text}</p>
          {a.now === null ? <p>Change it in My career</p> : (
            <label className="flex min-h-8 items-center gap-2 compact:min-h-11">
              <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={ticked.includes(a.lineId)} onChange={(e) => onType({ ...typed, ticks: { ...typed.ticks, [a.lineId]: e.target.checked } })} />
              Change it there too
            </label>
          )}
        </div>
      ))}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button className={ACT_FIT} disabled={busy || (!!fact?.edit && !record.trim())} onClick={onYes}>Yes, add {many ? 'them' : 'it'} to my record</Button>
        <Button variant="outline" className={ACT_FIT} disabled={busy} onClick={onBack}><Undo2Icon aria-hidden />Put the old line back</Button>
      </div>
    </div>
  );
}
