import { useId } from 'react';
import { ArrowUpIcon } from 'lucide-react';
import { ASK_MAX } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

/** "Ask for a change" (backlog 250): what is wished for, and above it what came of the last one. It is held at the end of what scrolls; with
 * large text on a phone, or on a short window, it scrolls too, or nothing else would be seen. */
export function AskBox({ text, out, said, onType, onSend, onStop, onShow }: {
  text: string; out: boolean; said: string; onType: (text: string) => void; onSend: () => void; onStop: () => void;
  /** Given when the last answer is about a line. */
  onShow?: () => void;
}) {
  const id = useId();
  return (
    <form className="sticky bottom-0 z-20 mt-auto grid flex-none gap-2 border-t bg-card px-3 py-2.5 text-sm @max-[18rem]:static @max-[18rem]:px-[8px] [@media(height<480px)]:static" onSubmit={(e) => { e.preventDefault(); onSend(); }}>
      <div className="flex flex-wrap items-center gap-x-3 wrap-anywhere">
        <p id={id} role="status" className="empty:hidden">{out ? 'Changing the resume…' : said}</p>
        {out ? <Button type="button" variant="link" className="h-auto px-0 py-0 underline compact:min-h-11" onClick={onStop}>Stop</Button>
          : said && onShow && <Button type="button" variant="link" className="h-auto px-0 py-0 underline compact:min-h-11" onClick={onShow}>Show it</Button>}
      </div>
      <div className="flex items-end gap-1 rounded-lg border border-input bg-background p-1 has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-3 has-[textarea:focus-visible]:ring-ring/50">
        <Textarea data-ask aria-label="Ask for a change" aria-describedby={id} placeholder="Ask for a change" rows={1} maxLength={ASK_MAX} value={text} onChange={(e) => onType(e.target.value)}
          className="max-h-[min(8rem,25dvh)] min-h-9 min-w-0 flex-1 resize-none border-0 bg-transparent py-1.5 focus-visible:ring-0 compact:min-h-11 compact:py-2.5 dark:bg-transparent"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); if (!e.repeat) onSend(); } }} />
        <Button type="submit" variant="outline" size="icon" className="compact:size-11" aria-label="Send" title="Send" disabled={out || !text.trim()}><ArrowUpIcon aria-hidden /></Button>
      </div>
    </form>
  );
}
